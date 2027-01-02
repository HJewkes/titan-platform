import type { BetLookup, IntentLine } from '@titan-design/pm';
import {
  loadLaneIntentLines,
  loadPlanRecords as loadStoredRecords,
  planLabel,
  PlanStoreError,
  readPlanRecord,
  withPlanLock as withStoreLock,
  writeLaneIntentLine,
  writePlanRecord as writeStoredRecord,
  type PlanKind,
  type PlanRecords,
} from '@titan-design/pm/node';
import { LockTimeoutError, NotFoundError, ValidationError } from '../errors.js';
import type { CommandContext } from '../registry/types.js';
import { isInitiativeSlug } from '../sessions/initiatives.js';
import { listSlugsForCaller } from '../sessions/visibility.js';

/*
 * Planning records (TP-5453 P3) live in pm's plan store, which every plan writer shares; this adapter maps its
 * refusals onto active-work's error kinds and adds the agent-visibility filter.
 */

export { nextPlanId, planSchema } from '@titan-design/pm/node';
export type { PlanKind, PlanRecords } from '@titan-design/pm/node';

function mapped(err: unknown): unknown {
  if (!(err instanceof PlanStoreError)) return err;
  if (err.kind === 'not-found') return new NotFoundError(err.message, { cause: err });
  if (err.kind === 'lock-timeout') return new LockTimeoutError(err.message, { cause: err });
  return new ValidationError(err.message, { cause: err });
}

async function mapErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw mapped(err);
  }
}

export { loadLaneIntentLines };

export function writeLaneIntent(activeRoot: string, initiative: string, lane: string, line: IntentLine): Promise<IntentLine> {
  return mapErrors(() => writeLaneIntentLine(activeRoot, initiative, lane, line));
}

export async function assertInitiativeExists(activeRoot: string, initiative: string): Promise<void> {
  if (!(await isInitiativeSlug(activeRoot, initiative))) throw new NotFoundError(`Initiative not found: ${initiative}`);
}

export function loadPlanRecords<K extends PlanKind>(activeRoot: string, initiative: string, kind: K): Promise<PlanRecords[K][]> {
  return mapErrors(() => loadStoredRecords(activeRoot, initiative, kind));
}

/** pm refuses a name that is not a slug; in a listing such a directory holds no records. */
function noneWhenRefused(err: unknown): [] {
  if (err instanceof PlanStoreError && err.kind === 'not-found') return [];
  throw err;
}

/** Records of one kind across every initiative this caller may list. */
export async function loadVisiblePlanRecords<K extends PlanKind>(
  ctx: Pick<CommandContext, 'activeRoot' | 'caller' | 'warnings'>,
  kind: K,
): Promise<PlanRecords[K][]> {
  const slugs = await listSlugsForCaller(ctx.activeRoot, ctx);
  const perSlug = await Promise.all(slugs.map((slug) => loadStoredRecords(ctx.activeRoot, slug, kind).catch(noneWhenRefused)));
  return perSlug.flat();
}

export async function loadPlanRecord<K extends PlanKind>(activeRoot: string, kind: K, id: string): Promise<PlanRecords[K]> {
  const record = await readPlanRecord(activeRoot, kind, id);
  if (record === null) throw new NotFoundError(`${planLabel(kind)} not found: ${id}`);
  return record;
}

export async function planRecordExists(activeRoot: string, kind: PlanKind, id: string): Promise<boolean> {
  return (await readPlanRecord(activeRoot, kind, id)) !== null;
}

export function writePlanRecord<K extends PlanKind>(activeRoot: string, kind: K, record: PlanRecords[K]): Promise<PlanRecords[K]> {
  return mapErrors(() => writeStoredRecord(activeRoot, kind, record));
}

/** Serialises read-modify-write on one initiative's plan folder; a missing initiative is NotFound. */
export function withPlanLock<T>(activeRoot: string, initiative: string, fn: () => Promise<T>): Promise<T> {
  return mapErrors(() => withStoreLock(activeRoot, initiative, fn));
}

/** The bet lookup tasks are checked against: a bet exists when its file is in the plan store, in any state. */
export function planBetLookup(activeRoot: string): BetLookup {
  return { has: (betId) => planRecordExists(activeRoot, 'bet', betId) };
}
