import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { PageMarksSchema } from "../contact-sheet.js";
import { runVideo } from "../workflow/host.js";
import { fakeHost, fakeRender, fakeScriptModel, fixture, type Fixture } from "../workflow/run-fakes.test-helpers.js";
import type { FakeRenderOptions } from "./render-fakes.test-helpers.js";

let fx: Fixture;
afterEach(() => fx.cleanup());

const TimelineSchema = z.object({ beats: z.array(z.object({ id: z.string() })) });
const artifact = (sha: string): unknown => JSON.parse(readFileSync(path.join(fx.dataDir, "artifacts", sha), "utf8"));

async function runToRender(options: FakeRenderOptions) {
  fx = fixture();
  const result = await runVideo({ spine: fx.spine, facts: fx.facts, to: "render" }, fakeHost(fx, fakeScriptModel(), fakeRender(options)));
  return { result, outputs: result.report.rows.find((row) => row.stage === "render")!.outputs };
}

describe("the render stage's page marks", () => {
  it("stores the page's marks under the timeline's beat ids, keeping t in video seconds", async () => {
    const { result, outputs } = await runToRender({ marks: [{ t: 0.5, beat: 0, kind: "step" }, { t: 7.25, beat: 1, kind: "settled" }] });

    expect(result.status, result.error).toBe("completed");
    expect(outputs).toHaveProperty("marks");
    const ids = TimelineSchema.parse(artifact(outputs.timeline!)).beats.map((beat) => beat.id);
    expect(PageMarksSchema.parse(artifact(outputs.marks!))).toEqual([{ t: 0.5, beat: ids[0], kind: "step" }, { t: 7.25, beat: ids[1], kind: "settled" }]);
  });

  it("leaves the marks output out when the page publishes none", async () => {
    const { result, outputs } = await runToRender({ marks: [] });

    expect(result.status, result.error).toBe("completed");
    expect(outputs).not.toHaveProperty("marks");
  });

  it("fails render naming a mark whose beat the timeline does not have", async () => {
    const { result } = await runToRender({ marks: [{ t: 1, beat: 999, kind: "step" }] });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("page mark at t 1 names beat 999");
  });
});
