import type { Data } from "../schemas/registry.js";
import type { PlanStrategy } from "../core/strategy.js";
import { boundary } from "./delivery-boundary.mjs";
import { guardSetup } from "./installation.js";
import { readBinding } from "../storage/git-registry.js";
import { migrate } from "../storage/delivery-migration.mjs";

export interface DeliveryMap {
  config: Data;
  plans: { scope:string; id:string; path:string; revision:string; strategy:PlanStrategy; reason:string; history?:Data }[];
  archives?: Data[];
}
export interface DeliveryMigrationOptions {
  inventory?:boolean;
  map?:DeliveryMap;
  dryRun?:boolean;
  apply?:boolean;
  previewDigest?:string;
  resume?:string;
  restore?:string;
  trusted?:Data;
}

export interface MigrationReport {
  version:string;
  head:string;
  inventory:{path:string;mode:string;sha256:string}[];
  plans:{
    scope:string;
    id?:string;
    path:string;
    status:string;
    revision:string;
    nextRevision?:string;
    feature:boolean;
    draft?:boolean;
    strategy?:PlanStrategy;
    proposal?:PlanStrategy;
    stages?:{id:string;status:string;commit?:string;mr?:string;dependencies:string[]}[];
    diagnostics?:Data[];
  }[];
  config:Data;
  blockers:string[];
  changes:{path:string;before:string|null;after:string|null}[];
  archiveIndexes?:string[];
  report?:string;
  previewDigest?:string;
  restored?:boolean;
}

export function migrateDelivery(root:string,options:DeliveryMigrationOptions={}):MigrationReport {
  if (!options.inventory && readBinding(root)) {
    guardSetup(root);
    throw Error("Проект подключён к реестру");
  }
  return migrate(root,options);
}

export interface DeliveryBoundaryOptions {
  base:string;
  head:string;
  project:string;
  mr:number;
  approval:Data;
  oldPackage:string;
  oldPackageDigest:string;
  trusted?:Data;
}

export function verifyDeliveryBoundary(root:string,options:DeliveryBoundaryOptions) {
  return boundary(root,options);
}
