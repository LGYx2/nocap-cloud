import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Application, AppVar } from "@nocap/shared";
import { isPublicVariable } from "@nocap/shared/constants";
import { type ReactNode, useState } from "react";
import {
  DatabaseIcon,
  DownloadIcon,
  EyeIcon,
  KeyIcon,
  PlusIcon,
  TrashIcon,
} from "../components/icons";
import { ImportVariables } from "../components/import-variables";
import { Panel } from "../components/panel";
import { Alert, Button } from "../components/ui";
import {
  NameInput,
  SaveVariables,
  ShowValues,
  useVariables,
  ValueInput,
} from "../components/variables";
import { envQuery, queryClient } from "../queries";

const rowClass = "flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 last:pb-0";
const setBy =
  "flex h-9 min-w-0 flex-[2_1_11rem] items-center gap-2 rounded-lg border border-dashed border-input px-3 text-sm";

export function EnvironmentTab({ app, onDeploy }: { app: Application; onDeploy: () => void }) {
  const { data, isPending, error } = useQuery(envQuery(app.id));
  // A first deploy is a step of its own, and a running one has to finish first.
  const redeploys = Boolean(app.lastDeployment) && app.status !== "building";
  const form = useVariables<{ vars: AppVar[] }>(
    `/api/applications/${app.id}/env`,
    data?.vars,
    ({ vars }) => {
      queryClient.setQueryData(envQuery(app.id).queryKey, (old) => ({
        linked: old?.linked ?? [],
        shared: old?.shared ?? [],
        vars,
      }));
      if (redeploys) onDeploy();
    },
  );
  const [importing, setImporting] = useState(false);
  const linked = data?.linked ?? [];
  // A name set here, or by a linked database, wins over the shared one.
  const shared = (data?.shared ?? []).filter(
    (key) => !form.rows.some((r) => r.key === key) && !linked.some((l) => l.variable === key),
  );
  const builds = app.source === "git";

  if (error) return <Alert>{error.message}</Alert>;

  const check = (label: string, checked: boolean, change?: (on: boolean) => void) => (
    <label className="inline-flex min-h-9 items-center gap-1.5 text-sm">
      <input
        type="checkbox"
        checked={checked}
        disabled={!change}
        onChange={(event) => change?.(event.target.checked)}
        className="size-4 accent-foreground"
      />
      {label}
    </label>
  );
  const given = (key: string, from: ReactNode) => (
    <li key={key} className={rowClass}>
      <code className="min-w-0 flex-[2_1_11rem] text-xs break-all">{key}</code>
      {from}
      {builds ? (
        <div className="flex items-center gap-3 max-sm:basis-full">
          {check("Build", isPublicVariable(key) && shared.includes(key))}
          {check("Running app", true)}
          <span className="w-12" />
        </div>
      ) : (
        <span className="w-12" />
      )}
    </li>
  );

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
      <Panel
        title="Environment variables"
        description={
          builds
            ? "Choose where each one is available. Values are encrypted on the server."
            : "Given to the app when it starts. Values are encrypted on the server."
        }
        actions={
          <>
            <ShowValues form={form} />
            <Button variant="outline" onClick={() => setImporting(true)}>
              <DownloadIcon />
              Import
            </Button>
            <Button variant="outline" onClick={form.add}>
              <PlusIcon />
              Add variable
            </Button>
          </>
        }
        footer={
          <SaveVariables
            form={form}
            saved={app.lastDeployment ? "Saved. Applies on the next deploy." : "Saved."}
            action={redeploys ? "Save and redeploy" : "Save"}
          />
        }
      >
        {isPending ? (
          <div className="h-24 animate-pulse rounded-lg bg-muted/50" />
        ) : form.rows.length + linked.length + shared.length === 0 ? (
          <p className="border-t pt-4 text-sm text-muted-foreground">
            No variables yet. Add one, or import a .env file.
          </p>
        ) : (
          <ul className="divide-y border-t">
            {form.rows.map((row, index) => {
              const saved = data?.vars.some((v) => v.key === row.key);
              const first = form.rows.findIndex((r) => r.key === row.key) === index;
              return (
                <li key={row.id} className={rowClass}>
                  {saved && first ? (
                    <code className="min-w-0 flex-[2_1_11rem] text-xs break-all">{row.key}</code>
                  ) : (
                    <NameInput row={row} form={form} className="flex-[2_1_11rem]" />
                  )}
                  <ValueInput row={row} form={form} className="flex-[2_1_11rem]" />
                  <div className="flex items-center gap-3 max-sm:basis-full">
                    {builds ? (
                      <>
                        {check("Build", row.build, (build) => form.flag(row.id, { build }))}
                        {check("Running app", row.run, (run) => form.flag(row.id, { run }))}
                      </>
                    ) : null}
                    <Button
                      variant="ghost"
                      aria-label={`Remove ${row.key || "variable"}`}
                      onClick={() => form.remove(row.id)}
                      className="ml-auto px-2.5 text-muted-foreground hover:text-destructive"
                    >
                      <TrashIcon />
                    </Button>
                  </div>
                  {isPublicVariable(row.key) ? (
                    <p className="flex basis-full items-center gap-1.5 text-[13px] text-amber-800 dark:text-amber-300">
                      <EyeIcon className="size-3.5 shrink-0" />
                      Anyone who opens the site can read this value.
                    </p>
                  ) : !row.build && !row.run ? (
                    <p className="basis-full text-[13px] text-destructive">
                      Choose Build, Running app or both.
                    </p>
                  ) : null}
                </li>
              );
            })}
            {linked.map((link) =>
              given(
                link.variable,
                <Link
                  to="/databases/$databaseId"
                  params={{ databaseId: link.databaseId }}
                  className={setBy}
                >
                  <DatabaseIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">Set by {link.databaseName}</span>
                </Link>,
              ),
            )}
            {shared.map((key) =>
              given(
                key,
                <Link
                  to="/projects/$projectId/variables"
                  params={{ projectId: app.projectId }}
                  className={setBy}
                >
                  <KeyIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">Shared variable</span>
                </Link>,
              ),
            )}
          </ul>
        )}
      </Panel>

      <Panel title={builds ? "Build or running app?" : "Good to know"}>
        <dl className="space-y-3.5 text-sm [&_dd]:mt-0.5 [&_dd]:text-muted-foreground [&_dt]:font-medium">
          {builds ? (
            <>
              <div>
                <dt>Build</dt>
                <dd>
                  Used while the app is compiled. The Dockerfile reads it with{" "}
                  <code className="text-xs">ARG NAME</code>. A change needs a new build.
                </dd>
              </div>
              <div>
                <dt>Running app</dt>
                <dd>Given to the container when it starts. Secrets usually belong only here.</dd>
              </div>
              <div>
                <dt>Set for you</dt>
                <dd>
                  Names starting with <code className="text-xs">NEXT_PUBLIC_</code> or{" "}
                  <code className="text-xs">VITE_</code> are turned on for the build.
                </dd>
              </div>
            </>
          ) : null}
          <div>
            <dt>Saved values</dt>
            <dd>Showing them asks for your passkey or password, and is noted in Activity.</dd>
          </div>
        </dl>
      </Panel>

      {importing ? (
        <ImportVariables
          name={app.name}
          saved={form.rows.map((r) => r.key)}
          linked={linked}
          onImport={form.merge}
          onClose={() => setImporting(false)}
        />
      ) : null}
    </div>
  );
}
