/**
 * Where a screen may load the images of a GitHub text from, found in GitHub's HTML of the text.
 *
 * In that HTML every image has an address of GitHub's own. An image uploaded to GitHub has a signed
 * address that loads without a sign-in for five minutes, also from a private repository; any other
 * image goes through GitHub's image proxy (camo), so loading it tells the other site nothing. The
 * Markdown gives an image's own address, and this maps that address to GitHub's. Only those two
 * kinds of address are taken, so a screen loads images from GitHub alone. An enterprise's own host
 * (`<name>.ghe.com`) has both kinds under its name.
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

/** GitHub's addresses of the images of a text, by the address the Markdown gives each. */
export type ImageSources = Record<string, string>;

/** Where GitHub keeps uploaded images: a signed address, or an old public one. */
const UPLOADED = /^https:\/\/(?:(?:private-user-images|user-images)\.githubusercontent\.com|objects-origin\.[a-z0-9-]+\.ghe\.com)\//i;
const PROXIED = /^https:\/\/camo\.(?:githubusercontent|[a-z0-9-]+\.ghe)\.com\//i;
/** Where an enterprise's own host keeps uploaded images. */
const UPLOADED_THERE = /^https:\/\/objects-origin\.[a-z0-9-]+\.ghe\.com\//i;
/** The storage behind it, one of the hosts GitHub lists for GHE.com: `*.blob.core.windows.net`. */
const STORED = /^https:\/\/[a-z0-9]+\.blob\.core\.windows\.net\//i;
/** How Markdown gives an uploaded image: an attachment, a repository's assets, or one of GitHub's image hosts. */
const UPLOAD_IN_MARKDOWN =
  /^https:\/\/(?:(?:github|[a-z0-9-]+\.ghe)\.com\/(?:user-attachments\/assets|[^/\s]+\/[^/\s]+\/assets)\/|(?:private-user-images|user-images)\.githubusercontent\.com\/)/i;
/** An upload is told by the id in its address, the same in the Markdown and in the signed address. */
const UPLOAD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * What an image of GitHub's is kept by: an upload's id, which stays the same when its signature
 * changes, else its address. Null for an address of anywhere else, which the daemon does not read.
 */
export function imageKeyOf(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return null;
  if (UPLOADED.test(url.href)) {
    const id = UPLOAD_ID.exec(url.pathname)?.[0].toLowerCase();
    return id ? `upload:${id}` : null;
  }
  return PROXIED.test(url.href) ? `proxy:${url.href}` : null;
}

/**
 * Where to read an upload whose signed address answers with a redirect to `location`, as those of an
 * enterprise's own host do: GitHub's storage. Null for any other redirect, and for one to anything
 * but the same upload, by its id; the daemon follows neither.
 */
export function storedUploadOf(href: string, location: string | null): string | null {
  const key = imageKeyOf(href);
  if (!key || !UPLOADED_THERE.test(href) || !location) return null;
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return null;
  }
  if (url.port !== "" || url.username !== "" || url.password !== "" || !STORED.test(url.href)) return null;
  const id = UPLOAD_ID.exec(url.pathname)?.[0].toLowerCase();
  return id && key === `upload:${id}` ? url.href : null;
}

/** What an image's bytes are, by how they start; null for anything but the image types a screen draws. */
export function imageTypeOf(bytes: Uint8Array): string | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  let head = "";
  for (let index = 0; index < Math.min(bytes.length, 512); index += 1) head += String.fromCharCode(bytes[index]);
  // A UTF-8 byte order mark reads as three characters here.
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(head.replace(/^\xEF\xBB\xBF/, ""))) return "image/svg+xml";
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'" };

/** An attribute of a tag as written. */
function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
}

/** An attribute of a tag of GitHub's HTML, with its character references read. */
function htmlAttribute(tag: string, name: string): string | null {
  const value = attribute(tag, name);
  return value === null ? null : value.replace(/&(amp|lt|gt|quot|#39|#x27);/gi, (whole, entity: string) => ENTITIES[entity.toLowerCase()] ?? whole);
}

/** The addresses images have in Markdown, as written: `![...](address)` and `<img src>`. */
function markdownImagesOf(markdown: string): string[] {
  const found: string[] = [];
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)) found.push(match[1]);
  for (const match of markdown.matchAll(/<img\b[^>]*>/gi)) {
    const src = attribute(match[0], "src");
    if (src) found.push(src);
  }
  return found;
}

/** GitHub's addresses of the images of `markdown`, read from `html`, GitHub's HTML of the same text. */
export function imageSourcesOf(markdown: string, html: string): ImageSources {
  const sources: ImageSources = {};
  if (!markdown || !html) return sources;
  const uploads = new Map<string, string>();
  const proxied = new Map<string, string>();
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    const src = htmlAttribute(tag, "src");
    if (!src) continue;
    if (UPLOADED.test(src)) {
      const id = UPLOAD_ID.exec(src)?.[0].toLowerCase();
      if (id && !uploads.has(id)) uploads.set(id, src);
    } else if (PROXIED.test(src)) {
      const original = htmlAttribute(tag, "data-canonical-src");
      if (original && !proxied.has(original)) proxied.set(original, src);
    }
  }
  for (const address of markdownImagesOf(markdown)) {
    const id = UPLOAD_IN_MARKDOWN.test(address) ? UPLOAD_ID.exec(address)?.[0].toLowerCase() : undefined;
    const source = (id ? uploads.get(id) : undefined) ?? proxied.get(address);
    if (source) sources[address] = source;
  }
  return sources;
}
