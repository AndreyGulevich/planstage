import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync,readFileSync,symlinkSync } from "node:fs";
import { join } from "node:path";
import { hash, scenario } from "../helpers/scenario.mjs";
import { fixture } from "./accept-fixture.mjs";

test("Повреждённый файл next не раскрывает фрагменты доказательств", async () => {
  const {root,run,id}=await scenario();
  for (const [keys,raw] of [[[id],"PRIVATE_VALUE invalid"], [[], '{"byPlan":PRIVATE_VALUE}']]) {
    writeFileSync(join(root,"proof.json"),raw);
    const result=run(["next",...keys,"--verified","--file","proof.json"],2);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
    assert.deepEqual([result.status,result.partial,result.next,result.failed],["UNKNOWN",true,null,[id]]);
  }
});

test("next и why разделяют решение и коды, обычная подсказка остаётся прежней",async()=>{
  const {run,id}=await scenario();
  assert.equal(run(["next",id]).next,null);
  assert.equal(run(["next",id,"--verified"],1).status,"BLOCKED");
  const args=["--file","proof.json"];
  const choice=run(["next",id,"--verified",...args]);
  const why=run(["why",id,"ST-02",...args]);
  assert.equal(choice.next,"ST-02");
  assert.match(why.eligibilityDigest,/^[a-f0-9]{64}$/);
  for(const key of ["revision","eligibilityDigest","reasons","dependencies","status"]) assert.deepEqual(choice[key],why[key]);
  assert.doesNotMatch(JSON.stringify([choice,why]),/private\.log|PRIVATE_LOG/);
  run(["next",id,...args],2);
});
test("Приоритет и дата задают порядок, частичный каталог исключает выбор",async()=>{
  const {root,run,file,id}=await scenario();
  const text=readFileSync(file,"utf8").replace("Committed","Pending");
  writeFileSync(file,text);
  const add=(slug,extra="")=>writeFileSync(join(root,"docs/plans/active/"+slug+".md"),
    text.replace(id,id+"-"+slug.toUpperCase()).replace("P2","P1"+extra));
  add("a");add("z","\n- **Следующий пересмотр:** 2026-01-01");
  const query=["next","--verified"];
  assert.equal(run(query).id,id+"-Z");
  const duplicate=join(root,"docs/plans/completed/other.md");
  writeFileSync(duplicate,text.replace("active","completed"));
  assert.equal(run(query,2).next,null);
  run(["why",id,"ST-01"],2);
  writeFileSync(duplicate,"<!-- hidden -->\n"+text.replace("active","completed"));
  run(query,2);
  writeFileSync(duplicate,"# Unknown\n");
  assert.equal(run(query,2).partial,true);
  symlinkSync(file,join(root,"docs/plans/completed/unreadable.md"));
  run(query,2);
});

test("Общий slug в разных областях требует полного ID",async()=>{
  const {installed}=await import("../helpers/scenario.mjs");
  const {mkdirSync}=await import("node:fs");
  const {root,id,path,file}=await scenario();
  const other=join(root,"sdk",path);
  mkdirSync(join(other,".."),{recursive:true});
  writeFileSync(other,readFileSync(file,"utf8").replace(id,id+"-SDK"));
  const api=(await installed()).createPlanStage({root,config:{scopes:{
    app:{plans:"docs/plans"},sdk:{root:"sdk",plans:"sdk/docs/plans"}
  }}});
  await assert.rejects(api.verifiedNext("timer"));
  assert.equal((await api.verifiedNext(id,"proof.json")).next,"ST-02");
});

test("Проверенный выбор отказывает при неверном ID в архиве",async()=>{
  const {root,run,file,id}=await scenario();
  const archived=readFileSync(file,"utf8").replace(id,"invalid").replace("active","completed");
  writeFileSync(join(root,"docs/plans/completed/bad.md"),archived);
  assert.equal(run(["next",id,"--verified","--file","proof.json"],2).partial,true);
});

test("doctor и проверка относительно базы различают прежние и новые ошибки каталога",async()=>{
  const {api,root,run,file,git,id}=await scenario();
  const text=readFileSync(file,"utf8").replace("feature","`feature`");
  writeFileSync(file,text);
  assert.equal(api.list({type:"feature"})[0].id,id);
  assert.deepEqual(run(["doctor"]).errors,[]);
  const index=join(root,"docs/plans/active/README.md");
  writeFileSync(index,"# Active\n");
  writeFileSync(file,text+"\n[broken](missing.md)\n");
  git("add","docs");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Old issues");
  const check=["check","--all","--base","HEAD"];
  const {legacy}=run(check);
  for(const code of ["MISSING_POINTER","BROKEN_LINK"]) assert.ok(legacy.some(i=>i.code===code&&i.path&&i.fix));
  const invalid=text.replace("P2","P2\n- **Следующий пересмотр:** 2026-02-31");
  writeFileSync(file,invalid);
  assert.ok(run(check,1).errors.some(e=>e.code==="INVALID_DATE"));
  assert.deepEqual(run(["doctor"],1).errors,JSON.parse(JSON.stringify(api.doctor().errors)));
  assert.equal(readFileSync(file,"utf8"),invalid);
  const unknown=text.replace("schemaVersion: 2","schemaVersion: 9");
  writeFileSync(file,unknown);
  assert.throws(()=>api.write(id,{revision:api.locate(id).revision,section:"scope",input:"Change"}));
  assert.equal(readFileSync(file,"utf8"),unknown);
});

for (const query of ["next", "why", "context"]) test("Повтор ID во время запроса отменяет " + query, async t => {
  const { api, id, path, put, body, stage, provider, evidence } = fixture(t, "github");
  const text = body.replace(stage, stage + "\n| ST-02 | next | ST-01 | 1 | 0 | 1 | - | Pending |")
    .replace("test | Passed", "ST-01 | Passed");
  put(path, text);
  evidence.records[0].revision = hash(text);
  const choice = await api.verifiedNext(id, evidence);
  assert.equal(choice.next, "ST-02");
  const inspect = provider.inspect.bind(provider);
  provider.inspect = async request => {
    put("docs/plans/completed/other.md", text.replace("active", "completed"));
    return inspect(request);
  };
  if (query === "next") {
    const result = await api.verifiedNext(id, evidence);
    assert.deepEqual([result.status, result.partial, result.next], ["UNKNOWN", true, null]);
  } else {
    await assert.rejects(query === "why" ? api.eligibility(id, "ST-02", evidence)
      : api.verifiedContext(id, "ST-02", { ...choice, evidence }), /каталог/i);
  }
});

test("Общий выбор замечает изменение уже проверенного плана", async t => {
  const { api, id, put, body, provider, evidence } = fixture(t, "github");
  const other = api.create({ name:"A", slug:"a", issue:"A", base:"main" });
  const first = body.replace(id, other.id).replace("Merged", "Pending");
  put(other.path, first);
  const inspect = provider.inspect.bind(provider);
  provider.inspect = async request => {
    put(other.path, first.replace("Pending", "Blocked"));
    return inspect(request);
  };
  const result = await api.verifiedNext(undefined, evidence);
  assert.deepEqual([result.status, result.next], ["UNKNOWN", null]);
});

test("Заблокированный план не означает завершения всех этапов", async () => {
  const { api, id, run, record } = await scenario();
  api.transition(id, "block", { revision:record.revision, reason:"Ожидание" });
  assert.equal(run(["next","--verified"], 1).reason, "NO_ACTIVE_PLANS");
  assert.equal(run(["next",id,"--verified"], 1).reason, "NO_ELIGIBLE_STAGE");
});
