import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export function codexEnv() {
  // A desktop daemon may start without the shell's local bin directory.
  const local = join(homedir(), ".local", "bin");
  const env = { ...process.env };
  if (existsSync(join(local, "codex"))) env.PATH = [env.PATH, local].filter(Boolean).join(":");
  return env;
}
