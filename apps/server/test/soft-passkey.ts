// A passkey device in software, so tests can go through real registrations and signatures.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64url");
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
}
const cbor = {
  int: (n: number) => (n < 0 ? head(1, -1 - n) : head(0, n)),
  bytes: (data: Buffer) => Buffer.concat([head(2, data.length), data]),
  text: (text: string) => Buffer.concat([head(3, Buffer.byteLength(text)), Buffer.from(text)]),
  map: (pairs: Array<[Buffer, Buffer]>) => Buffer.concat([head(5, pairs.length), ...pairs.flat()]),
};

export class SoftPasskey {
  private counter = 0;

  constructor(
    private readonly rpId: string,
    private readonly origin: string,
    /** Off: the device did not check the person (no fingerprint, face or PIN). */
    private readonly verifiesUser = true,
    readonly id = randomBytes(32),
    private readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" }),
  ) {}

  /** The same key used in another place, as a phishing site or a careless device would. */
  misused(change: { rpId?: string; origin?: string; verifiesUser?: boolean }): SoftPasskey {
    return new SoftPasskey(
      change.rpId ?? this.rpId,
      change.origin ?? this.origin,
      change.verifiesUser ?? this.verifiesUser,
      this.id,
      this.keys,
    );
  }

  private authData(attested: Buffer | null): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(++this.counter);
    const flags = 1 | (this.verifiesUser ? 4 : 0) | (attested ? 64 : 0);
    return Buffer.concat([
      sha256(this.rpId),
      Buffer.from([flags]),
      counter,
      attested ?? Buffer.alloc(0),
    ]);
  }

  private clientData(type: string, challenge: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin }));
  }

  create(options: { challenge: string }) {
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    const cose = cbor.map([
      [cbor.int(1), cbor.int(2)],
      [cbor.int(3), cbor.int(-7)],
      [cbor.int(-1), cbor.int(1)],
      [cbor.int(-2), cbor.bytes(Buffer.from(jwk.x ?? "", "base64url"))],
      [cbor.int(-3), cbor.bytes(Buffer.from(jwk.y ?? "", "base64url"))],
    ]);
    const length = Buffer.from([0, this.id.length]);
    const authData = this.authData(Buffer.concat([Buffer.alloc(16), length, this.id, cose]));
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.clientData("webauthn.create", options.challenge)),
        attestationObject: b64(
          cbor.map([
            [cbor.text("fmt"), cbor.text("none")],
            [cbor.text("attStmt"), cbor.map([])],
            [cbor.text("authData"), cbor.bytes(authData)],
          ]),
        ),
        transports: ["internal"],
      },
    };
  }

  get(options: { challenge: string }) {
    const clientData = this.clientData("webauthn.get", options.challenge);
    const authData = this.authData(null);
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(
          sign("sha256", Buffer.concat([authData, sha256(clientData)]), this.keys.privateKey),
        ),
      },
    };
  }
}
