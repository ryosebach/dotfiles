/**
 * Loaded before each test file by `npm test` (`node --import`), before any plugin module. It lets Node
 * import the plugin's TypeScript, and points PASEO_HOME at a temporary folder of the test file's own,
 * removed when the file is done, so the tests never read the user's schedules.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Paseo bundles the plugin with TypeScript's "Bundler" resolution, where `./schedules` means
// `./schedules.ts`. Node wants the extension, so a relative import without one is tried as a .ts file.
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

export const root = mkdtempSync(join(realpathSync(tmpdir()), "heartbeat-redeliver-test-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
process.env.PASEO_HOME = join(root, "paseo-home");
mkdirSync(process.env.PASEO_HOME, { recursive: true });

/** A new empty folder inside the test file's temporary folder. */
export function tempDir(name) {
  const dir = join(root, `${name}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
