/**
 * Authentication for a daemon reached from beyond loopback.
 *
 * - A 32-byte secret lives in a token file. It is never an HMAC key itself: HKDF derives
 *   separate cookie, login-code and bearer keys from it, so a leaked MAC never helps with
 *   another credential.
 * - A login code is minted offline by anyone who can read the file, works once, lives ten
 *   minutes, and is refused if it was minted before this process started. The used set is
 *   in memory, so without that rule a restart would revive every code it had seen.
 * - A browser trades the code for a stateless session cookie in two steps. `GET` only
 *   renders an inert page, because link previewers fetch URLs and would burn the code, and a
 *   redirect that began cross-site may not carry a SameSite=Strict cookie. The page's script
 *   then makes a same-origin JSON `POST`, which consumes the code and sets the cookie.
 * - A non-browser client sends `Authorization: Bearer <secret>`.
 *   The signed-out page offers a box for the same code and sends that same `POST`, for a web view
 *   or home-screen app that cannot open the link where its own cookies are.
 * - Rewriting the file, in place or by rename, ends every session and voids every code.
 *
 * Every comparison runs through {@link safeEqual}: both sides are HMAC'd to an equal length
 * first, because `timingSafeEqual` throws on unequal lengths and that throw is a length oracle.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { EXIT, errorEnvelope } from "@titan-design/registry";
import { isObjectLike } from "@titan-design/rpc-protocol/narrow";
import { isOwnAddress } from "./bind-guard.js";
import { trackTokenFile } from "./token-file.js";

export type { TokenFileProblem } from "./token-file.js";
export { TokenFileError, ensureTokenFile, rotateTokenFile } from "./token-file.js";

export const SESSION_COOKIE = "titan_session";
export const LOGIN_PATH = "/auth/login";
export const LOGOUT_PATH = "/auth/logout";
export const LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_SIGN_IN_HINT = "Ask the operator for a fresh sign-in link.";
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const HKDF_SALT = "titan-design/daemon auth v1";
const SESSION_PATTERN = /^v1\.(0|[1-9]\d{0,15})\.([A-Za-z0-9_-]{43})$/;
const CODE_PATTERN = /^v1\.(0|[1-9]\d{0,15})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

// ---------------------------------------------------------------------------------------
// Keys and comparison

type KeyPurpose = "cookie" | "code" | "bearer";

function deriveKey(secret: string, purpose: KeyPurpose): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "base64url"), HKDF_SALT, purpose, 32));
}

function mac(key: Buffer, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

const COMPARE_KEY = randomBytes(32);

function safeEqual(a: string, b: string, key: Buffer = COMPARE_KEY): boolean {
  const digest = (value: string) => createHmac("sha256", key).update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function assertTimestamp(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Not a millisecond timestamp: ${value}`);
}

// ---------------------------------------------------------------------------------------
// Sessions

/** `v1.<issuedAt>.<HMAC(cookieKey, "v1.<issuedAt>")>`; stateless, so it survives restarts. */
export function signSession(secret: string, issuedAt: number = Date.now()): string {
  assertTimestamp(issuedAt);
  const payload = `v1.${issuedAt}`;
  return `${payload}.${mac(deriveKey(secret, "cookie"), payload)}`;
}

/** The session's issue time, or null when it is malformed, forged, from the future, or 30 days old. */
export function verifySession(secret: string, value: string, now: number = Date.now()): { issuedAt: number } | null {
  const match = SESSION_PATTERN.exec(value);
  if (!match) return null;
  const issuedAt = Number(match[1]);
  if (!safeEqual(match[2]!, mac(deriveKey(secret, "cookie"), `v1.${issuedAt}`))) return null;
  if (issuedAt > now || now - issuedAt >= SESSION_MAX_AGE_MS) return null;
  return { issuedAt };
}

// ---------------------------------------------------------------------------------------
// Login codes

/** `v1.<issuedAt>.<nonce>.<HMAC(codeKey, ...)>`. Minting needs only the secret, not the daemon. */
export function mintLoginCode(secret: string, now: number = Date.now()): string {
  assertTimestamp(now);
  const payload = `v1.${now}.${randomBytes(16).toString("base64url")}`;
  return `${payload}.${mac(deriveKey(secret, "code"), payload)}`;
}

/** The per-process memory of spent codes, and the start time that bounds which codes count. */
export interface LoginCodeLedger {
  readonly startedAt: number;
  readonly used: Set<string>;
}

export function createLoginCodeLedger(startedAt: number = Date.now()): LoginCodeLedger {
  return { startedAt, used: new Set() };
}

/**
 * Synchronous on purpose: the used-set check and the mark have no await between them, so two
 * concurrent requests carrying one code cannot both pass. Entries are never pruned; only a
 * correctly signed code is ever added, so the set grows by one per real login.
 */
export function consumeLoginCode(ledger: LoginCodeLedger, secret: string, code: string, now: number = Date.now()): boolean {
  const match = CODE_PATTERN.exec(code);
  if (!match) return false;
  const issuedAt = Number(match[1]);
  const payload = `v1.${issuedAt}.${match[2]}`;
  if (!safeEqual(match[3]!, mac(deriveKey(secret, "code"), payload))) return false;
  if (issuedAt < ledger.startedAt || issuedAt > now || now - issuedAt >= LOGIN_CODE_TTL_MS) return false;
  if (ledger.used.has(payload)) return false;
  ledger.used.add(payload);
  return true;
}

// ---------------------------------------------------------------------------------------
// The hono surface

export interface DaemonAuthOptions {
  /** The token file. It must already exist; see {@link ensureTokenFile}. */
  tokenFile: string;
  /** Codes minted before this are refused. Defaults to now. */
  startedAt?: number;
  /**
   * Tells a signed-out browser how to get a sign-in link, shown on the sign-in pages. A product
   * names its own command here. Defaults to {@link DEFAULT_SIGN_IN_HINT}.
   */
  signInHint?: string;
}

export interface DaemonAuth {
  /** The current secret, re-read when the file's inode, size, times, mode or owner change. */
  secret(): string;
  readonly ledger: LoginCodeLedger;
  readonly signInHint: string;
}

/** Throws {@link TokenFileError} now, so a daemon with an untrustworthy file never starts. */
export function createDaemonAuth(options: DaemonAuthOptions): DaemonAuth {
  return {
    ledger: createLoginCodeLedger(options.startedAt),
    secret: trackTokenFile(options.tokenFile),
    signInHint: options.signInHint ?? DEFAULT_SIGN_IN_HINT,
  };
}

/** How the request authenticated; `issuedAt` is the session's, null for a bearer. */
export interface RequestAuth {
  credential: "session" | "bearer";
  issuedAt: number | null;
  /**
   * The peer is this machine: a loopback address or one of its own interface addresses, or an
   * address the gate could not read. Any local process can read the token file, so a command
   * that must come from another device refuses when this is true.
   */
  peerLocal: boolean;
}

const requestAuth = new WeakMap<Request, RequestAuth>();

/** What {@link authGate} recorded for this request, or undefined if no gate ran. */
export function getRequestAuth(request: Request): RequestAuth | undefined {
  return requestAuth.get(request);
}

/** Keeps the gate's record when middleware replaces the raw request, as hono's bodyLimit does. */
export function carryRequestAuth(from: Request, to: Request): void {
  const auth = requestAuth.get(from);
  if (auth && from !== to) requestAuth.set(to, auth);
}

const LOGIN_METHODS = "GET, HEAD, POST";

/**
 * Pass a valid session cookie or bearer, answer 401 otherwise. {@link LOGIN_PATH} is open, and
 * the gate answers it itself, so no route mounted behind the gate can catch a login method.
 *
 * Not exported from the package: `buildHttpApp`'s `gate` option mounts it right after the
 * Host/Origin guard and before every route. Mounted any later, the routes ahead of it are open.
 * With `login: false` {@link LOGIN_PATH} is gated like any other path: a content origin
 * borrows the main listener's session and never mints one.
 */
export function authGate(auth: DaemonAuth, { login = true }: { login?: boolean } = {}): MiddlewareHandler {
  return async (c, next) => {
    if (login && c.req.path === LOGIN_PATH) return answerLogin(c, auth);
    const secret = currentSecret(auth);
    if (secret === null) return unavailable(c);
    const facts = authenticate(c, secret, Date.now());
    if (!facts) return unauthorized(c, auth, login);
    requestAuth.set(c.req.raw, { ...facts, peerLocal: isPeerLocal(c) });
    await next();
  };
}

type Credential = Omit<RequestAuth, "peerLocal">;

function authenticate(c: Context, secret: string, now: number): Credential | null {
  const bearer = /^Bearer +(\S+) *$/i.exec(c.req.header("authorization") ?? "")?.[1];
  if (bearer !== undefined && safeEqual(bearer, secret, deriveKey(secret, "bearer"))) {
    return { credential: "bearer", issuedAt: null };
  }
  const cookie = getCookie(c, SESSION_COOKIE);
  const session = cookie === undefined ? null : verifySession(secret, cookie, now);
  return session ? { credential: "session", issuedAt: session.issuedAt } : null;
}

/** `@hono/node-server` passes the raw request as `env.incoming`; anything else has no peer to read. */
function isPeerLocal(c: Context): boolean {
  const address = remoteAddressOf(c.env);
  return address === undefined || isOwnAddress(address);
}

function remoteAddressOf(env: unknown): string | undefined {
  if (!isObjectLike(env) || !isObjectLike(env.incoming) || !isObjectLike(env.incoming.socket)) return undefined;
  const { remoteAddress } = env.incoming.socket;
  return typeof remoteAddress === "string" ? remoteAddress : undefined;
}

/** Fail closed: a vanished or loosened token file authenticates no one. */
function currentSecret(auth: DaemonAuth): string | null {
  try {
    return auth.secret();
  } catch {
    return null;
  }
}

function unavailable(c: Context): Response {
  c.header("Cache-Control", "no-store");
  return c.json(errorEnvelope("Authentication is unavailable", EXIT.CONFIG), 503);
}

function unauthorized(c: Context, auth: DaemonAuth, login: boolean): Response {
  c.header("WWW-Authenticate", 'Bearer realm="daemon"');
  c.header("Cache-Control", "no-store");
  if (c.req.method === "GET" && (c.req.header("accept") ?? "").includes("text/html")) {
    // A content origin has no sign-in route, so its page must not offer a box that cannot work.
    const nonce = login ? setPageHeaders(c) : null;
    return c.html(unauthorizedPageHtml(nonce, auth.signInHint), 401);
  }
  return c.json(errorEnvelope("Authentication required", EXIT.USAGE), 401);
}

// Secure always: the gate runs only on the remote listener, which speaks only TLS, so a browser
// never sends the session over plain HTTP, even to another port on the same host.
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "Strict", path: "/" } as const;

/** `GET` and `HEAD` render the page, `POST` spends the code, anything else is 405. */
function answerLogin(c: Context, auth: DaemonAuth): Response | Promise<Response> {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD") return loginPage(c, auth);
  if (method === "POST") return login(c, auth);
  c.header("Allow", LOGIN_METHODS);
  return c.json(errorEnvelope(`Method ${method} is not allowed on ${LOGIN_PATH}`, EXIT.USAGE), 405);
}

/** `POST` {@link LOGOUT_PATH}; it sits behind the gate, which answers {@link LOGIN_PATH} itself. */
export function mountLogoutRoute(app: Hono): void {
  app.post(LOGOUT_PATH, (c) => {
    deleteCookie(c, SESSION_COOKIE, COOKIE_OPTIONS);
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true });
  });
}

async function login(c: Context, auth: DaemonAuth): Promise<Response> {
  const code = await readLoginCode(c);
  const secret = currentSecret(auth);
  if (secret === null) return unavailable(c);
  const now = Date.now();
  c.header("Cache-Control", "no-store");
  if (code === null || !consumeLoginCode(auth.ledger, secret, code, now)) {
    return c.json(errorEnvelope("Login code is invalid, expired, or already used", EXIT.USAGE), 401);
  }
  setCookie(c, SESSION_COOKIE, signSession(secret, now), { ...COOKIE_OPTIONS, maxAge: SESSION_MAX_AGE_MS / 1000 });
  return c.json({ ok: true });
}

async function readLoginCode(c: Context): Promise<string | null> {
  try {
    const body: unknown = await c.req.json();
    const code = isObjectLike(body) ? body.code : undefined;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/** Inert: it never reads the code server-side, never reflects it, and leaks no Referer. */
function loginPage(c: Context, auth: DaemonAuth): Response {
  c.header("Cache-Control", "no-store");
  return c.html(loginPageHtml(setPageHeaders(c), auth.signInHint));
}

/** The headers of a page that sends a login code; returns the nonce its one script must carry. */
function setPageHeaders(c: Context): string {
  const nonce = randomBytes(16).toString("base64");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Content-Type-Options", "nosniff");
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  return nonce;
}

/** The one way a page spends a code, as script text: a same-origin JSON `POST` of `code`. */
const POST_CODE_SCRIPT = `await fetch(${JSON.stringify(LOGIN_PATH)}, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) })`;

function loginPageHtml(nonce: string, signInHint: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in</title></head>
<body style="font-family: system-ui, sans-serif; margin: 3rem auto; max-width: 28rem; padding: 0 1rem">
<h1>Sign in</h1>
<p>This one-time link signs this browser in.</p>
<button id="go" type="button">Sign in</button>
<p id="status" role="status"></p>
<script nonce="${nonce}">
document.getElementById("go").addEventListener("click", async () => {
  const status = document.getElementById("status");
  const code = new URLSearchParams(location.search).get("code") || "";
  const res = ${POST_CODE_SCRIPT};
  if (res.ok) location.replace("/");
  else status.textContent = ${scriptString(`This link is invalid, expired, or already used. ${signInHint} ${LINK_FACTS}`)};
});
</script>
</body></html>`;
}

const LINK_FACTS = `A link works once, lasts ${LOGIN_CODE_TTL_MS / 60_000} minutes, and stops working if the service restarts before it is used.`;
const SESSION_FACTS = `Once signed in, the session lasts ${SESSION_MAX_AGE_MS / 86_400_000} days. A home-screen web app keeps its own cookies, so open the link in that same app, or sign in inside it.`;

/** A string literal safe inside an inline script: `<` is escaped so no text can close the tag. */
function scriptString(text: string): string {
  return JSON.stringify(text).replace(/</g, "\\u003c");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unauthorizedPageHtml(nonce: string | null, signInHint: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not signed in</title></head>
<body style="font-family: system-ui, sans-serif; margin: 3rem auto; max-width: 28rem; padding: 0 1rem">
<h1>Not signed in</h1>
<p>${escapeHtml(signInHint)}</p>
<p>${escapeHtml(LINK_FACTS)}</p>
<p>${escapeHtml(SESSION_FACTS)}</p>
<p>With a fresh link open, <a href="">reload this page</a>.</p>${nonce === null ? "" : codeBoxHtml(nonce, signInHint)}
</body></html>`;
}

/** The input has no `name`, so even a native submit could not put the code in a URL. */
function codeBoxHtml(nonce: string, signInHint: string): string {
  return `
<form id="signin">
<p><label for="code">Or type or paste a sign-in code: the part of a sign-in link after <code>code=</code>.</label></p>
<input id="code" type="text" required autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" style="box-sizing: border-box; width: 100%; font-size: 1rem; padding: 0.4rem">
<p><button type="submit">Sign in</button></p>
</form>
<p id="status" role="status"></p>
<script nonce="${nonce}">
document.getElementById("signin").addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = document.getElementById("code").value.trim();
  const res = ${POST_CODE_SCRIPT};
  if (res.ok) location.reload();
  else document.getElementById("status").textContent = ${scriptString(`This code is invalid, expired, or already used. ${signInHint} ${LINK_FACTS}`)};
});
</script>`;
}
