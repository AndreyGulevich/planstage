import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyProject } from "../helpers/packed.mjs";
import { adapters, edit, fixture, prepare } from "../helpers/managed-write.mjs";
import { coordination } from "../helpers/coordination.mjs";
import { draft, request, ready } from "../helpers/managed.mjs";
import { MemoryRegistry } from "../helpers/registry.mjs";
import * as managed from "../../dist/application/managed-write.mjs";

const retry = {actor:"alice",operationId:edit.operationId};

// Оба адаптера остаются в родительском процессе, рабочая копия — в дочернем.
// Канал сообщений позволяет остановить писателя строго до ответа хранилища.
async function interrupt({root,registry},point,onRename) {
  const child = spawn(process.execPath, ["--input-type=module","-e",`
    import { once } from "node:events";
    import { readFileSync } from "node:fs";
    import { join } from "node:path";
    const edit = ${JSON.stringify(edit)};
    const prepare = async () => (${JSON.stringify(await prepare(root,edit)())});
    import { writeManaged } from "./dist/application/managed-write.mjs";
    const root = process.argv[1];
    if (process.argv[2] === "rename") {
      const {default:fs} = await import("node:fs");
      const {syncBuiltinESMExports} = await import("node:module");
      const rename = fs.renameSync;
      fs.renameSync = (from,to) => {
        if (to === join(root,"plan")) {
          // Последняя проверка уже прошла. Родитель проверит реестр и остановит процесс.
          process.send({method:"rename"});
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,9000);
          throw Error("Не получена остановка перед заменой");
        }
        return rename(from,to);
      };
      syncBuiltinESMExports();
    }
    const request = async (method,arg) => {
      process.send({method,arg});
      return (await once(process,"message"))[0];
    };
    const registry = { read:p=>request("read",p),apply:op=>request("apply",op) };
    const guard = () => {
      if (process.argv[2] === "between" && readFileSync(join(root,"plan"),"utf8") === edit.input &&
          readFileSync(join(root,"index"),"utf8") === "old") process.kill(process.pid,"SIGKILL");
    };
    const result = await writeManaged({root,registry,project:"p",guard},"write",edit,prepare);
    throw Error(JSON.stringify(result));
  `,root,point],{stdio:["ignore","ignore","pipe","ipc"],timeout:10000});
  let error = "";
  child.stderr.on("data",chunk => error += chunk);
  const completed = once(child,"exit");
  let checked, failure;
  child.on("message",async ({method,arg}) => {
    if (method === "rename") {
      try { await onRename(); checked = true; }
      catch (err) { failure = err; }
      finally { child.kill("SIGKILL"); }
      return;
    }
    const closing = method === "apply" && arg.kind === "write";
    if (closing && point === "after") return child.kill("SIGKILL");
    const result = await registry[method](arg);
    if ((closing && point === "closed") || (method === "apply" && arg.kind === "open" && point === "before"))
      return child.kill("SIGKILL");
    child.send(result);
  });
  const [,signal] = await completed;
  if (point === "rename") {
    if (failure) throw failure;
    assert.ok(checked,error);
  }
  assert.equal(signal,"SIGKILL",error);
}

for (const adapter of adapters) {
  test("Передача и освобождение запрещены непосредственно перед заменой — "+adapter,async()=>{
    const f=await fixture(adapter);
    await interrupt(f,"rename",async()=>{
      assert.ok(existsSync(f.journal));
      assert.equal(readFileSync(join(f.root,"plan"),"utf8"),"old");
      assert.equal((await f.mutate("handoff",s=>s.assignments[0].actor="bob")).status,"BLOCKED");
      assert.equal((await f.mutate("release",s=>s.assignments.shift())).status,"BLOCKED");
    });
    const result=await managed.recover(f.env,retry);
    assert.equal(result.applied,false);
    assert.equal(result.assignmentVersion,1);
    assert.equal(existsSync(f.journal),false);
    assert.equal(readFileSync(join(f.root,"plan"),"utf8"),"old");
  });

  for (const point of ["before","between","after","closed"]) test("Восстановление незавершённых записей — "+adapter+" / "+point, async () => {
    const f = await fixture(adapter);
    const { env, read, root, journal, write } = f;
    await interrupt(f,point);
    const applied = point !== "before";
    const text = path => readFileSync(join(root,path),"utf8");
    assert.equal(text("plan"),applied ? edit.input : "old");
    assert.equal(text("index"),["closed","after"].includes(point) ? edit.input : "old");
    if (applied) assert.ok(existsSync(journal));
    const result = point === "closed" ? await write() : await managed.recover(env,retry);
    assert.equal(result.applied,applied,JSON.stringify(result));
    assert.equal(result.assignmentVersion,applied ? 2 : 1);
    assert.equal(existsSync(journal),false);
    assert.equal(text("index"),applied ? edit.input : "old");
    assert.deepEqual(await managed.recover(env,retry),result);
    assert.deepEqual(await write(),result);
    assert.deepEqual((await read()).state.open,{});
    const next = await write({...edit,operationId:"next",revision:result.localRevision,
      assignmentVersion:result.assignmentVersion,input:"next"});
    assert.equal(next.assignmentVersion,applied ? 3 : 2,JSON.stringify(next));
  });

  test("Неопределённый исход, чужая копия и подмена журнала сохраняют ограничения — "+adapter,async () => {
    const f = await fixture(adapter);
    const { env, read, journal, root } = f;
    await interrupt(f,"between");
    const recover = () => managed.recover(env,retry);
    assert.equal((await managed.recover({...env,root:emptyProject().cwd},retry)).status,"UNKNOWN");
    const text = readFileSync(journal);
    writeFileSync(journal,"{}");
    assert.equal((await recover()).status,"UNKNOWN");
    assert.equal(readFileSync(journal,"utf8"),"{}");
    writeFileSync(journal,text);
    writeFileSync(join(root,"index"),"manual");
    assert.equal((await recover()).status,"UNKNOWN");
    assert.equal(readFileSync(join(root,"index"),"utf8"),"manual");
    assert.ok((await read()).state.open.edit);
    assert.equal((await read()).state.assignments[0].assignmentVersion,1);
  });

  test("Потеря ответа при закрытии оставляет журнал для повтора — "+adapter,async () => {
    const { registry, write, read, env, journal } = await fixture(adapter);
    const apply = registry.apply.bind(registry);
    let whileWriting;
    registry.apply = async op => {
      const result = await apply(op);
      if (op.kind !== "write") return result;
      whileWriting = await managed.recover(env,retry);
      return { status:"UNKNOWN",reasons:["LOST"] };
    };
    assert.equal((await write()).status,"UNKNOWN");
    assert.equal(whileWriting.status,"UNKNOWN");
    assert.ok(existsSync(journal));
    const saved = await read();
    assert.equal(saved.state.counters["P/ST-01"],2);
    const out = await write();
    assert.deepEqual(out,saved.operations.edit);
    assert.equal(existsSync(journal),false);
    assert.equal((await read()).version,saved.version);
  });
}

test("Восстановление сверяет ID плана и локальные файлы доказательств",async () => {
  const {root,registry,write,read,env} = await fixture("external");
  const apply = registry.apply.bind(registry);
  registry.apply = async op => {
    const out = await apply(op);
    if (op.kind === "open") throw Error("После регистрации, до первой замены");
    return out;
  };
  writeFileSync(join(root,"private.log"),"ok");
  writeFileSync(join(root,"proof.json"),JSON.stringify({records:[{log:"private.log"}]}));
  assert.equal((await write({...edit,evidence:"proof.json"})).status,"UNKNOWN");
  assert.ok((await read()).state.open.edit);
  assert.equal((await managed.recover(env,{...retry,plan:"other"})).status,"BLOCKED");
  writeFileSync(join(root,"private.log"),"changed");
  assert.equal((await managed.recover(env,retry)).status,"UNKNOWN");
  assert.ok((await read()).state.open.edit);
  assert.doesNotMatch(JSON.stringify(await read()),/changed|PRIVATE_BODY/);
  writeFileSync(join(root,"private.log"),"ok");
  assert.equal((await managed.recover(env,retry)).applied,false);
});

test("После остановки писателя проверяется родительская схема конкретного плана",async () => {
  const registry = new MemoryRegistry();
  const {root,m,api} = await coordination({registry});
  const dir = join(root,".planstage","schemas");
  for (const id of ["custom","parent"]) mkdirSync(join(dir,id),{recursive:true});
  const schema = base => "version: 1\nextends: " + base + "\nsections: {}\n";
  const parent = join(dir,"parent","schema.yaml");
  writeFileSync(parent,schema("strict"));
  writeFileSync(join(dir,"custom","schema.yaml"),schema("parent"));
  const doc = await draft(m,{composition:{schema:"custom"}});
  ready(await m.publishBasis(request(doc)));
  const claim = ready(await m.claim(request({...doc,stage:"ST-01"})));
  const apply = registry.apply.bind(registry);
  registry.apply = async op => {
    const out = await apply(op);
    if (op.kind === "open") throw Error("lost reply");
    return out;
  };
  const id = "lost";
  const edit = request({...doc,stage:"ST-01",operationId:id,assignmentVersion:claim.assignmentVersion,
    section:"stages",input:api.model(doc.plan).plan.sections.stages.replace("Pending","In progress")});
  assert.equal((await m.write(edit)).status,"UNKNOWN");
  const recover = () => m.recover(request({plan:doc.plan,operationId:id}));
  writeFileSync(parent,schema("strict")+"# changed\n");
  assert.equal((await recover()).status,"UNKNOWN");
  assert.ok((await registry.read("repo")).state.open[id]);
  writeFileSync(parent,schema("strict"));
  assert.equal((await recover()).applied,false);
});
