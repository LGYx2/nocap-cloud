import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import type { LoginInput, LoginResponse, PublicUser, SecondFactor } from "@nocap/shared";
import { api, ApiRequestError, DEMO } from "../api";
import { FingerprintIcon } from "../components/icons";
import { Alert, Button, Field } from "../components/ui";
import { passkeyError, passkeysSupported, signInWithPasskey } from "../lib/passkeys";
import { meQuery, queryClient } from "../queries";
import { AuthLayout } from "./AuthLayout";

function useSignedIn() {
  const navigate = useNavigate();
  return async (user: PublicUser) => {
    queryClient.setQueryData(meQuery.queryKey, user);
    await navigate({ to: "/" });
  };
}

export function LoginPage() {
  const signedIn = useSignedIn();
  const [form, setForm] = useState<LoginInput>(
    DEMO ? { email: "demo@nocap.cloud", password: "demo-password" } : { email: "", password: "" },
  );
  const [second, setSecond] = useState<{ ticket: string; methods: SecondFactor[] } | null>(null);

  const login = useMutation({
    mutationFn: (input: LoginInput) =>
      api<LoginResponse>("/api/auth/login", { method: "POST", body: input }),
    onSuccess: async (result) => {
      if ("user" in result) await signedIn(result.user);
      else setSecond(result.secondFactor);
    },
  });

  if (second) {
    return (
      <SecondStep
        {...second}
        onBack={() => {
          setSecond(null);
          setForm({ ...form, password: "" });
        }}
      />
    );
  }

  const fields = login.error instanceof ApiRequestError ? login.error.fields : {};

  function submit(event: FormEvent) {
    event.preventDefault();
    login.mutate(form);
  }

  return (
    <AuthLayout
      title="Sign in"
      subtitle={
        DEMO
          ? "This is the demo. Any email and password work."
          : "Welcome back. Your servers missed you."
      }
    >
      <form className="flex flex-col gap-5" onSubmit={submit} noValidate>
        {login.error && !Object.keys(fields).length ? <Alert>{login.error.message}</Alert> : null}
        <Field
          label="Email"
          type="email"
          autoComplete="username"
          value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
          error={fields.email}
          required
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          error={fields.password}
          required
        />
        <Button type="submit" disabled={login.isPending} className="mt-1">
          {login.isPending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      {passkeysSupported() ? (
        <div className="mt-3">
          <PasskeyButton variant="outline" />
        </div>
      ) : null}
    </AuthLayout>
  );
}

function PasskeyButton({ variant }: { variant: "primary" | "outline" }) {
  const signedIn = useSignedIn();
  const passkey = useMutation({
    mutationFn: signInWithPasskey,
    onSuccess: ({ user }) => signedIn(user),
  });
  const problem = passkeyError(passkey.error);
  return (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        variant={variant}
        className="w-full"
        onClick={() => passkey.mutate()}
        disabled={passkey.isPending}
      >
        <FingerprintIcon />
        {passkey.isPending ? "Waiting for your passkey…" : "Sign in with a passkey"}
      </Button>
      {problem ? <Alert>{problem}</Alert> : null}
    </div>
  );
}

/** After the right password: a code, or a passkey. */
function SecondStep({
  ticket,
  methods,
  onBack,
}: {
  ticket: string;
  methods: SecondFactor[];
  onBack: () => void;
}) {
  const signedIn = useSignedIn();
  const [code, setCode] = useState("");
  const withPasskey = methods.includes("passkey") && passkeysSupported();
  const withApp = methods.includes("totp");

  const login = useMutation({
    mutationFn: () =>
      api<{ user: PublicUser }>("/api/auth/login/code", { method: "POST", body: { ticket, code } }),
    onSuccess: ({ user }) => signedIn(user),
  });
  const fields = login.error instanceof ApiRequestError ? login.error.fields : {};

  function submit(event: FormEvent) {
    event.preventDefault();
    login.mutate();
  }

  return (
    <AuthLayout title="One more step" subtitle="Your password was right. Now prove it is you.">
      {withPasskey ? (
        <div className="mb-5 border-b pb-5">
          <PasskeyButton variant="primary" />
        </div>
      ) : null}
      <form className="flex flex-col gap-5" onSubmit={submit} noValidate>
        {login.error && !Object.keys(fields).length ? <Alert>{login.error.message}</Alert> : null}
        <Field
          label={withApp ? "Code" : "Recovery code"}
          autoComplete="one-time-code"
          spellCheck={false}
          autoFocus={!withPasskey}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          hint={
            withApp
              ? "From your authenticator app. A recovery code works too."
              : "One of the codes you saved when you added a passkey."
          }
          error={fields.code}
          required
        />
        <Button
          type="submit"
          variant={withPasskey ? "outline" : "primary"}
          disabled={login.isPending}
        >
          {login.isPending ? "Checking…" : "Continue"}
        </Button>
        <button
          type="button"
          onClick={onBack}
          className="text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          Back
        </button>
      </form>
    </AuthLayout>
  );
}
