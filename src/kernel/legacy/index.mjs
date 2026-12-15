import { realpathSync, mkdirSync } from "node:fs";
import { hash, opId } from "../../application/enroll.mjs";
import { stat } from "../../config/roots.mjs";
import { render, load } from "../document.mjs";
import { collect } from "./inventory.mjs";
import { attempt, isolate, ready, requireThat } from "./decisions.mjs";
import { backup, backupPath, locked, publish, readJournal, verifyModel, verifyPaths, workHistory } from "./journal.mjs";

export { migrationState } from "./journal.mjs";
export { createRegistryReturn } from "./registry.mjs";

/**
 * @typedef {Record<string,unknown>} Fields
 * @typedef {{status:"READY"|"BLOCKED"|"UNKNOWN",reasons:{code:string,message:string,path?:string}[],
 *   version:1,project?:string,operationId?:string,digest?:string,backup?:string,ids?:string[],targets?:string[],
 *   inventory?:Fields,plans?:Fields[],remove?:string[],rolledBack?:boolean,restrictions?:string[]}} MigrationDecision
 * @typedef {{operationId:string,digest?:string}} JournalRequest
 * @typedef {{root:string,project?:string,actor?:Fields,trusted?:Fields,
 *   registry?:import("../../core/registry.js").Registry,provider?:import("../../index.js").PlanStageOptions["provider"],
 *   render?:(plan:Fields)=>Record<string,string>,load?:(root:string,id:string)=>{plan:Fields}|null,
 *   exclusive?:boolean|((request:Fields)=>boolean|Promise<boolean>),
 *   verifyOwner?:(proof:Fields)=>Promise<{status:"READY"|"BLOCKED"|"UNKNOWN",digest?:string}>}} MigrationOptions
 * @typedef {{inspect:(input?:Fields)=>Promise<MigrationDecision>,preview:(input?:Fields)=>Promise<MigrationDecision>,
 *   apply:(input:{operationId:string,digest:string})=>Promise<MigrationDecision>,
 *   verify:(input:JournalRequest)=>Promise<MigrationDecision>,rollback:(input:JournalRequest)=>Promise<MigrationDecision>}} Migration
 */

function report(data) {
  const {project,inventory,plans,outputs} = data;
  const reasons = inventory.issues;
  const status = reasons.some(r=>r.status==="BLOCKED")?"BLOCKED":reasons.length?"UNKNOWN":"READY";
  return {version:1,project,inventory,plans,targets:Object.keys(outputs),status,reasons};
}

/** @param {MigrationOptions} options @returns {Migration} */
export function createMigration(options) {
  const context = {render,load,...options,root:realpathSync(options.root)};
  const {root,exclusive} = context;
  const actor = hash(options.actor??null);
  const collectView = async (preview=true)=>{
    const data = await collect(context,preview);
    const view = report(data);
    const work = workHistory(root);
    const digest = hash({migration:1,root,actor,work,view,outputs:data.outputs});
    const source = {files:data.files,snapshot:data.snapshot,binding:data.binding,inventory:data.inventory};
    return {data,digest,source,work,view};
  };
  function same(row,input) {
    requireThat(row && row.operationId===input.operationId && row.actor===actor,"OPERATION_CONFLICT");
  }
  async function check(row) {
    const value = await collectView();
    if (value.view.status!=="READY") return value;
    requireThat(value.digest===row.digest && value.work===row.workHistory,"MIGRATION_SOURCE_CHANGED");
    backup(root,row,value.source);
    return value;
  }
  const applied = row=>ready({version:1,operationId:row.operationId,project:row.project,
    ids:row.ids,digest:row.digest,backup:backupPath(root,row.operationId)});
  function empty(data) {
    verifyPaths(root,data.outputs,"absent");
    for (const plan of data.plans) requireThat(!load(root,plan.id),"MIGRATION_TARGET_EXISTS");
  }
  async function apply(input) {
    const {operationId,digest} = input;
    requireThat(opId(operationId) && typeof digest==="string","PREVIEW_REQUIRED");
    await isolate(exclusive,{operationId,action:"apply",project:context.project});
    return locked(root,async ({row,store,guard})=>{
      if (row && row.phase!=="returned") {
        same(row,input);
        requireThat(row.digest===digest && row.phase!=="returning","OPERATION_CONFLICT");
      } else {
        requireThat(!stat(backupPath(root,operationId)),"OPERATION_CONFLICT");
        row = null;
      }
      const {view,data,source,digest:actual,work} = await collectView();
      if (view.status!=="READY") return view;
      requireThat(actual===digest,"STALE_PREVIEW");
      if (!row) {
        empty(data);
        row = {version:1,root,project:data.project,digest,actor,operationId,ids:data.plans.map(p=>p.id),
          workHistory:work,backup:hash(source),phase:"preparing",done:[]};
        store(row);
      }
      backup(root,row,source,row.phase==="preparing");
      if (row.phase==="active") {
        verifyPaths(root,data.outputs,"active");
        verifyModel(root,data,context.load);
        return applied(row);
      }
      if (row.phase==="preparing") {
        empty(data);
        // Сначала проверяем чтение в изоляции. Рабочие пути ещё не затронуты.
        const staging = backupPath(root,operationId)+".candidate";
        requireThat(!stat(staging) || stat(staging).isDirectory(),"INVALID_STAGING");
        mkdirSync(staging,{recursive:true,mode:0o700});
        const staged = {...row,done:[],workHistory:null};
        publish(staging,data,staged,()=>{},guard);
        verifyModel(staging,data,context.load);
        row = {...row,phase:"writing"};
        store(row);
      }
      row = publish(root,data,row,store,guard);
      const verified = await check(row);
      if (verified.view.status!=="READY") return verified.view;
      verifyPaths(root,data.outputs,"active");
      verifyModel(root,data,context.load);
      store({...row,phase:"active"});
      return applied(row);
    });
  }
  async function rollback(input) {
    const {operationId,digest} = input;
    if (digest!==undefined) await isolate(exclusive,{operationId,action:"rollback",project:context.project});
    const work = async ({row,store,guard})=>{
      same(row,input);
      const confirmation = hash({rollback:1,operationId,digest:row.digest,actor,backup:row.backup});
      if (digest!==undefined) requireThat(confirmation===digest,"STALE_PREVIEW");
      if (row.phase==="returned") return ready({operationId,rolledBack:true});
      const {view,data} = await check(row);
      if (view.status!=="READY") return view;
      verifyPaths(root,data.outputs,row.phase==="active"?"active":"partial");
      if (digest===undefined) return ready({operationId,digest:confirmation,remove:view.targets,project:row.project});
      if (row.phase!=="returning") {
        row = {...row,phase:"returning",done:[]};
        store(row);
      }
      row = publish(root,data,row,store,guard,true);
      const verified = await check(row);
      if (verified.view.status!=="READY") return verified.view;
      verifyPaths(root,data.outputs,"absent");
      store({...row,phase:"returned"});
      return ready({operationId,rolledBack:true});
    };
    return digest===undefined?work({row:readJournal(root)}):locked(root,work);
  }
  return {
    inspect:(_input={})=>attempt(async()=> (await collectView(false)).view),
    preview:(_input={})=>attempt(async()=>{
      const {view,data,digest} = await collectView();
      if (view.status!=="READY") return view;
      empty(data);
      return {...view,digest,backup:backupPath(root,"operation-id").replace(/backup-[a-f0-9]+\.json$/,"backup-<sha256(operationId)>.json"),
        restrictions:["EXCLUSIVE_ACCESS_REQUIRED","NO_NEW_WORK_BEFORE_ROLLBACK"]};
    }),
    apply:input=>attempt(()=>apply(input)),
    verify:input=>attempt(async()=>{
      const row = readJournal(root);
      same(row,input);
      requireThat(row.phase==="active","MIGRATION_INCOMPLETE");
      const {view,data} = await check(row);
      if (view.status!=="READY") return view;
      verifyPaths(root,data.outputs,"active");
      verifyModel(root,data,context.load);
      return applied(row);
    }),
    rollback:input=>attempt(()=>rollback(input)),
  };
}
