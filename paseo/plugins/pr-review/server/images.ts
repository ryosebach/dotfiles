import { imageKeyOf, imageTypeOf, storedUploadOf } from "../shared/images";

/**
 * Images of GitHub texts, read from GitHub's addresses of them and kept in memory, never on disk:
 * an upload's signed address works for five minutes, and a kept image still shows after that. An
 * upload is kept by its id, so a fresh signature of it is not read again. Only GitHub's image hosts
 * are read, without the gh token or any other credential. A redirect is refused, but for the one an
 * enterprise's host answers an upload with: to that upload in GitHub's storage.
 */

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_KEPT_BYTES = 200 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

/** Most recently used last. */
const kept = new Map<string, Uint8Array>();
let keptBytes = 0;
const reading = new Map<string, Promise<Uint8Array>>();

export type FetchImage = (url: string, init: RequestInit) => Promise<Response>;

export function imageBytes(href: string, fetchImage: FetchImage = fetch): Promise<Uint8Array> {
  const key = imageKeyOf(href);
  if (!key) return Promise.reject(new Error("GitHub の画像の URL ではありません。"));
  const hit = kept.get(key);
  if (hit) {
    kept.delete(key);
    kept.set(key, hit);
    return Promise.resolve(hit);
  }
  const pending = reading.get(key);
  if (pending) return pending;
  const read = download(href, fetchImage).then((bytes) => {
    keep(key, bytes);
    return bytes;
  });
  reading.set(key, read);
  void read.then(
    () => reading.delete(key),
    () => reading.delete(key),
  );
  return read;
}

function keep(key: string, bytes: Uint8Array): void {
  kept.delete(key);
  kept.set(key, bytes);
  keptBytes += bytes.length;
  for (const [oldest, value] of kept) {
    if (keptBytes <= MAX_KEPT_BYTES) break;
    kept.delete(oldest);
    keptBytes -= value.length;
  }
}

/** For tests: forgets every kept image. */
export function forgetImages(): void {
  kept.clear();
  keptBytes = 0;
}

async function download(href: string, fetchImage: FetchImage): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const init: RequestInit = { signal: controller.signal, credentials: "omit", headers: { accept: "image/*" } };
    let response = await fetchImage(href, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const stored = storedUploadOf(href, response.headers.get("location"));
      if (!stored) throw new Error("画像の転送先が、GitHub の保管場所ではありませんでした。");
      response = await fetchImage(stored, { ...init, redirect: "error" });
    }
    if (!response.ok) throw new Error(response.status === 404 ? "画像が見つかりませんでした。署名が切れたのかもしれません。" : `画像を読めませんでした（${response.status}）。`);
    if (!/^image\//i.test(response.headers.get("content-type") ?? "")) throw new Error("画像ではありませんでした。");
    if (!response.body) throw new Error("画像が空でした。");
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new Error("画像が大きすぎます。");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (!imageTypeOf(bytes)) throw new Error("画面に出せる形の画像ではありませんでした。");
    return bytes;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("画像を読むのに時間がかかりすぎました。");
    // Node's fetch says only "fetch failed"; what went wrong is in the cause.
    if (error instanceof Error && error.cause instanceof Error) throw new Error(`画像を読めませんでした（${error.cause.message}）。`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
