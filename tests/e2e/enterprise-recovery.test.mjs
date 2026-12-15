import {test} from "node:test";
import assert from "node:assert/strict";
import {statSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {legacy,mapping} from "../helpers/legacy-delivery.mjs";
import {migrateDelivery} from "../../dist/application/migrate-delivery.js";

test("Изменения карты, дерева и копии блокируют запись и возврат", t=>{
  const {root,read,write,files,git,config}=legacy(t);
  const run=o=>migrateDelivery(root,o);
  const map=mapping(run({inventory:true}));
  const {previewDigest,report}=run({map});
  const apply=()=>run({map,previewDigest,apply:true});
  map.plans[0].reason+="!";
  assert.throws(apply,/просмотр/);
  map.plans[0].reason=map.plans[0].reason.slice(0,-1);
  write("docs/plans/extra","foreign");
  assert.throws(apply,/extra/);
  git("clean","-f","--","docs/plans/extra");
  apply();
  assert.throws(apply);
  const backup=join(root,".git","planflow-"+report+".json");
  assert.equal(statSync(backup).mode&0o777,0o600);
  const body=readFileSync(backup);
  writeFileSync(backup,"{}");
  const preview=()=>run({restore:report,dryRun:true});
  assert.throws(preview,/копи/);
  writeFileSync(backup,body);
  const digest=preview().previewDigest;
  const restore=()=>run({restore:report,previewDigest:digest});
  const after=read(files[0]);
  write(files[0],"conflict");
  assert.throws(restore,/clients.md/);
  assert.equal(read(files[0]),"conflict");
  assert.match(read(config),/version: 2/);
  write(files[0],after);
  restore();
  assert.equal(git("status","--short"),"");
  assert.throws(restore);
});

import fs from "node:fs";
import {syncBuiltinESMExports} from "node:module";
import {assertNoDeliveryMigration} from "../../dist/storage/transactions.mjs";

test("После прерывания на каждом файле возможно продолжение или возврат, обычный API остановлен", t=>{
  const {root,git}=legacy(t);
  const run=o=>migrateDelivery(root,o);
  const map=mapping(run({inventory:true}));
  const {previewDigest,report,changes}=run({map});
  const restore=()=>run({restore:report,previewDigest:run({restore:report,dryRun:true}).previewDigest});
  for (let at=1;at<=changes.length;at++) {
    let calls=0;
    const original=fs.renameSync;
    try {
      fs.renameSync=(a,b)=>{
        original(a,b);
        if (++calls===at) throw Error("interrupted");
      };
      syncBuiltinESMExports();
      assert.throws(()=>run({map,previewDigest,apply:true}),/interrupted/);
    } finally { fs.renameSync=original; syncBuiltinESMExports(); }
    assert.throws(()=>assertNoDeliveryMigration(root),/resume/);
    if (at%2===0) run({resume:report});
    restore();
    assertNoDeliveryMigration(root);
    assert.equal(git("status","--short"),"");
  }
});

import {initProject,updateProject} from "../../dist/index.js";
import {temporaryPath} from "../../dist/storage/transactions.mjs";

for (const mode of ["resume","restore","setup"]) test("Прерывание до rename — "+mode,async t=>{
  const {root,git,write}=legacy(t);
  const run=o=>migrateDelivery(root,o);
  const map=mapping(run({inventory:true}));
  const {previewDigest,report}=run({map});
  const rename=fs.renameSync;
  try {
    fs.renameSync=()=>{throw Error("interrupted")};
    syncBuiltinESMExports();
    assert.throws(()=>run({map,previewDigest,apply:true}),/interrupted/);
  } finally { fs.renameSync=rename; syncBuiltinESMExports(); }
  const {token,files:[file]}=JSON.parse(readFileSync(join(root,".git","agent-plan-create.json")));
  const tmp=temporaryPath(file.path,token,0);
  write(tmp,file.after);
  if(mode==="setup") {
    await assert.rejects(()=>initProject(root,{dryRun:true}),/resume/);
    assert.throws(()=>updateProject(root,{dryRun:true}),/resume/);
    return;
  }
  if(mode==="resume") {
    write(tmp,"other");
    assert.throws(()=>run({resume:report}),/временный файл/);
    write(tmp,file.after);
    run({resume:report});
  }
  run({restore:report,previewDigest:run({restore:report,dryRun:true}).previewDigest});
  assert.equal(git("status","--short"),"");
});

test("Повреждение копии во время записи сохраняет журнал и останавливает перенос",t=>{
  const {root,git}=legacy(t);
  const run=o=>migrateDelivery(root,o);
  const map=mapping(run({inventory:true}));
  const {previewDigest,report}=run({map});
  const file=join(root,".git","planflow-"+report+".json");
  const rename=fs.renameSync;
  let backup, count=0;
  try {
    fs.renameSync=(a,b)=>{
      rename(a,b);
      if (++count===1) {
        backup=readFileSync(file);
        writeFileSync(file,"{}");
      }
    };
    syncBuiltinESMExports();
    assert.throws(()=>run({map,previewDigest,apply:true}),/копи/);
  } finally { fs.renameSync=rename; syncBuiltinESMExports(); }
  assert.equal(count,1);
  assert.throws(()=>assertNoDeliveryMigration(root),/resume/);
  assert.throws(()=>run({resume:report}),/копи/);
  writeFileSync(file,backup);
  run({restore:report,previewDigest:run({restore:report,dryRun:true}).previewDigest});
  assert.equal(git("status","--short"),"");
});
