import { generateKeyPairSync, verify } from "node:crypto";
import { once } from "node:events";
import { connect, createServer } from "node:http2";
import type { IncomingHttpHeaders, ServerHttp2Session, ServerHttp2Stream } from "node:http2";
import { createServer as createTcpServer } from "node:net";
import type { Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ApnsSender } from "./index.js";
import type { ApnsConfig } from "./index.js";

const MINUTE = 60_000;
const START = 1_800_000_000_000;
const DEVICE = "ab".repeat(32);
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

type Reply = (stream: ServerHttp2Stream) => void;

const answer =
  (status: number, body?: object, headers: Record<string, string> = {}): Reply =>
  (stream) => {
    stream.respond({ ":status": status, ...headers });
    stream.end(body === undefined ? undefined : JSON.stringify(body));
  };

function urlOf(scheme: "http" | "https", server: Server): string {
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("the fake server is not listening");
  return `${scheme}://127.0.0.1:${address.port}`;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function fakeApns(reply: Reply = answer(200)) {
  const received: Received[] = [];
  const sessions: ServerHttp2Session[] = [];
  const server = createServer();
  const record = (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    let body = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => (body += chunk));
    stream.on("error", () => {});
    stream.on("end", () => {
      received.push({ headers, body });
      reply(stream);
    });
  };
  server.on("session", (session) => {
    sessions.push(session);
    session.on("stream", record);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => {
    for (const session of sessions) session.destroy();
    server.close();
  });
  const url = urlOf("http", server);
  return { url, received, sessions, server };
}

function senderTo(url: string, overrides: Partial<ApnsConfig> = {}) {
  const origins: string[] = [];
  const sender = new ApnsSender({
    environment: "sandbox",
    teamId: "TEAMFAKE01",
    keyId: "KEYFAKE001",
    privateKey: PEM,
    topic: "com.example.app",
    now: () => START,
    connect: (origin) => {
      origins.push(origin);
      return connect(url);
    },
    ...overrides,
  });
  cleanups.push(() => sender.close());
  return { sender, origins };
}

const push = { deviceToken: DEVICE, payload: { item: "r4nd0m" } };

function decodeToken(headers: IncomingHttpHeaders) {
  const jwt = String(headers.authorization).replace(/^bearer /, "");
  const [header = "", claims = "", signature = ""] = jwt.split(".");
  const json = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
  const signed = verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  return { jwt, header: json(header), claims: json(claims), signed };
}

describe("ApnsSender request", () => {
  it("posts only the caller's payload to the device with the merge id and expiry", async () => {
    const apns = await fakeApns(answer(200, undefined, { "apns-id": "id-1" }));
    const { sender } = senderTo(apns.url);

    const result = await sender.send({ ...push, collapseId: "merge-1", expiresAtMs: START + 25 * MINUTE + 999 });

    expect(result).toEqual({ ok: true, apnsId: "id-1" });
    expect(apns.received[0]?.body).toBe('{"item":"r4nd0m"}');
    expect(apns.received[0]?.headers).toMatchObject({
      ":method": "POST",
      ":path": `/3/device/${DEVICE}`,
      "apns-topic": "com.example.app",
      "apns-push-type": "alert",
      "apns-collapse-id": "merge-1",
      "apns-expiration": String(START / 1000 + 25 * 60),
    });
  });

  it("leaves out the merge id and expiry headers when the caller gives none", async () => {
    const apns = await fakeApns();
    const { sender } = senderTo(apns.url);

    await sender.send(push);

    expect(apns.received[0]?.headers).not.toHaveProperty("apns-collapse-id");
    expect(apns.received[0]?.headers).not.toHaveProperty("apns-expiration");
  });

  it("signs an ES256 token naming the key and team", async () => {
    const apns = await fakeApns();
    const { sender } = senderTo(apns.url);

    await sender.send(push);

    const token = decodeToken(apns.received[0]!.headers);
    expect(token.header).toEqual({ alg: "ES256", kid: "KEYFAKE001" });
    expect(token.claims).toEqual({ iss: "TEAMFAKE01", iat: START / 1000 });
    expect(token.signed).toBe(true);
  });
});

describe("ApnsSender token renewal", () => {
  async function tokensAtAge(age: number) {
    const apns = await fakeApns();
    let now = START;
    const { sender } = senderTo(apns.url, { now: () => now });
    await sender.send(push);
    now = START + age;
    await sender.send(push);
    return apns.received.map(({ headers }) => decodeToken(headers));
  }

  it("renews a token older than 50 minutes", async () => {
    const [first, second] = await tokensAtAge(50 * MINUTE + 1000);

    expect(second?.claims).toEqual({ iss: "TEAMFAKE01", iat: START / 1000 + 50 * 60 + 1 });
    expect(second?.jwt).not.toBe(first?.jwt);
  });

  it("reuses a token that is 50 minutes old", async () => {
    const [first, second] = await tokensAtAge(50 * MINUTE);

    expect(second?.jwt).toBe(first?.jwt);
  });
});

describe("ApnsSender refusals", () => {
  it.each([
    [410, "Unregistered", "gone"],
    [400, "BadDeviceToken", "gone"],
    [400, "BadCollapseId", "rejected"],
    [403, "InvalidProviderToken", "unauthorized"],
    [429, "TooManyRequests", "rate-limited"],
    [503, "Shutdown", "unknown"],
  ])("reports %i %s as %s", async (status, reason, kind) => {
    const apns = await fakeApns(answer(status, { reason }));
    const { sender } = senderTo(apns.url);

    const result = await sender.send(push);

    expect(result).toMatchObject({ ok: false, error: { kind, message: `APNs answered ${status} ${reason}` } });
  });

  it("classifies by status when the refusal has no readable body", async () => {
    const apns = await fakeApns(answer(410));
    const { sender } = senderTo(apns.url);

    expect(await sender.send(push)).toMatchObject({ ok: false, error: { kind: "gone", status: 410 } });
  });
});

describe("ApnsSender failures without an answer", () => {
  it("reports a timeout as indeterminate and reconnects for the next send", async () => {
    let calls = 0;
    const apns = await fakeApns((stream) => {
      if (calls++ > 0) answer(200)(stream);
    });
    const { sender, origins } = senderTo(apns.url, { timeoutMs: 200 });

    expect(await sender.send(push)).toMatchObject({ ok: false, error: { kind: "indeterminate" } });
    expect(await sender.send(push)).toMatchObject({ ok: true });
    expect(origins).toHaveLength(2);
  });

  it("reports a stream reset after the request as indeterminate", async () => {
    const apns = await fakeApns((stream) => stream.close(2));
    const { sender } = senderTo(apns.url);

    expect(await sender.send(push)).toMatchObject({ ok: false, error: { kind: "indeterminate" } });
  });

  it("reports a refused connection as unreachable", async () => {
    const apns = await fakeApns();
    apns.server.close();
    await once(apns.server, "close");
    const { sender } = senderTo(apns.url);

    expect(await sender.send(push)).toMatchObject({ ok: false, error: { kind: "unreachable" } });
  });

  it("gives up on a connection that never finishes opening", async () => {
    const silent = createTcpServer((socket) => cleanups.push(() => socket.destroy()));
    silent.listen(0, "127.0.0.1");
    await once(silent, "listening");
    cleanups.push(() => silent.close());
    const { sender, origins } = senderTo(urlOf("https", silent), { timeoutMs: 200 });

    expect(await sender.send(push)).toMatchObject({ ok: false, error: { kind: "indeterminate" } });
    await sender.send(push);
    expect(origins).toHaveLength(2);
  });

  it("reports a connection that cannot be started as unreachable", async () => {
    const { sender } = senderTo("unused", {
      connect: () => {
        throw new Error("no route");
      },
    });

    expect(await sender.send(push)).toEqual({
      ok: false,
      error: { kind: "unreachable", message: "Error: no route" },
    });
  });
});

describe("ApnsSender connection", () => {
  it("keeps one connection across sends and opens another after the server drops it", async () => {
    const apns = await fakeApns();
    const { sender, origins } = senderTo(apns.url);
    await sender.send(push);
    await sender.send(push);
    expect(origins).toHaveLength(1);

    const closed = once(apns.sessions[0]!, "close");
    apns.sessions[0]!.close();
    await closed;

    expect(await sender.send(push)).toMatchObject({ ok: true });
    expect(origins).toHaveLength(2);
  });

  it.each([
    ["sandbox", "https://api.sandbox.push.apple.com"],
    ["production", "https://api.push.apple.com"],
  ] as const)("connects to the %s host", async (environment, host) => {
    const apns = await fakeApns();
    const { sender, origins } = senderTo(apns.url, { environment });

    await sender.send(push);

    expect(origins).toEqual([host]);
  });

  it("refuses to be built without naming an environment", () => {
    const build = () => senderTo("unused", { environment: undefined });

    expect(build).toThrow(/environment/);
  });
});
