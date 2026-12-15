import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createPlanStage } from "../../dist/index.js";
import { planningAccess, planningCliCapabilities } from "../../dist/application/planning-access.mjs";
import { resolveProject } from "../../dist/config/resolve.js";
import { createPlanStage as repository } from "../../dist/storage/repository.mjs";
import { coordination } from "./coordination.mjs";
import { temp } from "./packed.mjs";
import { ready } from "./managed.mjs";
import { sections } from "./sections.mjs";

const page = data => ({data,nextCursor:null});
export function mockDesktop(root) {
  return {
    calls: [], thread: randomUUID(), cwd:root, submissions:[], history:[], messages:[],
    capabilities:{profileHash:"b".repeat(64),permissions:"desktop-current",canOpen:true,canDiscuss:true,
      canImplement:true,canPlan:true,reasons:[]},
    async probe() { return {...this.capabilities}; },
    async read(id) { return {id,cwd:this.cwd,status:{type:"idle"}}; },
    async create() { this.calls.push("create"); return this.read(this.thread); },
    async open() { this.calls.push("open"); },
    async confirmIntent() { return true; },
    async enqueue(_,clientUserMessageId,text) {
      this.calls.push("enqueue");
      this.text=text;
      this.message={id:randomUUID(),clientUserMessageId};
      this.submissions.push(this.message);
      return {queueId:this.message.id};
    },
    async queue() { return page(this.submissions); },
    async turns() { return page(this.history); },
    async items(_,turnId) { return page(this.messages.filter(entry=>entry.turnId===turnId)); },
    match(status="inProgress") {
      const id=randomUUID(), {clientUserMessageId:clientId}=this.message;
      this.history.unshift({id,status,completedAt:status==="completed"?Date.now():null});
      this.messages.push({turnId:id,item:{type:"userMessage",clientId}});
      this.submissions=[];
      return id;
    },
  };
}

export function planningBase(root,options={}) {
  const {config,profile,configRevision,portable}=resolveProject(root,options.config,options.trusted);
  const api=createPlanStage({root,...options});
  let storage;
  repository({root,config,configRevision,portable,hooks:options.hooks??{},onStorage:s=>storage=s,
    document:{profile,parse:api.parse,resolveDocument:api.resolveDocument}});
  const base={root:storage.root,api,storage,check:storage.checkRules,settings:config,
    trusted:options.trusted??{},provider:options.provider,verifyChecks:options.hooks?.verifyChecks,
    adapter:options.registry,desktop:options.desktop};
  return {api,base,access:prior=>planningAccess(base,api,prior)};
}

export async function planningFixture({external=false,registry,root,...options}={}) {
  const f=root ? {root,registry} : await coordination({external,registry,...options});
  const desktop=options.desktop??mockDesktop(f.root);
  const settings={...options,desktop,registry:external||registry?f.registry:undefined};
  const context=planningBase(f.root,settings);
  const dir=join(temp,"planning-bin");
  mkdirSync(dir,{recursive:true});
  if (!process.env.PATH.split(delimiter).includes(dir)) process.env.PATH=dir+delimiter+process.env.PATH;
  desktop.planningCommand=desktop.checkCommand="planning-"+randomUUID();
  const executable=join(dir,desktop.planningCommand);
  const wrapper=source=>writeFileSync(executable,"#!/usr/bin/env node\n"+source,{mode:0o700});
  wrapper(`if (process.argv.slice(2).join(" ")!=="planning capabilities --json" ||
      process.cwd()!==${JSON.stringify(context.base.root)} || process.env.PLANSTAGE_UI_TOKEN) process.exit(1);
    process.stdout.write(require("node:fs").readFileSync(__filename+".json"));`);
  const respond=answer=>writeFileSync(executable+".json",JSON.stringify(answer));
  const refreshCli=async()=> {
    const result=ready(await planningCliCapabilities(context.base));
    respond(result);
    return result;
  };
  const cli=await refreshCli();
  const candidate={name:"Таймер",slug:"timer",issue:"TEST-1",base:"main",sections:sections(1),composition:{schema:"strict"}};
  const brief={language:"ru",constraints:{version:1,issue:candidate.issue},description:"Обновить таймер",materials:[]};
  return {...f,...context,m:context.api.managed,options:settings,desktop,brief,candidate,cli,refreshCli,respond,wrapper,executable};
}
