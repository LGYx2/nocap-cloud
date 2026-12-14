import type { ApiError } from "@nocap/shared";

/** An API call that answered with an error status. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** True in the demo build, where a fake API in the browser replaces the server. */
export const DEMO = import.meta.env.VITE_DEMO === "true";

interface Options {
  method?: string;
  body?: unknown;
}

/** The server wants to know it is still the same person before it goes ahead. */
class ConfirmRequiredError extends ApiRequestError {}

/** Asks the person to confirm. Resolves to false when they close the dialog. */
type ConfirmHandler = () => Promise<boolean>;
let confirmHandler: ConfirmHandler | null = null;
export function setConfirmHandler(handler: ConfirmHandler | null): void {
  confirmHandler = handler;
}

/** One API call. When the server asks for a confirmation, gets it and repeats the call. */
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  try {
    return await request<T>(path, options);
  } catch (error) {
    if (!(error instanceof ConfirmRequiredError) || !confirmHandler) throw error;
    if (!(await confirmHandler())) throw new ApiRequestError(error.status, "Not confirmed.");
    return request<T>(path, options);
  }
}

function toError(status: number, data: unknown): ApiRequestError {
  const body = (data ?? {}) as Partial<ApiError>;
  const Kind = body.confirm ? ConfirmRequiredError : ApiRequestError;
  return new Kind(status, body.error ?? `Request failed with status ${status}`, body.fields);
}

async function request<T>(path: string, options: Options): Promise<T> {
  // Checked inline (not through DEMO) so the bundler drops the demo code from the normal build.
  if (import.meta.env.VITE_DEMO === "true") {
    const { demoRequest } = await import("./demo");
    const { status, data } = await demoRequest(options.method ?? "GET", path, options.body);
    if (status >= 400) throw toError(status, data);
    return data as T;
  }

  const response = await fetch(path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    headers: options.body === undefined ? undefined : { "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  if (response.status === 204) return undefined as T;

  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toError(response.status, data);
  return data as T;
}
