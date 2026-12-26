import { execCommand } from "@getpaseo/plugin/server";
import { GITHUB_HOST, isGitHubHost } from "../shared/hosts";

/** Large pull requests return several megabytes of file data. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

type Variables = Record<string, string | number | boolean | undefined>;

/**
 * Runs `gh api` on a GitHub host with an argument list, never through a shell, and returns its
 * standard output. The host is always named: on its own, `gh` goes by GH_HOST, or by the one host it
 * is logged in to.
 */
export async function gh(host: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execCommand("gh", ["api", "--hostname", host, ...args], { maxBuffer: MAX_OUTPUT_BYTES, timeout: TIMEOUT_MS });
    return stdout;
  } catch (error) {
    throw new Error(describeFailure(error, host));
  }
}

/** Runs a GraphQL query with variables on a host. Errors in the response are thrown. */
export async function graphql<Data>(host: string, query: string, variables: Variables = {}): Promise<Data> {
  const args = ["graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(variables)) {
    if (value === undefined) continue;
    // -f passes a raw string. -F converts types, but it reads a value starting with "@" as a file
    // path, so it is used only for numbers and booleans.
    if (typeof value === "string") args.push("-f", `${key}=${value}`);
    else args.push("-F", `${key}=${String(value)}`);
  }
  const body = JSON.parse(await gh(host, args)) as { data?: Data | null; errors?: { message?: string }[] };
  const messages = graphqlMessages(body);
  if (messages) throw new Error(messages);
  if (!body.data) throw new Error("GitHub から空の応答が返りました。");
  return body.data;
}

/** Fetches every page of a REST list endpoint of a host, such as `repos/o/r/pulls/1/files?per_page=100`. */
export async function restList<Item>(host: string, path: string): Promise<Item[]> {
  const pages = JSON.parse(await gh(host, ["--paginate", "--slurp", path])) as Item[][];
  return pages.flat();
}

const HOSTS_KEPT_MS = 5 * 60_000;
let keptHosts: { at: number; hosts: string[] } | null = null;
let readingHosts: Promise<string[]> | null = null;

/**
 * The GitHub hosts `gh` is logged in to, github.com first, kept for a few minutes. When `gh` cannot
 * say, the ones it named last, so none goes missing without a word; before it named any, github.com.
 */
function githubHosts(refresh: boolean): Promise<string[]> {
  if (!refresh && keptHosts && Date.now() - keptHosts.at < HOSTS_KEPT_MS) return Promise.resolve(keptHosts.hosts);
  readingHosts ??= readHosts()
    .then(
      (hosts) => {
        keptHosts = { at: Date.now(), hosts };
        return hosts;
      },
      () => keptHosts?.hosts ?? [GITHUB_HOST],
    )
    .finally(() => {
      readingHosts = null;
    });
  return readingHosts;
}

/** A host whose login has gone bad is one too: a call to it says so, where leaving it out would not. */
async function readHosts(): Promise<string[]> {
  const { stdout } = await execCommand("gh", ["auth", "status", "--json", "hosts"], { timeout: TIMEOUT_MS });
  const { hosts = {} } = JSON.parse(stdout) as { hosts?: Record<string, unknown> };
  const found = Object.keys(hosts).filter(isGitHubHost);
  const others = found.filter((host) => host !== GITHUB_HOST);
  // Logged in nowhere, github.com is asked all the same, and says that a login is needed.
  return found.includes(GITHUB_HOST) || others.length === 0 ? [GITHUB_HOST, ...others] : others;
}

/** Hosts that could not be asked, and why. */
export type Unreachable = { host: string; reason: string }[];

export const unreachableText = (unreachable: Unreachable) => unreachable.map(({ host, reason }) => `${host}：${reason}`).join("\n");

/**
 * Asks every host `gh` is logged in to, all at once: what they answered, and the ones that could not
 * be asked. When none could, it throws why. `refresh` reads the hosts anew.
 */
export async function askEveryHost<Answer>(ask: (host: string) => Promise<Answer>, refresh = false): Promise<{ answers: Answer[]; unreachable: Unreachable }> {
  const hosts = await githubHosts(refresh);
  const answers: Answer[] = [];
  const unreachable: Unreachable = [];
  for (const [index, result] of (await Promise.allSettled(hosts.map(ask))).entries()) {
    if (result.status === "fulfilled") answers.push(result.value);
    else unreachable.push({ host: hosts[index], reason: result.reason instanceof Error ? result.reason.message : String(result.reason) });
  }
  if (answers.length === 0) throw new Error(unreachable.length === 1 ? unreachable[0].reason : unreachableText(unreachable));
  return { answers, unreachable };
}

function graphqlMessages(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return errors.map((error) => (error && typeof error.message === "string" ? error.message : String(error))).join("\n");
}

function describeFailure(error: unknown, host: string): string {
  const failure = (error ?? {}) as { code?: unknown; stderr?: unknown; stdout?: unknown; message?: unknown };
  if (failure.code === "ENOENT") return "gh コマンドが見つかりません。GitHub CLI をインストールしてください。";
  const stderr = typeof failure.stderr === "string" ? failure.stderr.trim() : "";
  if (/gh auth login|not logged in/i.test(stderr)) {
    return `gh が ${host} にログインしていません。ターミナルで gh auth login --hostname ${host} を実行してください。`;
  }
  if (typeof failure.stdout === "string" && failure.stdout.trim().startsWith("{")) {
    try {
      const messages = graphqlMessages(JSON.parse(failure.stdout));
      if (messages) return messages;
    } catch {
      // Not JSON after all; fall through to stderr.
    }
  }
  if (stderr) return stderr;
  return typeof failure.message === "string" ? failure.message : String(error);
}
