import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "./accept-fixture.mjs";
import { revision } from "../../dist/index.js";
import { basename, resolve } from "node:path";
import { execFileSync } from "node:child_process";

test("История приёмки отделена от проверки актуальной редакции", async t => {
  const { api,id,options,provider,get } = fixture(t,"gitlab");
  const {previewDigest, revision} = await api.complete(id,options);
  const apply = { ...options, dryRun:false, previewDigest };
  provider.run++;
  await assert.rejects(api.complete(id,apply));
  provider.run--;
  const result = await api.complete(id,apply);
  assert.equal(result.revision,revision);
  assert.equal(api.locate(id).revision,revision);
  const history = api.receipt(id);
  assert.equal(history.receipt.sourceRevision,options.revision);
  assert.equal(history.receipt.resultRevision,revision);
  assert.equal(history.receipt.previewDigest,previewDigest);
  assert.doesNotMatch(get(history.path),/NEVER|LOG_SECRET/);
  assert.equal((await api.delivery(id,options.evidence)).status,"BLOCKED");
  await assert.rejects(api.complete(id,apply));
});

test("Нестроковое действие не обходит обязательную приёмку", t => {
  const { api,id,options } = fixture(t);
  assert.throws(() => api.transition(id,["complete"],options));
});

test("Занятый путь и изменённый протокол отклоняются",async t => {
  const { api,id,options,get,put,root } = fixture(t,"manual");
  const { previewDigest,files } = await api.complete(id,options);
  const target = files.at(-1);
  const {mkdirSync,unlinkSync} = await import("node:fs");
  mkdirSync(root + "/" + target.slice(0,target.lastIndexOf("/")),{ recursive:true });
  put(target,"user data");
  const apply = { ...options, dryRun:false, previewDigest };
  await assert.rejects(api.complete(id,apply));
  assert.equal(get(target),"user data");
  unlinkSync(root + "/" + target);
  await api.complete(id,apply);
  const history = api.receipt(id);
  assert.ok(history.limitations.length);
  put(target,JSON.stringify({ ...history.receipt,sourceRevision:"f".repeat(64) }));
  assert.throws(() => api.receipt(id));
});

test("История доступна по редакции закрытия после переноса связанного плана", async t => {
  const { api, root, id, body, path, put, options, record, get } = fixture(t);
  const other = api.create({ name:"B", slug:"other", issue:"B", base:"main" });
  const text = body.replace("goal\n", "goal [B](" + basename(other.path) + ")\n");
  put(path, text);
  const input = { ...options, revision:revision(text), evidence:{ records:[{ ...record, revision:revision(text) }] } };
  const { previewDigest } = await api.complete(id, input);
  const closed = await api.complete(id, { ...input, dryRun:false, previewDigest });
  const history = api.receipt(id);
  const original = get(history.path);
  api.transition(other.id, "verify", { to:"verifying", revision:other.revision, reason:"Проверка" });
  assert.throws(() => api.receipt(id), /протокол/);
  const prior = api.receipt(id, { revision:closed.revision });
  assert.equal(prior.matchesCurrent, false);
  assert.equal(prior.currentRevision, api.locate(id).revision);
  assert.equal(prior.revision, closed.revision);
  assert.equal(get(history.path), original);
  const cli = execFileSync(process.execPath, [resolve("bin/planstage.mjs"), "receipt", id,
    "--revision", closed.revision, "--json"], { cwd:root, encoding:"utf8" });
  assert.deepEqual(JSON.parse(cli), prior);
  put(history.path, original.replace(previewDigest, "0".repeat(64)));
  assert.throws(() => api.receipt(id, { revision:closed.revision }));
});

test("Протокол Enterprise связывает две редакции и доверенный просмотр с составом MR",async()=>{
  const {verifyClosure}=await import("../../dist/application/complete.js");
  const {snapshotDigest:hash}=await import("../../dist/index.js");
  const id="PLAN-20261213-CLOSE",scope="sdk",strategy={delivery:"mr",target:"next"};
  const old={id,text:"before",path:"a"},next={id,text:"after",path:"b"};
  const before=new Map([["a",old.text]]),after=new Map([["b",next.text]]);
  const path="docs/receipts/"+id+"/"+revision(next.text)+".json";
  const project={owners:new Map([[scope,{dir:"docs"}]])};
  const files=[{path:"a",before:revision(old.text),after:null},{path:"b",before:null,after:revision(next.text)}];
  const body={version:2,rulesVersion:2,id,scope,strategy,sourceRevision:revision(old.text),resultRevision:revision(next.text),
    inputDigest:"a".repeat(64),checks:[{stage:"ST-01"}],facts:[{approval:true}],date:"2026-12-13",reason:"test",files};
  function sign() {
    const previewDigest=hash({action:"complete",inputDigest:body.inputDigest,reason:body.reason,date:body.date,
      files:[...files,{path,before:null,after:hash(body)}]});
    const signed={...body,previewDigest,observedAt:"2026-12-13T00:00:00.000Z"};
    after.set(path,JSON.stringify({...signed,checksum:hash(signed)}));
    return previewDigest;
  }
  const digest=sign();
  const verify=()=>verifyClosure(project,scope,old,next,strategy,before,after,["a","b",path]);
  assert.throws(verify);
  project.hooks={closure:()=>digest};
  assert.equal(verify(),path);
  after.set("b","changed");
  assert.throws(verify);
  after.set("b",next.text);
  body.facts[0].approval=false;
  sign();
  assert.throws(verify);
  after.delete(path);
  assert.throws(verify);
});

test("По редакции до миграции доступен прежний протокол переносимого плана", async t => {
  const {api,id,options,put} = fixture(t);
  const {snapshotDigest:hash} = await import("../../dist/index.js");
  const {previewDigest} = await api.complete(id,options);
  await api.complete(id,{...options,dryRun:false,previewDigest});
  const current = api.receipt(id);
  const {scope,strategy,checksum,observedAt,previewDigest:currentDigest,...body} = current.receipt;
  body.version = body.rulesVersion = 1;
  // До обновления переносимые планы со стратегией также получали протокол 1.
  const path = current.path;
  const files = [...body.files,{path,before:null,after:hash(body)}].sort((a,b)=>a.path < b.path ? -1 : 1);
  const signed = {...body,observedAt,previewDigest:hash({action:"complete",inputDigest:body.inputDigest,
    reason:body.reason,date:body.date,files})};
  put(path,JSON.stringify({...signed,checksum:hash(signed)}));
  assert.equal(api.receipt(id).receipt.version,1);
  put(api.locate(id).path,api.locate(id).text+"\n");
  const history = api.receipt(id,{revision:body.resultRevision});
  assert.equal(history.matchesCurrent,false);
  assert.equal(history.receipt.version,1);
  put(path,JSON.stringify({...history.receipt,reason:"changed"}));
  assert.throws(()=>api.receipt(id,{revision:body.resultRevision}));
});
