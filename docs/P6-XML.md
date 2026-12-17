# P6 XML (PMXML)

P6's XML export, called PMXML by MPXJ. It carries projects, their baselines and the global data they use.

## Sources

- Oracle, XML schema file name and location (p6apibo.xsd, used by the API's XML importer and exporter):
  https://docs.oracle.com/cd/F88968_01/English/Integration/p6_and_p6_pro_api_programming/55397.htm
- Oracle, Web Services Import Service (same schema; ObjectId rules; global objects imported before project objects):
  https://docs.oracle.com/cd/G48897_01/English/Integration_Documentation/p6_eppm_web_services_reference/41869.htm
- Oracle, import/export file formats (XML carries projects and baselines; several projects per file):
  https://docs.oracle.com/cd/F74771_01/English/admin/p6_pro_importing_exporting/import_export_file_formats.htm
- Oracle, exporting project data to XML or XER: https://docs.oracle.com/cd/E80480_01/English/admin/p6_import_guide/190894.htm
- MPXJ, how to read PMXML (multiple projects, baseline projects, baseline strategy): https://www.mpxj.org/howto-read-pmxml/
- MPXJ supported formats (PMXML read and write): https://www.mpxj.org/supported-formats/
- Oracle data dictionary field pages (field meanings shared with XML), for example activity type:
  https://docs.oracle.com/en/industries/construction-engineering/primavera-p6-project/26/p6-dd/activitytype-29459a.html

## What the public pages say

- The schema is p6apibo.xsd, a flat schema of business objects. The API exporter writes collections of any business
  object type against it.
- Every object carries an `ObjectId`. On import the vendor replaces it with a new key; the file's keys are only used
  to keep references consistent inside the file (for example an assignment points at its resource by
  `ResourceObjectId`). The file author is responsible for that integrity.
- Global objects (calendars, resources, codes) are imported before project objects.
- XML carries baselines; XER does not. MPXJ reads baseline projects from the same file and can fill the main project's
  baseline fields from them, by planned dates (default) or current dates.
- Several projects can be in one file.

## Confirmed for the reader and writer

Read from MPXJ's public source (its schema binding is generated from the vendor's schema file, so element names,
nesting and order follow it), used as documentation only:

- Schema binding, root and element order: https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/schema/APIBusinessObjects.java
  and the per-record classes beside it (ProjectType, WBSType, ActivityType, RelationshipType, CalendarType,
  ResourceType, ResourceRateType, ResourceAssignmentType, ActivityExpenseType, ActivityCodeTypeType, ActivityCodeType,
  CodeAssignmentType, CostAccountType, ScheduleOptionsType, WorkTimeType):
  https://github.com/joniles/mpxj/tree/master/src/main/java/org/mpxj/primavera/schema
- Namespace and the older root name: https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/schema/package-info.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/NamespaceFilter.java
- Value text (dates, booleans, numbers): https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/DatatypeConverter.java
- Coded values: ActivityTypeHelper, TaskTypeHelper, PercentCompleteTypeHelper, RelationTypeHelper, ConstraintTypeHelper,
  ResourceTypeHelper, CalendarTypeHelper, RelationshipLagCalendarHelper, SchedulingProgressedActivitiesHelper,
  ActivityStatusHelper, ActivityCodeScopeHelper in https://github.com/joniles/mpxj/tree/master/src/main/java/org/mpxj/primavera
- What goes where, and units: https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/XmlProjectReader.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/XmlProjectWriter.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/XmlContextWriter.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/XmlWriter.java,
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/XmlReaderHelper.java

What they show:

- The root is `APIBusinessObjects` (older files: `BusinessObjects`), qualified in the namespace
  `http://xmlns.oracle.com/Primavera/P6/V<version>/API/BusinessObjects`; the version part changes by release. Its
  children are flat lists of records in a fixed order (CostAccount, Calendar, Resource, ResourceRate,
  ActivityCodeType, ActivityCode, ..., Project, BaselineProject, ..., ScheduleOptions, ...).
- Global records sit under the root. Each `Project` holds its own `Calendar` (project calendars), `WBS`,
  `ActivityCodeType` and `ActivityCode` (project codes), `Activity`, `ResourceAssignment`, `ActivityExpense`,
  `Relationship` and `ScheduleOptions`, after its own settings. A record's fields are child elements, mostly in
  alphabetical order, with collections last.
- Every record has `ObjectId`; references are `...ObjectId` fields (`WBSObjectId`, `CalendarObjectId`,
  `PredecessorActivityObjectId`, `ResourceObjectId`, `CostAccountObjectId`, `CodeTypeObjectId`, `ParentObjectId`).
  Activities and resources also carry the `Id` people see. The project's own WBS node is `Project/WBSObjectId`.
- Activity code assignments are `Activity/Code` elements of `TypeObjectId` and `ValueObjectId`.
- Dates are `YYYY-MM-DDTHH:MM:SS`; booleans `1`/`0` (also `true`/`false`); durations, lags and units in hours;
  money in currency units (the published writer rounds to eight places); percents as fractions of one
  (`PhysicalPercentComplete`, `UnitsPercentComplete`, `DurationPercentComplete`); `DefaultUnitsPerTime` and
  `PricePerUnit` per hour.
- Coded values are text: activity `Type` Task Dependent, Resource Dependent, Level of Effort, Start Milestone, Finish
  Milestone, WBS Summary; `DurationType` Fixed Duration and Units/Time, Fixed Duration and Units, Fixed Units, Fixed
  Units/Time; `PercentCompleteType` Duration, Units, Physical (Scope in recent versions); relationship `Type` Finish
  to Start, Start to Start, Finish to Finish, Start to Finish; constraints Start On, Start On or Before, Start On or
  After, Finish On, Finish On or Before, Finish On or After, As Late As Possible, Mandatory Start, Mandatory Finish;
  `ResourceType` Labor, Nonlabor, Material; calendar `Type` Global, Project, Resource; code `Scope` Global, EPS,
  Project; `RelationshipLagCalendar` Predecessor Activity Calendar, Successor Activity Calendar, Project Default
  Calendar, 24 Hour Calendar; `ScheduleOptions/OutOfSequenceScheduleType` Retained Logic, Progress Override, Actual
  Dates; activity `Status` Not Started, In Progress, Completed.
- An `ActivityCodeType` with `Scope` EPS names its EPS node in `EPSObjectId` (schema order: `EPSObjectId` before
  `Name`); global and EPS types sit under the root, project types inside their project. Almanac holds the node key as
  the type's `epsId` and writes it back.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/schema/ActivityCodeTypeType.java
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/XmlReaderHelper.java
- `ScheduleOptions/RelationshipLagCalendar` takes precedence over the project's own field of the same name.
- The planned (original) duration is `PlannedDuration`; remaining is `RemainingDuration`; the project's planned start
  is `PlannedStartDate` and its data date `DataDate`.
- Calendars: `StandardWorkWeek/StandardWorkHours` per day (`DayOfWeek` Sunday to Saturday, or 1 to 7), each with
  `WorkTime` spans of `Start` and `Finish`, where the finish is the last minute worked (08:00 to 11:59 is four hours).
  A day the file leaves out reads as a weekday working and a weekend day off. `HolidayOrExceptions/HolidayOrException`
  has a `Date` and work times; none, a nil one, or 00:00 to 23:59 is a holiday. Weekdays are not inherited from a base
  calendar; exceptions are. `HoursPerDay` is given, else taken from the work week.
- The published writer writes top WBS nodes with no `ParentObjectId`, and no exception names.

## Not confirmed from a public page

- Whether the vendor's import needs the namespace, GUIDs, `Status`, or computed dates (early, late, planned) in a new
  file. The gate's banned-word list keeps the vendor's namespace text out of `src/`, so a new file is written with no
  namespace unless the caller passes one (`writeP6Xml(..., { namespace })`).
- Whether the vendor writes top WBS nodes with the project's ObjectId as parent; the reader takes any parent that is
  not a WBS node of the project as the top, so both forms read the same.
- Whether `Project/WBSObjectId` always names the project's own node. Almanac uses it as that node's key and falls
  back to the project's ObjectId.

## Baselines

Sources:

- Oracle, BaselineProject fields (`ObjectId`, `Name`, `DataDate`, `OriginalProjectObjectId`: the project the baseline
  was made from): https://docs.oracle.com/cd/F51301_01/English/Integration_Documentation/p6_eppm_web_services_reference/42389.htm
- Oracle, Project fields (`CurrentBaselineProjectObjectId`: the project's baseline used for summaries):
  https://docs.oracle.com/cd/F51301_01/English/Integration_Documentation/p6_eppm_web_services_reference/42399.htm
- Oracle, assign baselines (one project baseline for summaries; primary, secondary and tertiary for comparison):
  https://docs.oracle.com/cd/F74771_01/client_help/en_US/assign_baselines_to_projects.htm
- MPXJ, how to read PMXML (baseline fields filled from planned dates by default): https://www.mpxj.org/howto-read-pmxml/

How Almanac reads and writes them:

- A `BaselineProject` under the root belongs to the project read when its `OriginalProjectObjectId` is the project's
  `ObjectId`, or when the project's `CurrentBaselineProjectObjectId` names it. Others stay in the file as written.
- Each baseline activity gives its `Id`, its `PlannedStartDate` and `PlannedFinishDate` (else `StartDate` and
  `FinishDate`), and `PlannedDuration` in hours on its own `CalendarObjectId`, else the calendar of the activity with
  the same ID, else the project default. Milestone types read as zero duration.
- `CurrentBaselineProjectObjectId` is the project baseline. The primary, secondary and tertiary choices are user
  settings with no field in the project record, so the file does not carry them.
- The writer keeps a baseline project that reads back as the model's baseline as written, and writes any other one
  whole: `DataDate`, `Id`, `Name`, `ObjectId`, `OriginalProjectObjectId`, then one `Activity` per held activity
  (`CalendarObjectId`, `Id`, `Name`, `ObjectId`, `PlannedDuration`, `PlannedFinishDate`, `PlannedStartDate`,
  `ProjectObjectId`, `Type`). The field names come from the web services field lists, which share their names with
  the XML records; the place of `CurrentBaselineProjectObjectId` among the project fields (alphabetical, after
  `CreateDate`) is not confirmed from the schema file. Whether the vendor's importer takes a baseline project holding
  dates only is not confirmed.

## Progress options

- `ScheduleOptions/OutOfSequenceScheduleType` Actual Dates reads as the actual dates option and is written back
  under that name; it no longer reads as retained logic with an issue.
- Activity `SuspendDate` and `ResumeDate` (dateTime; field list at
  https://docs.oracle.com/cd/F25599_01/English/Integration_Documentation/p6_eppm_web_services_reference/42344.htm)
  are read as days from the start of their day and written at the start of the activity's work day, in schema order
  (`ResumeDate` after `RemainingNonLaborUnits`, `SuspendDate` after `Status`). The rules are the XER reader's; a pair
  that breaks one is dropped with a `badSuspend` issue. The field list says the suspended period is nonwork on the
  activity calendar or the resource calendar; Almanac takes it out of the activity calendar only.

## Drive activity dates

- `ResourceAssignment/DrivingActivityDatesFlag` (boolean; field list at
  https://docs.oracle.com/cd/F88966_01/English/Integration_Documentation/p6_eppm_web_services_reference/42350.htm)
  is read as the assignment's driving flag (true or false, 1 or 0 also read); a missing element leaves the default,
  driving. The writer writes it only when the model holds the flag, after `CostAccountObjectId` in the alphabetical
  order the writer keeps for the element, and takes it out when the model no longer holds it.

## Linked costs, prices and accrual

- ResourceRate `PricePerUnit2` to `PricePerUnit5` are the second to fifth prices:
  https://docs.oracle.com/cd/F88966_01/English/Integration_Documentation/p6_eppm_web_services_reference/42407.htm
- ResourceAssignment `IsCostUnitsLinked` (whether cost is calculated from units) and `RateType` (Price / Unit, Price /
  Unit 2 to Price / Unit 5):
  https://docs.oracle.com/cd/F88966_01/English/Integration_Documentation/p6_eppm_web_services_reference/42350.htm
- ActivityExpense `AccrualType`: Start of Activity (the whole cost at the activity's start), End of Activity (at its
  finish), Uniform Over Activity (evenly over its duration):
  https://docs.oracle.com/cd/F74773_01/English/Integration_Documentation/p6_eppm_web_services_reference/42340.htm
- Each element is written only when the model holds a value, and removed when the model dropped one.

## Roles and resource curves

From the published schema binding (element names and order):
https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/schema/RoleType.java,
https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/schema/ResourceCurveType.java,
https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/schema/ResourceCurveValuesType.java,
https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/schema/ResourceAssignmentType.java

- `Role` sits under the root after `ResourceCurve` and before `Resource`: `Id` (the role ID people see, the model key),
  `Name`, `ObjectId`, `ParentObjectId`, among others the reader leaves alone.
- `ResourceCurve` sits under the root: `IsDefault`, `Name`, `ObjectId` (the model key) and `Values`, whose children
  `Value0`, `Value5`, ... `Value100` are the curve's 21 points. The writer writes the 21 values together whenever one
  differs.
- `ResourceAssignment/RoleObjectId` names the role and `ResourceCurveObjectId` the curve; an assignment with a role and
  no `ResourceObjectId` is role-only. Each is written only when the model holds it, and removed when it is dropped.
