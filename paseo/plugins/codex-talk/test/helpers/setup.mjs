import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";

const home = mkdtempSync(join(tmpdir(), "talk-test-"));
process.env.PASEO_HOME = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

// Match the extensions and text imports resolved by Paseo's bundler.
registerHooks({
  resolve(name, context, next) {
    if (name === "react-native") return { shortCircuit: true, url: "data:text/javascript,export const Platform={OS:'web'}" };
    if (name.startsWith(".") && !context.parentURL?.includes("/node_modules/") && !/\.\w+$/.test(name)) {
      try { return next(name + ".ts", context); } catch {}
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (url.endsWith(".txt")) {
      const value = readFileSync(new URL(url), "utf8");
      return { shortCircuit: true, format: "module", source: "export default " + JSON.stringify(value) };
    }
    if (url.endsWith(".ts") && !url.includes("/node_modules/")) return next(url, { ...context, format: "module-typescript" });
    return next(url, context);
  },
});
