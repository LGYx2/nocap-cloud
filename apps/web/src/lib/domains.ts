import type { Domain } from "@nocap/shared";

/** Endings such as .co.mz, where the name that people buy has three parts. */
const SECOND_LEVEL = new Set(["ac", "co", "com", "edu", "gov", "net", "org"]);

/** What goes in the "Name" field where the domain was bought: "app", or "@" for the domain itself. */
export function recordName(hostname: string): string {
  const parts = hostname.toLowerCase().split(".");
  const country = parts.at(-1)?.length === 2 && SECOND_LEVEL.has(parts.at(-2) ?? "");
  return parts.slice(0, country ? -3 : -2).join(".") || "@";
}

/** waiting: not pointing here yet. issuing: it points here, HTTPS is on its way. */
export function domainState(
  domain: Pick<Domain, "pointsHere" | "hasCertificate">,
): "waiting" | "issuing" | "live" {
  if (!domain.pointsHere) return "waiting";
  return domain.hasCertificate ? "live" : "issuing";
}
