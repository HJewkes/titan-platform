import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSidecar, classify, type SidecarInput } from "./video-sidecar.js";
import { tour } from "./voice-flow-fixtures.test-helpers.js";

const explainer = { videoId: "run-a", runIds: ["run-a", "run-b"], profile: "repo-tour", scriptSha: "0123abcd", fingerprint: { beats: [] } };

function input(overrides: Partial<SidecarInput> = {}): SidecarInput {
  return { script: tour(), profile: "repo-tour", durationS: 200, stem: "parcel-desk", take: "v1", status: "review", explainer, ...overrides };
}

describe("buildSidecar", () => {
  it("writes a repo-tour video as a repo review, its promise as the description and its poster 30 % in", () => {
    const sidecar = buildSidecar(input());

    expect(sidecar).toMatchObject({
      schema: "titan-console/video-meta@1",
      title: "parcel-desk-v1 review explainer",
      description: "You can tell which scans the desk trusts",
      purpose: "repo-review",
      series: "repo-review-explainers",
      subject: { kind: "repo", id: "parcel-desk-v1" },
      take: "v1",
      status: "review",
      posterAtS: 60,
      poster: "parcel-desk-poster.jpg",
      explainer,
    });
  });

  it("stamps a daily-overview video's day subject, title, alias and series from the run's day, whatever the script id says", () => {
    const script = { ...tour(), id: "daily-overview-goal-walk", profile: "daily-overview" };

    const sidecar = buildSidecar(input({ script, profile: "daily-overview", day: "2026-11-13" }));

    expect(sidecar).toMatchObject({ title: "Daily 2026-11-13", alias: "daily-2026-11-13", purpose: "daily", series: "daily-overview", subject: { kind: "day", id: "2026-11-13" } });
  });

  it("leaves a repo-review video unchanged when the run has a day", () => {
    const withDay = buildSidecar(input({ day: "2026-11-13" }));

    expect(withDay).toEqual(buildSidecar(input()));
    expect(withDay.alias).toBeUndefined();
  });

  it("rounds the poster time to a tenth of a second", () => {
    const sidecar = buildSidecar(input({ durationS: 123.45 }));

    expect(sidecar.posterAtS).toBe(37);
  });

  it("writes the golden sidecar the theater's own test reads", () => {
    // apps/console/server/video-meta.test.ts reads this file, which is what ties the writer to the real schema.
    const golden: unknown = JSON.parse(readFileSync(path.join(import.meta.dirname, "../fixtures/video-sidecar.golden.json"), "utf8"));
    const script = { ...tour(), id: "daily-overview-goal-walk", profile: "daily-overview" };
    const daily = input({ script, profile: "daily-overview", day: "2026-11-13", explainer: { ...explainer, profile: "daily-overview" } });

    const sidecar = buildSidecar(daily);

    expect(JSON.parse(JSON.stringify(sidecar))).toStrictEqual(golden);
  });
});

describe("classify", () => {
  it.each([
    ["repo-tour", "repo-review"],
    ["repo-argument", "repo-review"],
    ["daily-overview", "daily"],
    ["paper-summary", "explainer"],
  ])("reads profile %s as purpose %s before any id heuristic", (profile, purpose) => {
    const classified = classify({ id: "parcel-desk-2026-01-05", profile: "status-x" }, profile);

    expect(classified.purpose).toBe(purpose);
  });

  it("names a daily by its id less the date, with the day as its subject", () => {
    const classified = classify({ id: "parcel-digest-2026-01-05", profile: "daily-overview" }, "daily-overview");

    expect(classified).toEqual({ title: "parcel digest 2026-01-05", purpose: "daily", series: "parcel-digest", subject: { kind: "day", id: "2026-01-05" } });
  });

  it("keeps the repo slug of a review id as the subject and the title's repo", () => {
    const classified = classify({ id: "parcel-desk-review-explainer", profile: "pr-overview" }, "pr-overview");

    expect(classified).toMatchObject({ title: "parcel-desk review explainer", subject: { kind: "repo", id: "parcel-desk" } });
  });

  it("files a design profile's video as design", () => {
    const classified = classify({ id: "parcel-desk", profile: "x" }, "system-design");

    expect(classified).toEqual({ title: "parcel desk", purpose: "design", series: "parcel-desk" });
  });
});
