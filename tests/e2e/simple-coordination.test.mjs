import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bin, emptyProject, legacyProject } from "../helpers/packed.mjs";
import { installed } from "../helpers/scenario.mjs";
import { sections } from "../helpers/sections.mjs";

test("Кандидат 0.16.0-alpha.6 создаёт v4 без ручных ID и возвращает точный протокол",async()=>{
  const { run,cwd,git } = emptyProject();
  const init = run(["init", "--schema-version", "4", "--agents", "none", "--non-interactive"]);
  assert.equal(init.registry.protocol, 3);
  const create = ["create","--schema-version","4", "--name", "Clock", "--slug", "clock", "--issue", "TASK-1"];
  const created = run(create);
  assert.match(created.actor, /^wt-[0-9a-f]{24}$/);
  assert.ok(created.operationId);
  assert.equal(run(["operations"]).operations.some(op => op.operationId === created.operationId), true);
  const pkg=await installed();
  assert.equal(pkg.version,"0.16.0-alpha.6");
  const {id,actor,operationId}=created,api=pkg.createPlanStage({root:cwd});
  assert.equal(api.locate(id).schemaVersion,4);
  const retry=[...create,"--operation-id",operationId];
  assert.deepEqual(run(retry),created);
  await api.workspace.selectActor("bob");
  assert.deepEqual(run(retry,1).reasons,["OPERATION_CONFLICT"]);
  const found=run(["operations"]).operations.find(op=>op.operationId===operationId);
  assert.equal(found.actor,actor);
  assert.deepEqual(run([...retry,"--actor",found.actor]),created);
  await api.workspace.selectActor(actor);
  const {limits,evidence,traceability,...initial}=sections(1);
  let current=created;
  function write(section,body,...extra) {
    current=run(["write",id,section,"--revision",current.localRevision,"--file","-",...extra],0,body);
  }
  for(const [key,value] of Object.entries(initial)) write(key,value);
  run(["publish-basis",id,"--revision",current.localRevision]);
  const stage="ST-01";
  current=run(["claim",id,"--stage",stage,"--revision",current.localRevision]);
  function advance(value,...extra) {
    write("stages",initial.stages.replace("- | Pending",value),"--stage",stage,
      "--assignment-version",String(current.assignmentVersion),...extra);
  }
  advance("- | In progress");
  advance("- | Review");
  writeFileSync(join(cwd,"clock.mjs"),'import assert from "node:assert/strict";\nassert.equal(1+1,2);\nconsole.log("CHECK-01 passed");\n');
  git("add","clock.mjs");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Check clock");
  const input=git("rev-parse","HEAD");
  assert.match(input,/^[a-f0-9]{40}$/);
  const output=execFileSync(process.execPath,["clock.mjs"],{cwd});
  const log="clock.log",file="proof.json";
  writeFileSync(join(cwd,log),output);
  const proof=revision=>writeFileSync(join(cwd,file),JSON.stringify({records:[{plan:id,stage,input,revision,
    log,digest:pkg.revision(output),source:"commit",check:"CHECK-01",author:actor,limitations:[],result:"passed"}]}));
  const delivered=input+" | Committed";
  const future=pkg.revision(api.locate(id).text.replace("- | Review",delivered));
  proof(future);
  advance(delivered,"--evidence",file);
  assert.equal(current.localRevision,future);
  run(["release",id,"--stage",stage,"--assignment-version",String(current.assignmentVersion)]);
  write("checks",initial.checks.replace("Pending","Passed"));
  const source=current.localRevision;
  assert.notEqual(source,future);
  const publish=["publish-basis",id,"--revision",source,"--file",file];
  assert.ok(run(publish,1).reasons.includes("UNVERIFIED_DELIVERY"));
  proof(source);
  run(publish);
  assert.equal(run(["acceptance",id,"--file",file]).status,"READY");
  const close=["complete",id,"--revision",source,"--reason","Проверено","--file",file];
  const preview=run([...close,"--dry-run"]);
  const apply=[...close,"--digest",preview.previewDigest];
  const closed=run(apply);
  const result=run(["receipt",id,"--revision",closed.localRevision]);
  assert.equal(result.matchesCurrent,true);
  const receipt=result.receipt;
  assert.equal(receipt.id,id);
  assert.equal(receipt.sourceRevision,source);
  assert.equal(receipt.resultRevision,closed.localRevision);
  assert.equal(receipt.previewDigest,preview.previewDigest);
  assert.equal(receipt.checks[0].input,input);
  assert.equal(receipt.checks[0].digest,pkg.revision(output));
  assert.deepEqual(run([...apply,"--operation-id",closed.operationId]),closed);
});

test("Две связанные копии получают разные ID и только одно назначение",async()=>{
  const {cwd,git,run}=emptyProject();
  run(["init","--schema-version","4","--non-interactive","--agents","none","--schema","strict"]);
  const {id,localRevision}=run(["create","--schema-version","4","--name","Clock","--slug","clock","--issue","TASK-1",
    "--sections",JSON.stringify(sections(1)),"--stage-files",JSON.stringify({"ST-01":["clock.mjs"]})]);
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Plan clock");
  const other=cwd+"-other";
  git("worktree","add","-q","-b","other",other);
  run(["publish-basis",id,"--revision",localRevision]);
  const claim=async root=>{
    const args=[bin,"claim",id,"--stage","ST-01","--revision",localRevision,"--json"];
    const env={PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:""};
    const {stdout}=await promisify(execFile)(process.execPath,args,{cwd:root,env}).catch(error=>{
      assert.equal(error.code,1,error.stdout+error.stderr);
      return error;
    });
    return JSON.parse(stdout);
  };
  const outcomes=await Promise.all([claim(cwd),claim(other)]);
  assert.notEqual(outcomes[0].actor,outcomes[1].actor);
  assert.deepEqual(outcomes.map(o=>o.status).sort(),["BLOCKED","READY"]);
  const {assignments}=run(["assignments",id]);
  assert.equal(assignments.length,1);
  assert.equal(assignments[0].actor,outcomes.find(o=>o.status==="READY").actor);
});

test("Прежний v2 без реестра остаётся локальным, устаревшие входы отклонены",async()=>{
  const {cwd,create,run}=legacyProject();
  const pkg=await installed();
  const api=pkg.createPlanStage({root:cwd});
  assert.equal(api.locate(run(create).id).schemaVersion,2);
  assert.throws(()=>pkg.createPlanStage({root:cwd,authority:{}}),/authority/);
  assert.equal(api.managed.enroll,undefined);
  assert.equal(api.managed.upgradeRegistry,undefined);
  const help=run(["--help"]).help;
  for (const command of ["enroll","upgrade-registry"]) {
    assert.equal(help.includes(command),false);
    const {errors}=run([command,"--actor","alice"],2);
    assert.equal(errors.length,1);
    const [{message}]=errors;
    assert.ok(message.includes(command));
    assert.match(message,/удалена/);
    assert.match(message,/planstage init/);
    assert.match(message,/прежний клиент/);
    const plain=spawnSync(process.execPath,[bin,command],{cwd,encoding:"utf8"});
    assert.equal(plain.status,2);
    assert.equal(plain.stdout,"");
    assert.equal(plain.stderr.trim(),message);
  }
});
