// Breaks the guards of the stack pre-review one at a time, each in a copy of the plugin, and runs the
// stack tests against the copy: every break must make them fail. The tests run once as they are
// first, so a copy that fails anyway does not count as a catch. Not part of `npm test`, as it runs
// the stack tests once per break, which takes a few minutes. From the plugin's folder:
//
//   node test/mutants.mjs
//
// The copies are in a temporary folder of their own, removed at the end, also when interrupted.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const plugin = fileURLToPath(new URL("..", import.meta.url));
const TESTS = ["test/stack-groups.test.mjs", "test/stack-prereview.test.mjs"];
const PRE = "server/prereview.ts";

/** Each break: what it breaks, the file, the code it replaces (there exactly once), and with what. */
const MUTANTS = [
  {
    name: "a pull request outside the group is taken",
    file: PRE,
    from: "  if (!layer) throw new Error(`#${number} は、この事前レビューの対象ではありません。対象は ${names} です。`);",
    to: "  if (!layer) return { pr: { ...pr, number }, stack: true };",
  },
  {
    name: "a layer is read at the top layer's head",
    file: PRE,
    from: "headSha: layer.headSha }, stack: true };",
    to: "headSha: pr.headSha }, stack: true };",
  },
  {
    name: "a moved layer's review is taken from the cache",
    file: PRE,
    from: "if (target.stack && (await prHead(refOf(pr))) !== pr.headSha) return failure(moved(target));",
    to: "",
  },
  { name: "every layer's review goes under one key", file: PRE, from: "[target.stack ? stackResultKey(pr.number) : PRE_REVIEW.result]", to: "[PRE_REVIEW.result]" },
  { name: "the agent is not told its layers", file: PRE, from: "      metadata: { [PRE_REVIEW.pr]: pinned },", to: "      metadata: { [PRE_REVIEW.pr]: identity }," },
  { name: "the pane shows the top layer's head", file: PRE, from: "      headSha: pinnedHead(found.run, ref.number),", to: "      headSha: found.run.headSha," },
  { name: "the start holds the queue of one pull request", file: PRE, from: "  const keys = [...new Set(refs.map(queueKey))];", to: "  const keys = [queueKey(refs[0])];" },
  { name: "archiving holds the queue of one pull request", file: PRE, from: "  return allAtATime(members, async () => {", to: "  return allAtATime([ref], async () => {" },
  { name: "the other layers' pre-reviews go unseen", file: PRE, from: "    if (await findRun(paseo, layerRef, clone.projectId)) {", to: "    if (false) {" },
  {
    name: "the layers the pane showed are not compared",
    file: PRE,
    from: '  if (picked.join(",") !== numbers.join(",")) throw new Error("Stack の層が変わりました。読み込み直してから、もう一度押してください。");',
    to: "",
  },
  { name: "the layers are not checked to be stacked on each other", file: PRE, from: "    if (options.stack) await options.stack.verify(directory);", to: "" },
  { name: "a stack pre-review goes on to new commits", file: PRE, from: "    if (found?.run.stack) throw new Error(STACK_RESTART);", to: "" },
  {
    name: "a question does not say which pull request it is about",
    file: PRE,
    from: "found.run.stack ? `This question is about #${ref.number}, one of the pull requests you review.\\n\\n${text}` : text",
    to: "text",
  },
  { name: "the effort is not passed on", file: PRE, from: "    checked: top,\n    effort,\n", to: "    checked: top,\n" },
  {
    name: "the model and effort are checked only after the stack is read",
    file: PRE,
    from: "  await checkModel(paseo, provider, effort);\n  const { stack, position } = await prStack(ref);",
    to: "  const { stack, position } = await prStack(ref);",
  },
  {
    name: "the daemon's handler drops the effort",
    file: "index.server.ts",
    from: "startStackPrereview(paseo, ref, headSha, provider, numbers, effort ?? null)",
    to: "startStackPrereview(paseo, ref, headSha, provider, numbers)",
  },
  { name: "the stack is read without the changed lines", file: "server/stack.ts", from: "isDraft additions deletions viewerLatestReview", to: "isDraft viewerLatestReview" },
  { name: "no budget of lines", file: "shared/stack-run.ts", from: "lines + linesOf(layer) <= MAX_STACK_LINES", to: "true" },
  { name: "no cap on layers", file: "shared/stack-run.ts", from: "const count = Math.ceil(open.length / MAX_STACK_LAYERS);", to: "const count = 1;" },
];

const dir = mkdtempSync(join(realpathSync(tmpdir()), "pr-review-mutants-"));
const removeDir = () => rmSync(dir, { recursive: true, force: true });
process.on("exit", removeDir);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    removeDir();
    process.kill(process.pid, signal);
  });
}

/** A fresh copy of the plugin, sharing its node_modules, with `mutant` applied. Returns whether the stack tests pass on it. */
function testsPass(mutant) {
  const copy = join(dir, "plugin");
  rmSync(copy, { recursive: true, force: true });
  cpSync(plugin, copy, { recursive: true, filter: (source) => relative(plugin, source) !== "node_modules" });
  symlinkSync(join(plugin, "node_modules"), join(copy, "node_modules"), "dir");
  if (mutant) {
    const file = join(copy, mutant.file);
    const text = readFileSync(file, "utf8");
    if (text.split(mutant.from).length !== 2) throw new Error(`${mutant.name}: the code to break is not in ${mutant.file} exactly once.`);
    writeFileSync(file, text.replace(mutant.from, mutant.to));
  }
  const run = spawnSync(process.execPath, ["--import", "./test/helpers/setup.mjs", "--test", ...TESTS], { cwd: copy, encoding: "utf8" });
  return run.status === 0;
}

if (!testsPass(null)) {
  console.error("The stack tests fail on the plugin as it is; fix that first.");
  process.exit(1);
}
let missed = 0;
for (const mutant of MUTANTS) {
  const caught = !testsPass(mutant);
  if (!caught) missed += 1;
  console.log(`${caught ? "caught" : "MISSED"}: ${mutant.name}`);
}
console.log(`${MUTANTS.length - missed} of ${MUTANTS.length} breaks caught.`);
process.exitCode = missed > 0 ? 1 : 0;
