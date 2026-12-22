import { homedir } from "node:os";
import { join } from "node:path";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { MAX_TEXT_LENGTH, type VoiceSettings } from "../shared/speech";
import { postReadout } from "./readout";

export const TOOL_NAME = "read_aloud";

/** How to write for the ear, in the tool's description so that any agent that calls it can follow it. */
const DESCRIPTION = [
  "このチャットに「読み上げる文章と再生ボタン」の行を出す。ユーザーは再生ボタンを押せば、押した端末で chibi-tts の mio の声で聞ける。",
  "ユーザーが設定で許していれば、条件がそろったとき（イヤホンをつないでいる、家にいる、会議中でない）に daemon の Mac で自動でも鳴る。鳴らすかどうかはプラグインが決めるので、呼ぶ側は気にしなくてよい。",
  "text は目で読む文ではなく、耳で聞く原稿として書く。",
  "- 2〜4 文で短く。一文を短くし、話し言葉にする。見出し、箇条書き、Markdown、絵文字は入れない。",
  "- 日付は「12月21日」の形で書く。「12/21」のような斜線の日付は「にじゅういちにん」と読まれる。時刻は「19:30」や「10時半」でよい。",
  "- 記号、番号、URL は入れない。「#」は「ンヤー」と読まれる。「#7531」のような番号や PR の番号は、中身の言葉で言い換える。",
  "- 読みが二通りある漢字はかなで書く。たとえば「通って」は「かよって」と読まれるので「とおって」と書く。",
  "- PR、Slack、GitHub、CI のような英語の言葉はそのままでよい。",
].join("\n");

export function createReadAloudTool(readSettings: () => Promise<VoiceSettings>) {
  return defineAgentTool({
    name: TOOL_NAME,
    title: "読み上げ",
    description: DESCRIPTION,
    input: z.object({
      text: z
        .string()
        .trim()
        .min(1)
        .max(MAX_TEXT_LENGTH)
        .describe("読み上げる文章。耳で聞く原稿として、2〜4 文の日本語で書く。"),
    }),
    async execute({ text }, { agent, paseo }) {
      try {
        // The row waits for the turn to end, so that it comes after the agent's reply instead of being folded away.
        const { autoplay } = await postReadout(paseo, agent.id, text, await readSettings(), { hold: true });
        return { text: `読み上げの行は、このターンの終わりにチャットに出します。${autoplay ? autoplay.note : "ユーザーが再生ボタンを押すと鳴ります。"}` };
      } catch (error) {
        console.error(`[chibi-voice] read_aloud could not post a row for agent ${agent.id}: ${error instanceof Error ? error.stack : String(error)}`);
        return { text: `読み上げの行を出せませんでした：${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    },
  });
}

/** A folder from Settings as an absolute path without a trailing slash; "~/" stands for the home folder. */
function expandFolder(folder: string): string {
  const trimmed = folder.trim().replace(/\/+$/, "");
  return trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed;
}

function inToolFolder(cwd: string, folders: readonly string[]): boolean {
  return folders
    .map(expandFolder)
    .filter((folder) => folder.startsWith("/"))
    .some((folder) => cwd === folder || cwd.startsWith(`${folder}/`));
}

function toolBlocked(disabledTools: readonly string[]): boolean {
  return disabledTools.some((name) => name === TOOL_NAME || name.endsWith(`__${TOOL_NAME}`));
}

/**
 * Gives the tool to agents in the folders that Settings lists, each time they open. Settings are read at every
 * open, so a changed list applies to agents as they next open; reloading the plugin applies it to open agents too,
 * and the agents whose tools change reopen before their next prompt.
 */
export function offerReadAloudTool(server: PluginServerContext, readSettings: () => Promise<VoiceSettings>): void {
  const tool = createReadAloudTool(readSettings);
  server.addHook("agent.open.before", async ({ request }) => {
    // Helpers and history views have nothing to read aloud.
    if (request.background || request.purpose === "history") return undefined;
    const { capabilities } = request;
    if (!capabilities.tools || toolBlocked(capabilities.disabledTools)) return undefined;
    const { toolFolders } = await readSettings();
    if (!inToolFolder(request.cwd, toolFolders)) return undefined;
    return { ...request, tools: [...request.tools, tool] };
  });
}
