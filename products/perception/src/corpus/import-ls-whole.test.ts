import { describe, expect, it } from "vitest";
import { listedUtterances } from "./import-ls-whole.js";

describe("listedUtterances", () => {
  it("takes every flac under the split and nothing else, sorted by id", () => {
    const listing = [
      "LibriSpeech/dev-x/4471/90210/",
      "LibriSpeech/dev-x/4471/90210/4471-90210.trans.txt",
      "LibriSpeech/dev-x/4471/90210/4471-90210-0001.flac",
      "LibriSpeech/dev-x/4471/90210/4471-90210-0000.flac",
      "LibriSpeech/test-x/12/34/12-34-0000.flac",
      "LibriSpeech/README.TXT",
    ].join("\n");

    expect(listedUtterances(listing, "dev-x")).toEqual(["4471-90210-0000", "4471-90210-0001"]);
  });
});
