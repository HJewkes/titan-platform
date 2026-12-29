import { readBumpRows, withRecordedBumps } from "../bumps.js";
import type { StepEntry } from "../entry.js";
import { createRegistry, entryFor } from "../registry.js";
import { auditSteps } from "./audit.js";
import { buildSurfaceSteps } from "./build-surface.js";
import { coreSteps } from "./core.js";
import { gateSteps } from "./gates.js";
import { seedFactSteps } from "./seed-facts.js";
import { shepherdSteps } from "./shepherd.js";

/** Every entry as its source declares it, before the per-PR bump rows; closure.lock.json records these. */
export const declaredEntries: readonly StepEntry[] = [...coreSteps, ...shepherdSteps, ...auditSteps, ...buildSurfaceSteps, ...gateSteps, ...seedFactSteps];

/**
 * One entry per step id the factory workflows declare; a step shared by several workflows has one entry. A fact step's
 * bump counts the per-PR rows in `src/registry/bumps/` of the checkout this build runs from.
 */
export const factoryRegistry: ReturnType<typeof createRegistry> = createRegistry(withRecordedBumps(declaredEntries, readBumpRows()));

/** The runtime's `abandonsOrphan` predicate: a read's orphan is dropped on restart, every other class parks. */
export function abandonsOrphan(stepId: string): boolean {
  return entryFor(factoryRegistry, stepId)?.effect.class === "read";
}
