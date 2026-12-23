// "戻る" and "進む" in an app that stands in for Paseo (client/back-forward.ts): what counts as a
// move, how each place is opened again, and what is skipped because it is gone.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { followPlaces } from "../client/back-forward.ts";

const ALPHA = "/h/srv_1/workspace/alpha";
const BETA = "/h/srv_1/workspace/beta";
const PRS = "/h/srv_1/plugin/pr-review/surface/prs";
const PR = "/h/srv_1/plugin/pr-review/surface/pr?param.owner=example&param.number=1";
const JOBS = "/h/srv_1/plugin/job-board/surface/overview";
const HOSTS = "/settings/hosts/srv_1/plugins";
const NEW_WORKSPACE = "/new?dir=%2Fsomewhere";

/** Long enough for the place on screen to count. */
const SETTLED = 300;

let app;
beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  app = createApp();
});
afterEach(() => {
  app.places.stop();
  delete globalThis.__paseoPluginDoors;
  mock.timers.reset();
});

/**
 * Paseo in short. A workspace takes the place of the one before it in the browser's history, and the
 * entries after it stay. From a screen, the app goes back to that entry first, and so passes through
 * the workspace before. Any other page is pushed on top. `log` lists how each place was opened again.
 */
function createApp() {
  const entries = [];
  let index = -1;
  let lastKey = 0;
  let slow = false;
  const log = [];
  const listeners = new Set();
  const agents = new Set(["a1", "a2", "b1"]);
  const workspaces = new Map();
  const lastFocused = new Map();
  const empty = { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null };

  function addWorkspace(id, ...chats) {
    workspaces.set(id, { state: empty, listeners: new Set() });
    arrange(id, [chats]);
  }

  /** Gives the workspace one pane for each list of tabs. A tab is the id of a chat, or "diff". */
  function arrange(id, panes, focused = panes[0][0], active = panes.map((tabs) => (tabs.includes(focused) ? focused : tabs[0]))) {
    const state = {
      panes: panes.map((tabIds, at) => ({ id: `pane${at}`, kind: "main", tabIds, activeTabId: active[at] })),
      tabs: panes.flatMap((tabIds, at) =>
        tabIds.map((tab) => ({ id: tab, paneId: `pane${at}`, ...(tab === "diff" ? { panelId: "paseo/changes", params: {} } : { panelId: "paseo/agent", params: { agentId: tab } }) })),
      ),
      focusedPaneId: `pane${panes.findIndex((tabs) => tabs.includes(focused))}`,
      focusedTabId: focused,
    };
    const workspace = workspaces.get(id);
    workspace.state = state;
    if (agents.has(focused)) lastFocused.set(id, focused);
    for (const listener of [...workspace.listeners]) listener({ type: "changed" });
  }

  const tabsOf = (id) => workspaces.get(id).state.panes.map((pane) => pane.tabIds);

  function focus(id, tab) {
    const panes = tabsOf(id);
    const active = workspaces.get(id).state.panes.map((pane) => (pane.tabIds.includes(tab) ? tab : pane.activeTabId));
    arrange(id, panes, tab, active);
  }

  function show(address) {
    const inWorkspace = address.includes("/workspace/");
    const at = inWorkspace ? entries.findIndex((entry) => entry.address.includes("/workspace/")) : -1;
    if (at >= 0) {
      if (index !== at) {
        index = at;
        for (const listener of [...listeners]) listener();
      }
      entries[at] = { key: entries[at].key, address };
    } else {
      entries.splice(index + 1, Infinity, { key: `key${(lastKey += 1)}`, address });
      index = entries.length - 1;
    }
    for (const listener of [...listeners]) listener();
  }

  function arriveAt(address) {
    if (!slow) show(address);
  }

  const client = {
    workspaceLayout: (id) => ({
      get: () => workspaces.get(id)?.state ?? empty,
      focus() {
        if (!workspaces.has(id)) throw new Error("The workspace is not available.");
      },
      open({ panelId, params }) {
        assert.equal(panelId, "paseo/agent");
        log.push(`tab ${id}:${params.agentId}`);
        if (!tabsOf(id).flat().includes(params.agentId)) arrange(id, [[...tabsOf(id)[0], params.agentId], ...tabsOf(id).slice(1)]);
        focus(id, params.agentId);
      },
      subscribe(listener) {
        workspaces.get(id)?.listeners.add(listener);
        return () => workspaces.get(id)?.listeners.delete(listener);
      },
    }),
    composers: ({ agentId }) => (agents.has(agentId) ? [{ agentId }] : []),
  };

  const history = {
    current: () => entries[index] ?? null,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    goTo({ key, address }) {
      const at = entries.findIndex((entry) => entry.key === key && entry.address === address);
      if (at < 0) return false;
      log.push(`entry ${address}`);
      if (slow) return true;
      index = at;
      for (const listener of [...listeners]) listener();
      return true;
    },
  };

  const doorOf = (pluginId) => ({
    openScreen({ screenId, params }) {
      log.push(`door ${pluginId}/${screenId}`);
      const query = Object.entries(params).map(([name, value]) => `param.${name}=${value}`).join("&");
      arriveAt(`/h/srv_1/plugin/${pluginId}/surface/${screenId}${query && `?${query}`}`);
    },
  });
  globalThis.__paseoPluginDoors = { "pr-review": doorOf("pr-review"), "job-board": doorOf("job-board") };

  addWorkspace("alpha", "a1", "a2");
  addWorkspace("beta", "b1");

  const places = followPlaces({
    client,
    history,
    async openLink(url) {
      log.push(`link ${url}`);
      arriveAt(url.replace("paseo:/", ""));
    },
    lastFocusedChatIn: (id) => lastFocused.get(id) ?? null,
  });

  const settle = () => mock.timers.tick(SETTLED);
  const press = (direction) => {
    log.length = 0;
    places.go(direction);
    settle();
    return [...log];
  };

  return {
    places,
    log,
    agents,
    workspaces,
    entries,
    arrange,
    show,
    settle,
    /** What is on screen: the address, with the focused tab of a workspace. */
    where() {
      const address = entries[index].address;
      const id = /\/workspace\/(.+)$/.exec(address)?.[1];
      return id ? `${id}:${workspaces.get(id)?.state.focusedTabId}` : address;
    },
    /** The user opens each of these in turn, and stays there for a while. */
    visit(...steps) {
      for (const step of steps) {
        if (typeof step === "string") show(step);
        else focus(...step);
        settle();
      }
    },
    focus,
    /** Archives a workspace from elsewhere. When it is on screen, the app stays on its page. */
    archive(id) {
      const { listeners } = workspaces.get(id);
      workspaces.delete(id);
      for (const listener of [...listeners]) listener({ type: "changed" });
    },
    /** From here on, the app does not get where it is told to go. */
    getStuck: () => (slow = true),
    recover: () => (slow = false),
    /** Presses the key once, lets the app get there, and returns how it was told to. */
    back: () => press("back"),
    forward: () => press("forward"),
    /** The number of listeners the plugin has on the app. */
    listening: () => listeners.size + [...workspaces.values()].reduce((sum, workspace) => sum + workspace.listeners.size, 0),
  };
}

test("from the job list to a pull request, back to the list, and forward again", () => {
  app.visit(ALPHA, JOBS, PR);
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);
  assert.equal(app.where(), JOBS);
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
  assert.equal(app.where(), "alpha:a1");
  assert.deepEqual(app.back(), []);
  assert.deepEqual(app.forward(), [`entry ${JOBS}`]);
  assert.deepEqual(app.forward(), [`entry ${PR}`]);
  assert.deepEqual(app.forward(), []);
  assert.equal(app.where(), PR);
});

test("from one workspace to another and back, though the browser's history has only the last one", () => {
  app.visit(ALPHA, BETA);
  assert.equal(app.entries.length, 1);
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
  assert.deepEqual(app.forward(), [`link paseo:/${BETA}`]);
});

test("from a workspace's chat back to the pull request it was opened from", () => {
  app.visit(ALPHA, PR, BETA);
  assert.deepEqual(app.back(), [`entry ${PR}`]);
  assert.equal(app.where(), PR);
});

test("a screen that the browser's history no longer has is opened through the door, with its params", () => {
  app.visit(ALPHA, PR, BETA, JOBS);
  assert.equal(app.entries.some((entry) => entry.address === PR), false);
  assert.deepEqual([app.back(), app.back()], [[`link paseo:/${BETA}`], ["door pr-review/pr"]]);
  assert.equal(app.where(), PR);
});

test("such a screen is skipped when its plugin has no door", () => {
  app.visit(ALPHA, PRS, BETA, JOBS, BETA);
  delete globalThis.__paseoPluginDoors["pr-review"];
  app.back();
  app.back();
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
});

test("the settings open at the page they showed, or at the nearest one a link can reach", () => {
  app.visit(ALPHA, "/settings/general", HOSTS, BETA);
  assert.deepEqual(app.back(), [`entry ${HOSTS}`]);
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
  app.forward();
  app.visit(BETA, JOBS);
  app.back();
  assert.deepEqual(app.back(), ["link paseo://settings/hosts"]);
});

test("another chat in the same workspace is a move, and only its tab is opened again", () => {
  app.visit(ALPHA, ["alpha", "a2"]);
  assert.deepEqual(app.back(), ["tab alpha:a1"]);
  assert.equal(app.where(), "alpha:a1");
  assert.deepEqual(app.forward(), ["tab alpha:a2"]);
  assert.deepEqual(app.forward(), []);
});

test("back to a workspace shows the chat the user was at, not the one it was left with", () => {
  app.visit(ALPHA, ["alpha", "a2"], BETA);
  app.focus("alpha", "a1");
  assert.deepEqual(app.back(), ["tab alpha:a2", `link paseo:/${ALPHA}`]);
  assert.equal(app.where(), "alpha:a2");
});

test("a diff is no move, and stays in front of the chat it was opened from", () => {
  app.arrange("alpha", [["a1", "a2", "diff"]]);
  app.visit(ALPHA, ["alpha", "diff"], BETA);
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
  assert.equal(app.where(), "alpha:diff");
  assert.deepEqual(app.back(), []);
});

test("going between chats side by side is no move", () => {
  app.arrange("alpha", [["a1"], ["a2"]]);
  app.visit(BETA, ALPHA, ["alpha", "a2"], ["alpha", "a1"]);
  assert.deepEqual(app.back(), [`link paseo:/${BETA}`]);
});

test("an archived workspace and an archived chat are skipped", () => {
  app.visit(ALPHA, ["alpha", "a2"], BETA, JOBS);
  app.workspaces.delete("beta");
  app.agents.delete("a2");
  assert.deepEqual(app.back(), ["tab alpha:a1", `link paseo:/${ALPHA}`]);
  assert.deepEqual(app.back(), []);
  assert.deepEqual(app.forward(), [`entry ${JOBS}`]);
});

test("a workspace archived while it is on screen is skipped as well", () => {
  app.visit(ALPHA, BETA);
  app.archive("beta");
  app.settle();
  app.visit(JOBS);
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
});

test("a chat whose tab was closed is opened again while its agent is there", () => {
  app.visit(ALPHA, ["alpha", "a2"], BETA);
  app.arrange("alpha", [["a1"]]);
  assert.deepEqual(app.back(), ["tab alpha:a2", `link paseo:/${ALPHA}`]);
});

test("a workspace of another host is opened without looking it up", () => {
  app.visit("/h/srv_2/workspace/elsewhere", ALPHA);
  assert.deepEqual(app.back(), ["link paseo://h/srv_2/workspace/elsewhere"]);
});

test("a page that is only passed through is no move", () => {
  app.visit(ALPHA, JOBS);
  app.show(PRS);
  mock.timers.tick(SETTLED - 1);
  app.show(BETA);
  app.settle();
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);
});

test("the workspace that shows for a moment between a screen and another workspace is no move", () => {
  app.visit(ALPHA, JOBS, BETA);
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);
  // The same on the way back to a workspace, which must keep what is ahead.
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
  assert.deepEqual(app.forward(), [`entry ${JOBS}`]);
  assert.deepEqual(app.forward(), [`link paseo:/${BETA}`]);
});

test("the key counts the page on screen even before it has settled", () => {
  app.visit(ALPHA, JOBS);
  app.show(PR);
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);
  assert.deepEqual(app.forward(), [`entry ${PR}`]);
});

test("back from the form for a new workspace returns to where it was opened", () => {
  app.visit(ALPHA, JOBS, NEW_WORKSPACE);
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);
  assert.deepEqual(app.back(), [`link paseo:/${ALPHA}`]);
});

test("while the app is on its way, more presses do nothing, so that held keys do not run ahead", () => {
  app.visit(ALPHA, JOBS, PRS, PR);
  app.getStuck();
  app.places.go("back");
  mock.timers.tick(100);
  app.places.go("back");
  app.places.go("back");
  assert.deepEqual(app.log, [`entry ${PRS}`]);
});

test("a move that never got there does not block the next one", () => {
  app.visit(ALPHA, JOBS, PRS, PR);
  app.getStuck();
  app.back();
  app.recover();
  mock.timers.tick(1000);
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);
  assert.equal(app.where(), JOBS);
  assert.deepEqual(app.forward(), [`entry ${PRS}`]);
});

test("what the user opens right after going back counts, even when it is the place they just left", () => {
  app.visit(ALPHA, JOBS, ALPHA);
  app.places.go("back");
  app.show(ALPHA);
  app.settle();
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);

  app.visit(BETA, ALPHA, ["alpha", "a2"]);
  app.places.go("back");
  app.focus("alpha", "a2");
  app.settle();
  assert.deepEqual(app.back(), ["tab alpha:a1"]);
});

test("what the user opens before the app gets there comes after the place they were at", () => {
  app.visit(ALPHA, JOBS, PRS);
  app.getStuck();
  app.places.go("back");
  app.recover();
  app.show(BETA);
  app.settle();
  assert.deepEqual(app.back(), [`entry ${PRS}`]);
  assert.deepEqual(app.back(), [`entry ${JOBS}`]);
});

test("stopping leaves no listener on the app, and no timer", () => {
  app.visit(ALPHA);
  assert.equal(app.listening(), 2);
  app.show(BETA);
  app.places.stop();
  app.settle();
  assert.equal(app.listening(), 0);
});
