// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const html = readFileSync("products/titan/src/sessions/panel/page/index.html", "utf8");
const bundle = resolve("products/titan/dist/panel/panel.js");
const state = { sessions: [], closed: [], readAt: 0 };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the built page script", () => {
  it("loads and reads the sessions without calling the Function constructor", async () => {
    expect(existsSync(bundle), `${bundle} is missing: run pnpm build first`).toBe(true);
    document.body.replaceChildren(...new DOMParser().parseFromString(html, "text/html").body.children);
    const sources: unknown[][] = [];
    // zod swallows a refused probe, so the calls are recorded rather than made to throw.
    const recording = new Proxy(Function, {
      apply: (target, self, args: string[]) => (sources.push(args), Reflect.apply(target, self, args)),
      construct: (target, args: string[]) => (sources.push(args), Reflect.construct(target, args)),
    });
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(state)));
    vi.stubGlobal("Function", recording);

    await import(/* @vite-ignore */ pathToFileURL(bundle).href);
    await vi.waitFor(() => expect(document.getElementById("sessions")?.textContent).toBe("No Claude sessions are running."));

    expect(sources).toEqual([]);
  });
});
