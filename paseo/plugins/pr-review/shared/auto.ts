/**
 * Pre-reviews that start on their own when a review is asked of the user: the user's settings, which
 * requests they are for, and what the settings screen is told. The daemon starts them (server/auto.ts).
 *
 * A pull request gets one this way once, its first. Going over new commits stays a press of the
 * button (the user's word, 2026-12-24).
 */
import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { prereviewEffortSchema, type PrRef } from "./contracts";

/** What the settings screen offers for the two limits. */
export const AT_ONCE_CHOICES = [1, 2, 3, 4] as const;
export const PER_DAY_CHOICES = [10, 20, 30, 50] as const;

/** On the daemon's machine, as the daemon does the starting. Off until the user turns it on. */
export const autoSettings = defineSettings({
  id: "auto-prereview",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false),
    /** The model's family, such as "opus". Its model of the day is used, so the choice does not grow old. */
    family: z.string().default("opus"),
    /** Null for the provider's default. Left out for a model that does not take it. */
    effort: prereviewEffortSchema.nullable().default(null),
    /** Pre-reviews at work at once, those the user started included. */
    atOnce: z.number().int().min(1).max(10).default(2),
    /** Starts in a day, by the daemon's clock. */
    perDay: z.number().int().min(1).max(100).default(30),
    /** Repositories nothing starts in, by `repoKey`. A repository cloned later is in until it is left out. */
    leftOut: z.array(z.string()).default([]),
  }),
});
export type AutoSettings = z.infer<typeof autoSettings.schema>;

export const repoKey = ({ owner, repo }: { owner: string; repo: string }) => `${owner}/${repo}`.toLowerCase();
export const prKey = (ref: PrRef) => `${repoKey(ref)}#${ref.number}`;

/** A pull request that asks the user for a review, as far as a start needs to know it. */
export type ReviewRequest = PrRef & { headSha: string; isDraft: boolean; fromBot: boolean; fromFork: boolean };

/**
 * Whether a pre-review may start on a request, by what it is: no draft, no pull request of a bot,
 * and none in a repository left out. Nor one from a fork: anyone can open that, and an agent would
 * read it before the user has looked at it once. The user can still start one there by hand.
 */
export function mayStartOn(request: ReviewRequest, leftOut: readonly string[]): boolean {
  return !request.isDraft && !request.fromBot && !request.fromFork && !leftOut.includes(repoKey(request));
}

/** One start tried without the user. */
export const autoTrySchema = z.object({
  /** When it began. With the pull request, this tells one try from another. */
  at: z.string(),
  owner: z.string(),
  repo: z.string(),
  number: z.number().int(),
  headSha: z.string(),
  /** "trying" until it is known how it went, and for good when the plugin stopped in the middle. */
  outcome: z.enum(["trying", "started", "failed"]),
  /** Why it failed. */
  reason: z.string().nullable().default(null),
});
export type AutoTry = z.infer<typeof autoTrySchema>;

/** Tries that count for the day's limit. One that may have an agent at work counts too. */
export const startsOn = (day: Date, tries: readonly AutoTry[]) =>
  tries.filter((entry) => entry.outcome !== "failed" && new Date(entry.at).toDateString() === day.toDateString()).length;

/** What the settings screen shows beside the settings. */
export const autoStatusRpc = defineRpc({
  name: "pr.prereview.auto.status",
  input: z.object({}),
  output: z.object({
    /** GitHub repositories cloned as Paseo projects, as owner/name. */
    repos: z.array(z.string()),
    startedToday: z.number().int(),
    /** When the requests were last looked at, and what stood in the way if they could not be. */
    lastLook: z.object({ at: z.string(), error: z.string().nullable() }).nullable(),
    /** The latest tries, newest first. */
    tries: z.array(autoTrySchema),
  }),
});
export type AutoStatus = z.infer<typeof autoStatusRpc.output>;
