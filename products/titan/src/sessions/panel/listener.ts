import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequestGuard } from "@titan-design/daemon";
import { SessionsRefused } from "../find-session.js";
import { clean } from "../text.js";
import type { PanelAssets } from "./assets.js";
import { forkRequestSchema, jumpRequestSchema, panelStateSchema } from "./contract.js";
import type { SnapshotService } from "./snapshot-service.js";

const LOOPBACK = "127.0.0.1";
const TOKEN_BYTES = 16;
const BODY_LIMIT_BYTES = 4 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

const FIXED_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

interface Reply {
  status: number;
  type?: string;
  body?: string | Buffer;
}

const json = (status: number, value: unknown): Reply => ({ status, type: "application/json; charset=utf-8", body: JSON.stringify(value) });
const failure = (status: number, error: string): Reply => json(status, { error });

type Route = (request: IncomingMessage) => Promise<Reply>;

interface PanelListenerOptions {
  service: Pick<SnapshotService, "read" | "jump" | "fork">;
  assets: PanelAssets;
  /** Told of each internal error, which the client only learns happened. */
  onError: (error: unknown) => void;
}

interface PanelListener {
  /** Holds the token, so whoever has it can read the sessions and act on them. */
  url: string;
  close: () => Promise<void>;
}

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** Undefined once the body passes the limit, whatever length it declared. The rest is left unread. */
async function limitedBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Leaving the loop must not destroy the socket that the refusal is sent on.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > BODY_LIMIT_BYTES) return undefined;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function action(schema: typeof jumpRequestSchema, act: SnapshotService["jump"]): Route {
  return async (request) => {
    const text = await limitedBody(request);
    if (text === undefined) return failure(413, "The request is too large");
    const target = schema.safeParse(parsedJson(text));
    if (!target.success) return failure(400, "The request does not name a session");
    try {
      await act(target.data);
    } catch (error) {
      if (error instanceof SessionsRefused) return failure(409, clean(error.message));
      throw error;
    }
    return { status: 204 };
  };
}

function routesFor({ service, assets }: PanelListenerOptions): Map<string, Route> {
  const pages = [...assets].map(([name, asset]): [string, Route] => [`GET ${name}`, async () => ({ status: 200, ...asset })]);
  return new Map<string, Route>([
    ...pages,
    // Parsed on the way out too, so a field nobody meant to publish is never sent.
    ["GET state", async () => json(200, panelStateSchema.parse(await service.read()))],
    ["POST jump", action(jumpRequestSchema, (target) => service.jump(target))],
    ["POST fork", action(forkRequestSchema, (target) => service.fork(target))],
  ]);
}

/** Refuses a page from another site, on reads as well: `createRequestGuard` checks Origin only on writes. */
function requestCheck(port: () => number): (request: IncomingMessage) => Reply | null {
  const guard = createRequestGuard({ allowedHosts: [LOOPBACK], portOnly: true }, port);
  return ({ method = "", headers }) => {
    // The client header may not stand in for a missing Origin here: only the page sends actions.
    const refusal = guard({ method, host: headers.host, origin: headers.origin, client: null, contentType: headers["content-type"] });
    if (refusal !== null) return failure(refusal.status, refusal.message);
    const foreign = headers.origin !== undefined && headers.origin !== `http://${LOOPBACK}:${port()}`;
    return foreign ? failure(403, "Origin is not the panel's own") : null;
  };
}

function send(request: IncomingMessage, response: ServerResponse, { status, type, body }: Reply): void {
  // What is left of a refused body is not worth reading, so the connection ends with the answer.
  const ending = status >= 400 && !request.complete ? { connection: "close" } : {};
  response.writeHead(status, { ...FIXED_HEADERS, ...(type === undefined ? {} : { "content-type": type }), ...ending });
  response.end(body);
}

function answerer(options: PanelListenerOptions, token: string, port: () => number): Route {
  const routes = routesFor(options);
  const check = requestCheck(port);
  const expected = digest(token);
  return async (request) => {
    const refusal = check(request);
    if (refusal !== null) return refusal;
    const [, given = "", name = ""] = /^\/([^/]*)\/([^/]*)$/.exec(request.url ?? "") ?? [];
    const route = timingSafeEqual(digest(given), expected) ? routes.get(`${request.method} ${name}`) : undefined;
    return route === undefined ? failure(404, "Not found") : route(request);
  };
}

function boundPort(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the panel has no port");
  return address.port;
}

/** Serves the panel to this machine only, at a random port under a random path. */
export async function startPanelListener(options: PanelListenerOptions): Promise<PanelListener> {
  const token = randomBytes(TOKEN_BYTES).toString("hex");
  const answer = answerer(options, token, () => boundPort(server));
  const server = createServer({ requestTimeout: REQUEST_TIMEOUT_MS, headersTimeout: REQUEST_TIMEOUT_MS }, (request, response) => {
    const failed = (error: unknown): Reply => {
      // A client that hung up halfway is not an error of ours.
      if (!request.destroyed || request.complete) options.onError(error);
      return failure(500, "Something went wrong");
    };
    void answer(request).catch(failed).then((reply) => send(request, response, reply));
  });
  server.listen(0, LOOPBACK);
  await once(server, "listening");
  return {
    url: `http://${LOOPBACK}:${boundPort(server)}/${token}/`,
    close: async () => {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
