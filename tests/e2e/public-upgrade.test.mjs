import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { mkdirSync,readFileSync,writeFileSync,cpSync,readdirSync,statSync,rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join,resolve } from "node:path";
import { temp,emptyProject,manifest,bin,legacyProject } from "../helpers/packed.mjs";
import {snapshot as projectSnapshot} from "../helpers/core-public.mjs";
import { sections } from "../helpers/sections.mjs";
import { legacy,mapping } from "../helpers/legacy-delivery.mjs";
import { migrateDelivery } from "../../dist/index.js";
import { configure } from "../helpers/coordination.mjs";
import { mockDesktop } from "../helpers/planning.mjs";
import { draft, ready, request } from "../helpers/managed.mjs";
import { hash, installed } from "../helpers/scenario.mjs";
import { archives, requireUpgradeArchives, upgradeTitle } from "../helpers/upgrade-archives.mjs";
import fixture from "../fixtures/managed-0.1.0.json" with { type:"json" };

function hashes(root) {
  return Object.fromEntries(readdirSync(root,{recursive:true}).sort()
    .filter(p=>!p.startsWith(".git/")&&statSync(join(root,p)).isFile())
    .map(p=>[p,hash(readFileSync(join(root,p)))]));
}

// Перед отдельной проверкой прежнего установщика сравниваем всё дерево,
// включая индекс и журналы Git. Наличие старой конфигурации не даёт
// разрешения читать прежние планы как новый Core.
function rejectPrevious(root, run, id="sample") {
  const before=projectSnapshot(root);
  for(const args of [["create","--slug",id],["core","status"],["core","attach","--preview"]]) {
    const result=run(args,1,JSON.stringify({id}));
    assert.equal(result.reasons[0].code,"UNSUPPORTED_FORMAT");
  }
  for(const mode of ["inspect","preview","apply","verify","rollback"]) {
    const denied=run(["core","migrate",mode],2,'{"operationId":"old"}');
    assert.equal(denied.reasons[0].code,"INVALID_CALL");
  }
  assert.deepEqual(projectSnapshot(root),before);
}

const baselines = [
  ["0.1.0", process.env.PLANSTAGE_BASE_ARCHIVE, "c8e18a441d87e181c4f8108995a7d6344a68aa99851244cc90a58ccae80a01f6"],
];
if (process.env.PLANSTAGE_ACCEPT_UPGRADE) requireUpgradeArchives();
for (const {version,key,sha256,kind} of archives)
  if (kind==="baseline" && process.env[key]) baselines.push([version,process.env[key],sha256]);
if (process.env.PLANSTAGE_031_ARCHIVE)
  baselines.push(["0.3.1", process.env.PLANSTAGE_031_ARCHIVE, "2b9dda777f6d71c9f2e5044bc7ed78527cfb520bb4626a0f005f830f56726868"]);
if (process.env.PLANSTAGE_030_ARCHIVE)
  baselines.push(["0.3.0", process.env.PLANSTAGE_030_ARCHIVE, "28c1e407638067b72ee1cf5e0d66dce608613025d61c47967d925f44b4f3b39b"]);
if (process.env.PLANSTAGE_PREVIOUS_ARCHIVE)
  baselines.push(["0.2.0", process.env.PLANSTAGE_PREVIOUS_ARCHIVE, "d557bbd2acb40f0df575e13ce270efb70096b82667c6756ea9b350cf5042a5e3"]);

for (const [version, archive, digest] of baselines)
test(upgradeTitle({version,kind:"baseline"}),async()=>{
  let old;
  if (archive) {
    assert.equal(hash(readFileSync(archive)),digest);
    const dir=join(temp,"baseline-" + version);
    mkdirSync(dir);
    writeFileSync(join(dir,"package.json"),'{"private":true}');
    execFileSync("npm",["install","--offline","--no-audit","--no-fund","--ignore-scripts","--omit=peer",resolve(archive)],{cwd:dir});
    old=join(dir,"node_modules/planstage/bin/planstage.mjs");
  }
  const candidate=hash(readFileSync(join(temp,manifest.filename)));
  if (["0.2.1","0.3.2"].includes(version)) {
    const {cwd,git,run}=emptyProject();
    const previous=(...args)=>JSON.parse(execFileSync(process.execPath,[old,...args,"--json"],{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}));
    const profiles = readdirSync(resolve(old, "../../schemas"))
      .filter(name => !["lightweight", "standard", "strict"].includes(name));
    assert.equal(profiles.length, 1);
    previous("init","--non-interactive","--schema",profiles[0],"--agents","none");
    const {id}=previous("create","--slug","demo","--name","Тест","--issue","TASK","--base","main");
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Legacy");
    const original=hashes(cwd);
    run(["update","--dry-run"],2);
    assert.deepEqual(hashes(cwd),original);
    const base = git("rev-parse","HEAD").trim();
    run(["migrate-delivery","--inventory"], 2);
    assert.deepEqual(hashes(cwd), original);
    // Подготовить отдельный снимок с новым именем до переноса формата.
    const file = join(cwd, ".planstage/manifest.json");
    const managed = JSON.parse(readFileSync(file, "utf8"));
    for (const path of [".planstage/config.yaml", ...Object.keys(managed.hashes)]) {
      const before = readFileSync(join(cwd, path), "utf8");
      const after = before.replace("schema: " + profiles[0], "schema: enterprise");
      if (Object.hasOwn(managed.hashes, path)) {
        assert.equal(managed.hashes[path], hash(before));
        managed.hashes[path] = hash(after);
      }
      writeFileSync(join(cwd, path), after);
    }
    writeFileSync(file, JSON.stringify(managed, null, 2) + "\n");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qam","Rename profile");
    const renamed = hashes(cwd);
    const {config,plans}=run(["migrate-delivery","--inventory"]);
    assert.equal(plans[0].id,id);
    const map=join(temp,"map-"+version+".json");
    writeFileSync(map,JSON.stringify({config,plans:plans.map(({scope,id,path,revision})=>({
      scope,id,path,revision,reason:"Direct",strategy:{delivery:"mr",target:"next"}
    }))}));
    const args=["migrate-delivery","--map",map];
    const {previewDigest}=run([...args,"--dry-run"]);
    const {report}=run([...args,"--apply","--preview-digest",previewDigest]);
    assert.equal(run(["list"]).plans[0].deliveryPolicy.kind,"direct-mr");
    assert.throws(()=>previous("list"));
    const undo=["migrate-delivery","--restore",report];
    run([...undo,"--preview-digest",run([...undo,"--dry-run"]).previewDigest]);
    assert.deepEqual(hashes(cwd),renamed);
    git("restore","--source",base,"--staged","--worktree",".");
    assert.deepEqual(hashes(cwd),original);
    assert.equal(previous("list").plans[0].id,id);
  }
  const previousModule=old?await import(pathToFileURL(resolve(old,"../../dist/index.js"))):await installed();
  for(const schema of old?["standard","lightweight"]:["standard"]) {
    const {cwd,run,git}=emptyProject();
    const previous=(...args)=>JSON.parse(execFileSync(process.execPath,[old,...args,"--json"],{cwd,encoding:"utf8"}));
    if(old) {
      previous("init","--non-interactive","--schema",schema,"--agents","codex");
      previous("agent","install","--agents","codex");
    } else {
      for (const [path,text] of Object.entries(fixture)) {
        const file=join(cwd,path);
        mkdirSync(join(file,".."),{recursive:true});
        writeFileSync(file,text);
      }
    }
    const create=["create","--slug","sample","--name","Тест","--issue","TASK","--base","main"];
    const {id,path}=old?previous(...create):{id:"PLAN-20261213-SAMPLE",path:"docs/plans/active/sample.md"};
    rejectPrevious(cwd,run);
    const api=old && previousModule.createPlanStage({root:cwd});
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Sample","--allow-empty");
    const input=git("rev-parse","HEAD");
    const data=sections(1,input);
    const template="docs/plans/active/_feature-template.md";
    const source=fixture[template];
    for(const key of Object.keys(data))
      if(api ? !api.profile.sections.some(s=>s.id===key) : !source.includes("{#"+key+"}")) delete data[key];
    const text=api ? api.render({id,title:"Тест",sections:data}) :
      source.replace("{{ID}}",id).replace(/\{#(\w+)\}/g,(heading,key)=>heading+"\n\n"+data[key]);
    writeFileSync(join(cwd,path),text);
    if (!old) writeFileSync(join(cwd,"docs/plans/active/README.md"),"| P2 | [Тест](sample.md) | ST-01 | — |\n",{flag:"a"});
    writeFileSync(join(cwd,"test.log"),"OK");
    const proof={plan:id,stage:"ST-01",check:"CHECK-01",source:"commit",author:"Test",limitations:[],
      result:"passed",input,revision:hash(text),log:"test.log",digest:hash("OK")};
    const verify=async client=>{
      proof.revision=hash(readFileSync(join(cwd,path)));
      assert.equal((await client.delivery(id,{records:[proof]})).status,"READY");
      assert.equal((await client.delivery(id,{records:[{...proof,digest:"0".repeat(64)}]})).status,"BLOCKED");
      assert.deepEqual(client.doctor().errors,[]);
    };
    if (api) await verify(api);
    const baseline=old && previous("list");
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Legacy");
    const original=hashes(cwd);
    run(["update","--dry-run"],2);
    run(["list"],2);
    const {config,plans}=run(["migrate-delivery","--inventory"]);
    assert.equal(config.version,2);
    assert.deepEqual(plans.map(p=>p.id),[id]);
    const map=join(temp,"map-"+version+"-"+schema+".json");
    writeFileSync(map,JSON.stringify({config,plans:plans.map(({scope,id,path,revision,proposal})=>({
      scope,id,path,revision,reason:"Direct",strategy:proposal
    }))}));
    const args=["migrate-delivery","--map",map];
    const {previewDigest}=run([...args,"--dry-run"]);
    assert.deepEqual(hashes(cwd),original);
    const apply=[...args,"--apply","--preview-digest",previewDigest];
    const {report}=run(apply);
    const undo=["migrate-delivery","--restore",report];
    run([...undo,"--preview-digest",run([...undo,"--dry-run"]).previewDigest]);
    assert.deepEqual(hashes(cwd),original);
    const backup=cwd+"-backup";
    cpSync(cwd,backup,{recursive:true});
    run(apply);
    const migrated=readFileSync(join(cwd,path),"utf8");
    assert.equal(migrated.split("---\n").slice(2).join("---\n"),text.split("---\n").slice(2).join("---\n"));
    assert.equal(JSON.parse(readFileSync(join(cwd,".planstage/manifest.json"))).hashes[template],hash(readFileSync(join(cwd,template))));
    const after=run(["list"]);
    assert.deepEqual(after.plans[0].strategy,{delivery:"commit",target:"main"});
    for(const args of [["update"],["agent","update","--agents","codex"]]) {
      const preview=run([...args,"--dry-run"]);
      run([...args,"--revision","0".repeat(64)],2);
      assert.equal(run([...args,"--revision",preview.revision]).version,manifest.version);
      const repeat=run([...args,"--dry-run"]);
      assert.deepEqual([repeat.files,repeat.dirs,repeat.conflicts],[[],[],[]]);
    }
    assert.equal(candidate,hash(readFileSync(join(temp,manifest.filename))));
    assert.deepEqual(run(["list"]),after);
    await verify((await installed()).createPlanStage({root:cwd}));
    if (version==="0.2.1") {
      const v2=migrated;
      assert.equal(api.validate(id,{mode:"review"}).errors[0].code,"UNSUPPORTED_SCHEMA_VERSION");
      assert.throws(()=>api.write(id,{revision:hash(v2),section:"goal",input:"Lost"}));
      assert.equal(readFileSync(join(cwd,path),"utf8"),v2);
    }
    writeFileSync(join(cwd,"AGENTS.md"),"Manual");
    cpSync(cwd,cwd+"-saved",{recursive:true});
    for(const name of readdirSync(cwd)) if(name!==".git") rmSync(join(cwd,name),{recursive:true});
    for(const name of readdirSync(backup)) if(name!==".git") cpSync(join(backup,name),join(cwd,name),{recursive:true});
    assert.deepEqual(hashes(cwd),original);
    if (old) await verify(previousModule.createPlanStage({root:cwd}));
    assert.equal(readFileSync(join(cwd+"-saved","AGENTS.md"),"utf8"),"Manual");
    if (old) assert.deepEqual(previous("list"),baseline);
    else run(["list"],2);
  }
});

async function checkLegacyRegistry(old,root,run) {
  configure(root);
  const api=old.createPlanStage({root});
  const enrollment=request({mode:"declared",project:"repo"});
  const preview=ready(await api.managed.enroll({...enrollment,dryRun:true}));
  ready(await api.managed.enroll({...enrollment,digest:preview.digest}));
  const plan=await draft(api.managed);
  ready(await api.managed.publishBasis(request(plan)));
  const registry=old.localRegistry(root,"repo");
  const original=hashes(root), snapshot=await registry.read("repo");
  const denied=run(["create","--schema-version","4","--slug","denied","--name","Denied","--issue","TASK"],1);
  assert.deepEqual(denied.reasons,["LEGACY_REGISTRY"]);
  assert.match(JSON.stringify(run(["update"],1)),/LEGACY_REGISTRY/);
  assert.match(JSON.stringify(run(["agent","update","--agents","codex"],2)),/LEGACY_REGISTRY/);
  assert.deepEqual(hashes(root),original);
  assert.deepEqual(await registry.read("repo"),snapshot);
}

async function checkConnectedUpgrade(old,root,project) {
  const desktop=mockDesktop(root);
  desktop.checkCommand="planstage";
  const api=old.createPlanStage({root,desktop});
  await api.workspace.selectActor("alice");
  const {id:plan}=ready(await api.create({name:"Clock",slug:"clock",issue:"TASK",sections:sections(1)}));
  const {requestId,digest}=ready(await api.codex.preview({plan,actor:"alice",intent:"discuss",mode:"single"})).value;
  ready(await api.codex.send({requestId,digest,acceptDesktopPermissions:true}));
  desktop.match("completed");
  ready(await api.codex.refresh(requestId));
  const registry=old.localRegistry(root,project);
  const state=async client=>({
    selected:await client.workspace.actorOptions(),
    operations:ready(await client.managed.operations()).operations,
    history:ready(await client.codex.history(plan)).value,
    registry:await registry.read(project),
    journal:hash(readFileSync(join(root,".git/planstage-codex/v1.json"))),
  });
  const original=await state(api);
  assert.equal(original.selected.actor,"alice");
  assert.equal(original.selected.source,"selected");
  assert.ok(original.operations.length);
  assert.equal(original.history[0].links[0].requests[0].requestId,requestId);
  return async()=>{
    const candidate=await installed();
    assert.deepEqual(await state(candidate.createPlanStage({root,desktop})),original);
    assert.deepEqual(desktop.calls,["create","open","enqueue"]);
  };
}

for (const row of archives.filter(row=>row.kind==="upgrade")) {
  const {version:source,key,sha256:digest}=row;
  test(upgradeTitle(row,"0.16.0-alpha.6"),{skip:!process.env[key]},async()=>{
    const archive=process.env[key];
    assert.ok(archive,"Нужен закреплённый архив "+key);
    assert.equal(hash(readFileSync(archive)),digest);
    const previousDir=join(temp,"previous-"+source);
    mkdirSync(previousDir);
    writeFileSync(join(previousDir,"package.json"),'{"private":true}');
    execFileSync("npm",["install","--offline","--no-audit","--no-fund","--ignore-scripts","--omit=peer",resolve(archive)],{cwd:previousDir});
    const old=join(previousDir,"node_modules/planstage/bin/planstage.mjs");
    const {cwd,run}=emptyProject();
    const version=tool=>execFileSync(process.execPath,[tool,"--version"],{cwd,encoding:"utf8"}).trim();
    assert.equal(version(old),source);
    assert.equal(version(bin),"0.16.0-alpha.6");
    const previous=(...args)=>execFileSync(process.execPath,[old,...args,"--json"],{cwd,encoding:"utf8",input:""});
    writeFileSync(join(cwd,"AGENTS.md"),"# Инструкции команды\n");
    const alpha=source.startsWith("0.16.0-alpha.");
    const connected=alpha || ["0.13.0","0.13.1","0.14.0","0.15.0"].includes(source);
    const init=JSON.parse(previous("init","--non-interactive","--schema",connected?"strict":"standard","--agents","codex",
      ...(alpha?["--schema-version","4"]:[])));
    previous("agent","install","--agents","codex");
    const client=await import(pathToFileURL(resolve(old,"../../dist/index.js")));
    rejectPrevious(cwd,run);
    if(source==="0.15.0") {
      const fixture=legacyProject("strict","local");
      const root=fixture.cwd;
      const historical=client.createPlanStage({root});
      const id="PLAN-20261215-TIMER";
      const file=join(root,"docs/plans/active/timer.md");
      const text=historical.render({id,title:"Таймер",sections:sections(2,null)});
      writeFileSync(file,text);
      const oldView=historical.locate(id);
      rejectPrevious(root,fixture.run,"timer");
      const core=(await installed()).createPlanStageCore({root});
      const result=await core.preview({action:"attach",id:"timer"});
      assert.equal(result.reasons[0].code,"UNSUPPORTED_FORMAT");
      assert.deepEqual(client.createPlanStage({root}).locate(id),oldView);
      assert.equal(readFileSync(file,"utf8"),text);
    }
    if (source==="0.12.1") {
      const legacy=emptyProject();
      const command=(...args)=>execFileSync(process.execPath,[old,...args,"--json"],{cwd:legacy.cwd});
      command("init","--non-interactive","--schema","strict","--provider","local","--agents","codex");
      command("agent","install","--agents","codex");
      await checkLegacyRegistry(client,legacy.cwd,legacy.run);
    }
    let check;
    if(alpha) {
      const {id,path}=ready(JSON.parse(previous("create","--schema-version","4","--slug","timer","--name","Timer","--issue","TASK")));
      const plan=readFileSync(join(cwd,path));
      const registry=client.localRegistry(cwd,init.registry.project);
      const snapshot=await registry.read(init.registry.project);
      const inspect=["core","migrate","inspect"];
      const inventory=()=>{
        if(row.core!==6) return ready(JSON.parse(previous(...inspect)));
        const result=spawnSync(process.execPath,[old,...inspect,"--json"],{cwd,encoding:"utf8",input:""});
        assert.equal(result.status,2);
        assert.equal(JSON.parse(result.stdout).reasons[0].code,"INVALID_CALL");
        const report=JSON.parse(previous("doctor"));
        assert.deepEqual(report.errors,[]);
        return report;
      };
      const baseline=inventory();
      assert.deepEqual(baseline.plans.map(p=>p.id),[id]);
      const original=hashes(cwd);
      for (const args of [["update"],["agent","update","--agents","codex"]]) {
        assert.deepEqual(JSON.parse(previous(...args,"--dry-run")).files,[]);
        assert.deepEqual(run([...args,"--dry-run"]).conflicts,[]);
      }
      rejectPrevious(cwd,run,"timer");
      assert.deepEqual(inventory(),baseline);
      const fresh=emptyProject();
      const prior=(...args)=>JSON.parse(execFileSync(process.execPath,[old,...args,"--json"],
        {cwd:fresh.cwd,input:"",encoding:"utf8"}));
      if(row.core===6) {
        mkdirSync(join(fresh.cwd,"openspec/changes"),{recursive:true});
        writeFileSync(join(fresh.cwd,"openspec/config.yaml"),"schema: spec-driven\n");
        assert.equal(prior("init","--non-interactive").schemaVersion,6);
        const create=["create","--slug","timer","--name","Timer","--issue","TASK"];
        const view=ready(prior(...create));
        ready(prior(...create,"--operation-id",view.operationId,"--digest",view.digest));
        const before=projectSnapshot(fresh.cwd);
        const plans=ready(prior("core","list"));
        assert.deepEqual(ready(fresh.run(["core","list"])),plans);
        // Встроенная схема привязана к каталогу установки OpenSpec.
        const input=JSON.stringify({id:"timer"});
        const moved=fresh.run(["core","status"],1,input);
        assert.equal(moved.reasons[0].code,"OPENSPEC_CHANGED");
        assert.deepEqual(projectSnapshot(fresh.cwd),before);
        const status=()=>ready(JSON.parse(execFileSync(process.execPath,[old,"core","status","--json"],
          {cwd:fresh.cwd,input,encoding:"utf8"})));
        const originalStatus=status();
        assert.equal(originalStatus.plan.version,6);
        assert.equal(originalStatus.plan.title,"Timer");
        const replace=path=>execFileSync("npm",["install","--offline","--no-audit","--no-fund",
          "--ignore-scripts","--omit=peer",path],{cwd:previousDir});
        replace(join(temp,manifest.filename));
        assert.equal(version(old),manifest.version);
        assert.deepEqual(status().plan,originalStatus.plan);
        replace(resolve(archive));
        assert.equal(version(old),source);
        assert.deepEqual(status().plan,originalStatus.plan);
        assert.deepEqual(projectSnapshot(fresh.cwd),before);
      } else {
        assert.equal(prior("init","--non-interactive").schemaVersion,5);
        const draft=prior("create","--slug","timer","--name","Timer","--issue","TASK");
        assert.equal(draft.schemaVersion,5);
        const originalV5=projectSnapshot(fresh.cwd);
        rejectPrevious(fresh.cwd,fresh.run,"timer");
        assert.equal(fresh.run(["init","--schema-version","6"],1).reasons[0].code,"CONFIG_OCCUPIED");
        assert.deepEqual(projectSnapshot(fresh.cwd),originalV5);
      }
      assert.deepEqual(hashes(cwd),original);
      check=async()=>{
        rejectPrevious(cwd,run,"timer");
        assert.deepEqual(readFileSync(join(cwd,path)),plan);
        assert.deepEqual(await registry.read(init.registry.project),snapshot);
      };
    } else if(connected) check=await checkConnectedUpgrade(client,cwd,init.registry.project);
    writeFileSync(join(cwd,"docs/handbook.md"),"Ручной документ");
    const managed=[
      {args:["update"],manifest:".planstage/manifest.json",path:name=>name},
      {args:["agent","update","--agents","codex"],manifest:".agents/skills/.planstage.json",
        path:name=>".agents/skills/"+name+"/SKILL.md"},
    ];
    const read=path=>readFileSync(join(cwd,path));
    const write=(path,data)=>writeFileSync(join(cwd,path),data);
    const managedBlock=/<!-- planstage:start -->[\s\S]*?<!-- planstage:end -->\r?\n?/;
    const manual=()=>[read("AGENTS.md").toString().replace(managedBlock,""),read("docs/handbook.md")];
    const handWritten=manual();
    for (const {args,manifest,path} of managed) {
      function checkManifest(version) {
        const data=JSON.parse(read(manifest));
        assert.equal(data.format,1);
        assert.equal(data.version,version);
        const entries=Object.entries(data.hashes);
        assert.ok(entries.length);
        assert.equal(data.registryFormat,connected && !data.id ? 3 : undefined);
        if(data.id) assert.equal(entries.length,alpha || ["0.15.0","0.16.0-alpha.6"].includes(version)?7:(source==="0.12.1" || connected)?6:5);
        for (const [name,digest] of entries) {
          const content=read(path(name));
          const input=name==="AGENTS.md" ? managedBlock.exec(content.toString())?.[0] : content;
          assert.ok(input,name);
          assert.equal(hash(input),digest,name);
        }
        return path(entries.find(([name])=>name!=="AGENTS.md")[0]);
      }
      const edited=checkManifest(source), prior=read(manifest), body=read(edited);
      const local=Buffer.concat([body,Buffer.from("\nЛокальное изменение\n")]);
      write(edited,local);
      assert.ok(run(args,1).conflicts.some(c=>c.path===edited));
      assert.deepEqual(read(edited),local);
      assert.deepEqual(read(manifest),prior);
      write(edited,body);
      const preview=run([...args,"--dry-run"]);
      assert.ok(preview.files.includes(manifest));
      assert.equal(run([...args,"--revision",preview.revision]).version,"0.16.0-alpha.6");
      checkManifest("0.16.0-alpha.6");
      const repeat=run(args);
      assert.deepEqual([repeat.files,repeat.dirs,repeat.conflicts],[[],[],[]]);
    }
    assert.deepEqual(manual(),handWritten);
    if(check) await check();
  });
}

test("Установленный CLI проверяет переход и сохраняет JSON и код выхода",
  {skip:!process.env.PLANSTAGE_021_ARCHIVE},t=>{
    const f=legacy(t), {root,config,write,save,read,saveLinks}=f;
    write(config,read(config).replace("schema: enterprise\n",""));
    save();
    const base=saveLinks({"unrelated/link":"missing"});
    const map=mapping(migrateDelivery(root,{inventory:true}));
    const {previewDigest,report}=migrateDelivery(root,{map});
    migrateDelivery(root,{map,previewDigest,apply:true});
    const head=save(), project="demo/plans", mr=10;
    const approval=join(temp,"cli-boundary-approval.json");
    writeFileSync(approval,JSON.stringify({mode:"forward",base,head,project,mr,report,map,companions:[]}));
    const archive=process.env.PLANSTAGE_021_ARCHIVE;
    function run(expected,number,digest) {
      const result=spawnSync(process.execPath,[bin,"verify-delivery-boundary",
        "--project",project,"--mr",String(number),"--base",base,"--head",head,"--approval",approval,
        "--old-package",archive,"--old-package-digest",digest,"--json"],{cwd:root,encoding:"utf8"});
      assert.equal(result.status,expected,result.stdout+result.stderr);
      return JSON.parse(result.stdout);
    }
    const digest="5f3a766f3e4c2529b367f3f26896341df5038ad94739c557de5c2fa5ea0a290e";
    const result=run(0,mr,digest);
    assert.deepEqual(Object.keys(result),["project","mr","base","head","mode","transitions","diagnostics"]);
    assert.deepEqual(result.transitions.map(plan=>plan.scope),["clients","sdk"]);
    assert.match(run(2,mr+1,digest).errors[0].message,/разрешение/);
    assert.match(run(2,mr,"0".repeat(64)).errors[0].message,/архив/);
  });

const rollback = archives.find(row=>row.kind==="rollback");
const archive0100 = process.env[rollback.key];
test(upgradeTitle(rollback),
  { skip: !archive0100 }, async () => {
    // Локальный архив из 497572f. Сверяем до установки и исполнения.
    assert.equal(hash(readFileSync(archive0100)), rollback.sha256);
    const dir = join(temp, "previous-0100");
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), '{"private":true}');
    execFileSync("npm", ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts",
      "--omit=peer", resolve(archive0100)], { cwd: dir });
    const pkg = join(dir, "node_modules/planstage");
    const old = await import(pathToFileURL(join(pkg, "dist/index.js")));
    const candidate = await installed();
    assert.equal(old.version, "0.10.0");
    assert.equal(candidate.version, "0.16.0-alpha.6");
    const { cwd: root, run } = emptyProject();
    const previous = (...args) => JSON.parse(execFileSync(process.execPath,
      [join(pkg, "bin/planstage.mjs"), ...args, "--json"], { cwd: root, encoding: "utf8" }));
    previous("init", "--non-interactive", "--schema", "strict", "--provider", "local", "--agents", "none");
    const path = join(root, ".planstage/config.yaml");
    writeFileSync(path, readFileSync(path, "utf8") + `
composition:
  projectId: repo
  actors: {alice: agent}
  presets:
    batch:
      execution: {mode: parallel, maxParallel: 2}
`);
    const m = old.createPlanStage({ root }).managed;
    const enrollment=request({mode:"declared",project:"repo"});
    const preview=ready(await m.enroll({...enrollment,dryRun:true}));
    ready(await m.enroll({...enrollment,digest:preview.digest}));
    const input = await draft(m);
    ready(await m.publishBasis(request(input)));
    rejectPrevious(root,run);
    const original = hashes(root);
    const registry = old.localRegistry(root, "repo");
    const { version } = await registry.read("repo");
    assert.ok(version > 0);
    const baseline = previous("list");
    const detail = api => api.createPlanStage({ root }).workspace.detail(input.plan);
    const card = await detail(old);
    assert.equal(card.id, input.plan);
    assert.equal(card.revision, input.revision);
    assert.ok(card.stages.length > 0);
    assert.equal(card.partial, false);
    assert.deepEqual(run(["list"]), baseline);
    assert.match(JSON.stringify(run(["update", "--dry-run"],1)),/LEGACY_REGISTRY/);
    const current=candidate.createPlanStage({root});
    assert.equal(current.locate(input.plan).revision,input.revision);
    assert.deepEqual((await current.managed.publishBasis(input)).reasons,["LEGACY_REGISTRY"]);
    assert.deepEqual(run(["create","--schema-version","4","--slug","denied","--name","Denied","--issue","TASK"],1).reasons,["LEGACY_REGISTRY"]);
    assert.deepEqual(hashes(root), original);
    assert.equal((await candidate.localRegistry(root, "repo").read("repo")).version, version);
    assert.deepEqual(previous("list"), baseline);
    assert.deepEqual(await detail(old), card);
    assert.deepEqual(hashes(root), original);
    assert.equal((await registry.read("repo")).version, version);
    const fresh=emptyProject();
    const project=fresh.run(["init","--schema-version","4","--non-interactive","--agents","none"]).registry.project;
    const active=candidate.localRegistry(fresh.cwd,project);
    const snapshot=await active.read(project);
    const files=hashes(fresh.cwd);
    const result=spawnSync(process.execPath,[join(pkg,"bin/planstage.mjs"),"create","--name","Old",
      "--slug","old","--issue","TASK","--json"],{cwd:fresh.cwd,encoding:"utf8"});
    assert.ok([1,2].includes(result.status),result.stdout+result.stderr);
    assert.deepEqual(hashes(fresh.cwd),files);
    assert.deepEqual(await active.read(project),snapshot);
  });

test("Запуск испытаний требует явного модуля и полных обезличенных результатов",async()=>{
  const {caseResult,trialExitCode,permitted}=await import("../qualification/run.mjs");
  const trial={environment:"local",packageDigest:hash("archive")};
  const row=caseResult(trial,{scenario:"test",client:"api",actorRole:"owner",policy:"local",expected:"READY",actual:"READY"});
  assert.equal(trialExitCode([row]),0);
  assert.equal(trialExitCode([{...row,actual:"BLOCKED"}]),1);
  assert.equal(trialExitCode([{...row,actual:"UNKNOWN"}]),2);
  assert.equal(trialExitCode([{...row,actual:"UNKNOWN",expected:"UNKNOWN",reasons:["CI_UNAVAILABLE"]}]),0);
  for(const cases of [[],[{}],[{...row,packageDigest:"x"}],[{...row,effects:"0"}],[{...row,reasons:[{}]}]])
    assert.equal(trialExitCode(cases),2);
  assert.equal(permitted({},"apply","here"),false);
  assert.equal(permitted({allow:[{effect:"apply",target:"here",disposable:true}]},"apply","elsewhere"),false);
  const module=join(temp,"private-harness.mjs");
  writeFileSync(module,'export function createTrial() { throw Error(import.meta.url) }');
  for(const path of ["relative.mjs",module]) {
    const result=spawnSync(process.execPath,["tests/qualification/run.mjs","consumer",path],{encoding:"utf8"});
    assert.equal(result.status,2);
    assert.ok(!result.stdout.includes(path));
    assert.ok(JSON.parse(result.stdout).cases.length);
    assert.equal(result.stderr,"");
  }
  const copies=[emptyProject(),emptyProject()].map(({cwd:root})=>({root,disposable:true}));
  for(const [roots,status,reason] of [[copies,2,"CLIENT_REQUIRED"],[[copies[0],copies[0]],1,"UNSAFE_COPIES"]]) {
    const options={...trial,copies:roots};
    writeFileSync(module,`export function createTrial(name) {
      if(name!=="consumer") throw Error("wrong scenario");
      return {...${JSON.stringify(options)}, privateField:import.meta.url};
    }`);
    const result=spawnSync(process.execPath,["tests/qualification/run.mjs","consumer",module],{encoding:"utf8"});
    assert.equal(result.status,status,result.stderr);
    assert.equal(JSON.parse(result.stdout).cases[0].reasons[0],reason);
    assert.ok(!result.stdout.includes(temp) && !result.stdout.includes("privateField"));
  }
});
