import test,{before} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {symlinkSync,rmSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {bin} from "../helpers/packed.mjs";
import {catalog,ready,snapshot,call} from "../helpers/core-public.mjs";
import {installedModule} from "../helpers/openspec.mjs";

let api,digest;
before(async()=>{
  api=await import(pathToFileURL(join(bin,"../../dist/index.js")));
  ({digest}=await installedModule("kernel/hash"));
});
const methods={schema:"validate",workflow:"readiness",template:"render",requirements:"search",
  identity:"identify",coordination:"authorize",registry:"read",delivery:"inspect",evidence:"verify",
  analyzer:"analyze",checks:"select",review:"assess",acceptance:"assess",storage:"snapshot",
  integration:"preview",agent:"context",report:"summarize",ui:"view"};
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const current={id:"item",source:"external",project:"store",plan:"add-catalog",revision:sha("revision"),
  generation:1,policyDigest:sha("policy"),authorized:true,revoked:false,complete:true,observedAt:"2026-01-01T10:00:00Z"};
const approval={...current,subject:"plan",decision:"approved"};
const evidence={...current,input:"old",output:"new",status:"READY",version:"2.0",environment:"staging"};
const files=["openspec/changes/add-catalog/design.md"];
const values={
  schema:{documents:["scope"]},workflow:{nodes:[{id:"research",dependsOn:["tasks"]}]},
  template:{text:"Проверено"},requirements:{matches:[{id:"limit",source:"timer",text:"Wait 60"}]},
  identity:{actor:{id:"alice",project:"store",source:"local"}},coordination:{permissions:{read:true,finish:false}},
  registry:{registry:{version:0,complete:true,entries:[]}},
  delivery:{deliveries:[{...current,target:"main",units:["T-01","plan"]}]},
  evidence:{condition:"deployment",evidence},analyzer:{checks:["C"],complete:true,inputDigest:sha("inputs"),unknown:[]},
  checks:{selected:["C"]},review:{reviews:[approval]},acceptance:{acceptances:[approval]},
  storage:{version:8},integration:{scope:"project",expectedVersion:8,preview:sha("preview")},
  agent:{instructions:"Инструкция",references:files},report:{summary:"Проверено",references:files},
  ui:{view:"checks",actions:["history"]}
};

// Прикладные клиенты проверяют содержимое ответа отдельно от проверки
// доступа через binding. Исполняемые методы не являются bindings.
function envelope(kind,capability=methods[kind],patch={}) {
  const request={kind,capability,version:"1",provider:kind,project:"store",invocation:"provider",
    plan:{id:"add-catalog",units:[{id:"T-01",kind:"stage"}]},generation:1,revision:current.revision,
    policyDigest:current.policyDigest,operationId:"one",files,checkIds:["C"],expectedVersion:8,...patch};
  const scopeDigest=digest(request);
  return (value,changes={},scope={})=>api.resolveExtensionResult(kind,capability,
    {status:"READY",value,scopeDigest,...changes},{...request,scopeDigest,...scope});
}

for(const [kind,value] of Object.entries(values)) test(kind+" · область, версия и обязательное содержимое ответа",()=>{
  const read=envelope(kind);
  ready(read(value));
  for(const invalid of [undefined,null,{},[],true]) assert.equal(read(invalid).status,"UNKNOWN");
  assert.equal(read(value,{status:"BLOCKED"}).status,"BLOCKED");
  for(const changes of [{revoked:true},{stale:true},{expiresAt:"2025-01-01T00:00:00Z"},{scopeDigest:sha("other")}])
    assert.equal(read(value,changes).status,"UNKNOWN");
  for(const scope of [{project:"other"},{generation:2},{operationId:"two"},{version:"2"},{revision:"other"}])
    assert.equal(read(value,{},scope).status,"UNKNOWN");
});

test("C04 B07. Чужая редакция, будущее, сведения о выпуске и развёртывании",()=>{
  for(const field of ["project","plan","revision","policyDigest","generation"]) {
    for(const [kind,key] of [["delivery","deliveries"],["review","reviews"],["acceptance","acceptances"]]) {
      const row={...values[kind][key][0],[field]:"other"};
      assert.equal(envelope(kind)({[key]:[row]}).status,"UNKNOWN");
    }
    assert.equal(envelope("evidence")({condition:"release",evidence:{...evidence,[field]:"other"}}).status,"UNKNOWN");
  }
  for(const missing of ["environment","version","complete","revoked","authorized","input","output"]) {
    const row={...evidence};
    delete row[missing];
    assert.equal(envelope("evidence")({condition:"deployment",evidence:row}).status,"UNKNOWN");
  }
  const future=new Date(Date.now()+86400000).toISOString();
  assert.equal(envelope("delivery")({deliveries:[{...values.delivery.deliveries[0],observedAt:future}]}).status,"UNKNOWN");
  assert.equal(envelope("evidence")({condition:"release",evidence:{...evidence,observedAt:future}}).status,"UNKNOWN");
});

test("B07. Неизвестный CHECK, исполняемое действие, лишние поля и недоступные ссылки",()=>{
  for(const kind of ["agent","report","requirements","ui"]) {
    const value={...values[kind],html:"<script>secret</script>"};
    if(kind==="requirements") value.matches=[{...value.matches[0],secret:true}];
    assert.deepEqual(ready(envelope(kind)(value)).value,values[kind]);
  }
  for(const [kind,patch] of [["agent",{references:["../private"]}],["report",{references:["https://invalid"]}],
    ["ui",{actions:["eval"]}],["ui",{view:"<script>"}],["checks",{selected:["other"]}],["analyzer",{checks:["other"]}]])
    assert.equal(envelope(kind)({...values[kind],...patch}).status,"UNKNOWN");
  for(const invalid of [{principal:{}},{remarks:[{id:"r",required:true,resolved:"false"}]}])
    for(const [kind,key] of [["review","reviews"],["acceptance","acceptances"]])
      assert.equal(envelope(kind)({[key]:[approval,{...approval,id:"bob",...invalid}]}).status,"UNKNOWN");
});

function moduleFor(kind,capabilities,invoke,id=kind) {
  return {id,kind,apiVersion:1,version:"1",capabilities,invoke};
}
const provider=kind=>({id:kind,kind,capability:methods[kind]});
const writeMethods={
  storage:["snapshot","preview","apply","lookup"],integration:["preview","apply","lookup"],
  registry:["read","apply","lookup"],requirements:["search","read","compare","preview","apply","lookup"],
  checks:["select","run","parse"]
};
for(const [kind,capabilities] of Object.entries(writeMethods)) test("C21. "+kind+" проверяет полный набор методов и запрещает исполняемые привязки",()=>{
  let calls=0;
  const mod=moduleFor(kind,capabilities,()=>{calls++;});
  const p={...provider(kind),...kind==="checks"&&{runners:{C:{files:["file"]}}},
    ...kind==="requirements"&&{source:"main",write:true}};
  const register=(module,providers=[p])=>api.createExtensions({modules:[module],providers});
  ready(register(mod).validate());
  assert.throws(()=>register(mod,[p,p]),/INVALID_PROVIDER/);
  assert.throws(()=>register(mod,[{...p,kind:"identity",capability:"identify"}]),/INVALID_PROVIDER/);
  for(const name of capabilities) {
    const incomplete={...mod,capabilities:capabilities.filter(c=>c!==name)};
    if(["checks","requirements"].includes(kind)&&name!==methods[kind]) {
      const client=register(incomplete);
      assert.equal(client.validate().status,"UNKNOWN");
      assert.equal(client.inspect(kind).enabled,false);
    } else assert.throws(()=>register(incomplete),/INVALID_PROVIDER/);
    if(["apply","lookup","run","parse"].includes(name))
      assert.throws(()=>api.createExtensions({modules:[mod],bindings:[{id:kind,action:"verify",capability:name}]}),/INVALID_BINDING/);
  }
  assert.equal(calls,0);
});

for(const kind of ["storage","integration","registry","requirements"])
  test("C21. "+kind+" сверяет потерянный ответ по версии, области и ключу без новой записи",async()=>{
    const source=kind==="requirements",calls=[];
    const request={operationId:"one",expectedVersion:8,fingerprint:sha("subject"),preview:sha("preview"),
      source:"main",actor:{id:"alice"},delta:{source:"main"}};
    const journal=new Map();
    const client=(patch={},receipt={})=>api.createExtensions({modules:[moduleFor(kind,writeMethods[kind],(method,input)=>{
      calls.push(method);
      const {operationId,fingerprint,expectedVersion}=input;
      if(method==="apply") {
        journal.set(operationId,source?{status:"applied",operationId,fingerprint}:
          {operationId,version:expectedVersion+1,scope:"project"});
        throw Error("Нет ответа");
      }
      const saved=journal.get(operationId);
      return {status:"READY",scopeDigest:input.scopeDigest,...patch,value:{...saved,...receipt}};
    })]});
    const invoke=async(capability,patch,receipt)=>{
      const scope={kind,capability,version:"1",provider:kind,project:"store",invocation:"provider",...request};
      const saved={...scope,scopeDigest:digest(scope)};
      const response=await client(patch,receipt).invoke(kind,capability,saved);
      return api.resolveExtensionResult(kind,capability,response,saved);
    };
    assert.equal((await invoke("apply")).status,"UNKNOWN");
    for(const patch of [{scopeDigest:undefined},{scopeDigest:sha("other")},{status:"UNKNOWN"}])
      assert.equal((await invoke("lookup",patch)).status,"UNKNOWN");
    for(const receipt of [{operationId:"other"},...(source?[{status:"other"},{fingerprint:sha("other")}]:
      [{version:8},{version:10},{scope:"instance"}])])
      assert.equal((await invoke("lookup",{},receipt)).status,"UNKNOWN");
    assert.deepEqual(ready(await invoke("lookup")).value,journal.get(request.operationId));
    assert.equal(calls.filter(method=>method==="apply").length,1);
  });

test("C21 R1. Клиент требований сверяет отсутствие второй операции после потери ответа первой",async()=>{
  const {connectProviders}=await installedModule("application/core-extension-results");
  const kind="requirements",writes=[],journal=new Map();
  const open=(invalid)=>{
    const mod=moduleFor(kind,writeMethods[kind],(method,{operationId,fingerprint,scopeDigest})=>{
      if(method==="apply") {
        writes.push(operationId);
        journal.set(operationId,{status:"applied",operationId,fingerprint});
        if(writes.length===1) throw Error("Нет ответа");
      }
      const saved=journal.get(operationId);
      const response={status:"READY",scopeDigest,value:saved??{status:"absent",operationId,fingerprint}};
      if(!saved&&invalid) {
        if(invalid==="missing") delete response.scopeDigest;
        else if(invalid==="scopeDigest") response.scopeDigest=sha("other");
        else response.value[invalid]="other";
      }
      return response;
    });
    const extensions=api.createExtensions({modules:[mod],providers:[{...provider(kind),source:"main",write:true}]});
    return connectProviders({extensions}).requirementClients.main;
  };
  const request=operationId=>({project:"store",actor:{id:"alice"},delta:{source:"main"},expectedVersion:8,
    preview:sha("preview"),operationId,fingerprint:sha(operationId)});
  const first=request("one"),second=request("two");
  assert.equal((await open().apply(first)).status,"UNKNOWN");
  assert.deepEqual(await open().lookup(first),journal.get("one"));
  for(const field of ["missing","scopeDigest","status","operationId","fingerprint"]) {
    assert.equal((await open(field).lookup(second)).status,"UNKNOWN",field);
    assert.deepEqual(writes,["one"]);
  }
  assert.deepEqual(await open().lookup(second),{status:"absent",operationId:"two",fingerprint:second.fingerprint});
  assert.equal((await open().apply(second)).status,"applied");
  for(const row of [first,second]) assert.deepEqual(await open().lookup(row),journal.get(row.operationId));
  assert.deepEqual(writes,["one","two"]);
});

const events=["beforeCreate","afterCreate","beforeReview","afterApproval","beforeStage","afterStage","beforeVerification",
  "afterDelivery","beforeAcceptance","afterAcceptance","beforeComplete","afterComplete","afterArchive"];
const context={project:"store",operationId:"begin",subject:"add-catalog",generation:1};
function handlers(event,invoke,journal,{predecessor="required",...options}={}) {
  const modules=[moduleFor("integration",[event],invoke,"hook")];
  const hooks=[{id:"a",event,module:"hook",mode:"required",executor:"auto",dependencies:["z"]},
    {id:"z",event,module:"hook",mode:predecessor,...predecessor==="required"&&{executor:"auto"}}];
  return api.createExtensions({modules,hooks,journal,...options});
}
for(const event of events) test(event+" · журнал обработчиков, порядок, ошибка, потеря ответа и повтор",async()=>{
  for(const outcome of ["READY","BLOCKED","lost","wrong"]) {
    const journal=new Map(),calls=[];
    const open=options=>handlers(event,(actual,{operationId})=>{
      calls.push([actual,operationId]);
      if(outcome==="lost") throw Error("Нет ответа");
      if(outcome==="wrong") return {status:"READY",operationId:"wrong"};
      return {status:outcome,operationId};
    },journal,options);
    const view=ready(await open().dispatch(event,context,true));
    assert.deepEqual(view.effects.map(e=>e.id),["z","a"]);
    assert.equal(journal.size,0);
    assert.deepEqual(calls,[]);
    const rows=view.effects.map(e=>[event,e.operationId]);
    const wanted=outcome==="READY"?"READY":outcome==="BLOCKED"?"BLOCKED":"UNKNOWN";
    for(let i=0;i<2;i++) {
      const result=await open().dispatch(event,context);
      assert.equal(result.status,wanted);
      assert.deepEqual(calls,wanted==="READY"?rows:rows.slice(0,1));
      assert.equal(journal.size,calls.length);
      assert.deepEqual(result.effects.map(e=>e.status),calls.map(()=>wanted));
    }
    const changed=await open().dispatch(event,{...context,actor:"other"});
    assert.equal(changed.reasons[0].code,"OPERATION_CONFLICT");
    for(const options of [{disabled:["hook"]},{modules:[]}]) {
      const missing=await open(options).dispatch(event,context);
      assert.equal(missing.status,"UNKNOWN");
      assert.equal(missing.reasons[0].code,"HOOK_UNAVAILABLE");
    }
    assert.deepEqual(calls,wanted==="READY"?rows:rows.slice(0,1));
  }
});

test("B07. Повтор после обрыва сверяет начатый шаг при отключённом модуле, продолжает только дочерний",async()=>{
  const journal=new Map(),calls=[];
  const open=options=>handlers("beforeCreate",(_,row)=>{
    calls.push(row.operationId);
    if(calls.length===1) throw Error("lost");
    return {status:"READY",operationId:row.operationId};
  },journal,options);
  const dispatch=(api,progress)=>api.dispatch("beforeCreate",context,false,progress);
  const failed=await dispatch(open());
  assert.equal(failed.status,"UNKNOWN");
  const [first]=failed.effects;
  let proof="foreign";
  const seen=[];
  const progress={
    resolve:key=>proof===key?{recorded:"READY"}:{status:"UNKNOWN"},
    begin(row,resolve,available){
      seen.push([row.id,available]);
      return row.id===first.id?resolve(row.operationId):undefined;
    },
    finish(row,status){assert.equal(row.id,"a");assert.equal(status,"READY");}
  };
  assert.equal((await dispatch(open(),progress)).status,"UNKNOWN");
  proof=first.operationId;
  assert.equal((await dispatch(open({disabled:["hook"]}),progress)).status,"UNKNOWN");
  assert.deepEqual(seen,[["z",true],["z",false],["a",false]]);
  assert.deepEqual(calls,[first.operationId]);
  const result=ready(await dispatch(open(),progress));
  ready(await dispatch(open(),progress));
  assert.deepEqual(calls,result.effects.map(e=>e.operationId));
});

for(const lost of [false,true]) test("B07-R2. Отказ автоматического предшественника обязательного шага "+(lost?"после обрыва":"сразу"),async()=>{
  const journal=new Map(),calls=[],receipts=new Map(),lookups=[];
  const event="beforeCreate";
  const dispatch=progress=>handlers(event,(_,row)=>{
    calls.push(row.operationId);
    const result={status:"BLOCKED",operationId:row.operationId};
    receipts.set(row.operationId,result);
    if(lost) throw Error("Нет ответа");
    return result;
  },journal,{predecessor:"auto"}).dispatch(event,context,false,progress);
  const first=await dispatch();
  const key=first.effects[0].operationId;
  const blocked=result=>{
    assert.equal(result.status,"BLOCKED");
    assert.equal(result.reasons[0].code,"HOOK_REQUIRED");
    assert.deepEqual(result.effects.map(({id,mode,status})=>[id,mode,status]),
      [["z","auto","BLOCKED"],["a","required","pending"]]);
  };
  if(lost) {
    assert.equal(first.status,"UNKNOWN");
    assert.equal(first.reasons[0].code,"HOOK_INCOMPLETE");
  } else blocked(first);
  const progress={
    resolve(operationId){
      lookups.push(operationId);
      const receipt=receipts.get(operationId);
      return receipt?.operationId===operationId?{recorded:receipt.status}:{status:"UNKNOWN"};
    },
    begin(row,resolve){return row.id==="z"?resolve(row.operationId):undefined;}
  };
  for(let i=0;i<2;i++) blocked(await dispatch(lost?progress:undefined));
  assert.deepEqual(lookups,lost?[key,key]:[]);
  assert.deepEqual(calls,[key]);
  assert.deepEqual([...journal.keys()],[key]);
});

test("B07. Два одновременных запуска делят журнал и не выполняют один эффект дважды",async()=>{
  const data=new Map(),calls=[];
  const journal={get:key=>data.get(key),set:(key,value)=>data.set(key,value),
    reserve(key,value){if(data.has(key)) return false;data.set(key,value);return true;}};
  const run=()=>handlers("afterStage",(_,row)=>{calls.push(row.operationId);return {status:"READY"};},journal)
    .dispatch("afterStage",context);
  const results=await Promise.all([run(),run()]);
  assert.deepEqual(results.map(r=>r.status).sort(),["READY","UNKNOWN"]);
  const done=ready(await run());
  assert.deepEqual(calls,done.effects.map(e=>e.operationId));
});

test("N25 B07. Провайдер удостоверения не заменяет полномочий, отзыв после просмотра не меняет проект",async t=>{
  const {root,request,options,open}=await catalog(t);
  let allowed=true,authorized=true;
  const modules=["identity","coordination"].map(kind=>moduleFor(kind,[methods[kind]],(_,scope)=>({
    status:"READY",scopeDigest:scope.scopeDigest,value:kind==="identity"?
      {actor:{...options.actor,project:"store",source:"external",authorized,revoked:false,
        server:"demo",expiresAt:new Date(Date.now()+3600000).toISOString()}}:
      {permissions:{read:true,attach:allowed}}
  })));
  const extensions=api.createExtensions({modules,providers:modules.map(m=>provider(m.kind))});
  const client=observe=>open({actor:undefined,extensions,observe});
  const before=snapshot(root);
  const {digest,operationId}=ready(await client().preview(request));
  allowed=false;
  assert.equal((await client().apply({...request,digest,operationId})).status,"BLOCKED");
  allowed=true;
  const refused=client(()=>({permissions:{attach:false}}));
  assert.equal((await refused.preview(request)).reasons[0].code,"PERMISSION_DENIED");
  authorized=false;
  assert.equal((await client().preview(request)).status,"UNKNOWN");
  assert.deepEqual(snapshot(root),before);
});

test("N25 B08. Разрешение coordination сохраняет проверку исходного наблюдения",async t=>{
  const {request,open,root}=await catalog(t);
  const extensions=api.createExtensions({modules:[moduleFor("coordination",["authorize"],(_,scope)=>({
    status:"READY",scopeDigest:scope.scopeDigest,value:{permissions:{attach:true}}
  }))],providers:[provider("coordination")]});
  const before=snapshot(root);
  const facts={permissions:{attach:true}};
  const {digest,operationId}=ready(await open({extensions}).preview(request));
  for(const grouped of [false,true]) {
    const client=row=>open({extensions,...(grouped?{
      observeMany:({revision,requests:[scope]})=>({revision,results:{[scope.key]:row(scope)}})
    }:{observe:row})});
    for(const invalid of [{revision:"other",stamp:{},facts},{revision:"other",facts},{stamp:{},facts},
      {stamp:{},permissions:facts.permissions},{stamp:null,facts},{facts:null},{facts:[]},{facts:"text"}])
      await t.test((grouped?"observeMany ":"observe ")+JSON.stringify(invalid),async()=>{
        const observer=client(()=>invalid);
        assert.equal((await observer.preview(request)).status,"UNKNOWN");
        assert.equal((await observer.apply({...request,operationId,digest})).status,"UNKNOWN");
      });
    ready(await client(({revision,stamp})=>({revision,stamp,facts})).preview(request));
  }
  assert.deepEqual(snapshot(root),before);
});

test("N25. Встроенный CLI получает сеанс от провайдера identity",async t=>{
  const {request,options,open,root,id}=await catalog(t);
  const actor={...options.actor,project:"store",source:"local"};
  const mod=moduleFor("identity",["identify"],(_,scope)=>({status:"READY",scopeDigest:scope.scopeDigest,value:{actor}}));
  const providers=[provider("identity")];
  const extensions=api.createExtensions({modules:[mod],providers});
  const draft=await call(open({actor:undefined,extensions}),request);
  const adapter=`
    import {runCLI} from ${JSON.stringify(pathToFileURL(bin).href)};
    import {createExtensions} from ${JSON.stringify(pathToFileURL(join(bin,"../../dist/index.js")).href)};
    const mod={...${JSON.stringify(mod)},invoke:(_,scope)=>({
      status:"READY",scopeDigest:scope.scopeDigest,value:{actor:${JSON.stringify(actor)}}
    })};
    const extensions=createExtensions({modules:[mod],providers:${JSON.stringify(providers)}});
    await runCLI(["core","activate","--preview","--json"],{core:{extensions,archiveFacts:{required:true}}});
  `;
  for(const token of [undefined,"f".repeat(64)]) await t.test(token?"с переменной":"без переменной",()=>{
    const result=spawnSync(process.execPath,["--input-type=module","-e",adapter],{
      cwd:root,input:JSON.stringify({id,expected:draft.stamp}),encoding:"utf8",
      env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"",PLANSTAGE_SESSION:token}
    });
    assert.equal(result.status,0,result.stderr+result.stdout);
    ready(JSON.parse(result.stdout));
  });
});

test("C17 N27. Состояние ограничено экземпляром, смена незадействованного модуля не меняет политику",async t=>{
  const {open,request,id,unit}=await catalog(t);
  let calls=0;
  const registry=version=>api.createExtensions({modules:[
    {...moduleFor("report",["summarize"],()=>{calls++;return {status:"READY"};}),version}
  ]});
  const first=registry("1"),second=registry("2");
  const original=open({extensions:first});
  const draft=await call(original,request);
  const {stamp:expected}=await call(original,{action:"activate",id,expected:draft.stamp});
  const begin={id,unit,expected,action:"begin"};
  const {digest,operationId,confirmation}=ready(await original.preview(begin));
  const preview=ready(first.disable("report"));
  assert.equal(preview.scope,"instance");
  assert.equal(first.disable("report","other").status,"BLOCKED");
  assert.equal(ready(first.disable("report",preview.digest)).enabled,false);
  assert.equal(ready(second.inspect("report")).enabled,true);
  ready(await open({extensions:second}).apply({...begin,digest,operationId,confirmation}));
  assert.equal(calls,0);
});

test("B07 N29. Кворум двух независимых голосов проверяется без повторного вызова внешнего модуля",async t=>{
  const {open,request,id,unit}=await catalog(t);
  request.graph.settings={review:{rules:[{type:"architecture",source:"user",quorum:2,independent:true,actions:["activate"]}]}};
  const facts={authors:["alice"],authorsComplete:true,reviewsComplete:true,reviews:[]};
  const core=open({revisionFacts:facts});
  const draft=await call(core,request);
  const activate={id,action:"activate",expected:draft.stamp};
  const {operationId,digest,scope}=ready(await core.preview(activate));
  const approve=id=>({id,principal:id,target:scope.target,type:"architecture",decision:"approved",
    source:"user",authorized:true,independent:true,at:"2025-01-01T10:00:00Z"});
  const calls=[];
  const journal=new Map();
  const client=()=>api.createExtensions({journal,modules:[moduleFor("review",["beforeReview"],(_,input)=>{
    calls.push(input.operationId);
    return {status:"READY",operationId:input.operationId};
  })],hooks:[{id:"gate",module:"review",event:"beforeReview",mode:"required",executor:"auto"}]});
  const dispatch=()=>client().dispatch("beforeReview",{...context,operationId,subject:scope.target});
  const [effect]=ready(await dispatch()).effects;
  for(const [patch,status] of [[{principal:"bob"},"BLOCKED"],[{principal:{}},"UNKNOWN"],[{id:"alice"},"BLOCKED"],
    [{remarks:[{id:"r",required:true,resolved:"false"}]},"UNKNOWN"],[{remarks:[{required:true,resolved:false}]},"BLOCKED"]]) {
    ready(await dispatch());
    facts.reviews=[approve("bob"),{...approve("carol"),...patch}];
    const refusal=await core.apply({...activate,digest,operationId});
    assert.equal(refusal.status,status,JSON.stringify(refusal.reasons));
    assert.deepEqual(ready(await core.read({id,action:"history"})).stamp,draft.stamp);
  }
  facts.reviews=[approve("bob"),approve("carol")];
  const command={...activate,digest,operationId};
  const active=ready(await core.apply(command));
  ready(await dispatch());
  assert.deepEqual(ready(await core.apply(command)).stamp,active.stamp);
  const ctx=ready(await core.read({id,unit,action:"context"}));
  assert.equal(ctx.choice.id,unit);
  assert.deepEqual(calls,[effect.operationId]);
});

const checkFile=".planstage/checks/lint.yaml",ruleFile=".planstage/rules/required.yaml";
async function declarations(t) {
  const project=await catalog(t,{declarations:{checks:["checks/lint.yaml"],rules:["rules/required.yaml"]}});
  const {put,options,open}=project;
  const check={version:1,id:"lint",type:"lint",files:["code.ts"]};
  const rule={version:1,id:"required",checks:["lint"]};
  put("code.ts","export const x=1");
  const write=(a=check,b=rule)=>{
    const files={};
    for(const [path,row] of [[checkFile,a],[ruleFile,b]]) {
      const raw=JSON.stringify(row);
      put(path,raw);
      files[path]=sha(raw);
    }
    const projectBinding={...options.projectBinding,files};
    return extra=>open({projectBinding,...extra});
  };
  return {...project,check,rule,write};
}

test("C21. Файлы задают обязательный CHECK, только доверенный клиент запускает его после последней сверки",async t=>{
  const {api:unbound,write,request,id,put,check}=await declarations(t);
  const client=write();
  assert.equal((await unbound.preview(request)).reasons[0].code,"DECLARATION_UNCONFIRMED");
  const draft=await call(client(),request);
  const {stamp:expected}=await call(client(),{action:"activate",id,expected:draft.stamp});
  const verify={action:"verify",id,expected};
  const run=async api=>{
    const {digest,operationId}=ready(await api.preview(verify));
    return api.apply({...verify,digest,operationId});
  };
  const missing=await run(client());
  assert.equal(missing.status,"UNKNOWN");
  assert.deepEqual(missing.coverage.required,["lint"]);
  assert.deepEqual(missing.observations,[]);
  let runs=0,reads=0;
  const runners={lint:{version:"1",run(){runs++;return {passed:true,complete:true,observed:"OK"};}}};
  const {operationId,digest}=ready(await client({runners}).preview(verify));
  const changed=client({runners,observe:()=>{
    if(++reads===2) put(checkFile,JSON.stringify({...check,required:false}));
    return {};
  }});
  const result=await changed.apply({...verify,operationId,digest});
  assert.equal(result.reasons[0].code,"DECLARATION_CHANGED");
  assert.equal(runs,0);
  write();
  const verified=ready(await client({runners}).apply({...verify,operationId,digest}));
  assert.equal(verified.observations[0].report.observed,"OK");
  assert.equal(runs,1);
});

test("C21. Невалидная версия, ссылка, цикл, повтор ID, команда или выход за корень запрещают подключение",async t=>{
  const {check,rule,root,write,request}=await declarations(t);
  for(const [a,b] of [
    [{...check,version:2}], [{...check,command:"run"}], [{...check,module:"local"}],
    [{...check,files:["../outside"]}], [{...check,type:"wrong"}],
    [check,{...rule,checks:["missing"]}], [check,{...rule,id:"lint"}],
    [check,{...rule,checks:["required"]}], [check,{...rule,execute:true}]
  ]) {
    const client=write(a,b);
    const before=snapshot(root);
    const rejected=await client().preview(request);
    assert.equal(rejected.status,"BLOCKED",JSON.stringify([a,b,rejected.reasons]));
    assert.deepEqual(snapshot(root),before);
  }
  const client=write();
  const target=join(root,checkFile);
  rmSync(target);
  symlinkSync(join(root,ruleFile),target);
  assert.equal((await client().preview(request)).status,"BLOCKED");
});

for(const kind of ["schemas","workflows","templates","presets"])
  test("C21. Файлы "+kind+" не меняют выбранную схему OpenSpec",async t=>{
    const {request,api,root}=await catalog(t,{declarations:{[kind]:[kind+"/brief.yaml"]}});
    const before=snapshot(root);
    assert.equal((await api.preview(request)).status,"BLOCKED");
    assert.deepEqual(snapshot(root),before);
  });
