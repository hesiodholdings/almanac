# Provenance

Where every part of this repository comes from.

## Source code (src/)

Written from scratch for this project, in a private codebase owned by Hesiod Holdings LLC, under clean-room rules:
formats and checks were learned from public documentation, public agency specifications and the published DCMA
14-point assessment; no commercial scheduling product was installed, run, decompiled or signed up for; nothing
behind a login or licence agreement was used; no code was copied from any other project.

- `src/engine/` the schedule model, calendars, CPM passes, float, baselines, resource loading, duration types,
  schedule log, checks and compare.
- `src/formats/xer`, `src/formats/p6xml`, `src/formats/mspdi` the readers and writers.
- `src/io.ts`, `src/summary.ts`, `src/mcp/` written for this package.
- `src/sample.ts` an invented sample schedule.

Format facts (element names, field names, coded values) were confirmed against public documentation and, where
documentation is silent, against the public source and test files of MPXJ (LGPL-2.1). The URLs are listed in
docs/XER.md, docs/P6-XML.md and docs/MSPDI.md. No MPXJ code, data or binary is in this repository.

## Tests and fixtures (tests/)

- `tests/golden/` two hand-worked networks (G1, G2) with every date and float worked out by hand
  (docs/G1.md, docs/G2.md).
- `tests/fixtures/xer`, `p6xml`, `mspdi` small hand-written files with invented projects, names, dates and amounts.
- `tests/fixtures/synthetic` written by `scripts/fixtures.ts` from invented schedules (`npm run fixtures`).

No fixture holds data from a real project, owner or contractor.

## Documentation (docs/)

Our own notes on each format and on each check, with the public sources cited.

## Dependencies

Runtime: @modelcontextprotocol/sdk (MIT) and zod (MIT), for the MCP server only. Development: typescript
(Apache-2.0), tsup (MIT), vitest (MIT), vite-node (MIT), @types/node (MIT). The production dependency tree holds
MIT, ISC, BSD-2-Clause and BSD-3-Clause licences only.
