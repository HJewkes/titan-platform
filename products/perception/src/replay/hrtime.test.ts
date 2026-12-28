import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";

const EXCHANGES = 10;

// Answers each line on stdin with its own hrtime, so the parent can compare clock bases.
const ECHO = `require("node:readline").createInterface({ input: process.stdin }).on("line", () => process.stdout.write(process.hrtime.bigint() + "\\n")); process.stdout.write("ready\\n");`;

const abs = (n: bigint): bigint => (n < 0n ? -n : n);

interface Exchange {
  sentNs: bigint;
  childNs: bigint;
  receivedNs: bigint;
}

async function exchangeClocks(count: number): Promise<Exchange[]> {
  const child = spawn(process.execPath, ["-e", ECHO], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    await lines.next();
    const exchanges: Exchange[] = [];
    for (let i = 0; i < count; i++) {
      const sentNs = process.hrtime.bigint();
      child.stdin.write("t\n");
      const reply = await lines.next();
      if (reply.done) throw new Error("the clock child exited before answering");
      exchanges.push({ sentNs, childNs: BigInt(reply.value), receivedNs: process.hrtime.bigint() });
    }
    return exchanges;
  } finally {
    child.kill();
  }
}

/**
 * Risk R6: out-of-process pipelines stamp events with their own `process.hrtime.bigint()`, and the
 * harness subtracts its frame times from them. That only works if both processes share a base.
 */
describe("process.hrtime.bigint across processes", () => {
  it("puts the child's reading inside the parent's send-to-receive window on every exchange", async () => {
    const exchanges = await exchangeClocks(EXCHANGES);

    const offsets = exchanges.map(({ sentNs, childNs, receivedNs }) => childNs - (sentNs + receivedNs) / 2n);
    const largest = offsets.map(abs).reduce((max, o) => (o > max ? o : max), 0n);
    console.info(`R6: largest |child - parent midpoint| over ${EXCHANGES} exchanges: ${Number(largest) / 1e6} ms`);

    // Causality, not a time budget: with one shared base the child reads its clock after the send and before the reply lands, however loaded the host.
    const outsideWindow = exchanges.filter(({ sentNs, childNs, receivedNs }) => childNs < sentNs || childNs > receivedNs);
    expect(outsideWindow).toEqual([]);
  });
});
