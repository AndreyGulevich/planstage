import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup,connect } from "../helpers/managed.mjs";
import { sections } from "../helpers/sections.mjs";
import { MemoryRegistry } from "../helpers/registry.mjs";

const json = value => JSON.parse(JSON.stringify(value));

test("Команды и диагностика — локальный цикл CLI совпадает с библиотекой", async () => {
  const {root,run,api,m} = setup();
  const help = run(["--help"]).help;
  for (const command of ["enroll","available","claim","handoff","release","assignments","recover","publish-basis","migrate-composition"])
    assert.ok(help.includes("planstage "+command),command);
  writeFileSync(join(root,".planstage/registry.js"),'require("node:fs").writeFileSync("executed","")');
  const actor = ["--actor","alice"];
  const enroll = ["enroll","--project","repo","--mode","declared",...actor];
  const preview = run([...enroll,"--dry-run"]);
  assert.equal(preview.status,"READY");
  run([...enroll,"--operation-id","join","--digest",preview.digest]);
  const data = sections(1);
  const created = run(["create","--slug","clock","--issue","TEST-1","--name","Clock","--base","main",
    "--preset","batch","--type","feature","--schema","strict","--composition",'{"actors":{"mode":"multi-agent"}}',
    "--sections",JSON.stringify(data),"--stage-files",'{"ST-01":["a.ts"]}',...actor,"--operation-id","create"]);
  const {id:plan,localRevision:revision} = created;
  assert.equal(created.status,"READY");
  run(["publish-basis",plan,...actor,"--operation-id","publish","--revision",revision]);
  assert.deepEqual(run(["available",plan,...actor]),json(await m.available({plan,actor:"alice"})));
  assert.deepEqual(run(["next",plan,...actor]),json(await api.next(plan,{actor:"alice"})));
  for (const [name,code] of [["alice",0],["joe",1],[undefined,2]]) {
    const flags=name?["--actor",name]:[];
    const verified=await api.verifiedNext(plan,undefined,{actor:name});
    assert.deepEqual(run(["next",plan,"--verified",...flags],code),json(verified));
    assert.deepEqual(verified,await api.next(plan,{actor:name}));
  }
  assert.equal(run(["next",plan,"--actor","joe"],1).status,"BLOCKED");
  assert.equal(run(["next",plan],2).status,"UNKNOWN");
  assert.equal(run(["next",plan,...actor,"--actor","joe"],2).errors.length,1);
  const stage = ["--stage","ST-01"];
  assert.equal(run(["claim",plan,...stage,...actor],2).errors.length,1);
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
    "--operation-id","edit","--file","-","--revision",revision];
  const change = api.model(plan).plan.sections.stages.replace("Pending","In progress");
  assert.equal(run([...write,"--actor","bob"],1,change).status,"BLOCKED");
  const edited = run([...write,...actor],0,change);
  assert.equal(edited.assignmentVersion,second.assignmentVersion+1);
  assert.deepEqual(run(["recover",plan,...actor,"--operation-id","edit"]),edited);
  assert.equal(existsSync(join(root,"executed")),false);
});

test("CLI нового процесса не заменяет внешний реестр локальным при возврате v2",async()=>{
  const {root,run,m,create} = setup({registry:new MemoryRegistry()});
  const old = run(create);
  const path = join(root,old.path);
  const before = readFileSync(path,"utf8");
  await connect(m);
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
