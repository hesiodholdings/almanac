# Scheduling specification checks

The checks Almanac runs on a schedule, taken from public owner scheduling specifications and the published DCMA
14-point assessment. Each check states what it reads, the rule, its default limit, how the sources vary, and where it
came from. src/engine/checks.ts implements every check here as a pure function that returns findings; a caller sets a project's own limits
through the check profile.

## How a check is written

- **Id.** `SC-` for owner specification checks, `DC-` for the DCMA 14 points. Ids are permanent; checks are added,
  never renumbered.
- **Reads.** The schedule model fields the check needs (activities, relationships, calendars, constraints, costs,
  codes, progress, data date, baseline, submission record).
- **Rule.** What counts as a finding. Each finding names the activity or relationship it points at; schedule-wide
  checks point at the project.
- **Limit.** The default parameter. Every limit is a parameter in the check profile so a project specification can
  set its own value. Defaults are the most common value among the sources.
- **Severity.** `error` where the sources say "must", "shall" or "prohibited"; `warning` where they ask for review,
  justification or approval; `info` for counts and indices reported without a pass mark.
- **Applies to.** `baseline`, `update`, or both. Update checks need a data date; some need the previous schedule.
- **Sources.** Source keys from the list below, with paragraph numbers.

Durations and float are counted in workdays on the activity's own calendar unless a check says calendar days.
Money is integer cents. Percent results are reported as an integer count over an integer count plus the ratio
rounded half-up to one decimal place, so the same schedule always prints the same finding.

## Sources

Specifications (eight public agency sections, all read in full from the public URL on 2026-11-04):

- **S1** US Army Corps of Engineers, UFGS 01 32 01.00 10 Project Schedule (August 2026 edition).
  https://www.wbdg.org/FFC/DOD/UFGS/UFGS%2001%2032%2001.00%2010.pdf
- **S2** Naval Facilities Engineering Systems Command, UFGS 01 32 17.00 20 Cost-Loaded Network Analysis Schedules
  (May 2025). https://www.wbdg.org/FFC/DOD/UFGS/UFGS%2001%2032%2017.00%2020.pdf
- **S3** Department of Veterans Affairs, 01 32 16.15 Project Schedules (Small Projects, Design/Bid/Build), 01-01-24.
  https://www.wbdg.org/FFC/VA/VAASC/VA%2001%2032%2016.15.pdf
- **S4** California Department of Transportation, Revised Standard Specifications dated 04-15-22, section 8-1.02
  Schedule (Level 1 and Level 2 CPM schedules).
  https://dot.ca.gov/-/media/dot-media/programs/design/documents/rss-a04-15-22-2018-a11y.pdf
  Directive introducing it: https://dot.ca.gov/-/media/dot-media/programs/construction/documents/policies-procedures-publications/cpd/cpd22-7-a11y.pdf
- **S5** Colorado Springs Utilities, master Section 01 32 16 Schedule Requirements.
  https://csu.org/hubfs/Document%20Library/Div1013216ScheduleRequirements.pdf
- **S6** San Jacinto River Authority (Texas), Section 01 32 16 Construction Progress Schedule (standard
  specification dated 12/15/2014, as issued in a public addendum).
  https://www.sjra.net/wp-content/uploads/2020/07/01-32-16-Construction-Progress-Schedule-Addendum.pdf
- **S7** Washington State Department of Enterprise Services, Division 01 template 01 3216 Construction Progress
  Schedule (design-bid-build, 2025-02).
  https://des.wa.gov/sites/default/files/2025-02/DBB-01-3216-construction-progress-schedule.docx
- **S8** Iowa Department of Transportation, Developmental Specification DS-23004 Construction Progress Schedule
  (effective October 17, 2023). https://ia.iowadot.gov/specifications/ds/2023/DS-23004.pdf

DCMA 14-point assessment:

- **D1** Defense Contract Management Agency, DCMA-EA PAM 200.1, EVMS Program Analysis Pamphlet, October 29, 2012,
  section 4 (the 14 points) and sections 3.1.2.3 and 3.1.2.4 (CPLI and BEI). The agency's own copy
  (https://www.dcma.mil/Portals/31/Documents/Policy/DCMA-PAM-200-1.pdf) refused the request on 2026-11-04; the
  text was read from a public mirror of the same pamphlet: https://mosaicprojects.com.au/PDF-Gen/DCMA-PAM-200-1.pdf
- **D2** Mosaic Project Services, White Paper WP1088 DCMA 14-Point Assessment Metrics (summary of D1 and notes on how
  tools differ in counting). https://mail.mosaicprojects.com.au/WhitePapers/WP1088_DCMA-14-Point.pdf
- **D3** US Government Accountability Office, Schedule Assessment Guide, page on the DCMA practice.
  https://guides.gaoinnovations.gov/schedule-guide/dod-defense-contract-management-agency.html (listed for
  reference; the 14 points below are taken from D1).

## Common requirements at a glance

| Topic | S1 | S2 | S3 | S4 | S5 | S6 | S7 | S8 |
|---|---|---|---|---|---|---|---|---|
| Native file required | yes, .xer | yes, .xer | yes, PDM file | yes, compatible file | .xer or .mpp | named desktop file | native file plus PDF | not stated |
| Max work activity duration | 20 wd or 30 cd | 20 wd | 20 wd or one period | 20 wd (Level 2) | 15 wd | 20 wd | 14-day intervals | not stated |
| Only start and finish open | yes | yes | not stated | yes | not stated | yes | not stated | not stated |
| Leads | prohibited | approval | prohibited | not stated | if described | prohibited | not stated | not stated |
| Lags | reasonable | approval | prohibited | not stated | if described | prohibited | not stated | not stated |
| Start-to-finish links | prohibited | not stated | FS and SS only | not stated | not stated | not stated | not stated | not stated |
| Constraints | contract only | contract only | contract only | contract only | no imposed dates | contract only | not stated | not stated |
| Cost loaded | yes, per bid item | yes | yes, equals price | not stated | yes, equals price | yes | percent per item | no |
| Update cycle | monthly | monthly | monthly | monthly, data date 21st | monthly, updated every 2 weeks | monthly | each revision | review every 2 weeks |
| Narrative | yes, 8 items | yes | not stated | yes, 11 items | yes | yes | yes | not stated |
| Retained logic | required | required | not stated | not stated | not stated | required | not stated | not stated |

wd = workdays, cd = calendar days. "Not stated" means the section read does not say; other sections of the same
contract may.

## Owner specification checks

### File and settings

#### SC-01 Native file type

- Reads: submission record (file name, file type, format version).
- Rule: the schedule is delivered in the exchange format the profile names, at or below the format version the
  owner can open. A PDF alone does not pass.
- Limit: allowed types `["xer"]`; maximum version unset. S2 sets a version ceiling for the export; S1 asks for an
  export no newer than the owner's. S5 accepts `xer` or `mpp`; S7 asks for "the native scheduling software format"
  plus a PDF.
- Severity: error. Applies to: baseline, update.
- Sources: S1 2.1.2.1 and 3.5.1; S2 1.8 and 1.10.3; S3 1.4.A and 1.5.A; S4 8-1.02B(1) item 2 and 8-1.02C(4) item 1;
  S5 1.02.E and 1.05.A; S6 1.7.A.1; S7 1.06.A. Format notes: docs/XER.md, docs/P6-XML.md, docs/MSPDI.md.

#### SC-02 File naming

- Reads: submission record (file name), data date, contract number.
- Rule: the file name carries the fields the profile lists. Missing fields are findings.
- Limit: fields `["contract", "dataDate", "kind"]`. S1 asks for schedule type, contract number and data date; S4
  asks for contract number, schedule number and date produced; S5 asks for the data date as `YYYY_MM_DD`, a
  revision and a description.
- Severity: warning. Applies to: baseline, update.
- Sources: S1 3.5.1; S4 8-1.02B(1) item 2; S5 1.05.B.

#### SC-03 Progress calculation mode

- Reads: project schedule options.
- Rule: out-of-sequence progress is calculated with retained logic. A schedule set to override logic on progressed
  activities is a finding.
- Limit: required mode `retainedLogic`.
- Severity: error. Applies to: update (and baseline, so the setting is in place before the first update).
- Sources: S1 3.3.17 and 3.12.g; S2 1.4.2.f; S6 1.7.B.1.d(5).

#### SC-04 Critical path definition

- Reads: project schedule options.
- Rule: critical activities are defined by longest path.
- Limit: required `longestPath`. Only S1 sets this; the profile turns it off by default.
- Severity: warning. Applies to: baseline, update.
- Sources: S1 3.12.f.

#### SC-05 Calendar rules

- Reads: calendars, activity calendar assignments.
- Rule: (a) every work calendar ends its working day at the same hour; (b) calendars belong to the project (none
  shared from outside it); (c) when the profile sets a single calendar, more than one calendar in use is a finding;
  (d) the default calendar has the profile's weekly non-work days and holidays.
- Limit: (a) on; (b) on; (c) off (S6 forbids multiple calendars and asks for calendar-day schedules); (d) Saturday
  and Sunday non-work plus the profile's holiday list (S2 names the federal holidays; S5 points to its own
  restrictions section).
- Severity: (a), (b) warning; (c), (d) error when the profile sets them.
- Applies to: baseline, update.
- Sources: S1 3.3.10, 3.12.b and 3.12.k; S2 1.10.1.5.6; S5 1.04.C; S6 1.7.A.2 and 1.7.B.1.e.

#### SC-06 Duration and percent-complete settings

- Reads: activity duration type, percent-complete type.
- Rule: activities use the duration type and percent-complete type the profile names.
- Limit: duration type `fixedDurationAndUnits`, percent complete `physical` (S1 only; off by default). S2 asks for a
  default activity type of task dependent.
- Severity: warning. Applies to: baseline, update.
- Sources: S1 3.12.c and 3.12.d; S2 1.4.2.f.

### Activities

#### SC-10 Maximum work activity duration

- Reads: activity type, original duration, calendar, activity category code.
- Rule: a work activity whose original duration exceeds the limit is a finding. Procurement, submittal review,
  curing and other categories the profile exempts are skipped (they have their own limit in SC-11). Milestones and
  level-of-effort activities are skipped.
- Limit: 20 workdays. S1 also allows 30 calendar days; S5 sets 15 workdays; S7 sets 14-day intervals; S3 allows
  "one reporting period" as the alternative limit.
- Severity: error (each source allows longer only with owner approval, which the profile records as an exemption
  list of activity ids).
- Applies to: baseline, update.
- Sources: S1 3.3.2; S2 1.10.1.5.6; S3 1.7.A.3; S4 8-1.02C(2) item 10; S5 1.04.C; S6 1.11.B.2.c; S7 3.03.C.3.

#### SC-11 Maximum procurement activity duration

- Reads: activity category code, original duration in calendar days.
- Rule: a procurement activity longer than the limit is a finding.
- Limit: 60 calendar days. S1 treats procurement over 90 calendar days as long lead and asks for it to be shown as
  its own sequence; SC-11 reports those as `info`.
- Severity: warning. Applies to: baseline, update.
- Sources: S1 3.3.4; S2 1.10.1.5.3.

#### SC-12 Minimum duration

- Reads: activity type, original duration.
- Rule: a task activity with an original duration under one workday is a finding; a zero-duration activity that is
  not a milestone is a finding.
- Limit: 1 workday.
- Severity: error. Applies to: baseline, update.
- Sources: S3 1.5.A (logic events must have zero duration); S4 8-1.02B(2) item 7 and 8-1.02C(2) item 10;
  S6 1.11.B.2.c.

#### SC-13 Activity count

- Reads: activity count (tasks and milestones).
- Rule: the count falls inside the profile's range.
- Limit: 50 to 500 (S4 Level 2). S6 sets at least 50. Off when the profile has no range; S3 leaves an
  approximate count for the specifier to fill.
- Severity: warning. Applies to: baseline.
- Sources: S3 1.5.D; S4 8-1.02C(2) item 5; S6 1.11.B.

#### SC-14 Activity names

- Reads: activity type, name.
- Rule: (a) a non-milestone activity whose name is only a progress word ("start", "continue", "complete",
  "completion", alone or with a number) is a finding; (b) a name longer than the profile's defining-text length is a
  warning to check the first part reads alone; (c) duplicate names under one WBS node are a warning.
- Limit: (a) on; (b) 30 characters (S1); (c) on. S1 also asks for a verb-noun form, which needs a reader and is
  listed for review only.
- Severity: (a) error; (b), (c) warning. Applies to: baseline, update.
- Sources: S1 3.12.j; S3 1.7.A.4; S5 1.04.D.4; S4 8-1.02C(2) item 6. Rule (c) is Almanac's own addition and is not
  from a source.

#### SC-15 Activity id length and form

- Reads: activity id.
- Rule: an id longer than the limit, or with characters outside letters, digits, hyphen and period, is a finding.
- Limit: 10 characters (S1). S4 asks for an alphanumeric id system submitted at the scheduling conference.
- Severity: warning. Applies to: baseline, update.
- Sources: S1 3.12.i; S4 8-1.02C(2) item 7 and 8-1.02C(5).

#### SC-16 Required activity codes

- Reads: activity code types and assignments.
- Rule: every activity (S1: every activity, cost-loaded or not) carries exactly one value of each required code type.
  Missing or multiple values are findings.
- Limit: required types from the profile; default `["bidItem", "responsibility", "location", "phase"]`. S1 lists bid
  item, modification number, phase, work area and responsibility; S4 lists responsibility, stage, work shift,
  location and bid item; S6 lists responsibility, stage, work shift, location and pay item; S5 asks for WBS, work
  location and cost account.
- Severity: error for bid item when SC-30 is on; warning for the rest. Applies to: baseline, update.
- Sources: S1 3.3.7; S4 8-1.02C(2) item 8; S5 1.04.D.5; S6 1.11.B.2.f; S7 3.01.B (specification section on each
  activity).

#### SC-17 Required milestones

- Reads: milestones, constraints, contract dates in the profile.
- Rule: (a) the first activity is a start milestone at the contract start date (notice to proceed or contract
  approval); (b) the last activity is a finish milestone at the end of the project; (c) each contract interim date
  in the profile has a milestone; (d) for a baseline, the data date equals the contract start date.
- Limit: contract dates from the profile (filled by D1 from the specification).
- Severity: error. Applies to: (a) to (c) baseline and update; (d) baseline.
- Sources: S1 3.3.8.1 to 3.3.8.3; S2 1.10.1.6; S4 8-1.02B(2) item 8, 8-1.02C(2) item 11 and 8-1.02C(6); S5 1.04.E.

#### SC-18 Long-lead procurement shown

- Reads: activity category code, contract list of long-lead items from the profile.
- Rule: each long-lead item the profile lists has submittal, approval, fabrication and delivery activities linked to
  the installing activity. A listed item with no procurement activity is a finding.
- Limit: item list from D1; empty by default (the check is then off).
- Severity: warning. Applies to: baseline.
- Sources: S1 3.3.4; S2 1.10.1.5.3; S4 8-1.02B(2) item 1.3; S5 1.04.F (process equipment, pumps, valves and
  instruments with ordering lead time); S7 3.01.A.

### Logic

#### SC-20 Open ends

- Reads: relationships, activity types.
- Rule: every activity other than the project start milestone has a predecessor, and every activity other than the
  project finish milestone has a successor. A second activity without a predecessor or successor is a finding.
- Limit: 2 open ends (start and finish). S1 allows open predecessors in a time impact analysis with approval; the
  profile can name exempt ids.
- Severity: error. Applies to: baseline, update (completed activities are skipped in an update).
- Sources: S1 3.3.11; S2 1.10.1.2.a and b; S4 8-1.02B(2) item 6 and 8-1.02C(2) item 9; S6 1.11.B.2.d.

#### SC-21 Dangling activities

- Reads: relationships.
- Rule: each activity's start is driven by a finish-to-start or start-to-start predecessor, and its finish drives a
  finish-to-start or finish-to-finish successor. An activity whose only predecessors are finish-to-finish (open
  start) or whose only successors are start-to-start (open finish) is a finding.
- Limit: none.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.3.11; S2 1.10.1.2.b; D2 point 1 notes.

#### SC-22 Relationship types allowed

- Reads: relationships.
- Rule: a relationship of a type the profile does not allow is a finding.
- Limit: start-to-finish not allowed (S1). S3 allows only finish-to-start and start-to-start; the profile can narrow
  the list to that.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.3.16.b; S3 1.5.A; D1 4.4.

#### SC-23 Leads (negative lags)

- Reads: relationships.
- Rule: a relationship with a negative lag is a finding.
- Limit: 0 allowed.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.3.16.a; S2 1.10.1.2.c; S3 1.5.A and 1.7.A.4; S6 1.7.B.1.c; D1 4.2.

#### SC-24 Positive lags

- Reads: relationships.
- Rule: with the profile set to `none`, any positive lag is a finding (S3, S6: model the wait as an activity). With
  `approval`, each positive lag not on the profile's approved list is a warning (S2). With `reasonable`, a lag longer
  than the profile's lag limit is a warning (S1 asks that lags not replace durations or absorb float).
- Limit: mode `approval`; lag limit 5 workdays for `reasonable`. The 5-workday figure is Almanac's own default and is
  not from a source.
- Severity: error for `none`, warning otherwise. Applies to: baseline, update.
- Sources: S1 3.3.16; S2 1.10.1.2.c; S3 1.7.A.4; S5 1.04.D.4; S6 1.7.B.1.c.

#### SC-25 Constraints limited to contract dates

- Reads: activity constraints, contract dates in the profile.
- Rule: (a) a constraint on an activity that is not tied to a contract date in the profile is a finding; (b) a
  zero-free-float or zero-total-float constraint is a finding; (c) a mandatory constraint (one that overrides logic)
  is a finding except the start milestone's start-on date.
- Limit: (a), (b), (c) on.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.3.8; S3 1.5.A; S4 8-1.02B(2) item 1.4; S5 1.04.B.1 and 1.04.E.6; S6 1.7.B.1.b and 1.11.B.2.e.

#### SC-26 Contract finish shows float

- Reads: finish milestone, its constraint and total float.
- Rule: the project finish milestone carries the contract completion date as a late-finish limit, so a forecast
  past the contract date shows as negative float and a forecast before it as positive float. A finish milestone
  without that limit is a finding. Where the profile asks for an owner float activity (S4) or a project float
  activity (S5) between the planned finish and the contract finish, its absence is a finding.
- Limit: owner float activity off by default.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.3.8.2 and 3.10; S2 1.10.1.6; S4 8-1.02C(2) item 12; S5 1.04.L.

#### SC-27 Baseline within contract time

- Reads: baseline early finish, contract completion date in the profile.
- Rule: the baseline's calculated finish is on or before the contract completion date.
- Limit: none.
- Severity: error. Applies to: baseline.
- Sources: S4 8-1.02C(6); S5 1.04.D.3.

#### SC-28 Critical and near-critical share

- Reads: total float of incomplete activities.
- Rule: the share of activities with total float at or under the near-critical limit is at or under the profile's
  share.
- Limit: 50 percent (S4 Level 2). S4 does not define near-critical in the paragraph read; the default limit of 10
  workdays is Almanac's own and is not confirmed from a source.
- Severity: warning. Applies to: baseline.
- Sources: S4 8-1.02C(6).

#### SC-29 Soft constraints listed for review

- Reads: activity constraints, the early dates.
- Rule: every soft constraint (start on, start on or before, start on or after, finish on, finish on or before,
  finish on or after) on an activity is listed for the scheduler to review, primary and secondary alike, with its
  date, whether the early dates keep it and whether it sets them. A soft constraint does not stop an activity moving
  but it can distort float (P6 help, constraint types: https://docs.oracle.com/cd/F51301_01/p6help/en/46285.htm), and
  the specifications ask each constraint to be justified. Mandatory constraints and as late as possible are SC-25's.
- Limit: none; the list is for review and never fails.
- Severity: info. Applies to: baseline, update.
- Sources: S1 3.3.8; S5 1.04.B.1.

### Cost

#### SC-30 Cost total equals contract value

- Reads: activity budgeted costs, contract value in the profile.
- Rule: the sum of budgeted cost over all activities equals the contract value to the cent. Any difference is a
  finding that states it.
- Limit: tolerance 0 cents.
- Severity: error when the profile says the schedule is cost-loaded. Applies to: baseline, update (with the current
  contract value).
- Sources: S1 3.2; S2 1.4.2.g; S3 1.6.A; S5 1.03.G and 1.04.K.2.

#### SC-31 Cost per bid item equals bid value

- Reads: activity costs, bid item code, bid item values in the profile.
- Rule: for each bid item, the sum of costs of activities coded to it equals the item's value. Each mismatch is a
  finding; an activity with cost and no bid item code is a finding.
- Limit: tolerance 0 cents.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.2 and 3.3.7.5; S3 1.6.D; S5 1.03.G (units sum to the schedule of values).

#### SC-32 No negative cost

- Reads: activity costs.
- Rule: an activity with a negative budgeted cost is a finding. The profile can allow negative cost on activities
  coded to an owner-issued change (S3).
- Limit: none.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.2.1; S3 1.6.A.

#### SC-33 Activities that must not carry cost

- Reads: activity costs, activity category code.
- Rule: an activity with cost in a category the profile marks cost-free is a finding.
- Limit: `["submittal"]` (S1, with exceptions for as-built drawings, O&M manuals and design submittals); S3 adds
  procurement; S5 loads only on-site construction.
- Severity: error. Applies to: baseline, update.
- Sources: S1 3.2.2 and 3.3.20; S3 1.6.A; S5 1.04.K.1.

#### SC-34 Work activities carry cost

- Reads: activity costs, activity type, category code.
- Rule: a task activity outside the cost-free categories with zero cost is a finding.
- Limit: none.
- Severity: warning. Applies to: baseline.
- Sources: S3 1.6.A ("all work activities except procurement"); S5 1.04.K and 1.07.B (each activity cost loaded);
  D1 4.10.

#### SC-35 Front-end loading

- Reads: activity costs, early dates, total duration.
- Rule: the share of total cost earned by early dates in the first quarter of the schedule's duration is compared
  with the share of total duration that quarter holds weighted by work activities. A cost share above the limit is a
  warning to review the cost loading.
- Limit: 1.5 times the work share. The sources forbid front-end and unbalanced loading without giving a measure; this
  measure and its limit are Almanac's own and are not confirmed from a source.
- Severity: warning. Applies to: baseline.
- Sources: S1 3.2.1; S5 1.04.K.5; S3 1.6.A (cash flow curves on early and late finish for review).

#### SC-36 Closeout activities carry cost

- Reads: activities in the closeout category, their costs, contract value.
- Rule: each closeout activity the profile lists (punch list, as-built drawings, O&M manuals) carries at least the
  profile's share of contract value.
- Limit: list and shares from D1; off by default. S1 sets the shares in its own text with blanks for the specifier.
- Severity: warning. Applies to: baseline.
- Sources: S1 3.3.20; S3 1.6.B.

### Updates

#### SC-40 Update cycle

- Reads: data dates of the update series.
- Rule: the gap between consecutive data dates is at most the profile's cycle; a missing period is a finding. When
  the profile sets a data-date day of month, a data date on another day is a warning.
- Limit: one calendar month. S4 sets the data date on the 21st and the submittal by the 24th; S2 requires the update
  within 5 calendar days of its data date; S5 submits monthly and updates at least every two weeks; S8 sets a joint
  review at least every 2 weeks.
- Severity: error. Applies to: update.
- Sources: S1 3.4.3 and 3.6.1; S2 1.4.2.b; S3 1.4.A and 1.9.A; S4 8-1.02A; S5 1.05.A and 1.10.A; S6 1.7.A and
  1.12.B; S8 J.3.

#### SC-41 Invalid dates

- Reads: actual dates, forecast dates, data date.
- Rule: an actual start or finish after the data date is a finding; a forecast start or finish on an incomplete
  activity before the data date is a finding.
- Limit: none.
- Severity: error. Applies to: update.
- Sources: D1 4.9; S1 3.3.12 (actual dates match daily reports).

#### SC-42 Out-of-sequence progress

- Reads: relationships, actual dates.
- Rule: an activity that started (or finished) before its predecessor relationship was satisfied is a finding that
  names the relationship. S2 treats any instance as an error; S1 allows it case by case with a logic correction
  proposed.
- Limit: mode `report` (warning per instance); `forbid` makes each an error.
- Severity: warning by default. Applies to: update.
- Sources: S1 3.3.13; S2 1.4.2.f; S4 8-1.02A; S6 1.7.B.1.d(5); D2 additional checks.

#### SC-43 Unstarted remaining duration

- Reads: original and remaining duration, actual start.
- Rule: an activity without an actual start whose remaining duration differs from its original duration is a
  finding.
- Limit: none.
- Severity: error. Applies to: update.
- Sources: S1 3.3.19.

#### SC-44 Changes since the previous schedule

- Reads: this schedule and the previous accepted one (the E7 compare).
- Rule: each added or deleted activity, changed id or name, changed original duration, changed logic, lag,
  calendar or constraint is listed. Each is a warning unless the profile's change log lists it as approved. An
  activity whose id changed counts as one deleted and one added.
- Limit: none.
- Severity: warning. Applies to: update.
- Sources: S1 3.3.14, 3.3.15 and 3.5.2.e; S4 8-1.02B(3) and 8-1.02C(3) (compare report of id, description,
  constraints, calendars, dates, durations and logic); S6 1.15.B.

#### SC-45 Revision trigger

- Reads: forecast finish of the project and of interim milestones, their contract dates, remaining duration.
- Rule: a forecast past a contract date by more than the profile's slip limit is a finding that says a revised
  schedule or recovery plan is due.
- Limit: 10 workdays (S8). The profile can instead use the lesser of a workday count and a percent of the remaining
  duration: S6 uses 30 workdays or 10 percent, S5 uses 15 workdays or 5 percent. S1 lets the owner ask for a
  recovery plan when progress falls behind, without a day count.
- Severity: warning. Applies to: update.
- Sources: S1 3.9; S5 1.03.F and 1.14.A.1; S6 1.13.A.1; S8 J.3.a.

### Narrative

#### SC-50 Narrative report present and complete

- Reads: submission record (narrative document and the sections it declares).
- Rule: each submission carries a narrative; each section the profile requires is present and not empty. Almanac
  drafts each section from the schedule (activities started, finished and due next period from the data; critical
  and next-longest paths from E4; changes from E7; out-of-sequence list from SC-42), so the check also confirms each
  section names every item the data says belongs in it.
- Limit: required sections, the union most sources share:
  1. Work done in the period (activities started and finished).
  2. Work planned for the next period.
  3. Current critical path, and the next float path after it.
  4. Current and expected delays: cause, impact, corrective action, party responsible.
  5. Activities that should have started or finished by their late dates and did not.
  6. Changes since the last submission by activity id: added, deleted, logic, duration, calendar, lag, resource and
     actual-date changes, each with the reason.
  7. Out-of-sequence work.
  8. Change in the longest path or the forecast completion date since the last submission, with the reason.
  9. Pending items: permits, change orders, time adjustments.
  10. Responses to the owner's comments on the previous submission.
- Severity: error when the narrative is missing; warning per missing section.
- Applies to: baseline (sections 3, 4, 9 only), update (all).
- Draft: draftNarrative (src/engine/narrative.ts) writes sections 1 to 8 from the data and lists what the scheduler
  adds (causes of delays, reasons for changes); sections 9 and 10 are the scheduler's. narrativeText joins the draft
  and the scheduler's text into the submission's narrative.
- Sources: S1 3.5.2.a to h; S2 1.4.1.a; S4 8-1.02B(1) item 3 and 8-1.02C(4); S5 1.03.C, 1.05.A.2 and 1.12.A; S6 1.8.D and
  1.15; S7 3.05.E.

### Project requirements

These checks read the project's own requirements, which the caller draws from the project specification and passes
as check profile fields. Each finding names the requirement id it rests on, so the citation travels with it. With no requirement of the kind in the profile, the check
is skipped.

#### SC-60 Contract times met

- Reads: contract times from the requirements (milestone, days, calendar or working days, counted from the start or
  from Substantial Completion), liquidated damages per day, milestones, the contract start date.
- Rule: each contract time's milestone is forecast on or before the last day of its time. The time counts from the
  contract start date (else the start milestone's start), the start day being day 1; a time counted from Substantial
  Completion starts the day after that milestone. Working days count on the project default calendar. A milestone
  past its time is an error that states the calendar days late and, when the requirements set liquidated damages for
  it, the damages those days come to. A met time is reported as info. A contract time no milestone carries is an
  error: final completion is the finish milestone, Substantial Completion the milestone whose name holds
  "substantial", an interim milestone the one whose name holds its name's words, unless the profile names the id.
- Limit: contract times and damages from D1; none by default (the check is then skipped). The damages figure is
  Almanac's own addition and is not from a source.
- Severity: error; info for a met time. Applies to: baseline, update.
- Sources: S1 3.3.8.2 and 3.10; S4 8-1.02C(6); S5 1.04.D.3.

#### SC-61 Work days and hours

- Reads: work days and work hours from the requirements, the calendars activities use.
- Rule: (a) a calendar in use that works on a weekday the specification does not allow is a finding; (b) a calendar
  in use whose hours per day exceed the span of the allowed work hours is a finding.
- Limit: days and hours from D1; none by default.
- Severity: (a) error; (b) warning. Applies to: baseline, update.
- Sources: S5 1.04.C (calendars follow the project's restrictions section); S1 3.3.10.

#### SC-62 Work windows and shutdown limits

- Reads: work windows (a span of the year, month and day, that matching work stays inside or outside) and shutdown
  limits (hours) from the requirements, activity names, dates, durations and calendars.
- Rule: (a) an incomplete activity whose name holds a window's keywords and runs on a day the window does not allow
  is a finding; (b) an activity whose name holds a shutdown limit's keywords and lasts longer than the limit (its
  original duration times its calendar's hours per day) is a finding; (c) a window or limit that no activity name
  matches is a finding, since the restricted work should show in the schedule. A name matches when it holds every
  keyword as a whole word in any case, a plural s ignored.
- Limit: windows and limits from D1; none by default. Matching by name is Almanac's own method and is not from a
  source.
- Severity: (a), (b) error; (c) warning. Applies to: baseline, update.
- Sources: S5 1.04.C; S1 3.3.10.

#### SC-63 Owner-furnished items shown

- Reads: owner-furnished items from the requirements, activity names, relationships.
- Rule: each item has an activity whose name holds its keywords, and one such activity drives a successor (the
  delivery leads to the installation). An item with no activity, or whose activities drive nothing, is a finding.
- Limit: items from D1; none by default. The sources read ask for procurement of contract items to be shown; applying
  that to items the owner furnishes is Almanac's own reading.
- Severity: warning. Applies to: baseline, update.
- Sources: S1 3.3.4; S5 1.04.F.

#### SC-64 Long-lead submittals shown

- Reads: long-lead items from the requirements, activity names, relationships.
- Rule: each item has an activity whose name holds its keywords, and one such activity drives a successor. SC-18
  checks items the profile ties to an installing activity; SC-64 checks the items the specification names before any
  activity exists, by name.
- Limit: items from D1; none by default.
- Severity: warning. Applies to: baseline, update.
- Sources: S1 3.3.4; S2 1.10.1.5.3; S5 1.04.F.

## DCMA 14-point assessment

Counting follows D1 section 4: the activity population excludes completed activities, level-of-effort activities,
summary activities and milestones (zero-duration activities). Relationship metrics count the predecessor
relationships of incomplete activities. A result above its limit is a flag for review; D1 says correction is not
always required. Severity is `warning` for a flag and `info` for a pass. Each check reports the count, the
population and the ratio.

#### DC-01 Logic

- Rule: incomplete activities missing a predecessor, a successor or both, over incomplete activities.
- Limit: at most 5 percent. Sources: D1 4.1; D2 point 1.

#### DC-02 Leads

- Rule: relationships with a negative lag, over relationships.
- Limit: 0. Sources: D1 4.2; D2 point 2.

#### DC-03 Lags

- Rule: relationships with a positive lag, over relationships.
- Limit: at most 5 percent. Sources: D1 4.3; D2 point 3.

#### DC-04 Relationship types

- Rule: finish-to-start relationships over relationships; also report the counts of start-to-start,
  finish-to-finish and start-to-finish.
- Limit: at least 90 percent finish-to-start. Sources: D1 4.4; D2 point 4.

#### DC-05 Hard constraints

- Rule: incomplete activities with a hard constraint (must start on, must finish on, start no later than, finish no
  later than) over incomplete activities. Start-no-earlier-than and finish-no-earlier-than count as soft.
- Limit: at most 5 percent. Sources: D1 4.5; D2 point 5.

#### DC-06 High float

- Rule: incomplete activities with total float over 44 workdays, over incomplete activities.
- Limit: at most 5 percent. Sources: D1 4.6. D2 says this check also counts milestones, summaries and
  level-of-effort activities; Almanac follows D1's population.

#### DC-07 Negative float

- Rule: incomplete activities with total float under 0, over incomplete activities.
- Limit: 0 percent. Sources: D1 4.7; D2 point 7.

#### DC-08 High duration

- Rule: incomplete activities with a baseline duration over 44 workdays and a baseline start inside the detail
  planning period, over incomplete activities. With no rolling-wave window set in the profile, every incomplete
  activity is inside it.
- Limit: at most 5 percent. Sources: D1 4.8; D2 point 8.

#### DC-09 Invalid dates

- Rule: incomplete activities with a forecast start or finish before the data date, or an actual start or finish
  after it. Shares its test with SC-41.
- Limit: 0. Sources: D1 4.9; D2 point 9.

#### DC-10 Resources

- Rule: incomplete activities with a duration over zero and no cost or hours assigned, over incomplete activities.
  D1 runs this only when the schedule is resource-loaded; Almanac runs it when any activity carries cost or hours.
- Limit: 0 (D1 gives no percentage; D2 says all should be loaded). Sources: D1 4.10; D2 point 10.

#### DC-11 Missed tasks

- Rule: activities with a baseline finish on or before the data date whose actual finish (or forecast finish) is
  after the baseline finish, over activities with a baseline finish on or before the data date. Activities without
  baseline dates are left out of the denominator.
- Limit: at most 5 percent. Sources: D1 4.11; D2 point 11.

#### DC-12 Critical path test

- Rule: add a fixed delay (default 600 workdays) to the remaining duration of the first incomplete activity on the
  critical path, recalculate, and check the project finish moves by the same amount (or its total float drops by
  it). A smaller movement means broken logic and is a finding. The schedule given to the check is not changed.
- Limit: movement equals the delay. Sources: D1 4.12; D2 point 12. The 600-day default is Almanac's own; D1 says
  only to "grossly" extend the duration.

#### DC-13 Critical Path Length Index

- Rule: CPLI = (critical path length + total float of the finish milestone) / critical path length, where the
  critical path length is the workdays from the data date to the finish milestone.
- Limit: flag under 0.95. Sources: D1 3.1.2.3 and 4.13; D2 point 13.

#### DC-14 Baseline Execution Index

- Rule: BEI = activities completed by the data date / (activities with a baseline finish on or before the data
  date + activities with no baseline finish). Level-of-effort, summary and zero-duration activities are left out.
- Limit: flag under 0.95. Sources: D1 3.1.2.4 and 4.14; D2 point 14.

## What is left out

- Requirements that need a person to judge (reasonable durations, verb-noun names, whether logic makes sense) are
  listed in the narrative review only, not as pass/fail checks.
- Time impact analysis procedures (S1 3.8, S4 8-1.02C(8), S5 1.17.D, S6 1.14) are a separate workflow and are not checks on a
  single schedule.
- Weather day allowances (S1 3.3.9, S2 1.10.1.8, S5 1.07.B, S6 1.11.D and E) feed calendars; the check is SC-05 (d) with the
  profile's weather non-work days.
- Look-ahead schedules (S2 1.3, S5 1.13, S6 1.8.C) are separate deliverables and are not checked here.
