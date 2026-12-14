import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { emptyProject } from "../helpers/packed.mjs";
import * as transactions from "../../dist/storage/transactions.mjs";

const { locked, lockedAsync, pendingTransaction, read, replace, transaction } = transactions;
const request = { operationId:"op", inputDigest:"a".repeat(64) };

function project() {
  const { cwd, git } = emptyProject();
  const root = realpathSync(cwd);
  const write = (name, body) => writeFileSync(join(root, name), body);
  write("plan", "old");
  write("index", "old");
  return { root, git, write };
}

test("Рабочая копия остаётся занятой во время ожидания и освобождается при отказе", async () => {
  const { root } = project();
  await assert.rejects(lockedAsync(root, async () => {
    await Promise.resolve();
    assert.throws(() => locked(root, () => {}), /блокировк/);
    await assert.rejects(lockedAsync(root, async () => {}), /блокировк/);
    throw Error("отказ");
  }), /^Error: отказ$/);
  locked(root, (_, check) => check());
});

const change = { dirs:["docs"], files:[
  {path:"plan",before:"old",after:"new"},
  {path:"docs/part",before:null,after:"new"},
  {path:"index",before:"old",after:null},
] };

test("Подготовка составной операции не пишет до регистрации, журнал живёт до подтверждения", async () => {
  const { root } = project();
  const api = await import("../../dist/storage/managed-files.js");
  await api.lockedAsync(root, async lock => {
    const params = { action:"transition" };
    const prepared = await api.captureChanges(lock, async () => {
      const saved = pendingTransaction(root, params);
      await Promise.resolve();
      return transaction(root, params, false,
        () => ({ ...change, plan:{id:"plan"} }),
        () => assert.equal(read(root,"docs/part"),"new"),
        { saved, rollback:false, guard:lock.check });
    });
    assert.equal(prepared.result.id,"plan");
    assert.deepEqual(prepared.files,change.files);
    const tx = api.prepareManaged(lock, request, prepared);
    assert.deepEqual(tx.before.paths,["plan","docs/part","index"]);
    assert.equal(read(root,"plan"),"old");
    assert.equal(existsSync(join(root,"docs")),false);
    assert.equal(existsSync(lock.journal), false);
    await Promise.resolve();
    tx.commit();
    assert.equal(read(root,"plan"),"new");
    assert.equal(read(root,"index"),null);
    assert.equal(read(root,"docs/part"),"new");
    assert.ok(existsSync(lock.journal));
    await Promise.resolve();
    tx.cleanup();
    assert.equal(existsSync(lock.journal), false);
  });
});

test("Перед заменой повторно проверяются синхронные входы одиночной записи", async () => {
  const { root, write } = project();
  const { captureChanges, prepareManaged } = await import("../../dist/storage/managed-files.js");
  await lockedAsync(root, async lock => {
    const captured = await captureChanges(lock, () => locked(root, (_, check) => {
      replace(root,"plan","old","new",() => {
        check();
        if (read(root,"index") !== "old") throw Error("changed");
      });
      return 42;
    }));
    assert.equal(captured.result,42);
    assert.equal(read(root,"plan"),"old");
    const tx = prepareManaged(lock, request, captured);
    write("index","manual");
    assert.throws(() => tx.commit(),/changed/);
    assert.equal(read(root,"plan"),"old");
    assert.equal(read(root,"index"),"manual");
  });
});

test("Ручная правка и чужой журнал исключают запись и очистку", async () => {
  const { root, write } = project();
  const { prepareManaged } = await import("../../dist/storage/managed-files.js");
  await lockedAsync(root, async lock => {
    const tx = prepareManaged(lock,request,change);
    write("index","manual");
    assert.throws(() => tx.commit());
    assert.equal(read(root,"plan"),"old");
    assert.equal(read(root,"index"),"manual");
    write("index","old");
    writeFileSync(lock.journal,"foreign");
    assert.throws(() => tx.commit());
    assert.throws(() => tx.cleanup());
    assert.equal(readFileSync(lock.journal,"utf8"),"foreign");
    assert.equal(read(root,"plan"),"old");
  });
});

import { spawnSync } from "node:child_process";

function interrupted(root, at) {
  const url = new URL("../../dist/storage/managed-files.js",import.meta.url).href;
  const program = `
    import { lockedAsync, prepareManaged } from ${JSON.stringify(url)};
    import { writeFileSync, existsSync } from "node:fs";
    await lockedAsync(process.cwd(), async lock => {
      const stop = () => process.kill(process.pid, "SIGKILL");
      const tx = prepareManaged(lock,${JSON.stringify(request)},{
        ...${JSON.stringify(change)},
        guard() {
          if (${at} === 1 && existsSync(lock.journal) && !existsSync("docs/part") &&
              (process.getBuiltinModule("node:fs").readFileSync("plan","utf8") === "new")) stop();
        },
      });
      writeFileSync(".git/receipt",JSON.stringify(tx));
      if (${at} !== 0) tx.commit();
      stop();
    });
  `;
  const child = spawnSync(process.execPath, ["--input-type=module","-e",program],
    { cwd:root, encoding:"utf8", timeout:10000 });
  assert.equal(child.signal,"SIGKILL",child.stderr);
  return JSON.parse(readFileSync(join(root,".git","receipt"),"utf8"));
}

for (const at of [0,1,2]) test("Восстановление после SIGKILL, точка " + at, async () => {
  const { root } = project();
  const { digest, before } = interrupted(root,at);
  const { recoverManaged, cleanupManaged } = await import("../../dist/storage/managed-files.js");
  assert.equal(read(root,"plan"),at ? "new" : "old");
  assert.equal(read(root,"docs/part"),at === 2 ? "new" : null);
  await lockedAsync(root, async lock => {
    const tx = recoverManaged(lock,request,digest,undefined,before);
    assert.equal(tx.applied,at > 0);
    assert.equal(read(root,"docs/part"),at ? "new" : null);
    assert.equal(read(root,"index"),at ? null : "old");
    if (at) {
      assert.throws(() => cleanupManaged(lock,request,digest,false));
      assert.ok(existsSync(lock.journal));
    }
  });
  await lockedAsync(root, async lock => {
    cleanupManaged(lock,request,digest,at > 0);
    assert.equal(existsSync(lock.journal),false);
    cleanupManaged(lock,request,digest,at > 0);
  });
});

test("Другой хеш, ветка, копия или подмена журнала сохраняют запрет", async () => {
  const { root, git, write } = project();
  const { digest, before } = interrupted(root,1);
  const { recoverManaged, getWorktreeId } = await import("../../dist/storage/managed-files.js");
  const other = await lockedAsync(project().root,async lock => getWorktreeId(lock));
  await lockedAsync(root, async lock => {
    assert.notEqual(getWorktreeId(lock),other);
    const recover = () => recoverManaged(lock,request,digest,undefined,before);
    assert.throws(() => recoverManaged(lock,{...request,operationId:"other"},digest));
    git("switch","-qc","other");
    assert.throws(recover);
    git("switch","-q","main");
    const text = readFileSync(lock.journal,"utf8");
    writeFileSync(lock.journal,text.replace("docs/part","foreign"));
    assert.throws(recover);
    assert.equal(read(root,"foreign"),null);
    writeFileSync(lock.journal,text);
    write("index","manual");
    assert.throws(recover);
    assert.equal(read(root,"docs/part"),null);
    assert.equal(read(root,"index"),"manual");
    assert.ok(existsSync(lock.journal));
  });
});

test("Отсутствия журнала недостаточно для отмены записи", async () => {
  const { root, write } = project();
  const { digest, before } = interrupted(root,0);
  const { recoverManaged } = await import("../../dist/storage/managed-files.js");
  await lockedAsync(root, async lock => {
    assert.throws(() => recoverManaged(lock,request,digest));
    write("plan","manual");
    assert.throws(() => recoverManaged(lock,request,digest,undefined,before));
    assert.equal(read(root,"plan"),"manual");
  });
});
