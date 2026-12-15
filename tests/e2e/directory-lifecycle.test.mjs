import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync,readFileSync,writeFileSync,existsSync,unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { scenario } from "../helpers/scenario.mjs";
import { fixture } from "./accept-fixture.mjs";
import { revision } from "../../dist/index.js";

for(const split of [false,true]) test("Переходы и возврат, directory="+split,async()=>{
  const {root,api,id,file,path,git}=await scenario();
  const original=readFileSync(file,"utf8");
  const dir=file.slice(0,-3);
  const external=join(root,"note.md");
  writeFileSync(external,"[goal]("+path+"#goal)");
  const migrate=to=>api.migrate(id,{to,revision:api.migrate(id,{to,dryRun:true}).revision});
  if(split) {
    migrate("directory");
    migrate("single");
    assert.equal(readFileSync(file,"utf8"),original);
    const assets=join(dir,"assets");
    mkdirSync(assets,{recursive:true});
    writeFileSync(join(assets,"img.bin"),Buffer.from([0,255,1]));
    writeFileSync(file,original.replace("Раунд","Раунд ![x]("+path.split("/").at(-1).slice(0,-3)+"/assets/img.bin)"));
    migrate("directory");
    writeFileSync(external,readFileSync(external,"utf8")+"\n[stage]("+path.slice(0,-3)+"/stages/ST-01.md)");
    git("add","docs");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Split");
    assert.equal(api.snapshotPlans("HEAD").plans.find(p=>p.id===id).text,api.locate(id).text);
  }
  const go=action=>api.transition(id,action,{reason:"Тест",revision:api.locate(id).revision,...(action==="verify"&&{to:"verifying"})});
  for (const action of ["block","resume","verify","resume","verify","block","resume","cancel"]) {
    const {path:next,status}=go(action);
    assert.equal(api.locate(id).status,status);
    assert.ok(readFileSync(external,"utf8").includes(next+"#goal"));
    if(split) {
      assert.ok(readFileSync(external,"utf8").includes(next.slice(0,-3)+"/stages/ST-01.md"));
      const target=join(root,next.slice(0,-3),"assets/img.bin");
      assert.deepEqual(readFileSync(target),Buffer.from([0,255,1]));
      assert.ok(api.locate(id).text.includes("/assets/img.bin"));
    }
  }
  assert.throws(()=>go("resume"));
});

test("Проверенное завершение, занятый путь и изменённый фрагмент",async()=>{
  const {api,id,file,record}=await scenario(1);
  const plain=await api.graph(id,"proof.json");
  api.migrate(id,{to:"directory",revision:api.migrate(id,{to:"directory",dryRun:true}).revision});
  assert.deepEqual(await api.graph(id,"proof.json"),plain);
  const options={reason:"Итог",revision:record.revision,evidence:"proof.json",dryRun:true};
  const dest=file.replace("/active/","/completed/");
  writeFileSync(dest,"user");
  await assert.rejects(api.complete(id,options));
  assert.equal(readFileSync(dest,"utf8"),"user");
  unlinkSync(dest);
  const preview=await api.complete(id,options);
  const apply={...options,dryRun:false,previewDigest:preview.previewDigest};
  const part=join(file.slice(0,-3),"acceptance.md");
  const saved=readFileSync(part,"utf8");
  writeFileSync(part,saved+"\nManual");
  const refused=await api.complete(id,apply);
  assert.equal(refused.status,"UNKNOWN");
  assert.deepEqual(refused.reasons,["REGISTRY_UNAVAILABLE"]);
  assert.equal(readFileSync(part,"utf8"),saved+"\nManual");
  assert.equal(existsSync(dest),false);
  writeFileSync(part,saved);
  await api.complete(id,apply);
  assert.equal(api.receipt(id).receipt.sourceRevision,record.revision);
  assert.equal(existsSync(file),false);
  assert.equal(existsSync(part),false);
});

function withAsset(t) {
  const f = fixture(t);
  const dir = f.path.slice(0,-3);
  const asset = dir + "/assets/guide.md";
  mkdirSync(join(f.root, dir, "assets"), { recursive:true });
  f.put("docs/plans/active/_note.md", "# Notes\n");
  f.put(asset, "[Notes](../../_note.md#notes)\n");
  const text = f.body.replace("goal\n", "goal [guide](" + basename(dir) + "/assets/guide.md)\n");
  f.put(f.path, text);
  const options = { ...f.options, revision:revision(text), evidence:{ records:[{ ...f.record, revision:revision(text) }] } };
  f.api.migrate(f.id, { to:"directory", revision:f.api.migrate(f.id, { to:"directory", dryRun:true }).revision });
  return { ...f, asset, options };
}

test("Удалённый материал блокирует приёмку и завершение", async t => {
  const { api, id, root, asset, options, get } = withAsset(t);
  const draft = await api.complete(id, options);
  assert.equal(draft.status, "READY");
  unlinkSync(join(root, asset));
  const result = await api.acceptance(id, options.evidence);
  assert.equal(result.status, "BLOCKED");
  assert.ok(result.reasons.includes("BROKEN_LINK"));
  const preview = await api.complete(id, options);
  assert.equal(preview.status, "BLOCKED");
  await assert.rejects(api.complete(id, { ...options, dryRun:false, previewDigest:draft.previewDigest }));
  assert.equal(api.locate(id).status, "active");
  assert.equal(get(".git/agent-plan-create.json"), null);
});

test("При переносе Markdown внутри assets сохраняет внешнюю цель и якорь", async t => {
  const { api, id, asset, options, get } = withAsset(t);
  const { previewDigest } = await api.complete(id, options);
  await api.complete(id, { ...options, dryRun:false, previewDigest });
  assert.equal(get(asset.replace("/active/", "/completed/")), "[Notes](../../../active/_note.md#notes)\n");
  assert.deepEqual(api.doctor().errors, []);
});

for (const split of [false,true]) test("Переходы с BOM и CRLF, directory=" + split, async t => {
  const { api, id, put, path, body, options, record } = fixture(t);
  put(path, "\uFEFF" + body.replaceAll("\n", "\r\n"));
  if (split) api.migrate(id, { to:"directory", revision:api.migrate(id, { to:"directory", dryRun:true }).revision });
  for (const action of ["block","resume","verify"]) {
    api.transition(id, action, { revision:api.locate(id).revision, reason:"Тест", ...(action === "verify" && { to:"verifying" }) });
  }
  const { revision:rev } = api.locate(id);
  const input = { ...options, revision:rev, evidence:{ records:[{ ...record, revision:rev }] } };
  const { previewDigest } = await api.complete(id, input);
  await api.complete(id, { ...input, dryRun:false, previewDigest });
  const doc = api.locate(id);
  assert.equal(doc.status, "completed");
  assert.ok(doc.text.startsWith("\uFEFF---\r\n"));
  assert.doesNotMatch(doc.text, /(?<!\r)\n/);
  assert.equal(doc.text.match(/## PlanStage · История/g).length, 1);
});

test("Приёмка замечает потерянный якорь в связанном материале", async t => {
  const { api, id, put, options } = withAsset(t);
  put("docs/plans/active/_note.md", "# Иное\n");
  const report = await api.acceptance(id, options.evidence);
  assert.equal(report.status, "BLOCKED");
  assert.ok(report.reasons.includes("BROKEN_ANCHOR"));
});

test("Завершение проверяет ссылки, добавленные при переходе", async t => {
  const { api, id, options, get } = fixture(t);
  const input = { ...options, reason:"См. [итог](missing.md)" };
  await assert.rejects(api.complete(id, input), /ссылк/);
  assert.equal(get(".git/agent-plan-create.json"), null);
});
