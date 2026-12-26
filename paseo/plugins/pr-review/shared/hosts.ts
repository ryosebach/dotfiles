/**
 * The GitHub hosts this plugin reads: github.com, and the `<name>.ghe.com` of an enterprise that has
 * a host of its own (GitHub Enterprise Cloud with data residency).
 *
 * A pull request is told by its host too: a repository that moves to an enterprise's host keeps its
 * owner and name, while the same number can be another pull request there.
 *
 * github.com goes without saying. The names, keys, files and addresses of its pull requests carry no
 * host, as before there was a second one, so what was kept then is still found.
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

export const GITHUB_HOST = "github.com";

const ENTERPRISE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ghe\.com$/;

/** Whether `host` is github.com or an enterprise's own host, in lower case. */
export const isGitHubHost = (host: string): boolean => host === GITHUB_HOST || ENTERPRISE_HOST.test(host);

export type Repository = { host: string; owner: string; repo: string };
type PullRequest = Repository & { number: number };

/** A repository's name: `owner/repo`, behind its host unless that is github.com. */
export const repoName = ({ host, owner, repo }: Repository): string => `${host === GITHUB_HOST ? "" : `${host}/`}${owner}/${repo}`;

/** A pull request's name: its repository's, a `#` and its number. */
export const prName = (ref: PullRequest): string => `${repoName(ref)}#${ref.number}`;

/** The names as keys. GitHub tells none apart by case. */
export const repoKey = (repository: Repository): string => repoName(repository).toLowerCase();
export const prKey = (ref: PullRequest): string => prName(ref).toLowerCase();

/** A pull request as the params of its screen, which are all text. */
export const prParams = ({ host, owner, repo, number }: PullRequest): Record<string, string> => ({
  ...(host === GITHUB_HOST ? {} : { host }),
  owner,
  repo,
  number: String(number),
});
