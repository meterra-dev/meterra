import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/cli.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  clean: true,
  sourcemap: false,
  // Bundle the workspace core package; keep real npm dependencies external.
  noExternal: ["@meterra/core"],
  banner: { js: "#!/usr/bin/env node" },
});
