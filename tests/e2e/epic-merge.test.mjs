import { test } from "node:test";
import assert from "node:assert/strict";
import { epic } from "./epic-fixture.mjs";

for (const method of ["--ff-only","--no-ff"]) test("Приёмка ждёт включения эпика "+method,async t=>{
  const {api,id,evidence,check,merge,commit,preview,head}=epic(t);
  assert.equal((await api.delivery(id,evidence)).status,"READY");
  assert.equal((await check()).status,"BLOCKED");
  assert.equal((await preview()).previewDigest,undefined);
  merge(method,"--no-edit");
  commit();
  const result=await check();
  assert.equal(result.status,"READY");
  assert.equal(result.epic.head,head);
  assert.ok((await preview()).previewDigest);
});

test("Продвижение эпика после просмотра исключает старое подтверждение",async t=>{
  const {api,id,evidence,merge,git,commit,check,record,preview}=epic(t);
  merge("--ff-only");
  const {previewDigest}=await preview();
  assert.ok(previewDigest);
  git("switch","-q","epic/test");
  commit();
  git("switch","-q","main");
  assert.equal((await check()).status,"BLOCKED");
  await assert.rejects(api.complete(id,{revision:record.revision,evidence,dryRun:false,reason:"OK",previewDigest}));
  assert.equal(api.status(id).status,"active");
  git("branch","-D","epic/test");
  assert.equal((await check()).status,"UNKNOWN");
});

test("Git не подтверждает одинаковые деревья после squash",async t=>{
  const {merge,git,check}=epic(t);
  merge("--squash");
  git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","Squash");
  assert.equal(git("diff","HEAD","epic/test"),"");
  assert.equal((await check()).status,"BLOCKED");
});

test("Неполная история не подтверждает интеграцию",async t=>{
  const {merge,put,head,check}=epic(t);
  merge("--ff-only");
  put(".git/shallow",head+"\n");
  assert.equal((await check()).status,"UNKNOWN");
});

test("Нет обязательного слияния — этапов достаточно",async t=>{
  const {check}=epic(t,"none");
  assert.equal((await check()).status,"READY");
});

test("Тег с полным именем удалённой ветки не служит подтверждением",async t=>{
  const {merge,git,check}=epic(t);
  merge("--ff-only");
  git("branch","-D","epic/test");
  git("tag","refs/heads/epic/test");
  assert.equal((await check()).status,"UNKNOWN");
});
