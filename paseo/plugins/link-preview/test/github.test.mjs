// Cards for the pages of an enterprise's own GitHub: which links get one, what `gh` is asked, and what
// is made of its answers. No GitHub is called: a function stands in for `gh`.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { PreviewError } from "../server/fetch.ts";
import { githubReader } from "../server/github.ts";
import { MAX_LINES, agoOf, codeOf, githubPageOf, messageOf, runState, splitsOf, tookOf } from "../shared/github.ts";

const HOST = "acme.ghe.com";
const R = `https://${HOST}/team/app`;
const SHA = "0123456789abcdef0123456789abcdef01234567";

/** What the plugin writes to its log, which the tests look at and do not print. */
let logged = [];
beforeEach(() => {
  logged = [];
  mock.method(console, "log", (line) => logged.push(line));
});
afterEach(() => mock.restoreAll());

test("a link names a repository, a commit, a file, a folder, a run of Actions or a discussion", () => {
  const cases = {
    [R]: { type: "repo" },
    [`${R}/`]: { type: "repo" },
    [`${R}.git`]: { type: "repo" },
    [`${R}?tab=readme-ov-file#usage`]: { type: "repo" },
    [`${R}/commit/abc1234`]: { type: "commit", sha: "abc1234" },
    [`${R}/commit/${SHA}#diff-1`]: { type: "commit", sha: SHA },
    [`${R}/blob/main/src/a.ts`]: { type: "file", at: ["main", "src", "a.ts"], lines: null, anchor: null },
    [`${R}/blob/main/src/a.ts#L10`]: { type: "file", at: ["main", "src", "a.ts"], lines: [10, 10], anchor: null },
    [`${R}/blob/main/src/a.ts?plain=1#L10-L20`]: { type: "file", at: ["main", "src", "a.ts"], lines: [10, 20], anchor: null },
    [`${R}/blame/main/a.ts#L20C3-L10C8`]: { type: "file", at: ["main", "a.ts"], lines: [10, 20], anchor: null },
    [`${R}/blob/main/docs/%E8%A8%AD%E8%A8%88.md#%E7%9B%AE%E7%9A%84`]: { type: "file", at: ["main", "docs", "設計.md"], lines: null, anchor: "目的" },
    [`${R}/tree/main`]: { type: "folder", at: ["main"] },
    [`${R}/tree/main/docs/adr`]: { type: "folder", at: ["main", "docs", "adr"] },
    [`${R}/actions/runs/123`]: { type: "run", run: "123", job: null },
    [`${R}/actions/runs/123/attempts/2`]: { type: "run", run: "123", job: null },
    [`${R}/actions/runs/123/job/456?pr=7#step:3:1`]: { type: "run", run: "123", job: "456" },
    [`${R}/discussions/12#discussioncomment-3`]: { type: "discussion", number: 12 },
  };
  for (const [href, page] of Object.entries(cases)) assert.deepEqual(githubPageOf(href), { host: HOST, owner: "team", repo: "app", ...page }, href);
});

test("other pages, and other hosts, are not taken for one", () => {
  for (const path of [
    ...["/pull/1", "/pull/1/files", "/pull/1/commits/abc1234", "/issues/2", "/issues", "/milestone/3", "/actions", "/actions/runs", "/actions/runs/x", "/actions/workflows/ci.yml"],
    ...["/commit", "/commit/main", "/commit/abc1234.patch", "/commits/main", "/blob/main", "/tree", "/discussions", "/discussions/0", "/releases/tag/v1", "/wiki"],
  ]) {
    assert.equal(githubPageOf(`${R}${path}`), null, path);
  }
  for (const href of [
    ...["https://github.com/team/app", "https://acme.ghe.com.example.com/team/app", "https://a.b.ghe.com/team/app", "https://ghe.com/team/app", "https://acme-ghe.com/team/app"],
    ...["http://acme.ghe.com/team/app", "https://acme.ghe.com:8443/team/app", "https://me@acme.ghe.com/team/app", "https://acme.ghe.com/", "https://acme.ghe.com/team", "https://acme.ghe.com/a%20b/app"],
    ...["https://acme.ghe.com/team/app/blob/main/%E0%A4%A", "not a url"],
  ]) {
    assert.equal(githubPageOf(href), null, href);
  }
});

test("every way to part a branch from a path is tried, except behind a full commit", () => {
  assert.deepEqual(splitsOf(githubPageOf(`${R}/blob/feat/x/README.md`)), [
    { ref: "feat", path: "x/README.md" },
    { ref: "feat/x", path: "README.md" },
  ]);
  // A folder's path can be empty: the whole address is then the branch.
  assert.deepEqual(splitsOf(githubPageOf(`${R}/tree/feat/x`)), [
    { ref: "feat", path: "x" },
    { ref: "feat/x", path: "" },
  ]);
  assert.deepEqual(splitsOf(githubPageOf(`${R}/blob/${SHA}/a/b/c.ts`)), [{ ref: SHA, path: "a/b/c.ts" }]);
  assert.equal(splitsOf(githubPageOf(`${R}/blob/a/b/c/d/e/f/g/h.ts`)).length, 5);
});

const file = (count) => `${Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n")}\n`;

test("the lines linked come with two around them while there is room, and a long stretch is cut", () => {
  assert.deepEqual(codeOf(file(30), [10, 11]), { first: 8, lines: ["line 8", "line 9", "line 10", "line 11", "line 12", "line 13"], linked: [10, 11], rest: 0 });
  // At the ends of the file there are fewer around them.
  assert.deepEqual(codeOf(file(30), [1, 1]), { first: 1, lines: ["line 1", "line 2", "line 3"], linked: [1, 1], rest: 0 });
  assert.deepEqual(codeOf(file(30), [30, 30]), { first: 28, lines: ["line 28", "line 29", "line 30"], linked: [30, 30], rest: 0 });
  for (const count of [11, 12]) {
    const code = codeOf(file(60), [20, 20 + count - 1]);
    assert.equal(code.lines.length, MAX_LINES, `${count} lines`);
    assert.ok(code.lines.includes("line 20") && code.lines.includes(`line ${20 + count - 1}`), `${count} lines`);
    assert.equal(code.rest, 0);
  }
  const cut = codeOf(file(60), [20, 39]);
  assert.deepEqual([cut.first, cut.lines.length, cut.linked, cut.rest], [20, MAX_LINES, [20, 39], 8]);
  // Lines past the end are not counted, and a link to none the file has shows nothing.
  assert.deepEqual(codeOf(file(30), [25, 90]).linked, [25, 30]);
  assert.equal(codeOf(file(30), [31, 40]), null);
});

test("without lines the start of the file is shown, and shared indentation goes", () => {
  const head = codeOf(file(30), null);
  assert.deepEqual([head.first, head.lines.length, head.linked, head.rest], [1, MAX_LINES, null, 18]);
  assert.equal(codeOf("", null), null);
  assert.deepEqual(codeOf("func a() {\n\t\tif b {\r\n\n\t\t\treturn\n\t\t}\n}\n", [2, 5]).lines, ["func a() {", "    if b {", "", "      return", "    }", "}"]);
  assert.deepEqual(codeOf(`${"x\n".repeat(20)}${"\t\tif b {\n\t\t\treturn\n\t\t}\n".repeat(4)}`, [21, 32]).lines.slice(0, 3), ["if b {", "  return", "}"]);
});

test("a commit message loses the trailers it ends in, and nothing else", () => {
  assert.deepEqual(messageOf("feat: add it\n\nWhy: it was missing.\nAnd more.\n\nCo-authored-by: A <a@example.com>\nSigned-off-by: B"), {
    title: "feat: add it",
    body: "Why: it was missing.\nAnd more.",
  });
  assert.deepEqual(messageOf("only a title\n"), { title: "only a title", body: "" });
  assert.deepEqual(messageOf("t\n\nCo-authored-by: A"), { title: "t", body: "" });
});

test("times and states are put into words", () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  assert.equal(agoOf("2026-12-26T11:59:40Z", now), "たった今");
  assert.equal(agoOf("2026-12-26T11:15:00Z", now), "45 分前");
  assert.equal(agoOf("2026-12-25T12:00:00Z", now), "1 日前");
  assert.match(agoOf("2026-01-10T12:00:00Z", now), /^2026\/1\/1[01]$/);
  assert.equal(agoOf(null, now), null);
  assert.equal(tookOf("2026-12-26T00:00:00Z", "2026-12-26T00:00:48Z"), "48 秒");
  assert.equal(tookOf("2026-12-26T00:00:00Z", "2026-12-26T00:03:12Z"), "3 分 12 秒");
  assert.equal(tookOf("2026-12-26T00:00:00Z", "2026-12-26T01:05:30Z"), "1 時間 5 分");
  assert.equal(tookOf("2026-12-26T00:00:00Z", null), null);
  assert.deepEqual(runState("completed", "success"), { tone: "good", label: "成功" });
  assert.deepEqual(runState("completed", "failure"), { tone: "bad", label: "失敗" });
  assert.deepEqual(runState("completed", "cancelled"), { tone: "quiet", label: "キャンセル" });
  assert.deepEqual(runState("in_progress", null), { tone: "busy", label: "実行中" });
  assert.deepEqual(runState("queued", null), { tone: "busy", label: "待機中" });
});

/**
 * Stands in for `gh`: logged in to `hosts`, answering a GraphQL call with `repository` and a REST call
 * by its path. `calls` has the arguments of each call.
 */
function fakeGh({ hosts = [HOST, "github.com"], repository = null, rest = {} } = {}) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "auth") return JSON.stringify({ hosts: Object.fromEntries(hosts.map((host) => [host, [{ state: "success" }]])) });
    if (args[1] === "graphql") return JSON.stringify({ data: { repository: typeof repository === "function" ? repository(args) : repository } });
    const path = args[args.length - 1];
    if (!(path in rest)) throw Object.assign(new Error("gh failed"), { code: 1, stderr: "gh: Not Found (HTTP 404)" });
    return JSON.stringify(rest[path]);
  };
  return { calls, asked: () => calls.filter((args) => args[0] === "api"), preview: githubReader(run) };
}
/** The values a call passes to its query, by name, with the option each is passed with. */
const passed = (args) => {
  const values = {};
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] !== "-f" && args[index] !== "-F") continue;
    const [name, ...value] = args[index + 1].split("=");
    values[name] = [args[index], value.join("=")];
  }
  return values;
};

test("lines of a file on a branch with a slash in its name", async () => {
  const gh = fakeGh({ repository: { at0: null, at1: { __typename: "Blob", text: file(30) }, at2: null } });
  const shown = await gh.preview(`${R}/blob/feat/x/src/a.ts#L10-L11`);
  assert.deepEqual(shown, {
    kind: "github",
    page: "file",
    url: `${R}/blob/feat/x/src/a.ts#L10-L11`,
    place: "team/app · acme.ghe.com",
    title: "src/a.ts",
    state: null,
    section: null,
    description: null,
    code: { first: 8, lines: ["line 8", "line 9", "line 10", "line 11", "line 12", "line 13"], linked: [10, 11], rest: 0 },
    facts: ["feat/x", "10〜11 行目"],
  });
  const [call] = gh.asked();
  assert.deepEqual(call.slice(0, 4), ["api", "graphql", "--hostname", HOST]);
  const { query, ...values } = passed(call);
  assert.deepEqual(values, { owner: ["-f", "team"], repo: ["-f", "app"], at0: ["-f", "feat:x/src/a.ts"], at1: ["-f", "feat/x:src/a.ts"], at2: ["-f", "feat/x/src:a.ts"] });
  assert.match(query[1], /^query\(\$owner: String!, \$repo: String!, \$at0: String!, \$at1: String!, \$at2: String!\)/);
});

test("what a link says is passed as text: it is no part of the query, and names no file to read", async () => {
  const gh = fakeGh({ repository: { at0: { __typename: "Blob", text: "x\n" } } });
  const name = '@~/.netrc") { evil } #';
  await gh.preview(`${R}/blob/@main/${encodeURIComponent(name)}`);
  const { query, at0 } = passed(gh.asked()[0]);
  assert.deepEqual(at0, ["-f", `@main:${name}`]);
  assert.doesNotMatch(query[1], /evil|netrc|@/);
});

test("a file without lines: code from its start, prose from the heading linked, and nothing of what is not text", async () => {
  const blob = (text) => fakeGh({ repository: { at0: { __typename: "Blob", text } } });
  const code = await blob(file(30)).preview(`${R}/blob/${SHA}/a.ts`);
  assert.deepEqual([code.code.first, code.code.linked, code.code.rest, code.facts], [1, null, 18, ["0123456"]]);

  const text = "---\nname: x\ndescription: not this\n---\n# 設計\n\n全体の話。\n\n## 目的\n\n`gh` で読む。\n";
  const whole = await blob(text).preview(`${R}/blob/main/docs/design.md`);
  assert.deepEqual([whole.title, whole.section, whole.description, whole.code], ["docs/design.md", "設計", "全体の話。", null]);
  const part = await blob(text).preview(`${R}/blob/main/docs/design.md#%E7%9B%AE%E7%9A%84`);
  assert.deepEqual([part.section, part.description], ["目的", "`gh` で読む。"]);
  // Lines of prose are shown as lines, and a text without headings has no section.
  assert.equal((await blob(text).preview(`${R}/blob/main/docs/design.md?plain=1#L5`)).code.linked[0], 5);
  const plain = await blob("---\nname: x\n---\nただの文。\n").preview(`${R}/blob/main/a.md`);
  assert.deepEqual([plain.section, plain.description], [null, "ただの文。"]);

  assert.match((await blob(null).preview(`${R}/blob/main/logo.png`)).description, /文字で書かれたファイルではない/);
  assert.match((await blob(file(3)).preview(`${R}/blob/main/a.ts#L9`)).description, /このファイルにありません/);
});

test("a folder, or a branch, by what is in it", async () => {
  const entries = [
    { name: "a.ts", type: "blob" },
    { name: "docs", type: "tree" },
  ];
  const folder = await fakeGh({ repository: { at0: { __typename: "Tree", entries }, at1: null } }).preview(`${R}/tree/main/src`);
  assert.deepEqual([folder.page, folder.title, folder.description, folder.facts], ["folder", "src", "docs/、a.ts", ["main", "2 件"]]);
  const branch = await fakeGh({ repository: { at0: null, at1: { __typename: "Tree", entries } } }).preview(`${R}/tree/feat/x`);
  assert.deepEqual([branch.title, branch.facts], ["feat/x", ["2 件"]]);
  // GitHub opens a folder at the address of a file too.
  assert.equal((await fakeGh({ repository: { at0: { __typename: "Tree", entries } } }).preview(`${R}/blob/main/src`)).page, "folder");
});

test("a commit by its message, its checks and its size", async () => {
  const object = {
    oid: SHA,
    message: "fix: stop it\n\n- one\n- two\n\nCo-authored-by: A <a@example.com>",
    committedDate: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    additions: 28,
    deletions: 147,
    changedFilesIfAvailable: 15,
    author: { name: "A B", user: { login: "ab" } },
    statusCheckRollup: { state: "FAILURE" },
  };
  const gh = fakeGh({ repository: { object } });
  const shown = await gh.preview(`${R}/commit/0123456`);
  assert.deepEqual(
    [shown.title, shown.state, shown.description, shown.facts],
    ["fix: stop it", { tone: "bad", label: "CI 失敗" }, "• one • two", ["0123456", "ab", "+28 −147", "15 ファイル", "3 時間前"]],
  );
  assert.deepEqual(passed(gh.asked()[0]).sha, ["-f", "0123456"]);
  const plain = await fakeGh({ repository: { object: { ...object, message: "x", author: { name: "A B", user: null }, changedFilesIfAvailable: null, statusCheckRollup: null } } }).preview(`${R}/commit/0123456`);
  assert.deepEqual([plain.state, plain.description, plain.facts.slice(0, 3)], [null, null, ["0123456", "A B", "+28 −147"]]);
  // An object of that name that is no commit, such as a file's, answers with none of a commit's fields.
  await assert.rejects(fakeGh({ repository: { object: {} } }).preview(`${R}/commit/0123456`), /見つかりませんでした/);
});

test("a run of Actions by how it ended, with the jobs it failed in", async () => {
  const runs = "repos/team/app/actions/runs/123";
  const run = { name: "CI", display_title: "feat: add it", status: "completed", conclusion: "failure", head_branch: "feat/x", run_started_at: "2026-12-26T00:00:00Z", updated_at: "2026-12-26T00:03:12Z" };
  const jobs = ["a", "b", "c", "d"].map((name) => ({ name, conclusion: "failure" }));
  const failed = await fakeGh({ rest: { [runs]: run, [`${runs}/jobs?filter=latest&per_page=100`]: { jobs: [{ name: "ok", conclusion: "success" }, ...jobs] } } }).preview(`${R}/actions/runs/123`);
  assert.deepEqual([failed.title, failed.state.label, failed.description], ["feat: add it", "失敗", "失敗したジョブ：a、b、c ほか 1 件"]);
  assert.deepEqual(failed.facts.slice(0, 3), ["CI", "feat/x", "3 分 12 秒"]);
  // The card does without the jobs when they cannot be read, and asks for none when all went well.
  assert.equal((await fakeGh({ rest: { [runs]: run } }).preview(`${R}/actions/runs/123`)).description, null);
  const good = fakeGh({ rest: { [runs]: { ...run, conclusion: "success" } } });
  assert.equal((await good.preview(`${R}/actions/runs/123`)).state.label, "成功");
  assert.deepEqual(good.asked(), [["api", "--hostname", HOST, runs]]);
  // A run that is not over has taken no time yet.
  const going = await fakeGh({ rest: { [runs]: { ...run, status: "in_progress", conclusion: null } } }).preview(`${R}/actions/runs/123`);
  assert.equal(going.state.label, "実行中");
  assert.equal(going.facts.length, 3);
});

test("a job by the step it failed in", async () => {
  const job = { name: "test", workflow_name: "CI", head_branch: "main", status: "completed", conclusion: "failure", started_at: "2026-12-26T00:00:00Z", completed_at: "2026-12-26T00:00:48Z" };
  const steps = [
    { name: "Set up", conclusion: "success" },
    { name: "Run tests", conclusion: "failure" },
  ];
  const shown = await fakeGh({ rest: { "repos/team/app/actions/jobs/456": { ...job, steps } } }).preview(`${R}/actions/runs/123/job/456`);
  assert.deepEqual([shown.page, shown.title, shown.state.label, shown.description, shown.facts.slice(0, 2)], ["run", "CI / test", "失敗", "失敗した手順：Run tests", ["main", "48 秒"]]);
});

test("a discussion, and whether a question is answered", async () => {
  const discussion = { title: "どうする？", body: "## 背景\n\n**困って**いる。\n", isAnswered: false, updatedAt: new Date().toISOString(), category: { name: "Q&A", isAnswerable: true }, author: { login: "ab" }, comments: { totalCount: 2 } };
  const gh = fakeGh({ repository: { discussion } });
  const shown = await gh.preview(`${R}/discussions/12`);
  assert.deepEqual([shown.title, shown.state, shown.description, shown.facts], ["どうする？", { tone: "busy", label: "未回答" }, "困っている。", ["Q&A", "ab", "コメント 2", "更新 たった今"]]);
  assert.deepEqual(passed(gh.asked()[0]).number, ["-F", "12"]);
  assert.equal((await fakeGh({ repository: { discussion: { ...discussion, isAnswered: true } } }).preview(`${R}/discussions/12`)).state.label, "回答済み");
  assert.equal((await fakeGh({ repository: { discussion: { ...discussion, category: { name: "雑談", isAnswerable: false } } } }).preview(`${R}/discussions/12`)).state, null);
});

test("a repository by its description, under the host alone", async () => {
  const repository = { nameWithOwner: "team/app", description: "An app", visibility: "PRIVATE", isArchived: true, pushedAt: null, primaryLanguage: { name: "Go" } };
  const shown = await fakeGh({ repository }).preview(R);
  assert.deepEqual([shown.place, shown.title, shown.description, shown.facts], [HOST, "team/app", "An app", ["非公開", "アーカイブ済み", "Go"]]);
});

test("a host gh is not logged in to is not asked, and a login made since is seen within a minute", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const hosts = ["github.com"];
    const gh = fakeGh({ hosts, repository: { nameWithOwner: "team/app" } });
    await assert.rejects(gh.preview(R), /ログインしていません/);
    hosts.push(HOST);
    mock.timers.tick(31_000);
    await assert.rejects(gh.preview(R), PreviewError);
    assert.deepEqual(gh.calls, [["auth", "status", "--json", "hosts"]], "nothing but who is logged in was asked");
    mock.timers.tick(31_000);
    assert.equal((await gh.preview(R)).title, "team/app");
    // From then on the host is known.
    mock.timers.tick(3_600_000);
    await gh.preview(R);
    assert.equal(gh.calls.filter((args) => args[0] === "auth").length, 2);
  } finally {
    mock.timers.reset();
  }
});

test("what cannot be read gives no card, and the log does not say what was linked", async () => {
  await assert.rejects(fakeGh({ repository: { at0: null } }).preview(`${R}/blob/main/hidden-plans.ts`), PreviewError);
  await assert.rejects(fakeGh().preview(`${R}/tree/hidden-plans`), PreviewError);
  await assert.rejects(fakeGh().preview(`${R}/actions/runs/123`), (error) => error instanceof PreviewError && !/HTTP|gh failed/.test(error.message));
  await assert.rejects(fakeGh().preview("https://example.com/"), PreviewError);
  assert.deepEqual([...new Set(logged)], [`[link-preview] ${HOST} gh no card`, `[link-preview] ${HOST} gh HTTP 404`]);
});

test("every call is a read, and a link is asked about once in a while", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const run = { display_title: "t", status: "completed", conclusion: "failure" };
    const gh = fakeGh({ repository: { nameWithOwner: "team/app" }, rest: { "repos/team/app/actions/runs/1": run } });
    await Promise.all([gh.preview(R), gh.preview(R), gh.preview(`${R}/actions/runs/1`)]);
    mock.timers.tick(59_000);
    await gh.preview(R);
    assert.equal(gh.asked().filter((args) => args[1] === "graphql").length, 1);
    mock.timers.tick(2_000);
    await gh.preview(R);
    assert.equal(gh.asked().filter((args) => args[1] === "graphql").length, 2);
    for (const args of gh.calls) {
      assert.ok(!args.some((arg) => /mutation|^(?:-X|--method|--input)/.test(arg)), args.join(" "));
      // `gh api` turns a call with fields into a POST, which is right for GraphQL alone.
      if (args[0] === "api" && args[1] !== "graphql") assert.equal(args.length, 4, args.join(" "));
    }
  } finally {
    mock.timers.reset();
  }
});
