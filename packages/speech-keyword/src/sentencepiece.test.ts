import { describe, expect, it } from "vitest";
import { readSentencePieceModel, tokenisePhrase } from "./sentencepiece.js";
import { sentencePieceModel } from "./sentencepiece.test-helpers.js";

const CONTROL = 3;
const UNKNOWN = 2;

const scores = readSentencePieceModel(
  sentencePieceModel([
    ["<unk>", 0, UNKNOWN],
    ["<s>", 0, CONTROL],
    ["▁HE", -1],
    ["Y", -1],
    ["▁HEY", -5],
    ["▁CO", -2],
    ["A", -2],
    ["CH", -2],
    ["C", -3],
    ["H", -3],
    ["▁", -4],
    ["O", -4],
  ]),
);

describe("readSentencePieceModel", () => {
  it("keeps normal pieces with their float scores and drops control and unknown pieces", () => {
    expect(scores.get("▁HEY")).toBe(-5);
    expect(scores.get("▁HE")).toBe(-1);
    expect(scores.has("<unk>")).toBe(false);
    expect(scores.has("<s>")).toBe(false);
  });

  it("throws on a truncated model rather than returning a partial vocabulary", () => {
    const whole = sentencePieceModel([["▁HE", -1]]);

    expect(() => readSentencePieceModel(whole.subarray(0, 5))).toThrow(/truncated/);
  });
});

describe("tokenisePhrase", () => {
  it("picks the segmentation with the best summed score, not the longest piece", () => {
    expect(tokenisePhrase("hey coach", scores)).toEqual({
      phrase: "hey coach",
      tokens: ["▁HE", "Y", "▁CO", "A", "CH"],
      unknown: [],
    });
  });

  it("collapses runs of whitespace and ignores leading and trailing spaces", () => {
    expect(tokenisePhrase("  Hey \t COACH ", scores).tokens).toEqual(["▁HE", "Y", "▁CO", "A", "CH"]);
  });

  it("lists a character no piece covers instead of dropping it", () => {
    const result = tokenisePhrase("hey!", scores);

    expect(result.tokens).toEqual(["▁HE", "Y", "!"]);
    expect(result.unknown).toEqual(["!"]);
  });
});
