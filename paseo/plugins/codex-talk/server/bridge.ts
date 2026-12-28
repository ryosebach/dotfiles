import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import relay from "./relay.txt";

export type Command =
  | { action: "status"; session?: string }
  | { action: "start"; session: string; offer: string }
  | { action: "append"; session: string; text: string }
  | { action: "stop"; session: string };
export type Reply = { threadId?: string; session?: string; answer?: string };

const home = () => process.env.PASEO_HOME || join(homedir(), ".paseo");
const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);

function privateDirectory(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error("音声用のフォルダを安全に用意できません。");
  }
  return path;
}

// macOS limits socket paths to 103 bytes. A separate namespace for each daemon
// keeps a test app from finding connections owned by the user's regular app.
function address(agentId: string): string {
  const base = privateDirectory(`/tmp/codex-talk-${process.getuid?.()}-${digest(home())}`);
  return join(base, digest(agentId));
}

// Paseo appends the provider command and arguments. Never interpolate them into
// shell source. The helper is the same Node runtime as the plugin worker.
const launch = `runtime=$1; script=$2; agent=$3; endpoint=$4
shift 4
if [ -x "$runtime" ] && [ -r "$script" ]; then
  for arg do
    if [ "$arg" = app-server ]; then
      ELECTRON_RUN_AS_NODE=1 exec "$runtime" "$script" "$agent" "$endpoint" "$@"
    fi
  done
fi
exec "$@"`;

export function wrapFor(agentId: string, _path: string | undefined): [string, ...string[]] | undefined {
  if (process.platform === "win32" || !agentId) return;
  try {
    accessSync(process.execPath, constants.X_OK);
    const endpoint = address(agentId);
    const dir = privateDirectory(join(home(), "codex-talk"));
    const script = join(dir, `relay-${digest(relay)}.cjs`);
    if (!existsSync(script) || readFileSync(script, "utf8") !== relay) {
      new Script(relay);
      const temp = join(dir, randomUUID());
      writeFileSync(temp, relay, { flag: "wx", mode: 0o600 });
      renameSync(temp, script);
    }
    return ["/bin/sh", "-c", launch, "codex-talk", process.execPath, script, agentId, endpoint];
  } catch {
    return;
  }
}

export async function talk(agentId: string, command: Command): Promise<Reply> {
  const socket = createConnection(address(agentId));
  return new Promise((resolve, reject) => {
    let body = "";
    const fail = () => {
      socket.destroy();
      reject(new Error("このチャットの音声接続を確認できませんでした。"));
    };
    socket.setEncoding("utf8");
    socket.setTimeout(command.action === "start" ? 25_000 : 6_000, fail);
    socket.once("error", fail);
    socket.once("connect", () => socket.write(JSON.stringify({ agentId, ...command }) + "\n"));
    socket.on("data", (chunk) => {
      body += chunk;
      if (body.length > 128_000) fail();
    });
    socket.once("end", () => {
      try {
        const reply = JSON.parse(body);
        if (reply.error) reject(new Error(reply.error));
        else resolve(reply);
      } catch {
        fail();
      }
    });
  });
}
