import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ReviewRequest } from "../shared/auto";
import type { LinkPreview, PrDetail, PrFile, PrList, PrRef, PrSummary } from "../shared/contracts";
import { GITHUB_HOST, prName } from "../shared/hosts";
import { movedClone } from "./clones";
import { generatedAmong } from "./generated";
import { askEveryHost, gh, graphql, restList, type Unreachable } from "./gh";

type Paseo = PluginHandlerContext["paseo"];

const PR_FRAGMENT = `
fragment Pr on PullRequest {
  number title url isDraft updatedAt reviewDecision additions deletions changedFiles
  author { login }
  repository { name owner { login } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  stack { id number size }
  stackEntry { position }
}`;

const LIST_QUERY = `
query($requested: String!, $reviewed: String!, $mine: String!) {
  requested: search(query: $requested, type: ISSUE, first: 50) { nodes { ...Pr } }
  reviewed: search(query: $reviewed, type: ISSUE, first: 50) { nodes { ...Pr } }
  mine: search(query: $mine, type: ISSUE, first: 50) { nodes { ...Pr } }
}
${PR_FRAGMENT}`;

const OPEN_PRS = "is:pr is:open archived:false sort:updated-desc";

const LIST_SEARCHES = {
  requested: `${OPEN_PRS} review-requested:@me`,
  // A pull request leaves review-requested:@me once the user submits a review. Keeping it here
  // means a re-review request or new commits are still easy to find.
  reviewed: `${OPEN_PRS} reviewed-by:@me -author:@me -review-requested:@me`,
  mine: `${OPEN_PRS} author:@me`,
};

/** Pull requests that ask the user for a review, for the pre-reviews that start on their own. */
const REQUESTS_QUERY = `
query($requests: String!) {
  requests: search(query: $requests, type: ISSUE, first: 100) {
    nodes {
      ... on PullRequest {
        number createdAt isDraft isCrossRepository headRefOid
        author { __typename }
        repository { name owner { login } }
      }
    }
  }
}`;

/**
 * Asked of the user by name, not of a team of theirs, and not reviewed by the user yet: one asked
 * again after a review is past its first. The oldest first, so they are taken in turn, and a stack
 * from its lower layers up.
 */
const REQUESTS_SEARCH = "is:pr is:open archived:false user-review-requested:@me -reviewed-by:@me sort:created-asc";

const DETAIL_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      title url state isDraft headRefOid headRefName baseRefName
      author { login }
      files(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`;

/** GitHub lists at most 3000 files of a pull request, 100 per page. */
const MAX_FILE_PAGES = 30;
const MAX_FILES = 3000;
/** Clients poll the list; one search a minute on each host is enough for all of them. */
const LIST_TTL_MS = 60_000;
/** File lists, with their diffs, are kept for the pull requests opened most recently. */
const MAX_CACHED_PRS = 20;

type RawPr = {
  number?: number;
  title?: string;
  url?: string;
  isDraft?: boolean;
  updatedAt?: string;
  reviewDecision?: string | null;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  author?: { login?: string } | null;
  repository?: { name?: string; owner?: { login?: string } };
  commits?: { nodes?: ({ commit?: { statusCheckRollup?: { state?: string } | null } } | null)[] };
  stack?: { id?: string; number?: number; size?: number } | null;
  stackEntry?: { position?: number } | null;
};

type RawDetail = {
  repository: {
    pullRequest: {
      title: string;
      url: string;
      state: string;
      isDraft: boolean;
      headRefOid: string;
      headRefName: string;
      baseRefName: string;
      author: { login: string } | null;
      files: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: ({ path: string; viewerViewedState: string | null } | null)[] | null;
      } | null;
    } | null;
  } | null;
};

type RestFile = {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
};

function toSummary(host: string, raw: RawPr | null): PrSummary | null {
  // Search results can hold issues as well; they come back as empty objects without a number.
  if (!raw || typeof raw.number !== "number" || !raw.repository?.name || !raw.repository.owner?.login) return null;
  return {
    host,
    owner: raw.repository.owner.login,
    repo: raw.repository.name,
    number: raw.number,
    title: raw.title ?? "",
    url: raw.url ?? "",
    author: raw.author?.login ?? null,
    isDraft: raw.isDraft ?? false,
    updatedAt: raw.updatedAt ?? "",
    reviewDecision: raw.reviewDecision ?? null,
    checks: raw.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    changedFiles: raw.changedFiles ?? 0,
    stack:
      raw.stack?.id && typeof raw.stack.number === "number" && typeof raw.stackEntry?.position === "number"
        ? { id: `${host}/${raw.stack.id}`, number: raw.stack.number, size: raw.stack.size ?? 0, position: raw.stackEntry.position }
        : null,
  };
}

let listCache: { at: number; value: PrList } | null = null;
let listInFlight: Promise<PrList> | null = null;

/** Drops the cached list, so the next request reads GitHub again. */
export function forgetList(): void {
  listCache = null;
}

/** The pull requests of every host `gh` is logged in to, in one list. */
export function listPrs(paseo: Paseo, refresh: boolean): Promise<PrList> {
  if (!refresh && listCache && Date.now() - listCache.at < LIST_TTL_MS) return Promise.resolve(listCache.value);
  if (listInFlight) return listInFlight;
  listInFlight = fetchList(paseo, refresh).finally(() => {
    listInFlight = null;
  });
  return listInFlight;
}

const SECTIONS = ["reviewRequested", "reviewedByMe", "mine"] as const;
type Sections = Pick<PrList, (typeof SECTIONS)[number]>;

async function sectionsOf(host: string): Promise<Sections> {
  type Result = { nodes?: (RawPr | null)[] } | null;
  const data = await graphql<{ requested: Result; reviewed: Result; mine: Result }>(host, LIST_QUERY, LIST_SEARCHES);
  const summaries = (result: Result) => (result?.nodes ?? []).map((raw) => toSummary(host, raw)).filter((pr) => pr !== null);
  return { reviewRequested: summaries(data.requested), reviewedByMe: summaries(data.reviewed), mine: summaries(data.mine) };
}

/**
 * Whether the pull request was left behind on github.com by a repository that has moved to an
 * enterprise's host, which brought a copy of it along. A pull request on an enterprise's host is
 * never taken for one: the user may not have pointed the clone at the new host yet.
 */
async function leftBehind(paseo: Paseo, pr: PrSummary): Promise<boolean> {
  return pr.host === GITHUB_HOST && (await movedClone(paseo, pr).catch(() => null)) !== null;
}

async function fetchList(paseo: Paseo, refresh: boolean): Promise<PrList> {
  const { answers, unreachable } = await askEveryHost(sectionsOf, refresh);
  const value: PrList = { reviewRequested: [], reviewedByMe: [], mine: [], unreachable, movedAway: 0, fetchedAt: new Date().toISOString() };
  for (const section of SECTIONS) {
    for (const pr of answers.flatMap((answer) => answer[section])) {
      if (await leftBehind(paseo, pr)) value.movedAway += 1;
      else value[section].push(pr);
    }
    // Each host gave its own by the time of the last update; together they go by it again.
    value[section].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  listCache = { at: Date.now(), value };
  return value;
}

type RawRequest = {
  number?: number;
  createdAt?: string;
  isDraft?: boolean;
  isCrossRepository?: boolean;
  headRefOid?: string;
  author?: { __typename?: string } | null;
  repository?: { name?: string; owner?: { login?: string } };
};

async function requestsOn(host: string): Promise<ReviewRequest[]> {
  const data = await graphql<{ requests: { nodes?: (RawRequest | null)[] } | null }>(host, REQUESTS_QUERY, { requests: REQUESTS_SEARCH });
  return (data.requests?.nodes ?? []).flatMap((raw) => {
    if (!raw || typeof raw.number !== "number" || !raw.headRefOid || !raw.repository?.name || !raw.repository.owner?.login) return [];
    return [
      {
        host,
        owner: raw.repository.owner.login,
        repo: raw.repository.name,
        number: raw.number,
        headSha: raw.headRefOid,
        createdAt: raw.createdAt ?? "",
        isDraft: raw.isDraft === true,
        fromBot: raw.author?.__typename === "Bot",
        fromFork: raw.isCrossRepository === true,
      },
    ];
  });
}

/** The open pull requests of every host that ask the user for a first review, the oldest first. */
export async function reviewRequests(): Promise<{ requests: ReviewRequest[]; unreachable: Unreachable }> {
  const { answers, unreachable } = await askEveryHost(requestsOn);
  return { requests: answers.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt)), unreachable };
}

const filesCache = new Map<string, { headSha: string; files: RestFile[] }>();

async function restFiles(ref: PrRef, headSha: string, refresh: boolean): Promise<RestFile[]> {
  const key = prName(ref);
  const cached = filesCache.get(key);
  if (!refresh && cached?.headSha === headSha) return cached.files;
  const files = await restList<RestFile>(ref.host, `repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files?per_page=100`);
  filesCache.delete(key);
  filesCache.set(key, { headSha, files });
  while (filesCache.size > MAX_CACHED_PRS) {
    const oldest = filesCache.keys().next().value;
    if (oldest === undefined) break;
    filesCache.delete(oldest);
  }
  return files;
}

/** Title, branches and files of a pull request, with the viewer's Viewed state of each file and whether it is generated. */
export async function prDetail(paseo: Paseo, ref: PrRef, refresh: boolean): Promise<PrDetail> {
  const viewed = new Map<string, string | null>();
  let pr: NonNullable<NonNullable<RawDetail["repository"]>["pullRequest"]> | null = null;
  let after: string | undefined;
  for (let page = 0; page < MAX_FILE_PAGES; page++) {
    const data = await graphql<RawDetail>(ref.host, DETAIL_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number, after });
    const current = data.repository?.pullRequest;
    if (!current) throw new Error(`${prName(ref)} が見つかりません。`);
    pr ??= current;
    for (const node of current.files?.nodes ?? []) {
      if (node) viewed.set(node.path, node.viewerViewedState);
    }
    if (!current.files?.pageInfo.hasNextPage || !current.files.pageInfo.endCursor) break;
    after = current.files.pageInfo.endCursor;
  }
  if (!pr) throw new Error(`${prName(ref)} が見つかりません。`);

  const rest = await restFiles(ref, pr.headRefOid, refresh);
  const generated = await generatedAmong(paseo, ref, rest.map((file) => file.filename));
  const files: PrFile[] = rest.map((file) => ({
    path: file.filename,
    previousPath: file.previous_filename ?? null,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    viewedState: viewed.get(file.filename) ?? null,
    hasPatch: typeof file.patch === "string" && file.patch.length > 0,
    generated: generated.has(file.filename),
    // GitHub anchors each file in "Files changed" with the SHA-256 of its path.
    githubUrl: `${pr.url}/files#diff-${createHash("sha256").update(file.filename).digest("hex")}`,
  }));
  return {
    title: pr.title,
    url: pr.url,
    author: pr.author?.login ?? null,
    state: pr.state,
    isDraft: pr.isDraft,
    baseRef: pr.baseRefName,
    headRef: pr.headRefName,
    headSha: pr.headRefOid,
    files,
    filesTruncated: rest.length >= MAX_FILES,
  };
}

const HEAD_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { headRefOid } }
}`;

/** The head commit the pull request has on GitHub now. Unlike the cached diffs, always asked fresh. */
export async function prHead(ref: PrRef): Promise<string | null> {
  const data = await graphql<{ repository: { pullRequest: { headRefOid: string } | null } | null }>(ref.host, HEAD_QUERY, {
    owner: ref.owner,
    repo: ref.repo,
    number: ref.number,
  });
  return data.repository?.pullRequest?.headRefOid ?? null;
}

const STATE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { state } }
}`;

export type PrState = "OPEN" | "MERGED" | "CLOSED";

/** Whether the pull request is open, merged or closed on GitHub now; null when GitHub says none of them. */
export async function prState(ref: PrRef): Promise<PrState | null> {
  const data = await graphql<{ repository: { pullRequest: { state: string } | null } | null }>(ref.host, STATE_QUERY, {
    owner: ref.owner,
    repo: ref.repo,
    number: ref.number,
  });
  const state = data.repository?.pullRequest?.state;
  return state === "OPEN" || state === "MERGED" || state === "CLOSED" ? state : null;
}

/**
 * The diff of one file at `headSha`. `stale` means the pull request has moved to another head
 * commit, and the client should load the detail again.
 */
export async function filePatch(ref: PrRef, headSha: string, path: string): Promise<{ patch: string | null; stale: boolean }> {
  let cached = filesCache.get(prName(ref));
  if (!cached || cached.headSha !== headSha) {
    // The cache was dropped (a plugin reload, or many pull requests opened since) or is older.
    // Fill it again only while the pull request still has the head the client is showing.
    const data = await graphql<{ repository: { pullRequest: { headRefOid: string } | null } | null }>(ref.host, HEAD_QUERY, {
      owner: ref.owner,
      repo: ref.repo,
      number: ref.number,
    });
    if (data.repository?.pullRequest?.headRefOid !== headSha) return { patch: null, stale: true };
    await restFiles(ref, headSha, false);
    cached = filesCache.get(prName(ref));
    if (!cached) return { patch: null, stale: true };
  }
  const file = cached.files.find((candidate) => candidate.filename === path);
  return { patch: file?.patch ?? null, stale: false };
}

/** Larger files are not sent to the app; the diff still shows their hunks. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_CACHED_TEXTS = 50;
const textCache = new Map<string, { text: string | null; tooLarge: boolean }>();

/** The content of a file at a commit, read through the contents API as raw text. */
export async function fileText(ref: PrRef, headSha: string, path: string): Promise<{ text: string | null; tooLarge: boolean }> {
  const key = `${prName(ref)}@${headSha}:${path}`;
  const cached = textCache.get(key);
  if (cached) return cached;
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  let raw: string | null;
  try {
    raw = await gh(ref.host, ["-H", "Accept: application/vnd.github.raw", `repos/${ref.owner}/${ref.repo}/contents/${encoded}?ref=${headSha}`]);
  } catch (error) {
    // The file does not exist at this commit.
    if (error instanceof Error && /HTTP 404/.test(error.message)) raw = null;
    else throw error;
  }
  let result: { text: string | null; tooLarge: boolean };
  if (raw === null) result = { text: null, tooLarge: false };
  else if (Buffer.byteLength(raw) > MAX_TEXT_BYTES) result = { text: null, tooLarge: true };
  else if (raw.includes("\u0000")) result = { text: null, tooLarge: false };
  else result = { text: raw, tooLarge: false };
  textCache.set(key, result);
  while (textCache.size > MAX_CACHED_TEXTS) {
    const oldest = textCache.keys().next().value;
    if (oldest === undefined) break;
    textCache.delete(oldest);
  }
  return result;
}

const PREVIEW_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issueOrPullRequest(number: $number) {
      __typename
      ... on PullRequest {
        title url state isDraft updatedAt additions deletions changedFiles reviewDecision
        author { login }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
      ... on Issue {
        title url state stateReason updatedAt
        author { login }
        comments { totalCount }
        labels(first: 5) { nodes { name } }
      }
    }
  }
}`;

type RawPreview = {
  __typename?: string;
  title: string;
  url: string;
  state: string;
  updatedAt: string;
  author?: { login?: string } | null;
  // A pull request's.
  isDraft?: boolean;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  reviewDecision?: string | null;
  commits?: { nodes?: ({ commit?: { statusCheckRollup?: { state?: string } | null } } | null)[] };
  // An issue's.
  stateReason?: string | null;
  comments?: { totalCount?: number };
  labels?: { nodes?: ({ name?: string } | null)[] };
};

/** What a card shows of the pull request or issue a link points at, asked of GitHub each time. */
export async function linkPreview(ref: PrRef): Promise<LinkPreview> {
  const data = await graphql<{ repository: { issueOrPullRequest: RawPreview | null } | null }>(ref.host, PREVIEW_QUERY, {
    owner: ref.owner,
    repo: ref.repo,
    number: ref.number,
  });
  const item = data.repository?.issueOrPullRequest;
  if (!item) throw new Error("この PR や Issue は見つかりませんでした。");
  const author = item.author?.login ?? null;
  if (item.__typename === "Issue") {
    return {
      kind: "issue",
      title: item.title,
      url: item.url,
      state: item.state,
      stateReason: item.stateReason ?? null,
      author,
      updatedAt: item.updatedAt,
      comments: item.comments?.totalCount ?? 0,
      labels: (item.labels?.nodes ?? []).flatMap((label) => (label?.name ? [label.name] : [])),
    };
  }
  return {
    kind: "pr",
    title: item.title,
    url: item.url,
    state: item.state,
    isDraft: item.isDraft ?? false,
    author,
    updatedAt: item.updatedAt,
    additions: item.additions ?? 0,
    deletions: item.deletions ?? 0,
    changedFiles: item.changedFiles ?? 0,
    reviewDecision: item.reviewDecision ?? null,
    checks: item.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
  };
}
