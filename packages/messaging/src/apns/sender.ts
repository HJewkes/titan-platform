import { connect as http2Connect } from "node:http2";
import type { ClientHttp2Session, OutgoingHttpHeaders } from "node:http2";
import { describeCause } from "../send-failure.js";
import { connectionFor, exchange, failed } from "./exchange.js";
import type { Connection } from "./exchange.js";
import type { ApnsResult } from "./result.js";
import { providerTokenSource } from "./token.js";

const ORIGINS = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
} as const;

const DEFAULT_TIMEOUT_MS = 5000;

export type ApnsEnvironment = keyof typeof ORIGINS;

export interface ApnsConfig {
  /** Which Apple host to call. A device token works on only the one its build was signed for. */
  environment: ApnsEnvironment;
  teamId: string;
  keyId: string;
  /** The PEM text of the `.p8` push key; this package reads no file. */
  privateKey: string;
  /** The app's bundle id, sent as `apns-topic`. */
  topic: string;
  timeoutMs?: number;
  now?: () => number;
  connect?: (origin: string) => ClientHttp2Session;
}

export interface ApnsPush {
  deviceToken: string;
  /** Sent as JSON, with nothing added. */
  payload: Record<string, unknown>;
  /** A later push with the same id replaces this one on the device; at most 64 bytes. */
  collapseId?: string;
  /** When Apple stops trying to deliver, in epoch milliseconds. */
  expiresAtMs?: number;
}

function optionalHeaders({ collapseId, expiresAtMs }: ApnsPush): OutgoingHttpHeaders {
  return {
    ...(collapseId !== undefined && { "apns-collapse-id": collapseId }),
    ...(expiresAtMs !== undefined && { "apns-expiration": String(Math.floor(expiresAtMs / 1000)) }),
  };
}

/** Sends alert pushes to Apple over one HTTP/2 connection. It retries nothing. */
export class ApnsSender {
  readonly #origin: string;
  readonly #topic: string;
  readonly #timeoutMs: number;
  readonly #token: () => string;
  readonly #connect: (origin: string) => ClientHttp2Session;
  #connection: Connection | undefined;

  constructor(config: ApnsConfig) {
    // A JavaScript caller can pass anything, and no value may fall through to a host.
    const origins: Partial<Record<string, string>> = ORIGINS;
    const origin = origins[config.environment];
    if (origin === undefined) throw new Error('ApnsSender needs environment "production" or "sandbox"');
    this.#origin = origin;
    this.#topic = config.topic;
    this.#timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#token = providerTokenSource({ ...config, now: config.now ?? Date.now });
    this.#connect = config.connect ?? ((url) => http2Connect(url));
  }

  async send(push: ApnsPush): Promise<ApnsResult> {
    let connection: Connection;
    try {
      connection = this.#open();
    } catch (cause) {
      return failed("unreachable", describeCause(cause));
    }
    return exchange(connection, {
      headers: this.#headers(push),
      body: JSON.stringify(push.payload),
      timeoutMs: this.#timeoutMs,
      onTimeout: () => this.#drop(connection),
    });
  }

  /** Closes the connection once its requests finish; a later send opens a new one. */
  close(): void {
    if (this.#connection) this.#drop(this.#connection);
  }

  #headers(push: ApnsPush): OutgoingHttpHeaders {
    return {
      ":method": "POST",
      ":path": `/3/device/${encodeURIComponent(push.deviceToken)}`,
      authorization: `bearer ${this.#token()}`,
      "apns-topic": this.#topic,
      "apns-push-type": "alert",
      ...optionalHeaders(push),
    };
  }

  #open(): Connection {
    const current = this.#connection;
    if (current && !current.session.closed && !current.session.destroyed) return current;
    const connection = connectionFor(this.#connect(this.#origin));
    this.#connection = connection;
    return connection;
  }

  #drop(connection: Connection): void {
    if (this.#connection === connection) this.#connection = undefined;
    // close() waits for the connect to finish, which a hung handshake never does.
    if (connection.session.connecting) connection.session.destroy();
    else connection.session.close();
  }
}
