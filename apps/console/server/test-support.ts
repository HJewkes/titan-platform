import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import path from "node:path";
import { format } from "node:util";
import { SESSION_COOKIE } from "@titan-design/daemon";
import { EXIT, errorEnvelope, successEnvelope, type JsonEnvelope } from "@titan-design/registry";
import { z } from "zod";
import { importRound } from "./round-import.js";
import { buildIdOf } from "./storybook-build.js";

const RPC_PREFIX = "/rpc/";

export interface FakeDaemon {
  port: number;
  close(): Promise<void>;
}

const closeServer = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

/** The port a listening TCP server is bound to. */
export function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The server is not listening on a TCP port");
  return address.port;
}

const carries = <T>(data: unknown, keys: readonly string[]): data is T => typeof data === "object" && data !== null && keys.every((key) => key in data);

/** A successful envelope's data, once it carries the named top-level keys; anything else fails the test here. */
export function dataWith<T>(envelope: JsonEnvelope<unknown> | undefined, ...keys: [string, ...string[]]): T {
  if (envelope?.ok && carries<T>(envelope.data, keys)) return envelope.data;
  throw new Error(`Expected data with ${keys.join(", ")}, got ${JSON.stringify(envelope)}`);
}

/** Answers one `POST /rpc/<command>`; a throw becomes a failure envelope, with the error's numeric `code` when it has one. */
export type RpcAnswer = (command: string, args: Record<string, unknown>) => unknown;

async function answerRpc(req: IncomingMessage, command: string, rpc: RpcAnswer): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  try {
    return successEnvelope(rpc(command, z.record(z.string(), z.unknown()).parse(JSON.parse(Buffer.concat(chunks).toString() || "{}"))));
  } catch (err) {
    const code = err instanceof Error && "code" in err && typeof err.code === "number" ? err.code : EXIT.USAGE;
    return errorEnvelope(err instanceof Error ? err.message : String(err), code);
  }
}

/** A loopback server that answers `GET /health` the way a titan daemon does, `POST /rpc/<command>` when given `rpc`, and 404 for anything else. */
export async function startFakeDaemon(health: unknown, rpc?: RpcAnswer): Promise<FakeDaemon> {
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const command = req.method === "POST" && req.url?.startsWith(RPC_PREFIX) ? decodeURIComponent(req.url.slice(RPC_PREFIX.length)) : undefined;
    if (command !== undefined && rpc) void answerRpc(req, command, rpc).then((envelope) => send(200, envelope));
    else if (req.url === "/health") send(200, health);
    else send(404, { ok: false });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: portOf(server), close: () => closeServer(server) };
}

/** A loopback port nothing listens on: bound once, then released. */
export async function closedPort(): Promise<number> {
  const daemon = await startFakeDaemon({});
  await daemon.close();
  return daemon.port;
}

interface FakeBrokerData {
  token: string;
  sessions: unknown[];
  items: unknown[];
  queue?: unknown[];
  brokerUptimeMs?: number;
}

export interface FakeBroker extends FakeDaemon {
  /** Every request as `METHOD url`, so a test can prove a read never wrote. */
  requests: string[];
  /** The length of each response body, in request order. */
  responseBytes: number[];
}

function brokerBody(route: string | undefined, data: FakeBrokerData): unknown {
  if (route === "/api/sessions") return { sessions: data.sessions, brokerUptimeMs: data.brokerUptimeMs ?? 60_000 };
  if (route === "/api/history") return { items: data.items };
  if (route === "/api/queue") return { items: data.queue ?? [] };
  return null;
}

/** A loopback agent-chat broker: `/api/sessions`, `/api/history` and `/api/queue` behind the token header, 401 without it. */
export async function startFakeBroker(data: FakeBrokerData): Promise<FakeBroker> {
  const requests: string[] = [];
  const responseBytes: number[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const authorized = req.headers["x-agent-chat-token"] === data.token;
    const body = brokerBody((req.url ?? "").split("?")[0], data);
    res.writeHead(!authorized ? 401 : body ? 200 : 404, { "content-type": "application/json" });
    const text = JSON.stringify(authorized && body ? body : { error: "nope" });
    responseBytes.push(text.length);
    res.end(text);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // A request abandoned mid-Promise.all leaves a keep-alive socket that would hold close() open.
  const close = (): Promise<void> => {
    server.closeAllConnections();
    return closeServer(server);
  };
  return { port: portOf(server), close, requests, responseBytes };
}

export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** What an HTTPS request trusts: the test certificate, and the name to verify it against. */
interface ClientTls {
  ca: string;
  servername: string;
}

/** A raw request, so a test sets the Host and Origin headers that fetch would fill in itself. HTTPS when `tls` is given. */
export function send(address: string, port: number, method: string, route: string, headers: Record<string, string> = {}, body?: string, tls?: ClientTls): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const options = { host: address, port, path: route, method, headers };
    const onResponse = (res: IncomingMessage): void => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    };
    const req = tls ? httpsRequest({ ...options, ...tls }, onResponse) : request(options, onResponse);
    req.on("error", reject);
    req.end(body);
  });
}

export function sessionCookie(reply: Reply): string | undefined {
  const cookies = [reply.headers["set-cookie"] ?? []].flat();
  return cookies.find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
}

export interface SelfSignedPair {
  certFile: string;
  keyFile: string;
  /** The PEM certificate, for a client's `ca` option. */
  cert: string;
}

/** A one-day self-signed pair in `dir` covering each DNS name and IP, the key at 0600: what `tailscale cert` leaves, for a test. */
export function writeSelfSignedCert(dir: string, names: readonly string[]): SelfSignedPair {
  const certFile = path.join(dir, "lan.crt");
  const keyFile = path.join(dir, "lan.key");
  const san = names.map((name) => (isIP(name) ? `IP:${name}` : `DNS:${name}`)).join(",");
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1", "-subj", `/CN=${names[0]}`, "-addext", `subjectAltName=${san}`], { stdio: "ignore" });
  chmodSync(keyFile, 0o600);
  return { certFile, keyFile, cert: readFileSync(certFile, "utf8") };
}

const box = (type: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(8 + body.length);
  return Buffer.concat([size, Buffer.from(type, "latin1"), body]);
};

function trackHeader(width: number, height: number, quarterTurn: boolean): Buffer {
  const body = Buffer.alloc(84);
  const [a, b, c, d] = quarterTurn ? [0, 0x10000, -0x10000, 0] : [0x10000, 0, 0, 0x10000];
  body.writeInt32BE(a, 40);
  body.writeInt32BE(b, 44);
  body.writeInt32BE(c, 52);
  body.writeInt32BE(d, 56);
  body.writeInt32BE(0x40000000, 72);
  body.writeUInt32BE(width * 65536, 76);
  body.writeUInt32BE(height * 65536, 80);
  return box("tkhd", body);
}

const handlerBox = (handler: string) => box("hdlr", Buffer.alloc(8), Buffer.from(handler, "latin1"), Buffer.alloc(13));

interface SyntheticVideo {
  durationS?: number;
  width?: number;
  height?: number;
  audio?: boolean;
  /** Bytes in the media payload, so two otherwise equal fixtures can differ. */
  payload?: string;
}

/** An mp4 with only the boxes a header parser reads, and a `moov` after `mdat` as an unoptimised render has. */
export function syntheticMp4({ durationS = 2, width = 64, height = 36, audio = false, payload = "frames", quarterTurn = false }: SyntheticVideo & { quarterTurn?: boolean } = {}): Buffer {
  const movieHeader = Buffer.alloc(100);
  movieHeader.writeUInt32BE(1000, 12);
  movieHeader.writeUInt32BE(Math.round(durationS * 1000), 16);
  const video = box("trak", trackHeader(width, height, quarterTurn), box("mdia", handlerBox("vide")));
  const sound = box("trak", trackHeader(0, 0, false), box("mdia", handlerBox("soun")));
  const moov = box("moov", box("mvhd", movieHeader), video, ...(audio ? [sound] : []));
  return Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0isom", "latin1")), box("mdat", Buffer.from(payload)), moov]);
}

/** An EBML element with an 8-byte size, which every reader accepts; null writes the unknown size a live recorder leaves. */
function ebml(id: number[], body: Buffer, size: number | null = body.length): Buffer {
  const length = Buffer.alloc(8, 0xff);
  if (size !== null) length.writeBigUInt64BE(BigInt(size) | (1n << 56n));
  else length[0] = 0x01;
  return Buffer.concat([Buffer.from(id), length, body]);
}

const ebmlUint = (id: number[], value: number) => {
  const body = Buffer.alloc(4);
  body.writeUInt32BE(value);
  return ebml(id, body);
};

/** A webm whose segment has the unknown size a MediaRecorder writes; `durationS: null` leaves Duration out as one does. */
export function syntheticWebm({ durationS = 2, width = 64, height = 36, audio = false, payload = "frames" }: Omit<SyntheticVideo, "durationS"> & { durationS?: number | null } = {}): Buffer {
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE((durationS ?? 0) * 1000);
  const info = ebml([0x15, 0x49, 0xa9, 0x66], Buffer.concat([ebmlUint([0x2a, 0xd7, 0xb1], 1_000_000), ...(durationS === null ? [] : [ebml([0x44, 0x89], duration)])]));
  const videoTrack = ebml([0xae], Buffer.concat([ebmlUint([0x83], 1), ebml([0xe0], Buffer.concat([ebmlUint([0xb0], width), ebmlUint([0xba], height)]))]));
  const audioTrack = ebml([0xae], ebmlUint([0x83], 2));
  const tracks = ebml([0x16, 0x54, 0xae, 0x6b], Buffer.concat([videoTrack, ...(audio ? [audioTrack] : [])]));
  const cluster = ebml([0x1f, 0x43, 0xb6, 0x75], Buffer.from(payload));
  const header = ebml([0x1a, 0x45, 0xdf, 0xa3], ebml([0x42, 0x82], Buffer.from("webm")));
  return Buffer.concat([header, ebml([0x18, 0x53, 0x80, 0x67], Buffer.concat([info, tracks, cluster]), null)]);
}

/** Storybook's static iframe.html boots from inline scripts like this one. */
export const STORY_INLINE_SCRIPT = 'window.CONFIG_TYPE = "PRODUCTION";';

/** Synthetic: a Storybook static build of three files, as `build-storybook` lays one out. */
export const STORY_BUILD_FILES: Readonly<Record<string, string>> = {
  "iframe.html": `<!doctype html><html><head><meta charset="utf-8"><script>${STORY_INLINE_SCRIPT}</script></head><body><div id="storybook-root"></div><script type="module" src="./assets/a-hash.js"></script></body></html>`,
  "index.json": JSON.stringify({
    v: 5,
    entries: {
      "lantern-card--compact": { id: "lantern-card--compact", type: "story" },
      "lantern-card--roomy": { id: "lantern-card--roomy", type: "story" },
    },
  }),
  "assets/a-hash.js": "export const a = 1;\n",
};
export const STORY_ROUND_ID = "lantern-cards-r1";
const STORY_FIXTURE = path.join(import.meta.dirname, "..", "fixtures", "rounds", STORY_ROUND_ID);

/**
 * The lantern-cards fixture round with `STORY_BUILD_FILES` beside it, built at a synthetic sha and
 * imported, so the build is in `storybooksDir` and the round in `roundsDir`. Returns the build's id.
 */
export async function importStoryRound({ scratch, roundsDir, storybooksDir }: { scratch: string; roundsDir: string; storybooksDir: string }): Promise<string> {
  const source = path.join(scratch, "story-round");
  await cp(STORY_FIXTURE, source, { recursive: true });
  const roundFile = path.join(source, "round.json");
  const round = z.looseObject({ questions: z.array(z.record(z.string(), z.unknown())) }).parse(JSON.parse(await readFile(roundFile, "utf8")));
  // The fixture's pick names no frames, which the import's builder rules refuse.
  round.questions = round.questions.map((question) => ({ ...question, frames: ["compact", "roomy"] }));
  await writeFile(roundFile, JSON.stringify(round));
  const files = Object.entries(STORY_BUILD_FILES).map(([rel, text]) => ({ path: rel, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) }));
  for (const [rel, text] of Object.entries(STORY_BUILD_FILES)) {
    const file = path.join(source, "storybook", "static", rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  const sidecar = { schema: "titan-review/storybook@1", repo: "example-org/example-ui", sha: "a".repeat(40), dirty: false, builtAt: "2026-10-21T00:00:00Z", storybookVersion: "10.0.0", storyIds: 2, files };
  await writeFile(path.join(source, "storybook", "storybook.json"), JSON.stringify(sidecar));
  await importRound({ source, roundsDir, storybooksDir });
  return buildIdOf(files);
}

export interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

// Read through a call, so the reset to undefined before the verb runs does not narrow the read after it.
const exitCodeNow = (): number => Number(process.exitCode ?? 0);

/**
 * Runs one titan-console verb handler in process and reports it the way the spawned bin would: console.log and
 * console.error lines become stdout and stderr, and process.exitCode the exit code.
 */
export async function runConsoleCli(verb: () => Promise<void>): Promise<CliRun> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const { log, error } = console;
  const exitCode = process.exitCode;
  console.log = (...args: unknown[]) => void stdout.push(`${format(...args)}\n`);
  console.error = (...args: unknown[]) => void stderr.push(`${format(...args)}\n`);
  process.exitCode = undefined;
  try {
    await verb();
    return { code: exitCodeNow(), stdout: stdout.join(""), stderr: stderr.join("") };
  } finally {
    Object.assign(console, { log, error });
    process.exitCode = exitCode;
  }
}
