/**
 * Two ways to run the active-work CLI from a test.
 *
 * `runCli` spawns the built `dist/cli.js`, for cases about the process itself:
 * its exit status, its stderr, the version the bundle was built with. Every other
 * command-output case uses `runCliInProcess`, which drives `src/cli.ts` through
 * commander's `parseAsync` in the test worker and saves a node start per call.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST_BIN = path.join(REPO_ROOT, 'dist', 'cli.js');

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

type Env = Record<string, string>;

// CI builds the CLI before tests run; a missing bundle is a setup error, not a slow tsx fallback.
export function requireDistBin(): string {
  if (!existsSync(DIST_BIN)) {
    throw new Error(`Built CLI missing at ${DIST_BIN}; run \`pnpm build:cli\` first.`);
  }
  return DIST_BIN;
}

function processEnv(env: Env): NodeJS.ProcessEnv {
  return { ...process.env, NO_COLOR: '1', ...env };
}

function orEmpty(output: string | null): string {
  return output ?? '';
}

export function runCli(args: string[], env: Env = {}): RunResult {
  const result = spawnSync(process.execPath, [requireDistBin(), ...args], {
    encoding: 'utf8',
    env: processEnv(env),
  });
  // spawnSync leaves stdout and stderr null when the child never starts, whatever the typings say.
  return { status: result.status ?? -1, stdout: orEmpty(result.stdout), stderr: orEmpty(result.stderr) };
}

export function runCliAsync(args: string[], env: Env = {}): Promise<RunResult> {
  const child = spawn(process.execPath, [requireDistBin(), ...args], { env: processEnv(env) });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  return new Promise((resolve) => {
    child.on('close', (status) => resolve({ status: status ?? -1, stdout, stderr }));
  });
}

type Main = (argv: string[]) => Promise<void>;
type WriteCallback = (err?: Error | null) => void;

let mainPromise: Promise<Main> | undefined;
// In-process runs share stdout, stderr and process.env, so they take turns.
let queue: Promise<unknown> = Promise.resolve();

type ErrorListener = (err: Error) => void;

function isErrorListener(value: unknown): value is ErrorListener {
  return typeof value === 'function';
}

// main() adds an EPIPE listener per call; drop them so a long file stays under the listener cap.
function keepErrorListeners(): () => void {
  const streams = [process.stdout, process.stderr].map((stream) => ({
    stream,
    before: stream.listeners('error'),
  }));
  return () =>
    streams.forEach(({ stream, before }) => {
      for (const l of stream.listeners('error')) {
        if (!before.includes(l) && isErrorListener(l)) stream.off('error', l);
      }
    });
}

// defineProperty takes the stub untyped; spyOn would demand a `never` return the stub cannot honour.
function replaceExit(stub: (code?: number) => void): () => void {
  const realExit = process.exit;
  const define = (value: unknown): void => {
    Object.defineProperty(process, 'exit', { configurable: true, writable: true, value });
  };
  define(stub);
  return () => define(realExit);
}

/** Swap stdout, stderr and process.exit for recorders until the returned restore runs. */
function capture(): { result: () => RunResult; exited: Promise<void>; restore: () => void } {
  const out = { stdout: '', stderr: '', status: undefined as number | undefined };
  let onExit = (): void => {};
  const exited = new Promise<void>((resolve) => (onExit = resolve));
  const recorder =
    (stream: 'stdout' | 'stderr') =>
    (chunk: string | Uint8Array, encOrCb?: BufferEncoding | WriteCallback, cb?: WriteCallback): boolean => {
      out[stream] += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
      const done = typeof encOrCb === 'function' ? encOrCb : cb;
      done?.();
      return true;
    };
  const dropAddedListeners = keepErrorListeners();
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation(recorder('stdout')),
    vi.spyOn(process.stderr, 'write').mockImplementation(recorder('stderr')),
  ];
  const restoreExit = replaceExit((code) => {
    out.status ??= code ?? 0;
    onExit();
  });
  const restore = (): void => {
    for (const spy of spies) spy.mockRestore();
    restoreExit();
    dropAddedListeners();
  };
  return { result: () => ({ status: out.status ?? -1, stdout: out.stdout, stderr: out.stderr }), exited, restore };
}

// Importing src/cli.ts runs main(process.argv) once; point that run at --version and let it finish quietly.
async function loadMain(): Promise<Main> {
  const argv = process.argv;
  process.argv = [process.execPath, 'active-work', '--version'];
  process.env.NO_COLOR = '1';
  const run = capture();
  try {
    const mod = (await import('../cli.js'));
    await run.exited;
    return mod.main;
  } finally {
    run.restore();
    process.argv = argv;
  }
}

async function runOnce(args: string[], env: Env): Promise<RunResult> {
  const main = await (mainPromise ??= loadMain());
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const run = capture();
  try {
    await main([process.execPath, 'active-work', ...args]);
    return run.result();
  } finally {
    run.restore();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** Run one CLI invocation in this worker; status is the code the CLI would have exited with. */
export function runCliInProcess(args: string[], env: Env = {}): Promise<RunResult> {
  const next = queue.then(() => runOnce(args, env));
  queue = next.catch(() => undefined);
  return next;
}
