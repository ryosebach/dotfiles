// Where the daemon may go to read a page for a card: never this machine or the networks it is in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicAddress, previewUrlOf } from "../server/guard.ts";

test("addresses of this machine and its networks are refused; addresses out on the internet are not", () => {
  for (const address of [
    "127.0.0.1",
    "127.10.0.5",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.10",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.254",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:8.8.8.8",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%en0",
    "ff02::1",
    "64:ff9b::7f00:1",
    "not an address",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700::6810:84e5", "2001:4860:4860::8888"]) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test("only https on its own port, with no user name, and no name or address of this machine is read", () => {
  for (const href of [
    "http://example.com/",
    "https://example.com:8443/",
    "https://user:secret@example.com/",
    "https://user@example.com/",
    "https://:secret@example.com/",
    "https://localhost/",
    "https://app.localhost/",
    "https://intranet/",
    "https://127.0.0.1/",
    "https://2130706433/",
    "https://0x7f000001/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://169.254.169.254/latest/meta-data/",
    "https://100.64.0.1/",
    "https://192.168.0.1/admin",
    "file:///etc/passwd",
    "ftp://example.com/",
    "not a url",
  ]) {
    assert.equal(previewUrlOf(href), null, href);
  }
  for (const href of ["https://example.com/", "https://example.com:443/page?x=1#top", "https://8.8.8.8/", "https://zenn.dev/articles/abc"]) {
    assert.ok(previewUrlOf(href), href);
  }
});
