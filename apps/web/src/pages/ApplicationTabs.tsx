import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Application, ApplicationUpdate } from "@nocap/shared";
import { RELEASE_PRESETS } from "@nocap/shared/catalog";
import { type ChangeEvent, useState } from "react";
import { api, ApiRequestError } from "../api";
import { Dialog } from "../components/dialog";
import { CheckIcon, EyeIcon, TrashIcon } from "../components/icons";
import { CodeValue } from "../components/code";
import { AddDomain, AppDomains, MovingGuide } from "../components/domains";
import { CopyButton, Panel } from "../components/panel";
import { Alert, Button, Field } from "../components/ui";
import { queryClient, refreshApps, settingsQuery } from "../queries";

const fieldError = (error: unknown, name: string) =>
  error instanceof ApiRequestError ? error.fields[name] : undefined;

// ---------------------------------------------------------------- domains

export function DomainsTab({ app }: { app: Application }) {
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <div className="min-w-0 space-y-5 lg:col-span-2">
        <AddDomain apps={[app]} />
        <AppDomains app={app} />
      </div>
      <MovingGuide />
    </div>
  );
}

// ---------------------------------------------------------------- settings

export function SettingsTab({ app }: { app: Application }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: app.name,
    repoUrl: app.repoUrl ?? "",
    branch: app.branch,
    dockerfilePath: app.dockerfilePath,
    image: app.image ?? "",
    port: String(app.port),
    memoryMb: app.memoryMb ? String(app.memoryMb) : "",
    cpus: app.cpus ? String(app.cpus) : "",
  });
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const limit = (value: string) => (value.trim() ? Number(value.replace(",", ".")) : null);
      const body: ApplicationUpdate = {
        name: form.name,
        port: Number(form.port),
        memoryMb: limit(form.memoryMb),
        cpus: limit(form.cpus),
      };
      if (app.source === "git")
        Object.assign(body, {
          repoUrl: form.repoUrl,
          branch: form.branch,
          dockerfilePath: form.dockerfilePath,
        });
      else body.image = form.image;
      return api<{ application: Application }>(`/api/applications/${app.id}`, {
        method: "PATCH",
        body,
      });
    },
    onSuccess: async () => {
      await refreshApps(app.id);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  const remove = useMutation({
    mutationFn: () => api<void>(`/api/applications/${app.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ["application", app.id] });
      await refreshApps();
      await navigate({ to: "/projects/$projectId", params: { projectId: app.projectId } });
    },
  });

  const set = (name: keyof typeof form) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));

  return (
    <div className="space-y-6">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Panel
          title={app.source === "git" ? "Source and build" : "Image"}
          description="Changes apply on the next deployment."
          footer={
            <>
              {saved ? (
                <span className="mr-auto inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                  <CheckIcon className="size-3.5" />
                  Saved
                </span>
              ) : null}
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? "Saving…" : "Save changes"}
              </Button>
            </>
          }
        >
          {save.error &&
          !(save.error instanceof ApiRequestError && Object.keys(save.error.fields).length) ? (
            <div className="mb-4">
              <Alert>{save.error.message}</Alert>
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Name"
              value={form.name}
              onChange={set("name")}
              error={fieldError(save.error, "name")}
            />
            <Field
              label="Port"
              hint="The port your app listens on inside the container."
              inputMode="numeric"
              value={form.port}
              onChange={set("port")}
              error={fieldError(save.error, "port")}
            />
            {app.source === "git" ? (
              <>
                <Field
                  label="Repository"
                  className="sm:col-span-2"
                  value={form.repoUrl}
                  onChange={set("repoUrl")}
                  error={fieldError(save.error, "repoUrl")}
                  spellCheck={false}
                />
                <Field
                  label="Branch"
                  value={form.branch}
                  onChange={set("branch")}
                  error={fieldError(save.error, "branch")}
                />
                <Field
                  label="Dockerfile"
                  value={form.dockerfilePath}
                  onChange={set("dockerfilePath")}
                  error={fieldError(save.error, "dockerfilePath")}
                />
              </>
            ) : (
              <Field
                label="Image"
                className="sm:col-span-2"
                value={form.image}
                onChange={set("image")}
                error={fieldError(save.error, "image")}
                spellCheck={false}
              />
            )}
            <Field
              label="Memory limit (MB)"
              hint="Empty for no limit. The app restarts if it needs more."
              inputMode="numeric"
              placeholder="No limit"
              value={form.memoryMb}
              onChange={set("memoryMb")}
              error={fieldError(save.error, "memoryMb")}
            />
            <Field
              label="CPU limit (cores)"
              hint="Like 0.5 for half a core. Empty for no limit."
              inputMode="decimal"
              placeholder="No limit"
              value={form.cpus}
              onChange={set("cpus")}
              error={fieldError(save.error, "cpus")}
            />
          </div>
        </Panel>
      </form>

      <ReleaseCommand app={app} />

      <DeployTriggers app={app} />

      <Panel
        danger
        title="Delete this app"
        description="Stops and removes its container, deployments, domains and environment variables. It cannot be undone."
      >
        <Button
          variant="outline"
          className="text-destructive hover:text-destructive"
          onClick={() => {
            setConfirm("");
            setDeleting(true);
          }}
        >
          <TrashIcon />
          Delete app
        </Button>
      </Panel>

      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete this app?"
        description="The app goes offline right away."
      >
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (confirm === app.name) remove.mutate();
          }}
        >
          {remove.error ? <Alert>{remove.error.message}</Alert> : null}
          <Field
            label={`Type ${app.name} to confirm`}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="off"
            autoFocus
          />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => setDeleting(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={confirm !== app.name || remove.isPending}
            >
              {remove.isPending ? "Deleting…" : "Delete app"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------- release command

/** Migrations and other one-off steps that run in the new version before it gets traffic. */
function ReleaseCommand({ app }: { app: Application }) {
  const [command, setCommand] = useState(app.releaseCommand ?? "");
  const [saved, setSaved] = useState(false);
  const preset = RELEASE_PRESETS.find((p) => p.command === command)?.id ?? "";

  const save = useMutation({
    mutationFn: () =>
      api<{ application: Application }>(`/api/applications/${app.id}`, {
        method: "PATCH",
        body: { releaseCommand: command },
      }),
    onSuccess: async () => {
      await refreshApps(app.id);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Panel
        title="Release command"
        description="Runs in the new version, with its environment and linked databases, before traffic moves to it. Use it for database migrations. If it fails, the deployment stops and the current version keeps running."
        footer={
          <>
            {saved ? (
              <span className="mr-auto inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                <CheckIcon className="size-3.5" />
                Saved. Runs on the next deploy.
              </span>
            ) : null}
            <Button
              type="submit"
              disabled={save.isPending || command === (app.releaseCommand ?? "")}
            >
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="flex flex-col gap-2">
            <label htmlFor="release-preset" className="text-sm leading-none font-medium">
              Framework
            </label>
            <select
              id="release-preset"
              value={preset}
              onChange={(e) =>
                setCommand(RELEASE_PRESETS.find((p) => p.id === e.target.value)?.command ?? "")
              }
              className="h-9 rounded-lg border border-input bg-field px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <option value="">{command ? "Custom" : "None"}</option>
              {RELEASE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <Field
            label="Command"
            className="sm:col-span-2"
            placeholder="Leave empty to skip"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            error={fieldError(save.error, "releaseCommand")}
            hint="Runs with sh -c, so the image needs a shell. Join steps with &&."
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        {save.error && !fieldError(save.error, "releaseCommand") ? (
          <div className="mt-3">
            <Alert>{save.error.message}</Alert>
          </div>
        ) : null}
      </Panel>
    </form>
  );
}

// ---------------------------------------------------------------- deploy triggers

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm leading-none font-medium">{label}</span>
      <div className="flex gap-2">
        <CodeValue value={value} />
        <CopyButton value={value} />
      </div>
    </div>
  );
}

/** Deploy on push, and the deploy hook URL for any other CI. */
function DeployTriggers({ app }: { app: Application }) {
  const { data: settings } = useQuery(settingsQuery);
  const base = settings?.hooksUrl ?? settings?.panelUrl ?? window.location.origin;

  const toggle = useMutation({
    mutationFn: (autoDeploy: boolean) =>
      api<{ application: Application }>(`/api/applications/${app.id}`, {
        method: "PATCH",
        body: { autoDeploy },
      }),
    onSuccess: () => refreshApps(app.id),
  });

  const reset = useMutation({
    mutationFn: () =>
      api<{ deployToken: string }>(`/api/applications/${app.id}/deploy-token`, { method: "POST" }),
  });
  const show = useMutation({
    mutationFn: () => api<{ deployToken: string }>(`/api/applications/${app.id}/deploy-token`),
  });
  const token = reset.data?.deployToken ?? show.data?.deployToken;
  const problem = reset.error ?? show.error;

  return (
    <Panel
      title="Automatic deploys"
      description={
        app.gitProvider
          ? `Connected through ${app.gitProvider.name}.`
          : "This app uses a public repository URL or an image, so pushes are not watched. Use the deploy hook, or pick a connected account in a new app."
      }
    >
      <div className="space-y-5">
        {app.gitProvider ? (
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={app.autoDeploy}
              disabled={toggle.isPending}
              onChange={(e) => toggle.mutate(e.target.checked)}
              className="mt-0.5 size-4 accent-foreground"
            />
            <span>
              <span className="block font-medium">Deploy on every push</span>
              <span className="text-muted-foreground">
                Pushes to <span className="font-mono text-xs">{app.branch}</span> start a new
                deployment.
              </span>
            </span>
          </label>
        ) : null}
        <div>
          {token ? (
            <CopyField label="Deploy hook" value={`${base}/api/hooks/deploy/${token}`} />
          ) : (
            <div className="flex items-center justify-between gap-4 text-sm">
              <span className="font-medium">Deploy hook</span>
              <Button variant="outline" onClick={() => show.mutate()} disabled={show.isPending}>
                <EyeIcon />
                Show URL
              </Button>
            </div>
          )}
          {problem ? <p className="mt-2 text-sm text-destructive">{problem.message}</p> : null}
          <p className="mt-2 text-xs text-muted-foreground">
            A POST to this URL deploys the app, from any CI or script:{" "}
            <code className="font-mono">curl -X POST &lt;url&gt;</code>. Keep it secret.{" "}
            <button
              type="button"
              className="font-medium text-foreground underline"
              onClick={() => reset.mutate()}
              disabled={reset.isPending}
            >
              Make a new URL
            </button>
          </p>
        </div>
      </div>
    </Panel>
  );
}
