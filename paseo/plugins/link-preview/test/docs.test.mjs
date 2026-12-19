// Links to Paseo's docs, and what a card shows of the page or the section one points at. Only pure
// functions are tested here: nothing is read from the network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_EXCERPT, docsLinkOf, docsMarkdownUrl, docsPageUrl, plainOf, sectionOf, slugOf } from "../shared/docs.ts";

test("a link to a docs page, its Markdown copy or one of its sections is taken; other links are not", () => {
  const cases = [
    ["https://paseo.sh/docs/plugins/reference", { path: "plugins/reference", anchor: null }],
    ["https://paseo.sh/docs/plugins/reference#agent-chat", { path: "plugins/reference", anchor: "agent-chat" }],
    ["https://paseo.sh/docs/plugins/reference.md", { path: "plugins/reference", anchor: null }],
    ["https://paseo.sh/docs/plugins/reference.md#notifications", { path: "plugins/reference", anchor: "notifications" }],
    ["https://paseo.sh/docs/plugins/", { path: "plugins", anchor: null }],
    ["https://paseo.sh/docs/troubleshooting?from=app#logs", { path: "troubleshooting", anchor: "logs" }],
    ["https://paseo.sh/docs", { path: "", anchor: null }],
    ["https://paseo.sh/docs/", { path: "", anchor: null }],
  ];
  for (const [href, link] of cases) assert.deepEqual(docsLinkOf(href), link, href);
  for (const href of [
    "http://paseo.sh/docs/plugins",
    "https://paseo.sh/codex",
    "https://paseo.sh/docsx",
    "https://paseo.sh.example.com/docs/plugins",
    "https://example.com/https://paseo.sh/docs/plugins",
    "https://paseo.sh/docs/../secrets",
    "https://paseo.sh/docs/plugins reference",
    "https://github.com/getpaseo/paseo/blob/main/public-docs/plugins/reference.md",
  ]) {
    assert.equal(docsLinkOf(href), null, href);
  }
});

test("the page is opened at its section, and read from its Markdown copy", () => {
  assert.equal(docsPageUrl({ path: "plugins/reference", anchor: "agent-chat" }), "https://paseo.sh/docs/plugins/reference#agent-chat");
  assert.equal(docsPageUrl({ path: "", anchor: null }), "https://paseo.sh/docs");
  assert.equal(docsMarkdownUrl("plugins/reference"), "https://paseo.sh/docs/plugins/reference.md");
  assert.equal(docsMarkdownUrl(""), "https://paseo.sh/docs.md");
});

test("a heading's anchor is its text made into a slug", () => {
  assert.equal(slugOf("ExternalLink props"), "externallink-props");
  assert.equal(slugOf("Cross-platform rules"), "cross-platform-rules");
  assert.equal(slugOf("Add plugin-specific backend behavior"), "add-plugin-specific-backend-behavior");
  assert.equal(slugOf("`AgentChat` props"), "agentchat-props");
  assert.equal(slugOf("What's new?"), "whats-new");
});

test("Markdown is made plain, with code spans kept as they are for the card to set apart", () => {
  assert.equal(plainOf("Start with the [plugin quickstart](/docs/plugins) to   create **your** first *plugin*."), "Start with the plugin quickstart to create your first plugin.");
  assert.equal(plainOf("Import `AgentChat` from <code>x</code>"), "Import `AgentChat` from x");
  assert.equal(plainOf("snake_case_name stays"), "snake_case_name stays");
  assert.equal(plainOf("Render `<AgentChat agentId={id} />` and return `Promise<void>`."), "Render `<AgentChat agentId={id} />` and return `Promise<void>`.");
  assert.equal(plainOf("Match `*.ts` and `*.tsx`, or [see](/x) `[a](b)`."), "Match `*.ts` and `*.tsx`, or see `[a](b)`.");
});

const PAGE = [
  "",
  "# Plugin reference",
  "",
  "Start with the [plugin quickstart](/docs/plugins) to create your first plugin.",
  "",
  "## Host UI",
  "",
  "### Agent chat",
  "",
  "Import `AgentChat` from `@getpaseo/plugin/client/ui` to show an agent's conversation the way its",
  "tab shows it, without the tab's chrome.",
  "",
  "```tsx",
  "# not a heading",
  "const chat = <AgentChat agentId={id} />;",
  "```",
  "",
  "## Notifications {#notifications}",
  "",
  "| Field | Use |",
  "|---|---|",
  "",
  "Send a notice with `server.notifications.send`.",
  "",
  "## Actions and keyboard shortcuts {#actions}",
  "",
  "- Add an action.",
  "- Bind a key.",
  "",
].join("\n");

test("without an anchor, the card shows the page's title and first paragraph", () => {
  assert.deepEqual(sectionOf(PAGE, null), {
    title: "Plugin reference",
    section: null,
    missing: null,
    excerpt: "Start with the plugin quickstart to create your first plugin.",
  });
});

test("an anchor gives its section's heading and first paragraph, by slug or by the id a heading sets", () => {
  assert.deepEqual(sectionOf(PAGE, "agent-chat"), {
    title: "Plugin reference",
    section: "Agent chat",
    missing: null,
    excerpt: "Import `AgentChat` from `@getpaseo/plugin/client/ui` to show an agent's conversation the way its tab shows it, without the tab's chrome.",
  });
  assert.equal(sectionOf(PAGE, "notifications").section, "Notifications");
  assert.equal(sectionOf(PAGE, "notifications").excerpt, "Send a notice with `server.notifications.send`.");
  assert.deepEqual(sectionOf(PAGE, "actions"), { title: "Plugin reference", section: "Actions and keyboard shortcuts", missing: null, excerpt: "• Add an action. • Bind a key." });
});

test("a section that opens with a smaller heading gives the first paragraph under it", () => {
  assert.equal(sectionOf(PAGE, "host-ui").section, "Host UI");
  assert.match(sectionOf(PAGE, "host-ui").excerpt, /^Import `AgentChat`/);
});

test("an anchor no heading has, or a line in a code block, falls back to the page, and says so", () => {
  for (const anchor of ["nothing-here", "not-a-heading"]) {
    const shown = sectionOf(PAGE, anchor);
    assert.equal(shown.section, null, anchor);
    assert.equal(shown.missing, anchor, anchor);
    assert.equal(shown.excerpt, "Start with the plugin quickstart to create your first plugin.", anchor);
  }
});

test("a heading with code in it gets its anchor from the code's text", () => {
  const page = "# Composer\n\n## The `useComposer()` hook\n\nIt returns the composer.\n";
  assert.deepEqual(sectionOf(page, "the-usecomposer-hook"), { title: "Composer", section: "The useComposer() hook", missing: null, excerpt: "It returns the composer." });
});

test("a long paragraph is cut", () => {
  const long = `# Long\n\n${"word ".repeat(200)}`;
  const { excerpt } = sectionOf(long, null);
  assert.equal(excerpt.length, MAX_EXCERPT);
  assert.ok(excerpt.endsWith("…"));
});
