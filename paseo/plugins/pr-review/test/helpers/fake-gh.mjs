/**
 * Stands in for the GitHub CLI in the tests; setup.mjs puts it first on PATH. It answers the reads a
 * pre-review makes (server/github.ts and server/overview.ts) from the pull requests the tests serve
 * (github.mjs), and fails any other call. Every call is logged, so the tests can check that none
 * failed unseen: the plugin swallows some failures, such as a missing overview.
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

function pullRequest(owner, repo, number) {
  const pulls = STATE && existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  const key = `${owner}/${repo}#${number}`.toLowerCase();
  return pulls[key] ?? unexpected(`no pull request ${key} is served`);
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
];

function graphql() {
  const { query = "", owner, repo, number } = variables(args.slice(2));
  const kind = QUERIES.find(([, pattern]) => pattern.test(query))?.[0] ?? unexpected("no fixture answers this query");
  const pr = pullRequest(owner, repo, number);
  if (kind === "head") return reply(kind, pr, { data: { repository: { pullRequest: { headRefOid: pr.headSha } } } });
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
