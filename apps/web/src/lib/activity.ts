import type { ActivityEntry } from "@nocap/shared";

/** `*` becomes the name of the thing, when the entry has it. */
const TEXT: Record<string, string> = {
  "setup.completed": "Set up the panel",
  "auth.login": "Signed in",
  "auth.logout": "Signed out",
  "auth.login_failed": "Failed sign-in",
  "auth.confirm_failed": "Failed to confirm an action",
  "security.password_changed": "Changed the password",
  "security.totp_enabled": "Turned on two-factor codes",
  "security.totp_disabled": "Turned off two-factor codes",
  "security.passkey_added": "Added the passkey *",
  "security.passkey_removed": "Removed the passkey *",
  "security.recovery_codes_created": "Made new recovery codes",
  "security.session_ended": "Signed out another session",
  "security.sessions_ended": "Signed out all other sessions",
  "security.access_changed": "Changed the allowed addresses",
  "security.access_reset": "Reset the account from the server",
  "settings.updated": "Changed the panel address",
  "alerts.updated": "Changed the alert webhook",
  "alert_channel.created": "Added * to the places that get alerts",
  "alert_channel.deleted": "Removed * from the places that get alerts",
  "alert_rule.created": "Added an alert rule",
  "alert_rule.updated": "Changed an alert rule",
  "alert_rule.deleted": "Deleted an alert rule",
  "alert_quiet.updated": "Changed the quiet hours",
  "address_check.created": "Started checking *",
  "address_check.deleted": "Stopped checking *",
  "git_provider.created": "Connected the Git account *",
  "git_provider.deleted": "Removed the Git account *",
  "project.created": "Created the project *",
  "project.updated": "Changed the project *",
  "project.deleted": "Deleted the project *",
  "application.created": "Created the app *",
  "application.updated": "Changed the app *",
  "application.deleted": "Deleted the app *",
  "application.start": "Started the app *",
  "application.stop": "Stopped the app *",
  "application.restart": "Restarted the app *",
  "application.deploy_token_viewed": "Showed the deploy hook of *",
  "application.deploy_token_reset": "Made a new deploy hook for *",
  "deployment.created": "Deployed *",
  "deployment.went_back": "Went back to an older version of *",
  "domain.created": "Added the domain *",
  "domain.updated": "Changed the domain *",
  "domain.deleted": "Removed the domain *",
  "env.viewed": "Showed the variable values of *",
  "env.updated": "Changed the variables of *",
  "shared_vars.viewed": "Showed the shared variables of *",
  "shared_vars.updated": "Changed the shared variables of *",
  "database.created": "Created the database *",
  "database.deleted": "Deleted the database *",
  "database.start": "Started the database *",
  "database.stop": "Stopped the database *",
  "database.restart": "Restarted the database *",
  "database.connection_viewed": "Showed the password of the database *",
  "database.linked": "Linked the database *",
  "database.unlinked": "Unlinked the database *",
};

const FAILED = new Set(["auth.login_failed", "auth.confirm_failed", "security.access_reset"]);

/** One line in plain words for an entry of the activity log. */
export function describeActivity(entry: Pick<ActivityEntry, "action" | "metadata">): {
  text: string;
  warn: boolean;
} {
  const { action, metadata } = entry;
  const detail = (key: string) =>
    typeof metadata?.[key] === "string" ? (metadata[key] as string) : "";
  const newDevice = action === "auth.login" && metadata?.newDevice === true;
  const known = TEXT[action];
  let text = known
    ? known.replace("*", detail("name") || detail("hostname")).trim()
    : action.replace(/[._]/g, " ");
  if (action === "auth.login" && detail("device")) {
    text += ` from ${newDevice ? "a new device, " : ""}${detail("device")}`;
  }
  return { text, warn: newDevice || FAILED.has(action) };
}
