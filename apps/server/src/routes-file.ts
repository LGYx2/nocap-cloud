// The routes of every app, as a file that Traefik watches. A change to a domain applies within a
// moment, without a new deployment, and visitors move to a new version only once it is up.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { short } from "./runtime";

export interface RoutedDomain {
  id: string;
  applicationId: string;
  hostname: string;
  /** The domain visitors are sent on to, or null when this one opens the app. */
  redirectTo: string | null;
  /** The domain has pointed here, so Let's Encrypt can reach it. */
  certificate: boolean;
}

/** The container that serves an app. */
export interface Target {
  container: string;
  port: number;
}

/**
 * Traefik asks for a missing certificate only when its settings change, so a new `attempt` makes
 * it try again. Every domain has a router of its own: one certificate that covered them all would
 * fail for all when one of them does not point here.
 */
export function traefikRoutes(
  domains: RoutedDomain[],
  targets: Map<string, Target>,
  attempt: number,
): object {
  const routers: Record<string, object> = {};
  const services: Record<string, object> = {};
  const middlewares: Record<string, object> = {
    // Used by no router. Traefik ignores an empty file, and would keep the last domain alive.
    "nocap-attempt": { headers: { customResponseHeaders: { "x-attempt": String(attempt) } } },
  };
  for (const domain of domains) {
    const target = targets.get(domain.applicationId);
    if (!target) continue;
    const service = `nocap-${short(domain.applicationId)}`;
    services[service] = {
      loadBalancer: { servers: [{ url: `http://${target.container}:${target.port}` }] },
    };
    const name = `${service}-${short(domain.id)}`;
    const router = {
      rule: `Host(\`${domain.hostname}\`)`,
      entryPoints: ["websecure"],
      service,
      // Without a resolver Traefik answers with its own certificate until the domain points here.
      tls: domain.certificate ? { certResolver: "letsencrypt" } : {},
    };
    if (domain.redirectTo) {
      middlewares[name] = {
        redirectRegex: {
          regex: "^https?://[^/]+(.*)$",
          replacement: `https://${domain.redirectTo}\${1}`,
          permanent: true,
        },
      };
      // Another name, so a redirect does not count as a visit to the app.
      routers[`${name}-redirect`] = { ...router, middlewares: [name] };
    } else {
      routers[name] = router;
    }
  }
  return {
    http: {
      middlewares,
      // Traefik refuses these two when they are there but empty.
      ...(Object.keys(routers).length > 0 ? { routers, services } : {}),
    },
  };
}

/** Writes the file in one step, so Traefik never reads half of it. JSON is also valid YAML. */
export async function writeRoutes(folder: string, routes: object): Promise<void> {
  await mkdir(folder, { recursive: true });
  // Traefik only reads files that end in .yml, so it leaves this one alone.
  const draft = join(folder, "apps.draft");
  await writeFile(draft, JSON.stringify(routes, null, 2), { mode: 0o644 });
  await rename(draft, join(folder, "apps.yml"));
}
