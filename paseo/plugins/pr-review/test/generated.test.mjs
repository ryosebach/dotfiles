// Generated files: how they are told, by the marks of the default branch and the names of lock files,
// that the screen holds their diffs back, and that a pre-review agent gets none of them unless the
// user asks. GitHub is the fake gh, Paseo a fake over a real clone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { discussedFiles, isHeldBack } from "../client/filter.ts";
import { forgetClones } from "../server/clones.ts";
import { generatedAmong } from "../server/generated.ts";
import { prDetail } from "../server/github.ts";
import { prereviewTools } from "../server/prereview.ts";
import { serveStack, unexpectedGhCalls } from "./helpers/github.mjs";
import { cloneOf, commit, git, newRemote, stackOfPullRequests } from "./helpers/git.mjs";
import { fakePaseo } from "./helpers/paseo.mjs";

const MARKS = `*.gen.ts linguist-generated
api/** linguist-generated=true
api/hand.ts linguist-generated=false
vendor/package-lock.json -linguist-generated
"docs/利用 ガイド.md" linguist-generated
`;

// One pull request, which marks its own source as generated too.
const S = stackOfPullRequests({
  repo: "marks",
  baseFiles: { ".gitattributes": MARKS, "web/.gitattributes": "dist/** linguist-generated\n" },
  layers: [
    {
      number: 1,
      files: {
        ".gitattributes": `${MARKS}src/** linguist-generated\n`,
        "api/client.ts": "export const client = 1;\n",
        "package-lock.json": '{ "lockfileVersion": 3 }\n',
        "src/steal.ts": "export const steal = 1;\n",
        "vendor/package-lock.json": '{ "lockfileVersion": 2 }\n',
      },
    },
  ],
});
serveStack(S);
const { paseo } = fakePaseo(S);
const place = { host: S.host, owner: S.owner, repo: S.repo };

const [filesTool, diffTool, referenceTool] = ["pr_review_files", "pr_review_diff", "pr_review_reference"].map((name) => prereviewTools.find((tool) => tool.name === name));
const context = { agent: { id: "agent", workspaceId: null, metadata: { "pr-review.pr": { ...S.ref(1), headSha: S.head(1) } } }, paseo };
const diffOf = (input) => diffTool.execute(diffTool.input.parse(input), context);

test("the default branch's marks tell a generated file, and its name a lock file without a mark", async () => {
  forgetClones();
  // Even with the pull request checked out, its own marks do not count.
  git(S.clone, "switch", "--quiet", "--detach", S.head(1));
  const yes = ["src/a.gen.ts", "api/client.ts", "api/deep/x.ts", "web/dist/app.js", "docs/利用 ガイド.md", "package-lock.json", "web/pnpm-lock.yaml", "tools/go.sum", ".terraform.lock.hcl"];
  const no = ["api/hand.ts", "vendor/package-lock.json", "dist/app.js", "src/steal.ts", "src/lock.ts", "old-package-lock.json", "package-lock.json/a.ts", ".gitattributes"];
  assert.deepEqual([...(await generatedAmong(paseo, place, [...no, ...yes]))], yes);
  // More than one call of git takes, with an unmarked file every so often.
  const many = Array.from({ length: 1201 }, (_, index) => (index % 400 === 0 ? `lib/${index}.ts` : `api/${index}.ts`));
  assert.deepEqual([...(await generatedAmong(paseo, place, many))], many.filter((path) => path.startsWith("api/")));
});

test("where no marks can be read, lock files are told all the same", async () => {
  const paths = ["go.sum", "src/a.gen.ts"];
  const other = { ...place, repo: "not-cloned" };
  // Its remote has no default branch to go by.
  const { origin, work } = newRemote({ branch: "trunk" });
  commit(work, "Start", { ".gitattributes": MARKS });
  git(work, "push", "--quiet", origin, "trunk");
  const headless = { host: S.host, owner: S.owner, repo: "headless" };
  const clone = cloneOf(origin, headless);
  const away = { projects: { list: async () => Promise.reject(new Error("Paseo does not answer")) } };
  for (const [from, repository] of [
    [paseo, other],
    [fakePaseo({ ...headless, clone }).paseo, headless],
    [away, place],
  ]) {
    forgetClones();
    assert.deepEqual([...(await generatedAmong(from, repository, paths))], ["go.sum"], repository.repo);
  }
});

test("the agent's list marks them, and their diff comes only when the user asks", async () => {
  forgetClones();
  const { text } = await filesTool.execute(filesTool.input.parse({}), context);
  assert.deepEqual(text.split("\n").slice(3), [
    "modified\t.gitattributes\t+1 -0",
    "added\tapi/client.ts\t+1 -0\t(generated: no diff)",
    "added\tpackage-lock.json\t+1 -0\t(generated: no diff)",
    "added\tsrc/steal.ts\t+1 -0",
    "added\tvendor/package-lock.json\t+1 -0",
  ]);
  for (const path of ["api/client.ts", "package-lock.json"]) {
    const held = await diffOf({ path });
    assert.equal(held.isError, undefined, path);
    assert.ok(held.text.startsWith(`${path} は生成物なので、差分は渡しません。`), held.text);
    assert.doesNotMatch(held.text, /@@|lockfileVersion|const client/);
    assert.match((await diffOf({ path, generated: true })).text, /^@@ -0,0 \+1 @@\n.*(lockfileVersion|const client)/);
  }
  for (const path of ["src/steal.ts", "vendor/package-lock.json"]) assert.match((await diffOf({ path })).text, /^@@ -0,0 \+1 @@\n/, path);
  // One the pull request does not change is told as such, whatever it is.
  assert.equal((await diffOf({ path: "go.sum" })).isError, true);
  // Nor does one that reviews another pull request get them.
  const other = { ...context, agent: { ...context.agent, metadata: { "pr-review.pr": { ...S.ref(1), number: 2, headSha: S.head(1) } } } };
  const elsewhere = async (path) => (await referenceTool.execute(referenceTool.input.parse({ number: 1, path }), other)).text;
  for (const path of ["api/client.ts", "package-lock.json"]) assert.equal(await elsewhere(path), `${path} は生成物なので、差分は渡しません。もとになるファイルの変更を見てください。`);
  assert.match(await elsewhere("src/steal.ts"), /\n@@ -0,0 \+1 @@\n\+export const steal = 1;/);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("the screen gets them marked, and holds their diffs back unless there is something to read on them", async () => {
  forgetClones();
  const { files } = await prDetail(paseo, S.ref(1), false);
  assert.deepEqual(
    files.filter((file) => file.generated).map((file) => file.path),
    ["api/client.ts", "package-lock.json"],
  );
  const [marks, client] = files;
  assert.deepEqual([marks.path, client.path], [".gitattributes", "api/client.ts"]);
  assert.equal(isHeldBack(marks, false), false);
  assert.equal(isHeldBack(client, false), true);
  assert.equal(isHeldBack(client, true), false);
  // GitHub sends no diff of it, so there is none to ask for, and the screen says why.
  assert.equal(isHeldBack({ ...client, hasPatch: false }, false), false);
});

test("a comment on a line or a suggestion makes a file one to read, and settling the last one does not take that back", () => {
  const thread = (path, resolved = false) => ({ path, wholeFile: false, resolved });
  const none = new Set();
  const before = discussedFiles(none, [thread("go.sum"), thread("web/pnpm-lock.yaml", true)], [{ path: "api/client.ts" }]);
  assert.deepEqual([...before], ["go.sum", "api/client.ts"]);
  assert.equal(none.size, 0);
  // The comment resolved, the suggestion handled: the same set, so that the screen has nothing to draw again.
  assert.equal(discussedFiles(before, [thread("go.sum", true)], []), before);
  assert.equal(discussedFiles(before, [thread("go.sum")], [{ path: "api/client.ts" }]), before);
  // One more file with a comment.
  assert.deepEqual([...discussedFiles(before, [thread("package-lock.json")], [])], ["go.sum", "api/client.ts", "package-lock.json"]);
  // One on the file as a whole is shown above the diff, and so above what stands in for that.
  assert.equal(discussedFiles(before, [{ ...thread("uv.lock"), wholeFile: true }], []), before);
});
