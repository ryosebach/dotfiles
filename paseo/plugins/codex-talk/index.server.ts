import type { PluginServerContext } from "@getpaseo/plugin/server";
import { call } from "./shared/call";
import { pictureModels, pictureSettings } from "./shared/models";
import { listModels, readPicture } from "./server/picture";
import { createSessions } from "./server/session";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(pictureSettings);
  server.handle(pictureModels, () => listModels());
  const sessions = createSessions(undefined, undefined, async (data, signal, override) => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error("画像の設定を確認してください");
    return readPicture(data, signal, override === "astra" ? "@astra" : state.values.model);
  });
  server.addHook("agent.open.before", async ({ request }) => sessions.prepare(request));
  server.handle(call, async (input, context) => {
    if (input.action !== "start") return sessions.handle(input, context);
    const saved = await settings.read().catch(() => null);
    const shareText = saved?.status === "ready" && saved.values.shareText;
    return { ...await sessions.handle(input, context), shareText };
  });
  const watch = setInterval(() => void sessions.expire(Date.now()), 3000);
  return async () => {
    clearInterval(watch);
    await sessions.close();
  };
}
