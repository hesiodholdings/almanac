# Almanac

**by [Hesiod](https://hesiodholdings.com)**. Hesiod Holdings designs, builds and runs custom AI agents and data systems on the software a company already runs. Support: contact@hesiodholdings.com.
Read, write, calculate and check construction schedules in the file formats the industry exchanges: Primavera P6
XER, Primavera P6 XML and Microsoft Project XML. A self-contained TypeScript library, plus an MCP server so Claude
(or any MCP client) can open a schedule file and answer questions about it.

- **Read and write** all three formats into one plain schedule model, and write any schedule back out in any of them.
- **Calculate** with a full CPM engine: forward and backward passes from the data date, retained logic or progress
  override, all four relationship types with leads and lags on the right calendar, constraints, calendars with
  holidays, total and free float, the longest path, float paths and near-critical bands.
- **Check** a schedule against the DCMA 14-point assessment and a set of general owner-specification checks.
- **Compare** two versions of a schedule: activities added and deleted, duration, logic, lag, constraint and progress
  changes, finish slips, and who joined or left the longest path.

## For schedulers

What it reads from each file:

| | P6 XER | P6 XML | MS Project XML |
|---|---|---|---|
| Project, data date, must-finish-by | yes | yes | yes |
| WBS | yes | yes | yes (summary tasks) |
| Activities, types, durations, progress, constraints | yes | yes | yes |
| Relationships (FS, SS, FF, SF) with lags | yes | yes | yes |
| Calendars, work weeks, holidays and exceptions | yes | yes | yes |
| Resources, roles, assignments, costs, expenses | yes | yes | resources and assignments |
| Activity codes | yes | yes | outline codes |
| Baselines | from a second file | yes | yes |
| Several projects in one file | pick one by id | pick one by id | one per file |

Anything a reader cannot hold, or has to adjust, is reported as an issue with where it happened. Nothing is dropped
silently. Durations and float are counted in workdays on each activity's own calendar.

**MPP files.** Binary `.mpp` files are not read directly. Save the file as XML from Microsoft Project (File, Save As,
XML Format), or convert it with the open-source [MPXJ](https://www.mpxj.org) tool, and read the XML.

**Health checks.** `schedule_health` runs the fourteen DCMA points (logic, leads, lags, relationship types, hard
constraints, high float, negative float, high duration, invalid dates, resources, missed tasks, critical path test,
CPLI and BEI) with the published thresholds, and the general specification checks drawn from public agency Section
01 32 16 specifications. Every check, its rule, its default limit and its sources are written out in
[docs/SPEC-CHECKS.md](docs/SPEC-CHECKS.md). Limits can be set per project.

## For developers

```sh
npm install @hesiod/almanac
```

```js
import { readFileSync } from "node:fs";
import { readSchedule, criticalPath, scheduleHealth } from "@hesiod/almanac";
const { schedule } = readSchedule(readFileSync("update-07.xer"));
console.log(criticalPath(schedule).longestPath.map((a) => `${a.id} ${a.name}`));
console.log(scheduleHealth(schedule).dcma.filter((c) => c.status === "fail"));
```

The main entry points:

| Function | What it does |
|---|---|
| `readSchedule(bytesOrText, { format?, project? })` | Detects the format and reads it. Returns `{ format, schedule, issues }`. |
| `writeSchedule(schedule, "xer" \| "p6xml" \| "mspdi")` | Writes a new file. Returns `{ bytes, text, issues }`. |
| `validateSchedule(schedule)` | Lists what stops a schedule from being calculated (missing calendars, logic loops, bad dates). |
| `cpm(schedule)` / `floatAnalysis(schedule, options)` | Early and late dates, total and free float, longest path, float paths. |
| `checkSchedule(schedule, input)` | Every DCMA and specification check, with findings that point at activities and links. |
| `compareSchedules(before, after)` | Every change between two versions, with date and float moves. |
| `summarizeSchedule`, `scheduleHealth`, `criticalPath`, `scheduleChanges` | JSON-ready summaries, the same ones the MCP tools return. |
| `xer`, `p6xml`, `mspdi` | The format modules in full. Pass the file a schedule was read from as `base` to write changes back into it, keeping everything else in place. |

Every function is pure: same input, same output, no clock, no network. The same schedule always writes the same
bytes. Node 20 or later. The library code imports nothing; the MCP server uses the MCP SDK and zod.

## MCP server

The package carries a stdio MCP server, `almanac-mcp`, with four read-only tools. Each takes paths to schedule
files on the local machine. Files are read in place and nothing leaves the machine.

| Tool | Input | Returns |
|---|---|---|
| `read_schedule` | `path` | Project, counts, activities with calculated dates and float, WBS, relationships, calendars summary, read issues |
| `schedule_health` | `path`, optional `baseline_path`, `previous_path` | DCMA 14-point results with metrics, specification checks, findings |
| `critical_path` | `path`, optional critical-float settings | Project finish, longest path in work order with drivers, critical activities, float paths |
| `compare_schedules` | `before_path`, `after_path` | Added and deleted activities, every change, finish slips, longest-path movement |

**Claude Code:**

```sh
claude mcp add Almanac -- npx -y @hesiod/almanac
```

**Claude Desktop:** add this to `claude_desktop_config.json` (Settings, Developer, Edit Config) and restart:

```json
{
  "mcpServers": {
    "Almanac": {
      "command": "npx",
      "args": ["-y", "@hesiod/almanac"]
    }
  }
}
```

From a clone instead of npm: `npm install && npm run build`, then use `node /path/to/almanac/dist/mcp/cli.js`
as the command.

Then ask: "Read ~/schedules/update-07.xer and tell me what drives the finish", or "Compare update 06 and update 07
and list every activity that slipped more than five days."

## Development

```sh
npm install
npm test            # unit, golden-network, round-trip and MCP tests
npm run typecheck
npm run build       # dist/ (library and MCP server)
npm run fixtures    # rewrite tests/fixtures/synthetic after a writer change
npm run scan        # secrets, emails and private-name scan over the repo
```

`tests/golden/` holds two hand-worked networks with every date and float written down ([docs/G1.md](docs/G1.md),
[docs/G2.md](docs/G2.md)); the engine is held to them. Every fixture schedule in `tests/fixtures` is invented.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Primavera, P6 and Microsoft Project are trademarks of their
owners and are named only to describe file compatibility.

---

Built by [Hesiod Holdings](https://hesiodholdings.com). Hesiod Holdings helps engineering and construction firms integrate AI seamlessly into their operations.
