# P6 XER

Primavera P6 exports and imports XER, a text dump of a set of its database tables. This note records what public
pages say about the layout. Field names are the vendor's column names, listed so our reader and writer use the same
names; the descriptions are ours.

## Sources

- Oracle, XER Import/Export Data Map Guide (Project), Version 23 (PDF, public):
  https://docs.oracle.com/cd/F74771_01/English/Mapping_and_Schema/xer_import_export_data_map_project/xer_import_export_data_map_project.pdf
- Same guide, TASK page (HTML): https://docs.oracle.com/cd/F74773_01/English/Mapping_and_Schema/xer_import_export_data_map_project/97906.htm
- Same guide, TASKRSRC page: https://docs.oracle.com/cd/F88968_01/English/Mapping_and_Schema/xer_import_export_data_map_project/97916.htm
- Oracle, import/export file formats (XER from release 5.0, multiple projects per file, no baselines in XER export):
  https://docs.oracle.com/cd/F74771_01/English/admin/p6_pro_importing_exporting/import_export_file_formats.htm
- Oracle, importing projects in XER format: https://docs.oracle.com/cd/G48897_01/p6help/en/101760.htm
- MPXJ, how to read XER (encoding, multiple projects, reader options): https://www.mpxj.org/howto-read-xer/
- MPXJ, how to write XER: https://www.mpxj.org/howto-write-xer/
- Open-source parser notes on the line grammar and calendar blob (not vendor documentation):
  https://github.com/Xevion/xerial/blob/master/docs/XER-FORMAT.md and https://github.com/Xevion/xerial
- Open-source parser listing the minimum tables (GPL-3.0; read as documentation only, no code used):
  https://github.com/jjCode01/xerparser

## Line grammar

Oracle's data map guide lists tables and fields but does not describe the line grammar. The grammar below comes from
open-source parser documentation (xerial) and agrees across the third-party pages found. Treat it as confirmed by
secondary sources only; the M items check it against MPXJ's own test files.

- Text file, tab-delimited, Windows-1252 by default (MPXJ also assumes Windows-1252 and honours a byte order mark),
  CRLF line ends.
- First line starts `ERMHDR`, followed by header values (export version, export date, user, database, application,
  currency). The exact order of the header values is not given by a public source we found.
- `%T` then a table name starts a table.
- `%F` then the field names, one per column, for the current table.
- `%R` then one row of values, positional against the `%F` list. Trailing empty values may be omitted.
- `%E` ends the file.
- Dates are written `YYYY-MM-DD HH:MM`. Durations, lags and floats are in hours (field names end `_hr_cnt`).
- `CALENDAR.clndr_data` packs the work week and exceptions into one nested string of `(header(params)(children))`
  nodes. Weekdays are 1 (Sunday) to 7 (Saturday); a weekday with no shifts is nonwork; shifts carry start `s` and
  finish `f` times. Exceptions sit under an `Exceptions` node with `d` as a day serial counted from 1899-12-30.
  Some exports pad the blob with 0x7F bytes, which readers skip.

## Tables

The Version 23 guide lists these tables (name, then its description in the guide): ACCOUNT cost accounts, ACTVCODE
activity code values, ACTVTYPE activity codes, APPLYACTOPTIONS, ASGNMNTACAT / ASGNMNTCATTYPE / ASGNMNTCATVAL
assignment codes, BUDGCHNG, CALENDAR, COSTTYPE expense categories, CURRTYPE currencies, DOCCATG / DOCSTAT /
DOCUMENT work products, FINDATES financial periods, FUNDSRC, ISSUHIST, MEMOTYPE notebook topics, OBS, PCATTYPE /
PCATVAL project codes, PHASE, PROJCOST project expenses, PROJECT, PROJEST, PROJFUND, PROJISSU, PROJPCAT, PROJTHRS,
PROJWBS, PRORISK, RCATTYPE / RCATVAL resource codes, RISKTYPE, ROLECATTYPE / ROLECATVAL / ROLERCAT role codes,
ROLELIMIT, ROLERATE, ROLES, RSRC resources, RSRCCURV / RSRCCURVDATA resource curves, RSRCLEVELLIST, RSRCRATE,
RSRCRCAT, RSRCROLE, SCHEDOPTIONS schedule options, SHIFT / SHIFTPER, TASK activities, TASKACTV activity code
assignments, TASKDOC, TASKFDBK, TASKFIN, TASKMEMO activity notebook, TASKNOTE, TASKPRED relationships, TASKPROC
steps, TASKRSRC resource assignments, TASKUSER, THRSPARM, TRSRCFIN, UDFTYPE / UDFVALUE user fields, UMEASURE,
WBSBUDG, WBSMEMO, WBSRSRC_QTY, WBSSTEP WBS milestones.

The open-source parser pages treat CALENDAR, PROJECT, PROJWBS, TASK and TASKPRED as the minimum set for a usable
schedule. That is their rule, not the vendor's.

### Fields we need first

From the Version 23 guide. Keys are integers unique within the file; `*_id` fields reference them.

- PROJECT: `proj_id`, `proj_short_name` (project ID), `clndr_id` (default calendar), `plan_start_date`,
  `plan_end_date` (must finish by), `scd_end_date` (schedule finish), `last_recalc_date`, `critical_drtn_hr_cnt`
  (critical float threshold), `critical_path_type`, `def_duration_type`, `def_complete_pct_type`, `def_task_type`,
  `sum_base_proj_id` (project baseline), `step_complete_flag`, `task_code_prefix`, `task_code_base`, `task_code_step`,
  `guid`. The guide labels `last_recalc_date` "Last Recalc Date"; that this is the data date is not stated on the
  page and is unconfirmed until checked against MPXJ test files.
- PROJWBS: `wbs_id`, `proj_id`, `parent_wbs_id`, `wbs_short_name` (code), `wbs_name`, `seq_num`, `proj_node_flag`,
  `status_code`, earned value technique fields `ev_compute_type`, `ev_etc_compute_type`.
- TASK (62 fields): `task_id`, `proj_id`, `wbs_id`, `clndr_id`, `task_code` (activity ID), `task_name`, `task_type`,
  `duration_type`, `complete_pct_type`, `phys_complete_pct`, `status_code`, `target_drtn_hr_cnt` (original
  duration), `remain_drtn_hr_cnt`, `target_start_date`, `target_end_date`, `act_start_date`, `act_end_date`,
  `early_start_date`, `early_end_date`, `late_start_date`, `late_end_date`, `restart_date`, `reend_date`,
  `rem_late_start_date`, `rem_late_end_date`, `expect_end_date`, `suspend_date`, `resume_date`, `cstr_type`,
  `cstr_date`, `cstr_type2`, `cstr_date2`, `total_float_hr_cnt`, `free_float_hr_cnt`, `driving_path_flag` (longest
  path), `float_path`, `float_path_order`, `external_early_start_date`, `external_late_end_date`, `priority_type`,
  `lock_plan_flag`, `rsrc_id` (primary resource), labour and nonlabour unit fields (`target_work_qty`,
  `act_work_qty`, `remain_work_qty`, and the `_equip_qty` set), `guid`.
- TASKPRED: `task_pred_id`, `task_id` (successor), `pred_task_id`, `proj_id`, `pred_proj_id`, `pred_type`, `lag_hr_cnt`,
  `comments`. The coded values of `pred_type` are not listed in the guide.
- CALENDAR: `clndr_id`, `clndr_name`, `clndr_type`, `base_clndr_id`, `default_flag`, `proj_id`, `day_hr_cnt`,
  `week_hr_cnt`, `month_hr_cnt`, `year_hr_cnt`, `clndr_data`.
- SCHEDOPTIONS: `sched_retained_logic`, `sched_progress_override`, `sched_calendar_on_relationship_lag`,
  `sched_float_type`, `sched_open_critical_flag`, `sched_outer_depend_type`, `sched_use_expect_end_flag`,
  `sched_use_project_end_date_for_float`, `sched_lag_early_start_flag`, `sched_setplantoforecast`, the multiple float
  path fields (`enable_multiple_longest_path_calc`, `max_multiple_longest_path`,
  `use_total_float_multiple_longest_paths`, `key_activity_for_multiple_longest_paths`), and leveling fields.
- RSRC: `rsrc_id`, `rsrc_short_name`, `rsrc_name`, `rsrc_type`, `parent_rsrc_id`, `clndr_id`, `role_id`,
  `def_qty_per_hr`, `def_cost_qty_link_flag`, `unit_id`, `curr_id`. RSRCRATE: `rsrc_id`, `start_date`,
  `cost_per_qty` to `cost_per_qty5`, `max_qty_per_hr`.
- TASKRSRC: `taskrsrc_id`, `task_id`, `proj_id`, `rsrc_id`, `role_id`, `acct_id`, `target_qty`, `act_reg_qty`,
  `act_ot_qty`, `remain_qty`, `target_cost`, `act_reg_cost`, `act_ot_cost`, `remain_cost`, `cost_per_qty`,
  `cost_per_qty_source_type`, `cost_qty_link_flag`, `curv_id`, `target_lag_drtn_hr_cnt`, `relag_drtn_hr_cnt`,
  `rollup_dates_flag` (drive activity dates), `target_start_date`, `target_end_date`, `restart_date`, `reend_date`.
- ACTVTYPE: `actv_code_type_id`, `actv_code_type`, `actv_code_type_scope`, `proj_id`, `wbs_id`, `seq_num`,
  `actv_short_len`. `proj_id` names the project of a project-scoped type and `wbs_id` the EPS node of an EPS-scoped
  type; Almanac holds that node key as the type's `epsId` and writes it back.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/PrimaveraXERFileWriter.java
  ACTVCODE: `actv_code_id`, `actv_code_type_id`, `parent_actv_code_id`, `short_name`, `actv_code_name`, `seq_num`.
  TASKACTV: `task_id`, `actv_code_type_id`, `actv_code_id`, `proj_id`.
- ACCOUNT: `acct_id`, `parent_acct_id`, `acct_short_name`, `acct_name`, `acct_seq_num`.
- PROJCOST (expenses): `cost_item_id`, `task_id`, `acct_id`, `cost_name`, `target_cost`, `act_cost`, `remain_cost`,
  `target_qty`, `cost_per_qty`, `cost_load_type`.
- TASKPROC (steps): `proc_id`, `task_id`, `proc_name`, `proc_wt`, `complete_flag`, `complete_pct`, `seq_num`.
- UDFTYPE / UDFVALUE: user field definitions and values.

## Coded values

No public vendor page we found lists the codes. They were confirmed for M2 from MPXJ's public source and test files
(read as documentation; no code copied):

- Activity type `task_type`: TT_Task, TT_Rsrc, TT_LOE, TT_Mile (start milestone), TT_FinMile, TT_WBS.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/ActivityTypeHelper.java
- Duration type `duration_type`: DT_FixedDrtn (fixed duration and units/time), DT_FixedDUR2 (fixed duration and
  units), DT_FixedQty (fixed units), DT_FixedRate (fixed units/time).
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/TaskTypeHelper.java
- Percent complete type `complete_pct_type`: CP_Drtn, CP_Units, CP_Phys.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/PercentCompleteTypeHelper.java
- Relationship `pred_type`: PR_FS, PR_SS, PR_FF, PR_SF.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/RelationTypeHelper.java
- Constraint `cstr_type`: CS_MSOA (start on or after), CS_MSOB (start on or before), CS_MEOA, CS_MEOB (finish on or
  after, before), CS_MSO, CS_MEO (start on, finish on), CS_MANDSTART, CS_MANDFIN (mandatory), CS_ALAP.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/ConstraintTypeHelper.java
- Resource type `rsrc_type`: RT_Labor, RT_Equip (nonlabour), RT_Mat.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/ResourceTypeHelper.java
- Calendar type `clndr_type`: CA_Base (global), CA_Project, CA_Rsrc.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/CalendarTypeHelper.java
- Activity code scope `actv_code_type_scope`: AS_Global, AS_EPS, AS_Project.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/ActivityCodeScopeHelper.java
- Lag calendar `sched_calendar_on_relationship_lag`: rcal_Successor, rcal_Predecessor, rcal_ProjDefault, rcal_24Hour.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/RelationshipLagCalendarHelper.java
- MPXJ reads `PROJECT.last_recalc_date` as the status (data) date, `plan_end_date` as must finish by, and
  `export_flag`; progress is retained logic when `sched_retained_logic` is Y, else progress override when
  `sched_progress_override` is Y, else actual dates.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/TableProjectReader.java
- Calendar exceptions: day count `d` from 1899-12-30; an exception day with shift children is worked.
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/TableContextReader.java
- The line grammar above (ERMHDR, %T, %F, %R, %E, tab separated, CRLF) and the calendar text match MPXJ's public test
  file https://github.com/joniles/mpxj/blob/master/junit/data/assignment/resource-rates-test.xer and its
  reader https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/XerFile.java.

Status codes (`status_code` TK_NotStart, TK_Active, TK_Complete) appear in that test file; the reader does not rely on
them and takes progress from the actual dates.

## Writing

How Almanac's writer (src/formats/xer/write.ts) puts the model back. These are our choices; the public pages above do
not say how a writer must behave.

- Into the file a schedule was read from: each model record is matched to its row by file key (relationships by
  predecessor, successor and type; code assignments by activity and code type; rates by resource and date). A field
  is rewritten only when reading the file as it stands would not give the model's value, so an unchanged schedule
  writes back byte for byte, and unread tables, unread fields, short rows, other projects' rows and links that leave
  the project stay as written. Rows of records the model dropped are removed; new records get rows with the next free
  key in their table, and fields a table lacks are added to its field list.
- To a new file: the same merge into an empty file. Tables in key order (PROJECT, CALENDAR, SCHEDOPTIONS, PROJWBS,
  ACCOUNT, RSRC, RSRCRATE, ACTVTYPE, ACTVCODE, TASK, TASKPRED, TASKRSRC, PROJCOST, TASKACTV), CRLF line ends, and a
  header shaped like the public sample files (version 20.12, export date, then the remaining values). Whether the
  vendor's import needs other tables (CURRTYPE, for one) or fields (guid, early dates) is not confirmed.
- Calendar data is written as nested `(n||name(attrs)(children))` nodes, weekdays 1 (Sunday) to 7, exceptions with
  `d` as the day count from 1899-12-30. Shifts come from the old calendar where it had them, else one shift from 08:00
  for up to 16 hours, else two shifts meeting at noon and ending at midnight. Exception names are not written; no
  public page shows where they would go.
- Dates are written at the calendar's first shift start (starts) and last shift end (finishes); a shift ending at
  midnight writes the finish as 00:00 the next day, which the reader takes as the end of the day before.
- Hours are workdays times the hours per day of the calendar the reader will use, to four decimal places. Money is
  integer cents written with two decimal places. status_code is written TK_NotStart, TK_Active or TK_Complete from the
  actual dates, and left empty where a file leaves it empty.
- encodeXer writes Windows-1252, or UTF-8 with a byte order mark when a character has no Windows-1252 byte.

## Limits stated by the vendor

- XER export does not carry project baselines (use P6 XML for those). The XER writer reports held baselines as not
  written.
- Several projects may share one file; MPXJ reads the first project flagged as exported unless told otherwise.

## Progress options

- Actual dates: a SCHEDOPTIONS row with `sched_retained_logic` and `sched_progress_override` both other than Y reads
  as the actual dates option (as MPXJ reads it, above); the writer writes N and N for it, Y and N for retained logic,
  N and Y for progress override. A project with no SCHEDOPTIONS row reads as retained logic.
- Suspend and resume: TASK `suspend_date` and `resume_date` (listed in the TASK page of the data map guide) are read
  as days, each from the start of its day, as the vendor help says work stops and starts again at the beginning of
  the day: https://docs.oracle.com/cd/G18294_01/p6help/en/6624.htm. A pair that breaks a rule (suspend with no
  actual start or on or before it, resume on or before suspend or after the actual finish, a complete activity
  suspended with no resume, an activity type other than task or resource dependent) is dropped with a `badSuspend`
  issue. The writer adds the two columns only when an activity holds one of the dates or the file already has them.

## Drive activity dates

- TASKRSRC `rollup_dates_flag` (drive activity dates, in the TASKRSRC page of the data map guide above) is read as the
  assignment's driving flag: Y is driving, N is not, and an empty or missing cell leaves the default, driving. The
  writer adds the column only when an assignment holds the flag or the file already has it, writing Y, N or empty, so
  files without it write the same bytes. Activity types: https://docs.oracle.com/cd/F74773_01/English/User_Guides/p6_eppm_user/98346.htm

## Linked costs, prices and accrual

- RSRCRATE `cost_per_qty2` to `cost_per_qty5` (listed with `cost_per_qty` in the data map guide above) are the second to
  fifth prices of a rate; an empty cell holds none.
- TASKRSRC `cost_qty_link_flag` (Calculate costs from units) is read Y or N into the assignment's link flag, and
  `rate_type` (Rate Type) into its rate type. The data map page lists the fields without their codes; the codes
  COST_PER_QTY, COST_PER_QTY2 to COST_PER_QTY5 are from MPXJ's public source, read as documentation:
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/RateTypeHelper.java
- PROJCOST `cost_load_type` is the expense accrual: CL_Start, CL_End, CL_Uniform, from
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/AccrueTypeHelper.java
- The writer adds each of these columns only when the model holds a value for it or the file already has it.

## Roles and resource curves

- ROLES: `role_id` (the file key), `parent_role_id`, `role_short_name` (the role ID people see, the model key) and
  `role_name`, as MPXJ's public writer lists the table:
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/PrimaveraXERFileWriter.java
- RSRCCURVDATA: `curv_id` (the file key, also the model key), `curv_name`, `default_flag` and the 21 points
  `pct_usage_0` to `pct_usage_20`, at 0%, 5%, ... 100% of the duration (same source; the 21 points at 5% steps are in
  the vendor help https://docs.oracle.com/cd/F51301_01/p6help/en/34461.htm).
- TASKRSRC `role_id` names the assignment's role and `curv_id` its curve. A row with a role and no `rsrc_id` is a
  role-only assignment, as MPXJ reads it:
  https://github.com/joniles/mpxj/blob/master/src/main/java/org/mpxj/primavera/TableProjectReader.java
  A role-only row whose role is not in the file stays in the file unread, as before.
- The writer adds ROLES and RSRCCURVDATA (after ACCOUNT, before RSRC) and the `role_id` and `curv_id` columns only when
  the model holds a role, a curve or a reference to one, or the file already has them. A reference to a role or curve
  the model dropped is cleared; one the reader never read is kept as written.
