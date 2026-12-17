import type { LinkedVariable } from "@nocap/shared";
import { ENV_VARS_MAX } from "@nocap/shared/constants";
import { type DragEvent, useRef, useState } from "react";
import { parseDotenv, planImport, type Variable } from "../lib/dotenv";
import { plural } from "../lib/format";
import { Dialog } from "./dialog";
import { Button, cn } from "./ui";

const MAX_FILE = 1024 * 1024;

/** Reads a .env file, and shows what it would change before anything does. */
export function ImportVariables({
  name,
  saved,
  linked,
  onImport,
  onClose,
}: {
  name: string;
  /** Names the app has already. */
  saved: string[];
  linked: LinkedVariable[];
  onImport: (vars: Variable[]) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string>();
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const plan = planImport(parseDotenv(text), saved, linked);
  const count = (action: string) => plan.filter((v) => v.action === action).length;
  const chosen = plan.filter((v) => v.action !== "skip");
  const summary = [
    count("new") ? `${count("new")} new` : null,
    count("replace") ? `${count("replace")} replaced` : null,
    count("skip") ? `${count("skip")} skipped` : null,
  ].filter(Boolean);

  const read = (chosenFile: File | undefined) => {
    if (!chosenFile) return;
    if (chosenFile.size > MAX_FILE) return setProblem("That file is too large for a .env file.");
    setProblem(undefined);
    chosenFile.text().then(setText, () => setProblem("That file could not be read."));
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    read(event.dataTransfer.files[0]);
  };

  return (
    <Dialog open onClose={onClose} title={`Import into ${name}`} size="xl">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <p className="-mt-2 text-sm text-muted-foreground">
          Paste the text, drop a file or{" "}
          <button
            type="button"
            onClick={() => file.current?.click()}
            className="font-medium text-foreground underline underline-offset-[3px]"
          >
            choose one
          </button>
          . Nothing changes until you save.
        </p>
        <input
          ref={file}
          type="file"
          hidden
          onChange={(event) => {
            read(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <div className="mt-5 grid grid-cols-1 gap-6 sm:grid-cols-2">
          <label className="block min-w-0 text-sm font-medium">
            Contents of the .env file
            <textarea
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={14}
              placeholder={"DATABASE_URL=postgres://...\nAPI_KEY=..."}
              className={cn(
                "mt-2 block w-full rounded-lg border border-input bg-field p-3 font-mono text-xs leading-relaxed font-normal outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
                over && "border-ring ring-[3px] ring-ring/50",
              )}
              spellCheck={false}
              autoFocus
            />
          </label>
          <section className="min-w-0">
            <h3 className="text-sm font-semibold">What will happen</h3>
            {plan.length === 0 ? (
              <p className="mt-2 border-t pt-2.5 text-[13px] text-muted-foreground">
                {text.trim()
                  ? "No variables found. Each line looks like NAME=value."
                  : "Each variable shows here, with what importing it does."}
              </p>
            ) : (
              <ul className="mt-2 max-h-[19rem] divide-y overflow-y-auto border-t text-[13px]">
                {plan.map((v) => (
                  <li
                    key={v.key}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2.5 pr-1"
                  >
                    <span className="min-w-0 font-mono text-xs break-all">{v.key}</span>
                    <span
                      className={
                        v.action === "replace"
                          ? "text-amber-800 dark:text-amber-300"
                          : "text-muted-foreground"
                      }
                    >
                      {v.action === "replace"
                        ? "Replaces the current value"
                        : v.action === "new"
                          ? "New"
                          : "Skipped"}
                    </span>
                    <span className="basis-full text-muted-foreground">{v.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <div className="mt-6 flex flex-wrap items-center justify-end gap-2 text-sm">
          <span
            className={cn("mr-auto", problem ? "text-destructive" : "text-muted-foreground")}
            role="status"
          >
            {problem ??
              (saved.length + count("new") > ENV_VARS_MAX
                ? `An app can have up to ${ENV_VARS_MAX} variables`
                : summary.join(", "))}
          </span>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={chosen.length === 0}
            onClick={() => {
              onImport(chosen.map(({ key, value }) => ({ key, value })));
              onClose();
            }}
          >
            {chosen.length ? `Import ${plural(chosen.length, "variable")}` : "Import"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
