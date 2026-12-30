import { describe, expect, it } from 'vitest';

import { estimateTokens } from '@titan-design/retrieval';

import {
  LOOP_CONTEXT_TOKENS,
  relatedForLoops,
  renderSeeLine,
  type LoopRetriever,
} from './loop-context.js';
import type { RelatedHit, RelatedInput } from '../search/related.js';
import type { OpenLoop } from '../sessions/open-loops.js';

/**
 * Per-loop retrieval without an index.
 *
 * The retriever is the seam, so the quota, budget, dedupe and exclusion rules are
 * asserted on their own. It honours `exclude` and `limit` the way the real one
 * does, so a test fails when the caller forgets to pass them.
 */

function loop(ref: string, fields: Partial<OpenLoop> = {}): OpenLoop {
  return {
    ref,
    text: `loop ${ref}`,
    kind: 'prose',
    sessionFile: ref.split('#').at(0) ?? ref,
    sessionId: `sid-${ref}`,
    openedAt: '2026-09-10T00:00:00Z',
    ageDays: 1,
    ...fields,
  };
}

function hit(ref: string, initiative = 'alpha', title = `Title ${ref}`): RelatedHit {
  return { ref, class: 'notes', initiative, title, path: null, excerpt: null, byteOffset: null, byteLength: null };
}

const retrieverOf = (pool: RelatedHit[], calls: RelatedInput[] = []): LoopRetriever => {
  return async (input) => {
    calls.push(input);
    const exclude = new Set(input.exclude ?? []);
    const hits = pool.filter((h) => !exclude.has(h.ref)).slice(0, input.limit);
    return { hits, degraded: [], query: { terms: [], expression: '' } };
  };
};

const pool = (n: number) => Array.from({ length: n }, (_, i) => hit(`note:alpha/n${i}.md`));

const run = (loops: OpenLoop[], retriever: LoopRetriever, shown: string[] = []) =>
  relatedForLoops({ loops, labels: loops.map((l) => l.text), slug: 'alpha', shown, retriever });

describe('relatedForLoops', () => {
  it('gives every loop its best hit before any loop gets a second', async () => {
    const loops = [loop('s#a'), loop('s#b')];

    const context = await run(loops, retrieverOf(pool(10)));

    // Both loops rank the same pool, so a hit taken once is never repeated.
    const firstTwo = (ref: string) => context.hits.get(ref)!.slice(0, 2).map((h) => h.ref);
    expect(firstTwo('s#a')).toEqual(['note:alpha/n0.md', 'note:alpha/n2.md']);
    expect(firstTwo('s#b')).toEqual(['note:alpha/n1.md', 'note:alpha/n3.md']);
  });

  it('gives seven loops one line each rather than three loops two each', async () => {
    const loops = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => loop(`s#${id}`));
    // 148 rendered characters, 37 tokens: one fits a seventh of the budget, two do not.
    const perLoop: LoopRetriever = async (input) => ({
      hits: [1, 2].map((n) => hit(`note:alpha/${input.text}-${n}.md`, 'alpha', 'x'.repeat(100))),
      degraded: [],
      query: { terms: [], expression: '' },
    });

    const context = await run(loops, perLoop);

    expect([...context.hits.keys()]).toEqual(loops.map((l) => l.ref));
    expect([...context.hits.values()].map((hits) => hits.map((h) => h.ref))).toEqual(
      loops.map((l) => [`note:alpha/${l.text}-1.md`]),
    );
  });

  it('fills loops in order with one line each when a share is smaller than a line', async () => {
    const loops = Array.from({ length: 24 }, (_, i) => loop(`s#${i}`));
    // 37 tokens a line against a 12.5 token share: eight lines fit the whole budget.
    const queried: string[] = [];
    const perLoop: LoopRetriever = async (input) => {
      queried.push(input.text);
      const name = input.text.replace('loop s#', '').padStart(2, '0');
      return {
        hits: [1, 2].map((n) => hit(`note:alpha/${name}-${n}.md`, 'alpha', 'x'.repeat(105))),
        degraded: [],
        query: { terms: [], expression: '' },
      };
    };

    const context = await run(loops, perLoop);

    const lines = [...context.hits.values()].flat().map((h) => renderSeeLine(h, 'alpha') + '\n');
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.reduce((sum, line) => sum + estimateTokens(line), 0)).toBeLessThanOrEqual(
      LOOP_CONTEXT_TOKENS,
    );
    expect([...context.hits.keys()]).toEqual(loops.slice(0, 8).map((l) => l.ref));
    expect([...context.hits.values()].every((hits) => hits.length === 1)).toBe(true);
    // Launch waits on these queries, so none is sent once no line can fit.
    expect(queried).toHaveLength(8);
  });

  it('keeps every rendered see line within the token budget', async () => {
    const long = Array.from({ length: 30 }, (_, i) =>
      hit(`note:alpha/long-${i}.md`, 'alpha', 'x'.repeat(150)),
    );

    const context = await run([loop('s#a')], retrieverOf(long));

    const lines = [...context.hits.values()].flat().map((h) => renderSeeLine(h, 'alpha') + '\n');
    const tokens = lines.reduce((sum, line) => sum + estimateTokens(line), 0);
    expect(LOOP_CONTEXT_TOKENS).toBe(300);
    expect(tokens).toBeLessThanOrEqual(LOOP_CONTEXT_TOKENS);
    // More than the old two-per-loop cap, so the token budget is what stopped it.
    expect(lines.length).toBeGreaterThan(2);
    expect(context.hits.get('s#a')!.map((h) => h.rank)).toEqual(lines.map((_, i) => i + 1));
  });

  it('never shows a ref the prompt already shows, or the loop\'s own session or task', async () => {
    const offered = ['note:alpha/shown.md', 'session:sess-1', 'task:TP-27', 'note:alpha/new.md'];
    const target = loop('s#a', { kind: 'task', targetRef: 'tp-27', sessionId: 'sess-1' });

    const context = await run(
      [target],
      retrieverOf(offered.map((ref) => hit(ref))),
      ['note:alpha/shown.md'],
    );

    expect(context.hits.get('s#a')!.map((h) => h.ref)).toEqual(['note:alpha/new.md']);
  });

  it("asks for the loop's text with those refs excluded", async () => {
    const calls: RelatedInput[] = [];
    const target = loop('s#a', { kind: 'task', targetRef: 'tp-27', sessionId: 'sess-1' });

    await run([target], retrieverOf(pool(2), calls), ['note:alpha/shown.md']);

    expect(calls.at(0)?.exclude).toEqual(
      expect.arrayContaining(['note:alpha/shown.md', 'session:sess-1', 'task:TP-27']),
    );
    expect(calls[0]).toMatchObject({
      text: 'loop s#a',
      initiative: 'alpha',
      classes: ['notes', 'sources', 'tasks', 'sessions', 'plans', 'decisions'],
    });
  });

  it('does not exclude a PR number as if it were a task', async () => {
    const calls: RelatedInput[] = [];

    await run([loop('s#a', { kind: 'pr', targetRef: '57' })], retrieverOf([], calls));

    expect(calls.at(0)?.exclude).not.toContain('task:57');
  });

  it('keeps querying later loops while earlier ones come back empty', async () => {
    const loops = Array.from({ length: 5 }, (_, i) => loop(`s#${i}`));
    const calls: RelatedInput[] = [];
    const lateOnly: LoopRetriever = async (input) =>
      input.text === 'loop s#4'
        ? retrieverOf(pool(2), calls)(input)
        : retrieverOf([], calls)(input);

    const context = await run(loops, lateOnly);

    expect(calls).toHaveLength(5);
    expect(context.hits.get('s#4')!.map((h) => h.ref)).toEqual([
      'note:alpha/n0.md',
      'note:alpha/n1.md',
    ]);
  });

  it('carries on past a loop whose retriever throws, and says so once', async () => {
    let call = 0;
    const flaky: LoopRetriever = async (input) => {
      call += 1;
      if (call === 1) throw new Error('graph locked');
      return retrieverOf(pool(2))(input);
    };

    const context = await run([loop('s#a'), loop('s#b'), loop('s#c')], flaky);

    expect(context.hits.has('s#a')).toBe(false);
    expect(context.hits.get('s#b')!.map((h) => h.ref)).toEqual(['note:alpha/n0.md']);
    expect(context.hits.get('s#c')!.map((h) => h.ref)).toEqual(['note:alpha/n1.md']);
    expect(context.degraded).toEqual([
      { source: 'loop-retriever', reason: 'error', message: 'graph locked' },
    ]);
  });
});

describe('renderSeeLine', () => {
  it('labels a foreign hit with its initiative, like the foreign notes section', () => {
    expect(
      renderSeeLine(hit('note:example-app/x.md', 'example-app', 'Example lesson'), 'alpha'),
    ).toBe('    see: [from `example-app`] note:example-app/x.md "Example lesson"');
    expect(renderSeeLine(hit('note:alpha/y.md', 'alpha', 'Local lesson'), 'alpha')).toBe(
      '    see: note:alpha/y.md "Local lesson"',
    );
  });

  it.each([
    { scenario: 'without read_if', extra: {}, line: '    see: note:alpha/z.md "Sample lesson"' },
    {
      scenario: 'with read_if',
      extra: { readIf: 'editing the sample parser' },
      line: '    see: note:alpha/z.md "Sample lesson" (read if: editing the sample parser)',
    },
  ])('renders a note hit $scenario', ({ extra, line }) => {
    const rendered = renderSeeLine(
      { ...hit('note:alpha/z.md', 'alpha', 'Sample lesson'), ...extra },
      'alpha',
    );

    expect(rendered).toBe(line);
  });
});
