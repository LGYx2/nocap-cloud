// Passes Docker API requests on to the real daemon after checking them against the rules.
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
} from "node:http";
import type { Duplex } from "node:stream";
import {
  isStackContainer,
  mayStream,
  OWN_LABELS,
  PROXY_CONTAINER,
  RefusedError,
  type Verdict,
} from "./rules";

export interface GuardOptions {
  rule: (method: string, url: string) => Verdict;
  /** Where the real daemon listens: a unix socket, or a port in tests. */
  daemon: { socketPath: string } | { host: string; port: number };
  log: (line: string) => void;
}

interface Container {
  /** With a slash in front. */
  Name?: string;
  Config?: { Labels?: Record<string, string> | null; Env?: string[] | null };
}

const OFFERED = "x-docker-expose-session-grpc-method";
const MAX_BODY = 4 * 1024 * 1024;

async function readAll(stream: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new RefusedError("the request is too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * Headers for a stream to the daemon. A build names each thing it offers in a header of its own,
 * all with the same name. Node joins those into one line, which Docker does not split again.
 */
function streamHeaders(request: IncomingMessage): OutgoingHttpHeaders {
  const offered = request.headersDistinct[OFFERED];
  return offered ? { ...request.headers, [OFFERED]: offered } : request.headers;
}

export function createGuard({ rule, daemon, log }: GuardOptions): Server {
  const inspect = (id: string): Promise<{ status: number; container: Container | null }> =>
    new Promise((resolve, reject) => {
      const call = httpRequest({ ...daemon, path: `/containers/${id}/json` }, (response) => {
        const status = response.statusCode ?? 500;
        readAll(response).then((body) => {
          const container = status === 200 ? (JSON.parse(body.toString()) as Container) : null;
          resolve({ status, container });
        }, reject);
      });
      call.on("error", reject);
      call.end();
    });

  /** Throws unless Nocap started the container. One that is gone passes: Docker answers 404. */
  async function requireOwn(id: string, orProxy = false): Promise<void> {
    const { status, container } = await inspect(id);
    if (status === 404) return;
    // No other container can take this name while Traefik has it.
    if (orProxy && container?.Name === `/${PROXY_CONTAINER}`) return;
    const labels = container?.Config?.Labels ?? {};
    if (!OWN_LABELS.some((label) => labels[label])) {
      throw new RefusedError(`container ${id} was not started by Nocap`);
    }
  }

  /** Throws when the request is not allowed. Returns a replacement body when there is one. */
  async function check(request: IncomingMessage): Promise<{ body?: Buffer; redact?: boolean }> {
    // Docker also reads parameters from form bodies, which the rules do not look at.
    if (/form/i.test(request.headers["content-type"] ?? "")) throw new RefusedError("form bodies");
    const verdict = rule(request.method ?? "", request.url ?? "");
    switch (verdict.kind) {
      case "allow":
        return {};
      case "refuse":
        throw new RefusedError(verdict.reason);
      case "inspect":
        return { redact: true };
      case "own-container":
        await requireOwn(verdict.id, verdict.orProxy);
        return {};
      case "body": {
        let parsed: unknown;
        try {
          parsed = JSON.parse((await readAll(request)).toString());
        } catch (err) {
          if (err instanceof RefusedError) throw err;
          throw new RefusedError("the body is not JSON");
        }
        const checked = verdict.check(parsed);
        if (verdict.container) {
          const name = (checked as { Container: string }).Container;
          if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) throw new RefusedError("bad container");
          if (!isStackContainer(name)) await requireOwn(name);
        }
        return { body: Buffer.from(JSON.stringify(checked)) };
      }
    }
  }

  function explain(request: IncomingMessage, err: unknown): { status: number; message: string } {
    const refused = err instanceof RefusedError;
    const message = err instanceof Error ? err.message : "failed";
    if (refused) log(`refused ${request.method} ${request.url?.split("?")[0]}: ${message}`);
    return refused
      ? { status: 403, message: `Nocap's Docker guard refused this: ${message}` }
      : { status: 502, message: `Docker is not reachable: ${message}` };
  }

  const server = createServer((request, response) => {
    const failed = (err: unknown) => {
      const { status, message } = explain(request, err);
      if (response.headersSent) return response.destroy();
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ message }));
    };

    check(request)
      .then(({ body, redact }) => {
        const headers = { ...request.headers };
        if (body) {
          delete headers["transfer-encoding"];
          headers["content-length"] = String(body.length);
        }
        const call = httpRequest(
          { ...daemon, method: request.method, path: request.url, headers },
          (answer) => {
            if (redact && answer.statusCode === 200 && request.method === "GET") {
              readAll(answer)
                .then((raw) => {
                  const container = JSON.parse(raw.toString()) as Container;
                  if (container.Config) container.Config.Env = [];
                  response.writeHead(200, { "content-type": "application/json" });
                  response.end(JSON.stringify(container));
                })
                .catch(failed);
              return;
            }
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            // Logs and stats can stay quiet for a long time; send the headers right away.
            response.flushHeaders();
            answer.pipe(response);
            answer.on("error", () => response.destroy());
          },
        );
        call.on("error", failed);
        response.on("close", () => call.destroy());
        if (body) call.end(body);
        else request.pipe(call);
      })
      .catch(failed);
  });

  // `docker build` and `docker run` without --detach turn their connection into a raw stream.
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const failed = (err: unknown) => {
      const { status, message } = explain(request, err);
      const body = JSON.stringify({ message });
      socket.end(
        `HTTP/1.1 ${status} Refused\r\nContent-Type: application/json\r\n` +
          `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
    };
    const headerText = (answer: IncomingMessage) => {
      let text = `HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\n`;
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        text += `${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}\r\n`;
      }
      return `${text}\r\n`;
    };
    socket.on("error", () => socket.destroy());

    // Answers of other calls may need changes on the way back, which a raw stream would skip.
    const allowed = mayStream(request.method ?? "", request.url ?? "")
      ? check(request)
      : Promise.reject(new RefusedError("this call cannot be a stream"));
    allowed
      .then(() => {
        const call = httpRequest({
          ...daemon,
          method: request.method,
          path: request.url,
          headers: streamHeaders(request),
        });
        call.on("upgrade", (answer, upstream, first) => {
          socket.write(headerText(answer));
          if (first.length > 0) socket.write(first);
          if (head.length > 0) upstream.write(head);
          upstream.on("error", () => socket.destroy());
          socket.on("close", () => upstream.destroy());
          socket.pipe(upstream);
          upstream.pipe(socket);
        });
        call.on("response", (answer) => {
          // The daemon said no to the stream, for example because the container is gone.
          readAll(answer)
            .then((content) => {
              socket.end(
                `HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\n` +
                  `Content-Type: application/json\r\nContent-Length: ${content.length}\r\n` +
                  `Connection: close\r\n\r\n${content.toString()}`,
              );
            })
            .catch(failed);
        });
        call.on("error", failed);
        call.end();
      })
      .catch(failed);
  });

  // Log streams and builds run for as long as they need.
  server.requestTimeout = 0;
  server.timeout = 0;
  return server;
}
