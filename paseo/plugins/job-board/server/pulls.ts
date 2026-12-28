import { execCommand } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { PullRequestRef } from "../shared/links";

/** How long `gh` may take, in milliseconds. The plan of a day does without what it does not say in time. */
const TIMEOUT = 20_000;
/** Pull requests asked about at most, for all jobs together. */
const MOST = 100;

/** What GitHub says of a pull request, as far as it tells whether a job about it is finished. */
export const pullStateSchema = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  reviewDecision: z.string().nullable(),
  mergedAt: z.string().nullable(),
  viewerDidAuthor: z.boolean(),
  viewerLatestReview: z.object({ state: z.string(), submittedAt: z.string().nullable() }).nullable(),
});
export type PullState = z.infer<typeof pullStateSchema>;

/** A pull request as a key. GitHub tells no names apart by case. */
export const pullKey = ({ host, owner, repo, number }: PullRequestRef) => `${host}/${owner}/${repo}#${number}`.toLowerCase();

/** The query for several pull requests of one host, each under an alias of its own: `p0`, `p1` and so on. */
export function pullsQuery(refs: readonly PullRequestRef[]): string {
  // Owner and name hold nothing but letters, digits, `_`, `.` and `-` (`pullRequestOf`).
  const asked = refs.map(({ owner, repo, number }, index) => `p${index}: repository(owner: "${owner}", name: "${repo}") { pullRequest(number: ${number}) { ...told } }`);
  return [
    "fragment told on PullRequest { state isDraft reviewDecision mergedAt viewerDidAuthor viewerLatestReview { state submittedAt } }",
    `query { ${asked.join(" ")} }`,
  ].join("\n");
}

/** The states in GitHub's answer to `pullsQuery`, by `pullKey`. One it could not find is left out. */
export function readPulls(refs: readonly PullRequestRef[], answer: string): Map<string, PullState> {
  const states = new Map<string, PullState>();
  let data: Record<string, { pullRequest?: unknown } | null> | null | undefined;
  try {
    data = (JSON.parse(answer) as { data?: typeof data }).data;
  } catch {
    return states;
  }
  for (const [index, ref] of refs.entries()) {
    const parsed = pullStateSchema.safeParse(data?.[`p${index}`]?.pullRequest);
    if (parsed.success) states.set(pullKey(ref), parsed.data);
  }
  return states;
}

/** The output of `gh`, also when it fails: it does when GitHub finds one of several pull requests missing. */
async function gh(args: string[]): Promise<string> {
  try {
    return (await execCommand("gh", args, { timeout: TIMEOUT })).stdout;
  } catch (error) {
    const { stdout } = (error ?? {}) as { stdout?: unknown };
    return typeof stdout === "string" ? stdout : "";
  }
}

/**
 * The hosts `gh` is logged in to. Links come from agents, and `gh` would send a token of its
 * environment to any host that looks like an enterprise's, so no other host is asked.
 */
async function knownHosts(): Promise<Set<string>> {
  try {
    const { hosts = {} } = JSON.parse(await gh(["auth", "status", "--json", "hosts"])) as { hosts?: Record<string, unknown> };
    return new Set(Object.keys(hosts));
  } catch {
    return new Set();
  }
}

/** The states of pull requests, by `pullKey`, read with `gh`, one call per host. It never fails: what cannot be read is left out. */
export async function pullStates(refs: readonly PullRequestRef[]): Promise<Map<string, PullState>> {
  const wanted = [...new Map(refs.map((ref) => [pullKey(ref), ref])).values()].slice(0, MOST);
  if (wanted.length === 0) return new Map();
  const known = await knownHosts();
  const hosts = [...new Set(wanted.map((ref) => ref.host))].filter((host) => known.has(host));
  const answers = await Promise.all(
    hosts.map(async (host) => {
      const there = wanted.filter((ref) => ref.host === host);
      return readPulls(there, await gh(["api", "graphql", "--hostname", host, "-f", `query=${pullsQuery(there)}`]));
    }),
  );
  return new Map(answers.flatMap((states) => [...states]));
}
