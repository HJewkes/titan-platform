import type { ReplayEvent } from "@titan-design/media-replay";
import { describe, expect, it } from "vitest";
import { attachToClips, resourceSampler, type ResourceProbe } from "./resources.js";

/** A probe whose clock and CPU counter move only when the test says so. */
function fakeProbe() {
  const state = { ns: 1_000_000_000n, cpuUs: 0, rss: 64 * 2 ** 20 };
  const probe: ResourceProbe = {
    now: () => state.ns,
    cpuUsage: () => ({ user: state.cpuUs * 0.75, system: state.cpuUs * 0.25 }),
    rssBytes: () => state.rss,
  };
  const advance = (wallMs: number, cpuMs: number) => {
    state.ns += BigInt(wallMs * 1_000_000);
    state.cpuUs += cpuMs * 1000;
  };
  return { probe, advance };
}

const marker = (clip: string, ns: number): ReplayEvent => ({ kind: "note", clip_t_us: 0, host_ns: String(ns), attrs: { clip } });
const reading = (ns: number): ReplayEvent => ({ kind: "note", clip_t_us: 0, host_ns: String(ns), attrs: { cpu: 1 } });

describe("resource sampler", () => {
  it("reads 1 s of half a core's CPU as 50", async () => {
    const { probe, advance } = fakeProbe();
    const sampler = resourceSampler(probe);

    advance(1000, 500);
    const note = await sampler.sample();

    expect(note.attrs).toEqual({ cpu: 50, rss: 64 * 2 ** 20 });
  });

  it("measures each reading from the one before it, not from the start", async () => {
    const { probe, advance } = fakeProbe();
    const sampler = resourceSampler(probe);

    advance(500, 500);
    await sampler.sample();
    advance(500, 0);
    const idle = await sampler.sample();

    expect(idle.attrs?.cpu).toBe(0);
    expect(sampler.notes()).toHaveLength(2);
  });

  it("adds sidecar CPU and RSS when the probe has children", async () => {
    const { probe, advance } = fakeProbe();
    const sampler = resourceSampler({ ...probe, children: () => Promise.resolve({ cpu: 120, rssBytes: 2048 }) });

    advance(500, 100);
    const note = await sampler.sample();

    expect(note.attrs).toMatchObject({ cpu: 20, child_cpu: 120, child_rss: 2048 });
  });
});

describe("attachToClips", () => {
  it("files each reading under the clip that was replaying, after its marker", () => {
    const log = [marker("a", 100), marker("b", 200)];

    const out = attachToClips(log, [reading(50), reading(150), reading(250)]);

    expect(out.map((e) => e.attrs?.clip ?? e.host_ns)).toEqual(["a", "50", "b", "150", "250"]);
  });
});
