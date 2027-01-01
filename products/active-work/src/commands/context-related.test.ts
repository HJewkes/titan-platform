import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import contextRelatedCmd, { runRelated } from './context-related.js';
import type { HitLogEntry, HitLogWriter } from '../search/hit-log.js';
import {
  refreshInto,
  scaffold,
  SHARED_SESSION_ID,
  writeFile,
} from '../test-support/workspace-index/fixture.js';

/**
 * `context.related` as the spawn broker calls it: naming a trigger is what
 * makes the served hits land in the hit log, server-side (TP-329).
 */

let dir: string;
let root: string;
let dbPath: string;

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'aw-context-related-'));
  root = path.join(dir, 'active');
  dbPath = path.join(dir, 'graph.sqlite3');
  scaffold(root);
  (await refreshInto(dbPath, root)).db.close();
  // A trigger serves only the caller's own initiative unless the charter says which are human-only.
  writeFile(root, 'claude-channels/sources/autonomy/charter.md', '---\nhuman_only_initiatives: []\n---\n');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function hideFromAgents(slug: string): void {
  writeFile(
    root,
    'claude-channels/sources/autonomy/charter.md',
    `---\nhuman_only_initiatives: [${slug}]\n---\n`,
  );
}

function recorder():{ writer: HitLogWriter; entries: HitLogEntry[]; calls: number } {
  const log = {
    entries: [] as HitLogEntry[],
    calls: 0,
    writer: async (batch: HitLogEntry[]) => {
      log.calls += 1;
      log.entries.push(...batch);
      return null;
    },
  };
  return log;
}

describe('context.related', () => {
  it('a spawn trigger logs every rendered hit with the winning span offsets', async () => {
    const log = recorder();
    const text = 'the alpha lesson';

    const result = await runRelated(
      { for: text, initiative: 'alpha', trigger: 'spawn' },
      { activeRoot: root, dbPath, hitLog: log.writer },
    );

    expect(result.hits.length).toBeGreaterThan(1);
    expect(log.entries.map(({ ts: _ts, ...rest }) => rest)).toEqual(
      result.hits.map((hit, i) => ({
        slug: 'alpha',
        trigger: 'spawn',
        query: text,
        queryHash: createHash('sha256').update(text).digest('hex').slice(0, 16),
        class: hit.class,
        ref: hit.ref,
        rank: i + 1,
        byteOffset: hit.byteOffset,
        byteLength: hit.byteLength,
      })),
    );
    expect(log.entries.some((entry) => 'tier' in entry)).toBe(false);
    expect(log.entries.every((entry) => typeof entry.byteOffset === 'number')).toBe(true);
    expect(log.entries.every((entry) => (entry.byteLength ?? 0) > 0)).toBe(true);
  });

  it('related without a trigger writes nothing to the hit log', async () => {
    const log = recorder();

    const result = await runRelated(
      { for: 'the alpha lesson', initiative: 'alpha' },
      { activeRoot: root, dbPath, hitLog: log.writer },
    );

    expect(result.hits.length).toBeGreaterThan(0);
    expect(log.calls).toBe(0);
  });

  it('reports a failed hit-log append as degraded and still returns the hits', async () => {
    const result = await runRelated(
      { for: 'the alpha lesson', trigger: 'spawn' },
      { activeRoot: root, dbPath, hitLog: async () => 'EACCES: permission denied' },
    );

    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.degraded).toContainEqual({
      source: 'hit-log',
      reason: 'error',
      message: 'EACCES: permission denied',
    });
  });

  it('a stale index still returns hits, with a degraded index entry', async () => {
    const log = recorder();

    const result = await runRelated(
      { for: 'the alpha lesson', initiative: 'alpha' },
      { activeRoot: root, dbPath, hitLog: log.writer, ensureFresh: async () => 'stale' },
    );

    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.degraded).toContainEqual(
      expect.objectContaining({ source: 'index', reason: 'stale' }),
    );
  });

  it('a fresh index adds no degraded index entry', async () => {
    const result = await runRelated(
      { for: 'the alpha lesson', initiative: 'alpha' },
      { activeRoot: root, dbPath, hitLog: recorder().writer, ensureFresh: async () => 'fresh' },
    );

    expect(result.degraded.filter((entry) => entry.source === 'index')).toEqual([]);
  });

  it.each([
    { scenario: 'omits readIf for a note without read_if', frontmatter: '', expected: undefined },
    {
      scenario: 'carries readIf for a note with read_if',
      frontmatter: 'read_if: migrating the sample store\n',
      expected: 'migrating the sample store',
    },
  ])('the served response $scenario', async ({ frontmatter, expected }) => {
    writeFile(
      root,
      'alpha/sources/notes/2026-09-02-alpha-lesson.md',
      `---\nkind: process\ntitle: The alpha lesson\ncreated: 2026-09-02\n${frontmatter}---\n\nThe alpha lesson body.\n`,
    );

    const result = await runRelated(
      { for: 'the alpha lesson', initiative: 'alpha' },
      { activeRoot: root, dbPath, hitLog: recorder().writer },
    );
    const served = contextRelatedCmd.result.parse(result);

    const note = served.hits.find((hit) => hit.ref === 'note:alpha/2026-09-02-alpha-lesson.md');
    expect(note?.readIf).toBe(expected);
    expect(note && 'readIf' in note).toBe(expected !== undefined);
  });
});

describe('context.related in context mode', () => {
  it('a spawn trigger logs placed entries only, ranked in rendered order', async () => {
    const log = recorder();
    let result = await runRelated(
      { for: 'indexer converges', initiative: 'alpha', trigger: 'spawn', mode: 'context', tokens: 1 },
      { activeRoot: root, dbPath, hitLog: recorder().writer },
    );
    let tokens = 1;
    while ((result.entries ?? []).length === 0 && tokens < 400) {
      tokens += 1;
      result = await runRelated(
        { for: 'indexer converges', initiative: 'alpha', trigger: 'spawn', mode: 'context', tokens },
        { activeRoot: root, dbPath, hitLog: recorder().writer },
      );
    }
    result = await runRelated(
      { for: 'indexer converges', initiative: 'alpha', trigger: 'spawn', mode: 'context', tokens },
      { activeRoot: root, dbPath, hitLog: log.writer },
    );

    const placed = result.entries!.map((entry) => entry.ref);
    expect(result.dropped!.length).toBeGreaterThan(0);
    expect(log.entries.map((entry) => entry.ref)).toEqual(placed);
    expect(log.entries.map((entry) => entry.rank)).toEqual(placed.map((_, i) => i + 1));
    const droppedRefs = result.dropped!.map((drop) => drop.ref);
    expect(log.entries.some((entry) => droppedRefs.includes(entry.ref))).toBe(false);
  });

  it('a spawn trigger logs each placed hit with the tier and class it was served at', async () => {
    const log = recorder();

    const result = await runRelated(
      {
        for: 'the alpha lesson',
        initiative: 'alpha',
        trigger: 'spawn',
        mode: 'context',
        tokens: 2000,
      },
      { activeRoot: root, dbPath, hitLog: log.writer },
    );

    expect(result.entries!.length).toBeGreaterThan(0);
    expect(log.entries.map((entry) => [entry.ref, entry.tier, entry.class])).toEqual(
      result.entries!.map((entry) => [entry.ref, entry.tier, entry.class]),
    );
  });

  it('maxTier caps every entry', async () => {
    const run = (maxTier?: number) =>
      runRelated(
        {
          for: 'the alpha lesson',
          initiative: 'alpha',
          mode: 'context',
          tokens: 2000,
          ...(maxTier !== undefined ? { maxTier } : {}),
        },
        { activeRoot: root, dbPath, hitLog: recorder().writer },
      );

    const deep = await run();
    const shallow = await run(0);

    expect(deep.entries!.some((entry) => entry.tier > 0)).toBe(true);
    expect(shallow.entries!.length).toBeGreaterThan(0);
    expect(shallow.entries!.every((entry) => entry.tier === 0)).toBe(true);
  });

  it('a note with read_if shows the condition in its entry text', async () => {
    writeFile(
      root,
      'alpha/sources/notes/2026-09-02-alpha-lesson.md',
      '---\nkind: process\ntitle: The alpha lesson\ncreated: 2026-09-02\nread_if: migrating the sample store\n---\n\nThe alpha lesson body.\n',
    );

    const result = await runRelated(
      { for: 'the alpha lesson', initiative: 'alpha', mode: 'context', tokens: 2000 },
      { activeRoot: root, dbPath, hitLog: recorder().writer },
    );

    const entry = result.entries!.find((e) => e.ref === 'note:alpha/2026-09-02-alpha-lesson.md');
    expect(entry?.text).toContain('(read if: migrating the sample store)');
  });

  it("serves tier 2 from the span's file when the ref's first row is another file", async () => {
    const record = `sessions/2026-07-13-2316-${SHARED_SESSION_ID}.md`;
    const original = readFileSync(path.join(root, 'beta', record), 'utf8');
    writeFile(root, `beta/${record}`, original.replace('The indexer was written.', 'The heliotrope was pruned.'));
    (await refreshInto(dbPath, root)).db.close();

    const result = await runRelated(
      { for: 'heliotrope pruned', mode: 'context', tokens: 2000 },
      { activeRoot: root, dbPath, hitLog: recorder().writer },
    );

    const ref = `session:${SHARED_SESSION_ID}`;
    const entry = result.entries!.find((e) => e.ref === ref);
    expect(result.hits.find((hit) => hit.ref === ref)?.path).toBe(`alpha/${record}`);
    expect(entry?.tier).toBe(2);
    expect(entry?.text).toContain('heliotrope');
  });

  it('serves no text or path from a hidden initiative that shares a ref with a shown one', async () => {
    const record = `sessions/2026-07-13-2316-${SHARED_SESSION_ID}.md`;
    const original = readFileSync(path.join(root, 'beta', record), 'utf8');
    writeFile(root, `beta/${record}`, original.replace('The indexer was written.', 'The heliotrope was pruned.'));
    (await refreshInto(dbPath, root)).db.close();
    hideFromAgents('beta');

    const result = await runRelated(
      { for: 'heliotrope pruned', mode: 'context', tokens: 2000 },
      { activeRoot: root, dbPath, hitLog: recorder().writer },
    );

    const served = JSON.stringify([result.hits, result.entries]);
    expect(served).not.toContain('heliotrope');
    expect(served).not.toContain('beta/');
  });

  it('serves no transcript span of a session that a hidden initiative also records', async () => {
    const transcript = path.join(dir, 'transcript.jsonl');
    const text = 'The heliotrope was pruned.';
    writeFile(dir, 'transcript.jsonl', text);
    const graph = await refreshInto(dbPath, root);
    const { sourceId } = graph.transcripts.ensure(transcript);
    const ownerRef = `session:${SHARED_SESSION_ID}`;
    graph.spans.index({ ownerRef, field: 'prompt', sourceId, byteOffset: 0, byteLength: text.length }, text);
    graph.db.close();
    const run = () =>
      runRelated(
        { for: 'heliotrope pruned', mode: 'context', tokens: 2000, classes: ['transcripts'] },
        { activeRoot: root, dbPath, hitLog: recorder().writer },
      );

    expect(JSON.stringify((await run()).entries)).toContain('heliotrope');
    hideFromAgents('beta');
    const result = await run();

    expect(result.hits).toEqual([]);
    expect(result.entries).toEqual([]);
  });

  it('the command result schema keeps the context fields', async () => {
    const result = await runRelated(
      { for: 'the alpha lesson', initiative: 'alpha', mode: 'context', tokens: 2000 },
      { activeRoot: root, dbPath, hitLog: recorder().writer },
    );

    const parsed = contextRelatedCmd.result.parse(result);

    expect(result.entries!.length).toBeGreaterThan(0);
    expect(parsed.entries).toEqual(result.entries);
  });
});
