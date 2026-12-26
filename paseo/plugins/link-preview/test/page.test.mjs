// What a card shows of any page, from the head of its HTML, and which links get a card at all.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkKindOf } from "../shared/links.ts";
import { charsetOf, decodeEntities, htmlOf, pageMetaOf } from "../shared/page.ts";

test("the title, description and site name come from Open Graph first, then the plain tags", () => {
  const html = `<!doctype html><html><head>
    <meta charset="utf-8">
    <title>Plain title</title>
    <meta name="description" content="Plain description">
    <meta property="og:title" content="Rich &amp; &quot;quoted&quot; title">
    <meta content="Rich description&#33;" property="og:description" />
    <meta property='og:site_name' content='Example Site'>
  </head><body><meta property="og:title" content="not in the head"></body></html>`;
  assert.deepEqual(pageMetaOf(html), { title: 'Rich & "quoted" title', description: "Rich description!", siteName: "Example Site" });
  assert.deepEqual(pageMetaOf("<html><head><title>\n  Only   a\n title </title></head></html>"), { title: "Only a title", description: null, siteName: null });
  assert.deepEqual(pageMetaOf("<html><body>no head at all</body></html>"), { title: null, description: null, siteName: null });
});

test("long text is cut, and character references are decoded", () => {
  const meta = pageMetaOf(`<head><title>${"長い".repeat(200)}</title></head>`);
  assert.equal(meta.title.length, 200);
  assert.ok(meta.title.endsWith("…"));
  assert.equal(decodeEntities("&lt;b&gt; &#x1F600; &#12354; &unknown; &amp;amp;"), "<b> 😀 あ &unknown; &amp;");
});

test("a page is read in the character set it says it uses", () => {
  assert.equal(charsetOf("text/html; charset=Shift_JIS", ""), "shift_jis");
  assert.equal(charsetOf("text/html", '<meta http-equiv="Content-Type" content="text/html; charset=EUC-JP">'), "euc-jp");
  assert.equal(charsetOf("text/html", "<meta charset='windows-1252'>"), "windows-1252");
  assert.equal(charsetOf("text/html", "<title>x</title>"), "utf-8");
  // 「あいう」 in Shift_JIS.
  const sjis = Uint8Array.from([0x3c, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x3e, 0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4, 0x3c, 0x2f, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x3e]);
  assert.equal(pageMetaOf(htmlOf(sjis, "text/html; charset=Shift_JIS")).title, "あいう");
  assert.equal(pageMetaOf(htmlOf(new TextEncoder().encode("<title>ok</title>"), "text/html; charset=no-such-set")).title, "ok");
});

test("cards are for https links, not the app's own, not GitHub pull requests and issues, and not links that may do something", () => {
  const app = "https://app.paseo.example";
  assert.deepEqual(linkKindOf("https://zenn.dev/articles/abc", app), { kind: "page" });
  assert.deepEqual(linkKindOf("https://github.com/getpaseo/paseo", app), { kind: "page" });
  assert.deepEqual(linkKindOf("https://paseo.sh/docs/plugins/reference#agent-chat", app), { kind: "docs" });
  assert.deepEqual(linkKindOf("https://paseo.sh/docs", app), { kind: "docs" });
  assert.deepEqual(linkKindOf("https://paseo.sh/codex", app), { kind: "page" });
  for (const href of ["http://example.com/", "file:///tmp/x", "mailto:someone@example.com", `${app}/settings`, "https://github.com/o/r/pull/1", "https://github.com/o/r/issues/2#issuecomment-3", "not a url"]) {
    assert.equal(linkKindOf(href, app), null, href);
  }
  // An enterprise's own GitHub: pr-review shows its pull requests and issues, and no page is read as others are.
  for (const path of ["o/r/pull/1", "o/r/pull/1/files?w=1#diff", "o/r/issues/2", "o/r/releases", "login/oauth/authorize?code=1", ""]) {
    assert.equal(linkKindOf(`https://acme.ghe.com/${path}`, app), null, path);
  }
  assert.equal(linkKindOf("https://Acme.GHE.com/o/r/pull/1", app), null);
  for (const [path, code] of Object.entries({ "o/r": false, "o/r/commit/abc1234": false, "o/r/tree/main/src": false, "o/r/blob/main/README.md#use": false, "o/r/blob/main/README.md#L3": true, "o/r/blob/main/a.ts": true, "o/r/actions/runs/1": false, "o/r/discussions/1": false })) {
    assert.deepEqual(linkKindOf(`https://Acme.GHE.com/${path}`, app), { kind: "github", code }, path);
  }
  for (const href of ["https://ghe.com/", "https://acme-ghe.com/o/r/pull/1", "https://acme.ghe.com.example.com/o/r/pull/1", "https://example.com/acme.ghe.com"]) {
    assert.deepEqual(linkKindOf(href, app), { kind: "page" }, href);
  }
  for (const href of [
    "https://example.com/login?token=abc",
    "https://example.com/callback?code=xyz&state=1",
    "https://bucket.example.com/file?X-Amz-Signature=abc",
    "https://news.example.com/unsubscribe/123",
    "https://example.com/account/reset-password",
    "https://example.com/email/verify?id=1",
    "https://example.com/logout",
  ]) {
    assert.deepEqual(linkKindOf(href, app), { kind: "risky", host: new URL(href).hostname }, href);
  }
});
