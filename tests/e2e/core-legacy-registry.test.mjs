import test from "node:test";
import assert from "node:assert/strict";
import {MemoryRegistry} from "../helpers/registry.mjs";
import {setup} from "../helpers/managed.mjs";
import {seedRegistry} from "../helpers/coordination.mjs";
import {snapshot} from "../helpers/core-public.mjs";
import {readBinding} from "../../dist/storage/git-registry.js";
import {createPlanStageCore} from "../../dist/index.js";

test("R36. Отказ от переноса и возврата сохраняет все реестры, привязки и рабочие копии",async()=>{
  const project="repo",sources=[new MemoryRegistry("a"),new MemoryRegistry("b")];
  const target=new MemoryRegistry("to"),restored=new MemoryRegistry("restored"),clones=[];
  for(const registry of sources) {
    const {root}=setup();
    await seedRegistry(root,registry,{history:[registry.source]});
    clones.push({root,source:registry.source});
  }
  const registries=[...sources,target,restored];
  const readAll=()=>Promise.all(registries.map(r=>r.read(project)));
  const before=await readAll(),files=clones.map(c=>snapshot(c.root));
  const migration={project,sources,target,restored,clones,participants:["a","b"],
    operationId:"go",returnId:"back",exclusive:false,compatible:async()=>false};
  for(const [index,{root,source}] of clones.entries()) {
    for(const options of [{},{migration},{registry:sources[index]}]) {
      const api=createPlanStageCore({root,...options});
      assert.equal(api.migration,undefined);
      assert.equal((await api.read({action:"registry",id:"clock"})).reasons[0].code,"UNSUPPORTED_FORMAT");
      assert.equal((await api.preview({action:"attach",id:"clock"})).reasons[0].code,"UNSUPPORTED_FORMAT");
      for(const action of ["migrate","return","freeze","transfer"]) {
        const input={action,id:"clock",operationId:action==="return"?"back":"go"};
        assert.equal((await api.preview(input)).reasons[0].code,"INVALID_REQUEST");
        assert.equal((await api.apply({...input,digest:"a".repeat(64)})).reasons[0].code,"INVALID_REQUEST");
      }
    }
    assert.equal(readBinding(root).source,source);
    assert.deepEqual(snapshot(root),files[index]);
  }
  assert.deepEqual(await readAll(),before);
});
