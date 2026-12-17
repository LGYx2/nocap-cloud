import { Link } from "@tanstack/react-router";
import { filterClass } from "./ui";

/** The pages of Monitoring. They keep the project you are looking at. */
export function MonitoringTabs({ project }: { project?: string }) {
  return (
    <nav aria-label="Monitoring" className="mb-5 flex flex-wrap gap-2">
      {(
        [
          ["/monitoring", "Overview"],
          ["/monitoring/traffic", "Traffic"],
          ["/monitoring/uptime", "Uptime"],
          ["/monitoring/logs", "Logs"],
          ["/monitoring/alerts", "Alerts"],
        ] as const
      ).map(([to, label]) => (
        <Link
          key={to}
          to={to}
          search={{ project }}
          activeOptions={{ exact: true, includeSearch: false }}
          className="inline-flex items-center"
          activeProps={{ className: filterClass(true) }}
          inactiveProps={{ className: filterClass(false) }}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
