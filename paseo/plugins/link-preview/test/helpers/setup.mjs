/**
 * Loaded before each test file by `npm test` (`node --import`). It lets Node import the plugin's
 * TypeScript, where `./guard` means `./guard.ts`, as Paseo's bundler reads it.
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
