import {createPlanStageCore} from "./core.mjs";

export * from "../kernel/legacy/index.mjs";

/** @param {import("../kernel/legacy/index.mjs").MigrationOptions} options
 *  @returns {import("../kernel/legacy/index.mjs").Migration} */
export function createMigration({root,project,actor,...migration}) {
  return createPlanStageCore({root,project,actor,migration}).migration;
}
