type ReadFile = (path: string) => string;

/** A reading the machine would not give is absent, and no limit is applied to it. */
interface MachineReadings {
    load5: number;
    /** The one-minute load average, read as the cores busy now; with `cores` it gives the measured headroom. */
    load1?: number;
    /** The cores this process may use (`os.availableParallelism()`). */
    cores?: number;
    /** Darwin's memory pressure level (1 normal, 2 warn, 4 critical); on Linux the PSI reading mapped onto it. */
    pressureLevel?: number;
    freeMemoryPct?: number;
}

/** The five-minute load average alone, for a gate that must not pay for the memory reads. */
declare function readLoad5(loads?: () => readonly number[]): number;
interface MachineSources {
    platform?: NodeJS.Platform;
    readFile?: ReadFile;
    sysctl?: (name: string) => number | undefined;
    loads?: () => readonly number[];
    cores?: () => number;
}
/** The same reads agent-chat's machine guard makes: `os.loadavg()`, then macOS sysctl or Linux /proc; absent elsewhere. Load1 and the core count give the headroom. */
declare function readMachine({ platform, readFile, sysctl, loads, cores }?: MachineSources): MachineReadings;

/** The caller's thresholds: load5 stops past its limit, pressure at its level, free memory under its floor. */
interface StopLimits {
    load5: number;
    pressureLevel: number;
    freeMemoryPct: number;
}
/** Pure: the machine-stop breach these readings show, worded for a log line, or undefined when clear; an unread reading never stops. */
declare function stopReason(readings: MachineReadings, limits: StopLimits): string | undefined;

export { type MachineReadings, type ReadFile, type StopLimits, readLoad5, readMachine, stopReason };
