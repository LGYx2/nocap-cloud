import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import type { ActivityCheck, ActivityEntry, ActivityPage as Page } from "@nocap/shared";
import { api } from "../api";
import { AlertIcon, CheckIcon, HistoryIcon } from "../components/icons";
import { Alert, Button, cn } from "../components/ui";
import { describeActivity } from "../lib/activity";
import { formatDate, timeAgo } from "../lib/format";
import { PageHeader } from "./AppShell";

function Entry({ entry }: { entry: ActivityEntry }) {
  const { text, warn } = describeActivity(entry);
  return (
    <li className="flex items-start gap-3 px-4 py-3 text-sm md:px-5">
      <span
        aria-hidden="true"
        className={cn(
          "mt-1.5 size-2 shrink-0 rounded-full",
          warn ? "bg-destructive" : "bg-muted-foreground/40",
        )}
      />
      <div className="min-w-0 flex-1">
        <p className={cn("break-words", warn && "font-medium")}>{text}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {entry.user ?? "Not signed in"}
          {entry.ip ? <span className="font-mono"> · {entry.ip}</span> : null}
        </p>
      </div>
      <time
        dateTime={entry.createdAt}
        title={`${formatDate(entry.createdAt)}, ${new Date(entry.createdAt).toLocaleTimeString()}`}
        className="shrink-0 text-xs text-muted-foreground"
      >
        {timeAgo(entry.createdAt)}
      </time>
    </li>
  );
}

export function ActivityPage() {
  const log = useInfiniteQuery({
    queryKey: ["activity"],
    queryFn: ({ pageParam }) =>
      api<Page>(`/api/activity${pageParam === null ? "" : `?before=${pageParam}`}`),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.next,
  });
  const check = useMutation({ mutationFn: () => api<ActivityCheck>("/api/activity/check") });
  const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];

  return (
    <>
      <PageHeader crumbs={[{ label: "Activity" }]} />
      <main className="mx-auto max-w-3xl px-4 py-6 md:px-8 md:py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold tracking-tight">Activity</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Sign-ins, changes and every time a secret was shown.
            </p>
          </div>
          <Button variant="outline" onClick={() => check.mutate()} disabled={check.isPending}>
            {check.isPending ? "Checking…" : "Check the log"}
          </Button>
        </div>

        {check.data?.ok ? (
          <p
            role="status"
            className="mt-5 flex items-start gap-2 rounded-xl border bg-card px-4 py-3 text-sm"
          >
            <CheckIcon className="mt-0.5 size-4 shrink-0" />
            {check.data.checked} entries checked. None were changed or removed.
          </p>
        ) : check.data ? (
          <div className="mt-5">
            <Alert>
              <span className="flex items-start gap-2">
                <AlertIcon className="mt-0.5 size-4 shrink-0" />
                {check.data.brokenAt === null
                  ? "Entries are missing from the log."
                  : `Entry ${check.data.brokenAt} was changed, or the one before it was removed.`}{" "}
                Someone edited the database directly.
              </span>
            </Alert>
          </div>
        ) : check.error ? (
          <div className="mt-5">
            <Alert>{check.error.message}</Alert>
          </div>
        ) : null}

        {log.error ? (
          <div className="mt-6">
            <Alert>{log.error.message}</Alert>
          </div>
        ) : log.isPending ? (
          <div className="mt-6 h-64 animate-pulse rounded-2xl bg-muted/50" />
        ) : entries.length === 0 ? (
          <div className="mt-6 flex flex-col items-center rounded-2xl border border-dashed px-6 py-12 text-center">
            <HistoryIcon className="size-5 text-muted-foreground" />
            <p className="mt-2 text-sm text-muted-foreground">Nothing has happened yet.</p>
          </div>
        ) : (
          <>
            <ul className="mt-6 divide-y overflow-hidden rounded-2xl border bg-card shadow-xs">
              {entries.map((entry) => (
                <Entry key={entry.id} entry={entry} />
              ))}
            </ul>
            {log.hasNextPage ? (
              <div className="mt-4 flex justify-center">
                <Button
                  variant="outline"
                  onClick={() => void log.fetchNextPage()}
                  disabled={log.isFetchingNextPage}
                >
                  {log.isFetchingNextPage ? "Loading…" : "Show older"}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </main>
    </>
  );
}
