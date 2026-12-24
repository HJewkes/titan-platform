import type { SherpaKeywordResult, SherpaKeywordSpotter, SherpaSpeakerExtractor, SherpaStream, SherpaWaveform } from "./sherpa-loader.js";

export class FakeStream implements SherpaStream {
  readonly waves: SherpaWaveform[] = [];
  consumed = 0;
  finished = false;
  acceptWaveform(wave: SherpaWaveform): void {
    this.waves.push(wave);
  }
  inputFinished(): void {
    this.finished = true;
  }
}

export class UnusedKeywordSpotter implements SherpaKeywordSpotter {
  createStream(): SherpaStream {
    throw new Error("unused");
  }
  isReady(): boolean {
    return false;
  }
  decode(): void {}
  reset(): void {}
  getResult(): SherpaKeywordResult {
    throw new Error("unused");
  }
}

export class UnusedSpeakerExtractor implements SherpaSpeakerExtractor {
  readonly dim = 0;
  createStream(): SherpaStream {
    throw new Error("unused");
  }
  isReady(): boolean {
    return false;
  }
  compute(): Float32Array {
    throw new Error("unused");
  }
}

/** The fake stream a fake made, found by identity so a fake method can take the addon's own stream type. */
export function own(streams: readonly FakeStream[], stream: SherpaStream): FakeStream {
  const found = streams.find((s) => s === stream);
  if (found === undefined) throw new Error("stream from another fake");
  return found;
}
