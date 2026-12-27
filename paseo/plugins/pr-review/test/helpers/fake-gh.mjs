/**
 * Stands in for the GitHub CLI in the tests; setup.mjs puts it first on PATH. It answers the reads a
 * pre-review makes (server/github.ts, server/overview.ts, server/stack.ts and server/reference.ts)
 * from the pull requests the tests serve (github.mjs), and fails any other call. Every call is
 * logged, so the tests can check that none failed unseen: the plugin swallows some failures, such as
 * a missing overview.
 *
 * It is logged in to the hosts the tests give it (serveHosts in github.mjs), and a call sees only
 * what is served on the host it names. A call that names none is not answered: `gh` would pick a
 * host by itself.
 *
 * Replies to review threads, resolving them, and comments on the conversation (server/review.ts)
 * are answered only for a pull request served with `writable: true`, so a write about any other pull
 * request, such as one a pre-review made, still fails. Each write is logged with its variables.
 *
 * The searches for the list and for review requests (listPrs and reviewRequests in server/github.ts)
 * are answered from the pull requests served, by the qualifiers of each.
 */
import { appendFileSync } from "node:fs";
import { keyOf, nameOf, servedHosts, servedPulls } from "./github.mjs";

const STATE = process.env.PR_REVIEW_TEST_GITHUB;
const args = process.argv.slice(2);
/** The host the call names, and what it asks of it. */
const host = args[0] === "api" && args[1] === "--hostname" ? args[2] : null;
const asked = args.slice(3);

function log(entry) {
  appendFileSync(`${STATE}.calls`, `${JSON.stringify(entry)}\n`);
}

function unexpected(reason) {
  log({ kind: "unexpected", reason, args });
  process.stderr.write(`fake gh: ${reason}: gh ${args.join(" ")}\n`);
  process.exit(1);
}

/** The pull requests served on the host of the call. */
const pullsHere = Object.values(servedPulls()).filter((pr) => (pr.host ?? "github.com") === host);

function pullRequest(owner, repo, number) {
  const key = keyOf({ host, owner, repo, number });
  return servedPulls()[key] ?? unexpected(`no pull request ${key} is served`);
}

function reply(kind, pr, data) {
  log({ kind, pr: nameOf(pr) });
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

/** The queries the plugin runs, told apart by what they select. Anything else, mutations included, fails. */
const QUERIES = [
  // Before "preview": they ask for an issue or a pull request too.
  ["reference", /subIssues\(/],
  ["reference-head", /\.\.\. on PullRequest \{ title headRefOid \}/],
  ["reviewed", /^query\([^)]*\) \{ repository\([^)]*\) \{ nameWithOwner/],
  ["linked-issues", /pullRequest\(number: \$number\) \{\s+closingIssuesReferences/],
  // Before "pr-id": it asks for the pull request's id too.
  ["thread-state", /isResolved viewerCanResolve viewerCanUnresolve pullRequest \{ id \}/],
  ["write", /reviews\(states: PENDING/],
  ["pr-id", /pullRequest\(number: \$number\) \{ id \}/],
  ["detail", /viewerViewedState/],
  ["overview", /timelineItems/],
  ["head", /pullRequest\(number: \$number\) \{ headRefOid \}/],
  ["state", /pullRequest\(number: \$number\) \{ state \}/],
  ["threads", /reviewThreads\(first: 100\)/],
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
  const members = pullsHere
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

/** The names GitHub gives a repository and an item of it, which say nothing of the host. */
const repositoryOf = (item) => `${item.owner}/${item.repo}`;
const itemOf = (item) => `${repositoryOf(item)}#${item.number}`;

/**
 * The repository `name` on the host of the call, or null when nothing of it is served there. It is
 * private when anything of it is served with `private: true`, and internal, as an enterprise's may
 * be, with `internal: true`. What an agent may read hangs on its visibility, so that is answered only
 * when the query selects it at the place the answer is for, which `selected` matches.
 */
function repositoryNamed(name, query, selected) {
  const items = pullsHere.filter((item) => repositoryOf(item).toLowerCase() === name.toLowerCase());
  if (items.length === 0) return null;
  const visibility = items.some((item) => item.private) ? "PRIVATE" : items.some((item) => item.internal) ? "INTERNAL" : "PUBLIC";
  return { nameWithOwner: repositoryOf(items[0]), ...(selected.test(query) ? { visibility } : {}) };
}

/** Links to other items served on the host, each given as `owner/repo#number`. */
const linksTo = (keys, query) => ({
  nodes: (keys ?? []).map((key) => {
    const item = pullsHere.find((other) => itemOf(other).toLowerCase() === key.toLowerCase()) ?? unexpected(`no item ${key} is served on ${host} to link to`);
    const repository = repositoryNamed(repositoryOf(item), query, /state repository \{ nameWithOwner visibility \}/);
    return { number: item.number, title: item.title, state: item.state ?? "OPEN", repository };
  }),
});

/** As GitHub answers for what it cannot find: an error, and null in its place. */
const notFound = (repository, message) => ({ data: { repository }, errors: [{ type: "NOT_FOUND", message }] });
const noRepository = (name) => notFound(null, `Could not resolve to a Repository with the name '${name}'.`);

/** The repository of the pull request under review, asked for beside what an agent reads on its host. */
function reviewed({ query, owner, repo }) {
  const name = `${owner}/${repo}`;
  log({ kind: "reviewed", host, repo: name });
  const repository = repositoryNamed(name, query, /\{ nameWithOwner visibility \}/);
  process.stdout.write(JSON.stringify(repository ? { data: { repository } } : noRepository(name)));
}

/** The issues a pull request resolves. GitHub fails to say for one served with `linksFail: true`. */
function linkedIssues(pr, query) {
  if (pr.linksFail) return { data: { repository: null }, errors: [{ message: "Something went wrong while executing your query." }] };
  const repository = repositoryNamed(repositoryOf(pr), query, /\srepository\([^)]*\) \{\s+nameWithOwner visibility\s/);
  return { data: { repository: { ...repository, pullRequest: { closingIssuesReferences: linksTo(pr.resolves, query) } } } };
}

const authorOf = (entry) => (entry.by ? { __typename: entry.bot ? "Bot" : "User", login: entry.by } : null);

/**
 * The threads on lines of a pull request, served as `onLines`: `{ path, line, startLine, side, said }`,
 * with `said` as in the conversation, a comment not sent yet with `pending: true`, and `saidAfter`
 * for the number of those past the ones served. A thread is `resolved`, on the file as a `whole`,
 * which GitHub says with line 1, or on `gone` code, for which it mostly has no line. What tells these
 * apart is answered only when the query selects it. `onLinesBefore` counts threads older than those.
 */
function lineThreads(item, query) {
  const asked = /reviewThreads\([\s\S]*/.exec(query)?.[0];
  if (!asked) return {};
  const selected = (fields) => Object.fromEntries(Object.entries(fields).filter(([field]) => new RegExp(`\\b${field}\\b`).test(asked)));
  const threads = item.onLines ?? [];
  const nodes = threads.map((thread) => ({
    path: thread.path,
    ...selected({ subjectType: thread.whole ? "FILE" : "LINE", isOutdated: thread.gone !== undefined, isResolved: thread.resolved === true, diffSide: thread.side ?? "RIGHT", startLine: thread.startLine ?? null }),
    line: thread.whole ? 1 : (thread.line ?? null),
    start: { nodes: [{ diffHunk: thread.whole ? "" : `@@ -1,3 +1,4 @@ function some() {\n context\n${thread.gone ?? "+the line itself"}` }] },
    comments: {
      totalCount: thread.said.length + (thread.saidAfter ?? 0),
      nodes: thread.said.map((entry) => ({ author: authorOf(entry), createdAt: entry.at, body: entry.body, isMinimized: entry.hidden === true, ...selected({ state: entry.pending ? "PENDING" : "SUBMITTED" }) })),
    },
  }));
  return { reviewThreads: { totalCount: threads.length + (item.onLinesBefore ?? 0), nodes } };
}

/**
 * An issue or a pull request with its conversation. What it is linked to is served as `parent` and
 * `parts` of an issue and `resolves` of a pull request; what people said as `said`, and for reviews
 * `reviews`: `{ by, bot, at, body, hidden }`, a review with its `state`, and without `at` when it is
 * not sent yet. `saidBefore` counts comments older than those. As `kind` "reference-head", only the
 * title and the head commit of a pull request.
 */
function reference(kind, { query, owner, repo, number }) {
  const name = `${owner}/${repo}`;
  const item = servedPulls()[keyOf({ host, owner, repo, number })];
  const answer = (data) => reply(kind, { host, owner, repo, number }, data);
  const repository = repositoryNamed(name, query, /\n\s+repository\([^)]*\) \{\s+nameWithOwner visibility\s/);
  if (!repository) return answer(noRepository(name));
  if (!item) return answer(notFound({ ...repository, issueOrPullRequest: null }, `Could not resolve to an issue or pull request with the number of ${number}.`));
  if (kind === "reference-head") {
    const head = item.kind === "issue" ? { __typename: "Issue" } : { __typename: "PullRequest", title: item.title, headRefOid: item.headSha };
    return answer({ data: { repository: { ...repository, issueOrPullRequest: head } } });
  }
  const said = (item.said ?? []).map((entry) => ({ author: authorOf(entry), createdAt: entry.at, body: entry.body, isMinimized: entry.hidden === true }));
  const common = {
    title: item.title,
    state: item.state ?? "OPEN",
    createdAt: item.createdAt ?? "2026-12-01T00:00:00Z",
    body: item.body ?? "",
    author: item.author ? { login: item.author } : null,
    labels: { nodes: (item.labels ?? []).map((label) => ({ name: label })) },
    comments: { totalCount: said.length + (item.saidBefore ?? 0), nodes: said },
  };
  if (item.kind === "issue") {
    const pulls = pullsHere.filter((other) => (other.resolves ?? []).some((resolved) => resolved.toLowerCase() === itemOf(item).toLowerCase()));
    const issue = {
      __typename: "Issue",
      ...common,
      stateReason: item.stateReason ?? null,
      parent: item.parent ? linksTo([item.parent], query).nodes[0] : null,
      subIssues: linksTo(item.parts, query),
      closedByPullRequestsReferences: linksTo(pulls.map(itemOf), query),
    };
    return answer({ data: { repository: { ...repository, issueOrPullRequest: issue } } });
  }
  const sum = (count) => item.files.reduce((total, file) => total + (file[count] ?? 0), 0);
  const pull = {
    __typename: "PullRequest",
    ...common,
    isDraft: item.isDraft === true,
    baseRefName: item.baseRef,
    headRefName: item.headRef,
    additions: sum("additions"),
    deletions: sum("deletions"),
    changedFiles: item.files.length,
    closingIssuesReferences: linksTo(item.resolves, query),
    files: { nodes: item.files.slice(0, 100).map((file) => ({ path: file.filename, additions: file.additions, deletions: file.deletions })) },
    reviews: { nodes: (item.reviews ?? []).map((entry) => ({ author: authorOf(entry), submittedAt: entry.at ?? null, state: entry.state, body: entry.body ?? "", isMinimized: entry.hidden === true })) },
    ...lineThreads(item, query),
  };
  return answer({ data: { repository: { ...repository, issueOrPullRequest: pull } } });
}

/** The node ids of a served pull request and of the pending review a reply starts on it. */
const nodeIdOf = (pr) => `PR_${pr.owner}_${pr.repo}_${pr.number}`;
const startedReviewIdOf = (pr) => `PRR_started_${pr.number}`;

/** The pending review of the user, and in the context of a reply, the thread it goes to. */
function writeContext(pr, thread) {
  const pending = pr.pendingReview ? [{ id: pr.pendingReview.id, viewerDidAuthor: true, comments: { totalCount: pr.pendingReview.comments ?? 0 } }] : [];
  const data = { repository: { pullRequest: { id: nodeIdOf(pr), headRefOid: pr.headSha, reviews: { nodes: pending } } } };
  if (thread === undefined) return { data };
  const owner = pullsHere.find((other) => (other.threads ?? []).includes(thread));
  // As GitHub answers an id it cannot find: an error, and no node.
  if (!owner) return { data: { ...data, node: null }, errors: [{ type: "NOT_FOUND", message: `Could not resolve to a node with the global id of '${thread}'` }] };
  return { data: { ...data, node: { pullRequest: { id: nodeIdOf(owner) } } } };
}

/**
 * A thread's state, what the user may do with it, and its pull request, beside the pull request it is
 * to be on. A thread is resolved when its pull request is served with it in `resolvedThreads`; the
 * user may resolve or unresolve it unless the pull request is served with `cannotResolve: true`.
 */
function threadState(pr, thread) {
  const data = { repository: { pullRequest: { id: nodeIdOf(pr) } } };
  const owner = pullsHere.find((other) => (other.threads ?? []).includes(thread));
  if (!owner) return { data: { ...data, node: null }, errors: [{ type: "NOT_FOUND", message: `Could not resolve to a node with the global id of '${thread}'` }] };
  const resolved = (owner.resolvedThreads ?? []).includes(thread);
  const may = owner.cannotResolve !== true;
  return {
    data: { ...data, node: { isResolved: resolved, viewerCanResolve: may && !resolved, viewerCanUnresolve: may && resolved, pullRequest: { id: nodeIdOf(owner) } } },
  };
}

/**
 * The threads the screen shows, served as `shownThreads` with the fields GitHub gives them: here a
 * line alone, unless they say more. `subjectType` is answered only when the query selects it, as a
 * thread on a file as a whole comes with line 1.
 */
function shownThreads(pr, query) {
  const nodes = (pr.shownThreads ?? []).map(({ subjectType = "LINE", said = [], ...thread }, index) => ({
    id: `T${index}`,
    diffSide: "RIGHT",
    startLine: null,
    startDiffSide: null,
    isOutdated: false,
    isResolved: false,
    ...thread,
    ...(/\bsubjectType\b/.test(query) ? { subjectType } : {}),
    comments: { nodes: said.map((body, at) => ({ id: `T${index}C${at}`, body, createdAt: "2026-12-01T00:00:00Z", state: "SUBMITTED", viewerDidAuthor: false, author: { login: "ana" } })) },
  }));
  return { data: { repository: { pullRequest: { reviewThreads: { totalCount: nodes.length, nodes } } } } };
}

/** The writes of replies, of resolving threads and of comments on the conversation, told apart by their mutation. */
const MUTATIONS = [
  ["start-review", /addPullRequestReview\(input: \{ pullRequestId: \$id, commitOID: \$sha \}\)/],
  ["reply", /addPullRequestReviewThreadReply\(/],
  ["resolve", /\bresolveReviewThread\(/],
  ["unresolve", /\bunresolveReviewThread\(/],
  ["delete-review", /deletePullRequestReview\(/],
  ["comment", /addComment\(input: \{ subjectId: \$id/],
];

/**
 * A write, on the pull request it is about. A reply fails when the pull request is served with
 * `replyFails: true`; otherwise it is pending when it went into a review. Resolving a thread, or
 * unresolving it, leaves it as it was when the pull request is served with `resolveFails: true`.
 */
function write(query, values) {
  const kind = MUTATIONS.find(([, pattern]) => pattern.test(query))?.[0] ?? unexpected("no fixture answers this mutation");
  const pr =
    kind === "start-review" || kind === "comment"
      ? pullsHere.find((candidate) => nodeIdOf(candidate) === values.id)
      : kind === "reply"
        ? pullsHere.find((candidate) => (candidate.threads ?? []).includes(values.threadId))
        : kind === "resolve" || kind === "unresolve"
          ? pullsHere.find((candidate) => (candidate.threads ?? []).includes(values.thread))
          : pullsHere.find((candidate) => candidate.pendingReview?.id === values.id || startedReviewIdOf(candidate) === values.id);
  if (!pr?.writable) unexpected(`${kind} on a pull request that is not served as writable`);
  const { query: _query, ...logged } = values;
  log({ kind, pr: nameOf(pr), variables: logged });
  let data;
  if (kind === "start-review") data = { data: { addPullRequestReview: { pullRequestReview: { id: startedReviewIdOf(pr) } } } };
  else if (kind === "delete-review") data = { data: { deletePullRequestReview: { clientMutationId: null } } };
  else if (kind === "comment") data = { data: { addComment: { commentEdge: { node: { url: `${pr.url}#issuecomment-1` } } } } };
  else if (kind === "resolve" || kind === "unresolve") {
    const field = `${kind}ReviewThread`;
    data = { data: { [field]: { thread: { isResolved: pr.resolveFails ? kind === "unresolve" : kind === "resolve" } } } };
  }
  else if (pr.replyFails) data = { data: { addPullRequestReviewThreadReply: null }, errors: [{ message: "Something went wrong while executing your query." }] };
  else data = { data: { addPullRequestReviewThreadReply: { comment: { id: `PRRC_${pr.number}`, state: values.reviewId ? "PENDING" : "SUBMITTED" } } } };
  process.stdout.write(JSON.stringify(data));
}

/** The qualifiers of the searches, by what each says of a pull request served. A `-` before one turns it round. */
const QUALIFIERS = {
  "is:pr": (pr) => pr.kind !== "issue",
  "is:open": (pr) => (pr.state ?? "OPEN") === "OPEN",
  "archived:false": () => true,
  "review-requested:@me": (pr) => Boolean(pr.requested),
  "user-review-requested:@me": (pr) => pr.requested === "me",
  "reviewed-by:@me": (pr) => pr.reviewedByMe === true,
  "author:@me": (pr) => pr.mine === true,
};
const SORTS = {
  "sort:created-asc": (a, b) => a.createdAt.localeCompare(b.createdAt),
  "sort:updated-desc": (a, b) => updatedAtOf(b).localeCompare(updatedAtOf(a)),
};
const updatedAtOf = (pr) => pr.updatedAt ?? "2026-12-01T00:00:00Z";

/**
 * What a search finds among the pull requests served on the host, reading its qualifiers as GitHub
 * does. One that asks the user for a review is served with `requested: "me"`, or "team" when only a
 * team of the user's is asked, and with `createdAt`; `reviewedByMe` and `mine` are what they say.
 */
function search(text) {
  const words = text.split(" ");
  const sort = words.find((word) => word.startsWith("sort:"));
  const tests = words
    .filter((word) => word !== sort)
    .map((word) => {
      const holds = QUALIFIERS[word.replace(/^-/, "")] ?? unexpected(`unknown qualifier ${word}`);
      return word.startsWith("-") ? (pr) => !holds(pr) : holds;
    });
  return pullsHere.filter((pr) => tests.every((holds) => holds(pr))).sort(SORTS[sort] ?? unexpected(`unknown order ${sort}`));
}

/** The pull requests that ask the user for a review; `isDraft`, `fromBot` and `fromFork` tell some of them apart. */
function requests(query, text) {
  log({ kind: "requests", host });
  const nodes = search(text).map((pr) => ({
    number: pr.number,
    // Only when the query selects it: without it, the requests of two hosts would not be in order.
    ...(/\bcreatedAt\b/.test(query) ? { createdAt: pr.createdAt } : {}),
    isDraft: pr.isDraft === true,
    isCrossRepository: pr.fromFork === true,
    headRefOid: pr.headSha,
    author: { __typename: pr.fromBot ? "Bot" : "User" },
    repository: { name: pr.repo, owner: { login: pr.owner } },
  }));
  process.stdout.write(JSON.stringify({ data: { requests: { nodes } } }));
}

/** The three searches of the list. */
function list({ requested, reviewed, mine }) {
  log({ kind: "list", host });
  const sum = (files, key) => files.reduce((total, file) => total + (file[key] ?? 0), 0);
  const nodesOf = (text) =>
    search(text).map((pr) => ({
      number: pr.number,
      title: pr.title,
      url: pr.url,
      isDraft: pr.isDraft === true,
      updatedAt: updatedAtOf(pr),
      reviewDecision: "REVIEW_REQUIRED",
      additions: sum(pr.files, "additions"),
      deletions: sum(pr.files, "deletions"),
      changedFiles: pr.files.length,
      author: { login: pr.author },
      repository: { name: pr.repo, owner: { login: pr.owner } },
      commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
      stack: pr.stack ? { id: `STACK_${pr.stack.number}`, number: pr.stack.number, size: stackOf(pr, "").stack.size } : null,
      stackEntry: pr.stack ? { position: pr.stack.position } : null,
    }));
  process.stdout.write(JSON.stringify({ data: { requested: { nodes: nodesOf(requested) }, reviewed: { nodes: nodesOf(reviewed) }, mine: { nodes: nodesOf(mine) } } }));
}

function graphql() {
  const values = variables(asked.slice(1));
  const { query = "", owner, repo, number } = values;
  if (/^\s*mutation\b/.test(query)) return write(query, values);
  if (/requests: search\(/.test(query)) return requests(query, values.requests ?? "");
  if (/requested: search\(/.test(query)) return list(values);
  const kind = QUERIES.find(([, pattern]) => pattern.test(query))?.[0] ?? unexpected("no fixture answers this query");
  if (kind === "reference" || kind === "reference-head") return reference(kind, values);
  if (kind === "reviewed") return reviewed(values);
  const pr = pullRequest(owner, repo, number);
  if (kind === "linked-issues") return reply(kind, pr, linkedIssues(pr, query));
  if (kind === "write") return reply(kind, pr, writeContext(pr, values.thread));
  if (kind === "thread-state") return reply(kind, pr, threadState(pr, values.thread));
  if (kind === "pr-id") return reply(kind, pr, { data: { repository: { pullRequest: { id: nodeIdOf(pr) } } } });
  if (kind === "head") return reply(kind, pr, { data: { repository: { pullRequest: { headRefOid: pr.headSha } } } });
  if (kind === "state") return reply(kind, pr, { data: { repository: { pullRequest: { state: pr.state ?? "OPEN" } } } });
  if (kind === "threads") return reply(kind, pr, shownThreads(pr, query));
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

/** `--paginate --slurp repos/o/r/pulls/n/files?per_page=100`: every page, here one. */
function restFiles() {
  const match = /^repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/files\?per_page=100$/.exec(asked.at(-1) ?? "");
  if (!match) unexpected("no fixture answers this path");
  const pr = pullRequest(match[1], match[2], match[3]);
  reply("files", pr, [pr.files]);
}

/** A call to a host without a login, to one that does not answer, or for hosts `gh` cannot name. */
function refuse(message) {
  log({ kind: "refused", host });
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const hosts = servedHosts();

/** `gh auth status --json hosts`: every host with a login, whether it answers or not. */
function authStatus() {
  if (hosts === null) refuse("unknown flag: --json");
  log({ kind: "hosts" });
  const logins = Object.keys(hosts).map((name) => [name, [{ state: "success", active: true, host: name, login: "dev" }]]);
  process.stdout.write(JSON.stringify({ hosts: Object.fromEntries(logins) }));
}

if (args.join(" ") === "auth status --json hosts") authStatus();
else if (host === null) unexpected("no fixture answers this call");
else if (hosts && !(host in hosts)) refuse("To get started with GitHub CLI, please run:  gh auth login");
else if (hosts?.[host]) refuse(hosts[host]);
else if (asked[0] === "graphql") graphql();
else if (asked[0] === "--paginate" && asked[1] === "--slurp" && asked.length === 3) restFiles();
else unexpected("no fixture answers this call");
