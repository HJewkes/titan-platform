import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Runs an external tool (say, ffmpeg, rsync); tests inject a fake. */
export type CommandRunner = (command: string, args: readonly string[], input?: string) => Promise<{ stdout: string }>;

const execFileAsync = promisify(execFile);

/** The real runner: no shell, so arguments are never re-parsed. */
export const execRunner: CommandRunner = async (command, args, input) => {
  if (input === undefined) {
    const { stdout } = await execFileAsync(command, [...args], { maxBuffer: 64 * 1024 * 1024 });
    return { stdout };
  }
  return new Promise((resolve, reject) => {
    const child = execFile(command, [...args], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve({ stdout })));
    child.stdin?.end(input);
  });
};
