// The door the other plugins of this setup open the page with every workspace's jobs through
// (client/door.ts): where it is put, what it opens, what it refuses, and what its cleanup takes away.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { openDoor, registerVoiceBoard, registerVoiceJob } from "../client/door.ts";

/** A door on `realm`, opening screens into `opened`. */
function setup(realm = {}) {
  const opened = [];
  const close = openDoor(realm, "overview", (target) => opened.push(target));
  return { realm, opened, close };
}

test("the door is where extra-shortcuts looks, and opens the page with its params", () => {
  const { realm, opened } = setup();
  const page = { screenId: "overview", params: { filter: "all", parent: "wks_1" } };
  realm.__paseoPluginDoors["job-board"].openScreen(page);
  assert.deepEqual(opened, [page]);
});

test("another screen is refused, and nothing opens", () => {
  const { realm, opened } = setup();
  assert.throws(() => realm.__paseoPluginDoors["job-board"].openScreen({ screenId: "prs", params: {} }), /no screen "prs"/);
  assert.deepEqual(opened, []);
});

test("the doors of other plugins stay, and a holder that is no object gives way to one", () => {
  const other = { openScreen() {} };
  const { realm } = setup({ __paseoPluginDoors: { "pr-review": other } });
  assert.equal(realm.__paseoPluginDoors["pr-review"], other);
  for (const odd of ["not doors", null, 1]) {
    const { realm: replaced } = setup({ __paseoPluginDoors: odd });
    assert.equal(typeof replaced.__paseoPluginDoors["job-board"].openScreen, "function", String(odd));
  }
});

test("a cleanup takes away its own door, and leaves one that took its place", () => {
  const realm = {};
  const first = setup(realm);
  // The plugin loaded again before the first cleanup ran.
  const second = setup(realm);
  first.close();
  realm.__paseoPluginDoors["job-board"].openScreen({ screenId: "overview", params: {} });
  assert.deepEqual([first.opened.length, second.opened.length], [0, 1], "the newer door stays, and is the one that opens");
  second.close();
  assert.equal(realm.__paseoPluginDoors["job-board"], undefined);
});

test("voice reads only marked text in the open detail and stops when covered or closed", async (t) => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      return name === "react-native" ? { url: "data:text/javascript,export const Platform={OS:'web'}", shortCircuit: true } : next(name, context);
    },
  });
  const { visibleJobText } = await import("../client/web.ts");
  hooks.deregister();
  const { realm, close } = setup();
  const read = realm.__paseoPluginDoors["job-board"].getVoiceContext;
  const part = (top) => ({
    getAttribute: () => "job-voice-text",
    clientWidth: 90, scrollWidth: 90, clientHeight: 10, scrollHeight: 10,
    getBoundingClientRect: () => ({ left: 5, right: 95, top, bottom: top + 10 }),
    contains: (y) => y >= top && y <= top + 10,
  });
  const dialog = {
    ...part(50),
    firstElementChild: { contains: () => false, querySelectorAll: () => [{ ...part(0), innerText: "#17 件名" }] },
    contains: (y) => typeof y === "number",
    querySelectorAll(selector) {
      assert.equal(selector, '[data-testid="job-voice-text"],[data-testid="job-voice-checked"],[data-testid="job-voice-unchecked"]');
      return [{ ...part(10), innerText: "見えている説明" },
        { ...part(30), innerText: "項目 1", getAttribute: () => "job-voice-checked" },
        { ...part(50), innerText: "項目 2", getAttribute: () => "job-voice-unchecked" },
        { ...part(200), get innerText() { assert.fail("off screen"); } }];
    },
    get innerText() { assert.fail("reply field"); },
  };
  const node = { ...part(20), closest: () => dialog };
  globalThis.document = {
    hasFocus: () => true,
    elementFromPoint: (_, y) => y < 100 ? y : -1,
  };
  t.after(() => { delete globalThis.document; });
  assert.equal(read(), null);
  const job = { kind: "job", number: 17, workspaceId: "workspace", hostId: "local" };
  const leave = registerVoiceJob(() => {
    const text = visibleJobText(node, "件名");
    return text === null ? null : { ...job, text };
  });
  t.after(leave);
  assert.deepEqual(read(), { ...job, text: "件名\n見えている説明\n確認済み 項目 1\n未確認 項目 2" });
  const other = registerVoiceJob(() => assert.fail("overlap"));
  assert.equal(read(), null);
  other();
  globalThis.document.hasFocus = () => false;
  assert.equal(read(), null);
  globalThis.document.hasFocus = () => true;
  const hit = globalThis.document.elementFromPoint;
  globalThis.document.elementFromPoint = () => null;
  assert.equal(read(), null);
  globalThis.document.elementFromPoint = hit;
  leave();
  assert.equal(read(), null);
  close();
});

test("voice moves only on a unique matching board, never through an unrelated dialog", t => {
  const { realm, close } = setup();
  const { navigateVoice: go, getVoiceList: list } = realm.__paseoPluginDoors["job-board"];
  const calls = [];
  const board = { hostId: "mac", workspaceId: null, open: id => { calls.push(id); return "詳細"; }, titles: () => "一覧" };
  t.after(registerVoiceBoard(board));
  t.after(registerVoiceBoard({ ...board, workspaceId: "ws", open: id => "パネル " + id }));
  assert.equal(list("mac"), "一覧");
  assert.equal(list("remote"), undefined);
  assert.equal(go("mac", null, 5), "詳細");
  assert.equal(go("mac", "ws", 5), "パネル 5");
  for (const invalid of [0, -1, 2.4, "answer", "done", "agree", "later", "undo", "link", "next", "close"]) {
    assert.equal(go("mac", null, invalid), null);
  }
  const overlap = registerVoiceBoard({ ...board });
  assert.equal(go("mac", null, 5), null);
  overlap();
  const leave = registerVoiceJob(() => assert.fail("actions must not read the job"), {
    hostId: "mac", workspaceId: "ws", move(action) { calls.push(action); return action !== "previous"; },
  });
  t.after(leave);
  assert.equal(list("mac"), undefined);
  assert.equal(go("mac", "ws", 5), null);
  assert.equal(go("mac", "other", "close"), null);
  assert.equal(go("remote", null, "next"), null);
  assert.equal(go("mac", "ws", "next"), "次のジョブへ");
  assert.equal(go("mac", null, "previous"), null);
  assert.equal(go("mac", null, "close"), "ジョブを閉じました");
  const other = registerVoiceJob(() => null);
  assert.equal(go("mac", null, "next"), null);
  other();
  close();
  assert.equal(go("mac", "ws", "close"), null);
  assert.deepEqual(calls, [5, "next", "previous", "close"]);
});
