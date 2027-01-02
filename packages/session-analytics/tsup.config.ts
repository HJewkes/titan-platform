import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/timeline-entry.ts", "src/recall-entry.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
});
