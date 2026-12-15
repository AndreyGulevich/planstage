import type {Migration,MigrationOptions} from "./legacy/index.mjs";
import type {createExtensions} from "./extensions.mjs";

type Fields = Record<string, unknown>;
type AsyncValue<T> = T | Promise<T>;
export type CoreStatus = "READY" | "BLOCKED" | "UNKNOWN";
export type CoreAction = "propose" | "create" | "activate" | "revise" | "layout" | "begin" | "finish" |
  "block" | "resume" | "claim" | "release" | "assign" | "review" | "verify" | "deliver" | "accept" |
  "complete" | "archive" | "restore" | "cancel" | "reopen" | "retire" | "revert" | "transfer" | "sync" |
  "supersede" | "follow-up";

export interface CoreActor extends Fields {
  id: string;
  source?: "local" | "github" | "gitlab" | "external";
  kind?: "agent" | "user" | "human";
  actions?: string[];
  principal?: string;
  server?: string;
  project?: string;
  workspace?: string;
  authorized?: boolean;
  independent?: boolean;
  expiresAt?: string;
  revoked?: boolean;
}
export interface CoreUnit extends Fields {
  id: string;
  title: string;
  kind: "group" | "stage" | "task";
  criterion: string;
  parent?: string;
  dependsOn?: (string | {id: string; condition: string})[];
  paths?: string[];
  blocked?: boolean;
  progress: "pending" | "in_progress" | "partial" | "done";
}
export interface CorePlan extends Fields {
  version: 5;
  id: string;
  project: string;
  generation: number;
  title: string;
  goal: string;
  layout: "file" | "directory";
  status: "draft" | "active" | "blocked" | "completed" | "cancelled" | "archived";
  schema: string;
  workflow: string;
  type: string;
  units: CoreUnit[];
  checks: Fields[];
  requirements: Fields[];
  documents: Record<string, string | (Fields & {text: string})>;
}
export interface CoreRead {
  action?: "list" | "status" | "catalog" | "context" | "next" | "explore" | "history" | "evaluate" |
    "checks" | "continue" | "receipt";
  id?: string;
  generation?: number;
  unit?: string;
  operation?: CoreAction;
  mode?: "minimal" | "focused" | "stage" | "full" | "adaptive";
  query?: string;
}
export interface CoreChange extends Fields {
  action: CoreAction;
  operationId?: string;
  id?: string;
  title?: string;
  goal?: string;
  unit?: string;
  reason?: string;
  reference?: string;
  layout?: CorePlan["layout"];
  tasks?: (string | (Partial<CoreUnit> & {title: string}))[];
  units?: (Partial<CoreUnit> & {title: string})[];
  documents?: CorePlan["documents"];
  checks?: Fields[];
  requirements?: Fields[];
  change?: Fields;
  decision?: "approved" | "rejected";
  actor?: never;
  facts?: never;
  policy?: never;
  project?: never;
  provider?: never;
}
export interface CoreResult extends Fields {
  version: 1;
  status: CoreStatus;
  reasons: {code: string; message: string; target?: string}[];
  operationId?: string;
  digest?: string;
  id?: string;
  plan?: CorePlan;
  revisions?: {intent: string; progress: string; files: string};
  changes?: {path: string; before: string | null; after: string | null}[];
  eligible?: {id: string; title: string; status: CoreStatus; reasons: CoreResult["reasons"]}[];
  receipt?: Fields;
}
export interface CoreOptions {
  root: string;
  project?: string;
  policy?: Fields;
  actor?: CoreActor;
  identify?: (scope: Fields) => AsyncValue<CoreActor>;
  observe?: (scope: Fields & {plan: CorePlan; actor: CoreActor}) => AsyncValue<Fields>;
  extensions?: ReturnType<typeof createExtensions>;
  runners?: Record<string, {version: string; files?: string[]; environment?: unknown; ttl?: number;
    resources?: string[]; fresh?: boolean; run: (input: Fields) => AsyncValue<Fields>}>;
  analysis?: Fields;
  sources?: Record<string, Fields>;
  requirementClients?: Record<string, object>;
  registry?: {read: () => AsyncValue<Fields>; apply: (request: Fields) => AsyncValue<Fields>};
  workspace?: (input: {plan: CorePlan; actor: CoreActor}) => AsyncValue<Fields>;
  resolveOutcome?: (operationId: string) => AsyncValue<Fields>;
  resolveAssignee?: (request: {id: string; project: string; unit: string; operationId: string}) => AsyncValue<CoreActor>;
  commitTransfer?: (request: Fields) => AsyncValue<Fields>;
  migration?: Omit<MigrationOptions, "root" | "project" | "actor">;
  legacyAdmission?: (scope: Fields) => AsyncValue<Fields>;
}
export interface PlanStageCore {
  read(input?: CoreRead): Promise<CoreResult>;
  preview(input: CoreChange): Promise<CoreResult>;
  apply(input: CoreChange & {operationId: string; digest: string}): Promise<CoreResult>;
  recover(input: {operationId: string; digest?: string; mode?: "finish" | "rollback"}): Promise<CoreResult>;
  tools(input: Fields & {tool: "clients" | "extensions" | "migrate"; mode: string}): Promise<CoreResult>;
  migration: Migration;
  extensions?: CoreOptions["extensions"];
}
