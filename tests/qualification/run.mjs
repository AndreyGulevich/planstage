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
