/**
 * ED-023 source-export planner — renderer/test entry point.
 *
 * The canonical pure planner lives in `desktop/electron/source-export-plan.ts`
 * (see its header: importing `../src/*` into the Electron `tsc` program would
 * shift the `dist-electron/` output layout and break the packaged entry).
 * This module re-exports it so renderer code and the unit tests import the
 * planner from the plan-anchored `src/utils/` location.
 *
 * Author: Damon Li
 */
export {
  buildSourceExportManifest,
  DEFAULT_SOURCE_EXPORT_LIMITS,
  isSourceExportReleasableReason,
  planSourceExport,
  SOURCE_EXPORT_MANIFEST_FORMAT,
  SOURCE_EXPORT_MANIFEST_NAME,
  SOURCE_EXPORT_RELEASABLE_REASONS,
} from "../../electron/source-export-plan";
export type {
  PlannedSourceEntry,
  SourceExportEntryInput,
  SourceExportLimits,
  SourceExportManifest,
  SourceExportManifestEntry,
  SourceExportPlan,
  SourceExportPlanInput,
  SourceExportSkippedEntry,
  SourceExportSkipReason,
} from "../../electron/source-export-plan";
