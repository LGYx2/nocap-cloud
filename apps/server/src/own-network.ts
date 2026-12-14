// The panel joins every project's network to check that apps answer. That must not let the apps
// reach the panel, so it only answers on loopback and on the network it shares with its database.
import type { Server } from "node:http";
import { connect } from "node:net";

const plain = (address: string | undefined) => (address ?? "").replace(/^::ffff:/, "");

/** The address this container has on the database's network. */
function ownAddress(databaseUrl: string): Promise<string> {
  const { hostname, port } = new URL(databaseUrl);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: hostname, port: Number(port) || 5432, timeout: 10_000 });
    socket.on("connect", () => {
      resolve(plain(socket.localAddress));
      socket.destroy();
    });
    socket.on("timeout", () => socket.destroy(new Error("The database did not answer")));
    socket.on("error", reject);
  });
}

export async function answerOnlyOnOwnNetwork(server: Server, databaseUrl: string): Promise<void> {
  const own = await ownAddress(databaseUrl);
  server.on("connection", (socket) => {
    const address = plain(socket.localAddress);
    if (address !== own && address !== "::1" && !address.startsWith("127.")) socket.destroy();
  });
}
