import { defineConfig } from "tsup";

export default defineConfig({
  // The sherpa-stt decoder runs in a worker, which loads its own entry file beside bin.js.
  entry: { index: "src/index.ts", bin: "src/bin.ts", "sherpa-worker": "src/replay/pipelines/sherpa-worker.ts" },
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
});
