import {decision,filled,hash,reason} from './common.mjs';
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
