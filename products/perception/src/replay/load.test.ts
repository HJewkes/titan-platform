import { describe, expect, it } from "vitest";
import { tempRoot } from "../corpus/fixtures.test-helpers.js";
import { syntheticClip } from "./fixtures.test-helpers.js";
import { storeLoader } from "./load.js";

describe("the replay clip loader", () => {
  it("refuses a 24 kHz rig clip by set and rate before reading its blob", async () => {
    const base = syntheticClip({ id: "rig-replies/r01/af_heart", set: "rig-replies", durationUs: 1_000_000, labels: {} });
    const clip = { ...base, format: { sampleRate: 24_000, channels: 1, durationUs: 1_000_000 } };

    await expect(storeLoader(tempRoot())(clip)).rejects.toThrow("rig-replies/r01/af_heart: set rig-replies is 24000 Hz audio; replay and bench read 16000 Hz clips only");
  });
});
