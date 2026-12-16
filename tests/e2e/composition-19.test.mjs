import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coordination,localV2,seedRegistry } from "../helpers/coordination.mjs";
import { createPlanStage } from "../../dist/index.js";
import { sections } from "../helpers/sections.mjs";
import { MemoryRegistry } from "../helpers/registry.mjs";

const json = value => JSON.parse(JSON.stringify(value));

test("Команды и диагностика — локальный цикл CLI совпадает с библиотекой", async () => {
  const {root,run,api,m} = await coordination();
  const help = run(["--help"]).help;
  for (const command of ["operations","available","claim","handoff","release","assignments","recover","publish-basis","migrate-composition"])
    assert.ok(help.includes("planstage "+command),command);
  writeFileSync(join(root,".planstage/registry.js"),'require("node:fs").writeFileSync("executed","")');
  const actor = ["--actor","alice"];
  assert.doesNotMatch(help,/enroll|upgrade-registry/);
  assert.equal(m.enroll,undefined);
  assert.equal(m.upgrade,undefined);
  for (const command of [["enroll","--mode","declared"],["upgrade-registry"]])
    assert.ok(run(command,2).errors.length);
  for (const authority of [{},undefined])
    assert.throws(()=>createPlanStage({root,authority}),/authority/);
  assert.throws(()=>createPlanStage({root,mode:"declared"}),/mode/);
  const data = sections(1);
  const created = run(["create","--schema-version","4","--slug","clock","--issue","TEST-1","--name","Clock","--base","main",
    "--preset","batch","--type","feature","--schema","strict",
    "--sections",JSON.stringify(data),"--stage-files",'{"ST-01":["a.ts"]}']);
  const {id:plan,localRevision:revision} = created;
  assert.equal(created.status,"READY");
  assert.match(created.actor,/^wt-/);
  assert.ok(created.operationId);
  assert.equal(run(["publish-basis",plan,"--revision",revision]).actor,created.actor);
  assert.deepEqual(run(["available",plan,...actor]),json(await m.available({plan,actor:"alice"})));
  assert.deepEqual(run(["next",plan,...actor]),json(await api.next(plan,{actor:"alice"})));
  for (const [name,code] of [["alice",0],["joe",0],[undefined,0]]) {
    const flags=name?["--actor",name]:[];
    const verified=await api.verifiedNext(plan,undefined,{actor:name});
    assert.deepEqual(run(["next",plan,"--verified",...flags],code),json(verified));
    assert.deepEqual(verified,await api.next(plan,{actor:name}));
  }
  assert.equal(run(["next",plan,"--actor","joe"]).status,"READY");
  assert.equal(run(["next",plan]).status,"READY");
  assert.equal(run(["next",plan,...actor,"--actor","joe"],2).errors.length,1);
  const stage = ["--stage","ST-01"];
  assert.equal(run(["recover",plan,...actor],2).errors.length,1);
  const claim = ["claim",plan,...stage,...actor,"--operation-id","start"];
  const owned = run(claim);
  assert.deepEqual(await m.claim({plan,actor:"alice",operationId:"start",stage:"ST-01"}),owned);
  assert.deepEqual(run(["assignments",plan]),await m.assignments({plan}));
  const version = ["--assignment-version",String(owned.assignmentVersion)];
  const handoff = run(["handoff",plan,...stage,...actor,...version,"--to","bob","--operation-id","send"]);
  assert.equal(handoff.assignmentVersion,owned.assignmentVersion+1);
  assert.equal(run(["release",plan,...stage,...actor,...version,"--operation-id","old"],1).status,"BLOCKED");
  run(["release",plan,...stage,"--actor","bob","--assignment-version",String(handoff.assignmentVersion),
    "--operation-id","finish"]);
  assert.deepEqual(run(["assignments",plan]).assignments,[]);
  const second = run(["claim",plan,...stage,...actor,"--operation-id","again"]);
  const write = ["write",plan,"stages",...stage,"--assignment-version",String(second.assignmentVersion),
    "--file","-","--revision",revision];
  const change = api.model(plan).plan.sections.stages.replace("Pending","In progress");
  assert.equal(run([...write,"--actor","bob"],1,change).status,"BLOCKED");
  const edited = run([...write,...actor,"--operation-id","edit"],0,change);
  assert.equal(edited.assignmentVersion,second.assignmentVersion+1);
  assert.deepEqual(run(["recover",plan,"--operation-id","edit"]),edited);
  assert.equal(existsSync(join(root,"executed")),false);
});

test("CLI нового процесса не заменяет внешний реестр локальным при возврате v2",async()=>{
  const {root,run,create} = await localV2();
  const old = run(create);
  const path = join(root,old.path);
  const before = readFileSync(path,"utf8");
  const registry=new MemoryRegistry();
  await seedRegistry(root,registry,{legacy:{[old.id]:{path:old.path,scope:createPlanStage({root}).locate(old.id).scope}}});
  const m=createPlanStage({root,registry}).managed;
  const query = {plan:old.id,revision:old.revision,actor:"alice",composition:{type:"feature"}};
  const preview = await m.previewComposition(query);
  assert.equal(preview.status,"READY",JSON.stringify(preview));
  const result = await m.applyComposition({...query,digest:preview.digest,operationId:"migrate"});
  assert.equal(result.status,"READY",JSON.stringify(result));
  writeFileSync(path,before);
  const out = run(["write",old.id,"goal","--file","-","--revision",old.revision,"--actor","alice",
    "--operation-id","downgrade"],2,"changed");
  assert.equal(out.status,"UNKNOWN");
  assert.equal(readFileSync(path,"utf8"),before);
  assert.equal(run(["read",old.id,"goal"]).revision,old.revision);
});

import { spawnSync } from "node:child_process";
import { resolveProject } from "../../dist/config/resolve.js";
import { writeManaged } from "../../dist/application/managed-write.mjs";
import { checkEvidence } from "../../dist/application/check-evidence.js";
import { createGitlabProvider } from "../../dist/index.js";

test("recover --project повторно проверяет GitLab перед закрытием журнала",async()=>{
  const {root:cwd,registry,run,git}=await coordination();
  const root=realpathSync(cwd);
  const project="https://example.test/team/repo", plan="PLAN-20261214-CLOCK", operationId="edit";
  const head="a".repeat(40), base=git("rev-parse","HEAD");
  const change={number:1,head,target:"main",base,merged:base};
  const pipeline={id:1,project_id:1,sha:head,status:"success",source:"merge_request_event",ref:"refs/merge-requests/1/head"};
  const responses={
    "":{id:1,web_url:project},
    "/merge_requests/1":{iid:1,web_url:project+"/-/merge_requests/1",project_id:1,target_project_id:1,source_project_id:1,
      source_branch:"fix",target_branch:"main",sha:head,diff_refs:{head_sha:head,start_sha:base,base_sha:base},
      state:"merged",title:"Test",draft:false,has_conflicts:false,merge_commit_sha:base,squash_commit_sha:null,head_pipeline:pipeline},
    "/merge_requests/1/approvals":{iid:1,project_id:1,approved:true,approved_by:[{user:{id:2}}],sha:head},
    "/pipelines/1":pipeline,"/repository/merge_base":{id:base},"/repository/branches/main":{name:"main",commit:{id:base}},
  };
  const provider=createGitlabProvider({project,get:async path=>responses[path]});
  const storage=resolveProject(root);
  const env={root,provider,project:"repo",settings:storage.config,trusted:{},storage,guard(){},
    registry:{...registry,apply:op=>op.kind==="write"?Promise.reject(Error("offline")):registry.apply(op)}};
  const checks=await checkEvidence(env,["reviewStage","automated"].map(kind=>({
    request:{project:"repo",plan,stage:"ST-01",kind,revision:"b".repeat(64),resultSha:base},
    remote:{project,type:"gitlab",projectId:1,change},
  })));
  assert.equal(checks.status,"READY");
  const result=await writeManaged(env,"write",{plan,operationId,actor:"alice"},async()=>({
    plan,checks,exclusive:true,result:{},localRevision:"b".repeat(64),
    change:{dirs:[],files:[{path:"pending.txt",before:null,after:"test"}]},
  }));
  assert.equal(result.status,"UNKNOWN");
  const args=["recover",plan,"--operation-id",operationId];
  const journal=join(root,".git/agent-plan-create.json");
  const original=readFileSync(journal);
  assert.deepEqual(run(args,2).reasons,["CHECK_EVIDENCE_REQUIRED"]);
  assert.deepEqual(run([...args,"--project",project+"2"],1).reasons,["CHECK_DENIED"]);
  assert.deepEqual(readFileSync(journal),original);
  // Подменяем только системный вызов glab в дочернем процессе.
  const cli=spawnSync(process.execPath,["--input-type=module","-e",`
    import child from "node:child_process";
    import {syncBuiltinESMExports} from "node:module";
    import {promisify} from "node:util";
    const [root,args,responses]=JSON.parse(process.argv[1]);
    child.execFile=()=>{throw Error("Unexpected command")};
    child.execFile[promisify.custom]=async (file,argv)=>{
      if(file!=="glab" || argv[4]!=="example.test") throw Error("Unexpected command");
      const key=argv.at(-1).split("?")[0].replace(/^projects\\/team%2Frepo/,"");
      return {stdout:JSON.stringify(responses[key])};
    };
    syncBuiltinESMExports();
    const {runCLI}=await import("./bin/planstage.mjs");
    process.chdir(root);
    await runCLI(args);
  `,JSON.stringify([root,[...args,"--project",project,"--json"],responses])],{encoding:"utf8"});
  assert.equal(cli.status,0,cli.stdout+cli.stderr);
  assert.equal(JSON.parse(cli.stdout).applied,true);
  assert.equal(existsSync(journal),false);
  assert.equal((await registry.read("repo")).state.open[operationId],undefined);
});
