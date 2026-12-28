// The Traffic page of the demo. Part of the demo's fake API, see demo.ts.
import type { MonitorRange, TrafficReport } from "@nocap/shared";
import type { DemoState } from "./demo";

const SLOTS: Record<MonitorRange, { step: number; count: number }> = {
  "1h": { step: 60_000, count: 60 },
  "24h": { step: 900_000, count: 96 },
  "7d": { step: 7_200_000, count: 84 },
};

type Sample = {
  /** Requests a minute, time of the slowest 5% and percent of errors. */
  usual: [number, number, number];
  addresses: Array<[path: string, requests: number, slowest: number, errors: number]>;
  pages?: Array<[path: string, views: number]>;
  sources?: Array<[name: string, views: number]>;
};

/** By the name of the sample apps. Apps you add yourself have no visitors. */
const SAMPLES: Record<string, Sample> = {
  "API server": {
    usual: [212, 148, 0.3],
    addresses: [
      ["/v1/reports", 1204, 866, 0],
      ["/v1/invoices/:id", 8420, 96, 0.6],
      ["/v1/customers", 52_077, 41, 0],
    ],
  },
  "Webhook worker": { usual: [38, 64, 0], addresses: [["/hooks/payments", 3918, 64, 0.9]] },
  Dashboards: {
    usual: [9, 390, 0],
    addresses: [["/d/:id/overview", 960, 412, 0]],
    pages: [["/", 182]],
    sources: [["", 182]],
  },
  Ingest: { usual: [164, 52, 0.4], addresses: [["/events", 236_110, 52, 0.4]] },
  "Docs site": {
    usual: [33, 14, 0],
    addresses: [
      ["/guides/setup", 2933, 18, 0],
      ["/", 9412, 12, 0],
    ],
    pages: [
      ["/", 5204],
      ["/guides/setup", 2105],
      ["/changelog", 611],
    ],
    sources: [
      ["", 3961],
      ["google.com", 2870],
      ["github.com", 902],
      ["news.ycombinator.com", 187],
    ],
  },
};

export function trafficReport(
  state: DemoState,
  query: URLSearchParams,
  now: number,
): TrafficReport {
  const range = (["24h", "7d"] as const).find((r) => r === query.get("range")) ?? "1h";
  const { step, count } = SLOTS[range];
  const project = query.get("project");
  const only = query.get("app");
  const apps = state.apps.filter((a) => !project || a.projectId === project);
  const live = apps.flatMap((app) => {
    const sample = SAMPLES[app.name];
    if (!sample || app.status !== "running" || (only && app.id !== only)) return [];
    const host = state.domains.find((d) => d.applicationId === app.id)?.hostname;
    return [{ app, sample, host }];
  });
  const end = Math.floor(now / step) * step;
  const points = Array.from({ length: count }, (_, i) => {
    const t = end - (count - i) * step;
    let requests = 0;
    let errors = 0;
    let slowest: number | null = null;
    live.forEach(({ sample: { usual } }, n) => {
      const wave = Math.sin(t / (step * 9) + n) * 0.12 + Math.sin(t / (step * 2.3) + n * 2) * 0.05;
      const here = usual[0] * (1 + wave);
      requests += here;
      errors += here * usual[2] * (1 + Math.sin(t / (step * 5) + n) * 0.5);
      slowest = Math.max(slowest ?? 0, usual[1] * (1 + wave * 0.8));
    });
    return { t, requests, slowest, errors: requests ? errors / requests : 0 };
  });
  const average = (key: "requests" | "errors") =>
    points.reduce((sum, p) => sum + p[key], 0) / count;
  const rank = (key: "pages" | "sources") => {
    const sums = new Map<string, number>();
    for (const { sample, host } of live) {
      if (!host) continue;
      for (const [name, views] of sample[key] ?? []) {
        const full = key === "pages" ? host + name : name;
        sums.set(full, (sums.get(full) ?? 0) + views);
      }
    }
    return [...sums]
      .map(([name, views]) => ({ name, views }))
      .sort((a, b) => b.views - a.views)
      .slice(0, 5);
  };
  return {
    range,
    apps: apps.map(({ id, name, projectId }) => ({ id, name, projectId })),
    points,
    requests: average("requests"),
    slowest: live.length ? Math.round(Math.max(...live.map((l) => l.sample.usual[1]))) : null,
    errors: average("errors"),
    addresses: live
      .flatMap(({ app, sample }) =>
        sample.addresses.map(([path, requests, slowest, errors]) => ({
          ...{ path, app: app.name, requests, slowest, errors },
        })),
      )
      .sort((a, b) => b.slowest - a.slowest),
    pages: rank("pages"),
    sources: rank("sources"),
  };
}
