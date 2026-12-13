import {test} from "node:test";
import assert from "node:assert/strict";
import {legacy,mapping} from "../helpers/legacy-delivery.mjs";
import {migrateDelivery} from "../../dist/application/migrate-delivery.js";

test("Перенос требует полную карту и сохраняет обе области, формат, BOM, CRLF и материалы", t=>{
  const {root,files,head,git,read}=legacy(t);
  const input=migrateDelivery(root,{inventory:true});
  assert.equal(input.head,head);
  assert.deepEqual(input.plans.map(p=>[p.scope,p.draft]),[["clients",true],["sdk",true]]);
  assert.ok(input.inventory.some(f=>f.path.endsWith("old.bin") && f.sha256.length===64));
  const map=mapping(input);
  for(const plans of [[],[map.plans[0],map.plans[0]],map.plans.map(p=>({...p,revision:"bad"}))])
    assert.throws(()=>migrateDelivery(root,{map:{...map,plans}}),/карт/i);
  const before=read(files[0]), pointer=read(files[1]);
  const preview=migrateDelivery(root,{map,dryRun:true});
  assert.equal(preview.previewDigest,migrateDelivery(root,{map}).previewDigest);
  assert.equal(git("status","--short"),"");
  migrateDelivery(root,{map,apply:true,previewDigest:preview.previewDigest});
  assert.equal(read(files[0]).split("# Test")[1],before.split("# Test")[1]);
  assert.match(read(files[0]),/^\uFEFF---\r\n/);
  assert.equal(read(files[1]),pointer);
  assert.match(read(files[1].slice(0,-3)+"/plan.md"),/schemaVersion: 2/);
  assert.deepEqual(migrateDelivery(root,{map}).changes,[]);
});
test("Скрытый или потерянный паспорт не позволяет исключить план из карты",t=>{
  const {root,write,save}=legacy(t);
  write("docs/plans/active/missing.md","# Lost\n");
  save();
  const report=migrateDelivery(root,{inventory:true});
  assert.match(report.blockers.join(" "),/missing.md/);
  assert.throws(()=>migrateDelivery(root,{map:mapping(report)}),/missing.md/);
});

test("Семнадцать исторических коммитов в verifying нельзя выдать за поставку MR",t=>{
  const {root,files,read,git,write,save}=legacy(t);
  const old=files[0],file=old.replace("/active/","/verifying/");
  const proof=git("rev-parse","HEAD");
  const stages=Array.from({length:17},(_,i)=>
    "| ST-"+String(i+1).padStart(2,"0")+" | Work | Нет | 1 | 0 | 1 | "+String(i+1).padStart(40,"0")+" | Committed |").join("\r\n");
  write(file,read(old).replace("Статус:** active","Статус:** verifying")
    .replace("codex/plan-clients","codex/plan-clients !1 "+proof).replace("## 18.",stages+"\r\n\r\n## 18."));
  git("rm","-q",old);
  write("docs/plans/active/README.md","# Active");
  write("docs/plans/verifying/README.md","[Test](clients.md)");
  save();
  const report=migrateDelivery(root,{inventory:true});
  const plan=report.plans.find(p=>p.path===file);
  assert.equal(plan.status,"verifying");
  assert.equal(plan.stages.length,17);
  assert.equal(plan.proposal,undefined);
  const map=mapping(report);
  const item=map.plans.find(p=>p.path===file);
  item.history={plan:proof,target:"next",stageTarget:"next",stages:plan.stages.map(s=>({id:s.id,sha:s.commit}))};
  assert.throws(()=>migrateDelivery(root,{map}),/история/);
  item.strategy.delivery="commit";
  assert.throws(()=>migrateDelivery(root,{map}),/delivery/);
  assert.equal(git("status","--short"),"");
});

test("Опись сохраняет статусы, отдельные документы legacy и их прежние ошибки",t=>{
  const {root,read,write,save,files}=legacy(t);
  const clients=read(files[0]);
  for (const status of ["blocked","cancelled","verifying","completed"]) {
    const dir="docs/plans/"+(status==="blocked"?"active":status);
    write(dir+"/"+status+".md",clients.replace("CLIENTS",status.toUpperCase()).replace("Статус:** active","Статус:** "+status));
    write(dir+"/README.md","["+status+"]("+status+".md)\n");
  }
  write("docs/plans/active/legacy.md", clients.replace("feature","legacy").replace("CLIENTS","LEGACY")+"\n[Lost](missing.md)\n");
  save();
  const report=migrateDelivery(root,{inventory:true});
  assert.deepEqual(report.blockers,[]);
  assert.deepEqual(new Set(report.plans.map(p=>p.status)),new Set(["active","blocked","cancelled","verifying","completed"]));
  assert.equal(report.plans.find(p=>!p.feature).diagnostics[0].code,"BROKEN_LINK");
  assert.throws(()=>migrateDelivery(root,{map:mapping(report)}),/история/);
});
test("Следы прежнего согласования в Git запрещают выдавать документ за новый черновик",t=>{
  const {root,write,save,git}=legacy(t);
  const path="docs/feature-assets/clients/mr/plan.md";
  write(path,"Описание старого согласования");
  save();
  git("rm",path);
  save();
  const report=migrateDelivery(root,{inventory:true});
  assert.equal(report.plans.find(p=>p.scope==="clients").draft,false);
  assert.throws(()=>migrateDelivery(root,{map:mapping(report)}),/история/);
});
test("Пятиколоночное основание Group остаётся частью истории и не создаёт вторую поставку", t=>{
  const {root,files,read,write,save}=legacy(t);
  const rows=["| ST-01 | Group | Нет | 500 | 0 |",
    "| ST-01 | Group | Нет | 500 | 0 | 500 | Нет | Group |",
    "| ST-01.1 | A | Нет | 250 | 0 | 250 | Нет | Pending |",
    "| ST-01.2 | B | ST-01.1 | 250 | 0 | 250 | Нет | Pending |"];
  write(files[0],read(files[0]).replace("## 18.",rows.join("\r\n")+"\r\n\r\n## 18."));
  save();
  const report=migrateDelivery(root,{inventory:true});
  assert.deepEqual(report.blockers,[]);
  assert.deepEqual(report.plans[0].stages.map(s=>s.id),["ST-01","ST-01.1","ST-01.2"]);
  assert.equal(report.plans[0].draft,true);
});

test("Последняя поставка может совпадать с вершиной эпика",t=>{
  const {root,head,files,read,write,save}=legacy(t);
  write("client.js","delivered");
  const tip=save();
  write(files[0],read(files[0]).replace("codex/plan-clients","codex/plan-clients !1 "+head)
    .replace("## 18.","| ST-01 | A | Нет | 1 | 0 | 1 | !2 "+tip+" | Merged |\r\n\r\n## 18."));
  save();
  const map=mapping(migrateDelivery(root,{inventory:true}));
  map.config.planDelivery={allowed:["direct-mr","epic-mr"],epicMerge:["mr"]};
  const item=map.plans.find(p=>p.scope==="clients");
  item.strategy={target:"next",delivery:"mr",epic:"epic/a",epicMerge:"mr"};
  item.history={plan:head,target:"next",stageTarget:"epic/a",tip,stages:[{id:"ST-01",sha:tip,mr:"2"}]};
  assert.ok(migrateDelivery(root,{map}).previewDigest);
  item.history.stages[0].approval={iid:1,sha:tip};
  assert.throws(()=>migrateDelivery(root,{map}),/история/);
});

for (const repeat of ["MR","SHA"]) test("Перенос отклоняет повтор "+repeat+" в независимых этапах",t=>{
  const {root,head,files,read,write,save}=legacy(t);
  write("client.js","one");
  const first=save();
  write("client.js","two");
  const second=save();
  const stages=[{id:"ST-01",sha:first,mr:"2"},
    {id:"ST-02",sha:repeat==="SHA"?first:second,mr:repeat==="MR"?"2":"3"}];
  const rows=stages.map(s=>"| "+s.id+" | A | Нет | 1 | 0 | 1 | !"+s.mr+" "+s.sha+" | Merged |");
  write(files[0],read(files[0]).replace("codex/plan-clients","codex/plan-clients !1 "+head)
    .replace("## 18.",rows.join("\r\n")+"\r\n\r\n## 18."));
  save();
  const map=mapping(migrateDelivery(root,{inventory:true}));
  map.plans.find(p=>p.scope==="clients").history={plan:head,target:"next",stageTarget:"next",stages};
  assert.throws(()=>migrateDelivery(root,{map}),/повтор/i);
});

test("Смешанный переносимый профиль сохраняет эпик v2 и переносит составной план v1 в другой области",t=>{
  const {root,files,config,write,read,save,git}=legacy(t);
  write(".planstage/schemas/team/schema.yaml","version: 1\nextends: standard\nsections: {}\n");
  write(config,read(config).replace("enterprise","team").replace("delivery: mr","delivery: commit")
    .replace("type: gitlab","type: local").replace("origin/next","next")+
    "planDelivery: {allowed: [direct-commit, epic-commit], epicMerge: [none]}\n");
  const part=files[1].slice(0,-3)+"/plan.md";
  const templates=files.map(path=>path.replace(/[^/]+$/,"_feature-template.md"));
  for (const path of [files[0],part,...templates])
    write(path,read(path).replace("kind:","schema: team\r\nschemaVersion: 1\r\nkind:"));
  const epic={delivery:"commit",target:"next",epic:"epic/a",epicMerge:"none"};
  write(files[0],read(files[0]).replace("schemaVersion: 1","schemaVersion: 2\r\nstrategy: "+JSON.stringify(epic)));
  write(templates[0],read(templates[0]).replace("schemaVersion: 1","schemaVersion: 2"));
  save();
  const report=migrateDelivery(root,{inventory:true});
  assert.deepEqual(report.blockers,[]);
  assert.deepEqual(report.plans[0].strategy,epic);
  assert.deepEqual(report.plans[1].proposal,{delivery:"commit",target:"next"});
  const map=mapping(report);
  map.plans[0].strategy=report.plans[1].proposal;
  map.plans[1].strategy=report.plans[1].proposal;
  assert.throws(()=>migrateDelivery(root,{map}),/карт/);
  map.plans[0].strategy=epic;
  assert.throws(()=>migrateDelivery(root,{map:{...map,plans:[map.plans[0],{...map.plans[1],strategy:{}}]}}),/карт/);
  assert.throws(()=>migrateDelivery(root,{map,trusted:{planDelivery:{allowed:["direct-commit"]}}}));
  const {previewDigest,changes}=migrateDelivery(root,{map,dryRun:true});
  assert.deepEqual(changes.map(c=>c.path).sort(),[config,part,templates[1]].sort());
  assert.equal(git("status","--short"),"");
  const original=read(part);
  const applied=migrateDelivery(root,{map,apply:true,previewDigest});
  assert.equal(read(part).split("# Test")[1],original.split("# Test")[1]);
  assert.match(read(part),/schemaVersion: 2\r\n/);
  assert.match(read(templates[1]),/schemaVersion: 2/);
  const restore=applied.report;
  migrateDelivery(root,{restore,previewDigest:migrateDelivery(root,{restore,dryRun:true}).previewDigest});
  assert.equal(git("status","--short"),"");
});

test("Переносимый каталог без init и шаблона сохраняет GitHub и целевую ветку",t=>{
  const {root,files,config,write,read,save,git}=legacy(t);
  git("rm","-qr","sdk","docs/plans/active/_feature-template.md");
  write(config,"version: 1\nschema: lightweight\nstorage: {plans: docs/plans}\n"+
    "git: {base: origin/next, target: refs/heads/next}\nworkflow: {delivery: pr}\nprovider: {type: github}\n");
  write(files[0],read(files[0]).replace("kind:","schema: lightweight\r\nschemaVersion: 1\r\nkind:"));
  save();
  const report=migrateDelivery(root,{inventory:true});
  assert.deepEqual(report.plans[0].proposal,{delivery:"pr",target:"next"});
  const map=mapping(report);
  map.plans[0].strategy=report.plans[0].proposal;
  const {previewDigest}=migrateDelivery(root,{map,dryRun:true});
  migrateDelivery(root,{map,apply:true,previewDigest});
  assert.match(read(files[0]),/delivery: pr/);
  save();
  assert.deepEqual(migrateDelivery(root,{inventory:true}).changes,[]);
});
