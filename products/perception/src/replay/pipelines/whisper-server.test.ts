import { createServer, type IncomingMessage, type Server } from "node:http";
import type { PacedFrame, ReplayEventKind } from "@titan-design/media-replay";
import { afterEach, describe, expect, it } from "vitest";
import type { SileroSegments } from "./stt-common.js";
import { cliTranscriber, wavBytes, type RunProgram } from "./whisper-cli.js";
import { serverTranscriber, whisperSegments } from "./whisper-server.js";

const TERMS_PROMPT = "pnpm, launchd, SQLite";

async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) if (Buffer.isBuffer(chunk)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** A loopback stand-in for whisper-server's `/inference`: records each form and answers with fixed text. */
async function fakeServer(): Promise<{ url: string; forms: FormData[]; server: Server }> {
  const forms: FormData[] = [];
  const server = createServer((req, res) => {
    void body(req).then(async (raw) => {
      forms.push(await new Request("http://form", { method: "POST", headers: { "content-type": req.headers["content-type"] ?? "" }, body: new Uint8Array(raw) }).formData());
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ text: " turn the lamp on\n" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("fake server has no port");
  return { url: `http://127.0.0.1:${address.port}`, forms, server };
}

let open: Server | undefined;
afterEach(async () => {
  const server = open;
  open = undefined;
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe("whisper-server transcriber", () => {
  it("sends the terms prompt on the prompt row and no prompt field on the plain row", async () => {
    const fake = await fakeServer();
    open = fake.server;
    const wav = wavBytes(new Int16Array(160));

    const prompted = await serverTranscriber(fake.url, { prompt: TERMS_PROMPT })(wav);
    await serverTranscriber(fake.url, {})(wav);

    expect(prompted).toBe("turn the lamp on");
    expect(fake.forms[0]?.get("prompt")).toBe(TERMS_PROMPT);
    expect(fake.forms[1]?.has("prompt")).toBe(false);
    expect(fake.forms[1]?.get("file")).toBeInstanceOf(Blob);
  });

  it("turns temperature fallback off on a row that sets temperatureInc 0, and leaves the server default otherwise", async () => {
    const fake = await fakeServer();
    open = fake.server;
    const wav = wavBytes(new Int16Array(160));

    await serverTranscriber(fake.url, { prompt: TERMS_PROMPT, temperatureInc: 0 })(wav);
    await serverTranscriber(fake.url, { prompt: TERMS_PROMPT })(wav);

    expect(fake.forms[0]?.get("temperature_inc")).toBe("0");
    expect(fake.forms[1]?.has("temperature_inc")).toBe(false);
  });
});

describe("whisper-cli transcriber", () => {
  it("passes --prompt only when given and joins the printed lines", async () => {
    const calls: (readonly string[])[] = [];
    const run: RunProgram = (_file, args) => (calls.push(args), Promise.resolve(" turn the\n lamp on\n"));
    const wav = wavBytes(new Int16Array(160));

    const text = await cliTranscriber({ exe: "whisper-cli", model: "m.bin", threads: 2, prompt: TERMS_PROMPT }, run, new Set())(wav);
    await cliTranscriber({ exe: "whisper-cli", model: "m.bin", threads: 2 }, run, new Set())(wav);

    expect(text).toBe("turn the lamp on");
    expect(calls[0]?.slice(-2)).toEqual(["--prompt", TERMS_PROMPT]);
    expect(calls[1]).not.toContain("--prompt");
  });

  it("passes --temperature-inc only when the row sets it", async () => {
    const calls: (readonly string[])[] = [];
    const run: RunProgram = (_file, args) => (calls.push(args), Promise.resolve("ok"));
    const wav = wavBytes(new Int16Array(160));

    await cliTranscriber({ exe: "whisper-cli", model: "m.bin", threads: 2, temperatureInc: 0 }, run, new Set())(wav);
    await cliTranscriber({ exe: "whisper-cli", model: "m.bin", threads: 2 }, run, new Set())(wav);

    expect(calls[0]?.slice(-2)).toEqual(["--temperature-inc", "0"]);
    expect(calls[1]).not.toContain("--temperature-inc");
  });
});

describe("whisper segments pipeline", () => {
  const frame: PacedFrame = { kind: "audio", t_us: 0, samples: new Float32Array(320), sampleRate: 16_000, tail: false, index: 0, scheduled_ns: 0n, host_ns: 0n, lateness_ns: 0n };
  const oneSegment = (): SileroSegments => ({ push: () => Promise.resolve([new Int16Array(1600)]), flush: () => [] });

  it("turns a failed transcription into a note with the error and no final", async () => {
    const kinds: ReplayEventKind[] = [];
    const errors: unknown[] = [];
    const pipeline = whisperSegments(() => Promise.reject(new Error("HTTP 500")), oneSegment)((kind, attrs) => {
      kinds.push(kind);
      if (kind === "note") errors.push(attrs?.error);
    });

    await pipeline.push(frame);
    await pipeline.flush();

    expect(kinds).toEqual(["endpoint", "note"]);
    expect(String(errors[0])).toContain("HTTP 500");
  });
});

describe("whisper segments pipeline order", () => {
  const frame: PacedFrame = { kind: "audio", t_us: 0, samples: new Float32Array(320), sampleRate: 16_000, tail: false, index: 0, scheduled_ns: 0n, host_ns: 0n, lateness_ns: 0n };

  it("emits finals in segment-close order when a slow first segment finishes after a fast second one", async () => {
    const twoSegments = (): SileroSegments => ({ push: () => Promise.resolve([new Int16Array(3200), new Int16Array(160)]), flush: () => [] });
    let releaseFirst = (): void => undefined;
    const transcribe = (wav: Uint8Array) =>
      wav.byteLength > 1000 ? new Promise<string>((resolve) => (releaseFirst = () => resolve("first long segment"))) : Promise.resolve("second");
    const finals: unknown[] = [];
    const pipeline = whisperSegments(transcribe, twoSegments)((kind, attrs) => {
      if (kind === "final") finals.push(attrs?.text);
    });

    await pipeline.push(frame);
    await new Promise((resolve) => setImmediate(resolve));
    releaseFirst();
    await pipeline.flush();

    expect(finals).toEqual(["first long segment", "second"]);
  });
});

describe("wavBytes", () => {
  it("writes a 16 kHz mono 16-bit RIFF header ahead of the samples", () => {
    const wav = Buffer.from(wavBytes(new Int16Array([1, -1])));

    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt32LE(40)).toBe(4);
    expect(wav.readInt16LE(46)).toBe(-1);
  });
});
