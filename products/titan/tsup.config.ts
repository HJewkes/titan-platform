import { defineConfig } from "tsup";

const page = "src/sessions/panel/page";

export default defineConfig([
  {
    entry: ["src/index.ts", "src/bin.ts"],
    format: ["esm"],
    dts: { entry: "src/index.ts" },
    // Both builds write under dist/ at once, so neither may clear it.
    clean: false,
    sourcemap: true,
  },
  {
    // The sessions panel page: one self-contained script beside its HTML and CSS.
    entry: { panel: `${page}/main.ts` },
    outDir: "dist/panel",
    onSuccess: `cp ${page}/index.html ${page}/panel.css dist/panel/`,
    format: ["esm"],
    platform: "browser",
    outExtension: () => ({ js: ".js" }),
    noExternal: [/.*/],
    splitting: false,
    minify: true,
    clean: false,
    dts: false,
  },
]);
