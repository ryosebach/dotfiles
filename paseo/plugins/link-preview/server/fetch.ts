import { lookup as dnsLookup } from "node:dns/promises";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupAddress } from "node:dns";
import { isPublicAddress, previewUrlOf } from "./guard";

/** An error whose message the card may show as it is. */
export class PreviewError extends Error {}

/** Sent to every site: it names no user, machine or repository. */
const USER_AGENT = "Mozilla/5.0 (compatible; link-preview)";
const MAX_REDIRECTS = 5;

/**
 * What a read reaches the network through. In use: the system resolver, the public-address check,
 * HTTPS, and the address check of guard.ts. Tests swap in a local server.
 */
export type FetchDeps = {
  resolve: (hostname: string) => Promise<LookupAddress[]>;
  allowed: (address: string) => boolean;
  request: (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
  checkUrl: (href: string) => URL | null;
};

export const NETWORK: FetchDeps = {
  resolve: (hostname) => dnsLookup(hostname, { all: true, verbatim: true }),
  allowed: isPublicAddress,
  request: httpsRequest,
  checkUrl: previewUrlOf,
};

export type ReadOptions = {
  accept: string;
  /** The content types taken; any other is refused. */
  types: readonly RegExp[];
  /** The body is cut here. */
  maxBytes: number;
  /** For the whole read, redirects included. */
  timeoutMs: number;
  /** Reading stops once this text has come, such as `</head>`, matched without regard to case. */
  stopAt?: string;
};

export type Fetched = { url: string; contentType: string; body: Uint8Array };

/**
 * Reads a page with GET, no cookies and no credentials. Every address, the first and each one a
 * redirect leads to, must pass `checkUrl`, and every connection is made only to addresses the name
 * resolves to that `allowed` takes, checked as the connection is made: a name that resolves to an
 * address of this machine or its networks, even on a second lookup, is not connected to.
 */
export async function readPage(href: string, options: ReadOptions, deps: FetchDeps = NETWORK): Promise<Fetched> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    let current = href;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const url = deps.checkUrl(current);
      if (!url) throw new PreviewError("このアドレスは読みに行きません。");
      const response = await send(url, options, deps, controller.signal);
      const status = response.statusCode ?? 0;
      console.log(`[link-preview] ${url.hostname} ${status}`);
      const location = response.headers.location;
      if (status >= 300 && status < 400 && location) {
        response.resume();
        current = new URL(location, url).href;
        continue;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        throw new PreviewError(status === 404 ? "ページが見つかりませんでした。" : `ページを読めませんでした（${status}）。`);
      }
      const contentType = String(response.headers["content-type"] ?? "");
      if (!options.types.some((type) => type.test(contentType))) {
        response.resume();
        throw new PreviewError("カードに出せる形のページではありません。");
      }
      return { url: url.href, contentType, body: await bodyOf(response, options) };
    }
    throw new PreviewError("転送が多すぎるので、読むのをやめました。");
  } catch (error) {
    if (controller.signal.aborted) throw new PreviewError("ページを読むのに時間がかかりすぎました。");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function send(url: URL, options: ReadOptions, deps: FetchDeps, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = deps.request(
      url,
      {
        method: "GET",
        agent: false,
        signal,
        headers: { "user-agent": USER_AGENT, accept: options.accept, "accept-language": "ja,en;q=0.8" },
        // Node asks for every address (`all`), and connects to the ones handed back.
        lookup: (hostname, lookupOptions, callback) => {
          deps.resolve(hostname).then(
            (addresses) => {
              if (addresses.length === 0) return callback(new PreviewError("このアドレスの行き先が見つかりませんでした。"), "", 0);
              if (addresses.some((entry) => !deps.allowed(entry.address))) {
                return callback(new PreviewError("この機械か、そのネットワークの中のアドレスなので、読みに行きません。"), "", 0);
              }
              if ((lookupOptions as { all?: boolean }).all) return (callback as unknown as (error: null, all: LookupAddress[]) => void)(null, addresses);
              return callback(null, addresses[0].address, addresses[0].family);
            },
            (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), "", 0),
          );
        },
      },
      resolve,
    );
    request.on("error", reject);
    request.end();
  });
}

/** The body, cut at `maxBytes`, or just after `stopAt` once it has come. The rest is not read. */
function bodyOf(response: IncomingMessage, options: ReadOptions): Promise<Uint8Array> {
  const stopAt = options.stopAt?.toLowerCase() ?? null;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    // The end of what has come, lowercased as Latin-1, so a marker split across chunks is still found.
    let tail = "";
    const finish = (length: number) => {
      response.destroy();
      resolve(new Uint8Array(Buffer.concat(chunks, size).subarray(0, Math.min(length, options.maxBytes))));
    };
    response.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (stopAt) {
        tail = (tail + chunk.toString("latin1")).toLowerCase().slice(-(stopAt.length + chunk.length));
        const found = tail.indexOf(stopAt);
        if (found >= 0) return finish(size - tail.length + found + stopAt.length);
      }
      if (size >= options.maxBytes) finish(options.maxBytes);
    });
    response.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks, size).subarray(0, options.maxBytes))));
    response.on("error", reject);
  });
}
