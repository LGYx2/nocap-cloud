// Plain constants with no dependencies, safe to import from the browser.

/** Minimum password length for the admin account. */
export const PASSWORD_MIN_LENGTH = 12;

/** Limits for project names and descriptions, shared by the API and the panel forms. */
export const PROJECT_NAME_MAX = 60;
export const PROJECT_DESCRIPTION_MAX = 200;

/** Limits for applications and their environment variables. */
export const APP_NAME_MAX = 60;
export const ENV_KEY_MAX = 128;
export const ENV_VALUE_MAX = 8000;
export const ENV_VARS_MAX = 200;

/** How far back the logs of every service go. */
export const LOG_RANGES = ["15m", "1h", "24h", "7d"] as const;
export type LogRange = (typeof LOG_RANGES)[number];

/**
 * Can the app go back to this deployment? It must have been live once, with an image that is not
 * the one that is live now.
 */
export const canGoBack = (
  deployment: { status: string; imageTag: string | null },
  live: { imageTag: string | null } | undefined,
): boolean =>
  deployment.status === "superseded" &&
  deployment.imageTag !== null &&
  deployment.imageTag !== live?.imageTag;

/** Frameworks copy variables with these names into the pages they build, for everyone to read. */
export const isPublicVariable = (name: string): boolean =>
  /^(NEXT_PUBLIC|NUXT_PUBLIC|EXPO_PUBLIC|PUBLIC|VITE|REACT_APP|GATSBY)_/.test(name);
