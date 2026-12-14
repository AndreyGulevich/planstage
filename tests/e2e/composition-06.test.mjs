import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { emptyProject, temp } from "../helpers/packed.mjs";
import { contract, operation } from "../helpers/registry.mjs";
import { gitIdentity, localRegistry, readBinding, writeBinding } from "../../dist/storage/git-registry.js";

const key = (name = "p") => createHash("sha256").update(name).digest("hex");
function linked() {
  const {cwd,git} = emptyProject();
  const link = mkdtempSync(join(temp,"linked "));
  git("worktree","add","-q","--detach",link);
  const area = join(cwd,".git","planstage");
  return {cwd,link,area,file:join(area,key(),"snapshot.json")};
}

test("Версионный контракт реестра в Git", async () => {
  await contract(localRegistry(emptyProject().cwd,"p"));
});

test("Локальное состояние Git — один счётчик между процессами, отдельная область клона", async () => {
  const {cwd,link} = linked();
  const clone = mkdtempSync(join(temp,"clone "));
  execFileSync("git",["clone","-q","--local",cwd,clone]);
  const start = (root,id) => {
    const child = spawn(process.execPath, ["--input-type=module","-e",`
      import { localRegistry } from "./dist/storage/git-registry.js";
      import { operation } from "./tests/helpers/registry.mjs";
      const r = localRegistry(process.argv[1],"p");
      process.once("message",async () => {
        process.send(await r.apply(operation(process.argv[2])));
        process.disconnect();
      });
      process.send(await r.read("p"));`,root,id],{stdio:["ignore","ignore","inherit","ipc"]});
    return {child,ready:once(child,"message")};
  };
  const children = [start(cwd,"a"),start(link,"b")];
  const initial = await Promise.all(children.map(c => c.ready.then(([s]) => s)));
  assert.deepEqual(initial[0],initial[1]);
  const results = await Promise.all(children.map(({child}) => {
    const reply = once(child,"message");
    child.send("go");
    return reply.then(([o]) => o.status);
  }));
  assert.equal(results.filter(r => r === "READY").length,1);
  for (const root of [cwd,link]) assert.equal((await localRegistry(root,"p").read("p")).state.counter,1);
  const other = await localRegistry(clone,"p").read("p");
  assert.notEqual(other.scope,initial[0].scope);
  assert.equal(other.version,0);
});

test("В монорепозитории привязки разделены по расположению, CAS общий для всех копий", async () => {
  const {cwd,link,area} = linked();
  for (const d of [cwd,link]) for (const sub of ["app","sdk"]) mkdirSync(join(d,sub));
  const app = join(cwd,"app"), sdk = join(cwd,"sdk"), linkedApp = join(link,"app");
  const registry = localRegistry(app,"p");
  const binding = {project:"p",mode:"verified",source:"external",external:true,active:false};
  assert.equal(readBinding(app),null);
  writeBinding(app,binding,null);
  assert.deepEqual(readBinding(linkedApp),binding);
  assert.throws(() => writeBinding(linkedApp,binding,null));
  writeBinding(linkedApp,{...binding,active:true},binding);
  assert.deepEqual(readBinding(app),{...binding,active:true});
  assert.equal(readBinding(sdk),null);
  assert.equal(existsSync(join(area,key())),false);
  assert.equal((await localRegistry(sdk,"sdk").apply(operation("sdk",0,"sdk"))).status,"READY");
  assert.equal((await registry.read("p")).version,0);
  rmSync(area,{recursive:true});
  assert.throws(() => readBinding(app));
  await assert.rejects(localRegistry(sdk,"sdk").read("sdk"));
});

test("Подмена commondir или ссылка внутрь служебного каталога закрывает запись", async () => {
  const {cwd,link,area} = linked();
  const external = emptyProject().cwd;
  const registry = localRegistry(link,"p");
  writeFileSync(join(gitIdentity(link).dir,"commondir"),join(external,".git")+"\n");
  assert.throws(() => gitIdentity(link));
  assert.equal((await registry.apply(operation("x"))).status,"UNKNOWN");
  assert.equal(existsSync(join(external,".git","planstage")),false);
  mkdirSync(area);
  symlinkSync(external,join(area,key()),"dir");
  assert.equal((await localRegistry(cwd,"p").apply(operation("a"))).status,"UNKNOWN");
  assert.equal(existsSync(join(external,"snapshot.json")),false);
});

test("Повреждение JSON, неверная контрольная сумма и удаление снимка не сбрасывают счётчик", async () => {
  const {cwd,file} = linked();
  const registry = localRegistry(cwd,"p");
  assert.equal((await registry.apply(operation("a"))).status,"READY");
  const json = readFileSync(file,"utf8");
  for (const text of [json.slice(0,-2),json.replace('"counter":1','"counter":2'),null]) {
    if (text === null) rmSync(file);
    else writeFileSync(file,text);
    await assert.rejects(registry.read("p"));
    assert.equal((await localRegistry(cwd,"p").apply(operation("b"))).status,"UNKNOWN");
    assert.equal(existsSync(file) ? readFileSync(file,"utf8") : null,text);
  }
});

test("Блокировка живого процесса сохраняется, после его завершения запись восстанавливается", async () => {
  const {cwd,area} = linked();
  const registry = localRegistry(cwd,"p");
  const child = spawn(process.execPath, ["--input-type=module","-e",`
    import { changeSlot, gitIdentity, slot } from "./dist/storage/git-files.mjs";
    const root=process.argv[1];
    changeSlot(root,slot(gitIdentity(root),"p"),()=>{
      process.stdout.write("locked");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
    });`,cwd], {stdio:["ignore","pipe","inherit"]});
  const exit = once(child,"exit");
  try {
    await once(child.stdout,"data");
    const lock = join(area,key(),"lock");
    assert.equal((await registry.apply(operation("a"))).status,"UNKNOWN");
    assert.equal(existsSync(lock),true);
  } finally { child.kill("SIGKILL"); await exit; }
  assert.equal((await registry.apply(operation("a"))).status,"READY");
  assert.equal((await registry.read("p")).version,1);
});
