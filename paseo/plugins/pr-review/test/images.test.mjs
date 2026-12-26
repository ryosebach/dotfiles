// Which address the screen loads an image of a GitHub text from: GitHub's own, read from GitHub's
// HTML of the text. Made-up texts; nothing is read from GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageSourcesOf } from "../shared/images.ts";

const ID = "1a2b3c4d-0000-4000-8000-0123456789ab";
const OTHER = "9f8e7d6c-1111-4111-8111-fedcba987654";
const SIGNED = `https://private-user-images.githubusercontent.com/42/400000001-${ID}.png?jwt=header.payload.signature`;
const SIGNED_OTHER = `https://private-user-images.githubusercontent.com/42/400000002-${OTHER}.png?jwt=header.payload.signature`;
const PROXY = "https://camo.githubusercontent.com/0123abcd/68747470733a2f2f696d672e736869656c64732e696f";

test("an uploaded image gets its signed address, by the id in both addresses", () => {
  const markdown = [
    `![shot](https://github.com/user-attachments/assets/${ID})`,
    `<img width="300" alt="older" src="https://github.com/example/app/assets/42/${OTHER}">`,
  ].join("\n");
  const html = `<p><a href="${SIGNED}"><img src="${SIGNED}" alt="shot" width="640" height="480"></a></p><p><img src="${SIGNED_OTHER}" alt="older"></p>`;
  assert.deepEqual(imageSourcesOf(markdown, html), {
    [`https://github.com/user-attachments/assets/${ID}`]: SIGNED,
    [`https://github.com/example/app/assets/42/${OTHER}`]: SIGNED_OTHER,
  });
});

test("an image from another site gets GitHub's proxy, matched by its original address", () => {
  const original = "https://img.shields.io/badge/review-ok-blue.svg?style=flat&logo=github";
  const markdown = `[![ok](${original})](https://example.com/ci)`;
  const html = `<a href="https://example.com/ci"><img src="${PROXY}" alt="ok" data-canonical-src="https://img.shields.io/badge/review-ok-blue.svg?style=flat&amp;logo=github"></a>`;
  assert.deepEqual(imageSourcesOf(markdown, html), { [original]: PROXY });
});

// As an enterprise's host (acme.ghe.com, made up) gives them: both under its own name.
const SIGNED_THERE = `https://objects-origin.acme.ghe.com/github-production-user-asset-1a2b3c/${ID}?X-Amz-Expires=300&X-Amz-Signature=0123`;
const PROXY_THERE = "https://camo.acme.ghe.com/0123abcd/68747470733a2f2f696d672e736869656c64732e696f";

test("the images of a text on an enterprise's host get their addresses there", () => {
  const original = "https://img.shields.io/badge/review-ok-blue.svg";
  const markdown = [
    `![shot](https://acme.ghe.com/user-attachments/assets/${ID})`,
    `<img alt="again" src="https://acme.ghe.com/example/app/assets/42/${ID}">`,
    `![ok](${original})`,
  ].join("\n");
  const html = `<img src="${SIGNED_THERE.replace("&", "&amp;")}" alt="shot"><img src="${PROXY_THERE}" alt="ok" data-canonical-src="${original}">`;
  assert.deepEqual(imageSourcesOf(markdown, html), {
    [`https://acme.ghe.com/user-attachments/assets/${ID}`]: SIGNED_THERE,
    [`https://acme.ghe.com/example/app/assets/42/${ID}`]: SIGNED_THERE,
    [original]: PROXY_THERE,
  });
});

test("only GitHub's addresses are taken, and only for images the text has", () => {
  const markdown = [
    "![elsewhere](https://example.com/picture.png)",
    `![look-alike](https://example.com/files/${ID}.png)`,
  ].join("\n");
  const html = [
    '<img src="https://example.com/picture.png" alt="elsewhere">',
    `<img src="${SIGNED}" alt="upload not in this text">`,
    '<img src="https://camo.githubusercontent.com/x" alt="no original">',
  ].join("");
  assert.deepEqual(imageSourcesOf(markdown, html), {});
  assert.deepEqual(imageSourcesOf(`![shot](https://github.com/user-attachments/assets/${ID})`, ""), {});
  assert.deepEqual(imageSourcesOf("", `<img src="${SIGNED}">`), {});
});

// The daemon's reads of images, against a stand-in for GitHub's image hosts: nothing goes online.
import { forgetImages, imageBytes } from "../server/images.ts";
import { imageKeyOf, imageTypeOf } from "../shared/images.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SIGNED_AGAIN = `https://private-user-images.githubusercontent.com/42/400000001-${ID}.png?jwt=later.payload.signature`;

/** A stand-in for GitHub's image hosts: what it answers each address with, and what it was asked. */
function fakeHosts(answers) {
  const asked = [];
  const fetchImage = async (url, init) => {
    asked.push({ url, init });
    const answer = answers[url] ?? { status: 404 };
    const headers = { "content-type": answer.type ?? "image/png", ...(answer.location ? { location: answer.location } : {}) };
    return new Response(answer.body ?? null, { status: answer.status ?? 200, headers });
  };
  return { asked, fetchImage };
}

test("only GitHub's image hosts are read, and an upload is kept by its id, past its signature", async () => {
  forgetImages();
  assert.equal(imageKeyOf(SIGNED), `upload:${ID}`);
  assert.equal(imageKeyOf(SIGNED_AGAIN), `upload:${ID}`);
  assert.equal(imageKeyOf(PROXY), `proxy:${PROXY}`);
  assert.equal(imageKeyOf(SIGNED_THERE), `upload:${ID}`);
  assert.equal(imageKeyOf(PROXY_THERE), `proxy:${PROXY_THERE}`);
  for (const href of [
    "https://example.com/picture.png",
    "http://private-user-images.githubusercontent.com/42/x.png",
    "https://private-user-images.githubusercontent.com:8443/42/x.png",
    "https://user:pass@camo.githubusercontent.com/x",
    "https://camo.githubusercontent.com.example.com/x",
    "https://github.com/user-attachments/assets/" + ID,
    "https://acme.ghe.com/user-attachments/assets/" + ID,
    "https://objects-origin.acme.ghe.com.example.com/" + ID,
    "https://objects-origin.example.com/" + ID,
    "https://objects-origin.ghe.com/" + ID,
    "https://camo.ghe.com/x",
    "https://camo.acme.ghe.com:8443/x",
    "https://camo.example.com/x.acme.ghe.com/",
    "not a url",
  ]) {
    assert.equal(imageKeyOf(href), null, href);
    await assert.rejects(imageBytes(href, async () => assert.fail(`read ${href}`)), /GitHub の画像の URL ではありません/);
  }

  const hosts = fakeHosts({ [SIGNED]: { body: PNG } });
  assert.deepEqual(await imageBytes(SIGNED, hosts.fetchImage), PNG);
  // The signature has run out: the same upload under a new one is not read again.
  assert.deepEqual(await imageBytes(SIGNED_AGAIN, hosts.fetchImage), PNG);
  assert.equal(hosts.asked.length, 1);
  assert.equal(hosts.asked[0].init.redirect, "manual", "a redirect is not followed unseen");
  assert.equal(hosts.asked[0].init.credentials, "omit");
  assert.equal(JSON.stringify(hosts.asked[0].init.headers).includes("authorization"), false, "no token goes with it");
});

// An enterprise's host answers an upload with a redirect to GitHub's storage (acmestorage01, made up).
const STORED = `https://acmestorage01.blob.core.windows.net/user-assets/42%2F2400001-${ID}.png?sp=r&sig=0123`;

test("an upload on an enterprise's host is read from the storage its address leads to", async () => {
  forgetImages();
  const hosts = fakeHosts({ [SIGNED_THERE]: { status: 307, location: STORED }, [STORED]: { body: PNG } });
  assert.deepEqual(await imageBytes(SIGNED_THERE, hosts.fetchImage), PNG);
  assert.deepEqual(
    hosts.asked.map(({ url, init }) => [url, init.redirect, init.credentials]),
    [[SIGNED_THERE, "manual", "omit"], [STORED, "error", "omit"]],
  );
  assert.equal(JSON.stringify(hosts.asked.map(({ init }) => init.headers)).includes("authorization"), false, "no token goes with either");
  // Kept by the upload's id, past both signatures.
  assert.deepEqual(await imageBytes(SIGNED_THERE.replace("Signature=0123", "Signature=4567"), hosts.fetchImage), PNG);
  assert.equal(hosts.asked.length, 2);
});

test("no other redirect is followed", async () => {
  forgetImages();
  for (const [from, location] of [
    [SIGNED_THERE, STORED.replace(ID, OTHER)],
    [SIGNED_THERE, `https://acmestorage01.blob.core.windows.net/user-assets/other.png?id=${ID}`],
    [SIGNED_THERE, `https://example.com/${ID}.png`],
    [SIGNED_THERE, STORED.replace(".windows.net/", ".windows.net.example.com/")],
    [SIGNED_THERE, STORED.replace("https:", "http:")],
    [SIGNED_THERE, STORED.replace(".net/", ".net:8443/")],
    [SIGNED_THERE, STORED.replace("https://", "https://user:pass@")],
    [SIGNED_THERE, `/user-assets/${ID}.png`],
    [SIGNED_THERE, null],
    // Only an enterprise's uploads are kept there: github.com and the proxy answer with the image.
    [SIGNED, STORED],
    [PROXY_THERE, STORED],
  ]) {
    const hosts = fakeHosts({ [from]: { status: 302, location }, ...(location ? { [location]: { body: PNG } } : {}) });
    await assert.rejects(imageBytes(from, hosts.fetchImage), /転送先が、GitHub の保管場所ではありません/, `${from} to ${location}`);
    assert.deepEqual(hosts.asked.map(({ url }) => url), [from], `${location} is not read`);
  }
});

test("a read that fails says what went wrong", async () => {
  forgetImages();
  const failing = async () => {
    throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
  };
  await assert.rejects(imageBytes(PROXY, failing), /^Error: 画像を読めませんでした（unexpected redirect）。$/);
});

test("what is not an image, an expired signature, and too large an image are refused and not kept", async () => {
  forgetImages();
  const page = new TextEncoder().encode("<html>not an image</html>");
  const hosts = fakeHosts({
    [PROXY]: { body: page, type: "text/html" },
    [SIGNED]: { status: 404 },
  });
  await assert.rejects(imageBytes(PROXY, hosts.fetchImage), /^Error: 画像ではありませんでした/);
  // Even image bytes are not taken from a host that does not say they are an image.
  const unsaid = fakeHosts({ [PROXY]: { body: PNG, type: "text/html" } });
  await assert.rejects(imageBytes(PROXY, unsaid.fetchImage), /^Error: 画像ではありませんでした/);
  await assert.rejects(imageBytes(SIGNED, hosts.fetchImage), /署名が切れた/);
  const disguised = fakeHosts({ [PROXY]: { body: page, type: "image/png" } });
  await assert.rejects(imageBytes(PROXY, disguised.fetchImage), /画面に出せる形の画像ではありません/);
  const huge = fakeHosts({ [PROXY]: { body: new Uint8Array(21 * 1024 * 1024) } });
  await assert.rejects(imageBytes(PROXY, huge.fetchImage), /大きすぎます/);
  // Nothing was kept: a good read afterwards goes to the host.
  const good = fakeHosts({ [PROXY]: { body: PNG } });
  assert.deepEqual(await imageBytes(PROXY, good.fetchImage), PNG);
  assert.equal(good.asked.length, 1);
});

test("an image's type is told by how its bytes start", () => {
  assert.equal(imageTypeOf(PNG), "image/png");
  assert.equal(imageTypeOf(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(imageTypeOf(new TextEncoder().encode("GIF89a")), "image/gif");
  assert.equal(imageTypeOf(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(imageTypeOf(new TextEncoder().encode('<?xml version="1.0"?>\n<!-- badge --><svg xmlns="http://www.w3.org/2000/svg">')), "image/svg+xml");
  assert.equal(imageTypeOf(new TextEncoder().encode('﻿<svg width="1">')), "image/svg+xml");
  for (const text of ["<html><svg></svg></html>", "plain text", ""]) assert.equal(imageTypeOf(new TextEncoder().encode(text)), null, text);
});
