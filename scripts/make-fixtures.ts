// Writes tests/fixtures/synthetic from scripts/fixtures.ts. Run after a writer change: npm run fixtures.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureFiles } from "./fixtures";

const dir = join(import.meta.dirname ?? ".", "..", "tests", "fixtures", "synthetic");
mkdirSync(dir, { recursive: true });
for (const [name, bytes] of fixtureFiles()) {
  writeFileSync(join(dir, name), bytes);
  console.log(`${name} ${bytes.length} bytes`);
}
