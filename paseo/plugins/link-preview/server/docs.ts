import type { DocsPreview } from "../shared/contracts";
import { DOCS_ORIGIN, docsLinkOf, docsMarkdownUrl, docsPageUrl, sectionOf } from "../shared/docs";
import { PreviewError, readPage } from "./fetch";

/** A page is read again after this long. */
const KEEP_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;
/** The longest page read; the reference, the longest, is about 270 kB. */
const MAX_CHARS = 2_000_000;

const pages = new Map<string, { at: number; markdown: Promise<string> }>();

/**
 * What a card shows of the docs page a link points at. Only Paseo's docs site is read, at a page
 * address built from the link's path, so a link cannot send the daemon anywhere else.
 */
export async function docsPreview(href: string): Promise<DocsPreview> {
  const link = docsLinkOf(href);
  if (!link) throw new PreviewError("Paseo のドキュメントへのリンクではありません。");
  const { title, section, missing, excerpt } = sectionOf(await pageMarkdown(link.path), link.anchor);
  return { kind: "paseo-docs", url: docsPageUrl(link), title: title ?? "Paseo のドキュメント", section, missing, excerpt };
}

/** The page's Markdown, read once in a while; a read that fails is tried again next time. */
function pageMarkdown(path: string): Promise<string> {
  const kept = pages.get(path);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.markdown;
  const markdown = readMarkdown(docsMarkdownUrl(path));
  pages.set(path, { at: Date.now(), markdown });
  markdown.catch(() => {
    if (pages.get(path)?.markdown === markdown) pages.delete(path);
  });
  return markdown;
}

/** Read through the same guards as any page: the docs site has no say in where the daemon goes. */
async function readMarkdown(url: string): Promise<string> {
  const page = await readPage(url, { accept: "text/markdown, text/plain;q=0.9", types: [/^text\/markdown/i, /^text\/plain/i], maxBytes: MAX_CHARS, timeoutMs: TIMEOUT_MS });
  if (!page.url.startsWith(`${DOCS_ORIGIN}/`)) throw new PreviewError("ページがドキュメントのサイトの外に移されていました。");
  return new TextDecoder("utf-8").decode(page.body);
}
