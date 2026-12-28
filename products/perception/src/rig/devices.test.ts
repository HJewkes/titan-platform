import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { defaultOutputOf, macDevices } from "./devices.js";
import type { PipedChild } from "./probe.js";

/** A spawner that records each command and answers with fixed stdout and exit code. */
function scripted(stdout: string, code = 0): { calls: string[][]; spawn: (command: string, args: readonly string[]) => PipedChild } {
  const calls: string[][] = [];
  return {
    calls,
    spawn: (command, args) => {
      calls.push([command, ...args]);
      const out = new PassThrough();
      const err = new PassThrough();
      setImmediate(() => out.end(stdout));
      err.end();
      return { pid: 9, stdin: new PassThrough(), stdout: out, stderr: err, done: new Promise((resolve) => out.on("end", () => resolve(code))), kill: () => undefined };
    },
  };
}

describe("rig devices", () => {
  it("finds the default output device in system_profiler's nested audio listing", () => {
    const json = JSON.stringify({ SPAudioDataType: [{ _name: "devices", _items: [{ _name: "Test Mic" }, { _name: "Test Speakers", coreaudio_default_audio_output_device: "spaudio_yes" }] }] });

    expect(defaultOutputOf(json)).toBe("Test Speakers");
  });

  it("records the witness at 48 kHz mono 16-bit and plays the owner clip to the named speakers", () => {
    const spawner = scripted("");
    const devices = macDevices(spawner.spawn);

    devices.startWitness("/takes/witness.wav", "Test Mic");
    devices.playOwner("/clips/owner.wav", "Test Speakers");

    expect(spawner.calls).toEqual([
      ["sox", "-q", "-t", "coreaudio", "Test Mic", "-r", "48000", "-c", "1", "-b", "16", "/takes/witness.wav"],
      ["sox", "-q", "/clips/owner.wav", "-t", "coreaudio", "Test Speakers"],
    ]);
  });

  it("reads mains or battery from pmset and fails loudly when osascript fails", async () => {
    await expect(macDevices(scripted("Now drawing from 'Battery Power'\n").spawn).onBattery()).resolves.toBe(true);
    await expect(macDevices(scripted("Now drawing from 'AC Power'\n").spawn).onBattery()).resolves.toBe(false);
    await expect(macDevices(scripted("", 1).spawn).readVolume()).rejects.toThrow("osascript exited 1");
  });
});
