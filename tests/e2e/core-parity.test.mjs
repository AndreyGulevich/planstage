import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {installedModule} from "../helpers/openspec.mjs";
import {catalog,ready,snapshot,call} from "../helpers/core-public.mjs";

import {spawnSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import {pathToFileURL} from "node:url";
import {bin} from "../helpers/packed.mjs";

test("P44 add-catalog через публичный API, новая сессия сохраняет разметку и не наследует свидетельства",async t=>{
  const {root,id,unit,request,path,options,open,api,original}=await catalog(t);
  const before=snapshot(root);
  const initial=ready(await api.read({action:"status",id}));
  assert.equal(initial.managed,false);
  const preview=ready(await api.preview(request));
  assert.equal(preview.diff.find(f=>f.path==="tasks.md").after,original.replace("1.1 ","1.1 T-01 "));
  assert.deepEqual(snapshot(root),before);
  const draft=ready(await api.apply({...request,operationId:preview.operationId,digest:preview.digest}));
  const activated=await call(api,{action:"activate",id,expected:draft.stamp});
  const next=ready(await api.read({action:"next",id}));
  assert.equal(next.choice.id,unit);
  const previous=ready(await api.read({action:"status",id}));
  const begin=await call(api,{action:"begin",id,unit,expected:activated.stamp});
  assert.equal(begin.canEdit,true);
  const other=open({actor:{...options.actor,session:"b"},finishFacts:undefined});
  const status=ready(await other.read({action:"status",id}));
  assert.deepEqual(status.stamp,begin.stamp);
  assert.equal(status.plan.version,6);
  assert.deepEqual(status.tasks,previous.tasks);
  assert.deepEqual(status.scope,previous.scope);
  assert.deepEqual(status.plan.units,previous.plan.units);
  assert.equal(readFileSync(join(root,path+"tasks.md"),"utf8"),original.replace("1.1 ","1.1 T-01 "));
  assert.equal(status.progress[unit],"in_progress");
  assert.notEqual((await other.preview({action:"finish",id,unit,expected:begin.stamp})).status,"READY");
  const finish=await call(api,{action:"finish",id,unit,expected:begin.stamp});
  assert.equal(readFileSync(join(root,path+"tasks.md"),"utf8"),original.replace("1.1 ","1.1 T-01 ").replace("[ ]","[x]"));
  assert.equal(finish.stamp.revision,begin.stamp.revision);
  assert.equal(ready(await other.read({id,action:"history"})).events.at(-1).type,"finish");
});

test("Каталог операций v6 и недоверенный ввод",async t=>{
  const {api,root,request}=await catalog(t);
  const before=snapshot(root);
  const {operations}=ready(await api.read({action:"catalog"}));
  const ids=new Set(operations.map(r=>r.id));
  for(const name of ["attach","prepare-graph","revise","claim","renew","begin","finish","verify","accept","complete","withdraw","recover"])
    assert.ok(ids.has(name),name);
  for(const name of ["sync","assign","layout","migrate","transfer","inspectImport"]) assert.ok(!ids.has(name),name);
  for(const operation of operations) {
    assert.ok(operation.nextActions.every(a=>typeof a==="string"));
    if(operation.kind==="change") {
      assert.ok(operation.inputs.includes("digest"));
      assert.notEqual((await api.apply({action:operation.id})).status,"READY");
    }
  }
  for(const field of ["project","actor","facts","observe","policy","provider","importSource","layout","state","evidence"])
    assert.equal((await api.preview({...request,[field]:{}})).status,"BLOCKED",field);
  assert.deepEqual(snapshot(root),before);
});

test("Общая версия API связывает проверку, приёмку и закрытие. Повтор и восстановление возвращают один протокол",async t=>{
  const {request,id,unit,open,put,path,original}=await catalog(t);
  const result="a".repeat(64);
  const api=open({outcomeFacts:{result},publication:{authorize:()=>true,assess:()=>({result})}});
  const {stamp}=await call(api,request);
  const active=await call(api,{action:"activate",id,expected:stamp});
  const checks=ready(await api.read({action:"checks",id}));
  assert.deepEqual(checks.selected,[]);
  await call(api,{action:"verify",id,expected:active.stamp});
  const finish=await call(api,{action:"finish",unit,id,expected:active.stamp});
  ready(await api.read({action:"delivery",id}));
  const accepted=await call(api,{action:"accept",id,expected:finish.stamp});
  const input={action:"complete",id,expected:accepted.stamp};
  const {operationId,digest,bundle}=ready(await api.preview(input));
  assert.equal(bundle.expected.id,id);
  const complete=ready(await api.apply({...input,operationId,digest}));
  assert.match(complete.receipt.sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(ready(await api.apply({...input,operationId,digest})).receipt,complete.receipt);
  assert.deepEqual(ready(await api.recover({expected:accepted.stamp,operationId,digest})).receipt,complete.receipt);
  assert.deepEqual(ready(await api.read({action:"receipt",id})).receipt,complete.receipt);
  assert.equal(ready(await api.read()).history[0].archived,true);

  put(path+".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
  put(path+"tasks.md",original);
  const next=await call(open({now:()=>new Date(Date.now()+86400000)}),request);
  assert.equal(next.stamp.generation,2);
  const receipt={action:"receipt",id,generation:1};
  const restrict=generation=>open({observe:({stamp})=>({permissions:{receipt:stamp?.generation!==generation}})});
  const denied=await restrict(1).read(receipt);
  assert.equal(denied.status,"BLOCKED");
  assert.equal(denied.receipt,undefined);
  assert.deepEqual(ready(await restrict(2).read(receipt)).receipt,complete.receipt);
  let observed;
  ready(await open({observe:({stamp})=>{observed=stamp;return {};}}).read(receipt));
  assert.deepEqual(observed,complete.stamp);
});

test("Отмена и перенос архива имеют собственные подтверждения",async t=>{
  const {request,id,open,put,path,original}=await catalog(t);
  const api=open({archiveFacts:{required:false},publication:{authorize:()=>true}});
  const {stamp}=await call(api,request);
  const cancelled=await call(api,{action:"cancel",id,expected:stamp,reason:"Требования изменились"});
  const view=ready(await api.read());
  assert.deepEqual(view.plans,[]);
  assert.equal(view.history[0].status,"cancelled");
  assert.equal(view.history[0].present,true);
  const archive={action:"archive",id,expected:cancelled.stamp};
  const preview=ready(await api.preview(archive));
  assert.equal(preview.bundle.skipSpecs,true);
  assert.equal(preview.bundle.cancellation.reason,"Требования изменились");
  ready(await api.apply({...archive,operationId:preview.operationId,digest:preview.digest}));
  assert.equal(ready(await api.read()).history[0].present,false);
  put(path+".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
  put(path+"tasks.md",original);
  const reopened=ready(await api.read());
  assert.deepEqual(reopened.changes,[{id,managed:false}]);
  assert.equal(reopened.history[0].present,false);
  assert.equal(reopened.history[0].archived,true);
  const current=ready(await api.read({action:"status",id}));
  assert.equal(current.managed,false);
  assert.equal(current.plan,undefined);
  assert.equal(current.tasks[0].done,false);
  assert.equal(ready(await api.read({action:"history",id})).events.at(-1).type,"archive");
});

test("Проверка полномочий, неполное наблюдение и смена привязки между просмотром и записью",async t=>{
  const {request,options,open,api,root,put}=await catalog(t);
  const {digest,operationId}=ready(await api.preview(request));
  const command={...request,digest,operationId};
  const before=snapshot(root);
  for(const [client,status] of [
    [{actor:{...options.actor,actions:["read"]}},"BLOCKED"],
    [{identify:()=>({...options.actor,revoked:true})},"BLOCKED"],
    [{observe:()=>({status:"UNKNOWN"})},"UNKNOWN"],
    [{observe:()=>({revision:"other"})},"UNKNOWN"],
    [{observeMany:()=>({results:{}})},"UNKNOWN"],
    [{policy:{constraints:{allowedTypes:["research"]}}},"BLOCKED"],
  ]) assert.equal((await open(client).apply(command)).status,status);
  let count=0;
  assert.equal((await open({observe:()=>({permissions:{attach:++count<2}})}).apply(command)).status,"BLOCKED");
  assert.deepEqual(snapshot(root),before);
  put(".planstage/core.yaml","version: 4\nproject: store\nlanguage: ru\n");
  assert.equal((await api.apply(command)).reasons[0].code,"PROJECT_CHANGED");
});

test("N27 новая редакция определения действует после явного решения по политике",async t=>{
  const {request,options,open,id,put}=await catalog(t,{declarations:{checks:["checks/local.yaml"]}});
  const {sha256}=await installedModule("kernel/hash");
  const file=".planstage/checks/local.yaml";
  const text=ttl=>"version: 1\nid: LOCAL\ntype: contract\nrequired: true\nttl: "+ttl+"\n";
  const projectBinding=ttl=>({...options.projectBinding,files:{[file]:sha256(text(ttl))}});
  put(file,text(90));
  const first=open({projectBinding:projectBinding(90)});
  const draft=await call(first,request);
  const {stamp}=await call(first,{id,action:"activate",expected:draft.stamp});
  const {policyHash,version}=ready(await first.read({action:"settings"})).policy;
  put(file,text(30));
  const status={action:"status",id};
  assert.equal((await first.read(status)).reasons[0].code,"DECLARATION_CHANGED");
  const second=open({projectBinding:projectBinding(30),acceptedPolicy:{policyHash}});
  assert.equal((await second.read(status)).reasons[0].code,"POLICY_CHANGED");
  await call(second,{action:"policy",expectedVersion:version});
  const current=ready(await second.read(status));
  assert.equal(current.stamp.policyRevision,stamp.policyRevision+1);
  assert.equal(current.effective.obligations.checks.find(c=>c.id==="LOCAL").ttl,30);
});

test("N28 смена исполнителя по резерву сохраняет одобренный замысел",async t=>{
  const {request,id,unit,open}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  request.graph.settings={review:{rules:[{type:"architecture",source:"user",independent:true,actions:["activate"]}]}};
  const revisionFacts={authors:["alice"],authorsComplete:true,reviews:[],reviewsComplete:true};
  const api=open({revisionFacts});
  const draft=await call(api,request);
  const input={id,action:"activate",expected:draft.stamp};
  const {operationId,digest,scope}=ready(await api.preview(input));
  const command={...input,operationId,digest};
  assert.equal((await api.apply(command)).reasons[0].code,"QUORUM_MISSING");
  revisionFacts.reviews.push({target:scope.target,id:"bob",principal:"bob",type:"architecture",authorized:true,
    source:"user",decision:"approved",independent:true,at:"2025-01-01T10:00:00Z"});
  const {stamp:expected}=ready(await api.apply(command));
  const act=action=>({id,unit,action,expected});
  await call(api,act("claim"));
  await call(api,act("release"));
  const other=open({revisionFacts,actor:{id:"carol",session:"c",workspace:"two"}});
  await call(other,act("claim"));
  const current=await call(other,act("begin"));
  assert.equal(current.stamp.revision,expected.revision);
  assert.equal(ready(await other.read({id,action:"status"})).scope.target,scope.target);
});

test("Продление и освобождение проверяют сеанс, предыдущий резерв и выдачу",async t=>{
  const {request,id,unit,api,open,options}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{action:"activate",id,expected:draft.stamp});
  const a={id,expected,unit};
  const lease=await call(api,{...a,action:"claim"});
  const renew={...a,action:"renew"};
  const confirmed=ready(await api.preview(renew));
  const other=open({actor:{...options.actor,session:"other"}});
  assert.equal((await other.apply({...renew,operationId:confirmed.operationId,digest:confirmed.digest})).status,"BLOCKED");
  const held=await call(api,renew);
  assert.equal(held.lease.leaseId,lease.lease.leaseId);
  const released=await call(api,{...a,action:"release"});
  assert.equal(released.lease.expiresAt,released.lease.now);
  const next=await call(other,{...a,action:"claim"});
  assert.ok(next.lease.leaseGeneration>lease.lease.leaseGeneration);
  assert.notEqual((await api.apply({...renew,operationId:confirmed.operationId,digest:confirmed.digest})).status,"READY");
});

test("Обязательные требования из изменённого YAML действуют после утверждения политики",async t=>{
  const {request,api,id,open,put}=await catalog(t);
  const draft=await call(api,request);
  const current=ready(await api.read({action:"settings"}));
  const {policyHash,version}=current.policy;
  put(".planstage/core.yaml","version: 4\nproject: store\nconstraints:\n  allowedTypes: [research]\n");
  const next=open({projectBinding:undefined,acceptedPolicy:{policyHash}});
  assert.equal((await next.read({action:"status",id})).reasons[0].code,"POLICY_CHANGED");
  const result=await call(next,{action:"policy",expectedVersion:version});
  assert.equal(result.policyRevision,draft.stamp.policyRevision+1);
  const plan=ready(await next.read({action:"status",id}));
  assert.equal(plan.rules.status,"BLOCKED");
  assert.notEqual((await next.preview({action:"activate",id,expected:plan.stamp})).status,"READY");
});

test("Настоящий обработчик verify исполняется только после подтверждения и привязан к подготовленному входу",async t=>{
  const {request,id,unit,put,open,options}=await catalog(t);
  request.graph.checks=[{id:"C",unit,type:"contract"}];
  let calls=0;
  put("version","1");
  const runners={C:{files:["version"],version:"1",run:()=>{
    calls++;
    return {passed:true,complete:true,observed:"Есть ответы",artifact:"run.log",limitations:"web",
      performer:"alice",selected:1,executed:1,failed:0,skipped:0};
  }}};
  const api=open({runners});
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{action:"activate",id,expected:draft.stamp});
  const verify={action:"verify",id,expected};
  const {operationId,digest}=ready(await api.preview(verify));
  put("version","2");
  assert.equal((await api.apply({...verify,operationId,digest})).status,"BLOCKED");
  assert.equal(calls,0);
  put("version","1");
  let reads=0;
  const changed=open({runners,observe:async()=>{
    if(++reads===2) put("version","2");
    return {};
  }});
  const result=await changed.apply({...verify,operationId,digest});
  assert.equal(reads,2);
  assert.equal(calls,0);
  assert.equal(result.reasons[0].code,"STALE_PREVIEW");
  const {observations}=await call(api,verify);
  assert.equal(calls,1);
  assert.equal(observations.length,1);
  const finish={action:"finish",id,unit,expected};
  assert.notEqual((await api.preview(finish)).status,"READY");
  const next=open({runners,finishFacts:{...options.finishFacts,observations}});
  await call(next,finish);
  assert.equal(calls,1);
});

for(const operation of ["register","activate","revise","prepare-graph"])
test("Отзыв прав после "+operation+" защищает файлы и при повторном применении",async t=>{
  const {request,id,options,open,root,api,pkg,put,original}=await catalog(t);
  const {createStateClient}=await installedModule("kernel/revisions");
  const config={version:4,project:"store"};
  const state=createStateClient({root,project:"store",store:"main",policyHash:pkg.policyProof(options,config)});
  let input=request;
  if(operation==="prepare-graph") {
    const id="prepare-draft";
    const draft=await call(api,{action:"create",id});
    put("openspec/changes/"+id+"/tasks.md",original);
    input={action:operation,id,expected:draft.stamp,graph:request.graph};
  } else if(operation!=="register") {
    input={id,action:operation,expected:(await call(api,request)).stamp,graph:{settings:{review:{mode:"impact"}}}};
  }
  const {operationId,digest,diff}=ready(await api.preview(input));
  assert.ok(diff.length);
  const command={...input,operationId,digest};
  const files=()=>snapshot(join(root,"openspec/changes",input.id));
  const before=files();
  let denied=false;
  const client=open({
    state:{...state,inspect:async key=>{
      const result=await state.inspect(key);
      if(result.value?.pending.some(row=>row.request.operationId===operationId)) denied=true;
      return result;
    }},
    observe:()=>({permissions:{[input.action]:!denied}})
  });
  for(let n=0;n<2;n++) {
    denied=false;
    const failure=await client.apply(command);
    assert.ok(denied);
    assert.equal(failure.reasons[0]?.code,"PERMISSION_DENIED",JSON.stringify(failure.reasons));
    const status=ready(await api.read({action:"status",id:input.id}));
    assert.deepEqual(status.nextActions,["apply"]);
    assert.match(status.retryHint,/operationId.*digest/);
    if(operation!=="register") assert.equal(status.pending[0].action,input.action);
    if(operation==="register") for(const action of ["status","history"]) {
      const [row]=ready(await api.read({action,id})).pending;
      assert.equal(row.phase,"preparing");
      assert.equal(row.operationId,operationId);
      assert.equal(row.digest,digest);
      assert.equal(row.action,undefined);
      assert.equal(row.stage,undefined);
      assert.equal(row.expected.lastGeneration,0);
      assert.equal(row.expected.stateVersion,undefined);
      assert.equal((await api.recover(row)).reasons[0].code,"INVALID_REQUEST");
    }
    assert.deepEqual(files(),before);
  }
  ready(await api.apply(command));
  assert.notDeepEqual(files(),before);
});

test("Поиск по архиву проверяет исходный ID для разделов и недоступных файлов",async t=>{
  const {open,put,id}=await catalog(t);
  const path="openspec/changes/archive/2026-12-17-"+id+"/specs/store/";
  put(path+"spec.md","## Закрытый раздел\nТолько для автора\n");
  put(path+"broken.md",Buffer.from([255]));
  put("openspec/changes/archive/2026-12-17-open/specs/store/spec.md","## Общий раздел\nОткрыто\n");
  const query={action:"explore",query:"раздел"};
  const visible=ready(await open({area:"store"}).read(query));
  assert.equal(visible.items.length,2);
  assert.ok(visible.unavailable.includes(path+"broken.md"));
  for(const deny of [id,"2026-12-17-"+id]) {
    const restricted=open({area:"store",observe:({id})=>({permissions:{explore:id!==deny}})});
    const result=ready(await restricted.read(query));
    assert.deepEqual(result.items.map(row=>row.title),["Общий раздел"]);
    assert.deepEqual(result.unavailable,[]);
    assert.equal(result.partial,false);
    assert.ok(!JSON.stringify(result).includes("add-catalog"));
  }
});

test("Клиент дополняет определения проверок и правила проекта без перезаписи ID",async t=>{
  const {open,put,request,options,unit,id}=await catalog(t,{declarations:{checks:["checks/local.yaml"]}});
  const {sha256}=await installedModule("kernel/hash");
  const file=".planstage/checks/local.yaml",raw="version: 1\nid: LOCAL\ntype: contract\n";
  put(file,raw);
  const projectBinding={...options.projectBinding,files:{[file]:sha256(raw)}};
  const policy={declarations:{checks:[{id:"EXTRA",type:"contract",unit}],rules:[{id:"ALL",checks:["LOCAL","EXTRA"]}]},
    constraints:{allowedTypes:["feature"]}};
  const client=open({projectBinding,policy});
  const draft=await call(client,request);
  const current=ready(await client.read({action:"status",id}));
  const checks=effective=>effective.obligations.checks.filter(row=>row.required).map(row=>row.id).sort();
  assert.deepEqual(checks(draft.effective),["EXTRA","LOCAL"]);
  assert.deepEqual(checks(current.effective),["EXTRA","LOCAL"]);
  const active=await call(client,{action:"activate",id,expected:draft.stamp});
  const selected=ready(await client.read({action:"checks",id})).selected;
  assert.deepEqual(selected.map(row=>row.id).sort(),["EXTRA","LOCAL"]);
  assert.equal((await client.preview({action:"finish",id,unit,expected:active.stamp})).status,"UNKNOWN");
  assert.equal((await open({projectBinding,policy:{constraints:policy.constraints}}).read({action:"status",id})).reasons[0].code,"POLICY_CHANGED");
  for(const declarations of [
    {checks:[{id:"LOCAL",type:"contract"}]},
    {checks:[{id:"X",type:"contract"}],rules:[{id:"X",checks:["LOCAL"]}]},
    {rules:[{id:"Y",checks:["missing"]}]},
    {checks:[{id:"X",type:"contract",files:["../outside"]}]}
  ]) {
    const rejected=await open({projectBinding,policy:{declarations}}).read({action:"settings"});
    assert.equal(rejected.status,"BLOCKED");
    assert.notEqual(rejected.reasons[0].code,"POLICY_CHANGED");
  }
});

test("Обязательность проверки из каталога клиента действует и без локальных определений",async t=>{
  const {request,open}=await catalog(t);
  const api=open({policy:{declarations:{checks:[{id:"CLIENT",type:"unit"}],rules:[{id:"R",checks:["CLIENT"]}]}}});
  const result=ready(await api.preview(request));
  assert.deepEqual(result.effective.obligations.checks.map(({id,required})=>[id,required]),[["CLIENT",true]]);
});

test("R20 add-catalog через CLI и API, два сеанса, подтверждение и восстановление локального архива",async t=>{
  const {request,root,id,unit,api,original,path,put,run}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  const session=randomBytes(32).toString("hex"),other=randomBytes(32).toString("hex");
  // Обёртка доверенного клиента отделена от stdin команды.
  const adapter=`
    import {runCLI} from ${JSON.stringify(pathToFileURL(bin).href)};
    import {createHash} from "node:crypto";
    import {existsSync,readFileSync} from "node:fs";
    const source=()=>existsSync("src/a")?readFileSync("src/a","utf8"):"";
    const result=()=>createHash("sha256").update(source()).digest("hex");
    await runCLI(process.argv.slice(1),{core:{
      finishFacts:{criteria:{"T-01":source()==="catalog"}},outcomeFacts:{result:result()},archiveFacts:{required:true},
      publication:{authorize:(_,route)=>route.mode==="local",assess:()=>({result:result()})}
    }});
  `;
  function cli({action,...input},mode,code=0,token=session,client=true) {
    const command=client?["--input-type=module","-e",adapter]:[bin];
    const output=spawnSync(process.execPath,[...command,"core",action,...mode?[mode]:[],"--json"],{
      cwd:root,input:JSON.stringify(input),encoding:"utf8",
      env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:"",PLANSTAGE_SESSION:token}
    });
    assert.equal(output.status,code,action+" "+(output.stderr+output.stdout).slice(0,600));
    assert.ok(!output.stdout.includes(session) && !output.stdout.includes(other));
    return JSON.parse(output.stdout);
  }
  const apply=(input,client=true)=>{
    const {operationId,digest,confirmation}=ready(cli(input,"--preview",0,session,client));
    return ready(cli({...input,operationId,digest,confirmation},"--apply",0,session,client));
  };
  const compare=async input=>{
    const fromApi=await api.read(input);
    const fromCli=cli(input,undefined,0,session,false);
    assert.deepEqual(fromCli.reasons,fromApi.reasons);
    assert.deepEqual(fromCli,JSON.parse(JSON.stringify(fromApi)));
  };
  await compare({action:"status",id});
  await compare({action:"catalog"});
  const before=snapshot(root);
  for(const field of ["finishFacts","actor","session","workspace","evidence","publication","projectBinding"]) {
    const forged={...request,[field]:{session}};
    const fromApi=await api.preview(forged);
    const fromCli=cli(forged,"--preview",1,other,false);
    assert.deepEqual(fromCli.reasons,fromApi.reasons);
  }
  assert.deepEqual(snapshot(root),before);
  const draft=apply(request,false);
  await compare({action:"status",id});
  assert.equal(cli({action:"activate",id,expected:draft.stamp},"--preview",2,session,false).reasons[0].code,"ARCHIVE_POLICY");
  const active=apply({action:"activate",id,expected:draft.stamp});
  const stale=cli({action:"verify",id,expected:draft.stamp},"--preview",1,session,false);
  assert.equal(stale.reasons[0].code,"STALE_REVISION");
  assert.deepEqual(stale.nextActions,["status"]);
  const step={id,unit,expected:active.stamp};
  const unchanged=snapshot(root);
  const evaluate={request:{...step,action:"claim",operationId:"nested-claim"}};
  const noSession=run(["core","claim","--preview"],2,JSON.stringify(step));
  assert.equal(noSession.reasons[0].code,"SESSION_REQUIRED");
  const indirect=run(["core","evaluate"],2,JSON.stringify(evaluate));
  assert.deepEqual(indirect.reasons,noSession.reasons);
  assert.equal(indirect.digest,undefined);
  assert.deepEqual(snapshot(root),unchanged);
  const nested=ready(cli({action:"evaluate",...evaluate},undefined,0,session,false));
  // Реестр запоминает монотонное время при чтении, но не выдаёт резерв.
  assert.deepEqual(ready(cli({action:"registry",id},undefined,0,session,false)).registry.entries,[]);
  const claim=ready(cli({...evaluate.request,digest:nested.digest},"--apply",0,session,false));
  const renew={...step,action:"renew"};
  assert.equal(cli(renew,"--preview",1,other,false).reasons[0].code,"LEASE_REQUIRED");
  assert.equal(apply(renew,false).lease.leaseId,claim.lease.leaseId);
  const begin=apply({...step,action:"begin"},false);
  assert.equal(begin.canEdit,true);
  const finish={...step,action:"finish",expected:begin.stamp};
  assert.equal(cli(finish,"--preview",1).status,"BLOCKED");
  put("src/a","catalog");
  const denied=cli(finish,"--preview",1,other);
  assert.notEqual(denied.status,"READY");
  assert.equal(readFileSync(join(root,path+"tasks.md"),"utf8"),original.replace("1.1 ","1.1 T-01 "));
  assert.equal(cli(finish,"--preview",2,session,false).status,"UNKNOWN");
  const verified=apply({action:"verify",id,expected:begin.stamp});
  assert.equal(verified.status,"READY");
  const confirmed=ready(cli(finish,"--preview"));
  const retained={...finish,confirmation:confirmed.confirmation,digest:confirmed.digest,operationId:confirmed.operationId};
  assert.equal(cli(retained,"--apply",1,other).status,"BLOCKED");
  const done=ready(cli(retained,"--apply"));
  await compare({action:"history",id});
  const accepted=apply({action:"accept",id,expected:done.stamp});
  const close={action:"complete",id,expected:accepted.stamp};
  const {operationId,digest}=ready(cli(close,"--preview"));
  const final=ready(cli({...close,operationId,digest},"--apply"));
  const pending={action:"complete",phase:"external",stage:"published",operationId,digest,expected:accepted.stamp};
  const throughCli=ready(run(["core","recover"],0,JSON.stringify(pending)));
  assert.deepEqual(throughCli.receipt,ready(await api.recover(pending)).receipt);
  const recovery=ready(cli({action:"recover",operationId,digest,expected:accepted.stamp}));
  assert.deepEqual(recovery.receipt,final.receipt);
  await compare({action:"receipt",id});
  await compare({action:"list"});
});

test("R01 подмена графа и удаление привязки не освобождают занятую задачу",async t=>{
  const {id,unit,api,open,options,request,put,path,root}=await catalog(t,{coordination:{registry:"local"}});
  const other=open({actor:{...options.actor,session:"other"}});
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
  const input={id,unit,expected,action:"claim"};
  const {lease}=await call(api,input);
  const entries=async()=>ready(await api.read({action:"registry",id})).registry.entries;
  const before=await entries();
  assert.equal(before[0].leaseId,lease.leaseId);
  for(const [name,marker] of [["stages.yaml","Works"],["tasks.md",unit+" "],["stages.yaml"]]) {
    const file=path+name;
    const original=readFileSync(join(root,file),"utf8");
    if(marker) {
      assert.ok(original.includes(marker));
      put(file,original.replace(marker,name==="tasks.md"?"":"Other"));
    } else unlinkSync(join(root,file));
    assert.notEqual((await other.preview(input)).status,"READY");
    put(file,original);
    assert.deepEqual(await entries(),before);
    assert.equal((await other.preview(input)).reasons[0].code,"UNIT_BUSY");
  }
});

test("R05 отключение резервов сохраняет допуск приложения и ручную приёмку",async t=>{
  const {id,unit,api,open,request,put}=await catalog(t,{coordination:{registry:"local"}});
  request.graph.settings={acceptance:{mode:"manual"}};
  const draft=await call(api,request);
  const {stamp:expected}=await call(api,{id,action:"activate",expected:draft.stamp});
  await call(api,{id,unit,expected,action:"claim"});
  await call(api,{id,unit,expected,action:"release"});
  const {policyHash,version}=ready(await api.read({action:"settings"})).policy;
  put(".planstage/core.yaml","version: 4\nproject: store\n");
  let granted=false;
  const next=open({projectBinding:undefined,acceptedPolicy:{policyHash,coordination:{registry:"local"}},
    observe:()=>({permissions:{finish:granted}}),outcomeFacts:{result:"a".repeat(64),acceptancesComplete:true}});
  await call(next,{action:"policy",expectedVersion:version});
  const current=ready(await next.read({id,action:"status"}));
  assert.equal(current.stamp.policyRevision,expected.policyRevision+1);
  assert.equal(current.effective.coordination,undefined);
  const finish={id,unit,expected:current.stamp,action:"finish"};
  assert.equal((await next.preview(finish)).reasons[0].code,"PERMISSION_DENIED");
  granted=true;
  const {stamp}=await call(next,finish);
  const decision=await next.preview({id,expected:stamp,action:"accept"});
  assert.equal(decision.status,"BLOCKED");
  assert.equal(decision.reasons[0].code,"QUORUM_MISSING");
});

test("R07 R24 добровольная передача правок при неподтверждённой новой редакции",async t=>{
  const {id,unit,open,request,put,git,root,options}=await catalog(t,{coordination:{registry:"local"}});
  request.graph.settings={review:{rules:[{type:"architecture",source:"user",independent:true,actions:["activate"]}]}};
  const revisionFacts={authors:["alice"],authorsComplete:true,reviews:[],reviewsComplete:true};
  const api=open({revisionFacts});
  const draft=await call(api,request);
  const input={id,action:"activate",expected:draft.stamp};
  const {operationId,digest,scope}=ready(await api.preview(input));
  revisionFacts.reviews.push({target:scope.target,id:"bob",principal:"bob",type:"architecture",authorized:true,
    source:"user",decision:"approved",independent:true,at:"2025-01-01T10:00:00Z"});
  const {stamp}=ready(await api.apply({...input,operationId,digest}));
  await call(api,{id,unit,action:"claim",expected:stamp});
  const first=await call(api,{id,unit,action:"begin",expected:stamp});
  const expected=first.stamp;
  put("src/a","index");
  git("add","src/a");
  put("src/a","working");
  const index=readFileSync(join(root,".git/index"));
  await call(api,{id,unit,action:"release",expected});
  const proposal={id,action:"revise",expected,graph:{units:[{...request.graph.units[0],criterion:"Returns 200"}]}};
  const change=ready(await api.preview(proposal));
  assert.notEqual(change.scope.target,scope.target);
  const denied=await api.apply({...proposal,operationId:change.operationId,digest:change.digest});
  assert.equal(denied.reasons[0].code,"QUORUM_MISSING");
  const actor={...options.actor,id:"carol",session:"c"};
  const other=open({revisionFacts,actor});
  assert.equal(ready(await other.read({id,action:"next"})).choice.id,unit);
  await call(other,{id,unit,expected,action:"claim"});
  const begin={id,unit,expected,action:"begin"};
  const preview=ready(await other.preview(begin));
  assert.equal(preview.context.resume.reasons[0].code,"ATTEMPT_REVIEW");
  const {digest:hash}=await installedModule("kernel/hash");
  const checked=open({revisionFacts,actor,inspectAttempt:(row,{current})=>{
    assert.equal(row.id,first.attempt.id);
    assert.notEqual(row.baseline.index,current.index);
    assert.notEqual(row.baseline.working,current.working);
    return {status:"READY",value:{mode:"continue",proof:hash([row.baseline,current]),complete:true}};
  }});
  const resumed=await call(checked,begin);
  assert.deepEqual(resumed.attempt.previous.map(row=>row.id),[first.attempt.id]);
  assert.equal(resumed.stamp.revision,stamp.revision);
  assert.equal(resumed.stamp.intent,stamp.intent);
  assert.deepEqual(readFileSync(join(root,".git/index")),index);
  assert.equal(readFileSync(join(root,"src/a"),"utf8"),"working");
  const status=ready(await checked.read({id,action:"status"}));
  assert.equal(status.plan.units[0].criterion,"Works");
  assert.equal(status.scope.target,scope.target);
  const {events}=ready(await checked.read({id,action:"history"}));
  assert.deepEqual(events.filter(e=>e.type==="begin").map(e=>e.actor),["alice","carol"]);
  assert.equal(events.some(e=>e.type==="revise"),false);
});

test("UX-03. Чтение черновика и устаревшая редакция требуют разных действий в API и CLI",async t=>{
  const {root,api,open,id,request,run}=await catalog(t);
  const {stamp:expected}=await call(api,request);
  const verify={action:"verify",id,expected};
  const before=snapshot(root);
  for(const action of ["next","context","checks","delivery"]) {
    const result=await api.read({action,id});
    assert.equal(result.status,"BLOCKED");
    assert.equal(result.reasons[0].code,"ACTIVATION_REQUIRED");
    assert.match(result.reasons[0].message,/черновик.*активир/iu);
    assert.deepEqual(result.nextActions,["continue","activate"]);
    assert.deepEqual(run(["core",action],1,JSON.stringify({id})),result);
  }
  const client=permissions=>open({observe:()=>({permissions})});
  assert.deepEqual((await client({continue:false}).read({id,action:"next"})).nextActions,["activate"]);
  assert.deepEqual((await client({activate:null}).read({id,action:"next"})).nextActions,["continue"]);
  const denied=await client({next:false}).read({id,action:"next"});
  assert.equal(denied.reasons[0].code,"PERMISSION_DENIED");
  assert.deepEqual(denied.nextActions,[]);
  const command={...verify,operationId:"blocked-verify",digest:"a".repeat(64)};
  assert.equal((await api.preview(verify)).reasons[0].code,"ACTIVATION_REQUIRED");
  assert.equal((await api.apply(command)).reasons[0].code,"ACTIVATION_REQUIRED");
  assert.deepEqual(snapshot(root),before);

  let active;
  const racing=open({observe:async ({action,stamp})=>{
    if(action==="next" && stamp && !active) active=await call(api,{action:"activate",id,expected});
    return {};
  }});
  const stale=await racing.read({id,action:"next"});
  assert.equal(stale.status,"BLOCKED");
  assert.equal(stale.reasons[0].code,"STALE_REVISION");
  assert.match(stale.reasons[0].message,/status/);
  assert.deepEqual(stale.nextActions,["status"]);
  const after=snapshot(root);
  const rejected=await api.preview(verify);
  assert.equal(rejected.status,"BLOCKED");
  assert.equal(rejected.reasons[0].code,"STALE_REVISION");
  assert.deepEqual(rejected.nextActions,["status"]);
  assert.equal((await api.apply(command)).reasons[0].code,"STALE_REVISION");
  assert.deepEqual((await client({status:false}).preview(verify)).nextActions,[]);
  assert.deepEqual(snapshot(root),after);
  assert.deepEqual(ready(await api.read({id,action:"next"})).stamp,active.stamp);
});
