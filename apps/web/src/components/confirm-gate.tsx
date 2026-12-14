import { lazy, Suspense, useEffect, useState } from "react";
import { setConfirmHandler } from "../api";

const ConfirmDialog = lazy(() =>
  import("./confirm-dialog").then((m) => ({ default: m.ConfirmDialog })),
);

/**
 * When the server asks to confirm who is there, `api()` waits here for the answer and then repeats
 * the request. Requests that ask at the same time share one dialog.
 */
export function ConfirmGate() {
  const [waiting, setWaiting] = useState<{ done: (confirmed: boolean) => void } | null>(null);

  useEffect(() => {
    let open: Promise<boolean> | null = null;
    setConfirmHandler(() => {
      open ??= new Promise<boolean>((resolve) => setWaiting({ done: resolve })).finally(() => {
        open = null;
        setWaiting(null);
      });
      return open;
    });
    return () => setConfirmHandler(null);
  }, []);

  if (!waiting) return null;
  return (
    <Suspense fallback={null}>
      <ConfirmDialog onDone={waiting.done} />
    </Suspense>
  );
}
