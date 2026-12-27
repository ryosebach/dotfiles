// The color a merged pull request is shown in: GitHub's purple, one for light themes and one for dark
// ones. The other states keep the theme's colors.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./helpers/screens.mjs";

const { issueStateBadge, prStateBadge } = await import("../client/labels.ts");
const { badgeColors } = await import("../client/palette.ts");
const { readiness } = await import("../client/readiness.ts");

const LIGHT = { surface0: "#ffffff", surface1: "#fafafa", foregroundMuted: "#71717a", statusSuccess: "#1f6f43", statusWarning: "#b45309", statusDanger: "#b91c1c" };
const DARK = { ...LIGHT, surface0: "#181b1a", surface1: "#1e2120" };
/** What the overview says of a pull request in this state. */
const overview = (state) => readiness({ state, isDraft: false, methods: ["SQUASH"], defaultMethod: "SQUASH" }, [], "");

test("a merged pull request is in GitHub's purple, on a card, in its header and on its overview", () => {
  for (const { tone, icon } of [prStateBadge("MERGED", false), overview("MERGED")]) {
    assert.equal(icon, "GitMerge");
    assert.equal(badgeColors(LIGHT, tone).text, "#8250df");
    assert.equal(badgeColors(DARK, tone).text, "#ab7df8");
  }
});

test("open and closed pull requests and issues keep the theme's colors", () => {
  for (const colors of [LIGHT, DARK]) {
    const color = ({ tone }) => badgeColors(colors, tone).text;
    assert.equal(color(prStateBadge("OPEN", false)), colors.statusSuccess);
    assert.equal(color(prStateBadge("OPEN", true)), colors.foregroundMuted);
    assert.equal(color(prStateBadge("CLOSED", false)), colors.statusDanger);
    assert.equal(color(overview("CLOSED")), colors.statusDanger);
    assert.equal(color(issueStateBadge("OPEN", null)), colors.statusSuccess);
    assert.equal(color(issueStateBadge("CLOSED", "COMPLETED")), colors.foregroundMuted);
  }
});
