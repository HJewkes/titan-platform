import { z } from "zod";
import type { aec3 } from "./aec3.js";
import type { DownFrame, ProbeClient, ProbeEvent, UpFrame } from "./probe.js";
import type { TakeRecorder } from "./take-recorder.js";
import type { Take, TakesRule } from "./takes.js";

const CaptureFormat = z.object({ captureClient: z.object({ sampleRate: z.number().positive() }) });

type Aec3 = Awaited<ReturnType<typeof aec3>>;

type BargeAction = "duck" | "resume" | "stop";

/**
 * The barge-in detector: fed the stream it listens to (the processed mic, or AEC3's output) in arrival order, it
 * answers with an action or nothing. `idx` is the capture index of the chunk's first sample.
 */
interface BargeDetector {
  push(samples: Float32Array, at: { idx: number; hostAbs: string }): BargeAction | undefined;
}

/** Builds one detector per take. */
export type DetectorFactory = (take: Take) => BargeDetector;

interface Waiter {
  match: (frame: UpFrame) => boolean;
  resolve: (frame: UpFrame) => void;
  reject: (error: Error) => void;
}

interface ActiveTake {
  recorder: TakeRecorder;
  detector: BargeDetector;
}

/**
 * Pumps the probe's frames: into the take being recorded, through AEC3 when the condition has it, into the
 * detector, and to whatever is waiting for a render position or an event. Everything a take records is decided
 * here, synchronously per frame, so no frame lands in the wrong take.
 */
export class ProbeSession {
  private readonly waiters: Waiter[] = [];
  private renEnd = 0;
  private cleanedIdx: number | undefined;
  private captureRate: number | undefined;
  private active: ActiveTake | undefined;
  private ended: Error | undefined;

  constructor(
    private readonly client: ProbeClient,
    private readonly actuation: TakesRule["actuation"],
    private readonly canceller?: Aec3,
  ) {}

  /** Runs until the probe closes its stdout; any waiter still pending then fails. */
  async pump(): Promise<void> {
    try {
      for await (const frame of this.client.frames) this.dispatch(frame);
      this.fail(new Error(`probe exited mid-run: ${this.client.stderrTail().join(" | ") || "no stderr"}`));
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** Rejects every pending and later wait with the first failure. */
  fail(error: Error): void {
    this.ended ??= error;
    for (const waiter of this.waiters.splice(0)) waiter.reject(this.ended);
  }

  begin(recorder: TakeRecorder, detector: BargeDetector): void {
    if (this.captureRate !== undefined) recorder.setCaptureRate(this.captureRate);
    this.active = { recorder, detector };
  }

  finish(): void {
    this.active = undefined;
  }

  send(frame: DownFrame, why: string): void {
    const fields = frame.type === "play" ? { type: frame.type, id: frame.id, samples: frame.pcm.length } : frame;
    this.active?.recorder.note("cmd", { ...fields, why, renIdx: this.renEnd });
    this.client.send(frame);
  }

  waitFor(match: (frame: UpFrame) => boolean): Promise<UpFrame> {
    if (this.ended) return Promise.reject(this.ended);
    return new Promise((resolve, reject) => this.waiters.push({ match, resolve, reject }));
  }

  waitForEvent(what: string, id?: string): Promise<ProbeEvent> {
    const event = this.waitFor((f) => f.type === "evt" && f.header.what === what && (id === undefined || f.header.id === id)).then((frame) => {
      if (frame.type !== "evt") throw new Error(`waited for event ${what} but matched a ${frame.type} frame`);
      return frame.header;
    });
    // A take holds several event waits at once; one it never reaches must not crash the run before the volume is restored.
    event.catch(() => undefined);
    return event;
  }

  /** Settles once the active take's recorder holds the whole end chirp. */
  async recorded(recorder: TakeRecorder): Promise<void> {
    if (!recorder.done) await this.waitFor(() => recorder.done);
  }

  /** Settles once a render buffer reaching `idx` has been handed to the speaker. */
  async renderPast(idx: number): Promise<number> {
    if (this.renEnd < idx) await this.waitFor((f) => f.type === "ren" && f.header.idx + f.header.n >= idx);
    return this.renEnd;
  }

  private dispatch(frame: UpFrame): void {
    if (frame.type === "ren") {
      this.renEnd = frame.header.idx + frame.header.n;
      this.canceller?.render(frame.pcm);
    }
    if (frame.type === "evt" && frame.header.what === "format") this.noteFormat(frame.header);
    this.active?.recorder.frame(frame);
    if (frame.type === "cap") this.listen(frame.header.idx, frame.header.hostAbs, frame.pcm);
    for (const waiter of this.waiters.filter((w) => w.match(frame))) {
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.resolve(frame);
    }
  }

  private noteFormat(header: ProbeEvent): void {
    const format = CaptureFormat.safeParse(header);
    if (format.success) this.captureRate = format.data.captureClient.sampleRate;
  }

  private listen(idx: number, hostAbs: string, pcm: Float32Array): void {
    let heard = pcm;
    let at = idx;
    if (this.canceller) {
      this.cleanedIdx ??= idx;
      at = this.cleanedIdx;
      heard = this.canceller.capture(pcm);
      this.cleanedIdx += heard.length;
      this.active?.recorder.cleaned(at, heard);
    }
    if (!this.active || heard.length === 0) return;
    const action = this.active.detector.push(heard, { idx: at, hostAbs });
    if (action) this.actuate(action);
  }

  private actuate(action: BargeAction): void {
    this.active?.recorder.note("detector", { action, renIdx: this.renEnd });
    if (action === "stop") this.send({ type: "stop", rampMs: this.actuation.stop.rampMs }, "detector");
    else this.send({ type: "gain", ...this.actuation[action] }, "detector");
  }
}
