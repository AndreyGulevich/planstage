import type { Decision,Outcome } from "../core/registry.js";
import type { DeliveryOptions,CheckKind } from "../core/delivery.js";
import type { CreateOptions,WriteOptions,MigrationOptions } from "../index.js";
import type { Action,Options } from "../core/lifecycle.js";
import type { CompleteOptions } from "./complete.js";
import type { StrategyInput } from "../core/strategy.js";
import type { StageFiles } from "../core/diagnostics.js";
import type { Composition } from "../core/composition.js";
import type { Data } from "../schemas/registry.js";
import type { PlanningOptions } from "./planning-types.js";

export type ActorOptions = {actor?:string; evidence?:DeliveryOptions|string};
type Query = ActorOptions & {plan:string};
type Mutation = Query & {operationId?:string;revision?:string};
type Stage = Mutation & {stage:string;assignmentVersion:number};
type Edit = Mutation & WriteOptions;
type Migration = Mutation & {revision:string;composition:Data;stageFiles?:StageFiles};
export interface Selection {
  id?:string; actor?:string; owner?:number; next:string|null; status?:Decision["status"]; reasons?:string[]; message?:string;
  revision?:string; eligibilityDigest?:string; scope?:string; version?:number;
}
export interface ManagedAssignment {
  plan:string;stage:string;actor:string;assignmentVersion:number;files:string[];localRevision:string;
  basis:number;stale:boolean;branch:string;head:string;target:{ref:string;sha:string};
}
export type CheckWarning = {kind:CheckKind;reason:string};
export type ManagedResult = Decision & Partial<Omit<Outcome,"status"|"reasons">> & {
  warnings?:CheckWarning[];
  owner?:number; ownership?:Composition["ownership"]; composition?:Composition;
  field?:string;message?:string;actor?:string;version?:number;scope?:string;operationId?:string;assignmentVersion?:number;localRevision?:string;
  id?:string;path?:string;digest?:string;previewDigest?:string;revision?:string|null;backup?:string;
};
type Draft=Omit<CreateOptions,keyof StrategyInput | "schemaVersion" | "dryRun" | "operationId"> &
  {actor?:string;schemaVersion?:4};
type Confirmation={digest:string;operationId?:string};
type Preset={key:string;composition:Data};
export interface Builder {
  catalog(): Promise<{presets:(Preset & {label:string;warnings:CheckWarning[]})[];schemas:string[];enterpriseSchemas:string[];types:string[];actors:string[];
    deliveryKinds:string[];scopes:string[];scope:string;schema:string;protocol:number;target:string;base:string;delivery:string;
    registry:{state:string;action:string};defaults:Data;required:Data;maxParallel?:number;planning:PlanningOptions}>;
  sections(input:{schema:string;type:string}):import("../schemas/registry.js").Section[];
  preview(input:Draft):Promise<ManagedResult & {
    localRevision?:string;composition?:Composition;text?:string;canCreate?:boolean;files?:Data[];restrictions?:string[];
  }>;
  create(input:Draft & Confirmation):Promise<ManagedResult>;
  previewPreset(input:Preset & {actor?:string}):Promise<ManagedResult & {preset?:Preset}>;
  savePreset(input:Preset & Confirmation & {actor?:string}):Promise<ManagedResult>;
}
export interface ManagedApi {
  operations():Promise<Decision & {operations:{
    operationId:string;actor:string;kind:string;plan?:string;inputDigest:string;
    state:"pending"|"open"|"finished"|"unknown";
  }[]}>;
  available(input:Query):Promise<ManagedResult & Selection & {remaining?:number;stages?:(Decision & {stage:string})[]}>;
  assignments(input:Partial<Query>):Promise<ManagedResult & {assignments?:ManagedAssignment[]}>;
  publishBasis(input:Mutation & {revision:string}):Promise<ManagedResult>;
  assign(input:Mutation & {stage:string;to:string;assignmentVersion?:number}):Promise<ManagedResult>;
  claim(input:Mutation & {stage:string;assignmentVersion?:number;expectedRegistryVersion?:number;eligibilityDigest?:string}):Promise<ManagedResult>;
  handoff(input:Stage & {to:string}):Promise<ManagedResult>;
  release(input:Stage & {reason?:string}):Promise<ManagedResult>;
  migrate(input:Mutation & MigrationOptions):Promise<ManagedResult>;
  write(input:Edit):Promise<ManagedResult>;
  recover(input:Mutation & {operationId:string}):Promise<ManagedResult>;
  transition(input:Mutation & Options & {action:Exclude<Action,"complete">}):Promise<ManagedResult>;
  complete(input:Mutation & CompleteOptions):Promise<ManagedResult>;
  createComposed(input:Omit<Mutation,"plan"> & CreateOptions):Promise<ManagedResult>;
  previewComposition(input:Omit<Migration,"operationId">):Promise<ManagedResult>;
  applyComposition(input:Migration & {digest:string}):Promise<ManagedResult>;
}
