import type { PluginServerContext } from "@getpaseo/plugin/server";

/**
 * Agents only write the callout syntax when someone asks them to, and the client renderer has
 * nothing to draw otherwise. This text is appended to the system prompt of every agent that
 * opens, which is why it is limited to a few sentences.
 */
const INSTRUCTIONS = [
  "Callouts: Paseo renders GitHub-style alert blockquotes in your replies as colored cards.",
  "Open a blockquote with [!NOTE] (side information), [!TIP] (optional improvement), [!IMPORTANT] (the one point the reader must not miss), [!WARNING] (risk or breaking change) or [!CAUTION] (destructive or irreversible action), optionally followed by a short title on the same line, for example `> [!WARNING] The migration drops a column`, and prefix every body line with `>`.",
  "Wrap material the reader may skip, such as raw logs or exhaustive lists, in `> [!DETAILS] Short title`; Paseo keeps that block folded until the reader opens it.",
  "Keep the main answer in plain text and add at most two colored cards per reply.",
].join(" ");

export default function contribute(server: PluginServerContext) {
  server.addHook("agent.open.before", async ({ request }) => {
    // Background agents are not read by the user, and some providers ignore appended prompts.
    if (request.background || !request.capabilities.appendSystemPrompt) return undefined;
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), INSTRUCTIONS],
    };
  });
  return () => {};
}
