import assert from "node:assert/strict";
import test from "node:test";
import { registerKeys } from "../client/shortcuts.ts";

const workspace = "/h/local/workspace/work";
const review = "/h/local/plugin/pr-review/surface/pr";
const jobs = "/h/local/plugin/job-board/surface/overview";

// The client only supplies mount points, actions and tab focus. No microphone or daemon.
function app(t, rejected) {
  const pane = { kind: "main", id: "left", activeTabId: "one" };
  const tab = { id: "one", paneId: "left", panelId: "paseo/agent", params: { agentId: "a" } };
  const layout = {
    focusedPaneId: "left", focusedTabId: "one",
    panes: [pane, { kind: "main", id: "right", activeTabId: "two" }],
    tabs: [tab, { ...tab, id: "two", paneId: "right", params: { agentId: "b" } }],
  };
  const page = { location: { pathname: workspace }, event: { repeat: false }, focused: true, dialog: false };
  const globals = {
    location: page.location, event: page.event, innerWidth: 800, innerHeight: 600,
    document: {
      hasFocus: () => page.focused,
      querySelectorAll: (selector) => page.dialog && selector.includes('role="dialog"')
        ? [{ getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 110, width: 300, height: 100 }) }] : [],
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]);
  }
  const actions = new Map(), items = new Map(), bindings = new Map();
  const starts = [], shortcuts = [], reads = [];
  function add(registry, id, value) {
    assert.ok(!registry.has(id));
    registry.set(id, value);
    return () => assert.ok(registry.delete(id));
  }
  const client = {
    addAction(action) { return add(actions, action.id, action); },
    addCommandCenterItem(item) { return add(items, item.id, item.action); },
    addKeybinding(binding) {
      if (binding.action === rejected) throw new Error("unavailable key");
      return add(bindings, binding.combo, binding.action);
    },
    workspaceLayout(id) { reads.push(id); return { get: () => layout }; },
  };
  const controller = {
    snapshot: () => controller.connected,
    shortcut: (mode) => shortcuts.push(mode),
  };
  const keys = registerKeys(client, controller);
  const bind = (agent, host = "local", ws = "work", label = agent) =>
    keys.bind(agent, host, ws, async mode => { starts.push([label, mode]); });
  const run = (id) => actions.get(id).run();
  return { page, layout, pane, tab, actions, items, bindings, starts, shortcuts, reads, controller, keys, bind, run };
}

test("both reply modes are global actions in the Command Center and all registrations are removed", async (t) => {
  const a = app(t);
  assert.deepEqual([...a.bindings], [["Cmd+Shift+U", "voice"], ["Cmd+Alt+U", "text"]]);
  assert.deepEqual([...a.items], [["voice", "voice"], ["text", "text"]]);
  for (const id of a.items.values()) assert.equal(a.actions.get(id).context, "global");
  a.bind("a");
  const oldAction = a.actions.get("voice");
  a.keys.remove();
  assert.deepEqual([a.actions.size, a.items.size, a.bindings.size], [0, 0, 0]);
  await oldAction.run();
  assert.deepEqual(a.starts, []);
});

test("a rejected shortcut leaves both commands and the other shortcut usable", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const a = app(t, "voice");
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual([...a.bindings], [["Cmd+Alt+U", "text"]]);
  a.bind("a");
  for (const id of a.items.values()) await a.run(id);
  assert.deepEqual(a.starts, [["a", "voice"], ["a", "text"]]);
  a.keys.remove();
  assert.deepEqual([a.actions.size, a.items.size, a.bindings.size], [0, 0, 0]);
});

test("only the focused mounted chat starts, and a stale cleanup cannot remove its replacement", async (t) => {
  const a = app(t);
  a.bind("b");
  await a.run("voice");
  assert.deepEqual(a.starts, []);
  const old = a.bind("a", "local", "work", "old");
  const leave = a.bind("a");
  old();
  await a.run("voice");
  leave();
  await a.run("text");
  a.layout.focusedPaneId = "right";
  await a.run("text");
  a.layout.focusedTabId = "two";
  await a.run("text");
  assert.deepEqual(a.starts, [["a", "voice"], ["b", "text"]]);
});

test("the foreground route must match the host and workspace before looking up the layout", async (t) => {
  const a = app(t);
  a.bind("a");
  for (const path of ["/settings", review, jobs, "/h/other/workspace/work", "/h/local/workspace/other", workspace + "/extra", "/h/local/workspace/%"]) {
    a.page.location.pathname = path;
    await a.run("voice");
  }
  a.page.location.pathname = workspace;
  a.page.focused = false;
  await a.run("voice");
  a.page.focused = true;
  a.page.dialog = true;
  await a.run("text");
  assert.deepEqual(a.starts, []);
  assert.deepEqual(a.reads, []);
  a.page.dialog = false;
  a.page.location.pathname = "/h/%6cocal/workspace/%77ork";
  await a.run("text");
  assert.deepEqual(a.starts, [["a", "text"]]);
  assert.deepEqual(a.reads, ["work"]);
});

test("a nearby Codex composer does not enable unrelated or mismatched tabs", async (t) => {
  const a = app(t);
  a.bind("b");
  a.bind("a", "remote");
  await a.run("voice");
  a.bind("a", "local", "another");
  await a.run("voice");
  a.bind("a");
  a.tab.panelId = "paseo/terminal";
  await a.run("voice");
  a.tab.panelId = "paseo/agent";
  a.tab.paneId = "right";
  await a.run("voice");
  a.tab.paneId = "left";
  a.pane.kind = "explorer";
  await a.run("voice");
  assert.deepEqual(a.starts, []);
});

test("after leaving the chat, both shortcuts operate on the existing call even inside a job dialog", async (t) => {
  const a = app(t);
  a.bind("a");
  a.controller.connected = "b";
  await a.run("text");
  a.page.location.pathname = review;
  await a.run("voice");
  a.page.location.pathname = jobs;
  a.page.dialog = true;
  await a.run("voice");
  assert.deepEqual(a.shortcuts, ["text", "voice", "voice"]);
  assert.deepEqual(a.starts, []);
  assert.deepEqual(a.reads, []);
});

test("holding a key neither starts a call nor changes or ends an active one", async (t) => {
  const a = app(t);
  a.bind("a");
  a.page.event.repeat = true;
  await a.run("voice");
  a.controller.connected = "a";
  await a.run("text");
  await a.run("voice");
  assert.deepEqual(a.starts, []);
  assert.deepEqual(a.shortcuts, []);
  a.page.event.repeat = false;
  await a.run("voice");
  assert.deepEqual(a.shortcuts, ["voice"]);
});
