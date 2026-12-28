import { defineConfig } from "tsup";

export default defineConfig({
  // The sherpa-stt and moonshine decoders run in workers and the Smart Turn model in a child process, each from its own entry file beside bin.js.
  entry: {
    index: "src/index.ts",
    bin: "src/bin.ts",
    "sherpa-worker": "src/replay/pipelines/sherpa-worker.ts",
    "moonshine-worker": "src/replay/pipelines/moonshine-worker.ts",
    "smart-turn-child": "src/replay/pipelines/smart-turn-child.ts",
  },
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
});
