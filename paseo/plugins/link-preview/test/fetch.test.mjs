// Reading a page through the guards, from a server on this machine that stands in for the internet.
// The server is plain HTTP on 127.0.0.1, so the tests swap in what they need of the network; what
// they check is the reading: redirects, sizes, types and the address check at connection time.
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { PreviewError, readPage } from "../server/fetch.ts";

let server;
let port;
const hits = [];

before(async () => {
  server = createServer((request, response) => {
    hits.push(`${request.headers.host} ${request.url}`);
    const route = request.url;
    if (route === "/ok") return response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<html><head><title>OK</title></head><body>never read</body></html>");
    if (route === "/moved") return response.writeHead(301, { location: "/ok" }).end();
    if (route === "/to-inside") return response.writeHead(302, { location: `http://inside.test:${port}/ok` }).end();
    if (route === "/to-elsewhere") return response.writeHead(302, { location: `http://elsewhere.test:${port}/ok` }).end();
    if (route === "/to-secret-port") return response.writeHead(302, { location: "http://public.test:6767/ok" }).end();
    if (route === "/loop") return response.writeHead(302, { location: "/loop" }).end();
    if (route === "/big") {
      response.writeHead(200, { "content-type": "text/html" });
      response.write("<html><head>");
      response.end("x".repeat(300_000));
      return undefined;
    }
    // A body that never ends: only a read that stops at its limit gets anywhere.
    if (route === "/endless") {
      response.writeHead(200, { "content-type": "text/html" });
      response.write("<html><head>");
      const timer = setInterval(() => response.write("y".repeat(16 * 1024)), 5);
      response.on("close", () => clearInterval(timer));
      return undefined;
    }
    if (route === "/json") return response.writeHead(200, { "content-type": "application/json" }).end("{}");
    if (route === "/gone") return response.writeHead(404, { "content-type": "text/html" }).end("<title>Not found</title>");
    response.writeHead(500).end();
    return undefined;
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
});
after(() => server.close());

/** Names this test serves: public.test and elsewhere.test are "out there"; inside.test is this machine. */
const NAMES = { "public.test": "127.0.0.1", "elsewhere.test": "127.0.0.1", "inside.test": "127.0.0.2" };
const deps = {
  resolve: async (hostname) => (NAMES[hostname] ? [{ address: NAMES[hostname], family: 4 }] : []),
  // 127.0.0.1 is the stand-in for the internet; any other address counts as this machine's.
  allowed: (address) => address === "127.0.0.1",
  request: httpRequest,
  // As the real check, but for plain HTTP on the test server's port.
  checkUrl: (href) => {
    const url = new URL(href);
    return url.protocol === "http:" && url.port === String(port) && !url.username ? url : null;
  },
};
const HTML = { accept: "text/html", types: [/^text\/html/i], maxBytes: 64 * 1024, timeoutMs: 3_000, stopAt: "</head>" };
const url = (path, host = "public.test") => `http://${host}:${port}${path}`;
const text = (fetched) => new TextDecoder().decode(fetched.body);

test("a page is read up to the end of its head, and a redirect is followed", async () => {
  const page = await readPage(url("/ok"), HTML, deps);
  assert.equal(page.url, url("/ok"));
  assert.match(text(page), /<title>OK<\/title><\/head>/);
  assert.doesNotMatch(text(page), /never read/);
  assert.equal((await readPage(url("/moved"), HTML, deps)).url, url("/ok"));
  // Another host that resolves out there is fine.
  assert.equal((await readPage(url("/to-elsewhere"), HTML, deps)).url, url("/ok", "elsewhere.test"));
});

test("a name that resolves to this machine is not connected to, also when a redirect leads there", async () => {
  const before = hits.length;
  await assert.rejects(readPage(url("/ok", "inside.test"), HTML, deps), (error) => error instanceof PreviewError && /アドレスなので/.test(error.message));
  await assert.rejects(readPage(url("/to-inside"), HTML, deps), (error) => error instanceof PreviewError && /アドレスなので/.test(error.message));
  assert.deepEqual(
    hits.slice(before).filter((hit) => hit.startsWith("inside.test")),
    [],
    "nothing reached inside.test",
  );
  await assert.rejects(readPage(url("/ok", "nowhere.test"), HTML, deps), PreviewError);
});

test("a redirect to an address the check refuses is not followed", async () => {
  await assert.rejects(readPage(url("/to-secret-port"), HTML, deps), (error) => error instanceof PreviewError && /読みに行きません/.test(error.message));
});

test("a redirect loop ends", async () => {
  await assert.rejects(readPage(url("/loop"), HTML, deps), (error) => error instanceof PreviewError && /転送が多すぎる/.test(error.message));
});

test("a body is cut at the limit, and only the types asked for are taken", async () => {
  const big = await readPage(url("/big"), HTML, deps);
  assert.equal(big.body.length, HTML.maxBytes);
  const started = Date.now();
  const endless = await readPage(url("/endless"), HTML, deps);
  assert.equal(endless.body.length, HTML.maxBytes);
  assert.ok(Date.now() - started < HTML.timeoutMs, "the read stopped at the limit, not at the time limit");
  await assert.rejects(readPage(url("/json"), HTML, deps), (error) => error instanceof PreviewError && /形のページではありません/.test(error.message));
  await assert.rejects(readPage(url("/gone"), HTML, deps), (error) => error instanceof PreviewError && /見つかりませんでした/.test(error.message));
});
