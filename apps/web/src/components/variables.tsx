import { useMutation } from "@tanstack/react-query";
import type { AppVar, EnvVar } from "@nocap/shared";
import { isPublicVariable } from "@nocap/shared/constants";
import { useEffect, useState } from "react";
import { api } from "../api";
import { CheckIcon, EyeIcon, EyeOffIcon } from "./icons";
import { Button } from "./ui";

/** `value` is null while it is saved on the server and not shown. */
export type Row = AppVar & { id: number };
let nextRow = 1;
/** Shared variables do not say where they are available, so this is only a default for them. */
type Saved = EnvVar & Partial<AppVar>;
const toRow = (v: Saved): Row => ({
  id: nextRow++,
  key: v.key,
  value: v.value,
  build: v.build ?? isPublicVariable(v.key),
  run: v.run ?? true,
});
const NONE: Saved[] = [];

/** The rows of a form with variables, whose saved values only show after a confirmation. */
export function useVariables<T extends { vars: EnvVar[] }>(
  /** Saves here, and shows the values at `/reveal`. */
  url: string,
  saved: Saved[] = NONE,
  onSaved: (result: T) => void,
) {
  const [rows, setRows] = useState<Row[]>([]);
  const [shown, setShown] = useState(false);
  /** Saved values, once they were shown. */
  const [known, setKnown] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);

  const reset = (vars: Saved[]) => {
    setRows(vars.map(toRow));
    setKnown({});
    setShown(false);
  };
  useEffect(() => reset(saved), [saved]);

  const show = useMutation({
    mutationFn: () =>
      api<{ vars: Array<{ key: string; value: string }> }>(`${url}/reveal`, { method: "POST" }),
    onSuccess: ({ vars }) => {
      const values = Object.fromEntries(vars.map((v) => [v.key, v.value]));
      setKnown(values);
      setRows((current) => current.map((r) => ({ ...r, value: r.value ?? values[r.key] ?? null })));
      setShown(true);
    },
  });

  const save = useMutation({
    mutationFn: () =>
      api<T>(url, {
        method: "PUT",
        body: {
          vars: rows
            .filter((r) => r.key.trim())
            .map(({ key, value, build, run }) => ({ key: key.trim(), value, build, run })),
        },
      }),
    onSuccess: (result) => {
      onSaved(result);
      setDone(true);
      setTimeout(() => setDone(false), 2500);
    },
  });

  return {
    rows,
    shown,
    done,
    show,
    save,
    dirty:
      rows.map((r) => r.key).join("\n") !== saved.map((v) => v.key).join("\n") ||
      rows.some((r) => r.value !== null && r.value !== known[r.key]) ||
      rows.some((r, i) => {
        const before = saved[i];
        return before?.build !== undefined && (before.build !== r.build || before.run !== r.run);
      }),
    discard: () => reset(saved),
    add: () => setRows((current) => [...current, toRow({ key: "", value: "" })]),
    remove: (id: number) => setRows((current) => current.filter((row) => row.id !== id)),
    rename: (id: number, name: string) => {
      const key = name.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
      setRows((current) =>
        current.map((row) =>
          row.id === id ? { ...row, key, build: row.build || isPublicVariable(key) } : row,
        ),
      );
    },
    /** Changes where a variable is available. */
    flag: (id: number, change: Partial<Pick<AppVar, "build" | "run">>) =>
      setRows((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row))),
    change: (row: Row, value: string) => {
      // Emptying a value that was never shown goes back to keeping the saved one.
      const keep = !value && !shown && saved.some((v) => v.key === row.key);
      setRows((current) =>
        current.map((r) => (r.id === row.id ? { ...r, value: keep ? null : value } : r)),
      );
    },
    /** Adds these variables, or gives the ones that are already there a new value. */
    merge: (vars: Array<{ key: string; value: string }>) =>
      setRows((current) => {
        const byKey = new Map(current.map((r) => [r.key, r]));
        for (const v of vars) byKey.set(v.key, { ...(byKey.get(v.key) ?? toRow(v)), ...v });
        return [...byKey.values()];
      }),
    toggle: () => {
      if (shown) {
        // Takes the saved values out of the page again, and keeps what was typed.
        setRows((current) =>
          current.map((r) => (r.value === known[r.key] ? { ...r, value: null } : r)),
        );
        setKnown({});
        setShown(false);
      } else if (rows.some((r) => r.value === null)) show.mutate();
      else setShown(true);
    },
  };
}

interface Variables {
  rows: Row[];
  shown: boolean;
  done: boolean;
  dirty: boolean;
  show: { error: Error | null; isPending: boolean };
  save: { error: Error | null; isPending: boolean; mutate: () => void };
  discard: () => void;
  rename: (id: number, name: string) => void;
  change: (row: Row, value: string) => void;
  toggle: () => void;
}

const input =
  "h-9 min-w-0 rounded-lg border border-input bg-field px-3 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

export function NameInput({
  row,
  form,
  className,
}: {
  row: Row;
  form: Variables;
  className: string;
}) {
  return (
    <input
      aria-label="Name"
      value={row.key}
      placeholder="NAME"
      readOnly={row.value === null}
      title={row.value === null ? "Show the values to rename this" : undefined}
      onChange={(e) => form.rename(row.id, e.target.value)}
      className={`${input} ${className}`}
      spellCheck={false}
    />
  );
}

export function ValueInput({
  row,
  form,
  className = "flex-1",
}: {
  row: Row;
  form: Variables;
  className?: string;
}) {
  return (
    <input
      aria-label={`Value of ${row.key || "variable"}`}
      value={row.value ?? ""}
      type={form.shown ? "text" : "password"}
      placeholder={row.value === null ? "••••••••••••" : "value"}
      onChange={(e) => form.change(row, e.target.value)}
      className={`${input} ${className}`}
      spellCheck={false}
      autoComplete="off"
    />
  );
}

export function ShowValues({ form }: { form: Variables }) {
  return (
    <Button
      variant="ghost"
      onClick={form.toggle}
      disabled={form.show.isPending || form.rows.length === 0}
    >
      {form.shown ? <EyeOffIcon /> : <EyeIcon />}
      {form.shown ? "Hide values" : "Show values"}
    </Button>
  );
}

/** What happened, Discard and Save: the footer of the panel. */
export function SaveVariables({
  form,
  saved,
  action = "Save",
}: {
  form: Variables;
  saved: string;
  action?: string;
}) {
  const error = form.save.error ?? form.show.error;
  return (
    <>
      {form.done ? (
        <span className="mr-auto inline-flex items-center gap-1.5 text-sm text-muted-foreground">
          <CheckIcon className="size-3.5" />
          {saved}
        </span>
      ) : error ? (
        <span className="mr-auto text-sm text-destructive">{error.message}</span>
      ) : form.dirty ? null : (
        <span className="mr-auto text-sm text-muted-foreground">No changes to save</span>
      )}
      {form.dirty ? (
        <Button variant="outline" onClick={form.discard}>
          Discard
        </Button>
      ) : null}
      <Button onClick={() => form.save.mutate()} disabled={!form.dirty || form.save.isPending}>
        {form.save.isPending ? "Saving…" : action}
      </Button>
    </>
  );
}
