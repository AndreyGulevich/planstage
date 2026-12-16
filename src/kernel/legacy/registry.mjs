import { transfer } from "../../application/transfer.js";
import { hash, opId } from "../../application/enroll.mjs";
import { cancelledTransfer, checkRegistryState, validOutcome } from "../../core/registry.js";
import { checkedRegistry } from "../../storage/registry.js";
import { gitIdentity, readBinding } from "../../storage/git-registry.js";
import { attempt, isolate, ready, refused, requireThat } from "./decisions.mjs";

// Перенос 0.15.0 сам выполняет условные записи, перепроверяет версии,
// восстанавливает частичное переключение привязок и объединяет историю.
async function move(request) {
  const result = await transfer(request);
  return result.status==="READY" ? ready({operationId:request.operationId,source:request.target.source})
    : refused(result.reasons[0],result.status);
}

function hasTransfer(snapshot,id,target,participants) {
  const tx = snapshot.state.transfer;
  return tx?.id===id && tx.target===target && hash(tx.participants)===hash([...participants].sort());
}

function confirmImport(destination, frozen) {
  const {state} = destination;
  for (const [source,snapshot] of frozen) {
    requireThat(snapshot.state.phase==="freeze" &&
      hash(state.transfer.manifest?.[source] ?? null)===hash({version:snapshot.version,digest:snapshot.digest}),
      "TRANSFER_MANIFEST_CHANGED");
    for (const [id,result] of Object.entries({...snapshot.state.imported,...snapshot.operations}))
      requireThat(validOutcome(result,id,true) && hash(state.imported?.[id] ?? null)===hash(result),"OPERATION_LOST");
    for (const [key,n] of Object.entries(snapshot.state.counters))
      requireThat(state.counters[key]>=n,"COUNTER_LOST");
    for (const field of ["legacy","bases","migratedRows","builderPresets"])
      for (const [id,value] of Object.entries(snapshot.state[field]??{}))
        requireThat(hash(state[field]?.[id]??null)===hash(value),"REGISTRY_DATA_LOST");
    for (const field of ["clones","tracked","migrated"])
      requireThat(snapshot.state[field].every(id=>state[field].includes(id)),"REGISTRY_DATA_LOST");
  }
  requireThat(hash(state.history)===hash(frozen.flatMap(([,s])=>s.state.history)),"HISTORY_LOST");
}

// Только собственный drain, пока никто не заморожен. Повтор после
// потери ответа читает фактическую фазу и пропускает снятые остановки.
async function cancel(request,rows,confirmation) {
  for (const [registry,snapshot] of rows) {
    const id = cancelledTransfer(request.project,snapshot.scope,request.operationId);
    if (snapshot.operations[id]) {
      requireThat(snapshot.operations[id].confirmation===confirmation,"OPERATION_CONFLICT");
      continue;
    }
    const {transfer:pending,...current} = snapshot.state;
    const state = current.phase==="active" ? snapshot.state :
      {...current,phase:"active",...(pending.previous && {transfer:pending.previous})};
    const kind = "transfer:abort", expectedVersion = snapshot.version;
    const {project,operationId} = request;
    const op = {project,kind,expectedVersion,
      id,inputDigest:hash({kind,operationId,confirmation,before:snapshot.digest,state}),
      payload:{state,result:{confirmation,cancelled:true}}};
    const outcome = await registry.apply(op);
    if (outcome.status!=="READY") return refused("ABORT_INCOMPLETE","UNKNOWN");
    requireThat(hash((await registry.read(project)).state)===hash(state),"ABORT_INCOMPLETE","UNKNOWN");
  }
  return ready({operationId:request.operationId,cancelled:true});
}

/**
 * @typedef {import("../../application/transfer.js").TransferRequest & {
 *   returnId:string,restored:import("../../core/registry.js").Registry,
 *   compatible:(context:Record<string,unknown>)=>boolean|Promise<boolean>,
 *   exclusive:boolean|((context:Record<string,unknown>)=>boolean|Promise<boolean>)
 * }} RegistryReturnOptions
 * @typedef {import("./index.mjs").MigrationDecision & {cancelled?:boolean,previous?:string,source?:string}} RegistryResult
 * @param {RegistryReturnOptions} options
 * @returns {{preview:()=>Promise<RegistryResult & {clones?:Record<string,string>[],sources?:Record<string,unknown>[],irreversible?:string,rollbackDigest?:string}>,
 *   forward:(input:{digest:string})=>Promise<RegistryResult>,rollback:(input:{digest:string})=>Promise<RegistryResult>}}
 */
export function createRegistryReturn(options) {
  const {project,sources,participants,target,restored,clones,operationId,returnId,exclusive,compatible} = options;
  async function snapshot(registry) {
    const row = await checkedRegistry(registry).read(project);
    requireThat(row.protocol===3 && registry.supportsV3Snapshot===true,"LEGACY_REGISTRY");
    if (row.version) checkRegistryState(row);
    requireThat(!row.state.draftsOnly,"INCOMPATIBLE_REGISTRY");
    return row;
  }

  async function run(rollback,preview=false,digest) {
    requireThat(opId(operationId) && opId(returnId) && operationId!==returnId,"INVALID_OPERATION");
    requireThat(sources.length && participants.length===sources.length &&
      participants.every(id=>sources.some(r=>r.source===id)) &&
      new Set([...participants,target.source,restored.source]).size===sources.length+2,"INVALID_PARTICIPANTS");
    const context = {project,operationId,returnId,participants:[...participants].sort(),target:target.source,restored:restored.source,
      clones:clones.map(({root,source})=>({clone:gitIdentity(root).clone,source}))};
    if (!preview) {
      await isolate(exclusive,{...context,action:rollback?"rollback":"forward"});
      requireThat(typeof compatible==="function" && await compatible(structuredClone(context))===true,
        "RETURN_NOT_QUALIFIED");
    }
    const ordered = [...participants].sort().map(id=>sources.find(r=>r.source===id));
    const frozen = [];
    for (const registry of ordered) {
      const row = await snapshot(registry);
      requireThat(row.version && (row.state.phase==="active" ||
        ["drain","freeze"].includes(row.state.phase) && hasTransfer(row,operationId,target.source,participants)),
        "TRANSFER_CONFLICT");
      frozen.push([registry.source,row]);
    }
    // merge старого клиента оставляет только общие legacy-исключения.
    // Не замораживаем каталоги, если это лишило бы v2 своей привязки.
    for (const [,row] of frozen) for (const [id,value] of Object.entries(row.state.legacy)) {
      requireThat(frozen.every(([,other])=>hash(other.state.legacy[id]??null)===hash(value) &&
        !other.state.migrated.includes(id) && !other.state.tracked.includes(id)),"INCOMPATIBLE_LEGACY_BINDING");
    }
    const next = await snapshot(target), back = await snapshot(restored);
    if (back.version) requireThat(rollback && hasTransfer(back,returnId,restored.source,[target.source]),
      "RETURN_TARGET_IN_USE");

    function bindings(destination) {
      const expected = new Map(frozen.flatMap(([source,s])=>s.state.clones.map(id=>[id,source])));
      for (const {root,source} of clones) {
        const clone = gitIdentity(root).clone, binding = readBinding(root);
        requireThat(expected.get(clone)===source && binding?.active && binding.format===3 &&
          binding.project===project && !binding.draftsOnly && binding.source===(destination??source),"BINDING_CHANGED");
        expected.delete(clone);
      }
      requireThat(!expected.size,"INCOMPLETE_CLONES");
    }

    const leader=frozen[0][1];
    const key="transfer:"+hash([project,leader.scope,operationId,"prepare"]);
    const stored=leader.operations[key];
    const cancelled=leader.operations[cancelledTransfer(project,leader.scope,operationId)];
    const identity=hash(context);
    const manifest=stored?.manifest??{...context,irreversible:"freeze",
        bindings:clones.map(({root})=>hash(readBinding(root))),
        destinations:[next.digest,back.digest],
        clones:context.clones.map(row=>({...row,target:target.source,restored:restored.source})),
        sources:frozen.map(([source,s])=>({source,version:s.version,digest:s.digest,phase:s.state.phase,
          assignments:s.state.assignments.length,open:Object.keys(s.state.open)}))};
    const forwardDigest=hash({direction:"forward",manifest});
    const rollbackDigest=hash({direction:"rollback",manifest});
    if (stored) {
      requireThat(stored.kind==="transfer:prepare" && stored.identity===identity &&
        stored.inputDigest===forwardDigest,"OPERATION_CONFLICT");
    } else {
      requireThat(!next.version && !back.version && frozen.every(([,row])=>row.state.phase==="active"),
        "TARGET_IN_USE");
      bindings();
    }
    requireThat(!cancelled || rollback,"TRANSFER_CANCELLED");
    if (preview) return ready({...manifest,digest:forwardDigest,rollbackDigest});
    requireThat(digest && digest===(rollback?rollbackDigest:forwardDigest),"STALE_PREVIEW");
    if (!stored) {
      const prepared=await checkedRegistry(ordered[0]).apply({project,id:key,kind:"transfer:prepare",
        expectedVersion:leader.version,inputDigest:forwardDigest,
        payload:{state:leader.state,result:{identity,manifest}}});
      requireThat(prepared.status==="READY","PREPARE_INCOMPLETE","UNKNOWN");
      frozen[0][1]=await snapshot(ordered[0]);
      requireThat(frozen[0][1].operations[key]?.inputDigest===forwardDigest,"PREPARE_INCOMPLETE","UNKNOWN");
    }

    if (rollback && !next.version && !frozen.some(([,s])=>s.state.phase==="freeze")) {
      bindings();
      return cancel(options,frozen.map(([,row],i)=>[checkedRegistry(ordered[i]),row]),rollbackDigest);
    }
    // После freeze только продолжение прежнего переноса. При потере
    // ответа activate обязательно проверяем и привязки, и импорт.
    const returning = ["drain","freeze"].includes(next.state.phase);
    let active = next;
    if (!returning) {
      if (!next.version) {
        bindings();
        requireThat(hash(manifest.bindings)===hash(clones.map(({root})=>hash(readBinding(root)))),"BINDING_CHANGED");
      }
      const guarded=ordered.map((registry,i)=>checkedRegistry(registry,registry.source,row=>{
        requireThat(!row.operations[cancelledTransfer(project,row.scope,operationId)],"TRANSFER_CANCELLED");
        if(row.state.phase==="active") {
          const prior=manifest.sources[i];
          requireThat(i===0 ? row.version===prior.version+1 && row.operations[key]?.version===row.version :
            row.digest===prior.digest,"STALE_PREVIEW");
        }
      }));
      const result = await move({...options,sources:guarded});
      if (result.status!=="READY") return result;
      active = await snapshot(target);
      requireThat(hasTransfer(active,operationId,target.source,participants) &&
        active.state.phase==="active","TRANSFER_CONFLICT");
      bindings(target.source);
      for (const [i,registry] of ordered.entries()) frozen[i][1] = await snapshot(registry);
      confirmImport(active,frozen);
      if (!rollback) return result;
    } else {
      requireThat(rollback && hasTransfer(active,returnId,restored.source,[target.source]) &&
        active.state.transfer.previous?.id===operationId,"TRANSFER_CONFLICT");
      const previous = {...active,state:{...active.state,transfer:active.state.transfer.previous}};
      requireThat(hasTransfer(previous,operationId,target.source,participants),"TRANSFER_CONFLICT");
      confirmImport(previous,frozen);
    }
    const activation = active.operations["transfer:"+hash([project,target.source,operationId,"activate"])];
    const writes = {active:0,drain:1,freeze:2}[active.state.phase];
    requireThat(activation?.kind==="transfer:activate" && activation.version+writes===active.version,
      "NEW_WORK_AFTER_SWITCH");

    // Между сверкой и началом drain клиент мог записать новый результат.
    // Первый CAS допустим только от подтверждённой версии активной цели.
    const expected = checkedRegistry(target,target.source,row=>{
      if (row.state.phase==="active") requireThat(row.digest===active.digest,"NEW_WORK_AFTER_SWITCH");
      else requireThat(hasTransfer(row,returnId,restored.source,[target.source]),"TRANSFER_CONFLICT");
    });
    const result = await move({project,operationId:returnId,sources:[expected],target:restored,
      participants:[target.source],clones:clones.map(({root})=>({root,source:target.source}))});
    if (result.status!=="READY") return result;
    const restoredSnapshot = await snapshot(restored);
    requireThat(restoredSnapshot.state.phase==="active" &&
      hasTransfer(restoredSnapshot,returnId,restored.source,[target.source]),"RETURN_INCOMPLETE");
    confirmImport(restoredSnapshot,[[target.source,await snapshot(target)]]);
    bindings(restored.source);
    return ready({...result,previous:operationId});
  }
  return {
    preview:()=>attempt(()=>run(false,true)),
    forward:input=>attempt(()=>run(false,false,input?.digest)),
    rollback:input=>attempt(()=>run(true,false,input?.digest)),
  };
}
