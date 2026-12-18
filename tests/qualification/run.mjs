import {requiredCases} from "./required.mjs";
import {isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";

const scenarios={
  consumer:async()=> (await import("./consumer.mjs")).runConsumerTrial,
  delivery:async()=> (await import("./delivery.mjs")).runDeliveryTrial,
  services:async()=> (await import("./services.mjs")).runServiceTrial,
};
const code=value=>typeof value==="string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const codes=value=>Array.isArray(value) && value.every(code);
const count=value=>Number.isSafeInteger(value) && value>=0;

export function permitted(trial,effect,target) {
  return typeof target==="string" && !!target.trim() && code(effect) && Array.isArray(trial?.allow) &&
    trial.allow.some(rule=>rule?.disposable===true && rule.effect===effect && rule.target===target);
}

// Выводим только перечисленные поля. Ни адреса, ни сообщения исключений в протокол не входят.
export function caseResult(trial,{scenario,client,actorRole,policy,expected,actual,reasons=[],
  effects=0,manualShaEdits=0,limitations=[]}) {
  const {environment="local",packageDigest=null}=trial;
  return {scenario,environment,client,packageDigest,policy,actorRole,expected,actual,
    reasons,effects,manualShaEdits,limitations};
}

function complete(row) {
  return row && [row.scenario,row.environment,row.client,row.policy,row.actorRole,row.expected,row.actual].every(code)
    && typeof row.packageDigest==="string" && /^[a-f0-9]{64}$/.test(row.packageDigest)
    && count(row.effects) && count(row.manualShaEdits) && codes(row.reasons) && codes(row.limitations);
}

export function trialExitCode(cases) {
  if(!Array.isArray(cases) || !cases.length) return 2;
  let unknown=false;
  for(const row of cases) {
    if(!complete(row)) {unknown=true; continue;}
    if(row.manualShaEdits || row.actual!==row.expected && row.actual!=="UNKNOWN") return 1;
    if(row.limitations.length || row.actual!==row.expected || row.actual==="UNKNOWN"&&!row.reasons.length) unknown=true;
  }
  return unknown?2:0;
}

const key=row=>row.client+"/"+row.scenario;
const reference=new Map(requiredCases.map(row=>[key(row),row]));
const validTarget=row=>row && code(row.client) && code(row.scenario) &&
  ["local","simulation","real"].includes(row.environment);

export function qualificationExitCode(cases,required,packageDigest) {
  if(typeof packageDigest!=="string" || !/^[a-f0-9]{64}$/.test(packageDigest)) return 1;
  if(!Array.isArray(required) || !required.length || !Array.isArray(cases)) return 2;
  const targets=new Map();
  for(const row of required) {
    if(!validTarget(row) || targets.has(key(row))) return 1;
    targets.set(key(row),row.environment);
  }
  const seen=new Set();
  let missing=false;
  for(const row of cases) {
    if(row?.packageDigest!=null && row.packageDigest!==packageDigest || row?.manualShaEdits) return 1;
    if(!validTarget(row) || !complete(row)) {missing=true;continue;}
    const id=key(row);
    if(!targets.has(id) || seen.has(id)) return 1;
    seen.add(id);
    if(targets.get(id)!==row.environment) {missing=true;continue;}
    const {expected="READY",reason,effects,minEffects,actorRole,policy,exactReasons}=reference.get(id)??{};
    if(actorRole && actorRole!==row.actorRole || policy && policy!==row.policy) return 1;
    if(effects!==undefined && (row.effects>effects || row.actual===expected && row.effects!==effects)) return 1;
    if(minEffects!==undefined && row.actual===expected && row.effects<minEffects) return 1;
    if(row.expected!==expected || row.actual!==expected && row.actual!=="UNKNOWN") return 1;
    if(row.limitations.length || row.actual!==expected || reason && !row.reasons.length) missing=true;
    else if(reason && !row.reasons.includes(reason)) return 1;
    else if(exactReasons && row.reasons.length!==(reason?1:0)) return 1;
  }
  return missing || seen.size!==targets.size?2:0;
}

function unavailable(reason) {
  return caseResult({},{scenario:"qualification",client:"runner",actorRole:"none",policy:"read",
    expected:"READY",actual:"UNKNOWN",reasons:[reason],limitations:[reason]});
}

async function run(name,path) {
  if(!Object.hasOwn(scenarios,name) || !path || !isAbsolute(path)) return [unavailable("TRIAL_MODULE_REQUIRED")];
  try {
    const execute=await scenarios[name]();
    const {createTrial}=await import(pathToFileURL(path));
    const trial=await createTrial(name);
    const result=await execute(trial);
    const cases=Array.isArray(result)?result:result?.cases;
    if(!Array.isArray(cases) || !cases.length) return [unavailable("NO_CASES")];
    return cases.map(row=>complete(row)?caseResult(row,row):unavailable("INVALID_CASE"));
  } catch {
    return [unavailable("TRIAL_UNAVAILABLE")];
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  // Сценарий импортирует общий контракт из этого же модуля. Завершаем
  // загрузку экспортов до ожидания результата динамического импорта.
  process.exitCode=2;
  run(...process.argv.slice(2)).then(cases=>{
    process.exitCode=trialExitCode(cases);
    console.log(JSON.stringify({cases}));
  });
}
