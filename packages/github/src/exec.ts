import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { transportOfDeadline, transportOfStatus, type GhTransport } from "./transport.js";

export interface GhResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `gh` with an argv array and optional stdin; never through a shell. */
export type GhExec = (args: readonly string[], input?: string, options?: GhExecOptions) => Promise<GhResult>;

export interface GhExecOptions {
  /** Kills the child with SIGKILL and rejects once this many milliseconds pass. */
  timeoutMs?: number;
  /** Caps stdout and stderr each, in bytes; defaults to 32 MiB. Exceeding it rejects. */
  maxBufferBytes?: number;
  /** Extra child environment for this one call, merged over `process.env`; never written to `process.env` or argv. */
  env?: Readonly<Record<string, string>>;
}

export class GhError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly result: GhResult,
    private readonly httpStatus?: number,
    /** A `rateLimitMarker`, put first so a caller that bounds the text it keeps still has it. */
    readonly rateLimit = "",
    /** How the transport gave out, set by whoever raised this; a 5xx status alone already says `server-5xx`. */
    readonly transport: GhTransport = transportOfStatus(httpStatus),
  ) {
    super(`${rateLimit ? `${rateLimit} ` : ""}gh ${args.slice(0, 4).join(" ")} failed (${result.code}): ${result.stderr.trim() || result.stdout.trim()}`);
    this.name = "GhError";
  }

  get status(): number | undefined {
    if (this.httpStatus !== undefined) return this.httpStatus;
    const match = /\(HTTP (\d{3})\)/.exec(this.result.stderr);
    return match ? Number(match[1]) : undefined;
  }
}

/** A `gh` killed at its deadline. Its own class so the retries in this package never send the call again. */
export class GhTimeoutError extends GhError {}

/** Flags that name a method or carry a body; `gh api` given any of them may be writing. */
const MAY_WRITE = /^(-X|-f|-F|--method|--field|--raw-field|--input)/;

/** `gh api` sends a GET unless told otherwise; what cannot be read as a method counts as a write. */
function ghApiMethod(args: readonly string[]): string {
  const named = args.findIndex((arg) => arg === "-X" || arg === "--method");
  if (named >= 0) return args[named + 1] ?? "POST";
  return args.some((arg) => MAY_WRITE.test(arg)) ? "POST" : "GET";
}

function deadlineError(command: string, args: readonly string[], timeoutMs: number): Error {
  const said = `${command} ${args.slice(0, 2).join(" ")} timed out after ${timeoutMs} ms`;
  if (command !== "gh") return new Error(said);
  const transport = args[0] === "api" ? transportOfDeadline(ghApiMethod(args)) : "none";
  return new GhTimeoutError(args, { code: 1, stdout: "", stderr: said }, undefined, "", transport);
}

const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024;

/** Uses the caller's existing `gh` login; this module never sees a token. */
export const execGh: GhExec = (args, input, options = {}) => execCommand("gh", args, input, options);

/** Runs `git` with an argv array, never through a shell; a credential rides in `options.env`, never in argv. */
export type GitExec = (args: readonly string[], options?: GhExecOptions) => Promise<GhResult>;

export const execGit: GitExec = (args, options = {}) => execCommand("git", args, undefined, options);

function execCommand(command: string, args: readonly string[], input: string | undefined, options: GhExecOptions): Promise<GhResult> {
  if (command !== "gh") return spawnCommand(command, args, input, options);
  const logged = startGhRun(args, options.env);
  return spawnCommand(command, args, input, options).then(
    (result) => (logged(result), result),
    (error: unknown) => (logged({ code: 1 }), Promise.reject(error)),
  );
}

function spawnCommand(command: string, args: readonly string[], input: string | undefined, options: GhExecOptions): Promise<GhResult> {
  return new Promise((resolve, reject) => {
    const { timeoutMs, maxBufferBytes = DEFAULT_MAX_BUFFER, env } = options;
    const child = execFile(
      command,
      [...args],
      { maxBuffer: maxBufferBytes, ...(env === undefined ? {} : { env: { ...process.env, ...env } }), ...(timeoutMs === undefined ? {} : { timeout: timeoutMs, killSignal: "SIGKILL" as const }) },
      (error, stdout, stderr) => {
        if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return reject(new Error(`${command} ${args.slice(0, 2).join(" ")} output exceeded ${maxBufferBytes} bytes`));
        if (timeoutMs !== undefined && error?.killed) return reject(deadlineError(command, args, timeoutMs));
        if (typeof error?.code === "string") return resolve({ code: 1, stdout, stderr: stderr || error.message });
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
    if (input !== undefined) child.stdin?.end(input);
  });
}

/**
 * One line of the gh-calls v1 log: one JSONL file per UTC day under `$XDG_STATE_HOME/gh-calls`. The format is owned by
 * agent-chat's docs/gh-calls.md and shared by format, not code; `requests` and `identity` are this package's additions.
 */
export interface GhCallLine {
  v: 1;
  at: string;
  caller: string;
  api: "rest" | "graphql";
  /** The HTTP method, or `CLI` for a gh command that is not `gh api`. */
  method: string;
  route: string;
  status: number | "ok" | "error";
  ms: number;
  remaining: number | null;
  resource: string | null;
  used?: number;
  reset?: number;
  /** Quota requests the call cost, when that is not 1: 0 for a 304 or `rate_limit`, null when gh made an unknown number. */
  requests?: number | null;
  /** Set when the call spent another identity's quota than the `gh` login's. */
  identity?: string;
}

type CallResult = Pick<GhCallLine, "status"> & Partial<Pick<GhCallLine, "remaining" | "resource" | "used" | "reset" | "requests">>;

const KEEP_DAYS = 7;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const callerScope = new AsyncLocalStorage<string>();
let processCaller = "titan-github";

/** Names this process's calls; an agent's `AGENT_CHAT_NAME` still wins, as it does in the gh shim. */
export function nameGhCaller(name: string): void {
  processCaller = name;
}

/** Names every GitHub call `run` makes, however deep, over the process's own name. */
export const withGhCaller = <T>(name: string, run: () => T): T => callerScope.run(name, run);

const ghCaller = (): string => callerScope.getStore() ?? (process.env.AGENT_CHAT_NAME || processCaller);

/** Best effort: a GitHub call never fails because its line could not be written. */
function appendGhCall(line: GhCallLine): void {
  try {
    const dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "gh-calls");
    const day = line.at.slice(0, 10);
    const file = join(dir, `${day}.jsonl`);
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true });
      pruneDays(dir, day);
    }
    appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    return;
  }
}

function pruneDays(dir: string, today: string): void {
  const cutoff = new Date(Date.parse(today) - (KEEP_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  for (const name of readdirSync(dir)) {
    const day = DAY_FILE.exec(name)?.[1];
    if (day !== undefined && day < cutoff) unlinkSync(join(dir, name));
  }
}

/** Owner, repo and every number become placeholders and the query goes, so routes count together. */
function routeTemplate(endpoint: string): string {
  const parts = endpoint.replace(/^https:\/\/api\.github\.com/, "").split("?")[0]!.replace(/^\/+|\/+$/g, "").split("/");
  if (parts[0] === "repos" && parts.length >= 3) parts.splice(1, 2, "{o}", "{r}");
  return parts.map((part) => (/^\d+$/.test(part) ? "{n}" : part)).join("/");
}

interface CallShape {
  api: GhCallLine["api"];
  method: string;
  route: string;
  /** A `gh api` call that follows pages, or a gh command that reads what it likes: its cost is not one request. */
  multi?: boolean;
  include?: boolean;
}

/** Binds the caller and start time now, since a throttle may finish the call in another async context. */
function startCall({ api, method, route }: CallShape, identity: string | undefined): (result: CallResult) => void {
  const caller = ghCaller();
  const started = Date.now();
  return ({ status, remaining = null, resource = null, ...rest }) => {
    const free = status === 304 || route === "rate_limit";
    const now = Date.now();
    const extras = { ...rest, ...(free && { requests: 0 }), ...(identity !== undefined && { identity }) };
    appendGhCall({ v: 1, at: new Date(now).toISOString(), caller, api, method, route, status, ms: now - started, remaining, resource, ...extras });
  };
}

function rateFacts(header: (name: string) => string | null | undefined): Omit<CallResult, "status"> {
  const count = (name: string) => (/^\d+$/.test(header(name) ?? "") ? Number(header(name)) : undefined);
  const [used, reset] = [count("x-ratelimit-used"), count("x-ratelimit-reset")];
  return { remaining: count("x-ratelimit-remaining") ?? null, resource: header("x-ratelimit-resource") ?? null, ...(used !== undefined && { used }), ...(reset !== undefined && { reset }) };
}

/** `fetch` with one log line per HTTP request it sends, so a retry or a next page is its own line. Call it in the caller's own context. */
export function loggedFetch(fetch: typeof globalThis.fetch, identity?: string): typeof globalThis.fetch {
  const caller = ghCaller();
  return async (input, init) => {
    const route = routeTemplate(input instanceof Request ? input.url : String(input));
    const logged = withGhCaller(caller, () => startCall({ api: route === "graphql" ? "graphql" : "rest", method: init?.method ?? "GET", route }, identity));
    try {
      const response = await fetch(input, init);
      logged({ status: response.status, ...rateFacts((name) => response.headers.get(name)) });
      return response;
    } catch (error) {
      logged({ status: "error" });
      throw error;
    }
  };
}

/** Commands that never reach GitHub; `auth` only reads the stored login here. */
const LOCAL_COMMANDS = new Set(["help", "version", "completion", "config", "alias", "auth", "--version", "--help"]);
/** Top-level commands gh serves from REST; the rest read through GraphQL. */
const REST_COMMANDS = new Set(["run", "workflow", "release", "cache", "secret", "variable", "gist"]);
const BODY_FLAGS = new Set(["-f", "--raw-field", "-F", "--field", "--input"]);
const VALUED_FLAGS = new Set([...BODY_FLAGS, "-X", "--method", "-H", "--header", "-q", "--jq", "-t", "--template", "--hostname", "--cache", "-p", "--preview"]);

function apiShape(args: readonly string[]): CallShape {
  let endpoint = "";
  let method: string | undefined;
  let body = false;
  for (let i = 0; i < args.length; i++) {
    const [flag = "", inline] = args[i]!.startsWith("--") ? args[i]!.split(/=(.*)/s) : [args[i]!];
    if (!flag.startsWith("-")) endpoint ||= flag;
    if (!VALUED_FLAGS.has(flag)) continue;
    const value = inline ?? args[++i];
    if (flag === "-X" || flag === "--method") method = value?.toUpperCase();
    body ||= BODY_FLAGS.has(flag);
  }
  const route = routeTemplate(endpoint);
  const api = route === "graphql" ? "graphql" : "rest";
  return { api, method: method ?? (body || api === "graphql" ? "POST" : "GET"), route, multi: args.includes("--paginate"), include: args.includes("-i") || args.includes("--include") };
}

function callShape([command, ...rest]: readonly string[]): CallShape | undefined {
  if (command === undefined || LOCAL_COMMANDS.has(command)) return undefined;
  if (command === "api") return apiShape(rest);
  const sub = rest.find((arg) => !arg.startsWith("-"));
  return { api: REST_COMMANDS.has(command) ? "rest" : "graphql", method: "CLI", route: sub === undefined ? command : `${command} ${sub}`, multi: true };
}

/** An agent's PATH puts the gh shim first, and the shim writes its own line for each call. */
function shimLogs(): boolean {
  const dir = (process.env.PATH ?? "").split(delimiter).find((entry) => entry !== "" && existsSync(join(entry, "gh")));
  return dir !== undefined && /[\\/]gh-shim[\\/]/.test(dir);
}

const headerOf = (block: string) => (name: string) => new RegExp(`^${name}: *(.*?)\\r?$`, "im").exec(block)?.[1];

function runResult(shape: CallShape, { code, stdout = "", stderr = "" }: Partial<GhResult>): CallResult {
  const pages = shape.include ? [...stdout.matchAll(/^HTTP\/[\d.]+ (\d{3})[^]*?(?:\r?\n\r?\n|$(?![^]))/gm)].slice(0, shape.multi ? undefined : 1) : [];
  const requests = shape.multi ? { requests: pages.length || null } : {};
  const last = pages.at(-1);
  if (last) return { status: Number(last[1]), ...rateFacts(headerOf(last[0])), ...requests };
  const http = /\bHTTP (\d{3})\b/.exec(stderr);
  return { status: http ? Number(http[1]) : code === 0 ? "ok" : "error", ...requests };
}

/** `startGhRun` around one asynchronous spawn that rejects on failure, as a promisified `execFile` does. */
export async function loggedGhRun<T>(args: readonly string[], run: () => Promise<T>): Promise<T> {
  const logged = startGhRun(args);
  try {
    const result = await run();
    logged({ code: 0 });
    return result;
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr) : "";
    logged({ code: 1, stderr });
    throw error;
  }
}

/**
 * For a caller that spawns `gh` itself: call before the spawn, then call the answer once with the outcome. Writes nothing
 * for a command that never reaches GitHub, or when the shim on PATH logs the call.
 */
export function startGhRun(args: readonly string[], env?: Readonly<Record<string, string>>): (outcome: Partial<GhResult>) => void {
  const shape = callShape(args);
  if (shape === undefined || shimLogs()) return () => undefined;
  const logged = startCall(shape, env?.GH_TOKEN === undefined ? undefined : "gh-token");
  return (outcome) => logged(runResult(shape, outcome));
}
