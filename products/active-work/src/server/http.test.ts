import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHttpApp } from './http.js';
import { EventHub } from '@titan-design/daemon';
import { withEmptyActiveRoot, withTempActiveRoot } from '../test-support/test-helpers.js';

const TEST_PORT = 17400;

async function parseBody<S extends z.ZodType>(res: Response, schema: S): Promise<z.infer<S>> {
  return schema.parse(await res.json());
}

const okEnvelope = z.object({ ok: z.boolean() });
const errorEnvelope = z.object({ ok: z.boolean(), error: z.string() });

async function get(app: ReturnType<typeof buildHttpApp>, p: string): Promise<Response> {
  return app.fetch(new Request(`http://127.0.0.1:${TEST_PORT}${p}`));
}

async function post(app: ReturnType<typeof buildHttpApp>, p: string, body: unknown): Promise<Response> {
  return app.fetch(
    new Request(`http://127.0.0.1:${TEST_PORT}${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-titan-client': 'test' },
      body: JSON.stringify(body),
    }),
  );
}

describe('GET /health', () => {
  it('returns ok + version + pid + uptime + port', async () => {
    const app = buildHttpApp({ port: TEST_PORT });
    const res = await get(app, '/health');
    expect(res.status).toBe(200);
    const body = await parseBody(res, z.record(z.string(), z.unknown()));
    expect(body.ok).toBe(true);
    expect(typeof body.version).toBe('string');
    expect(typeof body.pid).toBe('number');
    expect(typeof body.uptime_ms).toBe('number');
    expect(body.port).toBe(TEST_PORT);
  });
});

describe('GET /version', () => {
  it('returns the daemon version string', async () => {
    const app = buildHttpApp({ port: TEST_PORT });
    const res = await get(app, '/version');
    expect(res.status).toBe(200);
    const body = await parseBody(res, z.object({ version: z.string() }));
    expect(typeof body.version).toBe('string');
    expect(body.version.length).toBeGreaterThan(0);
  });
});

describe('POST /rpc/:name', () => {
  it('runs the registered command and returns a JSON envelope', async () => {
    await withTempActiveRoot(async () => {
      const app = buildHttpApp({ port: TEST_PORT });
      const res = await post(app, '/rpc/list', {});
      expect(res.status).toBe(200);
      const body = await parseBody(
        res,
        okEnvelope.extend({
          data: z.object({ sections: z.unknown() }).optional(),
        }),
      );
      expect(body.ok).toBe(true);
      expect(body.data?.sections).toBeDefined();
    });
  });

  it('answers context.related with no hits rather than an error when there is no index', async () => {
    // The spawn broker calls this over loopback and must always get an envelope back.
    await withEmptyActiveRoot(async () => {
      const app = buildHttpApp({ port: TEST_PORT });
      const res = await post(app, '/rpc/context.related', { for: 'TP-85 retrieval' });
      expect(res.status).toBe(200);
      const body = await parseBody(
        res,
        okEnvelope.extend({
          data: z
            .object({
              hits: z.array(z.unknown()),
              degraded: z.array(z.object({ reason: z.string() })),
            })
            .optional(),
        }),
      );
      expect(body.ok).toBe(true);
      expect(body.data?.hits).toEqual([]);
      expect(body.data?.degraded[0]?.reason).toBe('missing');
    });
  });

  it('files task.add with no done_when, since /rpc callers are exempt from the agent gate', async () => {
    await withEmptyActiveRoot(async () => {
      const app = buildHttpApp({ port: TEST_PORT });
      await post(app, '/rpc/new', { slug: 'rpc-gate', title: 'Rpc gate' });
      const res = await post(app, '/rpc/task.add', { slug: 'rpc-gate', title: 'No done when' });
      const body = await parseBody(res, okEnvelope);
      expect(body.ok).toBe(true);
    });
  });

  it('returns 404 for an unknown command', async () => {
    const app = buildHttpApp({ port: TEST_PORT });
    const res = await post(app, '/rpc/does-not-exist', {});
    expect(res.status).toBe(404);
    const body = await parseBody(res, errorEnvelope);
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/Unknown command/);
  });

  it('returns 400 with a clear error envelope on invalid args', async () => {
    await withTempActiveRoot(async () => {
      const app = buildHttpApp({ port: TEST_PORT });
      // task.add requires slug + title.
      const res = await post(app, '/rpc/task.add', {});
      expect(res.status).toBe(400);
      const body = await parseBody(res, errorEnvelope);
      expect(body.ok).toBe(false);
      expect(body.error).toMatch(/Invalid arguments/i);
    });
  });
});

describe('GET /events (SSE)', () => {
  async function firstChunk(res: Response): Promise<string> {
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return new TextDecoder().decode(value);
  }

  it('opens an event-stream and greets with a ready event', async () => {
    const app = buildHttpApp({ port: TEST_PORT });
    const res = await get(app, '/events');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toMatch(/text\/event-stream/);
    expect(await firstChunk(res)).toContain('event: ready');
  });

  it('pushes hub broadcasts to a connected stream', async () => {
    const hub = new EventHub();
    const app = buildHttpApp({ port: TEST_PORT, hub });
    const res = await get(app, '/events');
    const reader = res.body!.getReader();

    // Drain the initial "ready" frame so the subscriber is registered.
    await reader.read();
    // Give the handler a tick to run hub.subscribe().
    await new Promise((r) => setTimeout(r, 10));
    hub.broadcast({ event: 'change', data: 'active-root' });

    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    await reader.cancel();
    expect(text).toContain('event: change');
    expect(text).toContain('active-root');
  });
});

describe('GET /ui/*', () => {
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  // The vite output. With none, the mount answers 503 for every path under /ui/.
  const built = existsSync(path.join(packageRoot, 'dist', 'dashboard', 'index.html'));
  const missingStatus = built ? 404 : 503;

  it('redirects /ui to /ui/', async () => {
    const res = await get(buildHttpApp({ port: TEST_PORT }), '/ui');
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/ui/');
  });

  it('answers a client route with the built app, or 503 when it is unbuilt', async () => {
    const res = await get(buildHttpApp({ port: TEST_PORT }), '/ui/anything');
    expect(res.status).toBe(built ? 200 : 503);
    expect(res.headers.get('content-type') ?? '').toMatch(/text\/html/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('answers a missing asset with 404 rather than the app shell', async () => {
    const res = await get(buildHttpApp({ port: TEST_PORT }), '/ui/missing.js');
    expect(res.status).toBe(missingStatus);
  });

  it('does not serve the dashboard source tree when run from source', async () => {
    const res = await get(buildHttpApp({ port: TEST_PORT }), '/ui/main.tsx');
    expect(res.status).toBe(missingStatus);
  });
});
