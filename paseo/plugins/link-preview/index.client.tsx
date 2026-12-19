import type { PluginClientContext } from "@getpaseo/plugin/client";
import { LinkPreview } from "./client/link-card";

/** Cards for links in chats. An app without chat footer items goes without them. */
export default function contribute(client: PluginClientContext) {
  if (typeof client.addChatFooterItem !== "function") return () => {};
  return client.addChatFooterItem({ id: "link-preview", Component: LinkPreview });
}
