import type { PrRef, Stack } from "../shared/contracts";
import { graphql } from "./gh";

const STACK_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      stackEntry { position }
      stack {
        number size baseRefName
        entries(first: 100) { nodes { position pullRequest { number title state isDraft additions deletions viewerLatestReview { state } } } }
      }
    }
  }
}`;

type RawStack = {
  repository: {
    pullRequest: {
      stackEntry: { position?: number } | null;
      stack: {
        number?: number;
        size?: number;
        baseRefName?: string;
        entries?: {
          nodes?: ({
            position?: number;
            pullRequest?: {
              number?: number;
              title?: string;
              state?: string;
              isDraft?: boolean;
              additions?: number;
              deletions?: number;
              viewerLatestReview?: { state?: string } | null;
            } | null;
          } | null)[];
        };
      } | null;
    } | null;
  } | null;
};

/** The stack of a pull request, bottom first, and where the pull request sits in it. */
export async function prStack(ref: PrRef): Promise<{ stack: Stack | null; position: number | null }> {
  const data = await graphql<RawStack>(ref.host, STACK_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number });
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error("PR が見つかりません。");
  const raw = pr.stack;
  if (!raw || typeof raw.number !== "number") return { stack: null, position: null };
  const entries = (raw.entries?.nodes ?? [])
    .flatMap((node) => {
      const entry = node?.pullRequest;
      if (typeof node?.position !== "number" || typeof entry?.number !== "number") return [];
      return [
        {
          position: node.position,
          number: entry.number,
          title: entry.title ?? "",
          state: entry.state ?? "OPEN",
          isDraft: entry.isDraft ?? false,
          approvedByMe: entry.viewerLatestReview?.state === "APPROVED",
          additions: entry.additions ?? 0,
          deletions: entry.deletions ?? 0,
        },
      ];
    })
    .sort((a, b) => a.position - b.position);
  return {
    stack: { number: raw.number, size: raw.size ?? entries.length, baseRef: raw.baseRefName ?? "", entries },
    position: pr.stackEntry?.position ?? null,
  };
}
