import { BlockList, isIP } from "node:net";

/**
 * Where the daemon may go to read a page for a card. A link in a chat can come from anything an
 * agent read, so a link must not make the daemon reach this machine or the networks it sits in:
 * the daemon's own port, a router, a cloud's metadata address, or a tailnet. The address checked is
 * the one the connection goes to, not the name in the link.
 */

/** Ranges a card never reads from. */
const BLOCKED = new BlockList();
const IPV4: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT, and Tailscale
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, and cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and broadcast
];
// IPv4-mapped addresses (::ffff:0:0/96) are refused by isPublicAddress itself: BlockList checks an
// IPv4 address against that range too, so the range here would refuse every IPv4 address.
const IPV6: [string, number][] = [
  ["::", 96], // unspecified, and the old IPv4-compatible addresses
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
];
for (const [network, prefix] of IPV4) BLOCKED.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of IPV6) BLOCKED.addSubnet(network, prefix, "ipv6");

/** Whether an address is out on the internet, where a card may read from. Anything else is refused. */
export function isPublicAddress(address: string): boolean {
  try {
    const family = isIP(address);
    if (family === 4) return !BLOCKED.check(address, "ipv4");
    if (family === 6) {
      const lower = address.toLowerCase();
      return !lower.includes("%") && !lower.startsWith("::ffff:") && !BLOCKED.check(lower, "ipv6");
    }
  } catch {
    // An address BlockList cannot read is not read from either.
  }
  return false;
}

/**
 * The address of a page a card may read, or null. Only `https:` on its own port, with no user name
 * or password in it, and not a name or address of this machine or its networks. A name is checked
 * again for the addresses it resolves to, when the connection is made.
 */
export function previewUrlOf(href: string): URL | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return null;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  // A name with no dot, such as `intranet`, is a name of the local network.
  if (host === "" || host === "localhost" || host.endsWith(".localhost") || (!host.includes(".") && isIP(host) === 0)) return null;
  if (isIP(host) !== 0 && !isPublicAddress(host)) return null;
  return url;
}
