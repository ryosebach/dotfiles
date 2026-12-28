import assert from "node:assert/strict";
import test from "node:test";
import { citation, guide, guideRequest, ranges } from "../client/review-guide.ts";

const files = new Map([
  ["src/app.ts", ranges("@@ -6,3 +12,6 @@ function example\n@@ -14 +25 @@")],
  ["lib/app.ts", ranges("@@ -0,0 +1,50 @@")],
  ["api/client.ts", ranges("@@ -1 +1,3 @@")],
]);

test("only a positive explanation request can start following the speaker", () => {
  for (const input of ["移動しながら喋って", "コードを見せながら教えて", "解説してもらってもいい？", "このPRを順番に解説して。", "コードを読んで説明してください", "ハイライトしながら教えて", "変更点を、コードを見せながら順番に解説して。"])
    assert.ok(guideRequest(input), input);
  for (const input of ["解説できる？", "画面を動かさずに解説して", "解説してほしくない", "解説しないで", "自動移動を止めて", "これをマージして"])
    assert.equal(guideRequest(input), false, input);
});

test("only unambiguous citations in a shared hunk are eligible, with the correct side", () => {
  assert.deepEqual(citation("まず、src/app.ts の１２行目から１５行目。", files),
    { path: "src/app.ts", line: 12, end: 15, old: false });
  assert.deepEqual(citation("client.ts、変更前の1行目を削除", files),
    { path: "api/client.ts", line: 1, end: 1, old: true });
  assert.equal(citation("src/app.ts の 25 行目", files).line, 25);
  assert.equal(citation(" apiスラッシュclientドットtsの1行目", files).path, "api/client.ts");
  assert.equal(citation("srcスラッシュappドットティーエスの１２行目", files).path, "src/app.ts");
  for (const input of ["app.tsの13行目", "src/app.ts の 14行目から25行目", "lib/app.tsの1〜50行目", "src/app.tsの変更前の25行目",
    "src/app.ts の 24 行目", "src/app.ts の 12", "別のPRを開いて", "src/app.tsを開いて", "unknown.tsの1行目", "env.ts の1行目"])
    assert.equal(citation(input, files), undefined, input);
});

test("streaming speech moves at the end of a citation, not after the answer, and cancellation is final", () => {
  const controller = guide(3, "key", "head", files);
  assert.equal(controller.read("まず、src/app.ts の 12行"), undefined);
  const first = controller.read("まず、src/app.ts の 12行目");
  assert.equal(first.path, "src/app.ts");
  assert.equal(controller.read("まず、src/app.ts の 12行目です。"), undefined);
  const second = controller.read("まず、src/app.ts の 12行目です。次は client.ts の1〜3行目。");
  assert.equal(second.guide.end, 3);
  controller.close();
  assert.ok(first.guide.signal.aborted && second.guide.signal.aborted);
  assert.equal(controller.read("src/app.tsの13行目"), undefined);
});

test("jump to an actual change immediately and follow filenames even without spoken lines", () => {
  const locations = new Map([
    ["README.md", ranges("@@ -0,0 +1 @@\n+title")],
    ["src/foo.ts", ranges("@@ -10,3 +13,3 @@\n a\n-old\n+new\n tail")],
    ["gone.ts", ranges("@@ -4,2 +2 @@\n x\n-y")],
  ]);
  const auto = guide(3, "key", "sha", locations);
  const first = auto.start();
  assert.equal(first.path, "src/foo.ts");
  assert.equal(first.line, 14);
  assert.equal(first.guide.old, false);
  assert.equal(auto.read("foo.tsの14行目"), undefined);
  assert.equal(auto.read("次に、gone.tsの変更前の5行"), undefined);
  const file = auto.read("次に、gone.tsでは古い処理を消しています。");
  assert.equal(file.line, 5);
  assert.ok(file.guide.old);
  assert.equal(auto.read("次に、gone.tsでは古い処理を消しています。"), undefined);
  assert.equal(auto.read("foo.ts", true).line, 14);
  assert.equal(auto.next().path, "gone.ts");
  assert.equal(auto.next(), undefined);
  assert.equal(auto.start("src/foo.ts", 15).line, 15);
  assert.equal(auto.start("README.md").line, 1);
  auto.close();
  assert.equal(auto.start(), undefined);
});

test("one file has multiple stops, including distant hunks, pure deletions and long changes", () => {
  const patch = "@@ -1,3 +1,4 @@\n a\n-old\n+first\n x\n+second\n@@ -405 +405,0 @@\n-removed\n@@ -650,0 +650,18 @@\n" + "+new\n".repeat(18);
  const g = guide(1, "pr", "head", new Map([["src/very-long.ts", ranges(patch, 10)]]));
  assert.equal(g.start().line, 2);
  assert.equal(g.next().line, 4);
  const deleted = g.next();
  assert.ok(deleted.guide.old);
  assert.equal(deleted.line, 405);
  assert.equal(g.read("ポイント1"), undefined);
  assert.equal(g.read("次に、very-longの６５８行目では表示を検証します").line, 658);
  assert.equal(g.next().guide.end, 667);
  assert.equal(g.next(-1).line, 658);
  assert.equal(g.read("次は、651行目です。").line, 651);
  assert.equal(g.read("ポイント99、"), undefined);
  assert.equal(g.read("900行目"), undefined);
  g.close();
  assert.equal(g.atPoint(10), undefined);
});

test("natural topics follow the named change, not a number or an incidental mention", () => {
  const patch = "@@ -0,0 +1,2 @@\n+a\n+b\n@@ -1198,0 +1199,2 @@\n+x\n+y";
  const auto = guide(1, "pr", "sha", new Map([
    ["api/client.ts", ranges(patch, 40)],
    ["package.json", ranges(patch, 42)],
    ["src/app.ts", ranges(patch, 44)],
    ["server.ts", ranges("@@ -51 +51,0 @@\n-old", 46)],
  ]));
  assert.equal(auto.read("ポイント40、"), undefined);
  assert.equal(auto.read("まず、クライアント側では").path, "api/client.ts");
  assert.equal(auto.read("まず、クライアント側ではサーバーに送ります。"), undefined);
  assert.equal(auto.read("次に、パッケージ設定では依存を更新しました。").path, "package.json");
  for (const partial of ["の", "の１", "の１１９９行"])
    assert.equal(auto.read("アプリ本体" + partial), undefined);
  const later = auto.read("アプリ本体の１１９９行目では");
  assert.equal(later.path, "src/app.ts");
  assert.equal(later.line, 1199);
  assert.equal(auto.read("アプリ本体の1199行目では値を更新します。"), undefined);
  assert.equal(auto.read("最後にサーバーの変更前の51行目では").guide.old, true);
  assert.equal(auto.read("アプリ本体の900行目では"), undefined);
  auto.close();
  assert.equal(auto.read("アプリ本体では"), undefined);
});

test("a repeated label only moves to a line unique to one shared file", () => {
  const patch = "@@ -0,0 +5 @@\n+five";
  const auto = guide(1, "pr", "sha", new Map([
    ["src/client.ts", ranges(patch)],
    ["lib/client.ts", ranges(patch + "\n@@ -30,0 +31 @@\n+more", 2)],
  ]));
  assert.equal(auto.read("クライアントでは"), undefined);
  assert.equal(auto.read("クライアントの5行目では"), undefined);
  assert.equal(auto.read("クライアントの31行目では").path, "lib/client.ts");
});
