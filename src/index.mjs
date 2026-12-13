import manifest from "../package.json" with { type: "json" };

export const version = manifest.version;

export {
  parseDocument,
  markdown,
  passport,
  planHeading,
} from "./markdown/parser.mjs";
export {
  planTitles,
  sectionsOf,
  range,
  readSection,
  selection,
} from "./markdown/sections.mjs";
export { planSlug, planRecord } from "./storage/catalog.js";
export { createPlanStage } from "./storage/repository.mjs";
export { inspectPlan, validatePlan } from "./validation/plan.mjs";
export {
  compareSnapshot,
  readChanges,
  git,
  comparisonDirectory,
} from "./git/snapshot.mjs";
export { measureChanges } from "./git/size.mjs";
export { snapshotPlans, comparePlans } from "./application/diff.mjs";
export { agreement } from "./validation/snapshot.mjs";
export { createGitlabProvider } from "./providers/gitlab.mjs";
export { rebuild } from "./markdown/derived.mjs";
export { schema, edit, revision } from "./markdown/entities.mjs";
export { card } from "./application/views.mjs";
export { rows } from "./markdown/sections.mjs";
export { amounts } from "./validation/plan.mjs";
export { fieldsOf } from "./validation/documents.mjs";
export {
  contractProject,
  contractProblem,
  inspectContractLinks,
  confirmedDeletion,
} from "./validation/contracts.mjs";
