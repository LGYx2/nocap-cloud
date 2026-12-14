/** Pages of one project, as listed in its sidebar. */
export type ProjectSection =
  "services" | "deployments" | "domains" | "databases" | "monitoring" | "variables" | "settings";

const MONITORING_PAGES = [
  "/monitoring",
  "/monitoring/traffic",
  "/monitoring/uptime",
  "/monitoring/logs",
  "/monitoring/alerts",
] as const;

/** Monitoring has pages of its own, and switching project stays on the same one. */
export const monitoringPage = (path: string) => MONITORING_PAGES.find((page) => page === path);

/** Which item of the project's menu an address belongs to. */
export function projectSection(path: string): ProjectSection {
  if (path.startsWith("/deployments")) return "deployments";
  if (path.startsWith("/databases")) return "databases";
  if (path.startsWith("/monitoring")) return "monitoring";
  if (/^\/projects\/[^/]+\/domains/.test(path)) return "domains";
  if (/^\/projects\/[^/]+\/variables/.test(path)) return "variables";
  if (/^\/projects\/[^/]+\/settings/.test(path)) return "settings";
  return "services";
}

/** Which item of the main menu an address belongs to. */
export function mainSection(path: string): string {
  if (path === "/security" || path === "/activity") return "/settings";
  return `/${path.split("/")[1] ?? ""}`;
}
