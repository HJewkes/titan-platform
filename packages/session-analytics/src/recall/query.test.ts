import { lineSourceFromTexts, verifyCitation } from "@titan-design/evidence";
import { describe, expect, it } from "vitest";
import { formatCitation, neighbours, openLineageIndex, recall, refreshLineageIndex, type LineageIndex, type LineageLink, type RecallCitation } from "../recall-entry.js";
import { link, message, pathOf, returns, says, typed, World } from "./recall.fixture.js";

async function indexed(world: World, lineage: LineageLink[]): Promise<LineageIndex> {
  const index = openLineageIndex(":memory:");
  await refreshLineageIndex(index, lineage, world.ports);
  return index;
}
const t = (generation: number, line: number): RecallCitation => ({ kind: "transcript", session8: `aaaa000${generation}`, line });

describe("recall", () => {
  it("finds from generation 3 a fact stated only in generation 1", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "Nothing yet."), says(102, "We chose the walnut queue because it keeps order.")]);
    world.write(pathOf(2), [says(201, "Carrying on.")]);
    world.write(pathOf(3), [says(301, "Starting.")]);
    const index = await indexed(world, [link(1), link(2), link(3)]);

    const hits = await recall(index, { query: "why did we pick the walnut queue?" });

    expect(hits).toEqual([{ citation: t(1, 2), at: "2026-01-01T01:42:00.000Z", speaker: "seat", quote: "We chose the walnut queue because it keeps order.", pruned: false }]);
    expect(await recall(index, { query: "walnut", generation: 3 })).toEqual([]);
  });

  it("finds a report on the bus although the transcript holds it only as an injected block", async () => {
    const world = new World();
    const report = "Status: DONE\nThe walnut migration landed.";
    world.write(pathOf(1), [typed(101, `<channel source="agent-chat" from="worker" msg_id="m-101">${report}</channel>`)]);
    world.events.push(message(101, "worker", "seat", report));

    expect(await recall(await indexed(world, [link(1)]), { query: "walnut migration" })).toEqual([
      { citation: { kind: "event", eventId: 101 }, at: "2026-01-01T01:41:00.000Z", speaker: "worker", quote: report, pruned: false },
    ]);
  });

  it("returns #123 for about #123 and not #1234", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "Opened #1234 for review"), says(102, "Opened #123 for review"), says(103, "Merged acme/demo#123")]);
    const index = await indexed(world, [link(1)]);

    expect((await recall(index, { about: "#123" })).map((h) => h.quote)).toEqual(["Merged acme/demo#123", "Opened #123 for review"]);
    expect((await recall(index, { query: "review", about: "#123" })).map((h) => h.quote)).toEqual(["Opened #123 for review"]);
  });

  it("matches an agent or a message id by the fields of a message", async () => {
    const world = new World();
    world.events.push(message(101, "relay", "seat", "From relay"), message(102, "seat", "relay", "To them", { ref: "m-101" }), message(103, "relays", "seat", "Other"));
    const index = await indexed(world, [link(1)]);

    expect((await recall(index, { about: "relay" })).map((h) => h.quote)).toEqual(["To them", "From relay"]);
    expect((await recall(index, { about: "m-101" })).map((h) => h.quote)).toEqual(["To them", "From relay"]);
  });

  it("marks a hit pruned, with no quote, when its transcript, its line or its event is gone", async () => {
    const world = new World();
    for (const n of [1, 2, 3]) world.write(pathOf(n), [says(100 * n, "filler"), says(100 * n + 1, `walnut ${n}`)]);
    world.events.push(message(350, "peer", "seat", "walnut mail"));
    const index = await indexed(world, [link(1), link(2), link(3)]);
    world.files.delete(pathOf(1));
    await refreshLineageIndex(index, [link(1, { transcriptPath: null }), link(2), link(3)], world.ports);
    world.write(pathOf(2), [says(200, "filler")]);
    world.write(pathOf(3), [says(300, "filler"), says(301, "WALNUT 3")]);
    world.events.pop();

    const hits = await recall(index, { query: "walnut" });

    expect(hits.map((h) => [formatCitation(h.citation), h.quote, h.pruned])).toEqual([["e:350", null, true], ["t:aaaa0003:L2", null, true], ["t:aaaa0002:L2", null, true], ["t:aaaa0001:L2", null, true]]);
  });

  it("returns quotes of at most 400 characters that hold the match and pass verifyCitation on the cited line", async () => {
    const world = new World();
    const pad = (n: number) => `😀 word "${n}"\t`.repeat(200);
    const texts = [`${pad(1)}walnut one ${pad(2)}`, `${pad(3)}walnut`, `walnut ... two…\n\nthree ${pad(4)}`, "walnut"];
    world.write(pathOf(1), texts.map((text, i) => says(101 + i, text)));
    world.events.push(message(150, "peer", "seat", `line\n${pad(5)}\nwalnut mail\n${pad(6)}`));
    const index = await indexed(world, [link(1)]);

    const hits = await recall(index, { query: "walnut" });

    expect(hits).toHaveLength(5);
    for (const { citation, quote } of hits) {
      const body = citation.kind === "event" ? world.events[0]!.body! : texts[citation.line - 1]!;
      expect(quote!.length).toBeLessThanOrEqual(400);
      expect(quote).toContain("walnut");
      expect(Buffer.from(quote!).toString()).toBe(quote);
      expect(verifyCitation(lineSourceFromTexts({ source: body }), { path: "source", lineStart: 1, lineEnd: body.split("\n").length, quote: quote! })).toMatchObject({ ok: true });
    }
  });

  it("gives no quote for a line too short to check", async () => {
    const world = new World();
    world.write(pathOf(1), [typed(101, "no")]);

    expect(await recall(await indexed(world, [link(1)]), { query: "no" })).toMatchObject([{ citation: t(1, 1), speaker: "human", quote: null, pruned: false }]);
  });

  it("returns 8 hits by default and never more than 20", async () => {
    const world = new World();
    world.write(pathOf(1), Array.from({ length: 30 }, (_, i) => says(101, `walnut ${i}`)));
    const index = await indexed(world, [link(1)]);

    const counts = await Promise.all([undefined, 3, 500].map(async (limit) => (await recall(index, { query: "walnut", limit })).length));

    expect(counts).toEqual([8, 3, 20]);
  });

  it("takes any text as a query, and refuses a request that asks for nothing", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "walnut")]);
    const index = await indexed(world, [link(1)]);
    const failure = (request: object) => recall(index, request).catch((error: unknown) => error);

    expect(await recall(index, { query: 'walnut" AND (NEAR* -x:' })).toHaveLength(1);
    expect(await recall(index, { query: "?!" })).toEqual([]);
    expect(await failure({ query: " " })).toBeInstanceOf(RangeError);
    expect(await failure({ query: "walnut", limit: 0 })).toBeInstanceOf(RangeError);
    expect(await recall(openLineageIndex(":memory:"), { query: "walnut" }).catch((error: unknown) => String(error))).toContain("refresh");
  });
});

describe("neighbours", () => {
  it("returns the lines said around a hit, oldest first, and skips what is not indexed", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "one"), says(102, "two"), returns(103, "tool output"), says(104, "walnut"), says(105, "four"), says(106, "five")]);
    world.write(pathOf(2), [says(201, "elsewhere")]);
    const index = await indexed(world, [link(1), link(2)]);

    expect((await neighbours(index, { citation: t(1, 4) }, 1)).map((h) => [h.citation, h.quote])).toEqual([[t(1, 2), "two"], [t(1, 4), "walnut"], [t(1, 5), "four"]]);
    expect(await neighbours(index, { citation: { kind: "transcript", session8: "ffffffff", line: 1 } })).toEqual([]);
  });

  it("returns the messages around an event", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "not a message")]);
    for (const id of [110, 120, 130, 140]) world.events.push(message(id, "peer", "seat", `mail ${id}`));
    const index = await indexed(world, [link(1)]);

    expect((await neighbours(index, { citation: { kind: "event", eventId: 120 } }, 1)).map((h) => h.quote)).toEqual(["mail 110", "mail 120", "mail 130"]);
  });
});
