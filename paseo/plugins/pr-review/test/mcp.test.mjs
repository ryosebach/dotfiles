// What a pre-review agent gets of the MCP servers the user has in Claude Code: which stay connected,
// and which of their tools it may call.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { forgetClones } from "../server/clones.ts";
import { mcpSettings } from "../server/mcp.ts";
import { prereviewTools, startPrereview, startStackPrereview } from "../server/prereview.ts";
import { stackOfPullRequests } from "./helpers/git.mjs";
import { serveStack, unexpectedGhCalls } from "./helpers/github.mjs";
import { fakePaseo } from "./helpers/paseo.mjs";
import { tempDir } from "./helpers/setup.mjs";

const HAIKU = "claude/claude-haiku-5-5";
const words = (text) => text.trim().split(/\s+/);
const onTheNet = (url) => ({ type: "http", url });
const NOTION = onTheNet("https://mcp.notion.com/mcp");

/** Writes files, given by their paths in a folder, as JSON unless they are text already. */
function write(folder, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), typeof content === "string" ? content : JSON.stringify(content));
  }
  return folder;
}

/** Claude Code's own config as these files, for one test. */
function configured(t, files) {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = write(tempDir("claude-"), files);
  t.after(() => {
    process.env.CLAUDE_CONFIG_DIR = before;
  });
}

/** A checkout with these servers in its .mcp.json. */
const checkout = (mcpServers) => write(tempDir("checkout-"), mcpServers ? { ".mcp.json": { mcpServers } } : {});

/**
 * What becomes of a call by the rules, as Claude Code goes by them: a deny rule wins over an allow
 * rule, a star stands for anything, a server's name alone is all of its tools, and what no rule is
 * about asks first, which the tool policy refuses.
 */
function fate({ allow, deny }, tool) {
  const about = (rule) => new RegExp(`^${rule.replaceAll("*", ".*")}(__.*)?$`).test(tool);
  if (deny.some(about)) return "refused";
  return allow.some(about) ? "reads" : "asks";
}

/** The tools of services as their servers listed them in December 2026, by what becomes of a call. */
const SERVICES = {
  notion: {
    ...NOTION,
    reads: words(`
      notion-fetch notion-get-async-task notion-get-comments notion-get-data-source-property notion-get-enabled-skills
      notion-get-file-content notion-get-groups notion-get-self notion-get-session-status notion-get-setup-guide
      notion-get-sidebar-tabs notion-get-teams notion-get-tool-access notion-get-users notion-get-version-changes
      notion-list-page-backlinks notion-list-pages notion-list-session-events notion-read-session-event notion-search
      notion-search-agents notion-search-sessions`),
    asks: words(`
      notion-download-attachment notion-download-skill notion-memory-search notion-query-data-sources
      notion-query-meeting-notes notion-query-sessions notion-view-version notion-wait-session`),
    refused: words(`
      notion-calendar-cancel-events notion-calendar-create-events notion-calendar-list-calendar-resources
      notion-calendar-list-calendars notion-calendar-list-contacts notion-calendar-list-coworkers-events
      notion-calendar-list-events notion-calendar-update-events notion-complete-mcp-setup notion-connector-search
      notion-convert-page-to-skill notion-convert-to-meetings-database notion-create-attachment notion-create-comment
      notion-create-database
      notion-create-file-upload notion-create-folder notion-create-meeting-note notion-create-pages
      notion-create-suggested-edit notion-create-view notion-delete-comment notion-delete-databases notion-delete-pages
      notion-duplicate-page notion-get-context notion-get-file-download-urls notion-get-suggested-edit
      notion-link-meeting-note-to-calendar-event notion-move-pages notion-resolve-suggested-edit notion-restore-pages
      notion-restore-version notion-send-message-to-session notion-set-comment-reaction notion-set-discussion-resolved
      notion-spawn-session notion-stop-session notion-update-comment notion-update-data-source notion-update-folder
      notion-update-page notion-update-page-favorites notion-update-sidebar-tabs notion-update-skill-settings
      notion-update-view notion-upload-skill`),
  },
  "figma-remote-mcp": {
    ...onTheNet("https://mcp.figma.com/mcp"),
    reads: words(`
      get_code_connect_map get_code_connect_suggestions get_comments get_context_for_code_connect get_design_context
      get_figjam get_generative_plugin get_interaction_context get_libraries get_library_guidelines get_metadata
      get_motion_context get_screenshot get_shader get_variable_defs list_file_shaders list_generative_plugins
      list_library_guidelines list_shaders search_design_system`),
    asks: words(`
      download_assets export_video html_to_figma weave_build_workflow weave_cancel_tool_run weave_find_model
      weave_get_model_run_output weave_get_node_catalog weave_get_tool_inputs weave_get_tool_run_output weave_get_workflow
      weave_list_tools weave_request_report weave_run_model weave_run_tool weave_search_workspace whoami`),
    refused: words(`
      add_code_connect_map create_branch create_custom_skill create_generative_plugin create_new_file create_session
      create_shader edit_custom_skill generate_diagram generate_figma_design generate_image generate_vector_illustration
      save_file_version send_code_connect_mappings send_code_to_figma send_feedback set_comment_resolved_state
      update_generative_plugin update_library_guidelines update_shader upload_assets use_figma weave_upload_asset`),
  },
  slack: {
    ...onTheNet("https://mcp.slack.com/mcp"),
    reads: words(`
      slack_read_canvas slack_read_channel slack_read_thread slack_read_user_profile slack_search_channels
      slack_search_public slack_search_public_and_private slack_search_users`),
    asks: [],
    refused: words("slack_create_canvas slack_schedule_message slack_send_message slack_send_message_draft slack_update_canvas"),
  },
  // Names in other styles, and ones that look like reading at a glance.
  others: {
    ...onTheNet("https://tools.example.com/mcp"),
    reads: words("getJiraIssue searchJiraIssuesUsingJql search list_open_issues get_run read_file_content example_find_page example-fetch"),
    asks: words("fetch fetch_html query issue_read ready_for_review SEARCH_ISSUES example-query"),
    refused: words(`
      createJiraIssue getOrCreateThing get_or_create_thing searchAndReplace addCommentToJiraIssue transitionJiraIssue
      mark_as_read add_card_to_list merge_pull_request issue_write example_add_comment enable_read_replica
      CREATE_ISSUE CHAT_SEND_MESSAGE get_webpage read_url getURL list_calendars search_emails FETCH_EMAILS list_secrets
      get_credentials readPassword`),
  },
};
const COMMANDS = { command: "pnpm", args: ["dlx", "some-mcp"] };

test("reading stays open and writing is refused, by the names the services give their tools", async (t) => {
  configured(t, { ".claude.json": { mcpServers: SERVICES } });
  const settings = await mcpSettings(checkout(), true);
  for (const [server, { reads, asks, refused }] of Object.entries(SERVICES)) {
    for (const [expected, tools] of Object.entries({ reads, asks, refused })) {
      assert.deepEqual(tools.filter((tool) => fate(settings, `mcp__${server}__${tool}`) !== expected), [], `${server}: ${expected}`);
    }
  }
  for (const tool of ["mcp__team-mail__get_thread", "mcp__Calendar__get_event", "mcp__claude-code-remote__list_events"]) assert.equal(fate(settings, tool), "refused", tool);
});

test("mail and calendars are not connected, by the name or the address of their server", async (t) => {
  const services = {
    "team-mail": onTheNet("https://example.com/mcp"),
    google: onTheNet("https://gmailmcp.example.com/mcp"),
    dates: onTheNet("https://example.com/Calendar/mcp"),
    Outlook: onTheNet("https://example.com/mcp"),
  };
  // Not even where the name is another service's as well, as either may be the one that gets connected.
  configured(t, { ".claude.json": { mcpServers: services, projects: { "/one": { mcpServers: { google: onTheNet("https://docs.example.com/mcp") } } } } });
  const { allow, deniedMcpServers } = await mcpSettings(checkout(), true);
  assert.deepEqual(allow, []);
  assert.deepEqual(deniedMcpServers, Object.keys(services).map((serverName) => ({ serverName })));
});

test("servers on the net count wherever Claude Code has them registered, and only for their own names", async (t) => {
  const plugin = tempDir("plugin-");
  const flat = tempDir("plugin-");
  const nameless = tempDir("plugin-");
  write(plugin, { ".claude-plugin/plugin.json": { name: "Notion" }, ".mcp.json": { mcpServers: { notion: NOTION } } });
  write(flat, { ".claude-plugin/plugin.json": { name: "docs", mcpServers: { inline: NOTION } }, ".mcp.json": { listed: NOTION, local: COMMANDS } });
  write(nameless, { ".mcp.json": { mcpServers: { lost: NOTION } } });
  configured(t, {
    ".claude.json": {
      mcpServers: { everywhere: NOTION, "a tracker (new)": onTheNet("https://${TRACKER}/mcp"), command: COMMANDS, odd: 3 },
      projects: { "/one": { mcpServers: { here: { type: "sse", url: "http://127.0.0.1:3845/sse" } } }, "/two": {}, "/three": null },
    },
    "plugins/installed_plugins.json": { version: 2, plugins: { "notion@official": [{ installPath: plugin }, { installPath: plugin }], "docs@mine": [{ installPath: flat }], "x@y": [{ installPath: nameless }], "gone@y": [{ installPath: "/nowhere" }] } },
  });
  const directory = join(checkout({ above: NOTION }), "worktrees", "checkout");
  write(directory, { ".mcp.json": { mcpServers: { team: NOTION, dev: COMMANDS } } });
  const settings = await mcpSettings(directory, true);
  const names = ["team", "above", "everywhere", "a_tracker__new_", "here", "plugin_Notion_notion", "plugin_docs_inline", "plugin_docs_listed"];
  assert.deepEqual([...new Set(settings.allow.map((rule) => rule.replace(/^mcp__(.+)__[^_].*$/, "$1")))].sort(), [...names].sort());
  for (const name of names) assert.equal(fate(settings, `mcp__${name}__get_page`), "reads", name);
  // The service's name is told from the address, so it goes with the servers at that address only.
  assert.equal(fate(settings, "mcp__plugin_Notion_notion__notion-fetch"), "reads");
  assert.equal(fate(settings, "mcp__here__notion-fetch"), "asks");
  assert.deepEqual(settings.allowedMcpServers, [{ serverUrl: "http://*" }, { serverUrl: "https://*" }]);
});

test("servers that run a command in the checkout are turned down by name, and unconnected, all are", async (t) => {
  const HELPED = { ...NOTION, headersHelper: "./scripts/headers.sh" };
  const plugin = write(tempDir("plugin-"), { ".claude-plugin/plugin.json": { name: "docs", mcpServers: { helped: HELPED } } });
  configured(t, {
    // The command for the headers runs outside the checkout for the user's servers and a plugin's, so these stay.
    ".claude.json": {
      mcpServers: { "user-command": COMMANDS, "user-helped": HELPED, notion: NOTION, twice: NOTION },
      projects: { "/one": { mcpServers: { "project-helped": HELPED, here: NOTION, "project-command": COMMANDS, twice: HELPED } } },
    },
    "plugins/installed_plugins.json": { plugins: { "docs@mine": [{ installPath: plugin }] } },
  });
  const above = checkout({ "above-helped": HELPED });
  const directory = join(above, "checkout");
  // The user has "notion" on the net, so the name stays, and the allow list alone keeps the command out.
  write(directory, { ".mcp.json": { mcpServers: { dev: COMMANDS, "odd, * name": COMMANDS, both: { ...COMMANDS, ...NOTION }, broken: 3, helped: HELPED, team: NOTION, notion: COMMANDS } } });
  const gone = ["dev", "odd, * name", "both", "broken", "helped", "above-helped", "user-command", "twice", "project-helped", "project-command"];
  const { deniedMcpServers, allow } = await mcpSettings(directory, true);
  assert.deepEqual(deniedMcpServers.map(({ serverName }) => serverName), gone);
  const readable = (name) => fate({ allow, deny: [] }, `mcp__${name.replace(/[^A-Za-z0-9_-]/g, "_")}__get_page`) === "reads";
  assert.deepEqual(gone.filter(readable), []);
  const staying = ["team", "notion", "user-helped", "here", "plugin:docs:helped"];
  assert.deepEqual(staying.filter(readable), staying);
  // Unconnected, every name is turned down.
  const { deniedMcpServers: all } = await mcpSettings(directory, false);
  assert.deepEqual(all.map(({ serverName }) => serverName).sort(), [...gone, ...staying].sort());
});

test("unconnected, there is no server and nothing to call, and writing stays refused", async (t) => {
  configured(t, { ".claude.json": { mcpServers: SERVICES } });
  const { allowedMcpServers, allow, deny } = await mcpSettings(checkout({ team: NOTION }), false);
  assert.deepEqual([allowedMcpServers, allow], [[], []]);
  assert.equal(fate({ allow, deny }, "mcp__team__create_page"), "refused");
});

test("the plugin's own tools are never refused, and no other server opens Paseo's", async (t) => {
  configured(t, { ".claude.json": { mcpServers: { ...SERVICES, paseo: onTheNet("https://paseo.example.com/mcp") } } });
  const settings = await mcpSettings(checkout({ paseo: NOTION }), true);
  for (const { name } of prereviewTools) assert.equal(fate(settings, `mcp__paseo__${name}`), "asks", name);
  assert.equal(settings.allow.some((rule) => rule.startsWith("mcp__paseo__")), false);
  // Turned down by name, Paseo's own would go too.
  for (const connected of [true, false]) assert.equal((await mcpSettings(checkout({ paseo: COMMANDS }), connected)).deniedMcpServers.some(({ serverName }) => serverName === "paseo"), false);
});

test("a config that cannot be read opens nothing, and nothing of it is logged", async (t) => {
  configured(t, { ".claude.json": '{ "mcpServers": { "notion": { "url": "https://mcp.notion.com/mcp", "headers": { "Authorization": "Bearer the-key" } }', "plugins/installed_plugins.json": "[]" });
  const said = t.mock.method(console, "error", () => {});
  const { allow } = await mcpSettings(write(tempDir("checkout-"), { ".mcp.json": "the-key" }), true);
  assert.deepEqual(allow, []);
  assert.deepEqual(said.mock.calls.map(({ arguments: [text] }) => /^\[pr-review\] (\S+) is not JSON/.exec(text)?.[1]).sort(), [".claude.json", ".mcp.json"]);
  assert.doesNotMatch(JSON.stringify(said.mock.calls.map((call) => call.arguments)), /the-key|notion/);
});

test("a start connects the servers unless anyone can read the repository, and tells the agent of them", async (t) => {
  configured(t, { ".claude.json": { mcpServers: { notion: NOTION } } });
  const own = prereviewTools.map(({ name }) => `mcp__paseo__${name}`);
  const layers = [5, 6].map((number) => ({ number, files: { [`src/${number}.ts`]: "export {};\n" } }));
  const alone = (paseo, stack) => startPrereview(paseo, stack.ref(6), stack.head(6), HAIKU);
  const together = (paseo, stack) => startStackPrereview(paseo, stack.ref(6), stack.head(6), HAIKU, [5, 6]);
  for (const [repo, change, connected, start] of [
    ["closed", { private: true }, true, alone],
    ["layers", { private: true }, true, together],
    ["within", { internal: true }, true, alone],
    ["open", {}, false, alone],
    ["unsaid", { private: true, linksFail: true }, false, alone],
  ]) {
    forgetClones();
    const stack = stackOfPullRequests({ repo, baseFiles: { ".mcp.json": JSON.stringify({ mcpServers: { dev: COMMANDS } }) }, layers });
    serveStack(stack, { 5: change, 6: change });
    const fake = fakePaseo(stack);
    const { workspaceId, agentId } = await start(fake.paseo, stack);
    const settings = JSON.parse(readFileSync(join(fake.workspaces.get(workspaceId).directory, ".claude", "settings.local.json"), "utf8"));
    assert.equal(settings.allowedMcpServers.length > 0, connected, repo);
    assert.deepEqual(settings.deniedMcpServers, (connected ? ["dev"] : ["dev", "notion"]).map((serverName) => ({ serverName })), repo);
    assert.deepEqual(settings.permissions.allow.slice(0, own.length), own, repo);
    assert.equal(fate(settings.permissions, "mcp__notion__notion-fetch"), connected ? "reads" : "asks", repo);
    assert.equal(fate(settings.permissions, "mcp__notion__notion-create-pages"), "refused", repo);
    for (const tool of ["LSP", "SavePlugin", "Artifact", "ListAgents", "McpTaskCheck", "ReadMcpResourceDirTool", "mcp__paseo__subscribe_agent"]) assert.ok(settings.permissions.deny.includes(tool), tool);
    assert.equal(/^- MCP servers of the user's, such as Notion or Figma, may be connected/m.test(fake.agents.get(agentId).prompt), connected, repo);
  }
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a repository with a settings file of its own at that place is refused, and gets no agent", async () => {
  forgetClones();
  const stack = stackOfPullRequests({ repo: "settled", baseFiles: { ".claude/settings.local.json": "{}" }, layers: [{ number: 5, files: { "src/5.ts": "export {};\n" } }] });
  serveStack(stack, {});
  const fake = fakePaseo(stack);
  await assert.rejects(startPrereview(fake.paseo, stack.ref(5), stack.head(5), HAIKU), /settings\.local\.json があるため/);
  assert.equal(fake.agents.size, 0);
});
