/** Reads at a time, of every kind; more wait their turn. */
const MAX_READS = 4;
/** Links kept, for each kind of card. */
const MAX_KEPT = 200;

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

/**
 * Keeps what cards show, by link. What is returned gives what `read` gave for a link last, unless that
 * was longer than `keepMs` ago, or `keepFailedMs` for a read that failed: a page that is down is not
 * asked again at once.
 */
export function keeper<Preview>({ keepMs, keepFailedMs }: { keepMs: number; keepFailedMs: number }): (href: string, read: () => Promise<Preview>) => Promise<Preview> {
  const kept = new Map<string, { until: number; preview: Promise<Preview> }>();
  return (href, read) => {
    const now = Date.now();
    const entry = kept.get(href);
    if (entry && now < entry.until) return entry.preview;
    const preview = inTurn(read);
    kept.set(href, { until: now + keepMs, preview });
    preview.catch(() => {
      if (kept.get(href)?.preview === preview) kept.set(href, { until: now + keepFailedMs, preview });
    });
    while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
    return preview;
  };
}
