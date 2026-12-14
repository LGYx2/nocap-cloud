import { isPublicVariable } from "@nocap/shared/constants";

export interface Variable {
  key: string;
  value: string;
}

const CLOSED = /^(["'`])([\s\S]*)\1\s*(?:#[^"'`]*)?$/;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t" };

/**
 * Reads KEY=value lines, as in a .env file. A value in quotes can have more than one line, and \n
 * in double quotes is a line break. A name that comes twice has its last value.
 */
export function parseDotenv(text: string): Variable[] {
  const vars = new Map<string, string>();
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(lines[i] ?? "");
    if (!match) continue;
    const key = match[1] ?? "";
    let raw = (match[2] ?? "").trim();
    if (/^["'`]/.test(raw)) {
      // Goes on until the line with the closing quote. Without one, only this line counts.
      for (let end = i, all = raw; end < lines.length; all += `\n${lines[++end] ?? ""}`) {
        if (all.length < 2 || !CLOSED.test(all)) continue;
        raw = all;
        i = end;
        break;
      }
    }
    const quoted = CLOSED.exec(raw);
    if (!quoted) vars.set(key, raw.replace(/(^|\s+)#.*$/, ""));
    else if (quoted[1] === '"') {
      vars.set(
        key,
        (quoted[2] ?? "").replace(/\\([nrt"\\])/g, (_, c: string) => ESCAPES[c] ?? c),
      );
    } else vars.set(key, quoted[2] ?? "");
  }
  return [...vars].map(([key, value]) => ({ key, value }));
}

/** Names that hosts set on their own. They describe the old host, so they are wrong here. */
const OLD_HOST = /^(CI|((NEXT|NUXT)_PUBLIC_)?VERCEL(_\w+)?|NETLIFY(_\w+)?|RENDER(_\w+)?|DYNO)$/;

export interface ImportedVariable extends Variable {
  action: "new" | "replace" | "skip";
  detail: string;
}

/** What importing each variable does to the ones an app has already. */
export function planImport(
  vars: Variable[],
  saved: string[],
  linked: Array<{ variable: string; databaseName: string }>,
): ImportedVariable[] {
  return vars.map((v) => {
    const link = linked.find((l) => l.variable === v.key);
    if (link) {
      return {
        ...v,
        action: "skip",
        detail: `Already set by ${link.databaseName}. The old address is not used.`,
      };
    }
    if (OLD_HOST.test(v.key)) {
      return { ...v, action: "skip", detail: "Set by the old host. It has no use here." };
    }
    return {
      ...v,
      action: saved.includes(v.key) ? "replace" : "new",
      detail: isPublicVariable(v.key) ? "Build and running app" : "Running app only",
    };
  });
}
