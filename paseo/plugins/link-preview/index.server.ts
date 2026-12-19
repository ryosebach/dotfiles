import type { PluginServerContext } from "@getpaseo/plugin/server";
import { docsLinkOf } from "./shared/docs";
import { linkPreviewRpc } from "./shared/contracts";
import { docsPreview } from "./server/docs";
import { pagePreview } from "./server/page";

/**
 * Reads the pages that cards of links in chats show: a page of Paseo's docs from its Markdown, any
 * other page from the head of its HTML. Every read goes through server/fetch.ts, which reads over
 * HTTPS only, without cookies, and never from this machine or the networks it is in.
 */
export default function contribute(server: PluginServerContext) {
  server.handle(linkPreviewRpc, ({ href }) => (docsLinkOf(href) ? docsPreview(href) : pagePreview(href)));
  return () => {};
}
