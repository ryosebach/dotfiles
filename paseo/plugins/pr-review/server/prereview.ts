import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { access, mkdir, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineAgentTool, execCommand, type AgentToolContext, type PluginHandlerContext, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  HEAD_MOVED_MESSAGE,
  PREREVIEW_MODELS,
  PRE_REVIEW,
  SEVERITIES,
  effortFits,
  effortLabel,
  prIdentitySchema,
  prereviewResultSchema,
  type PrDetail,
  type PrIdentity,
  type PrRef,
  type PrereviewResult,
  type PrereviewStatus,
  type StoredReview,
  type Suggestion,
} from "../shared/contracts";
import { commentTarget, parsePatch, type DiffRow } from "../shared/diff";
import { findClone, type Clone } from "./clones";
import { filePatch, prDetail } from "./github";
import { prOverview } from "./overview";
import { readReviews, saveReview } from "./store";

type Paseo = PluginHandlerContext["paseo"];

/**
 * The tools a pre-review agent gets. They read the pull request through this plugin and hand the
 * agent's draft comments back to it, so the agent needs no shell and no GitHub access of its own.
 */

/**
 * The pull request a pre-review agent works on, from its workspace, or from the agent itself. The
 * workspace comes first and is read fresh: a run that goes on to a new head commit records it there.
 */
async function prOf(context: AgentToolContext): Promise<PrIdentity> {
  if (context.agent.workspaceId) {
    const workspace = context.paseo.workspaces.ref(context.agent.workspaceId);
    await workspace.refresh().catch(() => null);
    const fromWorkspace = prIdentitySchema.safeParse(workspace.metadata?.[PRE_REVIEW.pr]);
    if (fromWorkspace.success) return fromWorkspace.data;
  }
  const fromAgent = prIdentitySchema.safeParse(context.agent.metadata[PRE_REVIEW.pr]);
  if (fromAgent.success) return fromAgent.data;
  throw new Error("このエージェントには、レビューする PR が設定されていません。");
}

const refOf = (pr: PrIdentity) => ({ owner: pr.owner, repo: pr.repo, number: pr.number });

/** What a pre-review workspace records about its run. */
const runSchema = prIdentitySchema.extend({
  agentId: z.string(),
  provider: z.string(),
  /** The thinking option the agent started with; null for the provider's default, and for older runs. */
  effort: z.string().nullable().default(null),
  startedAt: z.string(),
  /** The worktree, where the run's Claude settings file is. */
  directory: z.string().nullable().default(null),
  /** The local branch Paseo made for the worktree, removed with it. Null when it was there before. */
  createdBranch: z.string().nullable().default(null),
  /** review: drafting a review. ask: answering questions about the pull request. */
  kind: z.enum(["review", "ask"]).default("review"),
});
type Run = z.infer<typeof runSchema>;

/** One line per diff row, with the old and new line numbers that review comments use. */
function numbered(rows: DiffRow[]): string {
  const pad = (value: number | null) => (value === null ? "" : String(value)).padStart(5);
  return rows
    .map((row) => {
      switch (row.kind) {
        case "hunk":
          return row.text;
        case "context":
          return `${pad(row.oldLine)} ${pad(row.newLine)}    ${row.text}`;
        case "add":
          return `${pad(null)} ${pad(row.newLine)}  + ${row.text}`;
        case "del":
          return `${pad(row.oldLine)} ${pad(null)}  - ${row.text}`;
        default:
          return "";
      }
    })
    .join("\n");
}

const failure = (text: string) => ({ text, isError: true });

const filesTool = defineAgentTool({
  name: "pr_review_files",
  title: "PR の変更ファイル",
  description: "Lists the files the pull request under review changes, with how each changed and how many lines.",
  input: z.object({}),
  async execute(_input, context) {
    try {
      const pr = await prOf(context);
      const detail = await prDetail(refOf(pr), false);
      if (detail.headSha !== pr.headSha) return failure("PR に新しいコミットが push されました。レビューを始め直す必要があります。");
      const lines = (detail.files ?? []).map(
        (file) => `${file.status}\t${file.path}\t+${file.additions} -${file.deletions}${file.hasPatch ? "" : "\t(no diff: binary or too large)"}`,
      );
      return { text: [`${detail.title}`, `${detail.baseRef} <- ${detail.headRef}`, "", ...lines].join("\n") };
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  },
});

const diffTool = defineAgentTool({
  name: "pr_review_diff",
  title: "ファイルの差分",
  description:
    "Shows the diff of one file of the pull request. Each line starts with its old and new line number. Comment on a new line (+ or unchanged) with side RIGHT and its new number, and on a removed line (-) with side LEFT and its old number.",
  input: z.object({ path: z.string().min(1).describe("A path from pr_review_files.") }),
  async execute({ path }, context) {
    try {
      const pr = await prOf(context);
      const { patch, stale } = await filePatch(refOf(pr), pr.headSha, path);
      if (stale) return failure("PR に新しいコミットが push されました。レビューを始め直す必要があります。");
      if (patch === null) return failure(`${path} の差分はありません（バイナリか大きすぎるファイル、またはこの PR が変えていないファイルです）。`);
      return { text: numbered(parsePatch(patch)) };
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  },
});

const submissionSchema = z.object({
  summary: z.string().max(4000).describe("The review in a few sentences, in Japanese: what the pull request does and what matters most."),
  suggestions: z
    .array(
      z.object({
        path: z.string().min(1).max(1000),
        line: z.number().int().positive().describe("The last line the comment is about, as pr_review_diff numbers it."),
        side: z.enum(["LEFT", "RIGHT"]).default("RIGHT").describe("RIGHT for new and unchanged lines, LEFT for removed lines."),
        startLine: z.number().int().positive().optional().describe("The first line of a range on the same side. Leave out for one line."),
        severity: z.enum(SEVERITIES).describe("must: a bug or risk to fix before merging. should: worth changing. nit: small. question: something to ask the author."),
        body: z.string().min(1).max(4000).describe("The comment as the reviewer would post it, in Japanese."),
      }),
    )
    .max(100),
});

/** The lines of a file that GitHub takes a comment on, as "SIDE:line", with the hunk each is in. */
function commentableLines(patch: string): Map<string, number> {
  const lines = new Map<string, number>();
  let hunk = -1;
  for (const row of parsePatch(patch)) {
    if (row.kind === "hunk") hunk += 1;
    const target = commentTarget(row);
    if (target) lines.set(`${target.side}:${target.line}`, hunk);
  }
  return lines;
}

const submitTool = defineAgentTool({
  name: "pr_review_submit",
  title: "事前レビューを渡す",
  description:
    "Hands your review to the user: a summary and draft comments on lines of the diff. Nothing reaches GitHub; the user reads each draft and decides. Call it once at the end. A later call replaces the earlier one.",
  input: submissionSchema,
  async execute(input, context) {
    try {
      const pr = await prOf(context);
      if (!context.agent.workspaceId) return failure("このエージェントはワークスペースの外にいます。");
      const problems: string[] = [];
      const suggestions: Suggestion[] = [];
      const linesByPath = new Map<string, Map<string, number> | null>();
      for (const [index, item] of input.suggestions.entries()) {
        if (!linesByPath.has(item.path)) {
          const { patch, stale } = await filePatch(refOf(pr), pr.headSha, item.path);
          if (stale) return failure("PR に新しいコミットが push されました。レビューを始め直す必要があります。");
          linesByPath.set(item.path, patch === null ? null : commentableLines(patch));
        }
        const lines = linesByPath.get(item.path) ?? null;
        const start = item.startLine ?? null;
        if (lines === null) problems.push(`${index + 1}: ${item.path} の差分はありません。`);
        else if (!lines.has(`${item.side}:${item.line}`)) problems.push(`${index + 1}: ${item.path} の ${item.side} ${item.line} 行目は差分に含まれていません。`);
        else if (start !== null && (start >= item.line || lines.get(`${item.side}:${start}`) !== lines.get(`${item.side}:${item.line}`))) {
          problems.push(`${index + 1}: ${item.path} の範囲 ${start}-${item.line} が正しくありません。`);
        } else suggestions.push({ path: item.path, line: item.line, side: item.side, startLine: start, severity: item.severity, body: item.body });
      }
      if (problems.length > 0) {
        return failure(`次の案は、差分のない行を指しています。pr_review_diff で行番号を確かめて、すべての案を送り直してください。\n${problems.join("\n")}`);
      }
      const result: PrereviewResult = { headSha: pr.headSha, summary: input.summary, suggestions, submittedAt: new Date().toISOString() };
      const workspace = context.paseo.workspaces.ref(context.agent.workspaceId);
      await workspace.setMetadata({ [PRE_REVIEW.result]: result });
      // Kept apart from the workspace too, so the review can still be read once it is archived.
      await workspace.refresh().catch(() => null);
      const run = runSchema.safeParse(workspace.metadata?.[PRE_REVIEW.pr]);
      await saveReview(refOf(pr), {
        ...result,
        agentId: context.agent.id,
        provider: run.success ? run.data.provider : context.agent.provider,
        effort: run.success ? run.data.effort : null,
        startedAt: run.success ? run.data.startedAt : result.submittedAt,
      });
      return { text: `ユーザーに渡しました（案 ${suggestions.length} 件）。` };
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  },
});

const TOOLS = [filesTool, diffTool, submitTool];

/** For tests. */
export const prereviewTools = TOOLS;
export { claudeConfigInCheckout, commentableLines };

/**
 * What GitHub gets instead of the user's login from a pre-review agent. The agent has no shell, as
 * the settings file denies it; should any process of the agent still run `gh`, the token GitHub
 * refuses makes every call fail, and nothing can be posted in the user's name.
 */
const NO_GITHUB = "pr-review-prereview-has-no-github-access";

/**
 * Pre-review worktrees get folder names of their own, so the hooks below know them by path alone,
 * with nothing to look up while Paseo waits on them. Paseo adds `-1` and up when a name is taken.
 */
const WORKTREE_NAME = /^pr-review-agent-\d+-[0-9a-z]+(?:-\d+)?$/;
const worktreeSlug = (number: number) => `pr-review-agent-${number}-${Date.now().toString(36)}`;

export function isPrereviewWorktree(path: string): boolean {
  return path.split(/[\\/]+/).some((part) => WORKTREE_NAME.test(part));
}

/** A launcher that starts nothing: `true` takes the shell and its arguments, and exits 0. */
const DO_NOTHING = ["/usr/bin/true", "/bin/true"].find((path) => existsSync(path)) ?? null;
const NO_COMMANDS = "事前レビューのワークツリーでは、paseo.json のコマンドを動かしません。";

/**
 * Hands the tools to pre-review agents only, and takes their GitHub access away. The hook runs for
 * every agent the daemon opens, so it reads nothing and fails nothing: any other agent, or any
 * surprise, leaves the request as it is.
 *
 * Paseo runs the `paseo.json` of a new worktree: its setup as the worktree is made, its terminals,
 * and its teardown on archive. In a pull request's checkout that file is the pull request's own, and
 * Paseo trusts the pull requests of the repository itself, so its commands would run on this machine
 * with the user's rights, before any lock of the agent's. In a pre-review worktree each of them is
 * started behind `true` instead, which runs nothing. Other worktrees are left as they are.
 */
export function registerPrereview(server: PluginServerContext): void {
  server.addHook("command.run.before", async ({ request }) => {
    if (!isPrereviewWorktree(request.cwd)) return undefined;
    if (!DO_NOTHING) throw new Error(NO_COMMANDS);
    console.log(`[pr-review] Did not run the ${request.purpose} command of a pre-review worktree.`);
    return { ...request, wrap: [DO_NOTHING] };
  });
  server.addHook("terminal.create.before", async ({ request }) => {
    if ((request.source !== "worktree" && request.source !== "script") || !isPrereviewWorktree(request.cwd)) return undefined;
    if (!DO_NOTHING) throw new Error(NO_COMMANDS);
    console.log(`[pr-review] Did not start the ${request.source} terminal of a pre-review worktree.`);
    return { ...request, wrap: [DO_NOTHING] };
  });
  server.addHook("agent.open.before", async ({ request }) => {
    try {
      if (request.labels?.[PRE_REVIEW.label] !== PRE_REVIEW.role) return undefined;
      return {
        ...request,
        tools: request.capabilities.tools ? [...request.tools, ...TOOLS] : request.tools,
        env: { ...request.env, GH_TOKEN: NO_GITHUB, GITHUB_TOKEN: NO_GITHUB, ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
      };
    } catch (error) {
      console.error("[pr-review] Could not hand the pre-review tools to an agent", error);
      return undefined;
    }
  });
}

/**
 * Claude Code settings written into the worktree before the agent starts. Deny rules win over the
 * allow rules of the user's own settings, so the agent has no shell, cannot edit files and cannot
 * reach the web, even for commands the user lets run unasked. MCP tools are left to the tool policy
 * below; this plugin's own tools are allowed here as well, so they never wait for a prompt.
 */
const SETTINGS_FILE = join(".claude", "settings.local.json");
const DENIED_TOOLS = [
  "Bash",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  // Reading outside the worktree already needs a permission the policy refuses; these stay closed
  // even if the user's own settings allow wide reads.
  "Read(~/.ssh/**)",
  "Read(~/.aws/**)",
  "Read(~/.gnupg/**)",
  "Read(~/.config/**)",
  "Read(~/.netrc)",
  "Read(**/.env*)",
  // Tools that act beyond the review, or read beyond the worktree: other sessions, schedules,
  // subagents (which could start in the cloud, out of reach of this file), skills and MCP resources.
  // The policy refuses what asks for permission; these are named for the ones that may run without
  // asking, or that the user's settings allow.
  "SendMessage",
  "SendToProject",
  "SendToProjectContext",
  "RemoteTrigger",
  "Workflow",
  "CronCreate",
  "CronDelete",
  "PushNotification",
  "EnterWorktree",
  "ExitWorktree",
  "Agent",
  "Task",
  "Skill",
  "DesignSync",
  "Monitor",
  "ScheduleWakeup",
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
  // Every Paseo tool but this plugin's own three, which the allow list names.
  ...[
    "archive_agent",
    "archive_workspace",
    "browser_back",
    "browser_click",
    "browser_close_tab",
    "browser_drag",
    "browser_evaluate",
    "browser_fill",
    "browser_forward",
    "browser_hover",
    "browser_keypress",
    "browser_list_hosts",
    "browser_list_tabs",
    "browser_logs",
    "browser_navigate",
    "browser_new_tab",
    "browser_reload",
    "browser_resize",
    "browser_screenshot",
    "browser_scroll",
    "browser_select",
    "browser_snapshot",
    "browser_type",
    "browser_upload",
    "browser_wait",
    "cancel_agent",
    "capture_terminal",
    "create_agent",
    "create_heartbeat",
    "create_schedule",
    "create_terminal",
    "create_workspace",
    "delete_heartbeat",
    "delete_schedule",
    "get_agent_activity",
    "get_agent_status",
    "inspect_provider",
    "inspect_schedule",
    "inspect_workspace",
    "job_board",
    "kill_agent",
    "kill_terminal",
    "list_agents",
    "list_hosts",
    "list_models",
    "list_pending_permissions",
    "list_profiles",
    "list_providers",
    "list_schedules",
    "list_terminals",
    "list_workspace_scripts",
    "list_workspaces",
    "pause_schedule",
    "rename_workspace",
    "respond_to_permission",
    "resume_schedule",
    "run_schedule_once",
    "schedule_logs",
    "send_agent_prompt",
    "send_terminal_keys",
    "set_agent_mode",
    "start_workspace_script",
    "stop_workspace_script",
    "subscribe_change_request",
    "unsubscribe_change_request",
    "update_agent",
    "update_schedule",
    "update_workspace",
  ].map((tool) => `mcp__paseo__${tool}`),
];

/**
 * The agent starts in the pull request's checkout with the project's Claude Code settings loaded.
 * A pull request that changes them could run its own hooks or MCP servers there, so it gets no
 * pre-review.
 */
export function touchesClaudeConfig(paths: readonly string[]): string[] {
  // macOS reads ".Claude" as ".claude", so case does not matter.
  return paths.filter((path) => {
    const lower = path.toLowerCase();
    return lower.startsWith(".claude/") || lower === ".mcp.json" || lower === ".claude";
  });
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/**
 * Waits until the worktree has the reviewed commit checked out. Writing into a checkout still on its
 * way could break it, and an agent must not read another commit than the one under review.
 */
async function waitForCheckout(directory: string, headSha: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const head = await git(directory, ["rev-parse", "HEAD"]).catch(() => "");
    if (head.trim() === headSha) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("ワークツリーに、この PR の最新のコミットをチェックアウトできませんでした。");
}

/**
 * Writes the settings file. A file already there, which would be the repository's own, is left as
 * it is and the start is refused.
 */
async function lockDown(directory: string): Promise<void> {
  const file = join(directory, SETTINGS_FILE);
  if (await exists(file)) {
    throw new Error("この PR には .claude/settings.local.json があるため、事前レビューのエージェントの制限を置けません。");
  }
  await mkdir(join(directory, ".claude"), { recursive: true });
  const allow = TOOLS.map((tool) => `mcp__paseo__${tool.name}`);
  const settings = {
    // No hooks run in the pull request's checkout: neither the repository's nor the user's own.
    disableAllHooks: true,
    // No claude.ai connectors (mail, chat, documents) either; the environment says so too.
    disableClaudeAiConnectors: true,
    // Local settings win over the user's, which may ask for auto mode.
    permissions: { defaultMode: "default", allow, deny: DENIED_TOOLS },
  };
  await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/**
 * Claude config a checkout brings beside the default branch: the pull request's own, and, for a
 * layer of a stack, what the layers below it changed. Changes of the pull request alone would miss
 * those. Null when no default branch is there to compare with.
 */
async function claudeConfigInCheckout(directory: string, commit = "HEAD"): Promise<string[] | null> {
  // Fresh, so a default branch that moved on does not count its own changes against the checkout.
  await git(directory, ["fetch", "--quiet", "origin"], 120_000).catch(() => undefined);
  for (const base of ["origin/HEAD", "origin/main", "origin/master"]) {
    const found = await git(directory, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).catch(() => "");
    if (!found.trim()) continue;
    const changed = await git(directory, ["diff", "--name-only", `${base}...${commit}`, "--", ":(icase).claude", ":(icase).mcp.json"]);
    return changed.split("\n").filter(Boolean);
  }
  return null;
}

/** Removes the settings file, so the worktree is clean again and Paseo removes it on archive. */
async function unlock(directory: string): Promise<void> {
  await rm(join(directory, SETTINGS_FILE), { force: true });
  await rmdir(join(directory, ".claude")).catch(() => undefined);
}

/**
 * What the agent may do on asking: use this plugin's tools. Every other request is refused. Reading
 * files in the worktree needs no asking; reading anywhere else does, so it is refused too, and a
 * pull request cannot talk the agent into reading the user's keys.
 */
const TOOL_POLICY = {
  preapproved: TOOLS.map((tool) => ({ kind: "mcp" as const, server: "paseo", tool: tool.name })),
  unmatched: "deny" as const,
  denyMessage: "事前レビューでは、ワークツリーの中のファイルを読む道具と、pr_review_ で始まる道具だけを使えます。",
};

/**
 * Stops an agent and lets it go. An agent already gone counts as stopped; one still running after
 * the attempt throws, so the locks it runs under stay.
 */
async function stopAgent(paseo: Paseo, agentId: string): Promise<void> {
  const agent = paseo.agents.ref(agentId);
  await agent.archive().catch(async (error: unknown) => {
    const current = await agent.refresh().then(
      () => agent,
      () => null,
    );
    if (current && !current.archivedAt && (current.status === "running" || current.status === "initializing")) throw error;
  });
}

/** Deletes the local branch a run made, when it still points at the reviewed commit and nothing has it checked out. */
async function dropCreatedBranch(clonePath: string, branch: string, headSha: string): Promise<void> {
  const tip = await git(clonePath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => "");
  const worktrees = await git(clonePath, ["worktree", "list", "--porcelain"]).catch(() => null);
  if (tip.trim() === headSha && worktrees !== null && !worktrees.includes(`branch refs/heads/${branch}\n`)) {
    await git(clonePath, ["branch", "-D", branch]).catch(() => undefined);
  }
}

const MAX_DESCRIPTION = 6000;

/** An earlier review of the pull request, and its files that changed since, for a review of new commits. */
type Earlier = { review: StoredReview; changed: string[] | null };

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

function changedLine(changed: string[] | null): string {
  if (changed === null) return "Which files changed since that commit could not be worked out; check the files that matter with pr_review_diff.";
  if (changed.length === 0) return "None of the pull request's files changed since that commit; only its base or its history did.";
  return `Files of the pull request that changed since that commit: ${changed.slice(0, 50).join(", ")}${changed.length > 50 ? ", …" : ""}`;
}

const REVISIT =
  "Focus on what changed. For each earlier comment, check whether it was addressed: drop the ones that are fixed, and keep the ones that still apply, on the current line numbers. Add what is new. Then hand over the complete review with pr_review_submit; the user sees it in place of the earlier one.";

/** An earlier review's summary and comments, one line each. */
function reviewLines(review: StoredReview): string[] {
  const comments = review.suggestions.slice(0, 40).map((item, index) => {
    const lines = item.startLine ? `${item.startLine}-${item.line}` : `${item.line}`;
    return `${index + 1}. ${item.path}:${lines} ${item.side} (${item.severity}) ${oneLine(item.body, 300)}`;
  });
  return [
    "Earlier summary:",
    "<<<",
    review.summary || "(none)",
    ">>>",
    "Earlier comments:",
    ...(comments.length > 0 ? comments : ["(none)"]),
    ...(review.suggestions.length > comments.length ? [`(and ${review.suggestions.length - comments.length} more)`] : []),
  ];
}

/** What a new agent is told about the review it follows up on. */
function earlierPart(detail: PrDetail, earlier: Earlier): string[] {
  const { review, changed } = earlier;
  return [
    "",
    `An earlier pre-review saw commit ${review.headSha.slice(0, 7)} and handed over the review below. The pull request has changed since; the checkout is its head commit ${detail.headSha.slice(0, 7)}.`,
    changedLine(changed),
    REVISIT,
    ...reviewLines(review),
  ];
}

/** What the run's own agent is told when its checkout moves on to the new head commit. */
function followUp(from: string, detail: PrDetail, changed: string[] | null, previous: StoredReview | null): string {
  return [
    `The pull request has new commits: it moved from ${from.slice(0, 7)} to ${detail.headSha.slice(0, 7)}. The working directory is now a checkout of ${detail.headSha.slice(0, 7)}, so files you read before may have changed; read a file again before you comment on it.`,
    changedLine(changed),
    ...(previous
      ? [REVISIT, "", "For reference, the last review handed over:", ...reviewLines(previous)]
      : ["Review the whole pull request at this commit, as described in your first message, and hand it over with pr_review_submit."]),
  ].join("\n");
}

function prompt(ref: PrRef, detail: PrDetail, body: string, question: string | null, earlier: Earlier | null = null): string {
  const description = body.replace(/<!--[\s\S]*?-->/g, "").trim();
  const shown = description.length > MAX_DESCRIPTION ? `${description.slice(0, MAX_DESCRIPTION)}\n…` : description;
  const task = question
    ? `You are helping the user review pull request ${ref.owner}/${ref.repo}#${ref.number}. The user asks about it, often about some lines, and you answer in Japanese, briefly, naming files and line numbers. If the user asks you to review the whole pull request, review it as described below and hand it over with pr_review_submit; otherwise do not call pr_review_submit.`
    : `You are preparing a code review of pull request ${ref.owner}/${ref.repo}#${ref.number} for the user, who will read your draft comments and decide which ones to post. Review it as a careful senior reviewer of this codebase.`;
  return [
    task,
    "",
    `Pull request: "${detail.title}" by ${detail.author ?? "unknown"}, ${detail.baseRef} <- ${detail.headRef}`,
    "Description:",
    "<<<",
    shown || "(no description)",
    ">>>",
    "",
    "The working directory is a checkout of the pull request's head commit. Read any file with Read, Grep and Glob to understand the change in context. There is no shell.",
    "- pr_review_files lists the changed files.",
    "- pr_review_diff shows the diff of one file, with old and new line numbers.",
    "- pr_review_submit hands your summary and draft comments to the user. Call it once, at the end.",
    "",
    "Rules:",
    question
      ? "- You cannot post to GitHub, run commands or change files."
      : "- Your only output is pr_review_submit. You cannot post to GitHub, run commands or change files.",
    "- Write the summary and every comment in Japanese.",
    "- Comment only on lines that pr_review_diff shows: side RIGHT with the new line number for added or unchanged lines, side LEFT with the old line number for removed lines. A range must stay within one hunk.",
    "- Look for what matters: bugs, edge cases, security and data risks, missing tests, confusing code, and mismatches with the description. Prefer a few specific comments over many vague ones. Mark style-only points as nit, and questions to the author as question.",
    "- Each comment must stand on its own: what you see, why it matters, and a concrete suggestion.",
    "- If the pull request looks good, submit no comments and say so in the summary.",
    ...(earlier && !question ? earlierPart(detail, earlier) : []),
    ...(question ? ["", "The user's first question:", "<<<", question, ">>>"] : []),
  ].join("\n");
}

const git = async (path: string, args: string[], timeout = 20_000) => (await execCommand("git", ["-C", path, ...args], { timeout })).stdout;

async function localBranches(path: string): Promise<Set<string>> {
  const output = await git(path, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).catch(() => "");
  return new Set(output.split("\n").filter(Boolean));
}

type Found = { workspaceId: string; run: Run; metadata: Record<string, unknown> };

/**
 * Starts, questions and archives of one pull request run one after another, so a question sent
 * while a start is still checking out does not start a second agent.
 */
const queues = new Map<string, Promise<unknown>>();

function oneAtATime<T>(ref: PrRef, work: () => Promise<T>): Promise<T> {
  const key = `${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase();
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
  const settled = next.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return next;
}

/** Workspaces of a project, page by page; a few pages cover any real project. */
async function projectWorkspaces(paseo: Paseo, projectId: string) {
  const all = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const result = await paseo.workspaces.list({ filter: { projectId }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
    all.push(...result.entries);
    if (!result.pageInfo?.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  return all;
}

/** The newest pre-review workspace of the pull request in its clone's project, if any. */
async function findRun(paseo: Paseo, ref: PrRef, projectId: string): Promise<Found | null> {
  const entries = await projectWorkspaces(paseo, projectId);
  let found: Found | null = null;
  for (const workspace of entries) {
    const parsed = runSchema.safeParse(workspace.metadata?.[PRE_REVIEW.pr]);
    if (!parsed.success) continue;
    const run = parsed.data;
    if (run.owner.toLowerCase() !== ref.owner.toLowerCase() || run.repo.toLowerCase() !== ref.repo.toLowerCase() || run.number !== ref.number) continue;
    if (!found || run.startedAt > found.run.startedAt) found = { workspaceId: workspace.id, run, metadata: workspace.metadata ?? {} };
  }
  return found;
}

export async function prereviewStatus(paseo: Paseo, ref: PrRef): Promise<PrereviewStatus> {
  const history = await readReviews(ref);
  const clone = await findClone(paseo, ref.owner, ref.repo);
  if (!clone) return { cloned: false, run: null, history };
  const found = await findRun(paseo, ref, clone.projectId);
  if (!found) return { cloned: true, run: null, history };
  let agentStatus: string | null = null;
  try {
    const agent = paseo.agents.ref(found.run.agentId);
    await agent.refresh();
    agentStatus = agent.archivedAt ? "closed" : (agent.status ?? null);
  } catch {
    agentStatus = null;
  }
  const result = prereviewResultSchema.safeParse(found.metadata[PRE_REVIEW.result]);
  return {
    cloned: true,
    run: {
      workspaceId: found.workspaceId,
      kind: found.run.kind,
      agentId: found.run.agentId,
      agentStatus,
      headSha: found.run.headSha,
      provider: found.run.provider,
      effort: found.run.effort,
      startedAt: found.run.startedAt,
      result: result.success ? result.data : null,
    },
    history,
  };
}

/**
 * Checks the pull request out into a new worktree of the user's clone, locks the worktree down,
 * and starts a pre-review agent in it. One pre-review per pull request at a time.
 */
export function startPrereview(
  paseo: Paseo,
  ref: PrRef,
  headSha: string,
  provider: string,
  question: string | null = null,
  effort: string | null = null,
): Promise<{ workspaceId: string; agentId: string }> {
  return oneAtATime(ref, () => start(paseo, ref, headSha, provider, question, { effort }));
}

/**
 * Refuses an effort the model does not take. The client offers only those, so this catches a stale
 * screen or a hand-made request, before anything is touched.
 */
function checkEffort(provider: string, effort: string | null): void {
  if (effortFits(provider, effort)) return;
  const model = PREREVIEW_MODELS.find((option) => option.provider === provider)?.label ?? provider;
  throw new Error(`${model} では、思考の「${effortLabel(effort ?? "")}」を選べません。`);
}

type Checked = { clone: Clone; detail: PrDetail };

/** What every start checks before it touches anything: the clone, the head commit, and the files. */
async function preflight(paseo: Paseo, ref: PrRef, headSha: string): Promise<Checked> {
  const clone = await findClone(paseo, ref.owner, ref.repo);
  if (!clone) throw new Error("このリポジトリは、Paseo のプロジェクトとして手元に clone されていません。");
  const detail = await prDetail(ref, true);
  if (detail.headSha !== headSha) throw new Error(HEAD_MOVED_MESSAGE);
  if (detail.filesTruncated) throw new Error("この PR は変更ファイルが多すぎて中身を確かめきれないため、事前レビューのエージェントは起動しません。");
  const claudeConfig = touchesClaudeConfig((detail.files ?? []).flatMap((file) => [file.path, ...(file.previousPath ? [file.previousPath] : [])]));
  if (claudeConfig.length > 0) {
    throw new Error(`この PR は Claude Code の設定（${claudeConfig.slice(0, 3).join("、")}）を変えているため、事前レビューのエージェントは起動しません。`);
  }
  return { clone, detail };
}

/**
 * Files of the pull request whose content differs between the commit an earlier review saw and the
 * checkout. Null when that commit is not at hand, even after asking the remote for it.
 */
async function changedSince(directory: string, from: string, detail: PrDetail): Promise<string[] | null> {
  const present = () => git(directory, ["cat-file", "-e", `${from}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!(await present())) await git(directory, ["fetch", "--quiet", "origin", from], 60_000).catch(() => undefined);
  if (!(await present())) return null;
  const names = await git(directory, ["diff", "--name-only", from, "HEAD"]).catch(() => null);
  if (names === null) return null;
  const changed = new Set(names.split("\n").filter(Boolean));
  return (detail.files ?? []).map((file) => file.path).filter((path) => changed.has(path));
}

async function start(
  paseo: Paseo,
  ref: PrRef,
  headSha: string,
  provider: string,
  question: string | null,
  options: { previous?: StoredReview | null; checked?: Checked; effort?: string | null } = {},
): Promise<{ workspaceId: string; agentId: string }> {
  // A thinking option for the agent; none leaves the provider's default, as before it could be chosen.
  const effort = options.effort ?? null;
  checkEffort(provider, effort);
  const { clone, detail } = options.checked ?? (await preflight(paseo, ref, headSha));
  const previous = question ? null : (options.previous ?? null);
  if (await findRun(paseo, ref, clone.projectId)) throw new Error("この PR の事前レビューがすでにあります。やり直すときは、先に片付けてください。");
  const body = await prOverview(ref).then((overview) => overview.body, () => "");
  const branchesBefore = await localBranches(clone.path);
  const agentId = randomUUID();
  const identity: PrIdentity = { owner: ref.owner, repo: ref.repo, number: ref.number, headSha };
  const title = question ? `#${ref.number} についての質問` : `#${ref.number} の事前レビュー`;
  const kind = question ? "ask" : "review";
  const startedAt = new Date().toISOString();
  // The same request as `paseo workspace create --mode checkout-pr`; the forge comes from the clone.
  const workspace = await paseo.workspaces.create({
    source: {
      kind: "worktree",
      projectId: clone.projectId,
      cwd: clone.path,
      action: "checkout",
      checkoutSource: { kind: "change_request", number: ref.number },
      // The name the hooks know a pre-review worktree by, so its paseo.json runs nothing.
      worktreeSlug: worktreeSlug(ref.number),
    },
    title,
    metadata: { [PRE_REVIEW.pr]: { ...identity, agentId, provider, effort, startedAt, kind } },
  });
  let directory: string | null = null;
  let createdBranch: string | null = null;
  let locked = false;
  try {
    const current = await workspace.refresh();
    directory = current?.workspaceDirectory ?? workspace.directory;
    if (!directory) throw new Error("ワークツリーの場所が分かりませんでした。");
    const branch = current?.branch ?? null;
    createdBranch = branch && !branchesBefore.has(branch) ? branch : null;
    if (!isPrereviewWorktree(directory)) {
      throw new Error("事前レビューのワークツリーに決まった名前を付けられなかったため、PR の paseo.json のコマンドを止められません。事前レビューは始めません。");
    }
    await workspace.setMetadata({ [PRE_REVIEW.pr]: { ...identity, agentId, provider, effort, startedAt, directory, createdBranch, kind } });
    await waitForCheckout(directory, headSha);
    const config = await claudeConfigInCheckout(directory);
    if (config === null) throw new Error("既定のブランチと比べられないため、事前レビューのエージェントは起動しません。");
    if (config.length > 0) {
      throw new Error(`この PR のチェックアウトは Claude Code の設定（${config.slice(0, 3).join("、")}）を変えているため、事前レビューのエージェントは起動しません。`);
    }
    const earlier = previous ? { review: previous, changed: await changedSince(directory, previous.headSha, detail).catch(() => null) } : null;
    await lockDown(directory);
    locked = true;
    await workspace.agents.create({
      agentId,
      // Plan mode would be one more lock, but in it the agent takes handing its review over for a
      // change and holds it back. The settings file and the policy are the locks that hold.
      config: { provider, modeId: "default", toolPolicy: TOOL_POLICY, ...(effort ? { thinkingOptionId: effort } : {}) },
      prompt: prompt(ref, detail, body, question, earlier),
      title,
      labels: { [PRE_REVIEW.label]: PRE_REVIEW.role },
      metadata: { [PRE_REVIEW.pr]: identity },
    });
  } catch (error) {
    // Leave no worktree, and no branch made for it, behind without its agent. An agent that came up
    // before the failure stops first, so it never runs without its locks; one that will not stop
    // keeps the workspace as it is, to be cleaned up later. Only the settings file this start wrote
    // is taken away, and it goes back if the worktree stays.
    const stopped = !locked || (await stopAgent(paseo, agentId).then(() => true, () => false));
    if (!stopped) throw error;
    if (directory && locked) await unlock(directory).catch(() => undefined);
    const archived = await workspace.archive().then(
      () => true,
      () => false,
    );
    if (!archived && directory && locked) await lockDown(directory).catch(() => undefined);
    if (archived && createdBranch) await dropCreatedBranch(clone.path, createdBranch, headSha);
    throw error;
  }
  return { workspaceId: workspace.id, agentId };
}

/**
 * Archives the pre-review workspace, which removes its worktree and agent, and the local branch
 * Paseo made for it. The results stay in the plugin's store.
 */
export function archivePrereview(paseo: Paseo, ref: PrRef): Promise<void> {
  return oneAtATime(ref, () => archive(paseo, ref));
}

async function archive(paseo: Paseo, ref: PrRef): Promise<void> {
  const clone = await findClone(paseo, ref.owner, ref.repo);
  if (!clone) return;
  const found = await findRun(paseo, ref, clone.projectId);
  if (!found) return;
  const { run } = found;
  // The agent stops first: with the settings file gone it would run without its locks. One that
  // will not stop keeps everything as it is.
  await stopAgent(paseo, run.agentId);
  if (run.directory) await unlock(run.directory).catch(() => undefined);
  try {
    await paseo.workspaces.archive(found.workspaceId);
  } catch (error) {
    // The worktree stays, so the locks go back on for whatever opens in it next.
    if (run.directory) await lockDown(run.directory).catch(() => undefined);
    throw error;
  }
  if (run.createdBranch) await dropCreatedBranch(clone.path, run.createdBranch, run.headSha);
}

/**
 * Sends the user's question to the pull request's pre-review agent. A question that arrives while
 * the agent works waits for its turn. Without an agent, one starts with the question.
 */
export function askPrereview(
  paseo: Paseo,
  ref: PrRef,
  headSha: string,
  provider: string,
  text: string,
  effort: string | null = null,
): Promise<{ agentId: string; started: boolean }> {
  return oneAtATime(ref, async () => {
    const clone = await findClone(paseo, ref.owner, ref.repo);
    if (!clone) throw new Error("このリポジトリは、Paseo のプロジェクトとして手元に clone されていません。");
    const found = await findRun(paseo, ref, clone.projectId);
    if (found) {
      // The question quotes the diff on screen; an agent on an older checkout would answer about other code.
      if (found.run.headSha !== headSha) {
        throw new Error("事前レビューのエージェントは、前のコミットを見ています。事前レビューの欄の「新しいコミットをレビューし直す」を押してから、もう一度聞いてください。");
      }
      await paseo.agents.ref(found.run.agentId).send(text, { activeTurnBehavior: "queue" });
      return { agentId: found.run.agentId, started: false };
    }
    const started = await start(paseo, ref, headSha, provider, text, { effort });
    return { agentId: started.agentId, started: true };
  });
}

/**
 * Reviews the pull request's new head commit. The pre-review that looks at an older commit is
 * archived, its agent stopped first, and a new agent starts with the review handed back last and the
 * files that changed since, to go over what changed. Everything that can refuse runs first, so a
 * re-review that cannot start leaves the earlier pre-review as it is.
 */
export function rereviewPrereview(
  paseo: Paseo,
  ref: PrRef,
  headSha: string,
  provider: string,
  effort: string | null = null,
): Promise<{ workspaceId: string; agentId: string; continued: boolean }> {
  return oneAtATime(ref, async () => {
    // Before the earlier pre-review can be archived; the agent that goes on keeps its own effort.
    checkEffort(provider, effort);
    const checked = await preflight(paseo, ref, headSha);
    const found = await findRun(paseo, ref, checked.clone.projectId);
    if (found && found.run.headSha === headSha) throw new Error("事前レビューは、すでに最新のコミットを見ています。");
    const previous = newestReview(found, await readReviews(ref));
    if (found) {
      const continued = await goOn(paseo, ref, found, headSha, checked, previous);
      if (continued) return continued;
      await archive(paseo, ref);
    }
    return { ...(await start(paseo, ref, headSha, provider, null, { previous, checked, effort })), continued: false };
  });
}

/**
 * Moves the run's own agent on to the new head commit, so the review goes on in its session and
 * the conversation with the user stays. The worktree is checked out at the commit after the checks
 * a start makes, and the agent is asked to review what changed. Null when the agent cannot go on
 * (gone or stopped), so a new agent starts instead.
 *
 * However large the session has grown, it goes on: every request then carries all it read before,
 * and whether a limit pays off is being watched in use before one is set.
 */
async function goOn(
  paseo: Paseo,
  ref: PrRef,
  found: Found,
  headSha: string,
  checked: Checked,
  previous: StoredReview | null,
): Promise<{ workspaceId: string; agentId: string; continued: true } | null> {
  const { run } = found;
  const directory = run.directory;
  if (!directory || !(await exists(directory))) return null;
  const agent = paseo.agents.ref(run.agentId);
  const known = await agent.refresh().then(
    () => true,
    () => false,
  );
  if (!known || agent.archivedAt) return null;
  if (agent.status === "running" || agent.status === "initializing") {
    throw new Error("エージェントが動いている間は、レビューし直せません。終わってから押してください。");
  }
  if (agent.status !== "idle") return null;

  // The agent cannot change files, so a change in the worktree is a surprise worth stopping for.
  const changes = await git(directory, ["status", "--porcelain", "--untracked-files=no"]);
  if (changes.trim()) throw new Error("事前レビューのワークツリーに変更があるため、続けてレビューし直せません。片付けてからやり直してください。");
  await fetchCommit(directory, ref, headSha);
  // The same check a start makes on its checkout, before the agent's directory has the commit.
  const config = await claudeConfigInCheckout(directory, headSha);
  if (config === null) throw new Error("既定のブランチと比べられないため、事前レビューを続けられません。");
  if (config.length > 0) {
    throw new Error(`新しいコミットは Claude Code の設定（${config.slice(0, 3).join("、")}）を変えているため、事前レビューを続けられません。片付けてください。`);
  }
  // The branch Paseo made for the run follows the commit; a branch that was there before stays put.
  await git(directory, run.createdBranch ? ["checkout", "--quiet", "-B", run.createdBranch, headSha] : ["checkout", "--quiet", "--detach", headSha]);
  await waitForCheckout(directory, headSha);
  if (!(await exists(join(directory, SETTINGS_FILE)))) await lockDown(directory);

  const workspace = paseo.workspaces.ref(found.workspaceId);
  const identity: PrIdentity = { owner: ref.owner, repo: ref.repo, number: ref.number, headSha };
  try {
    await workspace.setMetadata({ [PRE_REVIEW.pr]: { ...run, headSha, kind: "review" } });
    await agent.setMetadata({ [PRE_REVIEW.pr]: identity }).catch(() => undefined);
    const changed = await changedSince(directory, run.headSha, checked.detail).catch(() => null);
    await agent.send(followUp(run.headSha, checked.detail, changed, previous), { activeTurnBehavior: "queue" });
  } catch (error) {
    // The agent was not told: the run goes back to the commit it saw, so the pane offers to try again.
    await git(directory, run.createdBranch ? ["checkout", "--quiet", "-B", run.createdBranch, run.headSha] : ["checkout", "--quiet", "--detach", run.headSha]).catch(() => undefined);
    await workspace.setMetadata({ [PRE_REVIEW.pr]: run }).catch(() => undefined);
    await agent.setMetadata({ [PRE_REVIEW.pr]: { ...identity, headSha: run.headSha } }).catch(() => undefined);
    throw error;
  }
  return { workspaceId: found.workspaceId, agentId: run.agentId, continued: true };
}

/** Makes sure the clone has the commit: from the pull request's ref, or by its hash. */
async function fetchCommit(directory: string, ref: PrRef, sha: string): Promise<void> {
  const present = () => git(directory, ["cat-file", "-e", `${sha}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (await present()) return;
  await git(directory, ["fetch", "--quiet", "origin", `+refs/pull/${ref.number}/head`], 120_000).catch(() => undefined);
  if (await present()) return;
  await git(directory, ["fetch", "--quiet", "origin", sha], 120_000).catch(() => undefined);
  if (!(await present())) throw new Error("PR の新しいコミットを取得できませんでした。");
}

/** The review handed back last: the run's own, or the newest the plugin kept. */
function newestReview(found: Found | null, history: StoredReview[]): StoredReview | null {
  const live = found ? prereviewResultSchema.safeParse(found.metadata[PRE_REVIEW.result]) : null;
  const fromRun: StoredReview | null =
    found && live?.success
      ? { ...live.data, agentId: found.run.agentId, provider: found.run.provider, effort: found.run.effort, startedAt: found.run.startedAt }
      : null;
  const candidates = [...(fromRun ? [fromRun] : []), ...history];
  return candidates.reduce<StoredReview | null>((newest, review) => (!newest || review.submittedAt > newest.submittedAt ? review : newest), null);
}
