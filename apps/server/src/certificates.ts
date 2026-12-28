// Reads the HTTPS certificate of a domain the way a browser does, to say when it ends. Traefik
// renews certificates by itself; this shows when that stopped working.
import { connect } from "node:tls";

export interface CertificateInfo {
  /** When it stops being valid, or null when there is no valid certificate. */
  validTo: Date | null;
  error: string | null;
}
export type ReadCertificate = (hostname: string) => Promise<CertificateInfo>;

/** OpenSSL and Node codes for a certificate that does not verify. */
const CERTIFICATE_ERROR = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/;

export const readCertificate: ReadCertificate = (hostname) =>
  new Promise((resolve) => {
    const socket = connect({
      host: hostname,
      port: 443,
      servername: hostname,
      rejectUnauthorized: true,
    });
    const done = (info: CertificateInfo) => {
      socket.destroy();
      resolve(info);
    };
    socket.setTimeout(5000, () => done({ validTo: null, error: "It does not answer on port 443" }));
    socket.once("error", (error: NodeJS.ErrnoException) =>
      done({
        validTo: null,
        // It answered, but with a certificate a browser would refuse (expired, self signed,
        // for another name).
        error: CERTIFICATE_ERROR.test(error.code ?? "")
          ? "No valid certificate yet"
          : "It does not answer on port 443",
      }),
    );
    socket.once("secureConnect", () => {
      const validTo = new Date(socket.getPeerCertificate().valid_to);
      if (Number.isNaN(validTo.getTime())) {
        return done({ validTo: null, error: "No valid certificate yet" });
      }
      done({ validTo, error: null });
    });
  });

const KEEP_MS = 6 * 3_600_000;
/** A domain without a certificate is usually about to get one, so look again soon. */
const RETRY_MS = 60_000;

/** Remembers what it read, so opening a page does not connect to every domain again. */
export class Certificates {
  private readonly cache = new Map<string, { info: CertificateInfo; until: number }>();

  constructor(private readonly read: ReadCertificate = readCertificate) {}

  /** Reads it again the next time. */
  forget(hostname: string): void {
    this.cache.delete(hostname);
  }

  async get(hostname: string, now = Date.now()): Promise<CertificateInfo> {
    const hit = this.cache.get(hostname);
    if (hit && hit.until > now) return hit.info;
    const info = await this.read(hostname);
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(hostname, { info, until: now + (info.validTo ? KEEP_MS : RETRY_MS) });
    return info;
  }
}
