import type { MachineReadings } from "./readings.js";

/** The caller's thresholds: load5 stops past its limit, pressure at its level, free memory under its floor. */
export interface StopLimits {
  load5: number;
  pressureLevel: number;
  freeMemoryPct: number;
}

/** Pure: the machine-stop breach these readings show, worded for a log line, or undefined when clear; an unread reading never stops. */
export function stopReason(readings: MachineReadings, limits: StopLimits): string | undefined {
  if (readings.load5 > limits.load5) return `load5 ${readings.load5} (limit ${limits.load5})`;
  if (readings.pressureLevel !== undefined && readings.pressureLevel >= limits.pressureLevel) return `memory pressure level ${readings.pressureLevel} (limit ${limits.pressureLevel})`;
  if (readings.freeMemoryPct !== undefined && readings.freeMemoryPct < limits.freeMemoryPct) return `free memory ${readings.freeMemoryPct}% (limit ${limits.freeMemoryPct}%)`;
  return undefined;
}
