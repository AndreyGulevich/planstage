import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createPlanStage, initProject, localRegistry, updateProject } from "../../dist/index.js";
import { gitIdentity, readBinding } from "../../dist/storage/git-registry.js";
import { MemoryRegistry } from "../helpers/registry.mjs";
import { emptyProject } from "../helpers/packed.mjs";

const init = ["init","--schema-version","4","--non-interactive"];
const input = {name:"Clock",slug:"clock",issue:"TEST-1"};
const config = ".planstage/config.yaml";
const ready = ({registry}) => {
  assert.equal(registry.status,"READY",JSON.stringify(registry));
  return registry;
};
const commit = git => {
  git("add","-A");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Setup");
};

test("Явный выбор v4 подключает реестр один раз и создаёт план v4",async()=>{
  const {cwd,git,run}=emptyProject();
  const before = readdirSync(join(cwd,".git"));
  const preview=run([...init,"--dry-run"]);
  assert.deepEqual(readdirSync(join(cwd,".git")),before);
  assert.equal(existsSync(join(cwd,".planstage")),false);
  assert.equal(ready(preview).action,"create");
  const {project,protocol}=ready(run([...init,"--revision",preview.revision]));
  assert.equal(project,"local-"+gitIdentity(cwd).clone);
  assert.equal(protocol,3);
  assert.equal(readBinding(cwd).active,true);
  assert.equal(ready(run(init)).action,"reuse");
  updateProject(cwd);
  assert.equal(JSON.parse(readFileSync(join(cwd,".planstage/manifest.json"))).registryFormat,3);
  assert.equal((await localRegistry(cwd,project).read(project)).version,1);
  const created=run(["create","--schema-version","4","--name","Clock","--slug","clock","--issue","TEST-1"]);
  assert.equal(createPlanStage({root:cwd}).locate(created.id).schemaVersion,4);
  commit(git);
  const other=cwd+"-peer";
  git("worktree","add","-qb","peer",other);
  const snap=await localRegistry(cwd,project).read(project);
  assert.equal(ready(await initProject(other)).action,"reuse");
  assert.deepEqual(await localRegistry(cwd,project).read(project),snap);
});

test("Настройка вне Git, отмена и подтверждение только реестра, пустой HEAD",async()=>{
  const {cwd,git,run}=emptyProject();
  rmSync(join(cwd,".git"),{recursive:true});
  const result=ready(run(init));
  assert.equal(result.action,"none");
  assert.ok(result.reasons.length);
  git("init","-qb","main");
  const before=readdirSync(join(cwd,".git"));
  const interactive=["init","--interactive"];
  const cancelled=run(interactive,0,"\n\n\n\n\nn\n");
  assert.equal(cancelled.cancelled,true);
  assert.deepEqual(cancelled.files,[]);
  assert.deepEqual(readdirSync(join(cwd,".git")),before);
  assert.equal(ready(run(interactive,0,"\n\n\n\n\ny\n")).action,"create");
  const api=createPlanStage({root:cwd});
  for(const out of [await api.create(input),await api.builder.preview(input)]) {
    assert.equal(out.status,"BLOCKED",JSON.stringify(out));
    assert.match(out.message,/HEAD/);
  }
  commit(git);
  assert.equal((await api.create(input)).status,"READY");
});

test("Проекты внутри Git независимы, обе связанные копии могут начать одновременно",async()=>{
  const {cwd,git}=emptyProject();
  const peer=cwd+"-peer";
  git("worktree","add","-qb","parallel",peer);
  const roots=[join(cwd,"one"),join(peer,"one"),join(cwd,"two")];
  roots.forEach(root=>mkdirSync(root));
  const results=(await Promise.all(roots.map(root=>initProject(root)))).map(ready);
  assert.equal(results[0].project,results[1].project);
  assert.notEqual(results[0].project,results[2].project);
  const project=results[0].project;
  assert.equal((await localRegistry(roots[1],project).read(project)).version,1);
});

test("Внешний источник требует явный ID и поддержку формата, ошибки не создают файлов", async()=>{
  const {cwd}=emptyProject();
  const registry=new MemoryRegistry(), options={registry,projectId:"repo"};
  await assert.rejects(initProject(cwd,{registry}),/projectId/);
  await assert.rejects(initProject(cwd,{authority:{}}),/authority/);
  registry.supportsV3Snapshot=false;
  assert.notEqual((await initProject(cwd,options)).registry.status,"READY");
  registry.supportsV3Snapshot=true;
  const read=registry.read.bind(registry);
  registry.read=async()=>{throw Error("offline")};
  assert.equal((await initProject(cwd,options)).registry.status,"UNKNOWN");
  assert.equal(existsSync(join(cwd,config)),false);
  registry.read=read;
  const out=await initProject(cwd,options);
  assert.equal(ready(out).action,"create");
  assert.ok(!JSON.stringify(out).includes("snapshots"));
  assert.equal((await initProject(cwd)).registry.status,"UNKNOWN");
  assert.equal(ready(await initProject(cwd,options)).action,"reuse");
  appendFileSync(join(cwd,config),"\ncomposition: {projectId: repo}\n");
  await assert.rejects(initProject(cwd,{...options,projectId:"another"}),/projectId/);
});

test("Конфликт подключения двух клонов требует нового просмотра и сохраняет оба ID",async()=>{
  const a=emptyProject().cwd, b=emptyProject().cwd;
  const registry=new MemoryRegistry(), options={registry,projectId:"repo"};
  const preview=await initProject(a,{...options,dryRun:true});
  ready(preview);
  const apply=registry.apply.bind(registry);
  registry.apply=async op=>{
    registry.apply=apply;
    ready(await initProject(b,options));
    return apply(op);
  };
  const stale={...options,revision:preview.revision};
  assert.deepEqual((await initProject(a,stale)).registry.reasons,["VERSION_CONFLICT"]);
  await assert.rejects(initProject(a,stale),/Редакция/);
  const review=await initProject(a,{...options,dryRun:true});
  assert.equal(ready(review).action,"attach");
  ready(await initProject(a,{...options,revision:review.revision}));
  assert.deepEqual((await registry.read("repo")).state.clones.sort(),[a,b].map(dir=>gitIdentity(dir).clone).sort());
});

test("Просмотр учитывает правила и версию внешнего источника даже без изменения файлов",async()=>{
  const root=emptyProject().cwd;
  const registry=new MemoryRegistry(), options={registry,projectId:"repo"};
  ready(await initProject(root,options));
  const preview=async()=>({...options,revision:(await initProject(root,{...options,dryRun:true})).revision});
  const rules=await preview();
  appendFileSync(join(root,config),"\n# изменено\n");
  await assert.rejects(initProject(root,rules),/Редакция/);
  const snapshot=await preview();
  ready(await initProject(emptyProject().cwd,options));
  await assert.rejects(initProject(root,snapshot),/Редакция/);
});

for (const stage of ["intent","files","lost","activation"]) test("Повтор init после сбоя "+stage+" сохраняет одну регистрацию и индекс",async()=>{
  const {cwd,git}=emptyProject();
  const registry=new MemoryRegistry(), options={registry,projectId:"repo"};
  writeFileSync(join(cwd,"AGENTS.md"),"Manual\n");
  git("add","AGENTS.md");
  const index=readFileSync(join(cwd,".git/index"));
  const preview=await initProject(cwd,{...options,dryRun:true});
  const retry={...options,revision:preview.revision};
  const link=fs.linkSync, apply=registry.apply.bind(registry), lookup=registry.lookup.bind(registry);
  let applied=false;
  try {
    fs.linkSync=(from,to)=>{
      if(stage==="intent" && to.endsWith("/"+config)) throw Error("interrupted");
      return link(from,to);
    };
    syncBuiltinESMExports();
    registry.apply=async op=>{
      if(stage==="files") throw Error("offline");
      const out=await apply(op);
      applied=true;
      if(stage==="lost") throw Error("lost");
      return out;
    };
    registry.lookup=async(...args)=>{
      if(stage==="activation" && applied) throw Error("offline");
      return lookup(...args);
    };
    const failed=await initProject(cwd,retry);
    assert.equal(failed.registry.status,"UNKNOWN",JSON.stringify(failed));
    assert.equal(readBinding(cwd)?.active??false,false);
  } finally {
    fs.linkSync=link;
    syncBuiltinESMExports();
    registry.apply=apply;
    registry.lookup=lookup;
  }
  if(stage!=="intent") {
    assert.notEqual((await createPlanStage({root:cwd,registry}).create(input)).status,"READY");
    assert.throws(()=>updateProject(cwd));
    const file=join(cwd,"AGENTS.md"), expected=readFileSync(file);
    appendFileSync(file,"Concurrent\n");
    assert.equal((await initProject(cwd,retry)).registry.status,"UNKNOWN");
    assert.match(readFileSync(file,"utf8"),/Concurrent/);
    writeFileSync(file,expected);
  }
  ready(await initProject(cwd,retry));
  assert.equal(readBinding(cwd).active,true);
  assert.equal((await registry.read("repo")).version,1);
  assert.match(readFileSync(join(cwd,"AGENTS.md"),"utf8"),/^Manual/);
  assert.deepEqual(readFileSync(join(cwd,".git/index")),index);
});

test("Новый клон без планов не пишет до init, затем использует настроенный projectId",async()=>{
  const {cwd,git}=emptyProject();
  ready(await initProject(cwd,{projectId:"repo"}));
  appendFileSync(join(cwd,config),"\ncomposition: {projectId: repo}\n");
  commit(git);
  const root=cwd+"-clone";
  execFileSync("git",["clone","-q","--no-local",cwd,root]);
  const api=createPlanStage({root});
  assert.deepEqual((await api.create(input)).reasons,["INIT_REQUIRED"]);
  const result=ready(await initProject(root));
  assert.equal(result.project,"repo");
  assert.equal(result.action,"create");
  assert.equal((await api.create(input)).status,"READY");
});

test("Подключение общего реестра проверяет ID и сохраняет историю, счётчики и назначения",async()=>{
  const {coordination}=await import("../helpers/coordination.mjs");
  const {draft}=await import("../helpers/managed.mjs");
  const {root,git,m,registry,api}=await coordination({external:true});
  const d=await draft(m);
  assert.equal((await m.publishBasis(d)).status,"READY");
  assert.equal((await m.claim({...d,stage:"ST-01"})).status,"READY");
  commit(git);
  const clone=root+"-clone";
  execFileSync("git",["clone","-q","--no-local",root,clone]);
  const options={registry,projectId:"repo"};
  const before=await registry.read("repo");
  const file=join(clone,api.locate(d.plan).path), text=readFileSync(file,"utf8");
  writeFileSync(file,text.replaceAll(d.plan,"PLAN-20261214-OTHER"));
  assert.equal((await initProject(clone,options)).registry.status,"BLOCKED");
  assert.deepEqual(await registry.read("repo"),before);
  writeFileSync(file,text);
  assert.equal(ready(await initProject(clone,options)).action,"attach");
  const after=await registry.read("repo");
  assert.deepEqual(after.state,{...before.state,clones:[...before.state.clones,gitIdentity(clone).clone]});
  assert.equal(after.version,before.version+1);
  assert.equal(ready(await initProject(clone,options)).action,"reuse");
  assert.deepEqual(await registry.read("repo"),after);
});

test("Утрата снимка или повреждение привязки не создают новую историю",async()=>{
  const {slot}=await import("../../dist/storage/git-files.mjs");
  for (const kind of ["snapshot","binding","checksum"]) {
    const {cwd,run}=emptyProject();
    const {project}=ready(await initProject(cwd));
    const identity=gitIdentity(cwd);
    const target=kind==="snapshot"?slot(identity,project):slot(identity,identity.location,true);
    const file=join(identity.common,target.file);
    if (kind==="snapshot") {
      rmSync(file);
      rmSync(join(identity.common,target.anchor));
    } else writeFileSync(file,kind==="binding"?"{":"{}");
    assert.equal((await initProject(cwd)).registry.status,"UNKNOWN");
    assert.equal(run(init,2).registry.status,"UNKNOWN");
    if (kind==="snapshot") assert.equal(existsSync(file),false);
    else assert.equal(readFileSync(file,"utf8"),kind==="binding"?"{":"{}");
  }
});

test("Ожидание внешнего источника удерживает блокировку и проверяет ручные файлы заново",async()=>{
  const {cwd}=emptyProject(), registry=new MemoryRegistry();
  const file=join(cwd,"AGENTS.md");
  writeFileSync(file,"Initial");
  const read=registry.read.bind(registry);
  registry.read=async project=>{
    assert.equal(existsSync(join(cwd,".git/agent-plan.lock")),true);
    writeFileSync(file,"Concurrent");
    return read(project);
  };
  assert.equal((await initProject(cwd,{registry,projectId:"repo"})).registry.status,"UNKNOWN");
  assert.equal(readFileSync(file,"utf8"),"Concurrent");
  assert.equal(readBinding(cwd),null);
  assert.equal((await read("repo")).version,0);
});

test("Вложенный проект создаёт план в собственном каталоге",async()=>{
  const {cwd}=emptyProject();
  const root=join(cwd,"sub");
  mkdirSync(root);
  ready(await initProject(root));
  const result=await createPlanStage({root}).create(input);
  assert.equal(result.status,"READY",JSON.stringify(result));
  assert.ok(existsSync(join(root,result.path)));
  assert.equal(existsSync(join(cwd,"docs")),false);
});

test("Обрыв процесса после записи части файлов оставляет восстанавливаемое намерение",async()=>{
  const {cwd,git}=emptyProject();
  writeFileSync(join(cwd,"AGENTS.md"),"Manual\n");
  git("add","AGENTS.md");
  const index=readFileSync(join(cwd,".git/index"));
  const {spawnSync}=await import("node:child_process");
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import fs from "node:fs";
    import {syncBuiltinESMExports} from "node:module";
    import {initProject} from "planstage";
    const link=fs.linkSync;
    fs.linkSync=(from,to)=>{
      if(to.endsWith("/_feature-template.md")) process.exit(71);
      return link(from,to);
    };
    syncBuiltinESMExports();
    await initProject(".");
  `],{cwd,encoding:"utf8"});
  assert.equal(child.status,71,child.stderr);
  const binding=readBinding(cwd);
  assert.equal(binding.active,false);
  assert.equal(existsSync(join(cwd,config)),true);
  assert.equal(existsSync(join(cwd,".planstage/manifest.json")),false);
  const {project}=ready(await initProject(cwd));
  const snapshot=await localRegistry(cwd,project).read(project);
  assert.equal(snapshot.version,1);
  assert.equal(snapshot.operations[binding.intent.id].inputDigest,binding.intent.revision);
  assert.deepEqual(readdirSync(join(cwd,"docs/plans/active")).filter(name=>name.startsWith(".agent-plan-")),[]);
  assert.deepEqual(readFileSync(join(cwd,".git/index")),index);
});

test("Прежний проект v2 сохраняет путь без реестра при повторном init и update",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {cwd}=legacyProject();
  assert.equal(ready(await initProject(cwd)).action,"none");
  updateProject(cwd);
  assert.equal(JSON.parse(readFileSync(join(cwd,".planstage/manifest.json"))).registryFormat,undefined);
  assert.equal(existsSync(join(cwd,".git/planstage")),false);
  const api=createPlanStage({root:cwd});
  assert.equal(api.locate(api.create(input).id).schemaVersion,2);
});

test("Обновлённый просмотр reuse возобновляет установку после регистрации соседнего клона",async()=>{
  const {cwd}=emptyProject(), peer=emptyProject().cwd;
  const registry=new MemoryRegistry(), options={registry,projectId:"repo"};
  ready(await initProject(cwd,options));
  const before=readBinding(cwd);
  rmSync(join(cwd,"docs/plan-assets"),{recursive:true});
  const preview=await initProject(cwd,{...options,dryRun:true});
  assert.equal(ready(preview).action,"reuse");
  assert.deepEqual(preview.dirs,["docs/plan-assets"]);
  const read=registry.read.bind(registry);
  registry.read=async project=>{
    if (!readBinding(cwd).active) {
      registry.read=read;
      ready(await initProject(peer,options));
    }
    return read(project);
  };
  const stale={...options,revision:preview.revision};
  assert.equal((await initProject(cwd,stale)).registry.status,"UNKNOWN");
  assert.equal(readBinding(cwd).active,false);
  const updated=await read("repo");
  assert.equal(updated.state.clones.length,2);
  const current=await initProject(cwd,{...options,dryRun:true});
  assert.equal(ready(current).action,"reuse");
  assert.notEqual(current.revision,preview.revision);
  await assert.rejects(initProject(cwd,stale),/Редакция/);
  assert.notEqual((await initProject(cwd,options)).registry.status,"READY");
  assert.equal(readBinding(cwd).active,false);
  ready(await initProject(cwd,{...options,revision:current.revision}));
  assert.deepEqual(readBinding(cwd),before);
  assert.deepEqual(await read("repo"),updated);
});

for (const option of ["projectId","registry"]) test("Прежний v2 проверяет "+option+" до изменения файлов",async()=>{
  const {localV2}=await import("../helpers/coordination.mjs");
  const {root}=await localV2();
  const file=join(root,"docs/plans/active/_feature-template.md");
  rmSync(file);
  if (option==="projectId") await assert.rejects(initProject(root,{projectId:"other"}),/projectId/);
  else {
    const registry=new MemoryRegistry();
    registry.read=async()=>{throw Error("offline")};
    const out=await initProject(root,{projectId:"repo",registry});
    assert.equal(out.registry.status,"BLOCKED");
    assert.deepEqual(out.registry.reasons,["LOCAL_V2"]);
    assert.equal(registry.snapshots.size,0);
  }
  assert.equal(existsSync(file),false);
  assert.equal(readBinding(root),null);
});

test("import-drafts сохраняет прежний каталог и даёт двум клонам править v4 без назначения",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {cwd,git,run}=legacyProject();
  const api=createPlanStage({root:cwd});
  const old=api.create(input);
  const oldText=api.locate(old.id).text;
  const manifest=join(cwd,".planstage/manifest.json");
  rmSync(manifest);
  const flags=[...init,"--import-drafts"];
  const preview=run([...flags,"--dry-run"]);
  assert.equal(ready(preview).action,"import-drafts");
  assert.deepEqual(preview.files,[".planstage/manifest.json"]);
  assert.equal(existsSync(manifest),false);
  assert.deepEqual((await initProject(cwd,{importDrafts:true})).registry.reasons,["REVISION_REQUIRED"]);
  ready(run([...flags,"--revision",preview.revision]));
  const created=await api.create({...input,slug:"calendar"});
  assert.equal(created.status,"READY",JSON.stringify(created));
  assert.ok(created.actor && created.operationId);
  assert.equal(api.locate(created.id).schemaVersion,4);
  assert.equal(api.locate(old.id).text,oldText);
  commit(git);
  const peer=cwd+"-peer";
  execFileSync("git",["clone","-q",cwd,peer]);
  const options={importDrafts:true};
  const scan=await initProject(peer,{...options,dryRun:true});
  ready(scan);
  ready(await initProject(peer,{...options,revision:scan.revision}));
  for (const root of [peer,cwd]) {
    const client=createPlanStage({root});
    const admission=await client.readiness(created.id,{stage:"ST-01"});
    assert.equal(admission.readiness,"BLOCKED");
    assert.deepEqual(admission.reasons,["SHARED_REGISTRY_REQUIRED"]);
    const {revision}=client.locate(created.id);
    const edited=await client.write(created.id,{revision,section:"goal",input:"Calendar"});
    assert.equal(edited.status,"READY",JSON.stringify(edited));
    assert.match(client.locate(created.id).text,/Calendar/);
    for(const action of ["publishBasis","claim","assign","available","applyComposition"])
      assert.deepEqual((await client.managed[action]({plan:created.id})).reasons,["SHARED_REGISTRY_REQUIRED"]);
  }
});

test("import-drafts сверяет шаблоны и архивы и не скрывает планы с настоящим ID",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {cwd}=legacyProject();
  const api=createPlanStage({root:cwd});
  const old=api.locate(api.create(input).id);
  const template=join(cwd,"docs/plans/active/_template.md");
  const archived=join(cwd,"docs/plans/completed/archive.md");
  const opts={importDrafts:true,dryRun:true};
  writeFileSync(template,old.text);
  assert.notEqual((await initProject(cwd,opts)).registry.status,"READY");
  writeFileSync(template,old.text.replaceAll(old.id,"PLAN-{{YYYYMMDD-SLUG}}"));
  writeFileSync(archived,"# Archive");
  const preview=await initProject(cwd,opts);
  ready(preview);
  for(const path of [template,archived]) {
    const before=readFileSync(path);
    appendFileSync(path,"\n");
    await assert.rejects(initProject(cwd,{importDrafts:true,revision:preview.revision}),/Редакция/);
    assert.equal(readBinding(cwd),null);
    writeFileSync(path,before);
  }
  ready(await initProject(cwd,{importDrafts:true,revision:preview.revision}));
  assert.notEqual((await initProject(cwd)).registry.status,"READY");
});

test("Другой клон не может использовать локальные черновики как общий реестр",async()=>{
  const {legacyProject}=await import("../helpers/packed.mjs");
  const {cwd}=legacyProject();
  const opts={importDrafts:true};
  const scan=await initProject(cwd,{...opts,dryRun:true});
  const {project}=ready(await initProject(cwd,{...opts,revision:scan.revision}));
  const registry=localRegistry(cwd,project);
  const before=await registry.read(project);
  const peer=emptyProject();
  const attempt=await initProject(peer.cwd,{registry,projectId:project});
  assert.equal(attempt.registry.status,"BLOCKED");
  assert.deepEqual(await registry.read(project),before);
  assert.equal(readBinding(peer.cwd),null);
});
