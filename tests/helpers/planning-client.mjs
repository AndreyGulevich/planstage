#!/usr/bin/env node
// Файл копируется рядом с node_modules временного проекта. У клиента два публичных входа пакета.
import { readFileSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyOperation, emptySnapshot } from "planstage";
import { runCLI } from "./node_modules/planstage/bin/planstage.mjs";
export { createPlanStage, startUI } from "planstage";

const path=fileURLToPath(import.meta.url);

// Последовательные вызовы двух процессов разделяют снимок тестового внешнего источника.
function registry() {
  const file=path+".registry", source="fixture";
  const snapshot=project=>existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : emptySnapshot(project,source+":"+project);
  return {
    protocol:1, supportsV3Snapshot:true, source,
    async read(project) { return snapshot(project); },
    async lookup(project,id) { return snapshot(project).operations[id]??null; },
    async apply(operation) {
      const result=applyOperation(snapshot(operation.project),operation);
      writeFileSync(file,JSON.stringify(result.snapshot));
      return result.outcome;
    },
  };
}

export function options(external) {
  return external ? {
    registry:registry(), trusted:{schema:"strict"}, config:{planDelivery:{allowed:["direct-commit","epic-commit"],epicMerge:["git"]}},
    provider:{type:"gitlab",project:"https://example.invalid/plans",inspect(){throw Error("offline");}},
    hooks:{verifyChecks(){throw Error("offline");}},
  } : {};
}

if (realpathSync(process.argv[1])===path) {
  const state=JSON.parse(readFileSync(path+".json","utf8"));
  const page=data=>({data,nextCursor:null});
  const desktop={
    checkCommand:state.command,planningCommand:state.command,
    async probe() {
      if (process.argv[3]==="capabilities") throw Error("Unexpected probe");
      return state.capabilities;
    },
    async read(id) {
      if (id!==state.thread) throw Error();
      return {id,cwd:process.cwd(),status:{type:"idle"}};
    },
    async turns() {return page(state.history);},
    async items(_,turnId) {return page(state.messages.filter(item=>item.turnId===turnId));},
    async queue() {return page([]);},
    close() {writeFileSync(path+".closed","closed");},
  };
  await runCLI(process.argv.slice(2),{...options(state.external),desktop});
}
