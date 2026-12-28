import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { z } from "zod";

/**
 * What a pre-review agent gets of the MCP servers the user has in Claude Code, as settings for it.
 *
 * Servers on the net, such as Notion and Figma, stay connected, to read from: why a change is made is
 * often on a page its description links to. Tools that write or send are refused: the agent reads
 * what others wrote, which may ask for things, and it works unwatched and in the user's name.
 *
 * Servers that run a command here do not start. They would run in the pull request's checkout, where
 * the pull request has a say in what runs: by a script of the repository, or by an .npmrc that names
 * the registry a package comes from. A server on the net may have such a command too, to make its
 * headers.
 *
 * What a tool does is told from its name, as nothing says more of it before the agent runs. In an
 * allow rule, Claude Code takes a pattern only after the literal name of a server, so the names are
 * read from where servers are registered. A deny rule takes one anywhere, tells upper case from
 * lower, and wins over whatever the user's own settings allow.
 */

/** The parts of Claude Code's settings file that this comes to; the two last go under "permissions". */
export type McpSettings = { allowedMcpServers: { serverUrl: string }[]; deniedMcpServers: { serverName: string }[]; allow: string[]; deny: string[] };

/** What the names of tools that read start with. "read" takes its separator along, as other words start with it (ready_for_review). */
const READS = ["get", "list", "search", "find", "read_", "read-"];

/** What tells a tool that writes or sends, anywhere in its name: such a tool may read as well (get_or_create). */
const WRITES = [
  "append",
  "approve",
  "archive",
  "convert",
  "create",
  "delete",
  "duplicate",
  "edit",
  "execute",
  "generate",
  "insert",
  "modify",
  "publish",
  "remove",
  "rename",
  "replace",
  "restore",
  "send",
  "update",
  "upload",
  "upsert",
  "write",
];

/** What tells one only at the start of its name, as tools that read have these words too (list_open_issues, get_run). */
const WRITES_AT_START = [
  "add",
  "apply",
  "assign",
  "buy",
  "call",
  "cancel",
  "change",
  "clone",
  "close",
  "comment",
  "complete",
  "confirm",
  "copy",
  "deploy",
  "disable",
  "dismiss",
  "enable",
  "finalize",
  "fork",
  "import",
  "invite",
  "invoke",
  "label",
  "link",
  "make",
  "manage",
  "mark",
  "merge",
  "move",
  "open",
  "pause",
  "post",
  "push",
  "put",
  "react",
  "rebase",
  "register",
  "reply",
  "request",
  "rerun",
  "reset",
  "resolve",
  "run",
  "save",
  "schedule",
  "set",
  "share",
  "spawn",
  "star",
  "stop",
  "submit",
  "subscribe",
  "toggle",
  "transition",
  "trigger",
  "un",
  "use",
];

/**
 * Tools the agent does not get at even to read. Mail and calendars, keys and passwords. Tools that
 * search other services from within one, as Notion's does Slack and mail. Tools that open any address
 * of the web, as what was read elsewhere could leave in an address, unseen. The one of Notion's that
 * hands an agent the user's own instructions. And the user's sessions in the cloud, which Claude Code
 * itself adds.
 */
const OUT_OF_REACH = [
  // These two in the name of a server as well.
  ...["mail", "calendar"].flatMap(inEachCase).map((word) => `mcp__*${word}*`),
  ...["secret", "password", "credential", "connector", "web", "url", "browse", "navigate", "crawl", "scrape"].flatMap(inEachCase).map((word) => `mcp__*__*${word}*`),
  "mcp__*__notion-get-context",
  "mcp__claude-code-remote",
];

/** Servers for mail and calendars, by the name or the address they are registered under: their tools may not say so (get_thread). */
const MAIL_OR_CALENDAR = /mail|calend|outlook|gcal/i;

/** A word as it may be in a name: create_page, getOrCreatePage, CREATE_PAGE. */
function inEachCase(word: string): string[] {
  return [word, `${word[0].toUpperCase()}${word.slice(1)}`, word.toUpperCase()];
}

/** A server as far as it matters here. One that makes no sense counts as a command, as it has no address. */
const serverSchema = z.object({ url: z.string().optional(), command: z.string().optional(), headersHelper: z.string().optional() }).catch({});
const serversSchema = z.record(z.string(), serverSchema).catch({});
const listSchema = z.object({ mcpServers: serversSchema }).catch({ mcpServers: {} });
const configSchema = z.object({ mcpServers: serversSchema, projects: z.record(z.string(), listSchema).catch({}) }).catch({ mcpServers: {}, projects: {} });
const installsSchema = z.object({ plugins: z.record(z.string(), z.array(z.object({ installPath: z.string() })).catch([])) }).catch({ plugins: {} });
const pluginSchema = z.object({ name: z.string(), mcpServers: serversSchema }).nullable().catch(null);

type Server = z.infer<typeof serverSchema>;
type Named = [name: string, server: Server];

/** The address of a server on the net, or null for one that is a command. */
const addressOf = ({ url, command }: Server) => (command === undefined ? (url ?? null) : null);

/** The JSON in a file, or null. What is in the file stays out of the log, as servers may have keys there. */
async function readJson(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    console.error(`[pr-review] ${basename(path)} is not JSON, so a pre-review goes without the MCP servers in it.`);
    return null;
  }
}

/** The servers a plugin of Claude Code brings, by the names they go by. */
async function serversOfPlugin(folder: string): Promise<Named[]> {
  const [manifest, list] = await Promise.all([readJson(join(folder, ".claude-plugin", "plugin.json")), readJson(join(folder, ".mcp.json"))]);
  const plugin = pluginSchema.parse(manifest);
  if (!plugin) return [];
  // In a plugin, the list may also come without "mcpServers" around it.
  const listed = serversSchema.parse(list);
  const servers = { ...("mcpServers" in listed ? listSchema.parse(list).mcpServers : listed), ...plugin.mcpServers };
  return Object.entries(servers).map(([name, server]) => [`plugin:${plugin.name}:${name}`, server]);
}

/** A folder and the ones above it. */
const upwards = (folder: string): string[] => (dirname(folder) === folder ? [folder] : [folder, ...upwards(dirname(folder))]);

/** The servers in the .mcp.json of a checkout, and of the folders above it, which Claude Code reads too. */
async function serversOfCheckout(directory: string): Promise<Named[]> {
  const lists = await Promise.all(upwards(directory).map((folder) => readJson(join(folder, ".mcp.json"))));
  return lists.flatMap((list) => Object.entries(listSchema.parse(list).mcpServers));
}

/**
 * The servers registered in Claude Code: for the user, for one project, and by plugins. Those of every
 * project, as which one a checkout belongs to is for Claude Code to say.
 */
async function registeredServers(): Promise<Record<"ofUser" | "ofProjects" | "ofPlugins", Named[]>> {
  const own = process.env.CLAUDE_CONFIG_DIR;
  const folder = own || join(homedir(), ".claude");
  const [config, installs] = await Promise.all([
    readJson(join(own || homedir(), ".claude.json")).then((json) => configSchema.parse(json)),
    readJson(join(folder, "plugins", "installed_plugins.json")).then((json) => installsSchema.parse(json)),
  ]);
  const folders = new Set(Object.values(installs.plugins).flatMap((installed) => installed.map(({ installPath }) => installPath)));
  return {
    ofUser: Object.entries(config.mcpServers),
    ofProjects: Object.values(config.projects).flatMap(({ mcpServers }) => Object.entries(mcpServers)),
    ofPlugins: (await Promise.all([...folders].map(serversOfPlugin))).flat(),
  };
}

/** What a service may put before the names of its tools, told from its address: notion for https://mcp.notion.com/mcp. */
function servicesAt({ url }: Server): string[] {
  const host = /^https?:\/\/([^/:?#]+)/i.exec(url ?? "")?.[1].toLowerCase() ?? "";
  const labels = host.split(".").slice(0, -1);
  return labels.filter((label) => /^[a-z][a-z0-9-]*$/.test(label) && !["api", "mcp", "www"].includes(label));
}

/** How the names of tools start: with what they do (get_screenshot), or with their service before it (notion-get-comments). */
const startsWith = (services: Iterable<string>) => ["", ...[...services].flatMap((service) => [`${service}-`, `${service}_`])];

/**
 * The settings for an agent in `directory`, a pull request's checkout. With `connected` false it gets
 * no server at all, as in a public repository: what it reads there could end up in a draft for all to
 * read.
 */
export async function mcpSettings(directory: string, connected: boolean): Promise<McpSettings> {
  const [ofCheckout, { ofUser, ofProjects, ofPlugins }] = await Promise.all([serversOfCheckout(directory), registeredServers()]);
  const all = [...ofCheckout, ...ofUser, ...ofProjects, ...ofPlugins];
  /** Names that do not stay, whatever else is registered under them. */
  const barred = new Set(
    [
      // The command for the headers of these runs in the checkout, and elsewhere for the user's and a plugin's.
      ...[...ofCheckout, ...ofProjects].filter(([, server]) => server.headersHelper !== undefined),
      ...all.filter(([name, { url }]) => MAIL_OR_CALENDAR.test(`${name} ${url ?? ""}`)),
    ].map(([name]) => name),
  );
  const staying = connected ? all.filter(([name, server]) => addressOf(server) !== null && !barred.has(name)) : [];
  const names = new Set(staying.map(([name]) => name));

  /** The services of each server that stays, by the name it has in the names of its tools. */
  const servers = new Map<string, Set<string>>();
  for (const [name, server] of staying) {
    const known = name.replace(/[^A-Za-z0-9_-]/g, "_");
    // A server that took Paseo's name would open Paseo's own tools.
    if (known !== "paseo") servers.set(known, new Set([...(servers.get(known) ?? []), ...servicesAt(server)]));
  }
  const services = new Set([...servers.values()].flatMap((of) => [...of]));
  return {
    allowedMcpServers: connected ? [{ serverUrl: "http://*" }, { serverUrl: "https://*" }] : [],
    // By name as well, which wins over any allow list: one in the user's own settings adds to the one
    // above. Paseo's own server, which the plugin's tools come from, has a name too.
    deniedMcpServers: [...new Set(all.map(([name]) => name))].filter((name) => !names.has(name) && name !== "paseo").map((serverName) => ({ serverName })),
    allow: [...servers].flatMap(([name, of]) =>
      startsWith(of).flatMap((start) =>
        // A tool called just "fetch" mostly opens any address, so it takes a service before it.
        [...READS, ...(start ? ["fetch"] : [])].map((word) => `mcp__${name}__${start}${word}*`),
      ),
    ),
    deny: [
      ...WRITES.flatMap(inEachCase).map((word) => `mcp__*__*${word}*`),
      ...startsWith(services).flatMap((start) => WRITES_AT_START.map((word) => `mcp__*__${start}${word}*`)),
      ...OUT_OF_REACH,
    ],
  };
}
