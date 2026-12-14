import type { Decision,Outcome } from "../core/registry.js";
import type { DeliveryOptions } from "../core/delivery.js";
import type { CreateOptions,WriteOptions,MigrationOptions } from "../index.js";
import type { Action,Options } from "../core/lifecycle.js";
import type { CompleteOptions } from "./complete.js";
import type { StageFiles } from "../core/diagnostics.js";
import type { Data } from "../schemas/registry.js";

export type ActorOptions = {actor?:string; evidence?:DeliveryOptions|string};
type Query = ActorOptions & {plan:string};
type Mutation = Query & {actor:string;operationId:string;revision?:string};
type Stage = Mutation & {stage:string;assignmentVersion:number};
type Edit = Mutation & WriteOptions & {stage?:string;assignmentVersion?:number};
type Migration = Mutation & {revision:string;composition:Data;stageFiles?:StageFiles};
export interface Selection {
  id?:string; next:string|null; status?:Decision["status"]; reasons?:string[];
  revision?:string; eligibilityDigest?:string; scope?:string; version?:number;
}
export interface ManagedAssignment {
  plan:string;stage:string;actor:string;assignmentVersion:number;files:string[];localRevision:string;
  basis:number;stale:boolean;branch:string;head:string;target:{ref:string;sha:string};
}
export type ManagedResult = Decision & Partial<Omit<Outcome,"status"|"reasons">> & {
  version?:number;scope?:string;operationId?:string;assignmentVersion?:number;localRevision?:string;
  id?:string;path?:string;digest?:string;previewDigest?:string;
};
export interface ManagedApi {
  enroll(input:{actor:string;mode:"verified"|"declared";project?:string;operationId?:string;dryRun?:boolean;digest?:string}):Promise<ManagedResult>;
  available(input:Query):Promise<ManagedResult & Selection & {remaining?:number;stages?:(Decision & {stage:string})[]}>;
  assignments(input:Partial<Query>):Promise<ManagedResult & {assignments?:ManagedAssignment[]}>;
  publishBasis(input:Mutation & {revision:string}):Promise<ManagedResult>;
  claim(input:Mutation & {stage:string;assignmentVersion?:number}):Promise<ManagedResult>;
  handoff(input:Stage & {to:string}):Promise<ManagedResult>;
  release(input:Stage & {reason?:string}):Promise<ManagedResult>;
  migrate(input:Mutation & MigrationOptions):Promise<ManagedResult>;
  write(input:Edit):Promise<ManagedResult>;
  recover(input:Mutation):Promise<ManagedResult>;
  transition(input:Mutation & Options & {action:Exclude<Action,"complete">}):Promise<ManagedResult>;
  complete(input:Mutation & CompleteOptions):Promise<ManagedResult>;
  createComposed(input:Omit<Mutation,"plan"> & CreateOptions):Promise<ManagedResult>;
  previewComposition(input:Omit<Migration,"operationId">):Promise<ManagedResult>;
  applyComposition(input:Migration & {digest:string}):Promise<ManagedResult>;
}
