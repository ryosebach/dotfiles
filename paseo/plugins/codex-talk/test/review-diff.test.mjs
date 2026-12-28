import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { collect, reviewDiff } from "../client/review-diff.ts";
import { fileRequest, resolveFile } from "../client/review-move.ts";
import { asNote } from "../shared/context.ts";
import { reviewNote, reviewPart } from "../shared/review.ts";

function source(paths = ["src/a.ts", "lib/b.ts"]) {
  return {
    ref: { owner: "sample", repo: "app", host: "github.com", number: 17 },
    headSha: "a".repeat(40), truncated: false,
    files: paths.map(path => ({ path, hasPatch: true, generated: false, previousPath: null })),
    async load(path) { return { patch: "-" + path + "\n+return 2", stale: false }; },
  };
}

test("the whole PR is distinct from its cursor and excludes protected or unavailable patches", async () => {
  const pr = source(["src/a.ts", "lib/b.ts", "lock", "image", ".env", "renamed", "config", "failed", "large"]);
  pr.files[2].generated = true;
  pr.files[3].hasPatch = false;
  pr.files[5].previousPath = "old/.env.local";
  const reads = [];
  pr.load = async path => {
    reads.push(path);
    if (path === "failed") throw Error("private failure details");
    if (path === "config") return { patch: "本文".repeat(4000) + " password: example" };
    if (path === "large") return { patch: "文".repeat(99000) };
    return { patch: "+value " + "a".repeat(80) + "\n+change" };
  };
  const { parts, masked } = await collect(pr, 3, () => true);
  assert.deepEqual(reads, ["src/a.ts", "lib/b.ts", "config", "failed", "large"]);
  assert.equal(masked, 2);
  const value = reviewPart.parse(parts[0]);
  assert.equal(value.included, 2);
  assert.equal(value.total, 9);
  const note = reviewNote(value);
  assert.doesNotMatch(note, /password|example|\.env|renamed|aaaaaa|private failure|config/);
  assert.match(note, /生成物.*差分なし.*取得失敗.*上限/);
  assert.match(note, /src\/a.ts.*lib\/b.ts/);
  assert.match(asNote({ kind: "pr", number: 17, review: 3, pointed: true, line: 8, path: "a.ts" }), /【ここ】.*資料番号.*3/s);
  assert.throws(() => reviewNote({ ...value, files: [{ path: "c", patch: "token=example" }] }));
  assert.throws(() => reviewPart.parse({ ...value, files: [{ path: "../c", patch: "extra" }] }));
});

test("long patches are split safely, preserving every line and recording truncation", async () => {
  const pr = source(["main.ts"]);
  const patch = "+あ🌻\n".repeat(4100);
  pr.truncated = true;
  pr.load = async () => ({ patch });
  const { parts } = await collect(pr, 4, () => true);
  assert.ok(parts.length >= 3);
  for (const [index, part] of parts.entries()) {
    assert.equal(reviewPart.parse(part).part, index + 1);
    assert.equal(part.truncated, true);
    assert.equal(part.parts, parts.length);
    assert.ok(part.files.every(f => f.patch.isWellFormed()));
  }
  assert.equal(parts.flatMap(p => p.files).map(f => f.patch).join(""), patch);
});

test("only confirmed revisions are shared, once per call, with no late posts after leaving", async () => {
  const pr = source();
  let current = pr;
  const posted = [];
  const share = reviewDiff(async v => posted.push(v), () => current, () => {});
  const id = share.observe(pr);
  await flush();
  assert.deepEqual(posted, []);
  share.confirm(id);
  await flush();
  assert.equal(posted.length, 1);
  assert.match(share.status(id).detail, /2\/2/);
  share.observe();
  assert.equal(share.observe(pr), id);
  share.confirm(id);
  await flush();
  assert.equal(posted.length, 1);
  current = { ...pr, headSha: "b".repeat(40) };
  share.confirm(share.observe(current));
  await flush();
  assert.equal(posted.length, 2);
  current = { ...pr, ref: { ...pr.ref, repo: "other" } };
  share.confirm(share.observe(current));
  share.clear();
  await flush();
  assert.equal(posted.length, 2);
  share.confirm(share.observe(current));
  current = pr;
  await flush();
  assert.equal(posted.length, 2);
  pr.load = async () => ({ patch: null, stale: true });
  await assert.rejects(collect(pr, 8, () => true), /再読み込み/);
});

test("explicit requests resolve unique changed files and lines, including the file just discussed", () => {
  const pr = source(["src/a.ts", "lib/a.ts", "src/b.ts"]);
  const run = (text, reference) => resolveFile(fileRequest(text), pr, "lib/a.ts", reference);
  assert.deepEqual(run("src/a.ts の ４２行目へスクロールして。"), { path: "src/a.ts", headSha: pr.headSha, line: 42 });
  assert.equal(run("そのファイルを開いて", "src/a.ts の実装です").path, "src/a.ts");
  assert.equal(run("このファイルを見てください", "b.ts の変更").path, "src/b.ts");
  assert.equal(run("今のファイルを見てください", "b.ts").path, "lib/a.ts");
  assert.equal(run("B ドット ティーエスを開いて").path, "src/b.ts");
  assert.match(run("a.ts を開いて"), /複数/);
  assert.match(run("そのファイルを見て", "src/a.ts と b.ts"), /複数/);
  assert.match(run("other.ts を見て"), /指定/);
  for (const text of ["画面メモ b.ts を開いて", "b.tsを開かないで", "b.tsを開いていい？", "b.tsを開いてから承認して", "../a.tsを開いて", "b.tsの実装は？"])
    assert.equal(fileRequest(text), undefined, text);
});

test("spoken notes use short names and real rows without internal stop numbers", async () => {
  const pr = source();
  pr.load = async path => ({ patch: path === "src/a.ts"
    ? "@@ -1 +1,2 @@\n a\n+start\n@@ -400,0 +400,2 @@\n+x\n+y"
    : "@@ -50 +50,0 @@\n-end" });
  const { parts } = await collect(pr, 2, () => true);
  const note = reviewNote(reviewPart.parse(parts[0]));
  assert.match(note, /"呼び名":"a".*2行目.*400〜401行目.*"呼び名":"b".*変更前50行目/);
  assert.doesNotMatch(note, /ポイント|地点\d|案内番号/);
});

test("long source basenames also pass background collection and server part validation", async () => {
  const name = "src/find_all_archived_invoices_by_workspace_number.go";
  const pr = source([name, "config/" + "a".repeat(48) + ".ts", "other/.env", "src/private_key.go"]);
  const seen = [];
  pr.load = async path => {
    seen.push(path);
    return { patch: "@@ -0,0 +1 @@\n+return value", stale: false };
  };
  const result = await collect(pr, 1, () => true);
  assert.deepEqual(seen, [name]);
  assert.ok(result.locations.has(name));
  assert.ok(reviewNote(reviewPart.parse(result.parts[0])).includes(name));
});
