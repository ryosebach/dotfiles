/**
 * Filters the file list of a pull request.
 *
 * The query is split on spaces. Every word must appear in the path, and a word that starts with "-"
 * must not, so "api -test" finds files under api that are not tests. Case does not matter. A renamed
 * file is also found by a word in its old path, but only its current path is checked for "-" words.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

export type FilterableFile = { path: string; previousPath: string | null; viewedState: string | null };

export type FileFilter = { query: string; onlyUnviewed: boolean };

export function filterFiles<File extends FilterableFile>(files: readonly File[], filter: FileFilter): File[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter((word) => word !== "" && word !== "-");
  const include = words.filter((word) => !word.startsWith("-"));
  const exclude = words.filter((word) => word.startsWith("-")).map((word) => word.slice(1));
  return files.filter((file) => {
    if (filter.onlyUnviewed && file.viewedState === "VIEWED") return false;
    const path = file.path.toLowerCase();
    const previousPath = file.previousPath?.toLowerCase() ?? null;
    const found = (word: string) => path.includes(word) || (previousPath !== null && previousPath.includes(word));
    return include.every(found) && !exclude.some((word) => path.includes(word));
  });
}

/**
 * Whether a file starts folded among all the files: one the user has viewed, and a generated one
 * unless there is something to read on it, such as a comment.
 */
export const startsFolded = (file: { viewedState: string | null; generated: boolean }, discussed: boolean): boolean =>
  file.viewedState === "VIEWED" || (file.generated && !discussed);

/**
 * The files with something to read on them: a comment that is not resolved, or a suggestion. A file
 * that was among them stays, so that settling the last one does not fold the file being read.
 */
export function discussedFiles(before: ReadonlySet<string>, threads: readonly { path: string; resolved: boolean }[], suggestions: readonly { path: string }[]): ReadonlySet<string> {
  const paths = [...threads.filter((thread) => !thread.resolved), ...suggestions].map(({ path }) => path);
  return paths.every((path) => before.has(path)) ? before : new Set([...before, ...paths]);
}

/** Files the user marked as viewed. A file that changed after that (DISMISSED) does not count. */
export function viewedCount(files: readonly FilterableFile[]): number {
  return files.filter((file) => file.viewedState === "VIEWED").length;
}
