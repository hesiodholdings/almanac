import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", "mcp/cli": "src/mcp/cli.ts" },
  format: ["esm"],
  dts: { entry: { index: "src/index.ts" } },
  target: "node20",
  clean: true,
  splitting: true,
  sourcemap: false,
});
