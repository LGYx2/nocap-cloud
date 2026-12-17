import { useMutation, useQuery } from "@tanstack/react-query";
import type { ConfirmMethods } from "@nocap/shared";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, ApiRequestError } from "../api";
import { confirmWithPasskey, passkeyError, passkeysSupported } from "../lib/passkeys";
import { Dialog } from "./dialog";
import { FingerprintIcon } from "./icons";
import { Alert, Button, Field } from "./ui";

/** Asks for a passkey, or the password, before something sensitive goes ahead. */
export function ConfirmDialog({ onDone }: { onDone: (confirmed: boolean) => void }) {
  return (
    <Dialog
      open
      onClose={() => onDone(false)}
      title="Confirm it is you"
      description="Needed before showing secrets, deleting things or changing security."
    >
      <ConfirmForm onDone={onDone} />
    </Dialog>
  );
}

function ConfirmForm({ onDone }: { onDone: (confirmed: boolean) => void }) {
  const { data: methods, error } = useQuery({
    queryKey: ["confirm-methods"],
    queryFn: () => api<ConfirmMethods>("/api/auth/confirm"),
    staleTime: 0,
    gcTime: 0,
  });
  const [usePassword, setUsePassword] = useState(false);
  const [form, setForm] = useState({ password: "", code: "" });
  const passkeyFirst = Boolean(methods?.passkey) && passkeysSupported() && !usePassword;

  const passkey = useMutation({
    mutationFn: confirmWithPasskey,
    onSuccess: () => onDone(true),
  });
  const password = useMutation({
    mutationFn: () =>
      api<void>("/api/auth/confirm", {
        method: "POST",
        body: { password: form.password, code: form.code || undefined },
      }),
    onSuccess: () => onDone(true),
  });

  // Open the device's prompt straight away: one touch and the action goes ahead.
  const { mutate: startPasskey } = passkey;
  const started = useRef(false);
  useEffect(() => {
    if (!passkeyFirst || started.current) return;
    started.current = true;
    startPasskey();
  }, [passkeyFirst, startPasskey]);

  if (error) return <Alert>{error.message}</Alert>;
  if (!methods) return <div className="h-24 animate-pulse rounded-lg bg-muted/50" />;

  if (passkeyFirst) {
    const problem = passkeyError(passkey.error);
    return (
      <div className="flex flex-col gap-3">
        {problem ? <Alert>{problem}</Alert> : null}
        <Button onClick={() => passkey.mutate()} disabled={passkey.isPending}>
          <FingerprintIcon />
          {passkey.isPending ? "Waiting for your passkey…" : "Use your passkey"}
        </Button>
        <Button variant="ghost" onClick={() => setUsePassword(true)}>
          Use your password instead
        </Button>
      </div>
    );
  }

  const fields = password.error instanceof ApiRequestError ? password.error.fields : {};
  function submit(event: FormEvent) {
    event.preventDefault();
    password.mutate();
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
      {password.error && !Object.keys(fields).length ? (
        <Alert>{password.error.message}</Alert>
      ) : null}
      <Field
        label="Password"
        type="password"
        autoComplete="current-password"
        autoFocus
        value={form.password}
        onChange={(e) => setForm({ ...form, password: e.target.value })}
        error={fields.password}
      />
      {methods.code ? (
        <Field
          label="Code"
          autoComplete="one-time-code"
          spellCheck={false}
          value={form.code}
          onChange={(e) => setForm({ ...form, code: e.target.value })}
          hint="From your authenticator app, or a recovery code."
          error={fields.code}
        />
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => onDone(false)}>
          Cancel
        </Button>
        <Button type="submit" disabled={password.isPending}>
          {password.isPending ? "Checking…" : "Confirm"}
        </Button>
      </div>
    </form>
  );
}
