import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {catalog,ready,call} from "../helpers/core-public.mjs";

const hash=value=>createHash("sha256").update(value).digest("hex");
const now="2026-12-17T10:00:00Z",observedAt="2026-12-17T09:00:00Z";
const current={authorized:true,revoked:false,complete:true,observedAt};
const subject={kind:"plan",id:"add-catalog"};
const status=(reply,want)=>assert.equal(reply.status,want,JSON.stringify(reply.reasons));
const stage=id=>({id,kind:"stage",criterion:"Works",paths:["src/"+id]});

// Проверяем публичные вычисления тем же форматом входа, что и у
// прикладного клиента. Не опираемся на приватное состояние PlanStage.
function fixture(pkg,settings={},units=[stage("A"),stage("B")]) {
  const {corePlanning,coreDecision}=pkg;
  const effective=ready(corePlanning.resolveSettings({version:4,project:"store"},undefined,{settings,units})).value;
  const stamp={project:"store",store:"main",id:subject.id,generation:1,policyRevision:1,revision:1,
    stateVersion:4,intent:hash(JSON.stringify(effective.graph))};
  const facts={authors:["alice"],authorsComplete:true,reviewsComplete:true,acceptancesComplete:true,
    result:hash("result"),criteria:Object.fromEntries(units.map(u=>[u.id,true])),
    targetHeads:{main:"a".repeat(40),stable:"b".repeat(40)}};
  const plan={stamp,effective,now,status:"active",facts,
    progress:Object.fromEntries(units.map(u=>[u.id,"done"])),results:Object.fromEntries(units.map(u=>[u.id,hash(u.id)]))};
  const target=coreDecision.outcomeTarget(plan,subject);
  const vote={...current,kind:"acceptance",type:"acceptance",decision:"approved",principal:"bob",
    source:"user",id:"bob",subject,target};
  const decide=(evidence,action="accept")=>coreDecision.evaluateOutcome(plan,evidence,action);
  return {plan,vote,target,decide};
}

test("B3. Спорный голос исключается из кворума независимо от порядка страниц",async t=>{
  const {pkg}=await catalog(t);
  for(const kind of ["acceptance","review"]) {
    const settings=kind==="acceptance"?{acceptance:{mode:"independent"}}:
      {review:{rules:[{independent:true,type:"code",source:"user",actions:["accept","complete"]}]}};
    const {vote,decide}=fixture(pkg,settings);
    const valid={...vote,kind,type:kind==="review"?"code":"acceptance",independent:true};
    const other={...valid,id:"carol",principal:"carol"};
    const refusal={...valid,decision:"rejected",observedAt:"2026-12-17T09:30:00Z"};
    for(const action of ["accept","complete"]) {
      status(decide([valid,other,refusal],action),"BLOCKED");
      const older={...refusal,complete:false,observedAt:"2026-12-17T08:00:00Z"};
      const undated={...refusal,observedAt:undefined};
      status(decide([valid,older],action),"READY");
      status(decide([valid,{...older,observedAt}],action),"UNKNOWN");
      status(decide([valid,undated,older],action),"UNKNOWN");
      status(decide([valid,older,undated],action),"UNKNOWN");
      for(const patch of [{complete:false},{unavailable:true}]) {
        const conflict={...refusal,...patch};
        for(const rows of [[valid,conflict],[conflict,valid]]) {
          status(decide(rows,action),"UNKNOWN");
          assert.deepEqual(ready(decide([...rows,other],action)).basis.votes,ready(decide([other],action)).basis.votes);
        }
      }
    }
  }
});

test("B02 D04 C03. Смена редакции, независимость, замечания и время голоса до приёмки и закрытия",async t=>{
  const {pkg}=await catalog(t);
  for(const kind of ["acceptance","review"]) {
    const settings=kind==="acceptance"?{acceptance:{mode:"independent"}}:
      {review:{rules:[{independent:true,type:"code",source:"user",actions:["accept","complete"]}]}};
    const {plan,vote,decide}=fixture(pkg,settings);
    const valid={...vote,kind,type:kind==="review"?"code":"acceptance",independent:true};
    for(const action of ["accept","complete"]) {
      const decision=ready(decide([valid],action));
      assert.equal(decision.basis.votes.length,1);
      assert.equal(decision.basis.votes[0].observedAt,observedAt);
      for(const [name,patch,want="BLOCKED"] of [
        ["другое поколение",{target:hash("older")}],["другой предмет",{subject:{kind:"stage",id:"A"}}],
        ["другой источник",{source:"agent",reportVerified:true}],["недоступно",{unavailable:true},"UNKNOWN"],
        ["отозвано",{revoked:true}],["нет сведений об отзыве",{revoked:undefined},"UNKNOWN"],
        ["заменено",{superseded:true}],["неполная выборка",{complete:false},"UNKNOWN"],
        ["нет подтверждения прав",{authorized:undefined},"UNKNOWN"],["истекло",{expiresAt:now}],
        ["отказ",{decision:"rejected"}],["нет ответа",{decision:undefined},"UNKNOWN"],
        ["будущее",{observedAt:"2026-12-17T10:00:01Z"},"UNKNOWN"],
        ["нет времени",{observedAt:undefined},"UNKNOWN"],["повреждённая дата",{observedAt:"invalid"},"UNKNOWN"],
        ["автор под псевдонимом",{principal:"alice"}],["автор с новым principal",{id:"alice"}],
        ["независимость опровергнута",{independent:false}],["независимость неизвестна",{independent:undefined},"UNKNOWN"],
        ["открытое замечание",{remarks:[{id:"stop",required:true,resolved:false}]}],
        ["некорректное замечание",{remarks:[{required:true}]},"UNKNOWN"]
      ]) await t.test([kind,action,name].join(" · "),()=>{
        const response=decide([{...valid,...patch}],action);
        status(response,want);
        assert.equal(response.basis,undefined);
      });
      const revoked={...valid,revoked:true};
      for(const rows of [[valid,revoked],[revoked,valid]]) status(decide(rows,action),"BLOCKED");
      plan.facts.authorsComplete=false;
      status(decide([valid],action),"UNKNOWN");
      plan.facts.authorsComplete=true;
      for(const field of ["project","store","generation","revision","intent","policyRevision"]) {
        const previous=plan.stamp[field];
        plan.stamp[field]=typeof previous==="string"?hash(previous):previous+1;
        status(decide([valid],action),"BLOCKED");
        plan.stamp[field]=previous;
      }
    }
  }
});

test("B02. Перестановка внешних голосов и псевдонимов не меняет основание подтверждения",async t=>{
  const {pkg}=await catalog(t);
  const {decide,vote}=fixture(pkg,{acceptance:{mode:"combined",approvals:[
    {sources:["user"],quorum:2},{sources:["github","gitlab"]}]}});
  const alias={...vote,id:"bob-2"};
  const independent={...vote,id:"carol",principal:"carol"};
  const external={...vote,id:"git-8",principal:"reviewer",source:"gitlab"};
  status(decide([vote,alias,external]),"BLOCKED");
  status(decide([vote,independent]),"BLOCKED");
  const rows=[vote,independent,alias,external];
  const initial=ready(decide(rows));
  assert.equal(initial.basis.votes.length,3);
  assert.deepEqual(ready(decide(rows.toReversed())).basis,initial.basis);
  assert.deepEqual(ready(decide([alias,vote,external,independent])).basis,initial.basis);
});

test("R15 C10 C19. GitHub и GitLab проверяют обе цели, исходный коммит, CI и фактическую поставку",async t=>{
  const {pkg}=await catalog(t);
  const {deliveryParts,bindParts}=pkg.coreDecision;
  for(const provider of ["gitlab","github"]) {
    const delivery={strategy:"stage",target:"main",targets:[{id:"stable",required:true}],provider,server:"forge.example",
      jobs:["tests"],exactHead:true};
    const {plan,decide}=fixture(pkg,{delivery});
    const parts=bindParts(plan,ready(deliveryParts(plan.effective.graph)).value);
    const rows=parts.flatMap(p=>p.targets.map(target=>{
      const output=plan.facts.targetHeads[target];
      const id=p.id+"-"+target;
      return {...current,kind:"delivery",id,part:p.id,position:p.position,from:p.from,units:p.units,results:p.results,
        basis:p.basis,author:"alice",authorVerified:true,input:hash(id).slice(0,40),output,integrated:true,reachable:true,
        preserved:true,source:provider,server:delivery.server,target,jobsComplete:true,jobs:[{name:"tests",revision:output,passed:true}]};
    }));
    assert.equal(rows.length,4);
    const [first,...others]=rows;
    const [job]=first.jobs;
    const approved=ready(decide(rows,"complete"));
    assert.deepEqual(approved.basis.deliveries.map(r=>r.id),rows.map(r=>r.id));
    assert.deepEqual(ready(decide(rows.toReversed(),"complete")).basis,approved.basis);
    const other=rows.find(row=>row.part!==first.part&&row.target===first.target);
    for(const [name,patch,want="BLOCKED"] of [
      ["другая ветка",{target:"topic"},"UNKNOWN"],["другой сервер",{server:"wrong"}],
      ["та же заявка",{id:other.id}],["тот же коммит",{input:other.input}],
      ["не подтверждён автор",{authorVerified:false}],["нет автора",{author:undefined},"UNKNOWN"],
      ["нет исходного коммита",{input:""},"UNKNOWN"],["отмена",{reverted:true}],["отзыв",{revoked:true}],
      ["подмена",{replaced:true}],["не выполнено слияние",{integrated:false}],["нет в ветке",{reachable:false}],
      ["изменение утрачено",{preserved:false}],["неверный результат",{results:[]}],["чужой этап",{units:[]}],
      ["чужое основание",{basis:hash("another")}],["устаревшая вершина",{output:first.input}],
      ["просрочено",{expiresAt:now},"UNKNOWN"],["нет доступа",{unavailable:true},"UNKNOWN"],
      ["неполный ответ",{complete:false},"UNKNOWN"],["недостоверное время",{observedAt:"bad"},"UNKNOWN"],
      ["CI не опрошен",{jobsComplete:false},"UNKNOWN"],["нет нужного задания",{jobs:[]}],
      ["другая сборка",{jobs:[{...job,revision:first.input}]}],["задание отменено",{jobs:[{...job,cancelled:true}]}],
      ["задание заменено",{jobs:[{...job,superseded:true}]}],["задание отозвано",{jobs:[{...job,revoked:true}]}],
      ["провал CI",{jobs:[{...job,passed:false}]}],["CI ещё выполняется",{jobs:[{...job,passed:undefined}]},"UNKNOWN"],
      ["чужая цель CI",{jobs:[{...job,target:"topic"}]}],["две активные попытки",{jobs:[job,job]}]
    ]) await t.test(provider+" · "+name,()=>{
      for(const action of ["accept","complete"]) status(decide([{...first,...patch},...others],action),want);
    });
    const replaced={...job,superseded:true,passed:false};
    ready(decide([{...first,jobs:[replaced,job]},...others]));
    status(decide([first,first,...others]),"UNKNOWN");
    status(decide(rows.filter(row=>row.target==="main")),"UNKNOWN");
    status(decide([{...first,reverted:true},...others.slice(1)]),"BLOCKED");
  }
});

test("N29 N30. Одобрение замысла в двух сеансах одного участника, повреждённое замечание и порядок",async t=>{
  const {pkg}=await catalog(t);
  const target=hash("intent");
  const rule={type:"architecture",source:"user",quorum:2,independent:true};
  const scope={target,groups:[{minimum:1,rules:[rule]}]};
  const facts={authors:["alice"],authorsComplete:true,reviewsComplete:true};
  const review=(id,principal=id)=>({id,principal,type:"architecture",target,source:"user",authorized:true,
    independent:true,decision:"approved",at:observedAt});
  const admit=reviews=>pkg.coreDecision.revisionAdmission(scope,{...facts,reviews},now,subject.id);
  const bob=review("bob"),alias=review("bob-2","bob"),other=review("carol");
  const empty=admit([]);
  status(empty,"BLOCKED");
  assert.equal(empty.reasons[0].code,"QUORUM_MISSING");
  const missing=pkg.coreDecision.revisionAdmission(scope,facts,now,subject.id);
  status(missing,"UNKNOWN");
  assert.equal(missing.reasons[0].code,"APPROVAL_INCOMPLETE");
  status(admit([bob,alias]),"BLOCKED");
  status(admit([bob,{...other,type:"code"}]),"BLOCKED");
  status(admit([bob,{...other,target:hash("old")}]),"BLOCKED");
  status(admit([bob,{...other,remarks:[{id:"X",required:true,resolved:false}]}]),"BLOCKED");
  status(admit([bob,{...other,remarks:[{id:"X",required:true,resolved:"false"}]}]),"UNKNOWN");
  assert.deepEqual(ready(admit([bob,other,alias])),ready(admit([alias,other,bob])));
});

test("C04 C10 C19. Условия выпуска и развёртывания относятся к одному результату и действуют до закрытия",async t=>{
  const {pkg}=await catalog(t);
  for(const action of ["accept","complete"]) {
    const {plan,decide,target}=fixture(pkg,{acceptance:{require:["release","deployment"]}});
    const release={...current,target,id:"v3",kind:"release",passed:true,version:"3",source:"external"};
    const deployment={...release,kind:"deployment",id:"prod-3",environment:"production"};
    const admitted=ready(decide([release,deployment],action));
    assert.deepEqual(admitted.basis.controls.map(r=>r.version),["3","3"]);
    assert.equal(admitted.basis.controls.find(c=>c.kind==="deployment").environment,"production");
    plan.receipt={basis:admitted.basis};
    status(decide([release],action),"UNKNOWN");
    status(decide([deployment],action),"UNKNOWN");
    status(decide([release,{...deployment,environment:undefined}],action),"UNKNOWN");
    status(decide([release,{...deployment,version:"2"}],action),"BLOCKED");
    for(const [item,other] of [[release,deployment],[deployment,release]]) {
      for(const [name,patch,want="UNKNOWN"] of [
        ["нет версии",{version:""}],["другой результат",{target:hash("older")}],["нет ID",{id:undefined}],
        ["отозвано",{revoked:true},"BLOCKED"],["право не подтверждено",{authorized:undefined}],
        ["запрет",{authorized:false},"BLOCKED"],["недоступно",{unavailable:true}],
        ["отменено",{reverted:true},"BLOCKED"],["заменено",{replaced:true},"BLOCKED"],
        ["устарело",{stale:true},"BLOCKED"],["запись неактивна",{superseded:true}],
        ["отказ",{passed:false},"BLOCKED"],["статус неизвестен",{passed:undefined}],
        ["неполное подтверждение",{complete:false}],["нет срока наблюдения",{observedAt:undefined}],
        ["будущая дата",{observedAt:"2026-12-18T10:00:00Z"}],["срок истёк",{expiresAt:now}],
        ["чужой источник",{source:"untrusted"},"BLOCKED"],["агент без отчёта",{source:"agent"}],
        ["нет журнала",{source:"artifact",checksum:hash("source")}]
      ]) await t.test([action,item.kind,name].join(" · "),()=>{
        const decision=decide([other,{...item,...patch}],action);
        status(decision,want);
        assert.equal(decision.basis,undefined);
      });
      const log="private build log";
      plan.facts.logs={[item.id]:log};
      const proof={...item,source:"artifact",checksum:hash(log)};
      const outcome=ready(decide([other,proof],action));
      assert.ok(!JSON.stringify(outcome).includes(log));
      plan.facts.logs[item.id]+="changed";
      status(decide([other,proof],action),"BLOCKED");
      delete plan.facts.logs;
    }
  }
});

test("C03 C05. Клиент проверяет отзыв внешнего голоса между просмотром и записью, история не даёт нового допуска",async t=>{
  const {request,id,unit,api,open}=await catalog(t);
  request.graph.settings={acceptance:{mode:"independent"}};
  const draft=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:draft.stamp});
  const {stamp:expected}=await call(api,{id,unit,action:"finish",expected:active.stamp});
  const input={id,action:"accept",expected};
  const facts={authors:["other"],authorsComplete:true,acceptancesComplete:true,result:hash("result")};
  const create=(evidence=[],extra={})=>open({evidence,outcomeFacts:facts,
    publication:{authorize:()=>true,assess:()=>({result:facts.result})},...extra});
  const blocked=await create().preview(input);
  status(blocked,"BLOCKED");
  const target=blocked.target;
  assert.match(target,/^[a-f0-9]{64}$/);
  const vote={...current,observedAt:new Date(Date.now()-60000).toISOString(),subject,target,id:"carol",principal:"carol",source:"gitlab",independent:true,
    decision:"approved",kind:"acceptance",type:"acceptance",private:"internal note"};
  const accepted=create([vote]);
  const {operationId,digest}=ready(await accepted.preview(input));
  const command={...input,operationId,digest};
  const history=()=>api.read({id,action:"history"});
  const before=ready(await history());
  for(const [name,client,want] of [
    ["автор finish",create([{...vote,principal:"alice"}]),"BLOCKED"],
    ["другая редакция",create([vote],{outcomeFacts:{...facts,result:hash("new")}}),"BLOCKED"],
    ["неполное авторство",create([vote],{outcomeFacts:{...facts,authorsComplete:false}}),"UNKNOWN"],
    ["источник недоступен",create([vote],{authorize:()=>undefined}),"UNKNOWN"],
    ["запрет клиента",create([vote],{authorize:()=>false}),"BLOCKED"],
    ["явный отзыв",create([vote,{...vote,revoked:true}]),"BLOCKED"],
    ["другой вид решения",create([{...vote,kind:"review",type:"code"}]),"BLOCKED"]
  ]) await t.test(name,async()=>{
    status(await client.apply(command),want);
    assert.deepEqual(ready(await history()),before);
  });
  const conflict={...vote,decision:"rejected",complete:false,observedAt:new Date().toISOString()};
  const disputed=create([vote,conflict]);
  status(await disputed.apply(command),"UNKNOWN");
  assert.deepEqual(ready(await history()),before);
  const result=ready(await accepted.apply(command));
  const after=ready(await history());
  assert.equal(after.events.at(-1).type,"accept");
  assert.equal(after.events.at(-1).basis.target,target);
  assert.doesNotMatch(JSON.stringify([result,after]),/internal note/);
  const close={action:"complete",id,expected:result.stamp};
  const closing=ready(await accepted.preview(close));
  const denied=await disputed.apply({...close,operationId:closing.operationId,digest:closing.digest});
  status(denied,"UNKNOWN");
  assert.equal(denied.receipt,undefined);
  assert.deepEqual(ready(await history()),after);
  const revoked=create([{...vote,revoked:true}]);
  status(await revoked.preview({action:"complete",id,expected:result.stamp}),"BLOCKED");
  const prior=ready(await revoked.recover({expected,operationId,digest}));
  assert.deepEqual(prior.stamp,result.stamp);
  assert.deepEqual(ready(await history()),after);
});

test("B04 C08. Приёмка группы и родителя не заменяет критерии, листовую работу и независимое решение",async t=>{
  const {pkg}=await catalog(t);
  const group={kind:"group",id:"G",criterion:"Whole"};
  const units=[group,{...stage("A"),parent:"G"},{...stage("B"),parent:"G"},stage("C")];
  const {plan,decide,vote}=fixture(pkg,{acceptance:{mode:"manual"}},units);
  plan.subject={kind:"group",id:"G"};
  const groupVote={...vote,subject:plan.subject,target:pkg.coreDecision.outcomeTarget(plan,plan.subject)};
  for(const patch of [{kind:"task",id:"plan"},{kind:"stage",id:"G"},{kind:"plan",id:"G"},{kind:"group",id:"A"}])
    status(decide([{...groupVote,subject:patch}]),"BLOCKED");
  const accepted=ready(decide([groupVote]));
  assert.deepEqual([...accepted.basis.results].sort(),["A","B","G"]);
  status(decide([groupVote],"complete"),"BLOCKED");
  ready(decide([vote],"complete"));
  for(const id of ["A","B","C","G"]) for(const change of ["progress","criteria","stale","blocked"])
    await t.test(id+" · "+change,()=>{
      const snapshot=structuredClone(plan);
      if(change==="progress") snapshot.progress[id]="pending";
      else if(change==="criteria") snapshot.facts.criteria[id]=false;
      else snapshot.facts[change]=[id];
      const evaluate=(row,action)=>pkg.coreDecision.evaluateOutcome(snapshot,[row],action);
      const expected=change==="stale"?"UNKNOWN":"BLOCKED";
      status(evaluate(groupVote,"accept"),id==="C"?"READY":expected);
      status(evaluate(vote,"complete"),expected);
    });
});

test("N29. Замечания RevisionVote без ID сохраняют одобрение и запрет независимо от порядка кворума",async t=>{
  const {pkg}=await catalog(t);
  const target=hash("intent");
  const scope={target,groups:[{minimum:1,rules:[{source:"user",type:"architecture"}]}]};
  const review=(id,decision,resolved)=>({id,principal:id,target,source:"user",authorized:true,type:"architecture",
    at:observedAt,decision,remarks:[{required:true,resolved}]});
  const decide=reviews=>pkg.coreDecision.revisionAdmission(scope,{reviews,reviewsComplete:true},now,subject.id);
  const good=review("bob","approved",true);
  await t.test("снятое замечание",()=>ready(decide([good])));
  const spare={...good,id:"eve",principal:"eve",remarks:[]};
  for(const vote of [review("anna","rejected",true),review("anna","rejected",false),review("anna","approved",false)]) {
    for(const rows of [[spare,vote],[vote,spare]]) await t.test(
      [vote.decision,vote.remarks[0].resolved,rows[0].id].join(" · "),()=>{
        const result=decide(rows);
        status(result,"BLOCKED");
        assert.equal(result.reasons[0].code,"APPROVAL_REJECTED");
      });
  }
  status(decide([review("bob","approved","false")]),"UNKNOWN");
});
