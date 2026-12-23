// Which chats a workspace's layout has in focus and on screen (client/chat-target.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { focusedAgentId, shownAgentIds } from "../client/chat-target.ts";

const chat = (id, paneId) => ({ id, paneId, panelId: "paseo/agent", params: { agentId: id } });
const diff = (id, paneId) => ({ id, paneId, panelId: "paseo/changes", params: {} });

test("the chats on screen are the ones in front in the main panes", () => {
  const state = {
    panes: [
      { id: "left", kind: "main", tabIds: ["a1", "a2"], activeTabId: "a2" },
      { id: "right", kind: "main", tabIds: ["b1"], activeTabId: "b1" },
      { id: "bottom", kind: "main", tabIds: ["d1", "c1"], activeTabId: "d1" },
      { id: "side", kind: "explorer", tabIds: ["e1"], activeTabId: "e1" },
    ],
    tabs: [chat("a1", "left"), chat("a2", "left"), chat("b1", "right"), diff("d1", "bottom"), chat("c1", "bottom"), chat("e1", "side")],
    focusedPaneId: "right",
    focusedTabId: "b1",
  };
  assert.deepEqual(shownAgentIds(state), ["a2", "b1"]);
  assert.equal(focusedAgentId(state), "b1");
  assert.equal(focusedAgentId({ ...state, focusedPaneId: "bottom", focusedTabId: "d1" }), null);
});

test("a workspace that has no tabs yet shows no chat", () => {
  const state = { panes: [{ id: "main", kind: "main", tabIds: [], activeTabId: null }], tabs: [], focusedPaneId: "main", focusedTabId: null };
  assert.deepEqual(shownAgentIds(state), []);
  assert.equal(focusedAgentId(state), null);
});
