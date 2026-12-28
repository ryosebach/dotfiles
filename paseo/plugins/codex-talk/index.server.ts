import type { PluginServerContext } from "@getpaseo/plugin/server";
import { call } from "./shared/call";
import { createSessions } from "./server/session";

export default function contribute(server: PluginServerContext) {
  const sessions = createSessions();
  server.addHook("agent.open.before", async ({ request }) => sessions.prepare(request));
  server.handle(call, sessions.handle);
  const watch = setInterval(() => void sessions.expire(Date.now()), 3000);
  return async () => {
    clearInterval(watch);
    await sessions.close();
  };
}
