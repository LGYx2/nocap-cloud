import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps, ComponentType } from "react";
import type { PanelSettings } from "@nocap/shared";
import { type FormEvent, useEffect, useState } from "react";
import { api, ApiRequestError } from "../api";
import {
  AlertIcon,
  CheckIcon,
  ChevronRightIcon,
  DatabaseIcon,
  GitBranchIcon,
  HistoryIcon,
  ShieldIcon,
} from "../components/icons";
import { Alert, Button, cn, Field } from "../components/ui";
import { meQuery, queryClient, settingsQuery } from "../queries";
import { UpdateNotice } from "../components/update-notice";
import { Page, ThemeSwitch } from "./AppShell";

function Row({ label, value, good }: { label: string; value: string; good?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "flex items-center gap-1.5 font-medium",
          good === false && "text-destructive",
        )}
      >
        {good === true ? <CheckIcon className="size-3.5" /> : null}
        {good === false ? <AlertIcon className="size-3.5" /> : null}
        {value}
      </dd>
    </div>
  );
}

/** A card that leads to another page. */
function PageLink({
  to,
  icon: Icon,
  title,
  text,
  className,
}: {
  to: ComponentProps<typeof Link>["to"];
  icon: ComponentType<{ className?: string }>;
  title: string;
  text: string;
  className?: string;
}) {
  return (
    <Link
      to={to}
      className={cn(
        "flex items-center gap-4 rounded-2xl border bg-card px-5 py-4 transition-colors hover:border-foreground/30",
        className,
      )}
    >
      <Icon className="size-[18px] shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-[13px] text-muted-foreground">{text}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

export function SettingsPage() {
  const { data: settings, error } = useQuery(settingsQuery);
  const { data: user } = useQuery(meQuery);
  const [panelUrl, setPanelUrl] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings) setPanelUrl(settings.panelUrl ?? "");
  }, [settings]);

  const save = useMutation({
    mutationFn: () =>
      api<{ settings: PanelSettings }>("/api/settings", { method: "PATCH", body: { panelUrl } }),
    onSuccess: ({ settings: next }) => {
      queryClient.setQueryData(settingsQuery.queryKey, next);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  const fieldError = save.error instanceof ApiRequestError ? save.error.fields.panelUrl : undefined;

  return (
    <Page
      narrow
      crumbs={[{ label: "Settings" }]}
      title="Settings"
      description="How this Nocap Cloud install is set up."
    >
      <div className="space-y-5">
        {error ? <Alert>{error.message}</Alert> : null}
        <UpdateNotice />

        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border bg-card p-5">
          <div>
            <h2 className="text-sm font-semibold">Theme</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Follows this device until you pick one.
            </p>
          </div>
          <ThemeSwitch labels />
        </section>

        <nav aria-label="More settings" className="space-y-5">
          <PageLink
            to="/security"
            icon={ShieldIcon}
            title="Security"
            text="How you sign in, and who can reach this panel"
          />
          <PageLink
            to="/activity"
            icon={HistoryIcon}
            title="Activity"
            text="Sign-ins, changes and every time a secret was shown"
          />
          <PageLink
            to="/databases"
            icon={DatabaseIcon}
            title="Databases"
            text="Every database on this server"
            className="md:hidden"
          />
          <PageLink
            to="/git"
            icon={GitBranchIcon}
            title="Git providers"
            text="GitHub and GitLab accounts"
            className="md:hidden"
          />
        </nav>

        <form onSubmit={submit} className="overflow-hidden rounded-2xl border bg-card">
          <div className="p-5">
            <h2 className="text-sm font-semibold">Panel address</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              The public address of this panel. GitHub and GitLab send push webhooks here, and
              deploy hook URLs start with it.
            </p>
            <div className="mt-4">
              <Field
                label="Address"
                placeholder={window.location.origin}
                value={panelUrl}
                onChange={(e) => setPanelUrl(e.target.value)}
                error={fieldError}
                spellCheck={false}
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-3 border-t bg-muted/40 px-5 py-3">
            {save.error && !fieldError ? (
              <span className="mr-auto text-sm text-destructive">{save.error.message}</span>
            ) : null}
            {saved ? (
              <span className="mr-auto inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                <CheckIcon className="size-3.5" />
                Saved
              </span>
            ) : null}
            <Button
              type="button"
              variant="outline"
              onClick={() => setPanelUrl(window.location.origin)}
            >
              Use this address
            </Button>
            <Button type="submit" disabled={save.isPending}>
              Save
            </Button>
          </div>
        </form>

        <section className="rounded-2xl border bg-card p-5">
          <h2 className="text-sm font-semibold">This install</h2>
          <dl className="mt-2 divide-y">
            <Row label="Version" value={settings?.version ?? "…"} />
            <Row
              label="Master key (NOCAP_SECRET)"
              value={settings?.secretConfigured ? "Set" : "Missing: secrets cannot be stored"}
              good={settings ? settings.secretConfigured : undefined}
            />
            <Row label="Docker network" value={settings?.dockerNetwork ?? "…"} />
            <Row label="Signed in as" value={user ? `${user.name} (${user.email})` : "…"} />
          </dl>
        </section>
      </div>
    </Page>
  );
}
