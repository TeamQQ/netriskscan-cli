import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", cli: "src/cli.ts" },
  format: ["esm"],
  target: "node20",
  splitting: false,
  sourcemap: true,
  clean: true,
  external: ["@napi-rs/keyring"],
  dts: { entry: "src/index.ts" },
  shims: false,
});
