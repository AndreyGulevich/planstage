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
