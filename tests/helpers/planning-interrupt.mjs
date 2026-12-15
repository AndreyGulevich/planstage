// Этот файл запускается только в отдельном процессе на временном проекте.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createPlanStage } from "../../dist/index.js";
import { planningJournal } from "../../dist/storage/planning-journal.mjs";
import { MemoryRegistry } from "./registry.mjs";

const {root,requestId,input,desktop,point="afterCleanup",snapshot} = JSON.parse(fs.readFileSync(0,"utf8"));
const page = data=>({data,nextCursor:null});
const registry=snapshot && new MemoryRegistry();
const api = createPlanStage({root,registry,desktop:{
  ...desktop,
  async probe() { return this.capabilities; },
  async read(id) { return {id,cwd:root}; },
  async queue() { return page([]); },
  async turns() { return page(this.history); },
  async items() { return page(this.messages); },
}});
const dir=join(fs.realpathSync(root),".git"), journal=join(dir,"agent-plan-create.json");
const row=()=>planningJournal(root).read().rows.find(r=>r.requestId===requestId);
if (registry) {
  registry.snapshots.set("repo",snapshot);
  const applied=[], read=registry.read.bind(registry), apply=registry.apply.bind(registry);
  const switchActor=()=>api.workspace.selectActor(row().actorSource==="selected"?"bob":row().actor);
  let reads=0;
  registry.read=async project=>{
    const snap=await read(project);
    // Второе чтение выполняет checkedRegistry.apply перед закрытием.
    if (point==="beforeClose" && fs.existsSync(journal) && ++reads===2) await switchActor();
    return snap;
  };
  registry.apply=async op=>{
    applied.push(op.kind);
    const response=await apply(op);
    if (point==="afterClose" && op.kind==="builderCreate") await switchActor();
    return response;
  };
  const result=await api.planning.create(requestId,input);
  process.stdout.write(JSON.stringify({result,applied,snapshot:registry.snapshot("repo")}));
} else {
  const {unlinkSync,openSync,mkdirSync}=fs;
  fs.mkdirSync=function(path,...args) {
    if (point==="beforeIntent" && String(path).startsWith(join(dir,"planstage/operation-"))) process.exit(77);
    return mkdirSync(path,...args);
  };
  fs.openSync=function(path,...args) {
    if (point==="beforeLock" && path===join(dir,"agent-plan.lock") && row().phase==="writing") process.exit(77);
    return openSync(path,...args);
  };
  fs.unlinkSync=function(path) {
    unlinkSync(path);
    // Завершена замена строки planning с отметкой, вызова адаптера ещё не было.
    if (point==="beforeApply" && String(path).startsWith(join(dir,"planstage-planning/.lock-")) &&
        row().attempt?.registration) process.exit(77);
    if (point==="afterLink" && String(path).startsWith(join(dir,"planstage-codex/.lock-"))) process.exit(77);
    if (point==="afterCleanup" && path===journal) process.exit(77);
  };
  syncBuiltinESMExports();
  throw Error(JSON.stringify(await api.planning.create(requestId,input)));
}
