import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { migrationsFolder, schema } from "@nocap/db";
import { buildApp } from "./app";
import { setUpAudit } from "./audit";
import { deleteExpiredSessions } from "./auth/sessions";
import { loadConfig } from "./config";
import { answerOnlyOnOwnNetwork } from "./own-network";
import { resetAccess } from "./reset-access";

const config = loadConfig();

const logger =
  config.NODE_ENV === "development"
    ? { level: config.LOG_LEVEL, transport: { target: "pino-pretty" } }
    : { level: config.LOG_LEVEL };

const client = postgres(config.DATABASE_URL, { max: 10, onnotice: () => {} });
const db = drizzle(client, { schema });

await migrate(db, { migrationsFolder });

if (process.argv[2] === "reset-access") {
  setUpAudit(db, config.NOCAP_SECRET);
  const reset = await resetAccess(db);
  console.log(
    reset
      ? `\nSign in with:\n  Email     ${reset.email}\n  Password  ${reset.password}\n\n` +
          "Two-factor sign in, passkeys, the address list and all sessions were cleared.\n" +
          "Change the password and add a passkey again in Security.\n"
      : "There is no account yet. Open the panel to create one.",
  );
  await client.end({ timeout: 5 });
  process.exit(0);
}

const app = await buildApp({ db, config }, logger);
await app.deployer.recover();
await app.databases.recover();
await app.domains.start();
// One reading a minute; the first one right away so the charts are not empty.
app.monitor.start();
void app.monitor.tick();

const cleanup = setInterval(
  () => {
    deleteExpiredSessions(db, config.SESSION_IDLE_DAYS).catch((err: unknown) =>
      app.log.error({ err }, "session cleanup failed"),
    );
  },
  60 * 60 * 1000,
);
cleanup.unref();

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, "shutting down");
  clearInterval(cleanup);
  await app.close();
  await client.end({ timeout: 5 });
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

if (config.OWN_NETWORK_ONLY) await answerOnlyOnOwnNetwork(app.server, config.DATABASE_URL);
await app.listen({ host: config.HOST, port: config.PORT });
app.log.info({ version: config.NOCAP_VERSION }, "Nocap Cloud is running");
