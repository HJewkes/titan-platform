import { execFileSync } from "node:child_process";
import { availableParallelism, loadavg } from "node:os";
import { readLinuxMemory, type ReadFile } from "./linux.js";
import type { MachineReadings } from "./readings.js";

/** The five-minute load average alone, for a gate that must not pay for the memory reads. */
export function readLoad5(loads: () => readonly number[] = loadavg): number {
  return loads()[1] ?? 0;
}

const SYSCTL = "/usr/sbin/sysctl";

function sysctlNumber(name: string): number | undefined {
  try {
    const value = Number.parseInt(execFileSync(SYSCTL, ["-n", name], { encoding: "utf8", timeout: 5000 }).trim(), 10);
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

interface MachineSources {
  platform?: NodeJS.Platform;
  readFile?: ReadFile;
  sysctl?: (name: string) => number | undefined;
  loads?: () => readonly number[];
  cores?: () => number;
}

/** The same reads agent-chat's machine guard makes: `os.loadavg()`, then macOS sysctl or Linux /proc; absent elsewhere. Load1 and the core count give the headroom. */
export function readMachine({ platform = process.platform, readFile, sysctl = sysctlNumber, loads = loadavg, cores = availableParallelism }: MachineSources = {}): MachineReadings {
  const [load1, load5 = 0] = loads();
  const cpu = { load5, cores: cores(), ...(load1 !== undefined && { load1 }) };
  if (platform === "linux") return { ...cpu, ...readLinuxMemory(readFile) };
  return { ...cpu, pressureLevel: sysctl("kern.memorystatus_vm_pressure_level"), freeMemoryPct: sysctl("kern.memorystatus_level") };
}
