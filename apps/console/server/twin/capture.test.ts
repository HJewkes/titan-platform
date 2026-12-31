import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Page } from "playwright-core";
import { embedSnapshot } from "@titan-design/react-app";
import { partialFake } from "@titan-design/test-kit";
import { PAGE_FILE } from "../paths.js";
import { captureTwin, NondeterministicCaptureError, shootTwinPage } from "./capture.js";
import { TWIN_VIEWPORTS } from "./routes.js";
import { twinSnapshot } from "./snapshot.js";

const BROWSER_TIMEOUT_MS = 120_000;
const SMALL = { small: { width: 240, height: 120 } };

/** A page that writes the clock into itself: the leak a twin capture must refuse. */
const CLOCK_SCRIPT = `<script>addEventListener("load", () => {
  const stamp = document.createElement("div");
  stamp.style.cssText = "position:fixed;top:0;left:0;z-index:9999;color:#fff";
  stamp.textContent = String(Date.now());
  document.body.append(stamp);
})</script>`;

const page = (body: string): string => `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#222;color:#eee">${body}</body></html>`;

let outDir: string;

beforeEach(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), "twin-capture-test-"));
});

afterEach(async () => {
  await rm(outDir, { recursive: true, force: true });
});

const sha = async (file: string): Promise<string> => createHash("sha256").update(await readFile(file)).digest("hex");

describe("a twin capture", { timeout: BROWSER_TIMEOUT_MS }, () => {
  it("writes one frame per route and viewport, with its hash in the manifest", async () => {
    const manifest = await captureTwin({ html: page("<p>steady</p>"), routes: [{ name: "steady", hash: "#/steady" }], viewports: SMALL, outDir });

    const written: unknown = JSON.parse(await readFile(path.join(outDir, "manifest.json"), "utf8"));
    expect(written).toEqual(manifest);
    expect(manifest.frames).toEqual([expect.objectContaining({ route: "steady", viewport: "small", file: path.join("small", "steady.png") })]);
    expect(await sha(path.join(outDir, "small", "steady.png"))).toBe(manifest.frames[0]!.sha256);
  });

  it("fails when a page prints the clock, and keeps both shots", async () => {
    const capture = captureTwin({ html: page(CLOCK_SCRIPT), routes: [{ name: "clock", hash: "#/" }], viewports: SMALL, outDir });

    await expect(capture).rejects.toThrow(new NondeterministicCaptureError(["clock@small"]));
    expect(await sha(path.join(outDir, "small", "clock.png"))).not.toBe(await sha(path.join(outDir, "small", "clock.second.png")));
  });

  // A starved browser renders no frame for longer than the quiet window, so a layout measurement is still pending.
  it("waits for a page that measures its layout on a late frame", async () => {
    const lateFrames = "<script>requestAnimationFrame = (callback) => setTimeout(callback, 600)</script>";
    const measure = '<script>requestAnimationFrame(() => setTimeout(() => { document.querySelector("p").textContent = "measured" }))</script>';
    const routes = [{ name: "layout", hash: "#/" }];
    const settled = await captureTwin({ html: page("<p>measured</p>"), routes, viewports: SMALL, outDir });

    const late = await captureTwin({ html: page(`<p>unmeasured</p>${lateFrames}${measure}`), routes, viewports: SMALL, outDir });

    expect(late.frames[0]!.sha256).toBe(settled.frames[0]!.sha256);
  });

  it("fails when a page reaches for the network", async () => {
    const capture = captureTwin({ html: page('<img src="http://127.0.0.1:9/frame.png">'), routes: [{ name: "net", hash: "#/" }], viewports: SMALL, outDir });

    await expect(capture).rejects.toThrow("asked the network for http://127.0.0.1:9/frame.png");
  });

  it("fails when a page asks Google Fonts for a face, as react-ui ships its own", async () => {
    const stylesheet = "https://fonts.googleapis.com/css2?family=Inter";
    const html = page(`<link rel="stylesheet" href="${stylesheet}"><p>steady</p>`);

    const failure = await captureTwin({ html, routes: [{ name: "fonts", hash: "#/" }], viewports: SMALL, outDir }).then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toContain(`asked the network for ${stylesheet}`);
  });
});

describe("a twin shot", () => {
  // Headless Chromium answers this now and then on a loaded machine, and it failed whole captures.
  it("asks again when Chromium answers that it could not capture", async () => {
    const answers = [new Error("page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot"), Buffer.from("synthetic-png")];
    const asked: unknown[] = [];
    const fake = partialFake<Page>({
      screenshot: async (options) => {
        asked.push(options);
        const answer = answers.shift()!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });

    const shot = await shootTwinPage(fake);

    expect(shot.toString()).toBe("synthetic-png");
    expect(asked).toEqual(Array(2).fill({ type: "png", caret: "hide", animations: "disabled" }));
  });
});

describe("the console's twin", { timeout: BROWSER_TIMEOUT_MS }, () => {
  const routes = [
    { name: "home", hash: "#/" },
    { name: "inbox", hash: "#/inbox" },
  ];

  /** The built page `pnpm build` leaves, which the test suite runs after. */
  async function consolePage(): Promise<string> {
    return embedSnapshot(await readFile(PAGE_FILE, "utf8"), await twinSnapshot());
  }

  it("renders the same bytes twice at both widths", async () => {
    const manifest = await captureTwin({ html: await consolePage(), routes, viewports: TWIN_VIEWPORTS, outDir });

    expect(manifest.frames.map((frame) => `${frame.route}@${frame.viewport}`)).toEqual(["home@phone", "home@desktop", "inbox@phone", "inbox@desktop"]);
  });

  it("renders the autoresearch run and an idea's drawer, running timers included, the same twice at both widths", async () => {
    const autoresearch = [
      { name: "autoresearch-run", hash: "#/autoresearch/ar-7c1e" },
      { name: "autoresearch-idea", hash: "#/autoresearch/ar-7c1e?idea=i-77aa2b4c6d8e" },
    ];
    const manifest = await captureTwin({ html: await consolePage(), routes: autoresearch, viewports: TWIN_VIEWPORTS, outDir });

    expect(manifest.frames.map((frame) => `${frame.route}@${frame.viewport}`)).toEqual(["autoresearch-run@phone", "autoresearch-run@desktop", "autoresearch-idea@phone", "autoresearch-idea@desktop"]);
  });

  it("fails once Date.now reaches the page", async () => {
    const html = (await consolePage()).replace("</body>", `${CLOCK_SCRIPT}</body>`);

    await expect(captureTwin({ html, routes: routes.slice(1), viewports: TWIN_VIEWPORTS, outDir })).rejects.toThrow(new NondeterministicCaptureError(["inbox@phone", "inbox@desktop"]));
  });
});
