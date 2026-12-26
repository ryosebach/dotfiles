import type { PluginServerContext } from "@getpaseo/plugin/server";
import { docsLinkOf } from "./shared/docs";
import { linkPreviewRpc } from "./shared/contracts";
import { githubPageOf } from "./shared/github";
import { docsPreview } from "./server/docs";
import { githubReader } from "./server/github";
import { pagePreview } from "./server/page";

/**
 * Reads the pages that cards of links in chats show: a page of Paseo's docs from its Markdown, any
 * other page from the head of its HTML. Those reads go through server/fetch.ts, which reads over
 * HTTPS only, without cookies, and never from this machine or the networks it is in. A page of an
 * enterprise's own GitHub is not read: server/github.ts asks GitHub's API about it, through `gh`.
 */
export default function contribute(server: PluginServerContext) {
  const githubPreview = githubReader();
  server.handle(linkPreviewRpc, ({ href }) => {
    if (docsLinkOf(href)) return docsPreview(href);
    return githubPageOf(href) ? githubPreview(href) : pagePreview(href);
  });
  return () => {};
}
