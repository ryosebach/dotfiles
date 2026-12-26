import { execCommand } from "@getpaseo/plugin/server";
import type { GitHubPreview } from "../shared/contracts";
import { excerptOf, sectionOf } from "../shared/docs";
import { agoOf, checksState, codeOf, githubPageOf, isMarkdown, messageOf, runState, shortRef, splitsOf, tookOf, type GitHubPage } from "../shared/github";
import { PreviewError } from "./fetch";
import { keeper } from "./keep";

/**
 * Cards for the pages of an enterprise's own GitHub, which all ask for a sign-in. GitHub's API is
 * asked instead, through the `gh` CLI and with its login, so a card shows no more than the user may
 * read there. Every call is a read.
 */

/** A card is read again after this long: a run of GitHub Actions moves on by the minute. */
const KEEP_MS = 60_000;
const KEEP_FAILED_MS = 30_000;
/** A host `gh` was not logged in to is asked about again after this long: a login may have been made since. */
const RECHECK_LOGIN_MS = 60_000;
const TIMEOUT_MS = 10_000;
/** A file's text comes whole, whatever part of it the card shows. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_TITLE = 200;
const MAX_ENTRIES = 40;
const MAX_FAILED_JOBS = 3;

/** Runs `gh` with a list of arguments, never through a shell, and gives what it prints. */
export type RunGh = (args: string[]) => Promise<string>;

const runGh: RunGh = async (args) => (await execCommand("gh", args, { maxBuffer: MAX_OUTPUT_BYTES, timeout: TIMEOUT_MS })).stdout;

type Repo = {
  nameWithOwner: string;
  description: string | null;
  visibility: string;
  isArchived: boolean;
  pushedAt: string | null;
  primaryLanguage: { name: string } | null;
};
type Commit = {
  oid: string;
  message: string;
  committedDate: string;
  additions: number;
  deletions: number;
  changedFilesIfAvailable: number | null;
  author: { name: string | null; user: { login: string } | null } | null;
  statusCheckRollup: { state: string } | null;
};
type Blob = { __typename: "Blob"; text: string | null };
type Tree = { __typename: "Tree"; entries: { name: string; type: string }[] };
type Discussion = {
  title: string;
  body: string;
  isAnswered: boolean | null;
  updatedAt: string;
  category: { name: string; isAnswerable: boolean };
  author: { login: string } | null;
  comments: { totalCount: number };
};
type Run = {
  name: string | null;
  display_title: string;
  status: string | null;
  conclusion: string | null;
  head_branch: string | null;
  run_started_at: string | null;
  updated_at: string;
};
type Job = {
  name: string;
  workflow_name: string | null;
  head_branch: string | null;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  steps?: { name: string; conclusion: string | null }[];
};

const VISIBILITIES: Record<string, string> = { PRIVATE: "非公開", INTERNAL: "Enterprise 内で公開", PUBLIC: "公開" };

/** Gives what a card shows of a link to an enterprise's GitHub, kept for a while. Tests swap `run`. */
export function githubReader(run: RunGh = runGh): (href: string) => Promise<GitHubPreview> {
  const keep = keeper<GitHubPreview>({ keepMs: KEEP_MS, keepFailedMs: KEEP_FAILED_MS });
  let logins: { at: number; hosts: Promise<Set<string>> } | null = null;

  /**
   * Whether `gh` is logged in to a host. A link can name any, and no other is asked: a token set in
   * the environment, `gh` would send to every `ghe.com` host it is told to call.
   */
  async function isLoggedIn(host: string): Promise<boolean> {
    if ((await logins?.hosts.catch(() => null))?.has(host)) return true;
    if (!logins || Date.now() - logins.at > RECHECK_LOGIN_MS) logins = { at: Date.now(), hosts: loggedInHosts() };
    return (await logins.hosts).has(host);
  }

  async function loggedInHosts(): Promise<Set<string>> {
    const { hosts = {} } = JSON.parse(await run(["auth", "status", "--json", "hosts"])) as { hosts?: Record<string, unknown> };
    return new Set(Object.keys(hosts));
  }

  /** Fields of a link's repository. What the link says goes in `variables`, never into the query. */
  async function repository<Fields>({ host, owner, repo }: GitHubPage, fields: string, variables: Record<string, string | number> = {}): Promise<Fields> {
    const declared = Object.entries(variables).map(([name, value]) => `, $${name}: ${typeof value === "number" ? "Int" : "String"}!`);
    const query = `query($owner: String!, $repo: String!${declared.join("")}) { repository(owner: $owner, name: $repo) { ${fields} } }`;
    // -f passes the text as it is. -F would read a value that starts with "@" as a file, so it is for numbers alone.
    const passed = Object.entries({ query, owner, repo, ...variables }).flatMap(([name, value]) => [typeof value === "number" ? "-F" : "-f", `${name}=${value}`]);
    const answer = JSON.parse(await run(["api", "graphql", "--hostname", host, ...passed])) as { data?: { repository?: Fields | null } };
    return answer.data?.repository ?? notFound();
  }

  /** GitHub Actions is in the REST API alone. */
  const actions = async <Answer>({ host, owner, repo }: GitHubPage, path: string) =>
    JSON.parse(await run(["api", "--hostname", host, `repos/${owner}/${repo}/actions/${path}`])) as Answer;

  async function read(page: GitHubPage): Promise<Shown> {
    switch (page.type) {
      case "repo": {
        const repo = await repository<Repo>(page, "nameWithOwner description visibility isArchived pushedAt primaryLanguage { name }");
        const pushed = agoOf(repo.pushedAt);
        return {
          title: repo.nameWithOwner,
          description: repo.description,
          facts: [VISIBILITIES[repo.visibility], repo.isArchived && "アーカイブ済み", repo.primaryLanguage?.name, pushed && `最後の push ${pushed}`],
        };
      }
      case "commit": {
        const fields = "oid message committedDate additions deletions changedFilesIfAvailable author { name user { login } } statusCheckRollup { state }";
        const { object } = await repository<{ object: Partial<Commit> | null }>(page, `object(expression: $sha) { ... on Commit { ${fields} } }`, { sha: page.sha });
        if (!object?.oid) return notFound();
        const commit = object as Commit;
        const { title, body } = messageOf(commit.message);
        const files = commit.changedFilesIfAvailable;
        return {
          title,
          state: checksState(commit.statusCheckRollup?.state ?? null),
          description: excerptOf(body.split("\n")),
          facts: [
            shortRef(commit.oid),
            commit.author?.user?.login ?? commit.author?.name,
            `+${commit.additions} −${commit.deletions}`,
            files !== null && `${files} ファイル`,
            agoOf(commit.committedDate),
          ],
        };
      }
      case "file":
      case "folder":
        return readPath(page);
      case "run": {
        if (page.job) {
          const job = await actions<Job>(page, `jobs/${page.job}`);
          const failed = job.steps?.find((step) => step.conclusion === "failure");
          return {
            title: [job.workflow_name, job.name].filter(Boolean).join(" / "),
            state: runState(job.status, job.conclusion),
            description: failed ? `失敗した手順：${failed.name}` : null,
            facts: [job.head_branch, tookOf(job.started_at, job.completed_at), agoOf(job.started_at)],
          };
        }
        const found = await actions<Run>(page, `runs/${page.run}`);
        const over = found.status === "completed";
        return {
          title: found.display_title,
          state: runState(found.status, found.conclusion),
          description: found.conclusion === "failure" ? await failedJobs(page, page.run) : null,
          facts: [found.name, found.head_branch, over && tookOf(found.run_started_at, found.updated_at), agoOf(found.run_started_at)],
        };
      }
      case "discussion": {
        const fields = "title body isAnswered updatedAt category { name isAnswerable } author { login } comments { totalCount }";
        const { discussion } = await repository<{ discussion: Discussion | null }>(page, `discussion(number: $number) { ${fields} }`, { number: page.number });
        if (!discussion) return notFound();
        const { category, author, comments } = discussion;
        return {
          title: discussion.title,
          state: !category.isAnswerable ? null : discussion.isAnswered ? { tone: "good", label: "回答済み" } : { tone: "busy", label: "未回答" },
          description: excerptOf(discussion.body.split(/\r?\n/)),
          facts: [category.name, author?.login, `コメント ${comments.totalCount}`, `更新 ${agoOf(discussion.updatedAt)}`],
        };
      }
    }
  }

  /** A file or a folder: every way to read the address is asked about in one call, and the one there is, taken. */
  async function readPath(page: Extract<GitHubPage, { type: "file" | "folder" }>): Promise<Shown> {
    const splits = splitsOf(page);
    const found = await repository<Record<string, Blob | Tree | { __typename: "Commit" | "Tag" } | null>>(
      page,
      splits.map((_, index) => `at${index}: object(expression: $at${index}) { __typename ... on Blob { text } ... on Tree { entries { name type } } }`).join(" "),
      Object.fromEntries(splits.map(({ ref, path }, index) => [`at${index}`, `${ref}:${path}`])),
    );
    const index = splits.findIndex((_, at) => found[`at${at}`]);
    if (index < 0) return notFound();
    const { ref, path } = splits[index];
    const object = found[`at${index}`];
    if (object?.__typename === "Tree") {
      const { entries } = object as Tree;
      const folders = entries.filter((entry) => entry.type === "tree").map((entry) => `${entry.name}/`);
      const names = [...folders, ...entries.filter((entry) => entry.type !== "tree").map((entry) => entry.name)];
      return {
        page: "folder",
        title: path || shortRef(ref),
        description: names.slice(0, MAX_ENTRIES).join("、"),
        facts: [path !== "" && shortRef(ref), `${names.length} 件`],
      };
    }
    if (object?.__typename !== "Blob") return notFound();
    const { text } = object as Blob;
    const lines = page.type === "file" ? page.lines : null;
    const shown: Shown = { page: "file", title: path, facts: [shortRef(ref), lines && (lines[0] === lines[1] ? `${lines[0]} 行目` : `${lines[0]}〜${lines[1]} 行目`)] };
    if (text === null) return { ...shown, description: "文字で書かれたファイルではないので、中身は出しません。" };
    if (isMarkdown(path) && !lines) {
      // Settings at the top, between lines of `---`, are not part of the text.
      const { title, section, excerpt } = sectionOf(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""), page.type === "file" ? page.anchor : null);
      return { ...shown, section: section ?? title, description: excerpt };
    }
    const code = codeOf(text, lines);
    return code ? { ...shown, code } : { ...shown, description: lines ? "リンクが指す行は、このファイルにありません。" : "空のファイルです。" };
  }

  /** The names of the jobs a run failed in; null when they cannot be read, which the card does without. */
  async function failedJobs(page: GitHubPage, id: string): Promise<string | null> {
    try {
      const { jobs } = await actions<{ jobs: Job[] }>(page, `runs/${id}/jobs?filter=latest&per_page=100`);
      const failed = jobs.filter((job) => job.conclusion === "failure").map((job) => job.name);
      if (failed.length === 0) return null;
      return `失敗したジョブ：${failed.slice(0, MAX_FAILED_JOBS).join("、")}${failed.length > MAX_FAILED_JOBS ? ` ほか ${failed.length - MAX_FAILED_JOBS} 件` : ""}`;
    } catch {
      return null;
    }
  }

  return (href) => {
    const page = githubPageOf(href);
    if (!page) return Promise.reject(new PreviewError("カードに出せるページではありません。"));
    return keep(href, async () => {
      try {
        if (!(await isLoggedIn(page.host))) throw new PreviewError(`gh が ${page.host} にログインしていません。`);
        const { facts, ...shown } = await read(page);
        console.log(`[link-preview] ${page.host} gh ok`);
        return {
          kind: "github",
          page: page.type,
          url: href,
          place: page.type === "repo" ? page.host : `${page.owner}/${page.repo} · ${page.host}`,
          state: null,
          section: null,
          code: null,
          ...shown,
          title: cut(shown.title),
          description: shown.description || null,
          facts: facts.filter((fact): fact is string => Boolean(fact)),
        };
      } catch (error) {
        console.log(`[link-preview] ${page.host} gh ${failureOf(error)}`);
        throw error instanceof PreviewError ? error : new PreviewError("GitHub から読めませんでした。");
      }
    });
  };
}

/** What a page adds to a card. `page` is given when GitHub has something else at the address than it says. */
type Shown = Pick<GitHubPreview, "title"> &
  Partial<Pick<GitHubPreview, "page" | "state" | "section" | "description" | "code">> & { facts: (string | null | undefined | false)[] };

function notFound(): never {
  throw new PreviewError("GitHub で見つかりませんでした。");
}

const cut = (title: string): string => (title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1).trimEnd()}…` : title);

/** A failure for the log, without what the link pointed at: the HTTP status, if `gh` gave one. */
function failureOf(error: unknown): string {
  if (error instanceof PreviewError) return "no card";
  const { stderr, code } = (error ?? {}) as { stderr?: unknown; code?: unknown };
  return /HTTP \d{3}/.exec(typeof stderr === "string" ? stderr : "")?.[0] ?? `failed (${String(code ?? "?")})`;
}
