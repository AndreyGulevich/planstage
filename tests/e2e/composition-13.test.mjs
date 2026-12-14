import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { adapters, edit, fixture } from "../helpers/managed-write.mjs";

for (const adapter of adapters) {
  test("Запись с защитой от передачи — " + adapter, async () => {
    const { write, mutate, registry, read, root, journal } = await fixture(adapter);
    const apply = registry.apply.bind(registry);
    const started = Promise.withResolvers(), proceed = Promise.withResolvers();
    registry.apply = async op => {
      const result = await apply(op);
      if (op.kind === "open" && op.payload.state.open.edit) {
        started.resolve();
        await proceed.promise;
      }
      return result;
    };
    const pending = write();
    await Promise.race([started.promise,pending.then(out => assert.fail(JSON.stringify(out)))]);
    try {
      assert.equal(readFileSync(join(root,"plan"),"utf8"),"old");
      assert.equal(existsSync(journal),false);
      assert.equal((await write()).status,"BLOCKED");
      for (const [kind,update] of Object.entries({
        handoff:s => s.assignments[0].actor="bob",
        release:s => s.assignments.shift(),
        refresh:s => s.assignments[0].assignmentVersion++,
        publish:s => s.bases.P.version++,
      })) assert.equal((await mutate(kind,update)).status,"BLOCKED",kind);
      assert.equal((await mutate("other",s => s.assignments[1].assignmentVersion++)).status,"READY");
      assert.doesNotMatch(JSON.stringify(await read()),/PRIVATE_BODY/);
    } finally { proceed.resolve(); }
    const first = await pending;
    assert.equal(first.status,"READY",JSON.stringify(first));
    assert.equal(first.assignmentVersion,2);
    assert.deepEqual(await write(),first);
    assert.equal((await write({...edit,input:"different"})).status,"BLOCKED");
    assert.equal(existsSync(journal),false);
    assert.equal(readFileSync(join(root,"plan"),"utf8"),"PRIVATE_BODY");
    const more = {...edit,operationId:"more",revision:first.localRevision,input:"next"};
    assert.equal((await write(more)).status,"BLOCKED");
    const second = await write({...more,assignmentVersion:2});
    assert.equal(second.assignmentVersion,3);
    const same = await write({...more,operationId:"same",assignmentVersion:3,revision:second.localRevision});
    assert.equal(same.status,"READY");
    assert.equal(same.assignmentVersion,3);
    const repeat={...more,operationId:"same",assignmentVersion:3,revision:second.localRevision};
    assert.deepEqual(await write(repeat),same);
    assert.equal((await write({...repeat,input:"altered"})).status,"BLOCKED");
    const snapshot = await read();
    assert.equal(snapshot.state.assignments[1].assignmentVersion,2);
    assert.equal(snapshot.state.counters["P/ST-01"],3);
    assert.doesNotMatch(JSON.stringify(snapshot),/PRIVATE_BODY/);
  });

  test("Передача опережает регистрацию, прежняя копия сохраняет исходные байты — " + adapter, async () => {
    const { write, mutate, registry, read, root } = await fixture(adapter);
    const apply = registry.apply.bind(registry);
    registry.apply = async op => {
      if (op.kind === "open") {
        registry.apply = apply;
        const handoff = await mutate("handoff",s => {
          s.assignments[0].actor="bob";
          s.assignments[0].assignmentVersion++;
        });
        assert.equal(handoff.status,"READY");
      }
      return apply(op);
    };
    assert.equal((await write()).status,"BLOCKED");
    assert.equal((await read()).state.assignments[0].actor,"bob");
    assert.equal(readFileSync(join(root,"plan"),"utf8"),"old");
  });
}

import { writeManaged } from "../../dist/application/managed-write.mjs";
import { captureChanges } from "../../dist/storage/managed-files.js";
import { pendingTransaction, transaction } from "../../dist/storage/transactions.mjs";

test("Предпросмотр complete и transition под тем же замком не открывает запись",async () => {
  const { env, root, read, journal } = await fixture("external");
  const input = {...edit,dryRun:true};
  const preview = await writeManaged(env,"complete",input,async () => {
    pendingTransaction(root,{action:"complete"});
    return {status:"READY",previewDigest:"preview"};
  });
  assert.equal(preview.previewDigest,"preview",JSON.stringify(preview));
  const move = await writeManaged(env,"transition",input,async (snapshot,lock) => {
    const change = await captureChanges(lock,() => transaction(root,{action:"transition"},true,
      () => ({files:[{path:"plan",before:"old",after:"new"}],dirs:[],plan:{}}),()=>{}));
    return {change,plan:"P",exclusive:true};
  });
  assert.equal(move.status,"READY",JSON.stringify(move));
  assert.equal(readFileSync(join(root,"plan"),"utf8"),"old");
  assert.equal(existsSync(journal),false);
  assert.equal((await read()).version,1);
});

test("Отпечатки исходных строк сохраняются только после миграции v2",async () => {
  const { env, read } = await fixture("external");
  const rows = ["a".repeat(64)];
  const out = await writeManaged(env,"applyComposition",edit,async () => ({
    plan:"other",exclusive:true,effect:{track:true,migrated:true,clearBasis:true},result:{migratedRows:rows},
    change:{files:[{path:"plan",before:"old",after:"new"}],dirs:[]},
  }));
  assert.equal(out.status,"READY",JSON.stringify(out));
  assert.deepEqual((await read()).state.migratedRows?.other,rows);
});
