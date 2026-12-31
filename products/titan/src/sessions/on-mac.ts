import { join } from "node:path";
import { appDirs } from "@titan-design/app-paths";
import { openMarksStore, type MarksStore } from "@titan-design/session-layout";
import { SessionsRefused } from "./find-session.js";
import type { SessionsHost } from "./snapshot.js";
import { clean } from "./text.js";

export interface SessionsIo extends SessionsHost {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  setExitCode: (code: number) => void;
  /** The absolute path of the running titan bin, which a scheduled job calls. */
  titanBin: string;
}

const EXIT_REFUSED = 1;
const EXIT_NOT_A_MAC = 2;
const EXIT_SOFTWARE = 70;

export const dataDir = (host: SessionsHost): string => appDirs("titan-sessions", host).data;

export const warn = (io: SessionsIo, message: string): void => io.stderr(`titan sessions: ${clean(message)}\n`);

/** The platform check comes before any file is opened. An error may quote a file, so it is cleaned too. */
export async function onMac(io: SessionsIo, run: () => Promise<void>): Promise<void> {
  const fail = (code: number, message: string): void => {
    warn(io, message);
    io.setExitCode(code);
  };
  if (io.platform !== "darwin") return fail(EXIT_NOT_A_MAC, `needs iTerm2 on macOS (this is ${io.platform}); nothing was written`);
  try {
    await run();
  } catch (error) {
    fail(error instanceof SessionsRefused ? EXIT_REFUSED : EXIT_SOFTWARE, error instanceof Error ? error.message : String(error));
  }
}

export async function withStore<T>(host: SessionsHost, use: (store: MarksStore) => Promise<T>): Promise<T> {
  const store = openMarksStore(join(dataDir(host), "marks.sqlite3"));
  try {
    return await use(store);
  } finally {
    store.close();
  }
}
