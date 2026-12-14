import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { AccessSettings, SecurityOverview, TotpSetup } from "@nocap/shared";
import { PASSWORD_MIN_LENGTH } from "@nocap/shared/constants";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { renderSVG } from "uqr";
import { api, ApiRequestError } from "../api";
import { Dialog } from "../components/dialog";
import { AlertIcon, CheckIcon, FingerprintIcon, MonitorIcon } from "../components/icons";
import { CopyButton, Panel } from "../components/panel";
import { Alert, Button, Field } from "../components/ui";
import { formatDate, timeAgo } from "../lib/format";
import { addPasskey, passkeyError, passkeysSupported } from "../lib/passkeys";
import { accessQuery, queryClient, securityQuery, settingsQuery } from "../queries";
import { PageHeader } from "./AppShell";

const refresh = () => queryClient.invalidateQueries({ queryKey: securityQuery.queryKey });
const fieldsOf = (error: unknown) => (error instanceof ApiRequestError ? error.fields : {});

export function SecurityPage() {
  const { data: security, error } = useQuery(securityQuery);
  const [codes, setCodes] = useState<string[] | null>(null);
  const protectedBySecond = security && (security.totpEnabled || security.passkeys.length > 0);

  return (
    <>
      <PageHeader crumbs={[{ label: "Security" }]} />
      <main className="mx-auto max-w-3xl px-4 py-6 md:px-8 md:py-8">
        <h1 className="text-2xl font-semibold tracking-tight">Security</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          How you sign in, and who can reach this panel. Everything that happens is in{" "}
          <Link to="/activity" className="font-medium text-foreground underline">
            Activity
          </Link>
          .
        </p>
        {error ? (
          <div className="mt-6">
            <Alert>{error.message}</Alert>
          </div>
        ) : !security ? (
          <div className="mt-6 h-64 animate-pulse rounded-2xl bg-muted/50" />
        ) : (
          <div className="mt-6 flex flex-col gap-6">
            {protectedBySecond ? null : (
              <div className="flex items-start gap-3 rounded-2xl border bg-card px-5 py-4 text-sm shadow-xs">
                <AlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
                <p>
                  <span className="font-medium">Only your password protects this panel.</span>{" "}
                  <span className="text-muted-foreground">
                    This panel controls your server. Add a passkey or two-factor codes, so a stolen
                    password is not enough.
                  </span>
                </p>
              </div>
            )}
            <PasskeysPanel security={security} onCodes={setCodes} />
            <CodesPanel security={security} onCodes={setCodes} />
            <PasswordPanel />
            <SessionsPanel security={security} />
            <ReachPanel />
            <AccessPanel />
          </div>
        )}
      </main>
      <Dialog
        open={codes !== null}
        onClose={() => setCodes(null)}
        title="Save your recovery codes"
        description="Each one signs you in once if you lose your passkey or phone. They are not shown again."
      >
        {codes ? <RecoveryCodes codes={codes} onDone={() => setCodes(null)} /> : null}
      </Dialog>
    </>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join("\n");
  return (
    <div className="flex flex-col gap-4">
      <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-lg border bg-muted/40 p-4 font-mono text-sm sm:grid-cols-2">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        Keep them in a password manager or on paper, not on this server.
      </p>
      <div className="flex justify-end gap-2">
        <CopyButton value={text} label="Copy all" />
        <Button onClick={onDone}>I saved them</Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- passkeys

type OnCodes = (codes: string[]) => void;

function PasskeysPanel({ security, onCodes }: { security: SecurityOverview; onCodes: OnCodes }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const available = security.passkeysAvailable && passkeysSupported();

  const add = useMutation({
    mutationFn: () => addPasskey(name),
    onSuccess: async (codes) => {
      setAdding(false);
      setName("");
      if (codes) onCodes(codes);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/security/passkeys/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  const problem = passkeyError(add.error);
  const fields = fieldsOf(add.error);

  return (
    <Panel
      title="Passkeys"
      description="Sign in and confirm with your fingerprint, face or device PIN. They cannot be guessed or given to a fake page."
      footer={
        available ? (
          <Button
            onClick={() => {
              add.reset();
              setAdding(true);
            }}
          >
            <FingerprintIcon />
            Add a passkey
          </Button>
        ) : undefined
      }
    >
      {security.passkeys.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {security.passkeys.map((key) => (
            <li key={key.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <FingerprintIcon className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{key.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  For {key.rpId} ·{" "}
                  {key.lastUsedAt
                    ? `used ${timeAgo(key.lastUsedAt)}`
                    : `added ${formatDate(key.createdAt)}`}
                </p>
              </div>
              <Button
                variant="ghost"
                className="h-8 px-2.5 text-muted-foreground hover:text-destructive"
                aria-label={`Remove ${key.name}`}
                onClick={() => remove.mutate(key.id)}
                disabled={remove.isPending}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {available
            ? "None yet. Add one on this device, and another on your phone as a spare."
            : "None yet."}
        </p>
      )}
      {available ? null : (
        <p className="mt-3 text-sm text-muted-foreground">
          Browsers only allow passkeys when the panel is open on a domain with HTTPS. Until then,
          use two-factor codes below.
        </p>
      )}
      {remove.error ? (
        <p className="mt-3 text-sm text-destructive">{remove.error.message}</p>
      ) : null}

      <Dialog
        open={adding}
        onClose={() => setAdding(false)}
        title="Add a passkey"
        description="Your device asks for your fingerprint, face or PIN next."
      >
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          {problem && !Object.keys(fields).length ? <Alert>{problem}</Alert> : null}
          <Field
            label="Name"
            placeholder="Work laptop"
            hint="So you can tell your passkeys apart."
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={fields.name}
            maxLength={60}
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={add.isPending || !name.trim()}>
              {add.isPending ? "Waiting for your device…" : "Continue"}
            </Button>
          </div>
        </form>
      </Dialog>
    </Panel>
  );
}

// ---------------------------------------------------------------- two-factor and recovery codes

function CodesPanel({ security, onCodes }: { security: SecurityOverview; onCodes: OnCodes }) {
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const second = security.totpEnabled || security.passkeys.length > 0;

  const start = useMutation({
    mutationFn: () => api<TotpSetup>("/api/security/totp", { method: "POST" }),
    onSuccess: setSetup,
  });
  const turnOff = useMutation({
    mutationFn: () => api<void>("/api/security/totp", { method: "DELETE" }),
    onSuccess: refresh,
  });
  const renew = useMutation({
    mutationFn: () =>
      api<{ recoveryCodes: string[] }>("/api/security/recovery-codes", { method: "POST" }),
    onSuccess: async ({ recoveryCodes }) => {
      onCodes(recoveryCodes);
      await refresh();
    },
  });
  const error = start.error ?? turnOff.error ?? renew.error;

  return (
    <Panel
      title="Two-factor codes"
      description="A 6-digit code from an authenticator app, asked after your password."
    >
      <div className="divide-y rounded-lg border text-sm">
        <div className="flex items-center justify-between gap-4 px-3 py-2.5">
          <span className="flex items-center gap-2">
            {security.totpEnabled ? <CheckIcon className="size-3.5" /> : null}
            {security.totpEnabled ? "On" : "Off"}
          </span>
          {security.totpEnabled ? (
            <Button variant="outline" onClick={() => turnOff.mutate()} disabled={turnOff.isPending}>
              Turn off
            </Button>
          ) : (
            <Button variant="outline" onClick={() => start.mutate()} disabled={start.isPending}>
              Set up
            </Button>
          )}
        </div>
        {second ? (
          <div className="flex items-center justify-between gap-4 px-3 py-2.5">
            <span>
              Recovery codes
              <span className="block text-xs text-muted-foreground">
                {security.recoveryCodesLeft === 1
                  ? "1 code left"
                  : `${security.recoveryCodesLeft} codes left`}
              </span>
            </span>
            <Button variant="outline" onClick={() => renew.mutate()} disabled={renew.isPending}>
              Make new ones
            </Button>
          </div>
        ) : null}
      </div>
      {error ? <p className="mt-3 text-sm text-destructive">{error.message}</p> : null}

      <Dialog
        open={setup !== null}
        onClose={() => setSetup(null)}
        title="Set up two-factor codes"
        description="Scan this with your authenticator app, then type the code it shows."
      >
        {setup ? (
          <TotpForm
            setup={setup}
            onDone={async (codes) => {
              setSetup(null);
              onCodes(codes);
              await refresh();
            }}
          />
        ) : null}
      </Dialog>
    </Panel>
  );
}

function TotpForm({
  setup,
  onDone,
}: {
  setup: TotpSetup;
  onDone: (codes: string[]) => Promise<void>;
}) {
  const [code, setCode] = useState("");
  // Always dark on white: many apps cannot read an inverted code.
  const image = useMemo(
    () => `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(setup.uri, { border: 2 }))}`,
    [setup.uri],
  );
  const enable = useMutation({
    mutationFn: () =>
      api<{ recoveryCodes: string[] }>("/api/security/totp/enable", {
        method: "POST",
        body: { code },
      }),
    onSuccess: ({ recoveryCodes }) => onDone(recoveryCodes),
  });
  const fields = fieldsOf(enable.error);

  function submit(event: FormEvent) {
    event.preventDefault();
    enable.mutate();
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      <img
        src={image}
        alt="QR code for your authenticator app"
        className="mx-auto size-44 rounded-lg border"
      />
      <div>
        <p className="text-xs text-muted-foreground">Cannot scan? Type this key in the app:</p>
        <p className="mt-1 rounded-lg border bg-muted/40 px-3 py-2 font-mono text-xs break-all">
          {setup.secret.replace(/(.{4})(?=.)/g, "$1 ")}
        </p>
      </div>
      {enable.error && !Object.keys(fields).length ? <Alert>{enable.error.message}</Alert> : null}
      <Field
        label="Code from the app"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        autoFocus
        value={code}
        onChange={(e) => setCode(e.target.value)}
        error={fields.code}
      />
      <div className="flex justify-end">
        <Button type="submit" disabled={enable.isPending || code.trim().length < 6}>
          {enable.isPending ? "Checking…" : "Turn on"}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- password

function PasswordPanel() {
  const [password, setPassword] = useState("");
  const change = useMutation({
    mutationFn: () =>
      api<{ signedOut: number }>("/api/security/password", { method: "PUT", body: { password } }),
    onSuccess: async () => {
      setPassword("");
      await refresh();
    },
  });
  const fields = fieldsOf(change.error);

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        change.mutate();
      }}
    >
      <Panel
        title="Password"
        description="Changing it signs out every other session."
        footer={
          <>
            {change.isSuccess && !password ? (
              <span
                role="status"
                className="mr-auto inline-flex items-center gap-1.5 text-sm text-muted-foreground"
              >
                <CheckIcon className="size-3.5" />
                Password changed
              </span>
            ) : change.error && !fields.password ? (
              <span className="mr-auto text-sm text-destructive">{change.error.message}</span>
            ) : null}
            <Button type="submit" disabled={!password || change.isPending}>
              Change password
            </Button>
          </>
        }
      >
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters. A short sentence works well.`}
          error={fields.password}
        />
      </Panel>
    </form>
  );
}

// ---------------------------------------------------------------- sessions

function SessionsPanel({ security }: { security: SecurityOverview }) {
  const end = useMutation({
    mutationFn: (id: string | null) =>
      api<unknown>(`/api/security/sessions${id ? `/${id}` : ""}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  return (
    <Panel
      title="Where you are signed in"
      description="Sign out anything you do not recognise, then change your password."
      footer={
        security.sessions.length > 1 ? (
          <Button variant="outline" onClick={() => end.mutate(null)} disabled={end.isPending}>
            Sign out all others
          </Button>
        ) : undefined
      }
    >
      <ul className="divide-y rounded-lg border">
        {security.sessions.map((session) => (
          <li key={session.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
            <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{session.device}</p>
              <p className="truncate text-xs text-muted-foreground">
                {session.ip ? <span className="font-mono">{session.ip} · </span> : null}
                {session.current ? "this session" : `active ${timeAgo(session.lastSeenAt)}`}
              </p>
            </div>
            {session.current ? null : (
              <Button
                variant="ghost"
                className="h-8 px-2.5 text-muted-foreground hover:text-foreground"
                aria-label={`Sign out ${session.device}`}
                onClick={() => end.mutate(session.id)}
                disabled={end.isPending}
              >
                Sign out
              </Button>
            )}
          </li>
        ))}
      </ul>
      {end.error ? <p className="mt-3 text-sm text-destructive">{end.error.message}</p> : null}
    </Panel>
  );
}

// ---------------------------------------------------------------- allowed addresses

const REACH = {
  vpn: "Only devices on the VPN reach this panel. Your apps stay public.",
  ssh: "Only an SSH tunnel reaches this panel. Your apps stay public.",
  public: "Anyone can open the sign-in page. Your apps are public too.",
};

/** The server decides this, not the panel, so here are the commands to run there. */
function ReachPanel() {
  const { data: settings } = useQuery(settingsQuery);
  if (!settings?.access) return null;
  const tunnel = `ssh -L 3000:localhost:3000 root@${settings.serverIp ?? "your-server"}`;
  const commands: Array<[string, string]> = [
    ...(settings.access === "vpn"
      ? ([
          ["Add a phone or computer (shows a QR code)", "sudo nocap vpn add my-phone"],
          ["Remove a lost device", "sudo nocap vpn remove my-phone"],
          ["Open to the internet on your domain", "sudo nocap access public panel.example.com"],
        ] as Array<[string, string]>)
      : ([["Close it to the internet, and use a VPN", "sudo nocap access vpn"]] as Array<
          [string, string]
        >)),
    ...(settings.hooksUrl
      ? []
      : ([["Let GitHub and GitLab deliver pushes", "sudo nocap webhooks auto"]] as Array<
          [string, string]
        >)),
    ["If nothing else works, run this on your computer, then open localhost:3000", tunnel],
  ];

  return (
    <Panel
      title="How this panel is reached"
      description={`${REACH[settings.access]} To change it, run these on the server.`}
    >
      <ul className="flex flex-col gap-4">
        {commands.map(([label, command]) => (
          <li key={command}>
            <p className="text-sm">{label}</p>
            <div className="mt-1.5 flex items-center gap-2">
              <code className="min-w-0 flex-1 overflow-x-auto rounded-lg border bg-muted/40 px-3 py-2 font-mono text-xs whitespace-nowrap">
                {command}
              </code>
              <CopyButton value={command} />
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function AccessPanel() {
  const { data: access, error } = useQuery(accessQuery);
  const [text, setText] = useState("");
  const id = useId();
  const saved = access?.allowed.join("\n") ?? "";

  useEffect(() => setText(saved), [saved]);

  const allowed = text.split(/[\s,]+/).filter(Boolean);
  const dirty = allowed.join("\n") !== saved;
  const save = useMutation({
    mutationFn: () =>
      api<{ access: AccessSettings }>("/api/security/access", { method: "PUT", body: { allowed } }),
    onSuccess: ({ access: next }) => queryClient.setQueryData(accessQuery.queryKey, next),
  });
  const problem = fieldsOf(save.error).allowed ?? save.error?.message ?? error?.message;

  return (
    <Panel
      title="Private mode"
      description="Only these addresses can use the panel. Leave it empty to allow sign-in from anywhere. Your apps and push webhooks are not affected."
      footer={
        <>
          {save.isSuccess && !dirty ? (
            <span
              role="status"
              className="mr-auto inline-flex items-center gap-1.5 text-sm text-muted-foreground"
            >
              <CheckIcon className="size-3.5" />
              Saved
            </span>
          ) : null}
          {access && !allowed.includes(access.current) ? (
            <Button
              variant="outline"
              onClick={() => setText([...allowed, access.current].join("\n"))}
            >
              Add my address
            </Button>
          ) : null}
          <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <label htmlFor={id} className="text-sm leading-none font-medium">
        Allowed addresses
      </label>
      <textarea
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        spellCheck={false}
        placeholder={"203.0.113.7\n10.8.0.0/24"}
        aria-describedby={`${id}-hint`}
        className="mt-2 w-full rounded-lg border border-input bg-field p-3 font-mono text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      />
      <p id={`${id}-hint`} className="mt-1 text-sm text-muted-foreground">
        One address or range per line. You are on{" "}
        <span className="font-mono text-xs">{access?.current ?? "…"}</span>. Home connections change
        address, so a VPN range is safer.
      </p>
      {problem ? <p className="mt-2 text-sm text-destructive">{problem}</p> : null}
    </Panel>
  );
}
