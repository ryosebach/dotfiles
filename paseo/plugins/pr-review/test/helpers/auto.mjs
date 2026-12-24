/**
 * What the tests of the pre-reviews that start on their own share: a stack whose pull requests ask
 * the user for a review one by one, and what to look at after.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { forgetClones } from "../../server/clones.ts";
import { autoSettings } from "../../shared/auto.ts";
import { servePullRequest } from "./github.mjs";
import { stackOfPullRequests } from "./git.mjs";
import { fakePaseo } from "./paseo.mjs";

export const DATA = join(process.env.PASEO_HOME, "plugin-data", "pr-review");
export const TRIES = join(DATA, "auto-starts.jsonl");
export const HAIKU = "claude/claude-haiku-5-5";

export const S = stackOfPullRequests({
  repo: "auto",
  baseFiles: { "README.md": "# auto\n" },
  layers: [51, 52, 53, 54, 55, 56, 57].map((number) => ({ number, files: { [`src/file${number}.ts`]: `export const file${number} = 1;\n` } })),
});
/** The stack's pull requests as they are before any push, read from git once. */
const asPushed = new Map(S.numbers.map((number) => [number, S.pullRequest(number)]));

/** Settings with the starts on, and `changes`. */
export const on = (changes = {}) => ({ ...autoSettings.schema.parse({ enabled: true }), ...changes });

/** Has a pull request of the stack ask the user for a review, opened in the order of the numbers, with `changes`. */
export const ask = (number, changes = {}) => servePullRequest({ ...asPushed.get(number), requested: "me", createdAt: `2026-12-01T00:00:${number}Z`, ...changes });

/**
 * Serves the stack, whose pull requests in `asked` ask for a review, each with what is laid over it,
 * and forgets every record.
 */
export function setup(asked, options) {
  rmSync(DATA, { recursive: true, force: true });
  forgetClones();
  for (const number of S.numbers) {
    if (asked[number]) ask(number, asked[number]);
    else servePullRequest(asPushed.get(number));
  }
  return fakePaseo(S, options);
}

/** The pull requests a workspace was made for, in order. */
export const checkedOut = (fake) => fake.log.filter(([kind]) => kind === "create").map(([, , number]) => number);
/** Every agent's turn is over. */
export const settle = (fake) => {
  for (const agent of fake.agents.values()) if (agent.status === "running") agent.status = "idle";
};
export const numbersOf = (tries) => tries.map((entry) => [entry.number, entry.outcome]);
