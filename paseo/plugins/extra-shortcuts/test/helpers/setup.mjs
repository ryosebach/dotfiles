/**
 * Loaded before each test file by `npm test` (`node --import`), so it runs before any plugin module
 * is loaded. It lets Node import the plugin's TypeScript as it is.
 *
 * Paseo bundles the plugin with TypeScript's "Bundler" resolution, where `./board` means
 * `./board.ts`. Node wants the extension, so a relative import without one is tried as a .ts file
 * first. The plugin's TypeScript is ES modules; saying so spares Node guessing, and warning, for
 * each file.
 */
import { registerHooks } from "node:module";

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
