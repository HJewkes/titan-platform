import type { ThroughputRow } from "./rows.js";

export const DEFAULT_HALF_LIFE_DAYS = 21;
export const DEFAULT_MIN_N = 20;
const MS_PER_DAY = 86_400_000;

export interface FitSettings {
  asOf: string;
  asOfMs: number;
  halfLifeDays: number;
  minN: number;
}

// Structural rather than ThroughputConfig, which would make this module and class-table import each other.
interface FitConfig {
  asOf?: string;
  halfLifeDays?: number;
  minN?: number;
}

export function parseMs(value: string, what: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new RangeError(`${what} ${JSON.stringify(value)} is not a date`);
  return ms;
}

export function doneAtMs(row: ThroughputRow): number {
  return parseMs(row.doneAt, `task ${row.taskId}: doneAt`);
}

// asOf is normalised to ISO so one instant always yields one hash, whatever its spelling.
export function fitSettings(config: FitConfig, newestDoneAt: string): FitSettings {
  const asOfMs = Date.parse(config.asOf ?? newestDoneAt);
  if (Number.isNaN(asOfMs)) throw new RangeError(`asOf ${JSON.stringify(config.asOf)} is not a date`);
  const halfLifeDays = config.halfLifeDays ?? DEFAULT_HALF_LIFE_DAYS;
  if (!(halfLifeDays > 0) || !Number.isFinite(halfLifeDays)) throw new RangeError(`halfLifeDays must be a positive number, got ${halfLifeDays}`);
  const minN = config.minN ?? DEFAULT_MIN_N;
  if (!(minN >= 0) || !Number.isFinite(minN)) throw new RangeError(`minN must be a non-negative number, got ${minN}`);
  return { asOf: new Date(asOfMs).toISOString(), asOfMs, halfLifeDays, minN };
}

/** A row done after `asOfMs` weighs the same as one done at it. */
export function recencyWeight(asOfMs: number, doneMs: number, halfLifeDays: number): number {
  return 0.5 ** (Math.max(0, asOfMs - doneMs) / MS_PER_DAY / halfLifeDays);
}

export function validHorizon(horizonDays: number): number {
  if (!(horizonDays > 0) || !Number.isFinite(horizonDays)) throw new RangeError(`horizonDays must be a positive number, got ${horizonDays}`);
  return horizonDays;
}
