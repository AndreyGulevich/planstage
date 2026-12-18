import test from "node:test";
import assert from "node:assert/strict";
import {existsSync, readFileSync, appendFileSync, unlinkSync, mkdirSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {emptyProject, project, legacyProject} from "../helpers/packed.mjs";
import {snapshot, ready} from "../helpers/core-public.mjs";

const create = ["create","--name","Clock","--slug","clock","--issue","TASK-1"];
const confirm = view=>["--operation-id",view.operationId,"--digest",view.digest];
function spec(cwd) {
  mkdirSync(join(cwd,"openspec/changes"),{recursive:true});
  writeFileSync(join(cwd,"openspec/config.yaml"),"schema: spec-driven\n# Manual\n");
}

test("init и create v6 сохраняют конфигурацию OpenSpec, просмотр требует отдельного подтверждения",()=>{
  const {run,cwd,git}=emptyProject();
  spec(cwd);
  git("add","openspec");
  const original=snapshot(cwd);
  assert.equal(run(create,2).reasons[0].code,"PROJECT_MISSING");
  const preview=run(["init","--dry-run"]);
  assert.deepEqual(preview.files,[".planstage/core.yaml"]);
  assert.equal(run(["init","--interactive"],0,"n\n").cancelled,true);
  assert.deepEqual(snapshot(cwd),original);
  const init=run(["init","--revision",preview.revision]);
  assert.equal(init.schemaVersion,6);
  assert.equal(run(["init"],1).reasons[0].code,"CONFIG_OCCUPIED");
  const before=snapshot(cwd);
  const view=ready(run(create));
  assert.equal(view.binding.schema,"spec-driven");
  assert.deepEqual(view.diff.map(row=>row.path),[".openspec.yaml"]);
  assert.deepEqual(snapshot(cwd),before);
  const apply=[...create,...confirm(view)];
  const saved=ready(run(apply));
  assert.deepEqual(run(apply),saved);
  assert.equal(run([...apply,"--type","bugfix"],1).reasons[0].code,"OPERATION_CONFLICT");
  assert.equal(run(create,1).reasons[0].code,"CHANGE_REGISTERED");
  const status=ready(run(["core","status"],0,'{"id":"clock"}'));
  assert.equal(status.plan.version,6);
  assert.equal(status.plan.status,"draft");
  assert.equal(status.plan.title,"Clock");
  assert.equal(status.plan.goal,"TASK-1");
  assert.deepEqual(status.stamp,saved.stamp);
  assert.equal(readFileSync(join(cwd,"openspec/config.yaml"),"utf8"),"schema: spec-driven\n# Manual\n");
  assert.ok(existsSync(join(cwd,"openspec/changes/clock/.openspec.yaml")));
  for(const path of ["docs/plans",".planstage/config.yaml",".git/planstage-v5"])
    assert.equal(existsSync(join(cwd,path)),false);
  const graph={units:[{id:"A",kind:"stage",criterion:"Clock works"}]};
  writeFileSync(join(cwd,"openspec/changes/clock/tasks.md"),"## 1. Clock\n- [ ] 1.1 Start clock\n");
  const input={id:"clock",expected:saved.stamp,graph};
  const {operationId,digest}=ready(run(["core","prepare-graph","--preview"],0,JSON.stringify(input)));
  const prepared=ready(run(["core","prepare-graph","--apply"],0,JSON.stringify({...input,operationId,digest})));
  const updated=ready(run(["core","status"],0,'{"id":"clock"}'));
  assert.equal(updated.plan.title,"Clock");
  assert.equal(updated.plan.goal,"TASK-1");
  assert.deepEqual(updated.stamp,prepared.stamp);
  assert.equal(updated.materials[0].unitId,"A");
  assert.equal(updated.tasks[0].description,"1.1 A Start clock");
  assert.equal(updated.tasks[0].sha256,updated.materials[0].sha256);
  const activate=JSON.stringify({id:"clock",expected:prepared.stamp});
  assert.equal(run(["core","activate","--preview"],2,activate).reasons[0].code,"SESSION_REQUIRED");
  assert.match(run(["create","--interactive"],2).errors[0].message,/Core/);
  assert.match(run(["create","--help"]).help,/OpenSpec/);
  const help=run(["core","--help"]).help;
  assert.match(help,/PLANSTAGE_SESSION/);
  assert.doesNotMatch(help,/migrate|clients|sync\b/);
});

test("Просмотр v6 связывает подтверждение с запросом, настройками и выбором схемы",()=>{
  const {run,cwd}=emptyProject();
  spec(cwd);
  run(["init","--schema","standard"],2);
  run(["init","--schema-version","6","--schema-version","4"],2);
  run(["init","--schema-version","6","--language","ru"]);
  const args=[...create,"--schema-version=6","--dry-run"];
  const view=ready(run(args));
  const apply=[...create,...confirm(view)];
  assert.equal(run([...apply,"--type","bugfix"],1).reasons[0].code,"STALE_CHANGE");
  appendFileSync(join(cwd,".planstage/core.yaml"),"\n# edit\n");
  assert.equal(run(apply,1).reasons[0].code,"STALE_CHANGE");
  assert.equal(existsSync(join(cwd,"openspec/changes/clock")),false);
  const next=ready(run([...args,"--schema","spec-driven"]));
  assert.equal(run([...create,...confirm(next)],1).reasons[0].code,"STALE_CHANGE");
  const result=ready(run([...create,"--schema","spec-driven",...confirm(next)]));
  assert.equal(result.stamp.generation,1);
});

test("Прежние параметры не включают запись. Явный init v6 рядом с v2 и v4 не импортирует документы",()=>{
  for(const setup of [project,legacyProject]) {
    const {run,cwd,create:previous}=setup();
    const old=run(previous);
    const path=join(cwd,old.path),original=readFileSync(path);
    spec(cwd);
    const before=snapshot(cwd);
    for(const args of [create,[...create,"--dry-run"]])
      assert.equal(run(args,1).reasons[0].code,"UNSUPPORTED_FORMAT");
    for(const extra of [["--composition","{}"],["--actor","alice"],["--schema-version","3"],
      ["--schema-version","5"],["--base","main"],["--schema-version","4","--schema-version=6"]])
      assert.ok(run([...create,...extra],2).errors.length);
    run(["core","migrate","apply","--isolated-copy"],2,"{}");
    assert.deepEqual(snapshot(cwd),before);
    assert.equal(run(["init","--schema-version","6"]).schemaVersion,6);
    const list=ready(run(["core","list"]));
    assert.deepEqual(list.plans,[]);
    assert.ok(list.skipped.some(row=>row.path===old.path));
    ready(run([...create,...confirm(ready(run(create)))]));
    assert.deepEqual(readFileSync(path),original);
  }
});

test("Потеря конфигурации при наличии реестра запрещает автоматическое создание",()=>{
  const {cwd,run}=project();
  unlinkSync(join(cwd,".planstage/config.yaml"));
  const before=snapshot(cwd);
  for(const args of [create,["init"],["init","--schema-version","6"]]) {
    const result=run(args,2);
    assert.equal(result.status,"UNKNOWN");
    assert.equal(result.reasons[0].code,"REGISTRY_UNAVAILABLE");
  }
  assert.deepEqual(snapshot(cwd),before);
});
