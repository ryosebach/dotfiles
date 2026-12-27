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
 * Whether the diff of a file waits among all the files until the user asks for it, as on GitHub: a
 * generated file's does, unless there is something to read in it, such as a comment on a line.
 */
export const isHeldBack = (file: { generated: boolean; hasPatch: boolean }, discussed: boolean): boolean => file.generated && file.hasPatch && !discussed;

/**
 * The files with something to read in their diffs: a comment on a line that is not resolved, or a
 * suggestion. A comment on a file as a whole can be read without the diff. A file that was among them
 * stays, so that settling the last one does not take away the diff being read.
 */
export function discussedFiles(before: ReadonlySet<string>, threads: readonly { path: string; wholeFile: boolean; resolved: boolean }[], suggestions: readonly { path: string }[]): ReadonlySet<string> {
  const paths = [...threads.filter((thread) => !thread.resolved && !thread.wholeFile), ...suggestions].map(({ path }) => path);
  return paths.every((path) => before.has(path)) ? before : new Set([...before, ...paths]);
}

/** Files the user marked as viewed. A file that changed after that (DISMISSED) does not count. */
export function viewedCount(files: readonly FilterableFile[]): number {
  return files.filter((file) => file.viewedState === "VIEWED").length;
}
