import { type ReactNode, useState } from "react";
import { CheckIcon } from "./icons";
import { Button, cn } from "./ui";

/** A card with a title, optional description and an optional footer bar for actions. */
export function Panel({
  title,
  description,
  actions,
  children,
  footer,
  danger,
  className,
}: {
  title: string;
  description?: ReactNode;
  /** Buttons beside the title. */
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  danger?: boolean;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "overflow-hidden rounded-2xl border bg-card",
        danger && "border-destructive/40",
        className,
      )}
    >
      <div className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0 flex-[1_1_14rem]">
            <h3 className={cn("text-sm font-semibold", danger && "text-destructive")}>{title}</h3>
            {description ? (
              <p className="mt-1 text-sm text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
        </div>
        <div className="mt-4">{children}</div>
      </div>
      {footer ? (
        <div className="flex flex-wrap items-center justify-end gap-3 border-t bg-muted/40 px-5 py-3">
          {footer}
        </div>
      ) : null}
    </section>
  );
}

/** Browsers offer the clipboard only over HTTPS, and on the VPN the panel is on plain http. */
async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  // Inside an open dialog, only elements of that dialog can be selected.
  (document.querySelector("dialog[open]") ?? document.body).append(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

/** A copy button that confirms for a moment after copying. */
export function CopyButton({
  value,
  label = "Copy",
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      className={className}
      onClick={() => {
        void copyText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <CheckIcon /> : null}
      {copied ? "Copied" : label}
    </Button>
  );
}
