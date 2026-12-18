import {digest,failure} from '../hash.mjs';
import {hash as validHash,compareDecisionTimes} from '../decision/common.mjs';
import {intactObservation} from '../decision/clients.mjs';
import {coverageObligations} from '../decision/obligations.mjs';
import {expectedScenarios} from '../lifecycle.mjs';
import {verified,verifyImplementation} from '../checks.mjs';

import {decision,filled,hash,reason,own} from './common.mjs';
import {scenarios} from './sources.mjs';
import {deltaRevision,validateDelta} from './preparation.mjs';

// Проверка только результата. Подготовка правки и её наличие у владельца
// сами по себе не подтверждают ни одного сценария поведения.
/**
 * @param {Record<string,unknown>} delta
 * @param {Record<string,unknown>|undefined} plan
 * @param {{policy?:object,type?:string,implementation?:object,checks?:object,now?:string}} observations
 */
export function deltaCoverage(delta,plan,{policy={},type='native',implementation,checks,now}={}) {
  const invalid=validateDelta(delta,plan);
  if(invalid.length) return decision(invalid);
  const revision=plan?deltaRevision(delta,plan,policy):hash(delta);
  const required=delta.operation==='REMOVED'?[delta.absenceCheck]:type==='openspec'?scenarios(delta.proposed):
    delta.proposed?.scenarios?.map(s=>s.id)??[];
  const errors=[];
  const observed=Array.isArray(implementation?.scenarios)?implementation.scenarios:[];
  const current=implementation?.revision===revision && !implementation.stale &&
    (implementation.expiresAt==null || Date.parse(implementation.expiresAt)>Date.parse(now)) &&
    (implementation.rule==null || implementation.rule===delta.rule) &&
    (implementation.delta==null || implementation.delta===delta.id);
  if(!required.length) errors.push(reason('IMPLEMENTATION_UNKNOWN','Не определены сценарии.',{unknown:true}));
  for(const scenario of required) {
    const subject={id:delta.id,rule:delta.rule,scenario};
    const fail=(unknown=false)=>errors.push(reason(unknown?'IMPLEMENTATION_UNKNOWN':'IMPLEMENTATION_FAILED',
      unknown?'Нет применимого подтверждения сценария.':'Сценарий не подтверждён.',{...subject,unknown}));
    if(delta.operation==='REMOVED') {
      if(checks?.status==='BLOCKED'||checks?.revoked) fail();
      else if(checks?.status!=='READY'||checks.stale||!Array.isArray(checks.passed)||!checks.passed.includes(scenario)) fail(true);
      continue;
    }
    const rows=current?observed.filter(row=>row.id===scenario):[];
    if(implementation?.revoked||rows.some(row=>row.revoked||row.verified===false)) fail();
    else if(!rows.some(row=>row.verified===true && filled(row.proof) && !row.stale &&
      delta.checks.includes(row.check??(delta.checks.length===1?delta.checks[0]:null)))) fail(true);
  }
  return decision(errors,{revision,scenarios:required});
}

function casesFor(check,expected,experiments,deltas) {
  const cases=[];
  for(const row of expected) if(row.checks.includes(check.id)) {
    const d=deltas.find(d=>d.id===row.delta);
    const behavior=row.absence?'absent':d.move||d.operation==='RENAMED'?'preserved':undefined;
    cases.push({delta:row.delta,scenario:row.scenario,behavior});
  }
  for(const e of experiments) for(const c of e.cases) if((c.check??'question:'+e.question)===check.id)
    cases.push({question:e.question,revision:e.revision,scenario:c.scenario,method:e.method});
  if(!cases.length) for(const ref of check.scenarios??[])
    cases.push(typeof ref==='string'?{scenario:ref}:ref);
  return cases.length?cases:[{}];
}

function unusable(row,input,plan) {
  const {stateVersion,...subject}=plan.stamp;
  if(!input?.key||row.input!==input.key||digest(input.subject)!==digest(subject)) return 'INPUT_CHANGED';
  if(!intactObservation(row)||!filled(row.operationId)||!Array.isArray(row.previous)||
      row.attempt!==digest([input.subject,row.operationId,input.check])||row.source!==input.source||
      row.version!==input.version||row.result!==input.result||!filled(row.actor?.id)||
      digest(row.subject??null)!==digest(input.subject)) return 'EVIDENCE_INTEGRITY';
  const report=row.report;
  if(!report||report.revoked||plan.facts.revoked?.includes(row.attempt)) return 'EVIDENCE_REVOKED';
  const age=compareDecisionTimes(plan.now,row.observedAt);
  const ttl=Math.min(input.ttl??Infinity,row.ttl??Infinity);
  if(!(age>=0)||age>=ttl*1e6||
    report.expiresAt!==undefined&&!(compareDecisionTimes(report.expiresAt,plan.now)>0)) return 'EVIDENCE_EXPIRED';
}

function missingProof(row,input,plan) {
  const report=row.report;
  if(report.unavailable) return report.unavailable;
  if((input.type==='agent'||row.source==='agent')&&report.reportVerified!==true) return 'AGENT_REPORT';
  if((input.type==='manual'||row.source==='manual')&&!filled(report.procedure)) return 'MANUAL_PROCEDURE';
  if((input.type==='external'||row.source==='external')&&(!filled(report.runId)||!filled(report.artifact)||
    report.input!==input.key||!validHash(report.checksum))) return 'EXTERNAL_RUN';
  if(report.checksum!==undefined && (!validHash(report.checksum)||
    typeof own(plan.facts.logs,report.artifact)!=='string'||hash(own(plan.facts.logs,report.artifact))!==report.checksum))
    return 'EVIDENCE_INTEGRITY';
}

function relevantRows(rows,input,plan) {
  const rejected=[],available=new Map();
  for(const row of rows) {
    const code=unusable(row,input,plan);
    if(code) rejected.push({code,attempt:row.attempt});
    else available.set(row.integrity,row);
  }
  return {available:[...available.values()],rejected};
}

function supersedes(row,old) {
  return row.mode==='final'&&old.operationId!==row.operationId&&row.previous.includes(old.integrity)&&
    compareDecisionTimes(row.observedAt,old.observedAt)>=0;
}

function latest(rows,replaces) {
  const available=new Map(rows.map(row=>[row.integrity,row]));
  // Номер попытки не является часами. Только явная связь для того же
  // входа и полного запуска позволяет заменить прежнее свидетельство.
  const current=new Map(available);
  for(const row of available.values()) if(row.mode==='final') for(const id of row.previous) {
    const old=available.get(id);
    if(old&&supersedes(row,old)&&(!replaces||replaces(row,old)))
      current.delete(id);
  }
  return [...current.values()];
}

function pairMatches(pair,c) {
  return c.delta===pair.delta&&c.question===pair.question&&c.scenario===pair.scenario&&
    c.environment===pair.environment&&c.platform===pair.platform;
}

// Если общие сведения указаны, каждый фактический случай должен
// согласовываться с ними, прежде чем отчёт подтвердит успех.
function contradicts(report,item) {
  return ['build','environment','platform'].some(k=>
    report[k]!==undefined&&item[k]!==undefined&&report[k]!==item[k]);
}

function verdict(row,pair,check,exact) {
  const {report}=row;
  const matches=(report.cases??[]).filter(c=>pairMatches(pair,c));
  if(!pair.scenario&&!pair.question&&!report.cases&&pair.local&&
    (report.environment===undefined||report.environment===pair.environment)&&
    (report.platform===undefined||report.platform===pair.platform)) matches.push(report);
  const applied=c=>!c.revoked&&!c.skipped&&(!exact||filled(pair.build)&&(c.build??report.build)===pair.build);
  const current=matches.filter(applied);
  for(const c of current) if(filled(c.observed)&&(c.passed===false||
      pair.behavior&&['absent','preserved'].includes(c.behavior)&&pair.behavior!==c.behavior))
    return {code:'SCENARIO_FAILED',failed:true,observed:c.observed};
  if(matches.length!==1||!current.length)
    return {code:matches.length===1&&!matches[0].skipped&&!matches[0].revoked&&exact?'BUILD_MISMATCH':'NOT_OBSERVED'};
  const c=current[0];
  if(contradicts(report,c)||c.passed!==true||!filled(c.observed)||pair.behavior&&c.behavior!==pair.behavior||
    pair.question&&(!filled(c.basis)||!filled(c.conclusion)||c.method!==pair.method)||
    report.complete!==true||!verified({...check,scenarios:[]},report)) return {code:'NOT_OBSERVED'};
  return {observed:c.observed,artifact:c.artifact??report.artifact,limitations:c.limitations??report.limitations};
}

function confirmedReport(check,r) {
  return r.complete===true&&!r.failed&&!r.skipped&&
    !r.cases?.some(c=>c.revoked||c.skipped||c.passed!==true||!filled(c.observed)||contradicts(r,c))&&
    verified({...check,scenarios:[]},r);
}

function caseTarget(report,c) {
  return {...c,environment:c.environment??report.environment,platform:c.platform??report.platform};
}

// Общий отказ без разбивки по случаям требует повтора на всех
// затронутых целях. Для известного сбоя нужен именно этот случай.
function coversFailure(previous,next,check,targets,cases) {
  if(previous.cases?.some(c=>contradicts(previous,c))) return false;
  const failures=previous.cases?.filter(c=>c.passed===false);
  const retry={report:{...next.report,cases:next.report.cases?.map(c=>caseTarget(next.report,c))}};
  if(failures?.length) {
    for(const failure of failures) {
      const pair=caseTarget(previous,failure);
      if(!filled(pair.environment)||!filled(pair.platform)||
        retry.report.cases?.filter(c=>pairMatches(pair,c)).length!==1) return false;
    }
    if(!(previous.failed>failures.length)) return true;
  }
  const expected=filled(previous.environment)&&filled(previous.platform)?[previous]:targets.filter(t=>
    (previous.environment===undefined||previous.environment===t.environment)&&
    (previous.platform===undefined||previous.platform===t.platform));
  return expected.length>0&&expected.every(({environment,platform})=>cases.every(c=>
    !verdict(retry,{...c,environment,platform,local:targets.length===1&&environment==='local'},check,false).code));
}

// Повтор проверки без свидетельства о том же критерии не снимает
// опровержение. Для общего отчёта допустима единственная заявленная среда.
function violations(rows,input,check,graph,build) {
  const matchesBuild=(item,report)=>!graph.settings.checks.exactBuild||filled(build)&&(
    (item.build??report.build)===build||item===report&&report.build===undefined&&
    report.cases?.length&&report.cases.every(c=>c.build===build));
  function target(item,report) {
    if(item!==report) return item;
    if(report.cases?.length) {
      const first=report.cases[0];
      if(!report.cases.every(c=>c.environment===first.environment&&c.platform===first.platform)) return {};
      return {environment:first.environment,platform:first.platform};
    }
    return !item.environment&&!item.platform&&input.targets.length===1?input.targets[0]:item;
  }
  const open=[];
  for(const row of rows) {
    const report=row.report;
    for(const item of [report,...report.cases??[]]) {
      if(!filled(item.violates)||!filled(item.observed)||item.revoked||item!==report&&item.skipped||
        !matchesBuild(item,report)||!graph.units.some(u=>u.id===item.violates&&u.required!==false)) continue;
      const {environment,platform}=target(item,report);
      const pair={delta:item.delta,question:item.question,scenario:item.scenario,environment,platform};
      const resolved=filled(environment)&&filled(platform)&&rows.some(next=>{
        const r=next.report;
        if(!supersedes(next,row)||!confirmedReport(check,r)) return false;
        return [r,...r.cases??[]].some(c=>c.criterion===item.violates&&c.passed===true&&filled(c.observed)&&
          !c.violates&&!c.skipped&&!c.revoked&&matchesBuild(c,r)&&pairMatches(pair,target(c,r)));
      });
      if(!resolved) open.push({...pair,check:check.id,attempt:row.attempt,violates:item.violates,observed:item.observed});
    }
  }
  return open;
}

function freshAttempt(plan,row) {
  // При самом запуске учитываем только его результат. Между командами
  // сверяем журнал, в том числе SHA-256 конкретного отчёта.
  if(plan.freshRun===undefined) return row.operationId===plan.facts.operationId;
  return row.operationId===plan.freshRun?.operationId && plan.freshRun.checks.includes(row.integrity);
}

function assess(plan,selection,expected,observations,recorded) {
  const {graph}=plan.effective,{facts={}}=plan;
  const {exactBuild,verifyImplementation:verify}=graph.settings.checks;
  const reasons=selection.reasons.map(r=>({...r,status:selection.status}));
  const report={expected:[],confirmed:[],gaps:[],refuted:[],warnings:[],notApplicable:[],
    required:[],checks:Object.create(null),covered:0,total:0};
  const scenarios=new Map();
  const issue=(code,target,status='UNKNOWN')=>reasons.push({code,target,status,message:target});
  for(const check of selection.selected) {
    const {id,required}=check;
    const input=own(facts.checkInputs,id);
    const {available,rejected}=relevantRows(observations.filter(r=>r?.kind==='check'&&r.check===id),input,plan);
    const start=reasons.length;
    if(required) report.required.push(id);
    const proof=new Map(available.map(row=>[row,missingProof(row,input,plan)]));
    const supported=available.filter(row=>!proof.get(row));
    for(const finding of violations(supported,input,check,graph,facts.build)) {
      report.refuted.push(finding);
      issue('CRITERION_REFUTED',finding.violates,'BLOCKED');
    }
    // Отказ снимает только применимый повтор. Чужая сборка не должна
    // вытеснять прежнее свидетельство даже при явной связи previous.
    const reported=supported.filter(({report:r})=>{
      const failure=r.passed===false||r.failed>0;
      if(!required) return failure||r.complete===true||r.cases?.some(c=>c.passed===false);
      const applicable=!exactBuild||filled(facts.build)&&(r.build===facts.build||
        r.build===undefined&&r.cases?.length&&r.cases.every(c=>c.build===facts.build));
      return applicable&&(failure||confirmedReport(check,r));
    });
    const targets=input?.targets;
    const validTargets=Array.isArray(targets)&&targets.length&&targets.every(t=>filled(t?.environment)&&filled(t.platform));
    const cases=required&&casesFor(check,expected,selection.experiments,plan.deltas??[]);
    const replaces=required?(next,{report:old})=>
      !(old.passed===false||old.failed>0)||validTargets&&confirmedReport(check,next.report)&&
        coversFailure(old,next,check,targets,cases):undefined;
    for(const row of latest(reported,replaces)) {
      const r=row.report;
      const failure=r.passed===false||r.failed>0;
      if(!required&&(failure||r.cases?.some(c=>c.passed===false)))
        report.warnings.push({check:id,attempt:row.attempt,code:'OPTIONAL_FAILED'});
      if(required&&failure) {
        report.refuted.push({check:id,attempt:row.attempt,observed:r.observed});
        issue('CHECK_FAILED',id,'BLOCKED');
      }
    }
    if(!required) continue;
    for(const c of cases) for(const target of validTargets?targets:[{}]) {
      const pair={check:id,...c,environment:target.environment,platform:target.platform,
        local:targets?.length===1&&target.environment==='local',build:exactBuild?facts.build:undefined};
      report.expected.push(pair);
      const key=digest([pair.delta,pair.question,!pair.delta&&!pair.question?id:null,pair.scenario]);
      if(!scenarios.has(key)) scenarios.set(key,true);
      // Отдельные запуски на разных платформах не конкурируют. Пропуск
      // или другая сборка не могут опровергнуть обнаруженный ранее дефект.
      const attempts=available.filter(row=>!row.report.cases?.length||
        row.report.cases.some(c=>c.platform===pair.platform&&c.environment===pair.environment));
      const results=attempts.map(row=>proof.get(row)?{row,code:proof.get(row)}:
        {row,...verdict(row,pair,check,exactBuild)});
      const conclusive=latest(results.filter(r=>!r.code||r.failed).map(r=>r.row));
      const failures=results.filter(v=>v.failed&&conclusive.includes(v.row));
      for(const {row,code,observed} of failures) {
        report.refuted.push({...pair,attempt:row.attempt,code,observed});
        issue(code,id,'BLOCKED');
      }
      const newest=latest(attempts);
      // Чужое свидетельство применимо только при сверке конкретного
      // уже принятого результата. Срок, входы, отзыв и полнота действуют.
      const finals=results.filter(({row})=>newest.includes(row)&&row.mode==='final'&&
        (digest(row.actor)===digest(input.actor)||recorded?.get(row.integrity)===row.actor.id));
      const gap=results.find(v=>v.code)?.code??(results.length?'FINAL_REQUIRED':rejected[0]?.code??'NOT_OBSERVED');
      const code=!validTargets?'ENVIRONMENT_UNKNOWN':failures[0]?.code??
        (!finals.length?gap:
        finals.length>1?'COMPETING_REPORTS':
        (input.fresh||finals[0].row.fresh)&&!freshAttempt(plan,finals[0].row)?'FRESH_REQUIRED':finals[0].code);
      if(code) {
        scenarios.set(key,false);
        report.gaps.push({...pair,code});
        if(!failures.length) issue(code,id);
      } else {
        const {row,observed,artifact,limitations}=finals[0];
        report.confirmed.push({...pair,attempt:row.attempt,observed,artifact,limitations,
          ...(recorded&&{unit:check.unit,actor:row.actor.id,integrity:row.integrity})});
      }
    }
    if(reasons.length===start&&selection.status==='READY') report.checks[id]=true;
    else if(reasons.slice(start).some(r=>r.status==='BLOCKED')) report.checks[id]=false;
  }
  report.total=scenarios.size;
  report.covered=[...scenarios.values()].filter(Boolean).length;
  if(verify) {
    const required=expected.filter(r=>{
      const delta=plan.deltas.find(d=>d.id===r.delta);
      return r.absence||delta.move||delta.operation==='RENAMED';
    }).map(r=>({requirement:r.delta,scenario:r.scenario,behavior:r.absence?'absent':'preserved',checks:r.checks}));
    const v=verifyImplementation(facts.verification?.findings,{subject:{kind:'plan',id:plan.stamp.id},
      revision:plan.stamp.intent,result:facts.result,now:plan.now,required});
    report.verification=v;
    if(v.status!=='READY') issue(v.reasons[0].code,'verification',v.status);
    else report.notApplicable=v.findings.filter(f=>f.status==='NOT_APPLICABLE');
  }
  return reasons.length?{status:reasons.some(r=>r.status==='BLOCKED')?'BLOCKED':'UNKNOWN',reasons,report}:
    {status:'READY',value:report};
}

/** @param {import('../types.js').CoveragePlan} plan
 * @param {import('../types.js').Observation[]} observations
 * @returns {import('../types.js').CoverageResult} */
export function coverage(plan,observations) {
  return evaluateCoverage(plan,observations);
}

// Только для проверки прогресса по журналу. Проверка нового результата
// и итоговая приёмка по-прежнему требуют текущего исполнителя.
export function workCoverage(plan,observations,proofs) {
  const recorded=new Map(proofs.map(row=>[row.integrity,row.actor]));
  return evaluateCoverage(plan,observations,recorded);
}

function evaluateCoverage(plan,observations,recorded) {
  const graph=plan.effective.graph;
  const selection=coverageObligations(plan);
  if(!selection.selected||selection.status==='BLOCKED') return selection;
  const experiments=(plan.prepared??plan.preparation)?.experiments;
  if((graph.preparation?.questions??[]).some(q=>!q.before&&!experiments?.some(e=>e.question===q.id)))
    return failure('QUESTION_EXPERIMENT','UNKNOWN');
  if(!Array.isArray(observations)||!Array.isArray(plan.deltas??[])||
    (graph.requirements??[]).some(r=>!plan.deltas?.some(d=>d.id===r.id))) return failure('DELTA_UNKNOWN','UNKNOWN');
  const expected=expectedScenarios(graph,plan.deltas??[],selection.selected);
  if(expected.status!=='READY') return expected;
  return assess(plan,selection,expected.value,observations,recorded);
}
