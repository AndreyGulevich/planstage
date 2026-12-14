import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyProject } from "./packed.mjs";
import { MemoryRegistry } from "./registry.mjs";
import { checkedRegistry } from "../../dist/storage/registry.js";
import { localRegistry } from "../../dist/storage/git-registry.js";
import { writeManaged } from "../../dist/application/managed-write.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");
export const adapters = ["local","external"];
export const edit = { actor:"alice",operationId:"edit",plan:"P",stage:"ST-01",
  assignmentVersion:1,revision:hash("old"),input:"PRIVATE_BODY" };

export function prepare(root,input) {
  return async () => {
    const files = ["plan","index"].map(path => ({
      path,before:readFileSync(join(root,path),"utf8"),after:input.input,
    }));
    return { plan:input.plan,stage:input.stage,exclusive:false,localRevision:hash(input.input),
      result:{rowDigest:hash(input.input)},change:{files,dirs:[],result:{input:input.input}} };
  };
}

export async function fixture(adapter) {
  const root = realpathSync(emptyProject().cwd);
  const registry = checkedRegistry(adapter === "local" ? localRegistry(root,"p") : new MemoryRegistry());
  const env = {root,project:"p",binding:{mode:"declared"},registry,guard() {}};
  for (const path of ["plan","index"]) writeFileSync(join(root,path),"old");
  const journal = join(root,".git","agent-plan-create.json");
  const read = () => registry.read("p");
  const mutate = async (id,update) => {
    const {state,version} = await read();
    update(state);
    return registry.apply({id,project:"p",kind:id,inputDigest:hash(id),expectedVersion:version,payload:{state}});
  };
  const initial = await mutate("init",state => Object.assign(state,{
    phase:"active",legacy:{},tracked:["P"],migrated:[],open:{},bases:{P:{version:1}},
    assignments:["alice","bob"].map((actor,i) => ({actor,plan:"P",stage:"ST-0"+(i+1),
      assignmentVersion:1,localRevision:hash("old")})),
    counters:{"P/ST-01":1,"P/ST-02":1},
  }));
  assert.equal(initial.status,"READY");
  const write = (input=edit,context=env) => writeManaged(context,"write",input,prepare(context.root,input));
  return {env,root,registry,read,mutate,write,journal};
}
