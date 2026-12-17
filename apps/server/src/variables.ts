import type { SecretBox } from "./crypto";
import { HttpError } from "./http";

interface Saved {
  key: string;
  valueEnc: string;
}

/**
 * The encrypted values to store for what the panel sent. It does not know the values it has not
 * shown, so it sends only their names, and those keep what is already saved.
 */
export function sealVariables(
  vars: Array<{ key: string; value?: string | null }>,
  saved: Saved[],
  box: SecretBox,
): Saved[] {
  const old = new Map(saved.map((row) => [row.key, row.valueEnc]));
  return vars.map(({ key, value }) => {
    const valueEnc = value == null ? old.get(key) : box.seal(value);
    if (valueEnc === undefined) throw new HttpError(400, `Enter a value for ${key}.`);
    return { key, valueEnc };
  });
}
