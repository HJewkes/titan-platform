import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommandContext } from '../registry/types.js';
import { withEmptyActiveRoot, writeAgentVisibleBrief } from '../test-support/test-helpers.js';
import { writeCharter } from '../test-support/visibility.js';
import { minerKeys, minerNames, OWNER_ONLY_KEY, redactOutcomeReport } from './_miner-redact.js';

/**
 * Seats and agents are named, and dispatch rows given a kind and value, in free text. None of it
 * serves an owner-only slug to a non-owner, in any letter case (TP-5857, TP-5858).
 */

const HIDDEN = 'hidden-slug';

function seed(root: string): void {
  writeCharter(root);
  mkdirSync(path.join(root, HIDDEN), { recursive: true });
  writeFileSync(
    path.join(root, HIDDEN, 'brief.md'),
    `---\nschema_version: 5\ntitle: ${HIDDEN}\nupdated: 2026-09-01\nstate: backburner\ntask_prefix: HS\n---\n\nBody.\n`,
    'utf8',
  );
}

const bucket = (key: string, merged: number) => ({
  key,
  assignments: 2,
  merged,
  done: 0,
  costUsd: 4,
  usdPerMerged: 4 / merged,
  usdPerDone: null,
  requests: 8,
  requestsPerFinished: 8 / merged,
});

const outcomeReport = () => ({
  byInitiative: [],
  bySeat: [bucket('Hidden-Slug-coord', 1), bucket('Seat-A', 1)],
  byKind: [bucket('feature', 1), bucket(HIDDEN, 2), bucket(`${HIDDEN}-fix`, 2)],
  byValue: [bucket('(none)', 1), bucket('Hidden-Slug: cleanup', 2)],
  seatCostUsd: [{ key: 'Hidden-Slug-coord', costUsd: 1 }],
  unmatchedAgents: ['HIDDEN-SLUG', 'Seat-A-impl'],
});

async function redactFor(caller: CommandContext['caller']) {
  return withEmptyActiveRoot(async (activeRoot) => {
    seed(activeRoot);
    const ctx = { activeRoot, caller, warnings: [] };
    const report = outcomeReport();
    return redactOutcomeReport(report, await minerKeys(ctx), await minerNames(ctx, report.byInitiative));
  });
}

describe('miner outcomes free text for a non-owner', () => {
  it('folds a seat and an agent that spell an owner-only slug in another letter case', async () => {
    const redacted = await redactFor('agent');

    expect(redacted.bySeat.map((row) => row.key)).toEqual(['Seat-A', OWNER_ONLY_KEY]);
    expect(redacted.seatCostUsd).toEqual([{ key: OWNER_ONLY_KEY, costUsd: 1 }]);
    expect(redacted.unmatchedAgents).toEqual(['Seat-A-impl', OWNER_ONLY_KEY]);
  });

  it('folds a kind and a value that carry an owner-only slug and keeps the totals', async () => {
    const { byKind, byValue } = await redactFor('agent');

    expect(byKind.map((row) => [row.key, row.merged, row.costUsd, row.usdPerMerged])).toEqual([
      ['feature', 1, 4, 4],
      [OWNER_ONLY_KEY, 4, 8, 2],
    ]);
    expect(byValue.map((row) => [row.key, row.costUsd])).toEqual([
      ['(none)', 4],
      [OWNER_ONLY_KEY, 4],
    ]);
  });
});

const spelledReport = (names: readonly string[]) => {
  const buckets = () => names.map((name) => bucket(name, 1));
  return {
    byInitiative: [],
    bySeat: buckets(),
    byKind: buckets(),
    byValue: buckets(),
    seatCostUsd: names.map((key) => ({ key, costUsd: 1 })),
    unmatchedAgents: [...names],
  };
};

async function servedNames(names: readonly string[], shownSlug?: string): Promise<string[][]> {
  return withEmptyActiveRoot(async (activeRoot) => {
    seed(activeRoot);
    if (shownSlug) writeAgentVisibleBrief(activeRoot, shownSlug);
    const ctx = { activeRoot, caller: 'agent' as const, warnings: [] };
    const report = spelledReport(names);
    const out = redactOutcomeReport(report, await minerKeys(ctx), await minerNames(ctx, report.byInitiative));
    const keys = [out.bySeat, out.byKind, out.byValue, out.seatCostUsd].map((rows) => rows.map((row) => row.key));
    return [...keys, out.unmatchedAgents];
  });
}

describe('miner outcomes free text spelling a slug with underscores or spaces', () => {
  it('folds every kind of name and still serves a longer word', async () => {
    const served = await servedNames(['hidden_slug-coord', 'Hidden Slug', 'fix hidden \t_ slug', 'hidden-sluger']);

    expect(served).toEqual(Array(5).fill(['hidden-sluger', OWNER_ONLY_KEY]));
  });

  it('serves a name that spells a shown slug extending the owner-only one', async () => {
    const served = await servedNames(['Hidden_Slug Board'], `${HIDDEN}-board`);

    expect(served).toEqual(Array(5).fill(['Hidden_Slug Board']));
  });
});

describe('miner outcomes free text for the owner', () => {
  it('leaves every seat, agent, kind and value as it is', async () => {
    expect(await redactFor('owner')).toEqual(outcomeReport());
  });
});
