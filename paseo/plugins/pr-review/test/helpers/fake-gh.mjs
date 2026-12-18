/**
 * Stands in for the GitHub CLI in the tests; setup.mjs puts it first on PATH. It answers the reads a
 * pre-review makes (server/github.ts, server/overview.ts and server/stack.ts) from the pull requests
 * the tests serve (github.mjs), and fails any other call. Every call is logged, so the tests can
 * check that none failed unseen: the plugin swallows some failures, such as a missing overview.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const STATE = process.env.PR_REVIEW_TEST_GITHUB;
const args = process.argv.slice(2);

function log(entry) {
  appendFileSync(`${STATE}.calls`, `${JSON.stringify(entry)}\n`);
}

function unexpected(reason) {
  log({ kind: "unexpected", reason, args });
  process.stderr.write(`fake gh: ${reason}: gh ${args.join(" ")}\n`);
  process.exit(1);
}

/** Every pull request served, by `owner/repo#number`. */
function servedPulls() {
  return STATE && existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
}

function pullRequest(owner, repo, number) {
  const key = `${owner}/${repo}#${number}`.toLowerCase();
  return servedPulls()[key] ?? unexpected(`no pull request ${key} is served`);
}

function reply(kind, pr, data) {
  log({ kind, pr: `${pr.owner}/${pr.repo}#${pr.number}` });
  process.stdout.write(JSON.stringify(data));
}

/** `-f key=value` and `-F key=value` pairs, as server/gh.ts passes GraphQL variables. */
function variables(rest) {
  const values = {};
  for (let index = 0; index < rest.length; index += 2) {
    if ((rest[index] !== "-f" && rest[index] !== "-F") || rest[index + 1] === undefined) unexpected("unknown arguments");
    const [key, ...value] = rest[index + 1].split("=");
    values[key] = value.join("=");
  }
  return values;
}

/** The queries the pre-review runs, told apart by what they select. Anything else, mutations included, fails. */
const QUERIES = [
  ["detail", /viewerViewedState/],
  ["overview", /timelineItems/],
  ["head", /pullRequest\(number: \$number\) \{ headRefOid \}/],
  ["state", /pullRequest\(number: \$number\) \{ state \}/],
  ["preview", /issueOrPullRequest\(number: \$number\)/],
  ["stack", /entries\(first: 100\) \{ nodes \{ position pullRequest/],
];

/**
 * The stack a pull request is in: the pull requests served with the same stack number, bottom
 * first. Each one's additions and deletions are the sums over its files, as GitHub counts them, and
 * only when the query selects them, as GitHub answers: the plugin reads a missing count as none,
 * which would lift the cap on changed lines without a word.
 */
function stackOf(pr, query) {
  if (!pr.stack) return { stackEntry: null, stack: null };
  const sameRepo = (other) => `${other.owner}/${other.repo}`.toLowerCase() === `${pr.owner}/${pr.repo}`.toLowerCase();
  const members = Object.values(servedPulls())
    .filter((other) => sameRepo(other) && other.stack?.number === pr.stack.number)
    .sort((a, b) => a.stack.position - b.stack.position);
  // A count summed over the files, under its name, if the query selects it.
  const count = (files, key) => (new RegExp(`\\b${key}\\b`).test(query) ? { [key]: files.reduce((sum, file) => sum + (file[key] ?? 0), 0) } : {});
  return {
    stackEntry: { position: pr.stack.position },
    stack: {
      number: pr.stack.number,
      size: members.length,
      baseRefName: members[0].baseRef,
      entries: {
        nodes: members.map((member) => ({
          position: member.stack.position,
          pullRequest: {
            number: member.number,
            title: member.title,
            state: member.state ?? "OPEN",
            isDraft: false,
            ...count(member.files, "additions"),
            ...count(member.files, "deletions"),
            viewerLatestReview: null,
          },
        })),
      },
    },
  };
}

function graphql() {
  const { query = "", owner, repo, number } = variables(args.slice(2));
  const kind = QUERIES.find(([, pattern]) => pattern.test(query))?.[0] ?? unexpected("no fixture answers this query");
  const pr = pullRequest(owner, repo, number);
  if (kind === "head") return reply(kind, pr, { data: { repository: { pullRequest: { headRefOid: pr.headSha } } } });
  if (kind === "state") return reply(kind, pr, { data: { repository: { pullRequest: { state: pr.state ?? "OPEN" } } } });
  if (kind === "stack") return reply(kind, pr, { data: { repository: { pullRequest: stackOf(pr, query) } } });
  // An item served with kind "issue" answers as an issue; anything else as a pull request.
  if (kind === "preview") {
    if (pr.kind === "issue") {
      return reply(kind, pr, {
        data: {
          repository: {
            issueOrPullRequest: {
              __typename: "Issue",
              title: pr.title,
              url: pr.url,
              state: pr.state ?? "OPEN",
              stateReason: pr.stateReason ?? null,
              updatedAt: "2026-12-01T00:00:00Z",
              author: { login: pr.author },
              comments: { totalCount: pr.comments ?? 0 },
              labels: { nodes: (pr.labels ?? []).map((name) => ({ name })) },
            },
          },
        },
      });
    }
    const sum = (key) => pr.files.reduce((total, file) => total + (file[key] ?? 0), 0);
    return reply(kind, pr, {
      data: {
        repository: {
          issueOrPullRequest: {
            __typename: "PullRequest",
            title: pr.title,
            url: pr.url,
            state: pr.state ?? "OPEN",
            isDraft: false,
            updatedAt: "2026-12-01T00:00:00Z",
            additions: sum("additions"),
            deletions: sum("deletions"),
            changedFiles: pr.files.length,
            reviewDecision: "REVIEW_REQUIRED",
            author: { login: pr.author },
            commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
          },
        },
      },
    });
  }
  if (kind === "detail") {
    return reply(kind, pr, {
      data: {
        repository: {
          pullRequest: {
            title: pr.title,
            url: pr.url,
            state: "OPEN",
            isDraft: false,
            headRefOid: pr.headSha,
            headRefName: pr.headRef,
            baseRefName: pr.baseRef,
            author: { login: pr.author },
            files: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: pr.files.map((file) => ({ path: file.filename, viewerViewedState: "UNVIEWED" })),
            },
          },
        },
      },
    });
  }
  return reply(kind, pr, {
    data: {
      viewer: { login: "reviewer" },
      repository: {
        mergeCommitAllowed: true,
        squashMergeAllowed: true,
        rebaseMergeAllowed: false,
        viewerDefaultMergeMethod: "SQUASH",
        viewerPermission: "WRITE",
        deleteBranchOnMerge: true,
        pullRequest: {
          body: pr.body,
          createdAt: "2026-12-01T00:00:00Z",
          state: "OPEN",
          isDraft: false,
          headRefOid: pr.headSha,
          author: { login: pr.author },
          changedFiles: pr.files.length,
        },
      },
    },
  });
}

/** `gh api --paginate --slurp repos/o/r/pulls/n/files?per_page=100`: every page, here one. */
function restFiles() {
  const match = /^repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/files\?per_page=100$/.exec(args.at(-1) ?? "");
  if (!match) unexpected("no fixture answers this path");
  const pr = pullRequest(match[1], match[2], match[3]);
  reply("files", pr, [pr.files]);
}

if (args[0] === "api" && args[1] === "graphql") graphql();
else if (args[0] === "api" && args[1] === "--paginate" && args[2] === "--slurp" && args.length === 4) restFiles();
else unexpected("no fixture answers this call");
