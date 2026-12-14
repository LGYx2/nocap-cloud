import { useQuery } from "@tanstack/react-query";
import { settingsQuery } from "../queries";
import { AlertIcon, ExternalLinkIcon, RocketIcon } from "./icons";
import { CopyButton } from "./panel";
import { cn } from "./ui";

const COMMAND = "sudo nocap update";

/** Says that a newer version exists. The server installs it, not the panel. */
export function UpdateNotice({ className }: { className?: string }) {
  const { data: settings } = useQuery({ ...settingsQuery, staleTime: 60 * 60 * 1000 });
  const update = settings?.update;
  if (!update) return null;
  const Icon = update.security ? AlertIcon : RocketIcon;
  return (
    <section
      aria-label="New version"
      className={cn(
        "flex flex-col gap-3 rounded-2xl border bg-card px-5 py-4 shadow-xs sm:flex-row sm:items-center",
        update.security && "border-destructive/40",
        className,
      )}
    >
      <Icon
        className={cn(
          "size-4 shrink-0 max-sm:hidden",
          update.security ? "text-destructive" : "text-muted-foreground",
        )}
      />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">
          {update.security
            ? `Security update: ${update.version}. Install it soon.`
            : `Nocap Cloud ${update.version} is out`}
        </p>
        <p className="mt-0.5 text-muted-foreground">
          Run <code className="font-mono text-xs text-foreground">{COMMAND}</code> on the server. It
          makes a backup first.{" "}
          <a
            href={update.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-foreground underline"
          >
            What changed
            <ExternalLinkIcon className="size-3" />
          </a>
        </p>
      </div>
      <CopyButton value={COMMAND} label="Copy command" />
    </section>
  );
}
