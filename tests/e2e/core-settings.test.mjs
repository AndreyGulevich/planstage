import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {mkdirSync,writeFileSync,readFileSync} from "node:fs";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";

const {resolveSettings,measureSize}=await installedModule("kernel/settings");
const {readProjectConfig,readStageGraph}=await installedModule("kernel/project");
const {initializeProjectConfig}=await installedModule("application/core-setup");
const {sha256}=await installedModule("kernel/hash");
const project={version:4,project:"shop"};
const ready=result=>{assert.equal(result.status,"READY",JSON.stringify(result.reasons)); return result.value};
const blocked=(result,code)=>{
  assert.equal(result.status,"BLOCKED");
  if(code) assert.equal(result.reasons[0].code,code);
};
const resolve=(defaults,settings)=>resolveSettings({...project,defaults},undefined,{settings});
const stage={strategy:"stage",target:"main",provider:"git"};
const hard=limit=>({mode:"hard",limit});
const rule={sources:["user"],required:true};
const check={id:"test",type:"unit"};

test("N06 N09 defaults are frozen in drafts, changes replace atomic rules and lists",()=>{
  const base=ready(resolve({},{}));
  const {execution,checks,delivery,acceptance}=base.settings;
  assert.deepEqual([base.type,execution.dependency,checks.policy,delivery.strategy,acceptance.mode],
    ["feature","done","explicit","none","none"]);
  const defaults={type:"bugfix",execution:{size:{task:hard(500)}},checks:{exactBuild:true},
    review:{plan:{...rule,quorum:2}},delivery:stage,acceptance:{mode:"manual",require:["checks"]},
    complete:{enabled:true,require:["checks"]}};
  const draft=ready(resolve(defaults,{execution:{dependency:"delivered"},review:{plan:rule},checks:{exactBuild:false},
    acceptance:{require:[]},complete:{enabled:false}}));
  assert.equal(draft.sources["settings.execution.size.task.limit"],"defaults");
  assert.equal(draft.sources["settings.execution.dependency"],"author");
  assert.deepEqual(draft.settings.review.plan,rule);
  assert.equal(draft.settings.execution.size.task.limit,500);
  assert.equal(draft.settings.checks.exactBuild,false);
  assert.deepEqual(draft.settings.acceptance.require,[]);
  assert.equal(draft.settings.complete.enabled,false);
  defaults.acceptance.mode="automatic";
  const effective=ready(resolveSettings({...project,defaults},draft.graph,{}));
  assert.equal(effective.settings.acceptance.mode,"manual");
  assert.equal(effective.type,"bugfix");
  assert.equal(ready(resolve(defaults,{})).settings.acceptance.mode,"automatic");
  const reset=ready(resolve({...defaults,acceptance:{mode:"combined",approvals:[{sources:["user"]}]}},
    {acceptance:{mode:"manual"},delivery:{strategy:"none"},execution:{size:{task:hard(0)}}}));
  assert.deepEqual(reset.settings.delivery,{strategy:"none"});
  assert.deepEqual(reset.settings.acceptance,{mode:"manual"});
  assert.equal(reset.settings.execution.size.task.limit,0);
});

test("N02 N08 project and client obligations are cumulative even with false, off or []",()=>{
  const constraints={allowedTypes:["feature"],execution:{size:{task:hard(500)}},review:{plan:rule},
    checks:{rules:[{...check,ttl:10,resources:["cpu"]}]},acceptance:{require:["delivery"]},complete:{require:["release"]}};
  const client={allowedTypes:["feature","bugfix"],execution:{size:{task:hard(600)}},
    review:{groups:[{rules:[rule]}],rules:[rule]},complete:{require:["deployment"]}};
  const config={...project,constraints};
  const patch={settings:{execution:{size:{task:{mode:"off"}}},acceptance:{require:[]},delivery:stage,
    complete:{enabled:false,require:[]},review:{plan:{required:false}}},
    checks:[{...check,ttl:0,required:false,resources:["net"]}]};
  const result=ready(resolveSettings(config,undefined,patch,client));
  assert.deepEqual(result.obligations.review.map(r=>r.source),["project","client","plan"]);
  assert.deepEqual(result.obligations.complete,["release","deployment"]);
  assert.deepEqual(result.obligations.acceptance,["delivery"]);
  const [merged]=result.obligations.checks;
  assert.equal(merged.required,true);
  assert.equal(merged.ttl,0);
  assert.deepEqual(merged.resources.sort(),["cpu","net"]);
  ready(measureSize(result,"task",500));
  blocked(measureSize(result,"task",501),"SIZE_LIMIT");
  assert.equal(measureSize(result,"task").status,"UNKNOWN");
  const strict=ready(resolveSettings(config,result.graph,{settings:{execution:{size:{task:hard(300)}}}}));
  blocked(measureSize(strict,"task",301));
  blocked(resolveSettings(project,result.graph,{}, {allowedTypes:["research"]}));
  blocked(resolveSettings(config,result.graph,{type:"bugfix"}));
  blocked(resolveSettings(config,result.graph,{checks:[{...check,type:"manual"}]}),"CHECK_CONFLICT");
  const conflict=resolveSettings(config,result.graph,{settings:{delivery:{strategy:"none"}}});
  blocked(conflict);
  assert.match(conflict.reasons[0].message,/constraints.acceptance.require.*settings.delivery.strategy/);
});

test("N21 N23 N24 route reset only in requests, direct and intermediate routes",()=>{
  const epic={epic:"feature/x",stageTarget:"feature/x",epicMerge:"mr",integrationRequired:true};
  const direct={...stage,targets:[{id:"stable",required:true}],workflow:{requireSuccessfulCI:true},jobs:["test"]};
  const delivery={...direct,...epic};
  const saved=ready(resolve({delivery},{delivery:{target:"main"}})).graph;
  assert.deepEqual(saved.settings.delivery,delivery);
  const reset={delivery:{epic:null}};
  assert.deepEqual(ready(resolve({delivery},reset)).settings.delivery,direct);
  const graph=ready(resolveSettings(project,saved,{settings:reset})).graph;
  assert.deepEqual(graph.settings.delivery,direct);
  assert.deepEqual(ready(resolveSettings(project,graph,{settings:{delivery:epic}})).settings.delivery,delivery);
  blocked(resolve(reset,{}));
  blocked(resolveSettings(project,{...saved,settings:reset},{}));
  for(const key of ["stageTarget","epicMerge","integrationRequired"])
    blocked(resolve({delivery},{delivery:{epic:null,[key]:epic[key]}}));
  blocked(resolve({delivery},{delivery:{targets:[{id:"refs/heads/main",required:true}]}}));
  blocked(resolve({delivery},{delivery:{integrationRequired:false}}));
  blocked(resolve({delivery},{delivery:{epicMerge:"none",integrationRequired:true}}));
  const {epicMerge,...missing}=delivery;
  blocked(resolve({delivery:{...missing,integrationRequired:false}},{}));
});

test("N02 N17 N26 closed project and graph fields, dependencies and duplicate IDs",()=>{
  const delta={id:"D",area:"catalog",operation:"ADDED",rule:"R",name:"Query",sync:"done"};
  for(const [result,path] of [
    [resolveSettings({...project,constraints:{allowedSchemas:[]}}),"project.constraints.allowedSchemas"],
    [resolveSettings({...project,sync:"done"}),"project.sync"],
    [resolve({},{sync:"done"}),"request.settings.sync"],
    [resolveSettings(project,undefined,{requirements:[delta]}),"request.requirements[0].sync"]]) {
    blocked(result,"INVALID_SETTINGS");
    assert.equal(result.reasons[0].message,path);
  }
  for(const extra of [{permissions:{}},{workflow:"x"},{sync:"done"},{allowedSchemas:[]},{constraints:{allowedSchemas:[]}},
    {defaults:{preset:"x"}},{defaults:{schema:"x"}},{defaults:{execution:{dependency:"merged"}}},
    {coordination:{mode:"off"}},{coordination:{registry:"local",limit:0}},{constraints:{execution:{size:{task:{mode:"off"}}}}}])
    blocked(resolveSettings({...project,...extra},undefined,{}));
  for(const settings of [{coordination:{}},{checks:{rules:[]}},{sync:"done"},{acceptance:{mode:"combined"}},
    {execution:{dependency:"merged"}},{delivery:{strategy:"plan"}},{complete:{require:["sync"]}}])
    blocked(resolve({},settings));
  const unit={id:"T",kind:"task",criterion:"test"};
  for(const patch of [{checks:[check,check]},{units:[unit,unit]},{units:[{...unit,dependsOn:[{id:"T",condition:"merged"}]}]},
    {requirements:[{id:"q",sync:true}]},{settings:null},{permissions:{}}]) blocked(resolveSettings(project,undefined,patch));
});

test("N33 explicit setup and strict YAML reads require trusted binding and confirmed bytes",async t=>{
  const {root,put,id}=temporaryProject(t);
  const path=join(root,".planstage/core.yaml");
  ready(await initializeProjectConfig(root,project));
  const raw=readFileSync(path,"utf8");
  const expected={project:"shop",root,store:root,id,fingerprint:"a".repeat(64),projectHash:sha256(raw)};
  ready(readProjectConfig(root,expected));
  blocked(readProjectConfig(root,{...expected,project:"other"}));
  blocked(readProjectConfig(root,{...expected,projectHash:"b".repeat(64)}));
  for(const content of ["version: 3\nproject: shop\n",raw+"project: shop\n",raw+"defaults: {workflow: old}\n"]){
    writeFileSync(path,content);
    blocked(readProjectConfig(root,{...expected,projectHash:sha256(content)}));
    const conflict=await initializeProjectConfig(root,project);
    blocked(conflict);
    assert.ok(conflict.reasons[0].message.includes(".planstage/core.yaml"));
    assert.equal(readFileSync(path,"utf8"),content);
  }
  writeFileSync(path,raw);
  const graph=ready(resolve({},{})).graph;
  for(const data of [{...graph,version:5},{...graph,workflow:"old"},graph]){
    const text=JSON.stringify(data);
    put("stages.yaml",text);
    const binding={...expected,changeDir:join(root,"openspec/changes",id)};
    const proof={...expected,graphHash:sha256(text)};
    const loaded=readStageGraph(binding,proof);
    if(data===graph) ready(loaded); else blocked(loaded);
    blocked(readStageGraph(binding,{...proof,project:"other"}));
    blocked(readStageGraph(binding,{...proof,id:"other"}));
    blocked(readStageGraph(binding,{...proof,fingerprint:"f".repeat(64)}));
  }
});

test("declarations load from guarded YAML, require checks, reject cycles, missing and duplicate definitions",t=>{
  const {root}=temporaryProject(t);
  const raw="version: 4\nproject: shop\ndeclarations: {checks: [checks/test.yaml], rules: [rules/all.yaml]}\n";
  for(const dir of ["checks","rules"]) mkdirSync(join(root,".planstage",dir),{recursive:true});
  writeFileSync(join(root,".planstage/core.yaml"),raw);
  writeFileSync(join(root,".planstage/checks/test.yaml"),"version: 1\nid: test\ntype: unit\n");
  const files=()=>Object.fromEntries([".planstage/checks/test.yaml",".planstage/rules/all.yaml"].map(file=>[file,sha256(readFileSync(join(root,file)))]));
  const load=()=>readProjectConfig(root,{root,store:root,project:"shop",projectHash:sha256(raw),files:files()});
  for(const name of ["all","missing","test"]){
    writeFileSync(join(root,".planstage/rules/all.yaml"),"version: 1\nid: all\nchecks: ["+name+"]\n");
    if(name==="test"){
      const config=ready(load());
      const proof={root,store:root,project:"shop",projectHash:sha256(raw),files:files()};
      writeFileSync(join(root,".planstage/checks/test.yaml"),"version: 1\nid: test\ntype: manual\n");
      blocked(readProjectConfig(root,proof),"DECLARATION_CHANGED");
      assert.equal(ready(resolveSettings(config,undefined,{checks:[{...check,required:false}]})).obligations.checks[0].required,true);
    }else blocked(load(),name==="all"?"DECLARATION_CYCLE":"DECLARATION_DEPENDENCY");
  }
  writeFileSync(join(root,".planstage/checks/test.yaml"),"version: 1\nid: test\ntype: unit\ntype: manual\n");
  blocked(load());
});

test("strict and explicit check policies, review groups, warning and custom limits",()=>{
  const settings={execution:{size:{task:{mode:"warn",limit:0},stage:{mode:"custom"}}},
    review:{groups:[{minimum:1,rules:[rule]}]}};
  const patch={checks:[{...check,scenarios:[{delta:"D",scenario:"reset"}],required:false}],settings};
  const initial=ready(resolveSettings({...project,coordination:{registry:"shared"}},undefined,patch));
  assert.deepEqual(initial.coordination,{registry:"shared",exclusivity:"task",leaseSeconds:1800});
  assert.equal(initial.obligations.checks[0].required,false);
  assert.deepEqual(ready(measureSize(initial,"task",1)).warnings,["SIZE_LIMIT"]);
  assert.deepEqual(ready(measureSize(initial,"task")).warnings,["SIZE_UNKNOWN"]);
  assert.equal(measureSize(initial,"stage").status,"UNKNOWN");
  blocked(measureSize(initial,"stage",0,false));
  const next=ready(resolveSettings(project,initial.graph,{settings:{review:{groups:[]},checks:{policy:"strict"}}}));
  assert.deepEqual(next.settings.review.groups,[]);
  assert.equal(next.obligations.checks[0].required,true);
  assert.deepEqual(next.obligations.checks[0].scenarios,patch.checks[0].scenarios);
});

test("setup preview is read-only and stale confirmations fail before creating files",async t=>{
  const {root}=temporaryProject(t);
  const {revision}=ready(await initializeProjectConfig(root,project,{dryRun:true}));
  blocked(await initializeProjectConfig(root,{...project,language:"ru"},{revision}));
  ready(await initializeProjectConfig(root,project,{revision}));
  const expected={root,store:root,project:"shop",projectHash:sha256(readFileSync(join(root,".planstage/core.yaml")))};
  blocked(readProjectConfig(root,{...expected,store:join(root,"openspec")}));
  assert.equal(readProjectConfig(root,{}).status,"UNKNOWN");
});

test("acceptance.scope replaces scalar defaults and saved scope with an object",()=>{
  const config={...project,defaults:{acceptance:{mode:"manual",scope:"plan"}}};
  const units=[{id:"T-01",kind:"task",criterion:"test"}];
  const saved=ready(resolveSettings(config,undefined,{units})).graph;
  const scope={kind:"task",id:"T-01"};
  for(const graph of [undefined,saved]){
    const result=ready(resolveSettings(config,graph,{units,settings:{acceptance:{scope}}}));
    assert.deepEqual(result.settings.acceptance,{mode:"manual",scope});
    assert.equal(result.sources["settings.acceptance.scope"],undefined);
    assert.equal(result.sources["settings.acceptance.scope.kind"],"author");
    assert.equal(result.sources["settings.acceptance.scope.id"],"author");
  }
  assert.equal(saved.settings.acceptance.scope,"plan");
});

test("missing absence check preserves UNKNOWN and its reason",()=>{
  const requirement={id:"D-01",operation:"REMOVED",area:"api",name:"API",rule:"api",absenceCheck:"missing"};
  const result=resolveSettings(project,undefined,{requirements:[requirement]});
  assert.deepEqual(result,{status:"UNKNOWN",reasons:[{code:"COVERAGE_UNKNOWN",message:"COVERAGE_UNKNOWN"}]});
});

test("incompatible check definitions preserve BLOCKED and CHECK_CONFLICT",()=>{
  const config={...project,constraints:{checks:{rules:[check]}}};
  const result=resolveSettings(config,undefined,{checks:[{...check,type:"manual"}]});
  assert.deepEqual(result,{status:"BLOCKED",reasons:[{code:"CHECK_CONFLICT",message:"CHECK_CONFLICT"}]});
});

test("N06 N10 общий отпечаток включает обязательные правила и привязку, исключает язык и defaults",async()=>{
  const {policyProof}=await installedModule("application/core-change-files");
  const options={projectBinding:{project:"shop",files:{".planstage/checks/a.yaml":"a".repeat(64)}}};
  const proof=policyProof(options,project);
  assert.equal(policyProof(options,{...project,language:"ru",defaults:{type:"research"}}),proof);
  for(const patch of [{coordination:{registry:"shared"}},{constraints:{allowedTypes:["migration"]}},
    {extensions:{required:["review"]}},{trustedPolicy:"v1"}]) assert.notEqual(policyProof(options,{...project,...patch}),proof);
  for(const opt of [{openSpec:{store:{id:"team"}}},{projectBinding:{project:"shop",files:{}}},
    {policy:{constraints:{allowedTypes:["research"]}}}]) assert.notEqual(policyProof({...options,...opt},project),proof);
});

test("R06 R08 R10 новый YAML исключает permissions, настройки плана и прежние режимы резервов",t=>{
  const {root,put,id,changeDir}=temporaryProject(t);
  const path=join(root,".planstage/core.yaml");
  mkdirSync(join(root,".planstage"));
  const expected={project:"shop",root,store:root,id,fingerprint:"a".repeat(64)};
  const read=(extra,registry="local")=>{
    const text="version: 4\nproject: shop\ncoordination:\n  registry: "+registry+"\n"+extra;
    writeFileSync(path,text);
    return readProjectConfig(root,{...expected,projectHash:sha256(text)});
  };
  for(const registry of ["none","external","other"]) blocked(read("",registry));
  for(const registry of ["local","shared"])
    for(const mode of ["task","stage","files"]) ready(read("  exclusivity: "+mode+"\n",registry));
  for(const field of ["permissions: {}","  mode: single-owner","  identity: local","  delegation: {}",
    "  exclusivity: none","  exclusivity: advisory","  exclusivity: other"]) blocked(read(field+"\n"));
  ready(read(""));
  expected.projectHash=sha256(readFileSync(path));
  const unit={id:"T",kind:"task",criterion:"test"};
  const graph=ready(resolveSettings(project,undefined,{units:[unit]})).graph;
  const load=changes=>{
    const text=JSON.stringify({...graph,...changes});
    put("stages.yaml",text);
    return readStageGraph({...expected,changeDir},{...expected,graphHash:sha256(text)});
  };
  ready(load({}));
  for(const patch of [{permissions:{}},{units:[{...unit,permissions:{}}]},{coordination:null},
    {settings:{...graph.settings,coordination:{registry:"none"}}}]) blocked(load(patch));
});

test("F2 область соответствует графу",async()=>{
  const {acceptanceScope}=await installedModule("kernel/decision/common");
  const task={kind:"task",id:"T-01"};
  const graph={units:[{kind:"stage",id:"S-1",criterion:"OK"},{...task,criterion:"OK"}],
    requirements:[{id:"D1",area:"api",name:"Query",rule:"query",operation:"ADDED"}]};
  const checkScope=scope=>resolveSettings(project,undefined,{...graph,settings:{acceptance:{mode:"manual",scope}}});
  for(const scope of [task,{kind:"requirement",id:"D1"},{kind:"plan",id:"plan"},
    "task","stage","group","requirement","plan"]) ready(checkScope(scope));
  for(const scope of [{kind:"task",id:"missing"},{kind:"bogus",id:"S-1"},{kind:"task",id:"S-1"},
    {kind:"requirement",id:"T-01"}]){
    const result=checkScope(scope);
    blocked(result,"INVALID_SETTINGS");
    assert.equal(result.reasons[0].message,"settings.acceptance.scope");
  }
  // retired существует в истории решений, в stages.yaml задача выводится удалением.
  assert.equal(acceptanceScope({units:[{...task,retired:true}]},task),undefined);
  const retired=resolveSettings(project,ready(checkScope(task)).graph,{units:graph.units.slice(0,1)});
  blocked(retired,"INVALID_SETTINGS");
  assert.equal(retired.reasons[0].message,"settings.acceptance.scope");
});
