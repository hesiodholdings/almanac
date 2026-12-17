#!/usr/bin/env node
// The almanac-mcp command: the MCP server on stdio.
import { main } from "./server";

main().catch((e: unknown) => {
  process.stderr.write(`almanac-mcp: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
