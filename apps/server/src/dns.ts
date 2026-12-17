// Looks up where a domain points, to say if it already comes to this server.
import { Resolver } from "node:dns/promises";
import { BlockList, isIPv6 } from "node:net";

export interface Lookup {
  v4: string[];
  v6: string[];
}
/** Null when no DNS server answered, which says nothing about the domain. */
export type ReadDns = (hostname: string) => Promise<Lookup | null>;

export const readDns: ReadDns = async (hostname) => {
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  const ask = (records: Promise<string[]>) =>
    records.catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOTFOUND" || err.code === "ENODATA") return [];
      return null;
    });
  const [v4, v6] = await Promise.all([
    ask(resolver.resolve4(hostname)),
    ask(resolver.resolve6(hostname)),
  ]);
  return v4 && { v4, v6: v6 ?? [] };
};

// https://www.cloudflare.com/ips-v4
const CLOUDFLARE = new BlockList();
for (const range of [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
]) {
  const [address = "", bits] = range.split("/");
  CLOUDFLARE.addSubnet(address, Number(bits));
}

export interface Pointing {
  here: boolean;
  /** The other address it points to, or null when it has no record or points here. */
  elsewhere: string | null;
  /** An IPv6 address next to the right IPv4 one. Visitors and Let's Encrypt prefer it. */
  ipv6: string | null;
}

/**
 * Does the domain come to this server? Behind Cloudflare's proxy the real address is hidden, so
 * that counts as yes: the certificate check says if it works.
 */
export function pointing({ v4, v6 }: Lookup, serverIp: string | null): Pointing {
  if (serverIp && isIPv6(serverIp)) {
    const here = v6.includes(serverIp);
    return { here, elsewhere: here ? null : (v6[0] ?? v4[0] ?? null), ipv6: null };
  }
  const proxied = v4.length > 0 && v4.every((address) => CLOUDFLARE.check(address));
  // Every address must be this server's: with two, some visitors would still go to the old host.
  const here =
    proxied || (serverIp ? v4.length > 0 && v4.every((a) => a === serverIp) : v4.length > 0);
  return {
    here,
    elsewhere: here ? null : (v4.find((a) => a !== serverIp) ?? v6[0] ?? null),
    ipv6: here && !proxied ? (v6[0] ?? null) : null,
  };
}
