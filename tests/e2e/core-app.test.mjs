import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {readFileSync,renameSync} from "node:fs";
import {catalog,ready,snapshot,call} from "../helpers/core-public.mjs";
import {temporaryProject} from "../helpers/openspec.mjs";

async function active(t,config={}) {
  const subject=await catalog(t,config);
  const {request,id,api,unit}=subject;
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{action:"activate",id,expected:draft.stamp});
  return {...subject,expected,begin:{action:"begin",id,unit,expected}};
}

const confirm=async(api,input)=>{
  const {operationId,digest,confirmation}=ready(await api.preview(input));
  return {...input,operationId,digest,...confirmation&&{confirmation}};
};
function refusal(reply,status,code) {
  assert.equal(reply.status,status,JSON.stringify(reply.reasons));
  if(code) assert.ok(reply.reasons.some(r=>r.code===code),JSON.stringify(reply.reasons));
  for(const field of ["events","plan","receipt","tasks","binding","context","choice","digest"])
    assert.equal(reply[field],undefined,field);
}

test("B08. Групповой опрос привязан к ключу, предмету и редакции. Подтверждение заново проверяет права",async t=>{
  const {api,begin,open,options,id}=await active(t);
  const command=await confirm(api,begin);
  const history=()=>api.read({id,action:"history"});
  const before=ready(await history());
  for(const [name,answer,status] of [
    ["нет ключа",()=>({}),"UNKNOWN"],
    ["чужая редакция",({key})=>({[key]:{revision:"other"}}),"UNKNOWN"],
    ["чужой ключ",({key})=>({[key]:{key:"other"}}),"UNKNOWN"],
    ["чужой снимок",({key})=>({[key]:{stamp:{}}}),"UNKNOWN"],
    ["отзыв",({key})=>({[key]:{permissions:{begin:false}}}),"BLOCKED"],
    ["нет права чтения",({key})=>({[key]:{facts:{permissions:{read:false}}}}),"BLOCKED"],
    ["отказ и неизвестность",({key})=>({[key]:{status:"BLOCKED",facts:{permissions:null}}}),"BLOCKED"],
    ...[false,null,[],"allow"].map(permissions=>["права "+JSON.stringify(permissions),
      ({key})=>({[key]:{facts:{permissions}}}),"UNKNOWN"])
  ]) await t.test(name,async()=>{
    let observed;
    const client=open({observeMany:async({revision,requests,actor})=>{
      observed={actor,requests};
      return {revision,results:answer(requests[0])};
    }});
    for(const reply of [await client.preview(begin),await client.read({action:"evaluate",request:begin}),await client.apply(command)]) {
      refusal(reply,status);
      if(name==="отказ и неизвестность")
        assert.deepEqual(reply.reasons.map(r=>r.status),["BLOCKED","UNKNOWN"]);
    }
    assert.deepEqual(observed.actor,options.actor);
    assert.equal(observed.requests[0].action,"begin");
    assert.equal(observed.requests[0].unit,begin.unit);
    assert.deepEqual(observed.requests[0].stamp,begin.expected);
    assert.deepEqual(await history(),before);
  });
  const grouped=open({observeMany:({requests:[{key}],revision})=>({revision,results:{[key]:{key,revision,facts:{}}}})});
  ready(await grouped.apply(command));
  assert.equal(ready(await history()).events.at(-1).type,"begin");
});

test("N25 R19. Недоступное удостоверение, истечение, отзыв и подмена сеанса не дают записать чужой просмотр",async t=>{
  const {api,begin,open,options,id}=await active(t);
  const command=await confirm(api,begin);
  const now="2026-01-01T10:00:00Z";
  for(const [name,patch,status] of [
    ["недоступно",{unavailable:true},"UNKNOWN"],["истекло",{expiresAt:now},"BLOCKED"],
    ["другой проект",{project:"foreign"},"BLOCKED"],["отозвано",{revoked:true},"BLOCKED"],
    ["подменено",{replaced:true},"BLOCKED"],["запрещено",{authorized:false},"BLOCKED"],
    ["только чтение",{actions:["read"]},"BLOCKED"],["другой сеанс",{session:"other"},"BLOCKED"],
    ["другой исполнитель",{id:"eve"},"BLOCKED"]
  ]) await t.test(name,async()=>{
    const client=open({now:()=>new Date(now),identify:()=>({...options.actor,...patch})});
    assert.equal((await client.apply(command)).status,status);
    assert.deepEqual(ready(await api.read({action:"history",id})).stamp,begin.expected);
  });
  const unknown=open({identify:({action})=>action==="finish"?undefined:options.actor});
  refusal(await unknown.preview({...begin,action:"finish"}),"UNKNOWN","IDENTITY_REQUIRED");
  ready(await unknown.apply(command));
});

test("C14. После смены настроек в observe ни evaluate, ни просмотр не возвращают допуск",async t=>{
  const {begin,open,root,put}=await active(t);
  const path=".planstage/core.yaml",raw=readFileSync(join(root,path),"utf8");
  const changed=open({observe:()=>{put(path,raw+"\n");return {};}});
  for(const method of ["evaluate","preview"]) {
    put(path,raw);
    const reply=method==="preview"?await changed.preview(begin):await changed.read({action:"evaluate",request:begin});
    refusal(reply,"BLOCKED","PROJECT_CHANGED");
  }
});

test("C15. Отзыв доступа к проекту во время описи закрывает весь ответ, в том числе старые и новые каталоги",async t=>{
  const {open,id,put}=await active(t);
  put("docs/exec-plans/previous.md","Закрытый план");
  put("openspec/changes/secret/tasks.md","- [ ] Скрытый пункт");
  for(const action of ["list","doctor","explore"]) await t.test(action,async()=>{
    let revoked=false;
    const client=open({observe:request=>{
      if(request.id===id) revoked=true;
      return {permissions:{read:request.id!==undefined||!revoked}};
    }});
    const result=await client.read({action});
    assert.ok(revoked);
    refusal(result,"BLOCKED","PERMISSION_DENIED");
    assert.doesNotMatch(JSON.stringify(result),/secret|previous|add-catalog/);
  });
});

test("C15. Отказ чтения записи скрывает все проекции, повторы и историю от другого сеанса",async t=>{
  const {api,id,begin,open,options,put}=await active(t);
  const command=await confirm(api,begin);
  ready(await api.apply(command));
  put("docs/plans/"+id+".md","Старый план");
  const denied=open({actor:{...options.actor,session:"other"},observe:r=>({permissions:{read:r.id!==id}})});
  for(const action of ["list","doctor","explore"]) {
    const reply=ready(await denied.read({action}));
    assert.doesNotMatch(JSON.stringify(reply),/add-catalog|Реализовать API/);
  }
  for(const action of ["status","checks","next","context","compare","continue","history","receipt","registry","delivery"])
    await t.test(action,async()=>refusal(await denied.read({action,id}),"BLOCKED","PERMISSION_DENIED"));
  refusal(await denied.apply(command),"BLOCKED","PERMISSION_DENIED");
  const {operationId,digest,expected}=command;
  refusal(await denied.recover({operationId,digest,expected}),"BLOCKED","PERMISSION_DENIED");
  assert.equal(ready(await api.read({action:"history",id})).events.filter(e=>e.type==="begin").length,1);
});

test("B08 C14. Смена участника или версии правил в ожидании доступа закрывает ответ",async t=>{
  const {id,root,put,open,options}=await active(t);
  const path=".planstage/core.yaml",raw=readFileSync(join(root,path),"utf8");
  for(const action of ["list","doctor","explore","history","compare","registry","status"]) {
    const input=["list","doctor","explore"].includes(action)?{action}:{action,id};
    await t.test(action,async()=>{
      put(path,raw);
      const changed=open({observe:r=>{
        if(r.id) put(path,raw+"\n");
        return {};
      }});
      refusal(await changed.read(input),"BLOCKED","PROJECT_CHANGED");
      put(path,raw);
      let reads=0;
      const swapped=open({identify:()=>++reads===1?options.actor:{...options.actor,id:"bob"}});
      refusal(await swapped.read(input),"UNKNOWN","IDENTITY_CHANGED");
    });
  }
});

test("R36. Неявный старый провайдер и управление раскладкой недоступны на текущем проекте",async t=>{
  const {api,root,open,request}=await catalog(t);
  const before=snapshot(root);
  for(const key of ["migration","legacyAdmission","confirmOwner","resolveAssignee","commitTransfer","registry"]) {
    let calls=0;
    const client=open({[key]:()=>{calls++;return true;}});
    refusal(await client.preview(request),"BLOCKED","UNSUPPORTED_FORMAT");
    assert.equal(calls,0);
  }
  for(const action of ["layout","assign","transfer","sync","rollback","migrate","return","confirmOwner"]) {
    refusal(await api.preview({action,id:request.id}),"BLOCKED","INVALID_REQUEST");
    refusal(await api.read({action:"evaluate",request:{action,id:request.id}}),"BLOCKED","INVALID_REQUEST");
  }
  assert.deepEqual(snapshot(root),before);
});

test("C05. Просмотр привязан к корню, составу файлов и ручным правкам. Отказ не расходует подтверждение",async t=>{
  const {api,request,root,path,original,put,id}=await catalog(t);
  const other=await catalog(t);
  const command=await confirm(api,request);
  const pristine=snapshot(other.root);
  assert.equal((await other.api.apply(command)).status,"BLOCKED");
  assert.deepEqual(snapshot(other.root),pristine);
  put(path+"tasks.md",original+"\nТекст автора\n");
  const changed=snapshot(root);
  assert.equal((await api.apply(command)).status,"BLOCKED");
  assert.deepEqual(snapshot(root),changed);
  put(path+"tasks.md",original);
  put(path+"notes.md","Пометка автора");
  const unexpected=snapshot(root);
  assert.equal((await api.apply(command)).status,"BLOCKED");
  assert.deepEqual(snapshot(root),unexpected);
  renameSync(join(root,path+"notes.md"),join(root,"notes.md"));
  const draft=ready(await api.apply(command));
  assert.deepEqual(ready(await api.apply(command)).stamp,draft.stamp);
  assert.equal((await api.apply({...command,graph:{...command.graph,noDeltaReason:"other"}})).status,"BLOCKED");
  assert.equal(ready(await api.read({action:"history",id})).events.length,1);
});

test("Без Git. Поиск, активация, проверка, закрытие, повтор чтения протокола и исхода в новом сеансе",async t=>{
  const {id,request,open,root,put,options,unit}=await catalog(t);
  renameSync(join(root,".git"),join(temporaryProject(t).root,"preserved-git"));
  put("openspec/specs/store/spec.md","# Обзор\n\n## Каталог\nОписание каталога\n");
  const result="a".repeat(64);
  const api=open({area:"store",outcomeFacts:{result},publication:{authorize:()=>true,assess:()=>({result})}});
  const found=ready(await api.read({action:"explore",query:"Описание"}));
  assert.equal(found.items.length,1);
  assert.match(found.items[0].text,/Описание каталога/);
  const draft=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:draft.stamp});
  const {stamp:expected}=await call(api,{id,unit,action:"finish",expected:active.stamp});
  const command=await confirm(api,{id,action:"complete",expected});
  const {receipt}=ready(await api.apply(command));
  const other=open({actor:{...options.actor,session:"after"}});
  assert.deepEqual(ready(await other.read({id,action:"receipt"})).receipt,receipt);
  assert.deepEqual(ready(await other.recover({expected,operationId:command.operationId,digest:command.digest})).receipt,receipt);
  const history=ready(await other.read({id,action:"history"}));
  assert.equal(history.planStatus,"completed");
  assert.deepEqual(history.events.map(e=>e.type),["prepare","activate","finish","complete"]);
});

test("N29 N30 N32. Изменение критерия видно после пересмотра. Одобрения старой редакции не разрешают новую",async t=>{
  const {request,id,open,unit,path,put,root}=await catalog(t);
  const review={type:"architecture",source:"user",quorum:2,independent:true,actions:["activate"]};
  request.graph.settings={review:{rules:[review]}};
  const facts={authors:["alice"],authorsComplete:true,reviews:[],reviewsComplete:true};
  const api=open({revisionFacts:facts});
  const draft=await call(api,request);
  const activate={id,action:"activate",expected:draft.stamp};
  const view=ready(await api.preview(activate));
  const command={...activate,operationId:view.operationId,digest:view.digest};
  const approve=(principal,target=view.scope.target)=>({id:principal,principal,target,type:"architecture",
    authorized:true,source:"user",independent:true,decision:"approved",at:"2025-01-01T10:00:00Z"});
  facts.reviews=[approve("bob"),approve("alice")];
  assert.equal((await api.apply(command)).status,"BLOCKED");
  facts.reviews=[approve("bob"),approve("carol")];
  const {stamp:expected}=ready(await api.apply(command));
  const proposal={id,action:"revise",expected,graph:{units:[{...request.graph.units[0],criterion:"Returns 200"}]}};
  const next=ready(await api.preview(proposal));
  assert.notEqual(next.scope.target,view.scope.target);
  const revision={...proposal,digest:next.digest,operationId:next.operationId};
  assert.equal((await api.apply(revision)).status,"BLOCKED");
  facts.reviews=["bob","carol"].map(id=>approve(id,next.scope.target));
  const file=path+"design.md",text=readFileSync(join(root,file),"utf8");
  put(file,text+"\nNew proposal");
  const changed=snapshot(join(root,path));
  assert.equal((await api.apply(revision)).status,"BLOCKED");
  assert.deepEqual(snapshot(join(root,path)),changed);
  put(file,text);
  const updated=ready(await api.apply(revision));
  assert.equal(updated.stamp.revision,expected.revision+1);
  const comparison=ready(await open({revisionFacts:facts}).read({id,action:"compare"}));
  assert.equal(comparison.previous.units[0].criterion,"Works");
  assert.equal(comparison.plan.units[0].criterion,"Returns 200");
  assert.equal(comparison.scope.target,next.scope.target);
  assert.equal((await api.preview({action:"begin",id,unit,expected})).status,"BLOCKED");
  facts.reviews[0].revoked=true;
  assert.equal((await api.preview({action:"begin",id,unit,expected:updated.stamp})).status,"BLOCKED");
});

test("R32. Флажок не заменяет критерии, запуск и проверку входа. Устаревший ответ не восстанавливает успех",async t=>{
  const {id,unit,request,open,put,options,root,path}=await catalog(t);
  const inputs="src/a";
  put(inputs,"version 1");
  const time=Date.parse("2026-01-01T10:00:00Z");
  let clock=time,passed=true,calls=0;
  request.graph.checks=[{id:"C",unit,type:"contract",required:true,ttl:1000}];
  const runners={C:{version:"1",files:[inputs],run:()=>{
    calls++;
    return {passed,complete:true,observed:"response",selected:1,executed:1,failed:passed?0:1,skipped:0,
      artifact:"test.log",performer:"alice",limitations:"web"};
  }}};
  const client=(observations=[],patch={})=>open({runners,now:()=>new Date(clock),
    finishFacts:{...options.finishFacts,observations},evidence:observations,...patch});
  const api=client();
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
  const verify={action:"verify",id,expected};
  for(const mode of ["focused","stage","full","final","affected"]) {
    const focus=["focused","stage"].includes(mode)?{focus:unit}:{};
    const view=ready(await api.preview({...verify,mode,...focus}));
    assert.deepEqual(view.selected.map(row=>row.id),["C"]);
  }
  assert.equal(calls,0);
  const finish={action:"finish",id,unit,expected};
  const checks=ready(await api.read({id,action:"checks"}));
  assert.equal(checks.decision.status,"UNKNOWN");
  assert.equal((await api.preview(finish)).status,"UNKNOWN");
  const {observations:good}=await call(api,verify);
  const confirmed=client(good);
  const command=await confirm(confirmed,finish);
  const file=path+"tasks.md",original=readFileSync(join(root,file),"utf8");
  put(file,original.replace("[ ]","[x]"));
  assert.notEqual((await confirmed.apply(command)).status,"READY");
  put(file,original);
  clock=time+1000;
  assert.notEqual((await confirmed.apply(command)).status,"READY");
  clock=time;
  put(inputs,"version 2");
  assert.notEqual((await confirmed.apply(command)).status,"READY");
  put(inputs,"version 1");
  for(const [name,patch] of [
    ["обработчик отсутствует",{runners:{}}],
    ["другая версия",{runners:{C:{...runners.C,version:"2"}}}],
    ["право отозвано",{observe:()=>({permissions:{finish:false}})}],
    ["критерий опровергнут",{finishFacts:{observations:good,criteria:{[unit]:false}}}],
    ["другая среда",{inputs:{environment:"ci"}}]
  ]) await t.test(name,async()=>{
    assert.notEqual((await client(good,patch).apply(command)).status,"READY");
    assert.equal(readFileSync(join(root,file),"utf8"),original);
    assert.deepEqual(ready(await api.read({id,action:"history"})).pending,[]);
  });
  assert.equal(calls,1);
  passed=false;
  const failed=await confirmed.apply(await confirm(confirmed,verify));
  assert.equal(failed.status,"BLOCKED");
  const evidence=[...failed.observations,...good];
  assert.equal((await client(evidence).preview(finish)).status,"BLOCKED");
  passed=true;
  const retry=await call(client(evidence),verify);
  const latest=client([...evidence,...retry.observations]);
  await call(latest,finish);
  assert.equal(calls,3);
  assert.equal(readFileSync(join(root,file),"utf8"),original.replace("[ ]","[x]"));
});

test("C17 N25. Каждая привязка расширения проверяет предмет attach и может остановить подключение",async t=>{
  const {request,open,pkg,root}=await catalog(t);
  const capabilities={schema:"validate",workflow:"readiness",template:"render",requirements:"compare",
    identity:"identify",coordination:"authorize",registry:"snapshot",delivery:"inspect",evidence:"verify",
    analyzer:"analyze",checks:"select",review:"assess",acceptance:"assess",storage:"snapshot",
    integration:"preview",agent:"context",report:"summarize",ui:"view"};
  const before=snapshot(root);
  for(const [kind,capability] of Object.entries(capabilities)) await t.test(kind,async()=>{
    let calls=0;
    const mod={id:"trusted",kind,apiVersion:1,version:"1",capabilities:[capability],
      invoke(method,input) {
        calls++;
        return {status:method===capability && input.plan.id===request.id && input.project==="store" &&
          input.action==="attach" && input.actor.id==="alice"?"BLOCKED":"UNKNOWN"};
      }};
    assert.throws(()=>pkg.createExtensions({modules:[{...mod,apiVersion:2}]}));
    const extensions=pkg.createExtensions({modules:[mod],bindings:[{id:"trusted",action:"attach",capability}]});
    const client=open({extensions});
    refusal(await client.preview(request),"BLOCKED","EXTENSION_DECISION");
    assert.equal(calls,1);
    const preview=extensions.disable("trusted");
    ready(extensions.disable("trusted",preview.digest));
    refusal(await client.preview(request),"UNKNOWN");
    ready(await client.read());
    assert.equal(calls,1);
    assert.deepEqual(snapshot(root),before);
  });
});

test("C17. Обязательное расширение, зависимость и привязка проверяются при записи и после перезапуска",async t=>{
  const {request,open,pkg,options,root,id}=await catalog(t,{extensions:{required:["guard"]}});
  const projectBinding={...options.projectBinding,extensions:["guard"]};
  let enabled=true;
  const registry=version=>pkg.createExtensions({modules:[
    {kind:"report",id:"dependency",version,apiVersion:1,capabilities:["summarize"],invoke:()=>({status:"READY"})},
    {kind:"review",id:"guard",version:"1",apiVersion:1,dependencies:["dependency"],capabilities:["assess"],
      invoke:()=>({status:enabled?"READY":"BLOCKED"})}
  ],bindings:[{id:"guard",action:"attach",capability:"assess"}]});
  const extensions=registry("1");
  const api=open({extensions,projectBinding});
  const command=await confirm(api,request);
  const before=snapshot(root);
  refusal(await open({projectBinding}).apply(command),"UNKNOWN","EXTENSION_REQUIRED");
  enabled=false;
  refusal(await api.apply(command),"BLOCKED","EXTENSION_DECISION");
  enabled=true;
  const changed=open({extensions:registry("2"),projectBinding});
  assert.equal((await changed.apply(command)).status,"BLOCKED");
  let reads=0;
  const revoked=open({extensions,projectBinding,observe:()=>{
    if(++reads===2) enabled=false;
    return {};
  }});
  assert.equal((await revoked.apply(command)).status,"BLOCKED");
  assert.equal(reads,2);
  enabled=true;
  assert.deepEqual(snapshot(root),before);
  const draft=ready(await api.apply(command));
  refusal(await changed.read({id,action:"status"}),"BLOCKED","POLICY_CHANGED");
  const disable=extensions.disable("dependency");
  ready(extensions.disable("dependency",disable.digest));
  refusal(await api.preview({action:"activate",id,expected:draft.stamp}),"UNKNOWN","EXTENSION_REQUIRED");
  const restored=open({extensions:registry("1"),projectBinding});
  assert.deepEqual(ready(await restored.read({id,action:"history"})).stamp,draft.stamp);
});

test("Обязательный обработчик с внешним эффектом нельзя заменить проверкой enabled. Допуск чтения сохраняется",async t=>{
  const {request,open,pkg,root}=await catalog(t);
  let calls=0;
  const before=snapshot(root);
  const registry=(event,mode)=>pkg.createExtensions({
    modules:[{id:"effect",kind:"report",version:"1",apiVersion:1,capabilities:[event],invoke:()=>{
      calls++;
      return {status:"READY"};
    }}],
    hooks:[{id:"audit",event,module:"effect",mode,executor:"auto"}]
  });
  for(const event of ["beforeCreate","afterCreate"]) await t.test(event,async()=>{
    const api=open({extensions:registry(event,"required")});
    const result=await api.preview(request);
    refusal(result,"UNKNOWN","HOOK_REQUIRED");
    assert.equal(result.reasons[0].message,"audit");
    ready(await api.read());
    ready(await open({extensions:registry(event,"suggest")}).preview(request));
    assert.deepEqual(snapshot(root),before);
  });
  const unrelated=open({extensions:registry("beforeStage","required")});
  const draft=await call(unrelated,request);
  const id=request.id;
  const {stamp:expected}=await call(unrelated,{action:"activate",id,expected:draft.stamp});
  for(const action of ["begin","finish"])
    refusal(await unrelated.preview({action,id,expected,unit:"T-01"}),"UNKNOWN","HOOK_REQUIRED");
  assert.deepEqual(ready(await unrelated.read({id,action:"history"})).stamp,expected);
  assert.equal(calls,0);
});

test("B04. Три формы предмета плана передают один ID в identify, observe, bindings и authorize",async t=>{
  const {request,id,unit,open,options,pkg}=await catalog(t);
  const scope={kind:"plan",id};
  let deny;
  const seen=[];
  const denied=(method,input)=>{
    if(input.action!=="accept") return false;
    seen.push([method,input.subject]);
    return deny===method && input.subject?.kind==="plan" && input.subject.id===id;
  };
  const extensions=pkg.createExtensions({modules:[{kind:"acceptance",id:"decision",version:"1",apiVersion:1,
    capabilities:["assess"],invoke:(_,r)=>({status:denied("binding",r)?"BLOCKED":"READY"})}],
    bindings:[{id:"decision",action:"accept",capability:"assess"}]});
  const api=open({extensions,outcomeFacts:{result:"a".repeat(64)},
    identify:r=>({...options.actor,revoked:denied("identify",r)}),
    observe:r=>({permissions:{accept:!denied("observe",r)}}),
    authorize:r=>!denied("authorize",r)});
  const draft=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:draft.stamp});
  const {stamp:expected}=await call(api,{id,unit,action:"finish",expected:active.stamp});
  const input={id,action:"accept",expected};
  const command=await confirm(api,input);
  for(const method of ["identify","observe","binding","authorize"]) await t.test(method,async()=>{
    deny=method;
    for(const patch of [{},{subject:{kind:"plan",id:"plan"}},{subject:scope}]) {
      seen.length=0;
      const preview=await api.preview({...input,...patch});
      assert.equal(preview.status,"BLOCKED");
      assert.equal(seen.at(-1)[0],method);
      for(const [,actual] of seen) assert.deepEqual(actual,scope);
      const apply=await api.apply({...command,...patch});
      assert.equal(apply.status,"BLOCKED");
      assert.deepEqual(apply.reasons,preview.reasons);
      assert.deepEqual(ready(await api.read({id,action:"history"})).stamp,expected);
    }
  });
  deny="authorize";
  const stage={kind:"stage",id:unit};
  assert.deepEqual(ready(await api.preview({...input,subject:stage})).decision.subject,stage);
  assert.equal((await api.preview({...input,subject:{kind:"plan",id:"wrong"}})).status,"BLOCKED");
});

test("C17. Отключение привязки или её зависимости в последнем опросе перед записью finish",async t=>{
  for(const disabled of ["first","dependency"]) await t.test(disabled,async t=>{
    const {pkg,request,open,id,unit,root,path}=await catalog(t);
    let writes=0;
    const mod=(id,invoke=()=>({status:"READY"}))=>({id,kind:"report",apiVersion:1,version:"1",
      capabilities:["summarize"],invoke});
    const extensions=pkg.createExtensions({modules:[mod("dependency"),{...mod("first"),dependencies:["dependency"]},
      mod("last",async(_,input)=>{
        if(input.phase==="apply" && ++writes===3) {
          await Promise.resolve();
          extensions.disable(disabled,extensions.disable(disabled).digest);
        }
        return {status:"READY"};
      })],bindings:["first","last"].map(id=>({id,action:"finish",capability:"summarize"}))});
    const api=open({extensions});
    const draft=await call(api,request);
    const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
    const command=await confirm(api,{id,unit,action:"finish",expected});
    const before=snapshot(join(root,path));
    const reply=await api.apply(command);
    assert.equal(writes,3);
    assert.equal(extensions.inspect("first").enabled,false);
    assert.equal(reply.status,"UNKNOWN");
    assert.deepEqual(snapshot(join(root,path)),before);
    assert.equal(reply.reasons[0].code,"EXTENSION_REQUIRED");
    const history=ready(await api.read({action:"history",id}));
    assert.equal(history.pending[0].operationId,command.operationId);
    assert.equal(history.events.at(-1).type,"activate");
  });
});

test("N25. Отозванное действие не выдаёт next и context при разрешённом чтении",async t=>{
  const {id,unit,pkg,request,open}=await catalog(t);
  let deny;
  const extensions=pkg.createExtensions({modules:[{id:"gate",kind:"report",apiVersion:1,version:"1",capabilities:["summarize"],
    invoke:(_,r)=>({status:deny==="binding" && r.unit===unit?"BLOCKED":"READY"})}],
    bindings:[{id:"gate",action:"begin",capability:"summarize"}]});
  const api=open({extensions,observe:r=>{
    if(r.action==="begin"&&r.unit===unit) {
      if(deny==="unavailable") return {status:"UNKNOWN"};
      if(deny==="observe") return {permissions:{read:true,begin:false}};
    }
    return {};
  }});
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
  for(deny of ["observe","unavailable","binding"]) {
    const current=deny;
    await t.test(current,async()=>{
      assert.deepEqual(ready(await api.read({id,action:"status"})).stamp,expected);
      const reference=await api.preview({action:"begin",id,unit,expected});
      assert.equal(reference.status,current==="unavailable"?"UNKNOWN":"BLOCKED");
      for(const action of ["next","context"]) {
        const response=await api.read({action,id});
        refusal(response,reference.status);
        assert.deepEqual(response.reasons,reference.reasons);
        assert.deepEqual(response.nextActions,[]);
      }
    });
  }
  deny=undefined;
  const allowed=ready(await api.read({id,action:"context"}));
  assert.equal(allowed.choice.canBegin,true);
  assert.ok(allowed.context);
});

test("N25 R11. Свежая блокировка выбранного действия действует и для next, и для context",async t=>{
  const {id,unit,open,expected}=await active(t);
  const api=open({observe:r=>r.action==="begin"?{workFacts:{blocked:[unit]}}:{}});
  const reference=await api.preview({action:"begin",id,unit,expected});
  refusal(reference,"BLOCKED","UNIT_BLOCKED");
  for(const action of ["next","context"]) for(const target of [undefined,unit]) await t.test(action+" "+(target??"auto"),async()=>{
    const result=await api.read({id,action,...target&&{unit:target}});
    refusal(result,"BLOCKED","UNIT_BLOCKED");
    assert.deepEqual(result.reasons,reference.reasons);
    assert.deepEqual(result.nextActions,[]);
  });
});

for(const operation of ["begin","claim"]) test("R11 N25. Автоматический выбор пропускает недоступную работу для "+operation,async t=>{
  const config=operation==="claim"?{coordination:{registry:"local",exclusivity:"task"}}:{};
  const {id,request,open,path,put,api}=await catalog(t,config);
  // Порядок в файле отличается от порядка с учётом приоритета.
  const units=["C","B","A"].map((id,priority)=>({id,kind:"stage",criterion:"Works",paths:["src/"+id],priority}));
  request.graph.units=units;
  put(path+"tasks.md","## 1. Работы\n"+units.map(({id},i)=>"- [ ] 1."+(i+1)+" "+id+" Этап "+id+"\n").join(""));
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
  const prior=ready(await api.read({action:"history",id}));
  for(const [name,denial,want,code] of [
    ["права",{permissions:{[operation]:false}},"BLOCKED","PERMISSION_DENIED"],
    ["блокировка",{workFacts:{blocked:["A"]}},"BLOCKED","UNIT_BLOCKED"],
    ["неопределённость",{status:"UNKNOWN"},"UNKNOWN","ACCESS_UNAVAILABLE"]
  ]) await t.test(name,async()=>{
    const observed=[];
    const client=open({observe:r=>{
      if(r.action!==operation) return {};
      observed.push(r.unit);
      return r.unit==="A"?denial:{};
    }});
    const ref=await client.preview({action:operation,id,unit:"A",expected});
    refusal(ref,want,code);
    for(const action of ["next","context"]) {
      observed.length=0;
      const specific=await client.read({action,id,unit:"A"});
      refusal(specific,want,code);
      assert.deepEqual(specific.reasons,ref.reasons);
      assert.deepEqual(observed,["A"]);
      observed.length=0;
      const recommended=ready(await client.read({action,id}));
      assert.equal(recommended.choice.id,"B");
      assert.deepEqual(recommended.nextActions,[operation]);
      assert.deepEqual(observed,["A","B"]);
      assert.ok(recommended.choice.excluded.some(r=>r.unit==="A"&&r.code===code&&r.status===want));
      const {context}=recommended;
      if(action==="next") assert.equal(context,undefined);
      else {
        assert.equal(context.unit.id,"B");
        if(operation==="claim") {
          assert.equal(context.action,"claim");
          assert.equal(context.canEdit,false);
          assert.equal(context.stage.id,"B");
          assert.equal(context.unit.criterion,"Works");
          assert.deepEqual(context.goalSource.materials,["proposal.md"]);
          assert.deepEqual(context.omitted,["attempts","checks","history"]);
          for(const field of ["attempts","checks","history","recoveries","resume"])
            assert.equal(context[field],undefined,field);
          assert.deepEqual(context.continuation,{source:"local",details:"history",status:"restricted",reason:"CLAIM_REQUIRED"});
          assert.deepEqual(context.verify,{actor:"alice",session:"a",revision:expected.revision,
            details:"checks",source:"restricted",reason:"CLAIM_REQUIRED"});
        }
      }
    }
    assert.deepEqual(ready(await api.read({action:"history",id})),prior);
    assert.deepEqual(ready(await api.read({action:"registry",id})).registry.entries,[]);
  });
  await t.test("у всех отказ, в том числе UNKNOWN",async()=>{
    const observed=[];
    const client=open({observe:r=>{
      if(r.action!==operation) return {};
      observed.push(r.unit);
      return r.unit==="B"?{status:"UNKNOWN"}:{permissions:{[operation]:false}};
    }});
    const result=await client.read({action:"next",id});
    refusal(result,"UNKNOWN","ACCESS_UNAVAILABLE");
    assert.deepEqual(observed,["A","B","C"]);
    assert.deepEqual(result.reasons.map(r=>[r.unit,r.status]).sort(),[["A","BLOCKED"],["B","UNKNOWN"],["C","BLOCKED"]]);
  });
  assert.equal(ready(await api.read({action:"next",id})).choice.id,"A");
});
