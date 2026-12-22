import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerRedelivery } from "./server/redeliver";

/**
 * Delivers again, when an agent's turn ends, the heartbeats that Paseo dropped because the agent was
 * busy when they fired (getpaseo/paseo#7531).
 */
export default function contribute(server: PluginServerContext) {
  return registerRedelivery(server);
}
