import { test } from "node:test";
import assert from "node:assert/strict";
import {legacyManifest,legacy,mapping } from "../helpers/legacy-delivery.mjs";
import { migrateDelivery,revision,createPlanStage } from "../../dist/index.js";
import { firstApproval } from "../../dist/validation/snapshot.mjs";
import { roots } from "../../dist/config/roots.mjs";

test("Первое согласование привязано к слитой редакции черновика и его области",t=>{
  const {root,save,read,files:[path]}=legacy(t);
  const map=mapping(migrateDelivery(root,{inventory:true}));
  const preview=migrateDelivery(root,{map,dryRun:true});
  migrateDelivery(root,{map,apply:true,previewDigest:preview.previewDigest});
  const base=save(),text=read(path);
  const {id,scope}=map.plans.find(p=>p.path===path);
  const storage=roots(root,map.config);
  storage.format=map.config;
  const old={id,text,path,owner:storage.owners.get(scope)};
  const entry={id,scope,path,revision:revision(text),sourceRevision:map.plans.find(p=>p.id===id).revision,firstApproval:true};
  const verify=patch=>{
    storage.hooks={transition:q=>{assert.deepEqual(q,{id,scope,path,base}); return {...entry,...patch}}};
    return firstApproval(storage,old,base);
  };
  assert.equal(firstApproval(storage,old,base),false);
  assert.equal(verify({}),true);
  for (const patch of [{id:"other"},{scope:"sdk"},{revision:"0".repeat(64)},{firstApproval:false},{sourceRevision:""}])
    assert.equal(verify(patch),false);
  assert.equal(createPlanStage({root}).list().length,2);
});

test("История доступна по схеме снимка и не принимает старую базу как v2",t=>{
  const {root,head,save,read,write,files:[path]}=legacy(t);
  const map=mapping(migrateDelivery(root,{inventory:true}));
  const {previewDigest}=migrateDelivery(root,{map,dryRun:true});
  migrateDelivery(root,{map,apply:true,previewDigest});
  const valid=save();
  const api=createPlanStage({root});
  assert.equal(api.snapshotPlans(valid).plans.length,2);
  assert.throws(()=>api.snapshotPlans(head),/миграц/);
  assert.throws(()=>api.diff(map.plans[0].id,{from:head,to:valid}),/миграц/);
  assert.throws(()=>api.overlaps(map.plans[0].id,{refs:[head]}),/миграц/);
  write(path,read(path).replace("target: next","target: other"));
  const invalid=save();
  assert.throws(()=>api.snapshotPlans(invalid),/стратег/);
});

test("Перенесённый blocked допускает только штатное возобновление перед первым согласованием",t=>{
  const {root,write,save,read,files:[path]}=legacy(t);
  legacyManifest({write,read});
  write(path,read(path).replace("Статус:** active","Статус:** blocked"));
  save();
  const map=mapping(migrateDelivery(root,{inventory:true}));
  const {previewDigest}=migrateDelivery(root,{map});
  migrateDelivery(root,{map,previewDigest,apply:true});
  save();
  const {id,scope,revision:sourceRevision}=map.plans.find(p=>p.path===path);
  const entry={id,scope,path,sourceRevision,revision:revision(read(path)),firstApproval:true};
  const storage=roots(root,map.config);
  storage.format=map.config;
  storage.hooks={transition:()=>entry};
  createPlanStage({root}).transition(id,"resume",{reason:"Снята блокировка",revision:entry.revision});
  const verify=()=>firstApproval(storage,{id,path,text:read(path),owner:storage.owners.get(scope)},save());
  assert.equal(verify(),true);
  write(path,read(path).replace("# Test","# Изменённый план"));
  assert.equal(verify(),false);
});
