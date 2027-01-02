import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openLineageIndex, recall, refreshLineageIndex, type LineageIndex, type LineageLink, type RecallRequest } from "../recall-entry.js";
import { at, calls, link, message, pathOf, returns, says, typed, World } from "./recall.fixture.js";

const quotes = async (index: LineageIndex, request: RecallRequest) => (await recall(index, request)).map((hit) => hit.quote);

async function indexed(world: World, lineage: LineageLink[] = [link(1)], index = openLineageIndex(":memory:")): Promise<LineageIndex> {
  await refreshLineageIndex(index, lineage, world.ports);
  return index;
}

describe("refreshLineageIndex", () => {
  it("covers what was said, decided and sent, and nothing that was only shown to the agent", async () => {
    const world = new World();
    world.write(pathOf(1), [
      typed(101, "Use the heron port"), says(102, "The heron port is taken"), calls(103, "mcp__x_agent-chat__chat_send", { to: "peer", text: "heron sent" }),
      calls(104, "mcp__x_agent-chat__agent_spawn", { name: "w", brief: "heron brief" }), calls(105, "mcp__x_agent-chat__agent_teleport", { handoff: "heron handoff" }),
      calls(106, "Bash", { command: "active-work task add demo 'heron task'" }), calls(107, "Bash", { command: "cd x && git commit -m 'heron commit'" }),
      typed(108, "This session is being continued. heron summary", { isCompactSummary: true }),
      calls(109, "Bash", { command: "cat heron.txt" }), calls(110, "Read", { file_path: "heron.ts" }), returns(111, "heron output"), typed(112, "heron aside", { isSidechain: true }),
      typed(113, '<channel source="agent-chat" from="peer" msg_id="m-1">heron injected</channel>'), typed(114, "heron headless", { promptSource: "sdk" }), "not json heron", "",
    ]);

    const hits = await recall(await indexed(world), { query: "heron", limit: 20 });

    expect(hits).toHaveLength(8);
    expect(hits.map((h) => [h.citation, h.speaker, h.quote])).toEqual(
      expect.arrayContaining([
        [1, "human", "Use the heron port"], [2, "seat", "The heron port is taken"], [3, "seat", "peer\nheron sent"], [4, "seat", "w\nheron brief"], [5, "seat", "heron handoff"],
        [6, "seat", "active-work task add demo 'heron task'"], [7, "seat", "cd x && git commit -m 'heron commit'"], [8, "compaction", "This session is being continued. heron summary"],
      ].map(([line, speaker, quote]) => [{ kind: "transcript", session8: "aaaa0001", line }, speaker, quote])),
    );
  });

  it("leaves out the brief an agent was launched with, across refreshes", async () => {
    const world = new World();
    world.events.push(message(1, "boss", "seat", "", { kind: "agent_spawned", msgId: "id-1", body: null, meta: { briefing_chars: "40" } }));
    world.write(pathOf(1), [typed(101, "heron brief")]);
    const index = await indexed(world);
    world.append(pathOf(1), `${typed(102, "heron order")}\n`);

    await indexed(world, [link(1)], index);

    expect(await quotes(index, { query: "heron" })).toEqual(["heron order"]);
  });

  it("reads nothing when no source changed, even with a half-written last line", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "heron é one")]);
    world.append(pathOf(1), says(102, "heron two"));
    world.events.push(message(103, "peer", "seat", "heron three"));
    const index = await indexed(world);
    expect([world.bytesRead > 0, world.rowsRead]).toEqual([true, 1]);
    world.bytesRead = world.rowsRead = 0;

    await indexed(world, [link(1)], index);

    expect([world.bytesRead, world.rowsRead]).toEqual([0, 0]);
  });

  it("reads only what was appended, and picks up the line that was half written", async () => {
    const world = new World();
    const filler = Array.from({ length: 200 }, (_, i) => says(101, `filler ${i} é`));
    world.write(pathOf(1), filler);
    const half = says(102, "heron two");
    world.append(pathOf(1), half.slice(0, 20));
    const index = await indexed(world);
    world.bytesRead = 0;
    const tail = `${half.slice(20)}\n${says(103, "heron three")}\n`;
    world.append(pathOf(1), tail);

    await indexed(world, [link(1)], index);

    expect(world.bytesRead).toBe(1024 + Buffer.byteLength(half.slice(0, 20) + tail));
    expect((await recall(index, { query: "heron" })).map((h) => h.citation)).toEqual(expect.arrayContaining([201, 202].map((line) => ({ kind: "transcript", session8: "aaaa0001", line }))));
  });

  it("indexes a transcript again from its start when it is shorter than the watermark", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "heron old one"), says(102, "heron old two"), says(103, "heron old three")]);
    const index = await indexed(world);
    world.write(pathOf(1), [says(104, "heron new")]);

    await indexed(world, [link(1)], index);

    expect((await recall(index, { query: "heron" })).map((h) => [h.citation, h.quote])).toEqual([[{ kind: "transcript", session8: "aaaa0001", line: 1 }, "heron new"]]);
  });

  it("indexes a transcript again when it was replaced by a longer one", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "heron old")]);
    const index = await indexed(world);
    world.write(pathOf(1), [says(104, "egret first"), says(105, "heron new"), says(106, "more")]);

    await indexed(world, [link(1)], index);

    expect(await quotes(index, { query: "heron egret" })).toHaveLength(2);
    expect(await quotes(index, { query: "heron" })).toEqual(["heron new"]);
  });

  it("indexes each line once when two refreshes overlap", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "heron one"), says(102, "heron two")]);
    const index = openLineageIndex(":memory:");

    await Promise.all([indexed(world, [link(1)], index), indexed(world, [link(1)], index)]);

    expect((await recall(index, { query: "heron" })).map((h) => h.citation)).toEqual([2, 1].map((line) => ({ kind: "transcript", session8: "aaaa0001", line })));
  });

  it("reads a line longer than one read", async () => {
    const world = new World();
    world.write(pathOf(1), [returns(101, "x".repeat(9 * 1024 * 1024)), says(102, "heron after")]);

    expect(await quotes(await indexed(world), { query: "heron" })).toEqual(["heron after"]);
  });

  it("keeps to the messages sent while the lineage held the name, also when a successor takes over under another", async () => {
    const world = new World();
    world.events.push(message(50, "peer", "seat", "heron earlier holder"), message(150, "peer", "seat", "heron mine"), message(160, "peer", "next", "heron not yet"), message(250, "peer", "seat", "heron later holder"), message(260, "next", "peer", "heron next"));
    const first = link(1, { transcriptPath: null });
    const index = await indexed(world, [first]);
    expect(await quotes(index, { query: "heron" })).toEqual(["heron mine", "heron later holder"]);

    await indexed(world, [first, link(2, { agentName: "next", began: "successor", transcriptPath: null })], index);

    expect(await quotes(index, { query: "heron" })).toEqual(["heron next", "heron mine"]);
  });

  it("drops a session that left the lineage and refuses an empty lineage", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "heron one")]);
    world.write(pathOf(2), [says(201, "heron two")]);
    const index = await indexed(world, [link(1), link(2)]);

    expect(await refreshLineageIndex(index, [], world.ports).catch((error: unknown) => error)).toBeInstanceOf(RangeError);
    await indexed(world, [link(2)], index);

    expect(await quotes(index, { query: "heron" })).toEqual(["heron two"]);
  });

  it("resumes from the index file and stores no text in it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "recall-index-"));
    try {
      const world = new World();
      world.write(pathOf(1), [says(101, "heron one")]);
      (await indexed(world, [link(1)], openLineageIndex(path.join(dir, "seat.sqlite3")))).close();
      world.bytesRead = 0;

      const index = await indexed(world, [link(1)], openLineageIndex(path.join(dir, "seat.sqlite3")));

      expect(world.bytesRead).toBe(0);
      expect(await quotes(index, { query: "heron" })).toEqual(["heron one"]);
      expect(index.db.prepare("SELECT text FROM recall_fts").pluck().all()).toEqual([null]);
      index.close();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it("numbers a resumed launch with the generation it carries on", async () => {
    const world = new World();
    world.write(pathOf(1), [says(101, "heron one"), says(151, "heron resumed")]);
    world.write(pathOf(2), [says(201, "heron two")]);
    world.events.push(message(205, "peer", "seat", "heron mail"));
    const index = await indexed(world, [link(1), link(1, { start: at(150), began: "resume" }), link(2)]);

    expect(await quotes(index, { query: "heron", generation: 1 })).toEqual(["heron resumed", "heron one"]);
    expect(await quotes(index, { query: "heron", generation: 2 })).toEqual(["heron mail", "heron two"]);
  });
});
