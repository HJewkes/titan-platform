import type { Bet, Outcome } from '@titan-design/pm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ValidationError } from '../errors.js';
import { writePlanRecord } from '../plan/store.js';
import type { CommandContext } from '../registry/index.js';
import { withTempActiveRoot, writeAgentVisibleBrief } from '../test-support/test-helpers.js';
import { planSheetApplyDefaults, planSheetGenerate, planSheetShow } from './plan-sheet.js';

const ctx = (activeRoot: string): CommandContext => ({ activeRoot, warnings: [], format: 'json' });
const args = { initiative: 'console', week: '2026-W47' };

// Synthetic plan data for an invented console lane.
const outcome: Outcome = {
  id: 'console/phone-first',
  initiative: 'console',
  statement: 'Invented: the owner clears the inbox from a phone',
  measure: 'Invented: inbox minutes per day',
  state: 'active',
};

const proposed: Bet = {
  id: 'console/B1',
  initiative: 'console',
  week: '2026-W48',
  outcome: outcome.id,
  order: 1,
  selector: 'tag:invented-1',
  prediction: { metric: 'merged', direction: 'increase', baseline: 2, expected: 4, read_by: '2026-11-29' },
  state: 'proposed',
  cites: [{ intent_ref: 'console/I1', quote_ref: 'msg:fake1' }],
};

// The 2026-W47 sheet's deadline is 2026-11-23.
async function seedSheet(root: string): Promise<void> {
  writeAgentVisibleBrief(root, 'console');
  await writePlanRecord(root, 'outcome', outcome);
  await writePlanRecord(root, 'bet', proposed);
  await planSheetGenerate.run({ ...args, scorecard: `${root}/no-store.sqlite3` }, ctx(root));
}

// Fakes only Date, so file I/O and locks keep their real timers; noon local time keeps the date clear of zone edges.
function onDay(day: number): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, day, 12));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('weekly sheet deadline', () => {
  it('refuses to apply defaults on the deadline day and records no decisions', async () => {
    await withTempActiveRoot(async (root) => {
      await seedSheet(root);
      onDay(23);

      const outcomeOfApply = await planSheetApplyDefaults.run(args, ctx(root)).catch((error: unknown) => error);

      expect(outcomeOfApply).toBeInstanceOf(ValidationError);
      expect((await planSheetShow.run(args, ctx(root))).decisions).toBeNull();
    });
  });

  it('applies the defaults the day after the deadline', async () => {
    await withTempActiveRoot(async (root) => {
      await seedSheet(root);
      onDay(24);

      const applied = await planSheetApplyDefaults.run(args, ctx(root));

      expect(applied).toEqual({ ...args, decided_by: 'default', decided_on: '2026-11-24', decisions: [{ bet: 'console/B1', action: 'select' }] });
    });
  });
});
