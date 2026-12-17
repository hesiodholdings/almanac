// @hesiod/almanac: read and write Primavera P6 XER, P6 XML and Microsoft Project XML schedules, calculate them
// (CPM, float, longest path), check them (DCMA 14-point and specification checks) and compare two versions.

export * from "./engine/model";
export { cpm, cpmNetwork, type ActivityDates, type CpmResult, type OutOfSequence, type ProgressStatus } from "./engine/cpm";
export {
  floatAnalysis, type ActivityFloat, type CriticalBy, type FloatBand, type FloatOptions, type FloatPath, type FloatResult,
  type LinkFloat, type PathsBy, type TotalFloatFrom,
} from "./engine/float";
export {
  compareSchedules, compareWithBaseline, listChanges, CHANGE_KINDS,
  type ActivityMove, type Change, type ChangeGroup, type ChangeKind, type CompareOptions, type CompareResult, type PathMove,
} from "./engine/compare";
export {
  checkSchedule, CHECK_IDS, DEFAULT_PROFILE,
  type CheckInput, type CheckProfile, type CheckReport, type CheckResult, type CheckStatus, type Finding, type Severity,
} from "./engine/checks";
export {
  baselineDates, captureBaseline, chooseBaseline, comparisonBaseline, heldBaseline, nextBaselineId, summaryBaseline, withBaseline,
  withoutBaseline,
} from "./engine/baselines";
export { workCalendars, type WorkCalendar } from "./engine/calendar";

export * as xer from "./formats/xer";
export * as p6xml from "./formats/p6xml";
export * as mspdi from "./formats/mspdi";
export { readXer, writeXer, decodeXer, encodeXer } from "./formats/xer";
export { readP6Xml, writeP6Xml } from "./formats/p6xml";
export { readMspdi, writeMspdi } from "./formats/mspdi";

export {
  detectFormat, readSchedule, writeSchedule, FORMAT_NAMES,
  type ReadScheduleOptions, type ReadScheduleResult, type ScheduleFormat, type ScheduleIssue, type WriteScheduleResult,
} from "./io";
export {
  summarizeSchedule, scheduleHealth, criticalPath, scheduleChanges,
  type ScheduleSummary, type HealthReport, type CriticalPathReport, type ScheduleChanges,
} from "./summary";
