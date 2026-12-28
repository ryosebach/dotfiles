/**
 * Loaded before each test file by `npm test` (`node --import`), so it runs before any plugin module
 * is loaded. It lets Node import the plugin's TypeScript, and points what the tests run at a
 * temporary folder of the test file's own, removed when the file is done:
 *
 * - `gh` is a fake (fake-gh.mjs) put first on PATH. It answers from fixture data, so nothing
 *   reaches GitHub.
 * - PASEO_HOME is in the folder, so the plugin's store never touches the user's Paseo data.
 * - CLAUDE_CONFIG_DIR is too, so no MCP server the user has in Claude Code gets into a test.
 * - git reads no user or system config (signing, hooks, templates) and may only reach repositories
 *   on disk, so a fetch from a GitHub remote fails instead of going online.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

// Paseo bundles the plugin with TypeScript's "Bundler" resolution, where `./gh` means `./gh.ts`.
// Node wants the extension, so a relative import without one is tried as a .ts file first. The
// plugin's TypeScript is ES modules; saying so spares Node guessing, and warning, for each file.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const own = !context.parentURL?.includes("/node_modules/");
    let resolved = null;
    if (own && /^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try {
        resolved = nextResolve(`${specifier}.ts`, context);
      } catch {
        // Not a TypeScript module; resolved as it is below.
      }
    }
    resolved ??= nextResolve(specifier, context);
    return own && resolved.url.startsWith("file:") && resolved.url.endsWith(".ts") ? { ...resolved, format: "module-typescript" } : resolved;
  },
});

/** The test file's own folder. The real path, as git prints it (on macOS the temp folder is a link). */
export const root = mkdtempSync(join(realpathSync(tmpdir()), "pr-review-test-"));
const removeRoot = () => rmSync(root, { recursive: true, force: true });
process.on("exit", removeRoot);
// Interrupted, the folder goes too; the signal is raised again so the process still ends by it.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    removeRoot();
    process.kill(process.pid, signal);
  });
}

/** A new folder inside the test file's own. */
export const tempDir = (prefix) => mkdtempSync(join(root, prefix));

process.env.PASEO_HOME = join(root, "paseo-home");
process.env.CLAUDE_CONFIG_DIR = join(root, "claude");

// Set by git when the tests run from a git hook; they would point every command at that repository.
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR"]) {
  delete process.env[name];
}
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "file",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});

// The fake starts with the node that runs the tests. `#!/usr/bin/env node` could find another node,
// or a version manager's shim that has no version outside the project.
const bin = join(root, "bin");
mkdirSync(bin);
const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;
const fakeGh = fileURLToPath(new URL("./fake-gh.mjs", import.meta.url));
writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fakeGh)} "$@"\n`, { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;
/** The pull requests the fake serves (github.mjs writes them), and beside it, the calls it got. */
process.env.PR_REVIEW_TEST_GITHUB = join(root, "github.json");
