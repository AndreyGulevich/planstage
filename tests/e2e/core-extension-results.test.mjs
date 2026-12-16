import test,{before} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync,symlinkSync,existsSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {bin,emptyProject} from "../helpers/packed.mjs";

let api;
before(async()=>{api=await import(pathToFileURL(join(bin,"../../dist/index.js")));});
const capabilities={schema:"validate",workflow:"readiness",template:"render",requirements:"search",
  identity:"identify",coordination:"authorize",registry:"read",delivery:"inspect",evidence:"verify",
  analyzer:"analyze",checks:"select",review:"assess",acceptance:"assess",storage:"snapshot",
  integration:"preview",agent:"context",report:"summarize",ui:"view"};
const create={id:"demo",action:"create",goal:"Таймер",tasks:["Запустить"]};
const finish={id:"demo",action:"finish",unit:"T-01"};
const status={id:"demo",action:"status"};
const ok=result=>{assert.equal(result.status,"READY",JSON.stringify(result));return result;};
const confirmation=({digest,operationId})=>({digest,operationId});
async function execute(app,input) {
  return ok(await app.apply({...input,...confirmation(ok(await app.preview(input)))}));
}
function client(root,handlers,options={}) {
  const providers=Object.keys(handlers).map(kind=>({id:kind,kind,capability:capabilities[kind]}));
  const modules=providers.map(({kind,id,capability})=>({kind,id,apiVersion:1,version:"1",
    capabilities:kind==="storage"?["snapshot","preview","apply","lookup"]:
      ["registry","integration"].includes(kind)?[capability,"apply","lookup"]:[capability],
    async invoke(method,input) {
      return {status:"READY",scopeDigest:input.scopeDigest,value:await handlers[kind](input,method)};
    }}));
  return api.createPlanStageCore({root,...options,extensions:api.createExtensions({modules,providers})});
}
const project=()=>emptyProject().cwd;
const policy={coordination:{mode:"self",registry:"shared",identity:"local"}};
for(const kind of Object.keys(capabilities)) test(kind+" · отсутствующий предметный результат не подтверждает чтение",async()=>{
  let empty=false;
  const app=client(project(),{[kind]:()=>empty?undefined:{version:0}},{policy:kind==="registry"?policy:{}});
  if(["agent","report","ui"].includes(kind)) await execute(app,create);
  empty=true;
  const invalid=await (kind==="requirements"?app.read({action:"explore"}):
    ["agent","report","ui"].includes(kind)?app.read({...status,...(kind==="agent"&&{action:"context"})}):
    ["integration","storage"].includes(kind)?app.tools({tool:"extensions",mode:"preview",id:kind,target:"timer"}):
    app.preview({...create,action:"propose"}));
  assert.equal(invalid.status,"UNKNOWN",JSON.stringify(invalid));
});

test("Планирование добавляет обязательные документы и узлы, текст предложения и найденные правила",async()=>{
  let previous,stale=false;
  const app=client(project(),{
    schema:()=>({documents:["scope"]}),workflow:()=>({nodes:[{id:"research",dependsOn:["tasks"]}]}),
    template:input=>({text:"Область "+input.plan.goal}),
    requirements:({query})=>({matches:[{id:"limit",source:"timer",text:query,secret:"скрыто"}]})
  });
  const proposal=ok(await app.preview({...create,action:"propose"}));
  assert.equal(proposal.proposal.scope,"Область Таймер");
  const pending=await app.preview(create);
  assert.notEqual(pending.status,"READY");
  assert.deepEqual(pending.next.sort(),["research","scope"]);
  await execute(app,{...create,documents:{scope:"Явное решение",research:"Есть"}});
  const found=ok(await app.read({action:"explore",query:"правило"}));
  assert.deepEqual(found.rules,[{id:"limit",source:"timer",text:"правило"}]);
  const mod={id:"text",kind:"template",apiVersion:1,version:"1",capabilities:["render"],
    invoke(method,input){return stale?previous:(previous={status:"READY",scopeDigest:input.scopeDigest,value:{text:"Проверено"}});}};
  const extensions=api.createExtensions({modules:[mod],providers:[{id:"text",kind:"template",capability:"render"}]});
  const other=api.createPlanStageCore({root:project(),extensions});
  const input={...create,action:"propose",operationId:"one"};
  ok(await other.preview(input));
  stale=true;
  for(const change of [{id:"other"},{goal:"Ещё"},{operationId:"two"}])
    assert.equal((await other.preview({...input,...change})).status,"UNKNOWN");
});
test("Полномочия учитывают только подтверждённую личность и запрет на действие",async()=>{
  let allowed=true;
  const app=client(project(),{identity:({project})=>({actor:{id:"alice",source:"local",project}}),
    coordination:()=>({permissions:{read:true,finish:allowed}})});
  await execute(app,create);
  assert.equal(ok(await app.read(status)).actor,"alice");
  const request={...finish,...confirmation(ok(await app.preview(finish)))};
  allowed=false;
  assert.equal((await app.apply(request)).status,"BLOCKED");
});
for(const kind of ["analyzer","checks"]) test(kind+" · выбирает зарегистрированный CHECK и сохраняет обязательные",async()=>{
  let chosen="optional";
  const app=client(project(),{[kind]:()=>kind==="analyzer"?
    {checks:[chosen],complete:true,inputDigest:"a".repeat(64),unknown:[]}:{selected:[chosen]}},
    {policy:{checks:{policy:kind==="analyzer"?"adaptive":"explicit",rules:[{id:"optional",type:"lint"}]}}});
  await execute(app,{...create,checks:[{id:"always",type:"lint"}]});
  const selection=ok(await app.read({...status,action:"checks"}));
  assert.deepEqual(selection.selected.filter(r=>r.required).map(r=>r.id).sort(),["always","optional"]);
  chosen="other";
  assert.equal((await app.read({...status,action:"checks"})).status,"UNKNOWN");
});

test("Поставка, свидетельство, ревью и приёмка проходят через условия закрытия и проверку области",async()=>{
  const now=new Date(Date.now()-1000).toISOString();
  const config={delivery:{strategy:"plan",provider:"git",target:"main",maxAgeMs:3600000},
    review:{plan:{required:true,source:"external"}},acceptance:{mode:"external",require:["release"]}};
  let broken;
  const record=({project,plan,generation,revision,policyDigest},kind)=>({
    id:kind,project,plan:broken===kind?"other":plan.id,generation,revision,policyDigest,
    source:"external",subject:"plan",decision:"approved",authorized:true,complete:true,revoked:false,
    observedAt:now,input:"old",output:"new",status:"READY"});
  const app=client(project(),{
    delivery:i=>({deliveries:[{...record(i,"delivery"),source:"git",target:"main",author:"alice",
      units:["T-01","plan"],integrated:true,preserved:true}]}),
    review:i=>({reviews:[record(i,"review")]}),acceptance:i=>({acceptances:[record(i,"acceptance")]}),
    evidence:i=>({condition:"release",evidence:{...record(i,"evidence"),version:"1.2.0"}})
  },{policy:config});
  await execute(app,create);
  await execute(app,finish);
  const close={id:"demo",action:"complete"};
  const request={...close,...confirmation(ok(await app.preview(close)))};
  for(broken of ["review","acceptance","delivery","evidence"])
    assert.equal((await app.apply(request)).status,"UNKNOWN",broken);
  broken=undefined;
  const receipt=ok(await app.apply(request)).receipt;
  assert.deepEqual(receipt.approvals.map(r=>r.id).sort(),["acceptance","review"]);
});

test("Контекст, отчёт и UI ограничены доступными ссылками, представлениями и действиями",async()=>{
  let bad=false;
  const app=client(project(),{
    agent:()=>({instructions:"Инструкция",references:[bad?"../secrets":"docs/plans/demo.md"],secret:"скрыто"}),
    report:()=>({summary:"Проверено",references:[bad?"https://invalid":"docs/plans/demo.md"],secret:"скрыто"}),
    ui:()=>({view:"checks",actions:[bad?"eval":"history"],html:"<script>скрыто</script>"})
  });
  await execute(app,create);
  const context=ok(await app.read({...status,action:"context"}));
  const detail=ok(await app.read(status));
  assert.deepEqual(context.agent,{instructions:"Инструкция",references:["docs/plans/demo.md"]});
  assert.deepEqual(detail.report,{summary:"Проверено",references:["docs/plans/demo.md"]});
  assert.deepEqual(detail.ui,{view:"checks",actions:["history"]});
  assert.ok(!JSON.stringify([detail,context]).includes("скрыто"));
  bad=true;
  for(const action of ["status","context"]) assert.equal((await app.read({...status,action})).status,"UNKNOWN");
  assert.equal((await app.read()).plans.length,1);
});

for(const kind of ["storage","integration","registry"]) test(kind+" · условная запись с потерей ответа и сверкой в новом экземпляре",async()=>{
  const root=project();
  let writes=0,lookups=0,version=0,wrong=true;
  const open=()=>client(root,{[kind]:(input,method)=>{
    if(method==="read") return {registry:{version,entries:[],complete:true}};
    if(method==="snapshot") return {version};
    if(method==="preview") return {expectedVersion:version,preview:"a".repeat(64),scope:"project"};
    if(method==="apply") {
      assert.equal(input.expectedVersion,version);
      writes++;
      version++;
      throw Error("Ответ потерян");
    }
    lookups++;
    return {operationId:wrong?"other":input.operationId,version,scope:"project"};
  }},{policy:kind==="registry"?policy:{}});
  const app=open();
  await execute(app,create);
  const registry=kind==="registry";
  const change=registry?{id:"demo",action:"claim",unit:"T-01"}:{tool:"extensions",id:kind,target:"timer"};
  const view=async()=>ok(await (registry?app.preview(change):app.tools({...change,mode:"preview"})));
  const apply=(app,result)=>registry?app.apply({...change,...confirmation(result)}):
    app.tools({...change,mode:"apply",...confirmation(result)});
  const first=await view();
  assert.equal(writes,0);
  version++;
  assert.notEqual((await apply(app,first)).status,"READY");
  assert.equal(writes,0);
  const current=await view();
  assert.equal((await apply(app,current)).status,"UNKNOWN");
  const recover=async()=>{
    const other=open();
    const probe=ok(await other.recover({operationId:current.operationId}));
    return other.recover(confirmation(probe));
  };
  assert.equal((await recover()).status,"UNKNOWN");
  wrong=false;
  const confirmed=ok(await recover());
  assert.equal(confirmed.outcome[registry?"registryVersion":"versionAfter"],2);
  ok(await apply(open(),current));
  assert.deepEqual([writes,lookups],[1,2]);
});

test("Смена состояния ограничена экземпляром, неиспользуемый модуль не мешает чтению",async()=>{
  const root=project();
  const open=()=>api.createPlanStageCore({root,extensions:api.createExtensions({modules:[{id:"plugin",kind:"report",version:"1",
    apiVersion:1,capabilities:["summarize"],invoke(){throw Error("Не используется");}}]})});
  const app=open();
  await execute(app,create);
  const request={tool:"extensions",mode:"disable",id:"plugin"};
  const before=ok(await app.tools(request));
  assert.equal(before.scope,"instance");
  assert.equal(ok(await app.tools({...request,...confirmation(before)})).outcome.scope,"instance");
  assert.equal(open().extensions.inspect("plugin").enabled,true);
  ok(await app.read(status));
});

const lifecycle=[
  [create,"beforeCreate","afterCreate"],
  [{action:"review"},"beforeReview","afterApproval"],
  [finish,"beforeStage","afterStage"],
  [{action:"verify"},"beforeVerification"],
  [{action:"deliver",reference:"ci/demo",reason:"Отчёт"},"afterDelivery"],
  [{action:"accept"},"beforeAcceptance","afterAcceptance"],
  [{action:"complete"},"beforeComplete","afterComplete"],
  [{action:"archive"},"afterArchive"]
];
const events=lifecycle.flatMap(([, ...events])=>events);
for(const event of events) test(event+" · порядок, отказ, потеря ответа и продолжение с дочернего шага",async()=>{
  for(const lose of [false,true]) {
    const root=project(),calls=[],queries=[];
    let proof="unrelated";
    const open=()=>api.createPlanStageCore({root,policy:{acceptance:{mode:"manual"},
      delivery:{strategy:"manual",provider:"manual",target:"main",witnesses:["local"]}},
      extensions:api.createExtensions({modules:[{id:"handler",kind:"integration",version:"1",apiVersion:1,
        capabilities:[event],invoke(actual,{operationId}) {
          calls.push([actual,operationId]);
          if(calls.length===1) {
            if(lose) throw Error("Нет ответа");
            return {status:"BLOCKED"};
          }
          return {status:"READY"};
        }}],hooks:[{id:"a",event,module:"handler",mode:"auto",dependencies:["z"]},
          {id:"z",event,module:"handler",mode:"required",executor:"auto"}]}),
      resolveOutcome(id){queries.push(id);return {status:"READY",operationId:proof};}});
    const app=open();
    for(const [operation,...steps] of lifecycle) {
      const input={id:"demo",...operation};
      if(!steps.includes(event)) {await execute(app,input);continue;}
      if(event==="beforeVerification") await execute(app,{...input,mode:"plan"});
      const view=ok(await app.preview(input));
      const rows=view[event.startsWith("before")?"before":"after"];
      assert.deepEqual(rows.map(r=>r.id),["z","a"]);
      assert.deepEqual(calls,[]);
      const request={...input,...confirmation(view)};
      const result=await app.apply(request);
      assert.equal(result.status,lose?"UNKNOWN":"BLOCKED");
      assert.deepEqual(calls,[[event,rows[0].operationId]]);
      if(!lose) break;
      const recover=async()=>{
        const other=open();
        const probe=ok(await other.recover({operationId:view.operationId}));
        return other.recover(confirmation(probe));
      };
      assert.equal((await recover()).status,"UNKNOWN");
      proof=rows[0].operationId;
      ok(await recover());
      ok(await open().apply(request));
      assert.deepEqual(calls,rows.map(r=>[event,r.operationId]));
      assert.deepEqual(queries,[proof,proof]);
      break;
    }
  }
});

test("Даже одиночный обработчик отклоняет подтверждение чужой операции",async()=>{
  for(const event of ["beforeCreate","afterCreate"]) {
    const root=project();
    let calls=0,proof="wrong";
    const open=()=>api.createPlanStageCore({root,extensions:api.createExtensions({
      modules:[{id:"hook",kind:"report",version:"1",apiVersion:1,capabilities:[event],invoke(){calls++;throw Error();}}],
      hooks:[{id:"only",module:"hook",event,mode:"required",executor:"auto"}]
    }),resolveOutcome:()=>({status:"READY",operationId:proof})});
    const app=open();
    const view=ok(await app.preview(create));
    assert.equal((await app.apply({...create,...confirmation(view)})).status,"UNKNOWN");
    const resume=async()=>{
      const next=open(),probe=ok(await next.recover({operationId:view.operationId}));
      return next.recover(confirmation(probe));
    };
    assert.equal((await resume()).status,"UNKNOWN");
    proof=(view.before??view.after)[0].operationId;
    ok(await resume());
    assert.equal(calls,1);
  }
});

test("Провайдеры не переопределяют запрет наблюдателя и не регистрируют запись как проверку",async()=>{
  const app=client(project(),{coordination:()=>({permissions:{read:true,create:true}})},
    {observe:()=>({permissions:{create:false}})});
  assert.equal((await app.preview(create)).status,"BLOCKED");
  const mod={id:"store",kind:"storage",apiVersion:1,version:"1",capabilities:["snapshot","apply"],invoke(){throw Error();}};
  assert.throws(()=>api.createExtensions({modules:[mod],providers:[{id:mod.id,kind:"storage",capability:"snapshot"}]}));
  assert.throws(()=>api.createExtensions({modules:[mod],bindings:[{id:mod.id,action:"create",capability:"apply"}]}));
  assert.throws(()=>api.createExtensions({modules:[mod],providers:[{id:mod.id,kind:"identity",capability:"identify"}]}));
});

test("Неподтверждённая версия и область не подтверждают запись после перезапуска",async()=>{
  let original,version=8,scope="project",calls=0;
  const root=project();
  const open=()=>client(root,{integration:({operationId},method)=>{
    if(method==="preview") return {expectedVersion:8,preview:"c".repeat(64),scope:"project"};
    if(method==="apply") {original=operationId;calls++;}
    return {operationId:original,version,scope};
  }});
  const input={tool:"extensions",id:"integration",target:"timer"};
  const app=open(),view=ok(await app.tools({...input,mode:"preview"}));
  assert.equal((await app.tools({...input,mode:"apply",...confirmation(view)})).status,"UNKNOWN");
  const resume=async()=>{
    const app=open(),probe=ok(await app.recover({operationId:view.operationId}));
    return app.recover(confirmation(probe));
  };
  version=9;
  scope="instance";
  assert.equal((await resume()).status,"UNKNOWN");
  scope="project";
  assert.equal(ok(await resume()).outcome.versionAfter,9);
  assert.equal(calls,1);
});

test("UI отвергает неизвестный вид, отчёт с чужой ссылкой и исполняемое действие",async()=>{
  for(const [kind,value] of [["ui",{view:"<script>",actions:[]}],["ui",{view:"work",actions:["eval"]}],
    ["report",{summary:"secret",references:["../private"]}]]) {
    const app=client(project(),{[kind]:()=>value});
    await execute(app,create);
    assert.equal((await app.read(status)).status,"UNKNOWN");
  }
});

function approval({plan,project,generation,revision,policyDigest},id="alice") {
  return {id,source:"external",authorized:true,subject:"plan",decision:"approved",
    plan:plan.id,project,generation,revision,policyDigest};
}
for(const [name,invalid] of [["principal",{principal:{}}],["resolved",{remarks:[{id:"r",required:true,resolved:"false"}]}]])
  test("B07-R1 · неверный тип "+name+" исключает голос до подсчёта кворума",async()=>{
    let inject=false;
    const app=client(project(),{review:scope=>({reviews:inject?
      [approval(scope),approval(scope)].map(row=>({...row,...structuredClone(invalid)})):
      [approval(scope),approval(scope,"bob")]})},
      {policy:{review:{plan:{required:true,source:"external",quorum:name==="principal"?2:1}}}});
    await execute(app,create);
    await execute(app,finish);
    const close={action:"complete",id:"demo"};
    ok(await app.preview(close));
    inject=true;
    assert.equal((await app.preview(close)).status,"UNKNOWN");
  });

test("B07-R1 · контекст исключает посторонние поля замечаний",async()=>{
  const app=client(project(),{review:s=>({reviews:[{...approval(s),remarks:[
    {id:"r",text:"Запрос",required:false,secret:"секрет"}]}]})});
  await execute(app,create);
  const ctx=ok(await app.read({...status,action:"context"}));
  assert.deepEqual(ctx.reviews[0].remarks,[{id:"r",text:"Запрос",required:false}]);
});

for(const event of ["beforeCreate","afterCreate"]) {
  const withHook=(root,invoke,extra={},mode="required",disabled=[])=>api.createPlanStageCore({root,...extra,
    extensions:api.createExtensions({disabled,modules:[{id:"hook",kind:"report",version:"1",apiVersion:1,
      capabilities:[event],invoke}],hooks:[{id:"only",module:"hook",event,mode,executor:"auto"}]})});
  test("B07-R1 · "+event+" не принимает прямой ответ с чужим ID",async()=>{
    const app=withHook(project(),()=>({status:"READY",operationId:"other"}));
    const view=ok(await app.preview(create));
    assert.equal((await app.apply({...create,...confirmation(view)})).status,"UNKNOWN");
  });
  test("B07-R1 · "+event+" сверяет начатый шаг при отключённом модуле",async()=>{
    const root=project(),queries=[];
    const invoke=()=>{throw Error("lost");};
    const app=withHook(root,invoke,{},"auto");
    const view=ok(await app.preview(create));
    assert.equal((await app.apply({...create,...confirmation(view)})).status,"UNKNOWN");
    const other=withHook(root,invoke,{resolveOutcome(id){queries.push(id);}},"auto",["hook"]);
    const probe=ok(await other.recover({operationId:view.operationId}));
    assert.equal((await other.recover(confirmation(probe))).status,"UNKNOWN");
    assert.deepEqual(queries,[(view.before??view.after)[0].operationId]);
  });
  if(event==="beforeCreate") test("B07-R1 · подтверждённый отказ до записи закрывает операцию",async()=>{
    const root=project();
    const app=withHook(root,()=>{throw Error("lost");},{resolveOutcome:operationId=>({status:"BLOCKED",operationId})});
    const view=ok(await app.preview(create));
    const request={...create,...confirmation(view)};
    assert.equal((await app.apply(request)).status,"UNKNOWN");
    const probe=ok(await app.recover({operationId:view.operationId}));
    assert.equal((await app.recover(confirmation(probe))).status,"BLOCKED");
    assert.equal((await app.apply(request)).status,"BLOCKED");
    ok(await app.preview({...create,id:"other"}));
  });
}
for(const future of [true,false]) test("B07-R1 · "+(future?"наблюдение из будущего":"повторный опрос Git"),async()=>{
  let poll=0,broken=false;
  const start=Date.now();
  const app=client(project(),{delivery:s=>({deliveries:[{...approval(s),source:"git",target:"main",author:"alice",
    units:["T-01","plan"],integrated:true,preserved:true,complete:true,revoked:false,input:"change",output:"tree",
    observedAt:broken?"2099-01-01T00:00:00Z":new Date(start-1000-(future?0:++poll)).toISOString()}]})},
    {policy:{delivery:{strategy:"plan",provider:"git",target:"main",maxAgeMs:3600000}}});
  await execute(app,create);
  await execute(app,finish);
  const close={action:"complete",id:"demo"};
  if(future) {
    broken=true;
    assert.equal((await app.preview(close)).status,"UNKNOWN");
  } else await execute(app,close);
});

test("B07-R1 · запрет и неизвестный ответ сохраняют оба основания",async()=>{
  const app=client(project(),{coordination:()=>({permissions:{create:false}}),schema:()=>undefined});
  const result=await app.preview(create);
  assert.equal(result.status,"BLOCKED");
  assert.deepEqual(result.reasons.map(r=>r.code).sort(),["EXTENSION_RESULT","PERMISSION_DENIED"]);
});

test("B07-R2 · подтверждённый отказ предшественника обязательного шага не оставляет долг",async()=>{
  for(const lose of [false,true]) {
    const root=project(),calls=[],queries=[],event="beforeCreate";
    const open=()=>api.createPlanStageCore({root,extensions:api.createExtensions({
      modules:[{id:"hook",kind:"report",version:"1",apiVersion:1,capabilities:[event],invoke(method,{operationId}) {
        calls.push(operationId);
        if(lose) throw Error("Нет ответа");
        return {status:"BLOCKED",operationId};
      }}],
      hooks:[{id:"pre",module:"hook",event,mode:"auto"},
        {id:"must",module:"hook",event,mode:"required",executor:"auto",dependencies:["pre"]}]
    }),resolveOutcome(operationId){queries.push(operationId);return {status:"BLOCKED",operationId};}});
    const app=open();
    const view=ok(await app.preview(create)),request={...create,...confirmation(view)};
    let result=await app.apply(request);
    if(lose) {
      assert.equal(result.status,"UNKNOWN");
      const next=open(),probe=ok(await next.recover({operationId:view.operationId}));
      result=await next.recover(confirmation(probe));
    }
    assert.equal(result.status,"BLOCKED");
    assert.equal(result.reasons[0].code,"HOOK_REQUIRED");
    assert.deepEqual(await open().apply(request),result);
    ok(await open().preview({...create,id:"other"}));
    assert.deepEqual(calls,[view.before[0].operationId]);
    assert.deepEqual(queries,lose?calls:[]);
  }
});

for(const [input,key] of [[create,"write"],[finish,"implement"]])
  test("B07-R2 · запрет "+key+" для "+input.action+" сохраняется при недоступности схемы",async()=>{
    let missing=false;
    const app=client(project(),{coordination:()=>({permissions:{[key]:false}}),
      schema:()=>missing?undefined:{documents:[]}});
    if(input===finish) await execute(app,create);
    const denied=await app.preview(input);
    assert.equal(denied.status,"BLOCKED");
    assert.ok(denied.reasons.some(r=>r.code==="PERMISSION_DENIED"));
    missing=true;
    const combined=await app.preview(input);
    assert.equal(combined.status,"BLOCKED");
    assert.deepEqual(combined.reasons.map(r=>[r.code,r.status]).sort(),
      [["EXTENSION_RESULT","UNKNOWN"],["PERMISSION_DENIED","BLOCKED"]]);
  });

test("C04. Сумма выбранного расширением объекта сверяется с журналом наблюдателя",async()=>{
  let log="abc";
  const observedAt=new Date(Date.now()-1000).toISOString();
  const checksum="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const app=client(project(),{
    delivery:({project,plan,generation,revision,policyDigest})=>({deliveries:[{
      id:"item",project,plan:plan.id,generation,revision,policyDigest,source:"artifact",target:"main",author:"alice",
      units:["plan"],integrated:true,preserved:true,authorized:true,complete:true,revoked:false,
      observedAt,checksum,input:"old",output:"new"}]})
  },{policy:{delivery:{strategy:"plan",provider:"artifact",target:"main"}},observe:()=>({logs:{item:log}})});
  await execute(app,create);
  await execute(app,finish);
  const close={id:"demo",action:"complete"};
  const statuses=[];
  for(log of ["abc",undefined,"abc\n"]) statuses.push((await app.preview(close)).status);
  assert.deepEqual(statuses,["READY","UNKNOWN","BLOCKED"]);
  log="abc";
  const request={...close,...confirmation(ok(await app.preview(close)))};
  log="abc\n";
  assert.equal((await app.apply(request)).status,"BLOCKED");
  assert.equal((await app.read({...status,action:"receipt"})).status,"BLOCKED");
  log="abc";
  assert.equal(ok(await execute(app,close)).receipt.basis.deliveries[0].checksum,checksum);
});

test("C04. Свидетельство расширения требует конкретную версию и среду",async()=>{
  const observedAt=new Date(Date.now()-1000).toISOString();
  let version="2.0",environment="staging";
  const app=client(project(),{
    evidence:({project,plan,generation,revision,policyDigest})=>({condition:"deployment",evidence:{
      id:"D",project,plan:plan.id,generation,revision,policyDigest,source:"ci",version,environment,
      authorized:true,complete:true,revoked:false,observedAt,input:"old",output:"new",status:"READY"}})
  },{policy:{acceptance:{require:["deployment"]}}});
  await execute(app,create);
  await execute(app,finish);
  const close={id:"demo",action:"complete"};
  const request={...close,...confirmation(ok(await app.preview(close)))};
  environment=undefined;
  assert.equal((await app.preview(close)).status,"UNKNOWN");
  environment="staging";
  version=undefined;
  assert.equal((await app.preview(close)).status,"UNKNOWN");
  version="2.1";
  assert.notEqual((await app.apply(request)).status,"READY");
  assert.equal((await app.read({...status,action:"receipt"})).status,"BLOCKED");
  const saved=(await execute(app,close)).receipt.basis.conditions.find(r=>r.condition==="deployment");
  assert.equal(saved.version,"2.1");
  assert.equal(saved.environment,"staging");
});

test("C17. Отчёт только для archive · смена версии не отменяет begin",async()=>{
  const root=project(),calls=[];
  const open=version=>api.createPlanStageCore({root,extensions:api.createExtensions({
    modules:[{id:"summary",kind:"report",version,apiVersion:1,capabilities:["summarize"],
      invoke(){calls.push(version);return {status:"READY"};}}],
    bindings:[{id:"summary",action:"archive",capability:"summarize"}]})});
  const first=open("1");
  await execute(first,create);
  const begin={id:"demo",action:"begin",unit:"T-01"};
  const request={...begin,...confirmation(ok(await first.preview(begin)))};
  const readStatuses=[],beginStatuses=[];
  for(const version of ["1","2","1"]) {
    const app=open(version);
    readStatuses.push((await app.read(status)).status);
    beginStatuses.push((await app.preview(begin)).status);
  }
  assert.deepEqual(readStatuses,["READY","READY","READY"]);
  assert.deepEqual(beginStatuses,["READY","READY","READY"]);
  const second=open("2");
  ok(await second.apply(request));
  await execute(first,{id:"demo",action:"cancel",reason:"Не нужен"});
  const archive={id:"demo",action:"archive"};
  const old={...archive,...confirmation(ok(await first.preview(archive)))};
  assert.equal((await second.preview(archive)).status,"UNKNOWN");
  assert.deepEqual(calls,["1"]);
  const trust={tool:"extensions",mode:"preview",candidate:second.extensions};
  const view=ok(await first.tools(trust));
  assert.deepEqual(view.affected,["archive"]);
  assert.equal((await second.preview(archive)).status,"UNKNOWN");
  const approve={...trust,mode:"apply",...confirmation(view)};
  const changed=ok(await first.tools(approve));
  assert.deepEqual(ok(await first.tools(approve)),changed);
  assert.equal((await first.preview(archive)).status,"UNKNOWN");
  assert.equal((await second.apply(old)).reasons[0].code,"STALE_PREVIEW");
  assert.equal(ok(await second.read(status)).plan.status,"cancelled");
  assert.equal(ok(await execute(second,archive)).plan.status,"archived");
  assert.equal(calls.filter(v=>v==="1").length,1);
});

test("C21. Источник выполняет один sync, восстанавливает потерянный ответ только по журналу",async()=>{
  const root=project();
  const rule=text=>({id:"R",area:"session",text,scenarios:[{id:"start",when:"open",then:"wait"}]});
  const delta={id:"D",source:"main",rule:"R",area:"session",operation:"MODIFIED",reason:"Slow devices",
    base:rule("30"),proposed:rule("60"),sync:"manual",units:["T-01"],checks:["C"]};
  let current=delta.base,writes=0,ack,allow=true,wrong=true,token="a";
  const methods=[];
  const provider={id:"remote",kind:"requirements",capability:"search",source:"main",write:true};
  const open=(version="1",options={},caps=["read","search","compare","preview","apply","lookup"])=>{
    const mod={id:provider.id,kind:provider.kind,version,apiVersion:1,capabilities:caps,invoke(method,input) {
      methods.push(method);
      const ready=value=>({status:"READY",value,scopeDigest:input.scopeDigest});
      switch(method) {
        case "search": return ready({matches:[{id:"R",source:"main",text:current.text}]});
        case "read": return ready({current,version:writes});
        case "compare": return ready({expectedVersion:writes,synchronized:current.text===input.delta.proposed.text});
        case "preview": return ready({expectedVersion:writes,preview:token.repeat(64)});
        case "apply":
          if(input.expectedVersion!==writes||input.preview!==token.repeat(64)) return {status:"UNKNOWN"};
          writes++; current=input.delta.proposed;
          ack={status:"applied",operationId:input.operationId,fingerprint:input.fingerprint};
          throw Error("lost");
        case "lookup": return ready(wrong?{...ack,operationId:"other"}:ack);
      }
    }};
    return api.createPlanStageCore({root,extensions:api.createExtensions({modules:[mod],providers:[provider]}),
      policy:{requirements:{manual:true}},observe:()=>({permissions:{sync:allow}}),...options});
  };
  const app=open();
  await execute(app,{...create,action:"propose",requirements:[delta],checks:[{id:"C",type:"manual",required:false}]});
  assert.equal(ok(await app.read({action:"explore",query:"30"})).rules.length,1);
  const input={id:"demo",action:"sync",delta:"D"};
  const request={...input,...confirmation(ok(await app.preview(input)))};
  assert.equal(writes,0);
  assert.ok(["read","search","compare","preview"].every(m=>methods.includes(m)));
  allow=false;
  assert.notEqual((await app.apply(request)).status,"READY");
  allow=true;
  token="b";
  assert.notEqual((await app.apply(request)).status,"READY");
  token="a";
  assert.equal(writes,0);
  assert.equal((await app.apply(request)).status,"UNKNOWN");
  assert.equal(writes,1);
  assert.equal((await open("2").apply(request)).status,"UNKNOWN");
  assert.equal((await open().apply(request)).status,"UNKNOWN");
  wrong=false;
  ok(await open().apply(request));
  ok(await open().apply(request));
  assert.ok(methods.includes("lookup"));
  assert.equal(writes,1);
  assert.throws(()=>open("1",{requirementClients:{main:{}}}),/SOURCE_CONFLICT/);
  assert.equal((await open("1",{},["search","read"]).tools({tool:"extensions",mode:"validate"})).status,"UNKNOWN");
});

function declarations() {
  const root=project();
  const path=name=>join(root,".planstage",name);
  const items={
    schemas:{id:"brief",extends:"lightweight",documents:["scope"]},
    workflows:{id:"team",nodes:[{id:"scope",template:"intro"},{id:"tasks",dependsOn:["scope"]}]},
    templates:"Тема {{goal}}",
    checks:{id:"lint",type:"lint",files:["code.ts"]},
    rules:{id:"required",checks:["lint"]},
    presets:{id:"web",schema:"brief",workflow:"team"}
  };
  const config={version:3,project:"demo",preset:"web",declarations:{}};
  const write=(file,content)=>writeFileSync(path(file),typeof content==="string"?content:JSON.stringify(content));
  for(const [kind,item] of Object.entries(items)) {
    mkdirSync(path(kind),{recursive:true});
    const file=kind==="templates"?"templates/intro.md":kind+"/"+item.id+".yaml";
    config.declarations[kind]=[file];
    write(file,typeof item==="string"?item:{version:1,...item});
  }
  write("core.yaml",config);
  const app=api.createPlanStageCore({root});
  return {app,root,path,items,config,write,validate:()=>app.tools({tool:"extensions",mode:"validate"})};
}

test("C21. Шесть каталогов влияют на подготовку, обязательные CHECK и просмотр",async()=>{
  const {app,validate,write,path}=declarations();
  ok(await validate());
  const list=ok(await app.tools({tool:"extensions",mode:"list"})).extensions;
  assert.equal(list.length,6);
  assert.deepEqual(list,ok(await app.read({action:"catalog"})).extensions);
  const info=ok(await app.tools({tool:"extensions",mode:"inspect",id:"intro"}));
  assert.ok(info.affected.includes("team"));
  assert.deepEqual(ok(await app.tools({tool:"extensions",mode:"inspect",id:"web"})).dependencies.sort(),["brief","team"]);
  assert.ok((await app.preview(create)).next.includes("scope"));
  const request={...create,action:"propose"};
  const old=confirmation(ok(await app.preview(request)));
  write("templates/intro.md","Цель {{goal}}");
  assert.notEqual((await app.apply({...request,...old})).status,"READY");
  assert.equal(existsSync(path("../docs/plans/demo.md")),false);
  const result=await execute(app,request);
  assert.equal(result.plan.schema,"brief");
  assert.equal(result.plan.workflow,"team");
  assert.equal(ok(await app.read({...status,action:"continue"})).nextNodes[0].template,"Цель Таймер");
  const checks=ok(await app.read({...status,action:"checks"}));
  assert.deepEqual(checks.selected.map(c=>[c.id,c.required]),[["lint",true]]);
});

function invalidDeclaration(title,mutate) {
  test(title,async()=>{
    const fixture=declarations();
    ok(await fixture.validate());
    mutate(fixture);
    const validation=await fixture.validate();
    assert.notEqual(validation.status,"READY",JSON.stringify(validation));
    assert.notEqual((await fixture.app.preview({...create,action:"propose"})).status,"READY");
    assert.equal(existsSync(fixture.path("../docs/plans/demo.md")),false);
  });
}

invalidDeclaration("C21.4. Неизвестный ключ и саморегистрация исполнителя запрещены",({write,items})=>{
  write("checks/lint.yaml",{version:1,...items.checks,command:"run-me",runner:"mine"});
});
invalidDeclaration("C21.4. Условие процесса не загружает код",({write})=>{
  write("workflows/team.yaml",{id:"team",version:1,nodes:[{id:"tasks",script:"custom.mjs"}]});
});

invalidDeclaration("C21.5. Цикл в схеме до применения",({write})=>{
  write("schemas/brief.yaml",{id:"brief",version:1,extends:"brief"});
});
invalidDeclaration("C21.5. Цикл в узлах до применения",({write})=>{
  write("workflows/team.yaml",{id:"team",version:1,nodes:[{id:"tasks",dependsOn:["tasks"]}]});
});
invalidDeclaration("C21.5. Неизвестная ссылка набора настроек",({write})=>{
  write("presets/web.yaml",{id:"web",version:1,schema:"missing"});
});

invalidDeclaration("C21.6. Подмена встроенной схемы",({write,config})=>{
  write("schemas/local.yaml",{id:"lightweight",version:1,documents:["decision"]});
  config.declarations.schemas.push("schemas/local.yaml");
  write("core.yaml",config);
});
invalidDeclaration("C21.6. Повтор имени при двух явных ссылках",({write,items,config})=>{
  write("checks/other.yaml",{...items.checks,version:1});
  config.declarations.checks.push("checks/other.yaml");
  write("core.yaml",config);
});

invalidDeclaration("C21.7. Несовместимая версия",({write,items})=>{
  write("rules/required.yaml",{version:2,...items.rules});
});

invalidDeclaration("C21.8. Путь CHECK за пределы проекта",({write,items})=>{
  write("checks/lint.yaml",{version:1,...items.checks,files:["../outside.ts"]});
});
invalidDeclaration("C21.8. Ссылка из каталога за пределы проекта",({write,path,config})=>{
  const outside=join(project(),"intro.md");
  writeFileSync(outside,"external");
  symlinkSync(outside,path("templates/escape.md"));
  config.declarations.templates.push("templates/escape.md");
  write("core.yaml",config);
});

invalidDeclaration("C21.9. Локальный файл не регистрирует код модуля",({write,config})=>{
  write("core.yaml",{...config,extensions:{modules:[{id:"mine",kind:"checks",entry:"./run.mjs"}]}});
});

test("C21.10. Изменение декларации во время последнего чтения sync запрещает внешний эффект",async()=>{
  const {root,write}=declarations();
  const rule=text=>({id:"R",area:"session",text,scenarios:[{id:"start",when:"open",then:"wait"}]});
  const delta={id:"D",source:"main",rule:"R",area:"session",operation:"MODIFIED",reason:"Slow devices",
    base:rule("30"),proposed:rule("60"),sync:"manual",units:["T-01"],checks:["C"]};
  let current=delta.base,writes=0,grants=0,watch=false,changed=false;
  const client={
    read() {
      if(grants===2) {
        changed=true;
        write("templates/intro.md","Другая цель {{goal}}");
      }
      return {current,version:writes};
    },
    apply({delta}) { writes++; current=delta.proposed; return {status:"applied"}; },
    lookup:()=>({status:"absent"})
  };
  const app=api.createPlanStageCore({root,sources:{main:{type:"external",write:true}},requirementClients:{main:client},
    policy:{requirements:{manual:true}},observe(scope) {
      if(watch&&scope.action==="sync"&&scope.delta==="D") grants++;
      return {};
    }});
  await execute(app,{...create,action:"propose",requirements:[delta],documents:{scope:"Timer"},checks:[{id:"C",type:"manual",required:false}]});
  const input={id:"demo",action:"sync",delta:"D"};
  const request={...input,...confirmation(ok(await app.preview(input)))};
  watch=true;
  const result=await app.apply(request);
  assert.equal(changed,true);
  assert.equal(writes,0);
  assert.notEqual(result.status,"READY");
});

test("C21. Обязательный CHECK из файлов запускает только исполнителя интегратора",async()=>{
  const {root,app}=declarations();
  writeFileSync(join(root,"code.ts"),"source");
  let runs=0;
  const mod={kind:"checks",id:"tester",version:"1",apiVersion:1,capabilities:["select","run","parse"],
    invoke(method,{scopeDigest,operationId,id,key,output}) {
      const ready=value=>({status:"READY",value,scopeDigest});
      if(method==="select") return ready({selected:[]});
      if(method==="run") {
        runs++;
        return ready({operationId,id,key,output:"OK"});
      }
      return ready({operationId,id,key,report:{passed:true,observed:output}});
    }};
  const provider={id:mod.id,kind:mod.kind,capability:"select",runners:{lint:{}}};
  const trusted=api.createPlanStageCore({root,extensions:api.createExtensions({modules:[mod],providers:[provider]})});
  const input={...create,documents:{scope:"Test"}};
  const verify={id:input.id,action:"verify"};
  await execute(app,input);
  assert.equal((await app.preview(verify)).status,"UNKNOWN");
  const request={...verify,...confirmation(ok(await trusted.preview(verify)))};
  assert.equal(runs,0);
  const result=ok(await trusted.apply(request));
  assert.equal(result.outcome.results[0].report.observed,"OK");
  assert.equal(runs,1);
});

for(const extension of [false,true]) test("C21 R1. Восстановление двух записей complete через "+(extension?"модуль":"клиент"),async()=>{
  const root=project();
  const rule=(id,text)=>({id,area:"session",text,scenarios:[{id:"start",when:"open",then:"wait"}]});
  const requirements=["R","B"].map(id=>({id:"D"+id,source:"main",rule:id,area:"session",operation:"MODIFIED",
    base:rule(id,"30"),proposed:rule(id,"60"),reason:"Slow devices",units:["T-01"],checks:["C"]}));
  const current=new Map(requirements.map(delta=>[delta.rule,delta.base]));
  const writes=[],done=new Map();
  let invalid;
  const client={
    read:({rule})=>({version:current.get(rule).text,current:current.get(rule)}),
    compare:({expectedVersion,delta,current})=>({expectedVersion,synchronized:current.text===delta.proposed.text}),
    preview:({expectedVersion})=>({expectedVersion,preview:"a".repeat(64)}),
    search:()=>({matches:[]}),
    lookup:({operationId,fingerprint})=>done.get(operationId)??{status:"absent",operationId,fingerprint},
    apply({operationId,fingerprint,delta}) {
      writes.push(delta.rule);
      current.set(delta.rule,delta.proposed);
      done.set(operationId,{status:"applied",operationId,fingerprint});
      if(writes.length===1) throw Error("lost");
      return done.get(operationId);
    }
  };
  const provider={id:"remote",kind:"requirements",source:"main",write:true,capability:"search"};
  const mod={id:provider.id,kind:provider.kind,version:"1",apiVersion:1,capabilities:Object.keys(client),
    invoke(method,input) {
      const value=client[method](input);
      const response={status:"READY",scopeDigest:input.scopeDigest,value};
      if(value.status==="absent"&&invalid) {
        if(invalid==="scopeDigest") response.scopeDigest="b".repeat(64);
        else value[invalid]="other";
      }
      return response;
    }};
  const open=()=>api.createPlanStageCore({root,observe:({plan})=>({planning:{implementations:Object.fromEntries(
    api.corePlanning.planningStatus({plan}).sync.map(row=>[row.id,{revision:row.revision,
      scenarios:[{id:"start",check:"C",verified:true,proof:"ci/5"}]}]))}}),
    ...extension?{extensions:api.createExtensions({modules:[mod],providers:[provider]})}:
      {sources:{main:{type:"external",write:true}},requirementClients:{main:client}}});
  await execute(open(),{...create,requirements,checks:[{id:"C",type:"manual",required:false}]});
  await execute(open(),finish);
  const close={action:"complete",id:create.id};
  const request={...close,...confirmation(ok(await open().preview(close)))};
  assert.equal((await open().apply(request)).status,"UNKNOWN");
  assert.deepEqual(writes,["R"]);
  if(extension) for(invalid of ["scopeDigest","operationId","fingerprint","status"]) {
    assert.equal((await open().apply(request)).status,"UNKNOWN");
    assert.deepEqual(writes,["R"]);
  }
  invalid=undefined;
  const result=ok(await open().apply(request));
  assert.deepEqual(ok(await open().apply(request)).receipt,result.receipt);
  assert.deepEqual(writes,["R","B"]);
});

for(const via of ["file","preset","policy"]) test("C21 R1. Родитель схемы через "+via+" проверяется до активации",async()=>{
  const {root,config,items,write}=declarations();
  const schemas={base:{extends:"intermediate"},intermediate:{extends:"missing"}};
  if(via==="file") write("schemas/brief.yaml",{version:1,...items.schemas,extends:"base"});
  else {
    delete config.declarations.schemas;
    write("presets/web.yaml",{version:1,...items.presets,schema:"base"});
  }
  if(via!=="policy") config.schemas=schemas;
  const inspect=async()=>{
    write("core.yaml",config);
    const app=api.createPlanStageCore({root,...via==="policy"&&{policy:{schemas}}});
    const validation=await app.tools({tool:"extensions",mode:"validate"});
    const proposal=await app.preview({...create,action:"propose"});
    return [validation.status,proposal.status];
  };
  assert.deepEqual(await inspect(),["BLOCKED","BLOCKED"]);
  schemas.intermediate.extends="base";
  assert.deepEqual(await inspect(),["BLOCKED","BLOCKED"]);
  schemas.intermediate.extends="lightweight";
  assert.deepEqual(await inspect(),["READY","READY"]);
});
