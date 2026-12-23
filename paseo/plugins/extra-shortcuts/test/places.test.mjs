// Reading the app's address as a place, and the links back to it (client/places.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkTo, placeAt, samePlace } from "../client/places.ts";

const view = { agentId: "agent-1", shownAgentIds: ["agent-1"], known: true };
const at = (address, seen = view) => placeAt(address, () => seen);

test("a workspace's address names the workspace, and its layout the chat", () => {
  const asked = [];
  const place = placeAt("/h/srv_1/workspace/wks_1", (workspaceId) => {
    asked.push(workspaceId);
    return view;
  });
  assert.deepEqual(asked, ["wks_1"]);
  assert.deepEqual(place, { kind: "workspace", path: "/h/srv_1/workspace/wks_1", workspaceId: "wks_1", ...view });
});

test("a plugin's screen keeps the params it was opened with", () => {
  const address = "/h/srv_1/plugin/pr-review/surface/pr?param.owner=example&param.repo=a%2Bb&param.number=34";
  assert.deepEqual(at(address), {
    kind: "screen",
    path: address,
    pluginId: "pr-review",
    screenId: "pr",
    params: { owner: "example", repo: "a+b", number: "34" },
  });
  assert.deepEqual(at("/h/srv_1/plugin/job-board/surface/overview").params, {});
});

test("pages that are not gone back to are no places", () => {
  for (const address of ["/", "/new?serverId=srv_1", "/open-project", "/sessions", "/welcome", "/h/srv_1", "/h/srv_1/workspace/wks_1/more"]) {
    assert.equal(at(address), null, address);
  }
});

test("links lead back to every place but a plugin's screen", () => {
  assert.equal(linkTo(at("/h/srv_1/workspace/wks_1")), "paseo://h/srv_1/workspace/wks_1");
  assert.equal(linkTo(at("/schedules")), "paseo://schedules");
  assert.equal(linkTo(at("/settings")), "paseo://settings");
  assert.equal(linkTo(at("/settings/shortcuts")), "paseo://settings/shortcuts");
  // Paseo takes no link to a page further down.
  assert.equal(linkTo(at("/settings/hosts/srv_1/plugins?tab=logs")), "paseo://settings/hosts");
  assert.equal(linkTo(at("/settings/device-hosts/srv_1")), "paseo://settings/hosts");
});

test("the settings are one place, and so is a workspace while no chat in it has focus", () => {
  const alpha = "/h/srv_1/workspace/alpha";
  const chat = (agentId) => at(alpha, { ...view, agentId });
  assert.ok(samePlace(at("/settings/general"), at("/settings/hosts/srv_1/plugins")));
  assert.ok(!samePlace(at("/settings/general"), at("/schedules")));
  assert.ok(samePlace(chat("a"), chat("a")));
  assert.ok(!samePlace(chat("a"), chat("b")));
  assert.ok(samePlace(chat("a"), chat(null)));
  assert.ok(!samePlace(chat("a"), at("/h/srv_1/workspace/beta", { ...view, agentId: "a" })));
  const pr = "/h/srv_1/plugin/pr-review/surface/pr?param.number=";
  assert.ok(samePlace(at(`${pr}1`), at(`${pr}1`)));
  assert.ok(!samePlace(at(`${pr}1`), at(`${pr}2`)));
});
