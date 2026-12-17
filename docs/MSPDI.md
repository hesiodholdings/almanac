# Microsoft Project XML (MSPDI)

The published XML Data Interchange schema. The 2007 schema file is mspdi_pj12.xsd; later versions add elements on
top. This is the file our writers emit for Project users, and the file MPXJ converts MPP into.

## Sources

- Schema reference: https://learn.microsoft.com/en-us/office-project/xml-data-interchange/project-xml-data-interchange-schema-reference
- Alphabetical element list: https://learn.microsoft.com/en-us/office-project/xml-data-interchange/alphabetical-list-of-elements-and-types
- Task element: https://learn.microsoft.com/en-us/office-project/xml-data-interchange/task-element?view=project-client-odc
- PredecessorLink element: https://learn.microsoft.com/en-gb/office-project/xml-data-interchange/predecessorlink-element?view=project-client-odc
- Type element (codes for task type, link type, resource type, calendar exception type):
  https://learn.microsoft.com/en-us/office-project/xml-data-interchange/type-element-multiple-parents?view=project-client-odc
- ConstraintType element: https://learn.microsoft.com/en-us/office-project/xml-data-interchange/constrainttype-element?view=project-client-odc
- LagFormat element: https://learn.microsoft.com/en-us/office-project/xml-data-interchange/lagformat-element?view=project-client-odc
- Docs source repository: https://github.com/MicrosoftDocs/office-developer-msproject-xml-docs/blob/live/project-xml-data-interchange/project-elements-and-xml-structure.md
- Schema directory: https://schemas.microsoft.com/project/2007
- The 2007 schema file itself (element order, minimum and maximum counts, and the code lists in its annotations):
  https://schemas.microsoft.com/project/2007/mspdi_pj12.xsd
- MPXJ's public MSPDI source, read for facts the schema does not state (costs in the file are cents; rates are per
  hour; units are fractions of one; the namespace MPXJ binds; task field ids):
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/mspdi/DatatypeConverter.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/mspdi/MSPDIWriter.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/mspdi/schema/package-info.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/common/MPPTaskField.java
- Vendor guide to P6 to Project XML mapping (field loss expected):
  https://docs.oracle.com/cd/G18294_01/English/Mapping_and_Schema/ms_project_import_export_data_map_xml/ms_project_import_export_data_map_xml.pdf

## Structure

`Project` holds project settings, then the collections `Calendars`, `Tasks`, `Resources`, `Assignments` (and
`ExtendedAttributes`, `OutlineCodes`, `WBSMasks`). Tasks form one ordered list; hierarchy is carried by
`OutlineLevel` and `OutlineNumber`, and summary tasks are flagged `Summary`. `WBS` is a code per task.

A task is a summary only over the tasks below it: MPXJ reads a task flagged `Summary` with nothing under it as an
ordinary task, as a test run showed. Our writer therefore leaves out a WBS element with no activity beneath
it and lists it (`emptyWbs`); the XER and P6 XML writers keep it, as those formats hold WBS apart from activities.

## Task fields we use

`UID` (required, unique), `ID` (row position), `Name`, `Type`, `WBS`, `OutlineNumber`, `OutlineLevel`, `Start`,
`Finish`, `Duration`, `DurationFormat`, `Milestone`, `Summary`, `Critical`, `EarlyStart`, `EarlyFinish`, `LateStart`,
`LateFinish`, `TotalSlack`, `FreeSlack`, `ActualStart`, `ActualFinish`, `ActualDuration`, `RemainingDuration`,
`PercentComplete`, `PhysicalPercentComplete`, `Stop`, `Resume`, `ConstraintType`, `ConstraintDate`, `Deadline`,
`CalendarUID`, `Cost`, `FixedCost`, `Baseline` (collection), `ExtendedAttribute`, `OutlineCode`, `PredecessorLink`.

Durations are ISO 8601 spans such as `PT16H0M0S`. Dates are `YYYY-MM-DDTHH:MM:SS` with no time zone.

`Deadline` is a target finish: it does not drive the task's dates, and the product shows an indicator when the date
passes with the task not done; its help also says a deadline can affect total slack
(https://support.microsoft.com/en-us/office/deadline-task-field-8c6c4acd-1324-484a-a92b-9bd2eb313dfa). Almanac reads
it into the activity's own deadline (the end of the day given, a midnight value the day before) and writes it back
from there; it moves no date or float in Almanac. A task holds one constraint, so a secondary constraint is reported as
not held.

## Codes (from the published pages)

- Task `Type`: 0 fixed units, 1 fixed duration, 2 fixed work.
- `PredecessorLink/Type`: 0 FF, 1 FS, 2 SF, 3 SS.
- `PredecessorLink/LinkLag`: tenths of a minute. `LagFormat` gives the display unit; its code list is not on the page.
- `ConstraintType`: 0 as soon as possible, 1 as late as possible, 2 must start on, 3 must finish on, 4 start no
  earlier than, 5 start no later than, 6 finish no earlier than, 7 finish no later than. `ConstraintDate` is required
  unless the type is 0 or 1.
- Resource `Type`: 0 material, 1 work, 2 cost.
- Calendar exception `Type`: 1 daily, 2 yearly by day of month, 3 yearly by position, 4 monthly by day of month,
  5 monthly by position, 6 weekly, 7 by day count, 8 by weekday count, 9 none.
- Outline code value `Type`: 4 date, 6 duration, 9 cost, 15 number, 17 flag, 21 text, 27 finish date.
- `TimephasedData/Type`: 76 kinds, including baseline 1 to 10 work and cost per task, resource and assignment.

## Mapping notes

- Project has no direct equivalent of P6 activity codes; outline codes and extended attributes are the nearest
  carriers. The vendor guide warns some data is lost each way.
- Project carries up to 11 baselines (Baseline and Baseline1 to 10):
  https://support.microsoft.com/en-us/office/set-and-save-a-baseline-ac855151-34f2-42e8-8b05-c363dced3089
- The `DurationFormat` and `LagFormat` code lists are in the schema annotations: 3 m, 4 em, 5 h, 6 eh, 7 d, 8 ed, 9 w,
  10 ew, 11 mo, 12 emo, 19 %, 20 e%, 21 null, and 35 to 53 the same units marked estimated. (The pages fetched for R1
  did not list them; the schema file does.)

## Confirmed for the reader and writer

From the schema file:

- The root is `Project`; its children come in a fixed sequence (SaveVersion, UID, Name, Title, ..., OutlineCodes,
  WBSMasks, ExtendedAttributes, Calendars, Tasks, Resources, Assignments). `SaveVersion` and `CurrencyCode` are the only
  required project children. Every collection is a sequence, so element order matters to a validating reader; the
  writer keeps the schema's order for every element it adds (src/formats/mspdi/write.ts, `ORDER`).
- `Calendar`: UID, Name, IsBaseCalendar, BaseCalendarUID, WeekDays, Exceptions, WorkWeeks. `WeekDay/DayType` is
  0 exception (the older form, with a TimePeriod), 1 Sunday to 7 Saturday. WorkingTimes hold up to five
  FromTime/ToTime spans. `Exception` holds EnteredByOccurrences, TimePeriod, Occurrences, Name, Type, Period,
  DaysOfWeek, MonthItem, MonthPosition, Month, MonthDay, DayWorking, WorkingTimes.
- `Task/Type` 0 fixed units, 1 fixed duration, 2 fixed work. `EarnedValueMethod` 0 percent complete, 1 physical
  percent complete. `PercentComplete` and `PhysicalPercentComplete` are integers.
- `Resource/Type` in the 2007 schema is 0 material, 1 work; cost resources are flagged `IsCostResource`.
  `Rate` holds RatesFrom and RatesTo (both required), RateTable (0 A to 4 E), StandardRate, StandardRateFormat
  (1 m, 2 h, 3 d, 4 w, 5 mo, 7 y), OvertimeRate, CostPerUse; up to 25 rates.
- `OutlineCode` definitions need a Guid; each `Value` needs FieldGUID and Type (21 text). Task `OutlineCode` holds
  FieldID and ValueID. `ExtendedAttribute` definitions hold FieldID, FieldName and Alias; task values hold FieldID and
  Value.
- The schema's target namespace is `http://schemas.microsoft.com/project/2007`; files in use and MPXJ's binding use
  `http://schemas.microsoft.com/project`. The writer uses the latter; the reader ignores namespaces.

From MPXJ's source (not stated in the schema; taken as the working convention):

- Currency amounts (Cost, ActualCost, RemainingCost) are written times 100, so the file holds cents. Rates are
  currency per hour, not times 100. Max units are a fraction (1 = 100 percent).
- Task field ids are 0x0B400000 plus the field index: Text1 188743731, Text2 188743734, Text3 188743737,
  Text4 188743740, Text5 188743743, Text6 188743746, Text7 to Text10 188743747 to 188743750; Outline Code1 188744096,
  then every second number to Outline Code10 188744114.

Not confirmed, and left so:

- Which calendar the vendor counts a lag on, and whether its import needs Start and Finish on tasks the writer adds
  (the writer leaves the dates for scheduling to compute). Both need a check against a real import.
- The meaning of LinkLag under a percent lag format (read as 0 and reported).
- The resource UID -65535 on assignments with no resource is taken from files seen in MPXJ's tests and source, not
  from the schema.

## Baselines

Sources:

- Task Baseline element (2007 schema reference: `Number` required, the baseline's number; `Start`, `Finish` and
  `Duration` the values when the baseline was saved): https://msdn2.microsoft.com/en-us/library/bb968599(v=office.12)
- Baseline and Baseline1 to Baseline10: https://support.microsoft.com/en-us/office/set-and-save-a-baseline-ac855151-34f2-42e8-8b05-c363dced3089
- Project element `BaselineForEarnedValue` (in the 2007 schema's Project element order above).

How Almanac reads and writes them:

- Each activity task's `Baseline` elements with `Number` 0 to 10 give baseline `0` (Baseline) to `10` (Baseline10):
  the day of `Start`, the day of `Finish` (midnight belongs to the day before) and `Duration` in hours on the task's
  calendar. An element with `Interim` set is passed over; that `Interim` is a child of the task baseline is from the
  schema's element list and not confirmed on a fetched page.
- The project baseline is the one `BaselineForEarnedValue` names, Baseline when the element is absent.
- The writer matches each baseline element by number, rewrites `Start`, `Finish` and `Duration` only when they read
  differently, and adds new ones as `Number`, `Start`, `Finish`, `Duration`, `DurationFormat` 7. The file holds no
  baseline name, no baseline data date, and no dates for tasks the schedule no longer holds.

## Progress options

The Project XML writer reports the actual dates option and an activity's suspend and resume dates as not held. The
file's task `Stop` and `Resume` fields are not mapped to them; the X8 item names XER and P6 XML only.

## Drive activity dates

Project XML assignments carry no driving flag, so the writer reports an assignment that does not drive as not held; it
reads back as driving. Resource dependent activities are already reported as written as tasks, so they read back on
their own calendar.

## Linked costs, prices and accrual

Project XML's five cost rate tables (A to E) and a task's fixed cost accrual are not mapped to the model's five prices
on a rate or an expense's accrual; the writer reports the second to fifth prices, the link flag, a rate type other
than the first and a start or end accrual as not held.

Project XML holds no roles and none of our resource curves; the writer reports roles, the role on an assignment, a
role-only assignment (written with no resource, so it does not read back) and an assignment's curve as not held.
