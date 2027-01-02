import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/reader-schemas.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
});
