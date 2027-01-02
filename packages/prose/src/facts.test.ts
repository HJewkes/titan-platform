import { describe, expect, it } from "vitest";
import { extractFacts } from "./facts.js";

const factsIn = (text: string): string[] => extractFacts(text).map((fact) => `${fact.kind}: ${fact.raw}`);

describe("extractFacts", () => {
  it("finds one fact of every kind", () => {
    const text = "Marlowe ran `dig --deep` with --fast on farm/plot.ts for AB-45, and 3 rows were not dug.";

    expect(factsIn(text)).toEqual([
      "code: dig --deep", "path: farm/plot.ts", "flag: --fast", "id: AB-45", "number: 3", "name: Marlowe", `negation: ${text}`,
    ]);
  });

  it("reads a capitalised word that opens a sentence as a name", () => {
    expect(factsIn("Orwell wrote the preface.")).toEqual(["name: Orwell"]);
  });

  it("does not read an opening word as a name when it is a function word or appears in lower case elsewhere", () => {
    expect(factsIn("Pumps broke again. They need oil. The pumps are old.")).toEqual([]);
  });

  it("still reads an opening name when only a path repeats it in lower case", () => {
    expect(factsIn("Orwell wrote it. See notes/orwell.md for more.")).toContain("name: Orwell");
  });

  it("gives equal numbers one norm, whatever their form", () => {
    const norms = (text: string): string[] => extractFacts(text).map((fact) => fact.norm);

    expect(norms("It took 1,200 steps.")).toEqual(["1200"]);
    expect(norms("It took two steps.")).toEqual(["2"]);
    expect(norms("It grew 12 percent.")).toEqual(["12%"]);
  });

  it("reads the sign and the attached unit as part of a number", () => {
    const norms = (text: string): string[] => extractFacts(text).map((fact) => fact.norm);

    expect(norms("It moved -5% in 10ms.")).toEqual(["-5%", "10ms"]);
    expect(norms("It fell to minus five.")).toEqual(["-5"]);
  });

  it("reads both ends of a range and every part of a date", () => {
    expect(factsIn("It takes 3-5 days from 2031-04-09.")).toEqual(["number: 3", "number: 5", "number: 2031", "number: 04", "number: 09"]);
  });

  it("drops the full stop after an address", () => {
    expect(factsIn("It is at https://example.com/soil.")).toEqual(["path: https://example.com/soil"]);
  });

  it("lists a fact once a sentence, and again in the next sentence", () => {
    const facts = extractFacts("- We saw 4 owls and 4 bats.\n- Then 4 left.");

    expect(facts.map((fact) => [fact.raw, fact.sentence])).toEqual([["4", "We saw 4 owls and 4 bats."], ["4", "Then 4 left."]]);
  });

  it("finds nothing in an empty text", () => {
    expect(extractFacts(" \n\n")).toEqual([]);
  });
});
