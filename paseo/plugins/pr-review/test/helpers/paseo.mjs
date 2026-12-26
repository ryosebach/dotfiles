/**
 * Paseo, as far as a pre-review uses it, over a real clone of a repository the fake gh serves.
 *
 * - Creating a workspace checks the pull request out as Paseo does: it fetches the head GitHub keeps
 *   for it (refs/pull/<number>/head) and adds a worktree on a new branch named after the pull
 *   request's branch (with -1, -2 when the name is taken), in a folder named by `worktreeSlug`
 *   (with `ignoreSlug`, by a name of its own, as a Paseo that does not honor it).
 * - Archiving a workspace removes its worktree and fails, as git does, while the worktree has
 *   changes, such as a settings file left in it. `slowArchiveMs` holds it up for that long first.
 * - Agents come up running and stay so until archived. Each records when it last got a message: its
 *   prompt, then each one sent.
 * - Workspaces and agents made hidden (`background`) are left out of lists that do not ask for
 *   them, as Paseo leaves them out; a workspace read by its id is found either way.
 * - Notices the agents' tools send are kept in `notifications`.
 *
 * Beside the repository, `others` are cloned too, each a project of its own.
 *
 * `log` records what happened, in order: create, agent, send, stop and archive entries.
 */
import { join } from "node:path";
import { servedPullRequest } from "./github.mjs";
import { git } from "./git.mjs";
import { tempDir } from "./setup.mjs";

/**
 * Claude's models as Paseo listed them on 2026-12-22, as far as a pre-review reads them: the newest
 * of each family, older ones marked legacy, 1M variants, Fable, and the model of the user's settings.
 */
export const LISTED_MODELS = [
  { id: "claude-opus-5-6", label: "Opus 5.6", isDefault: true, thinkingOptions: ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })) },
  { id: "claude-opus-5-5", label: "Opus 5.5", legacy: true, thinkingOptions: ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })) },
  { id: "claude-fable-5-2", label: "Fable 5.2", thinkingOptions: ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })) },
  { id: "claude-opus-4-8[1m]", label: "Opus 4.8 1M", legacy: true, thinkingOptions: [{ id: "high", label: "High" }] },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6", thinkingOptions: ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })) },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", legacy: true, thinkingOptions: ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })) },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: ["off", "low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })) },
  { id: "claude-haiku-4-5", label: "Haiku 4.5", legacy: true },
  { id: "opus", label: "opus", description: "From Claude settings.json model", thinkingOptions: [{ id: "high", label: "High" }] },
];

/** Paseo's providers, as far as a pre-review asks them: Claude's models. */
export const fakeProviders = (models = LISTED_MODELS) => ({
  listModels: async (provider) => (provider === "claude" ? { models, fetchedAt: "2026-12-22T00:00:00.000Z" } : { models: [], error: "no such provider", fetchedAt: "2026-12-22T00:00:00.000Z" }),
});

const fail = (message) => {
  throw new Error(message);
};

/** The id of a repository's project. */
export const projectIdOf = ({ host = "github.com", repo }) => `project-${host === "github.com" ? "" : `${host}-`}${repo}`;

export function fakePaseo(repository, { others = [], ignoreSlug = false, slowArchiveMs = 0, models = LISTED_MODELS } = {}) {
  const repositories = new Map([repository, ...others].map((entry) => [projectIdOf(entry), entry]));
  const workspaces = new Map();
  const agents = new Map();
  const log = [];
  const notifications = [];
  let created = 0;
  const workspaceOf = (id) => workspaces.get(id) ?? fail(`no workspace ${id}`);
  // Top-level keys replace; null removes the key, as Paseo's setMetadata does.
  const patch = (target, values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === null) delete target[key];
      else target[key] = structuredClone(value);
    }
  };

  async function archiveWorkspace(id) {
    const workspace = workspaceOf(id);
    if (slowArchiveMs) await new Promise((resolve) => setTimeout(resolve, slowArchiveMs));
    if (!workspace.archived) {
      git(repositories.get(workspace.projectId).clone, "worktree", "remove", workspace.directory);
      workspace.archived = true;
      for (const agent of agents.values()) {
        if (agent.workspaceId === id && !agent.archivedAt) Object.assign(agent, { status: "closed", archivedAt: new Date().toISOString() });
      }
      log.push(["archive", id]);
    }
    return { requestId: "request", workspaceId: id, archivedAt: new Date().toISOString(), error: null };
  }

  function agentHandle(id) {
    const agent = () => agents.get(id);
    const known = () => agent() ?? fail(`no agent ${id}`);
    // What Paseo's agent snapshot has of it, as far as the plugin reads it.
    const snapshot = () => {
      const current = agent();
      if (!current) return null;
      const { status, archivedAt, lastUserMessageAt, metadata, background } = current;
      return structuredClone({ id, status, archivedAt, lastUserMessageAt, metadata, background });
    };
    return {
      id,
      get status() {
        return agent()?.status ?? null;
      },
      get archivedAt() {
        return agent()?.archivedAt ?? null;
      },
      get metadata() {
        return agent()?.metadata ?? null;
      },
      refresh: async () => (known(), { agent: snapshot(), project: null }),
      current: snapshot,
      async archive() {
        const current = known();
        Object.assign(current, { status: "closed", archivedAt: current.archivedAt ?? new Date().toISOString() });
        log.push(["stop", id]);
        return { archivedAt: current.archivedAt };
      },
      async send(text, options) {
        const current = known();
        current.sent.push({ text, options });
        current.lastUserMessageAt = new Date().toISOString();
        log.push(["send", id]);
      },
      setMetadata: async (values) => patch(known().metadata, values),
    };
  }

  function workspaceHandle(id) {
    return {
      id,
      get directory() {
        return workspaces.get(id)?.directory ?? null;
      },
      get metadata() {
        return workspaces.get(id)?.metadata ?? null;
      },
      async refresh() {
        const workspace = workspaceOf(id);
        return { id, workspaceDirectory: workspace.directory, branch: workspace.branch, metadata: workspace.metadata };
      },
      setMetadata: async (values) => patch(workspaceOf(id).metadata, values),
      archive: () => archiveWorkspace(id),
      agents: {
        async create(options) {
          agents.set(options.agentId, {
            workspaceId: id,
            config: options.config,
            prompt: options.prompt,
            title: options.title,
            labels: options.labels,
            metadata: structuredClone(options.metadata ?? {}),
            background: options.background === true,
            status: "running",
            archivedAt: null,
            lastUserMessageAt: new Date().toISOString(),
            sent: [],
          });
          log.push(["agent", options.agentId, id]);
          return agentHandle(options.agentId);
        },
      },
    };
  }

  const paseo = {
    providers: fakeProviders(models),
    projects: { list: async () => ({ projects: [...repositories].map(([projectId, { clone }]) => ({ projectId, projectKind: "git", projectRootPath: clone })) }) },
    workspaces: {
      async list({ includeBackground, filter } = {}) {
        const hidden = includeBackground === true || filter?.includeBackground === true;
        const entries = [...workspaces.values()]
          .filter((workspace) => !workspace.archived && (hidden || !workspace.background) && (!filter?.projectId || workspace.projectId === filter.projectId))
          .map((workspace) => ({ id: workspace.id, background: workspace.background, metadata: structuredClone(workspace.metadata) }));
        return { entries, pageInfo: { hasMore: false, nextCursor: null } };
      },
      ref: (workspace) => workspaceHandle(typeof workspace === "string" ? workspace : workspace.id),
      async create({ source, title, metadata, background }) {
        created += 1;
        const { projectId } = source;
        const { clone, host, owner, repo } = repositories.get(projectId) ?? fail(`no project ${projectId}`);
        const number = source.checkoutSource.number;
        const pr = servedPullRequest({ host, owner, repo, number }) ?? fail(`#${number} is not served`);
        const directory = join(tempDir("wt-"), ignoreSlug ? "checkout" : source.worktreeSlug);
        git(clone, "fetch", "--quiet", "origin", `+refs/pull/${number}/head:refs/remotes/origin/pull/${number}`);
        let branch = pr.headRef;
        for (let suffix = 1; git(clone, "branch", "--list", branch).trim() !== ""; suffix += 1) branch = `${pr.headRef}-${suffix}`;
        git(clone, "worktree", "add", "--quiet", "-b", branch, directory, pr.headSha);
        const id = `workspace-${created}`;
        workspaces.set(id, { id, projectId, directory, branch, title, metadata: structuredClone(metadata ?? {}), background: background === true, archived: false });
        log.push(["create", id, number]);
        return workspaceHandle(id);
      },
      archive: (workspace) => archiveWorkspace(typeof workspace === "string" ? workspace : workspace.id),
    },
    agents: { ref: (agent) => agentHandle(typeof agent === "string" ? agent : agent.id) },
  };

  return {
    paseo,
    workspaces,
    agents,
    log,
    notifications,
    /** The workspaces not archived. */
    live: () => [...workspaces.values()].filter((workspace) => !workspace.archived),
    /** What a tool call of the agent gets, as Paseo hands it over. */
    toolContext(agentId) {
      const agent = agents.get(agentId);
      return {
        agent: {
          id: agentId,
          workspaceId: agent.workspaceId,
          parentAgentId: null,
          provider: agent.config.provider,
          cwd: workspaces.get(agent.workspaceId).directory,
          title: agent.title,
          background: false,
          metadata: agent.metadata,
        },
        paseo,
        notifications: {
          async send(input) {
            notifications.push(structuredClone(input));
            return { status: "sent", notificationId: `notice-${notifications.length}` };
          },
        },
        signal: new AbortController().signal,
      };
    },
  };
}
