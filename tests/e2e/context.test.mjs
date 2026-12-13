import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { scenario } from "../helpers/scenario.mjs";

test("Два запроса привязаны к доказательствам, не читают тела архива и ничего не пишут",async()=>{
  const {root,api,id,file,run,git,prove,record}=await scenario();
  const original=fs.readFileSync(file,"utf8");
  const archived=original.replace("active","completed")+"\n"+"x".repeat(65536);
  const archive=i=>join(root,"docs/plans/completed",i+".md");
  for(let i=0;i<200;i++) fs.writeFileSync(archive(i),archived.replace(id,id+i));
  const before=git("status","--porcelain","--untracked-files=all");
  const {openSync,readSync,readFileSync}=fs;
  const isArchive=path=>String(path).includes("/completed/");
  let bytes=new Map(),full=0;
  const handles=new Map();
  fs.openSync=(path,...args)=>{
    const fd=openSync(path,...args);
    handles.set(fd,isArchive(path)?path:null);
    return fd;
  };
  fs.readSync=(fd,...args)=>{
    const n=readSync(fd,...args),path=handles.get(fd);
    if(path) bytes.set(path,(bytes.get(path)??0)+n);
    return n;
  };
  fs.readFileSync=(path,...args)=>{
    if(isArchive(path)) full++;
    return readFileSync(path,...args);
  };
  syncBuiltinESMExports();
  function check() {
    assert.equal(full,0);
    assert.equal(bytes.size,200);
    assert.ok(Math.max(...bytes.values())<=8192);
    bytes.clear();
  }
  const evidence="proof.json";
  try {
    const next=await api.verifiedNext(id,evidence);
    check();
    const context=await api.verifiedContext(id,"ST-02",{...next,evidence});
    check();
    assert.equal(context.status,"READY");
    assert.equal(context.goal,"Пауза");
    assert.match(context.requirements[0].text,/Таймер 02/);
    assert.match(context.checks[0].text,/ST-02 Время.*Pending/);
    assert.deepEqual(context.checks.map(c=>c.id),["CHECK-02"]);
    assert.deepEqual(context.requirements.map(c=>c.id),["FR-02"]);
    assert.doesNotMatch(JSON.stringify(context),/private\.log|PRIVATE_LOG/);
  } finally { Object.assign(fs,{openSync,readSync,readFileSync}); syncBuiltinESMExports(); }
  assert.equal(git("status","--porcelain","--untracked-files=all"),before);
  const next=run(["next",id,"--verified","--file",evidence]);
  const args=["context",id,next.next,"--revision",next.revision,"--eligibility-digest",next.eligibilityDigest,"--file",evidence];
  assert.equal(run(args).eligibilityDigest,next.eligibilityDigest);
  fs.writeFileSync(join(root,record.log),"changed");
  run(args,2);
  prove("another valid run");
  assert.equal(run(["why",id,next.next,"--file",evidence]).status,"READY");
  run(args,2);
  fs.writeFileSync(archive(1),archived);
  run(["next",id,"--verified","--file",evidence],2);
});

test("Контекст включает условия и вложенные пункты карточек без соседних требований", async () => {
  const { api, id, data, save } = await scenario(2);
  data.stages = data.stages.replace("Committed", "Pending");
  data.requirements = "### FR-01 — Таймер\n\nОстановить через 300 мс.\n\n#### Уточнение\n\nСохранить время.\n\n### FR-02 — Сосед\n\nИное требование.";
  data.checks = "### CHECK-01 — Пауза\n\nПроверить показания.\n\n### CHECK-02 — Сосед\n\nДругая проверка.";
  save();
  const choice = await api.verifiedNext(id);
  const result = await api.verifiedContext(id, "ST-01", choice);
  assert.match(result.requirements[0].text, /Остановить через 300 мс.*Сохранить время/s);
  assert.match(result.checks[0].text, /Проверить показания/);
  assert.doesNotMatch(JSON.stringify(result), /Сосед|Иное требование|Другая проверка/);
});

test("Карточка дополняет строку реестра, сохраняя статус CHECK", async () => {
  const { api, id, data, save, prove } = await scenario(2);
  data.checks += "\n\n### CHECK-02 — Пауза\n\nСравнить отсчёты.";
  data.requirements += "\n\n### FR-02 — Таймер\n\nСохранить остаток.";
  save();
  const evidence = { records:[prove()] };
  const choice = await api.verifiedNext(id, evidence);
  const context = await api.verifiedContext(id, "ST-02", { ...choice, evidence });
  assert.match(context.checks[0].text, /Pending.*Сравнить отсчёты/s);
  assert.match(context.requirements[0].text, /Таймер 02.*Сохранить остаток/s);
});
