import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommandContext } from '../registry/types.js';
import { withEmptyActiveRoot, writeAgentVisibleBrief } from '../test-support/test-helpers.js';
import { minerKeys, minerNames, OWNER_ONLY_KEY, redactOutcomeReport } from './_miner-redact.js';

/**
 * A seat, agent, kind or value from history can carry the slug of an initiative that has since been
 * archived or renamed, and an unreadable root rules no slug out (TP-5858).
 */

const SHOWN = 'alpha-site';
const GONE = 'gone-plans';

const bucket = (key: string) => ({
  key,
  assignments: 1,
  merged: 1,
  done: 0,
  costUsd: 2,
  usdPerMerged: 2,
  usdPerDone: null,
  requests: 4,
  requestsPerFinished: 4,
});

/** A report naming `slug` in all four kinds of name, beside names that carry only a shown slug or none. */
const reportNaming = (slug: string, initiatives: readonly string[]) => ({
  byInitiative: initiatives.map(bucket),
  bySeat: [bucket(`${slug}-coord`), bucket(`${SHOWN}-coord`), bucket('seat-a')],
  byKind: [bucket('feature'), bucket(`${slug}-fix`)],
  byValue: [bucket('(none)'), bucket(`${slug}: cleanup`)],
  seatCostUsd: [{ key: `${slug}-coord`, costUsd: 1 }, { key: 'seat-a', costUsd: 3 }],
  unmatchedAgents: [`${slug}-impl`, `${SHOWN}-impl`],
});

type Report = ReturnType<typeof reportNaming>;

/** The active root sits in a directory of its own, so what is archived beside it is this test's alone. */
async function withRoots<T>(fn: (activeRoot: string, beside: string) => Promise<T>): Promise<T> {
  return withEmptyActiveRoot(async (beside) => {
    const activeRoot = path.join(beside, 'active');
    writeAgentVisibleBrief(activeRoot, SHOWN);
    return fn(activeRoot, beside);
  });
}

async function redact(report: Report, activeRoot: string, caller: CommandContext['caller'] = 'agent'): Promise<Report> {
  const ctx = { activeRoot, caller, warnings: [] };
  return redactOutcomeReport(report, await minerKeys(ctx), await minerNames(ctx, report.byInitiative));
}

const names = (report: Report) => ({
  seats: report.bySeat.map((row) => row.key),
  kinds: report.byKind.map((row) => row.key),
  values: report.byValue.map((row) => row.key),
  seatCosts: report.seatCostUsd.map((row) => row.key),
  agents: report.unmatchedAgents,
});

const GONE_FOLDED = {
  seats: [`${SHOWN}-coord`, 'seat-a', OWNER_ONLY_KEY],
  kinds: ['feature', OWNER_ONLY_KEY],
  values: ['(none)', OWNER_ONLY_KEY],
  seatCosts: ['seat-a', OWNER_ONLY_KEY],
  agents: [`${SHOWN}-impl`, OWNER_ONLY_KEY],
};

const ALL_FOLDED = {
  seats: [OWNER_ONLY_KEY],
  kinds: [OWNER_ONLY_KEY],
  values: ['(none)', OWNER_ONLY_KEY],
  seatCosts: [OWNER_ONLY_KEY],
  agents: [OWNER_ONLY_KEY],
};

const costs = (report: Report) =>
  [report.bySeat, report.byKind, report.byValue, report.seatCostUsd].map((rows) =>
    rows.reduce((sum, row) => sum + row.costUsd, 0),
  );

describe('miner outcomes names from history for a non-owner', () => {
  it.each([GONE, `active-work:${GONE}`])(
    'folds a slug only the initiative keys name, in every kind of name, and keeps the totals',
    async (key) => {
      await withRoots(async (activeRoot) => {
        const report = reportNaming(GONE, [SHOWN, key]);

        const redacted = await redact(report, activeRoot);

        expect(names(redacted)).toEqual(GONE_FOLDED);
        expect(costs(redacted)).toEqual(costs(report));
      });
    },
  );

  it('folds a slug archived beside the root that no initiative key names', async () => {
    await withRoots(async (activeRoot, beside) => {
      const archived = path.join(beside, 'work', 'archive', `${GONE}-2026-09`);
      mkdirSync(archived, { recursive: true });
      writeFileSync(path.join(archived, 'brief.md'), '---\ntitle: Gone\n---\n', 'utf8');

      expect(names(await redact(reportNaming(GONE, []), activeRoot))).toEqual(GONE_FOLDED);
    });
  });

  it('ignores a dated archive that holds no brief', async () => {
    await withRoots(async (activeRoot, beside) => {
      mkdirSync(path.join(beside, 'other-app', 'archive', 'feature-2026-09'), { recursive: true });
      const report = reportNaming('seat-b', []);

      expect(names(await redact(report, activeRoot))).toEqual(names(report));
    });
  });

  it('folds every name when the root is not a directory', async () => {
    await withRoots(async (activeRoot) => {
      const report = reportNaming(GONE, []);

      const redacted = await redact(report, path.join(activeRoot, SHOWN, 'brief.md'));

      expect(names(redacted)).toEqual(ALL_FOLDED);
      expect(costs(redacted)).toEqual(costs(report));
    });
  });

  it('folds every name when the root is missing', async () => {
    await withRoots(async (activeRoot) => {
      expect(names(await redact(reportNaming(GONE, []), path.join(activeRoot, 'missing')))).toEqual(ALL_FOLDED);
    });
  });

  it('matches no name against a key that names no initiative', async () => {
    await withRoots(async (activeRoot) => {
      const keys = ['unknown', 'Unknown', 'other', 'other:seat', '(none)', 'ac-fork(tmp)', 'repo:feature', 'active-work:'];
      const report = reportNaming('unknown', keys);
      report.byKind.push(bucket('other-work'), bucket('none'), bucket('ac-fork'));

      expect(names(await redact(report, activeRoot))).toEqual(names(report));
    });
  });

  it('keeps a name holding only a shown slug that extends one from history', async () => {
    await withRoots(async (activeRoot) => {
      const report = reportNaming('alpha', ['alpha']);

      expect(names(await redact(report, activeRoot))).toEqual(GONE_FOLDED);
    });
  });
});

describe('miner outcomes names from history for the owner', () => {
  it.each(['active', 'missing'])('leaves the report as it is under the %s root', async (root) => {
    await withRoots(async (_activeRoot, beside) => {
      const report = reportNaming(GONE, [GONE, 'repo:tools']);

      expect(await redact(report, path.join(beside, root), 'owner')).toEqual(report);
    });
  });
});
