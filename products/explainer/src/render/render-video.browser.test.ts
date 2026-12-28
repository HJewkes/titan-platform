import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { qaCoreReport } from "../qa/qa-core.js";
import { chromiumQaEngine, type QaEngine } from "../qa/qa-engine.js";
import { fakeQa } from "../qa/qa-fakes.test-helpers.js";
import type { QaReport } from "../qa/qa-report.js";
import { resolvedFor, soloScript } from "../template-fill/fill-fixtures.test-helpers.js";
import { qaGateChecks } from "../qa/qa-gates.js";
import { qaGateWith, type EncodedQa, type RenderQa } from "./qa-gate.js";
import { probeStreams, timelineOf } from "./render-fixtures.test-helpers.js";
import { defaultRenderDeps, renderVideo } from "./render-video.js";

/** A synthetic two-beat page that speaks `__titanMotion` by hand: the beat id and t, on a colour per beat. */
const PAGE = `<!doctype html><html><body style="margin:0"><div id="stage" style="position:absolute;inset:0;font:96px sans-serif"></div>
<script>
const stage = document.getElementById("stage");
window.__titanMotion = {
  duration: 2,
  seek(t) { stage.textContent = (t < 1 ? "beat-1 " : "beat-2 ") + t.toFixed(3); stage.style.background = t < 1 ? "#cde" : "#edc"; },
  ready() { return Promise.resolve(); },
};
window.__titanMotion.seek(0);
</script></body></html>`;

/** A still 4 s page that paints only its left half, as a plate beat's overlay leaves the rest of the frame unpainted. */
const OVERLAY_PAGE = `<!doctype html><html><body style="margin:0"><div style="position:absolute;left:0;top:0;width:960px;height:1080px;background:#c33"></div>
<script>window.__titanMotion = { duration: 4, seek() {}, ready() { return Promise.resolve(); } };</script></body></html>`;

/** qa's report as render's encoded check builds it: page findings from the fake browser, the media scans real on the MP4. */
function compositeQa(dir: string, seen: { mp4: string; report: QaReport }[]): EncodedQa {
  const media = chromiumQaEngine();
  const engine: QaEngine = { ...fakeQa(), durationS: media.durationS, frameDiffs: media.frameDiffs, mediaScan: media.mediaScan, flashScan: media.flashScan };
  const script = soloScript({ beat: "list", labels: ["tick Two lanes"] });
  const resolved = { schema: "explainer.resolved/v1", profile: script.profile, beats: resolvedFor(script).beats, budgets: [] };
  const timeline = { durationS: 4, beats: [{ id: "beat-1", kind: "title", startS: 0, durationS: 4, slots: {} }] };
  return async (pageUrl, { mp4, vtt }) => {
    const sources = { pageUrl, mp4, timeline, words: { beats: [] }, script, resolved, vtt: readFileSync(vtt, "utf8"), lead: new Set<string>(), cropDir: path.join(dir, "crops"), put: () => "0".repeat(64) };
    const report = await qaCoreReport(sources, engine, { sha: "f".repeat(64), gate: [], inspect: {} });
    seen.push({ mp4, report });
    return report;
  };
}

/** RGB bytes of the frame at `atS`, left (the painted overlay) or right (what the page leaves unpainted) half, at 1/4 scale. */
function halfAt(mp4: string, atS: number, half: "left" | "right"): Buffer {
  const crop = `crop=960:1080:${half === "left" ? 0 : 960}:0,scale=240:270`;
  return execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", String(atS), "-i", mp4, "-frames:v", "1", "-vf", crop, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
}

const meanOf = (bytes: Buffer): number => bytes.reduce((sum, byte) => sum + byte, 0) / bytes.length;

let server: Server;
let url: string;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "explainer-render-browser-"));
  server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(req.url === "/overlay" ? OVERLAY_PAGE : PAGE));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error(`test server is not on a TCP port: ${String(address)}`);
  url = `http://127.0.0.1:${address.port}/`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

describe("renderVideo in a real browser", { timeout: 180_000 }, () => {
  it("renders a 2 s page to 60 frames of 1920x1080 H.264 with an AAC track", async () => {
    const timeline = timelineOf([1, 1]);

    const result = await renderVideo({ timeline, pageUrl: url, pageSha: "c".repeat(64), workers: 2, outDir: dir, stem: "browser" }, defaultRenderDeps);

    const [video, audio] = probeStreams(result.mp4);
    expect(video).toMatchObject({ codec_name: "h264", width: 1920, height: 1080, nb_read_frames: "60" });
    expect(audio?.codec_name).toBe("aac");
    expect(result.data).toMatchObject({ frames: 60, pageDurationS: 2, durationS: 2, draft: true });
  });

  it("composites a still overlay over a moving plate, and qa's encoded check scans the composite", async () => {
    const plate = path.join(dir, "testsrc.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=4", plate]);
    const seen: { mp4: string; report: QaReport }[] = [];
    const qa: RenderQa = { mode: "gate", gate: { sha: "f".repeat(64), gate: [], inspect: {} }, encoded: compositeQa(dir, seen) };
    const deps = { ...defaultRenderDeps, qaGate: qaGateWith(fakeQa()) };

    const result = await renderVideo({ timeline: timelineOf([4]), pageUrl: `${url}overlay`, pageSha: "c".repeat(64), workers: 2, outDir: path.join(dir, "plated"), stem: "plated", qa, plate: { video: plate } }, deps);

    const [scanned] = seen;
    expect(scanned?.mp4).toBe(result.mp4);
    expect(scanned?.report.mediaScan.freeze).toEqual([]);
    expect(qaGateChecks(JSON.stringify(scanned?.report)).find((check) => check.name === "frozen-frames")?.pass).toBe(true);
    expect(halfAt(result.mp4, 3.5, "right").equals(halfAt(result.mp4, 0.5, "right"))).toBe(false);
    expect(meanOf(halfAt(result.mp4, 3.5, "left"))).toBeCloseTo((0xcc + 0x33 + 0x33) / 3, -1);
    expect(result.data.shas.plate).toMatch(/^[0-9a-f]{64}$/);
  });
});
