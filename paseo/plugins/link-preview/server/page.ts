import type { PagePreview } from "../shared/contracts";
import { htmlOf, pageMetaOf } from "../shared/page";
import { NETWORK, PreviewError, readPage, type FetchDeps } from "./fetch";
import { keeper } from "./keep";

/** The start of a page is all a card needs: its head. */
const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 6_000;

const keep = keeper<PagePreview>({ keepMs: 10 * 60_000, keepFailedMs: 2 * 60_000 });

/** What a card shows of a page: its title, description and site name, read from its head. */
export const pagePreview = (href: string, deps: FetchDeps = NETWORK): Promise<PagePreview> => keep(href, () => readPreview(href, deps));

async function readPreview(href: string, deps: FetchDeps): Promise<PagePreview> {
  const page = await readPage(
    href,
    { accept: "text/html,application/xhtml+xml;q=0.9", types: [/^text\/html/i, /^application\/xhtml\+xml/i], maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS, stopAt: "</head>" },
    deps,
  );
  const meta = pageMetaOf(htmlOf(page.body, page.contentType));
  const host = new URL(page.url).hostname;
  if (!meta.title && !meta.description) throw new PreviewError("ページの題が見つかりませんでした。");
  return { kind: "page", url: page.url, host, siteName: meta.siteName, title: meta.title ?? host, description: meta.description };
}
