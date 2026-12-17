// Private mode: only addresses on a list can use the panel. Webhooks stay open, because GitHub,
// GitLab and CI jobs call them from their own addresses and every call is checked against a secret.
import { BlockList, isIP } from "node:net";
import { eq } from "drizzle-orm";
import { settings, type Database } from "@nocap/db";

export const ALLOWED_KEY = "allowed_addresses";

const family = (ip: string) => (isIP(ip) === 6 ? "ipv6" : "ipv4");
/** "::ffff:10.0.0.1" is how a dual-stack socket writes the IPv4 address 10.0.0.1. */
export const plainIp = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/i, "");

export function addressList(allowed: string[]): BlockList {
  const list = new BlockList();
  for (const entry of allowed) {
    const [ip = "", bits] = entry.split("/");
    if (bits === undefined) list.addAddress(ip, family(ip));
    else list.addSubnet(ip, Number(bits), family(ip));
  }
  return list;
}

export const contains = (list: BlockList, ip: string) =>
  isIP(plainIp(ip)) !== 0 && list.check(plainIp(ip), family(plainIp(ip)));

export class AccessList {
  /** Read again after a while, because the reset command changes it from another process. */
  private cache: { allowed: string[]; list: BlockList; expires: number } | null = null;

  constructor(private readonly db: Database) {}

  private async load() {
    if (this.cache && this.cache.expires > Date.now()) return this.cache;
    const [row] = await this.db.select().from(settings).where(eq(settings.key, ALLOWED_KEY));
    const allowed = Array.isArray(row?.value) ? (row.value as string[]) : [];
    const loaded = { allowed, list: addressList(allowed), expires: Date.now() + 15_000 };
    this.cache = loaded;
    return loaded;
  }

  async allowed(): Promise<string[]> {
    return (await this.load()).allowed;
  }

  async permits(ip: string): Promise<boolean> {
    const { allowed, list } = await this.load();
    return allowed.length === 0 || contains(list, ip);
  }

  async save(allowed: string[]): Promise<void> {
    if (allowed.length === 0) await this.db.delete(settings).where(eq(settings.key, ALLOWED_KEY));
    else {
      await this.db
        .insert(settings)
        .values({ key: ALLOWED_KEY, value: allowed })
        .onConflictDoUpdate({ target: settings.key, set: { value: allowed } });
    }
    this.cache = null;
  }
}
