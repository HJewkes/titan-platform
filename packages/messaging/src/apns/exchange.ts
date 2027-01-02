import type { ClientHttp2Session, ClientHttp2Stream, OutgoingHttpHeaders } from "node:http2";
import { describeCause } from "../send-failure.js";
import { resultOfResponse } from "./result.js";
import type { ApnsResult } from "./result.js";

export interface Connection {
  session: ClientHttp2Session;
  /** Rejects when the connection never opens, so no request was written on it. */
  ready: Promise<void>;
}

export interface ExchangeInput {
  headers: OutgoingHttpHeaders;
  body: string;
  timeoutMs: number;
  onTimeout: () => void;
}

type Settle = (result: ApnsResult) => void;

export function connectionFor(session: ClientHttp2Session): Connection {
  // Kept for the session's whole life: an unheard "error" would end the process.
  session.on("error", () => {});
  const ready = new Promise<void>((resolve, reject) => {
    if (!session.connecting && !session.destroyed) return resolve();
    session.once("connect", () => resolve());
    session.once("error", reject);
    session.once("close", () => reject(new Error("the connection closed before it opened")));
  });
  ready.catch(() => {});
  return { session, ready };
}

export function failed(kind: "unreachable" | "indeterminate", message: string): ApnsResult {
  return { ok: false, error: { kind, message } };
}

function readResponse(stream: ClientHttp2Stream, settle: Settle): void {
  let status: number | undefined;
  let apnsId: string | undefined;
  let body = "";
  let why = "the stream closed with no answer";
  stream.setEncoding("utf8");
  stream.on("response", (headers) => {
    status = headers[":status"];
    const id = headers["apns-id"];
    if (typeof id === "string") apnsId = id;
  });
  stream.on("data", (chunk: string) => (body += chunk));
  stream.on("error", (cause) => (why = describeCause(cause)));
  stream.on("close", () => {
    settle(status === undefined ? failed("indeterminate", why) : resultOfResponse(status, apnsId, body));
  });
}

function request(session: ClientHttp2Session, input: ExchangeInput, settle: Settle): ClientHttp2Stream | undefined {
  try {
    const stream = session.request(input.headers);
    readResponse(stream, settle);
    stream.end(input.body);
    return stream;
  } catch (cause) {
    settle(failed("unreachable", describeCause(cause)));
    return undefined;
  }
}

/** One request, opening included in the time limit. Resolves once; never rejects. */
export function exchange(connection: Connection, input: ExchangeInput): Promise<ApnsResult> {
  return new Promise((resolve) => {
    let stream: ClientHttp2Stream | undefined;
    const timer = setTimeout(() => {
      resolve(failed("indeterminate", `APNs did not answer within ${input.timeoutMs} ms`));
      stream?.close();
      input.onTimeout();
    }, input.timeoutMs);
    const settle: Settle = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    connection.ready.then(
      () => (stream = request(connection.session, input, settle)),
      (cause: unknown) => settle(failed("unreachable", describeCause(cause))),
    );
  });
}
