import type { PagePreview } from "../shared/contracts";
import { htmlOf, pageMetaOf } from "../shared/page";
import { NETWORK, PreviewError, readPage, type FetchDeps } from "./fetch";

/** A card's page is read again after this long; one that could not be read, sooner. */
const KEEP_MS = 10 * 60_000;
const KEEP_FAILED_MS = 2 * 60_000;
const MAX_KEPT = 200;
/** Reads at a time; more wait their turn. */
const MAX_READS = 4;
/** The start of a page is all a card needs: its head. */
const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 6_000;

const kept = new Map<string, { at: number; preview: Promise<PagePreview> }>();

/** What a card shows of a page: its title, description and site name, read from its head. */
export function pagePreview(href: string, deps: FetchDeps = NETWORK): Promise<PagePreview> {
  const now = Date.now();
  const entry = kept.get(href);
  if (entry && now - entry.at < KEEP_MS) return entry.preview;
  const preview = inTurn(() => readPreview(href, deps));
  kept.set(href, { at: now, preview });
  // A failure is kept for a shorter while, so a page that is down is not asked again at once.
  preview.catch(() => {
    const current = kept.get(href);
    if (current?.preview === preview) kept.set(href, { at: now - KEEP_MS + KEEP_FAILED_MS, preview });
  });
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
  return preview;
}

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

let reading = 0;
const waiting: (() => void)[] = [];

/** Runs `work` once fewer than MAX_READS others run. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (reading >= MAX_READS) await new Promise<void>((resolve) => waiting.push(resolve));
  reading += 1;
  try {
    return await work();
  } finally {
    reading -= 1;
    waiting.shift()?.();
  }
}
