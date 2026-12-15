import {execFileSync} from "node:child_process";
import {posix} from "node:path";
import {read,fingerprint} from "../storage/transactions.mjs";
import {pathParts} from "../config/roots.mjs";
import {digest,failure} from "./hash.mjs";

export const checkTypes=Object.freeze(["unit","integration","e2e","lint","typecheck","build","contract",
  "documentation","visual","performance","security","accessibility","manual","agent","external","custom"]);
const tests=new Set(checkTypes.slice(0,3));
const modes=["plan","focused","affected","stage","full","final"];
const ok=()=>({version:1,status:"READY",reasons:[]});

function matches(glob,path) {
  const pattern=glob.split("**").map(chunk=>chunk.split("*").map(piece=>
    piece.replace(/[.*+?^$|(){}[\]\\]/g,"\\$&")).join("[^/]*")).join(".*");
  return new RegExp("^"+pattern+"$").test(path);
}

function gitPaths(root,base) {
  if(typeof base!=="string" || !/^[a-z0-9][a-z0-9/_.-]*$/i.test(base)) throw Error("GIT_BASE");
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("GIT_")));
  const git=(...args)=>execFileSync("git",args,{cwd:root,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).split("\0").filter(Boolean);
  return [...git("diff","--name-only","--no-renames","-z",base,"--"),
    ...git("diff","--cached","--name-only","--no-renames","-z",base,"--"),
    ...git("ls-files","--others","--exclude-standard","-z","--")];
}

async function imports(root,files) {
  const ts=await import("typescript");
  const result={};
  for(const name of files) {
    const source=read(root,name);
    if(source===null) throw Error("SOURCE_MISSING");
    result[name]=[];
    for(const item of ts.preProcessFile(source,true,true).importedFiles) {
      if(!item.fileName.startsWith(".")) continue;
      const base=posix.join(posix.dirname(name),item.fileName).replace(/\.[mc]?js$/,"");
      const target=["",".ts",".tsx",".mts",".js","/index.ts"].map(ext=>base+ext).find(file=>files.includes(file));
      if(!target) throw Error("UNRESOLVED_IMPORT");
      result[name].push(target);
    }
  }
  return result;
}

export async function analyze(input) {
  const {root,analyzers=["paths"],rules=[]}=input;
  const paths=new Set([...(input.paths??[]),...(input.renames??[]).flat()]);
  const checks=new Set(),details=[],unknown=[];
  const add=(name,ids,reason)=>{
    if(!Array.isArray(ids) || !ids.every(id=>typeof id==="string")) throw Error("INVALID_ANALYSIS");
    for(const id of ids) checks.add(id);
    details.push({name,reason,checks:ids});
  };
  const maps=[];
  for(const name of analyzers) {
    try {
      if(name==="git") for(const path of gitPaths(root,input.base)) paths.add(path);
      else if(name==="typescript") maps.push(await imports(root,input.files));
      else if(name==="dependencies") {
        if(!input.dependencies) throw Error();
        maps.push(input.dependencies);
      } else if(name==="external") {
        const report=await input.external({paths:[...paths]});
        if(report.complete!==true) unknown.push(name);
        add(name,report.checks,report.reason);
      } else if(name==="requirements") {
        if(!input.requirements) throw Error();
        for(const row of input.requirements) add(name,row.checks,row.id);
      } else if(!["paths","workspace","coverage"].includes(name)) unknown.push(name);
    } catch {unknown.push(name);}
  }
  let changed=true;
  while(changed) {
    changed=false;
    for(const map of maps) for(const [consumer,dependencies] of Object.entries(map)) {
      if(!paths.has(consumer) && dependencies.some(path=>paths.has(path))) {
        paths.add(consumer);
        changed=true;
      }
    }
  }
  for(const path of paths) {
    pathParts(path);
    for(const rule of rules) if(matches(rule.glob,path)) add("paths",rule.checks,path);
    if(analyzers.includes("workspace")) {
      if(!input.packages) unknown.push("workspace");
      for(const pkg of input.packages??[]) if(path===pkg.root||path.startsWith(pkg.root+"/")) add("workspace",pkg.checks,path);
    }
    if(analyzers.includes("coverage")) {
      if(!input.coverage?.[path]) unknown.push("coverage");
      else add("coverage",input.coverage[path],path);
    }
  }
  const snapshot={paths:[...paths].sort(),checks:[...checks].sort(),details,unknown:[...new Set(unknown)]};
  return {...snapshot,complete:!unknown.length,inputDigest:digest(snapshot)};
}

export function planChecks({checks=[],rules=[],mode="full",policy="explicit",focus,analysis}) {
  if(!modes.includes(mode)||!["strict","adaptive","explicit"].includes(policy)) return failure("CHECK_POLICY");
  const selected=new Map();
  const affected=new Set(analysis?.checks??[]);
  const include=(row,explicit)=>{
    if(!checkTypes.includes(row.type)||!row.id) return failure("INVALID_CHECK");
    const required=policy==="strict" || row.required===true || (explicit && row.required!==false) ||
      (policy==="adaptive" && affected.has(row.id));
    if((mode==="stage"||mode==="focused") && row.unit && row.unit!==focus) return;
    if(mode==="affected" && !affected.has(row.id) && !required) return;
    if(!explicit && !required && !affected.has(row.id)) return;
    const prev=selected.get(row.id);
    if(prev && (prev.type!==row.type || prev.unit!==row.unit)) return failure("CHECK_CONFLICT");
    selected.set(row.id,{...prev,...row,required:required||Boolean(prev?.required),
      reason:explicit?"explicit":affected.has(row.id)?"affected":"policy"});
  };
  for(const row of checks) {const error=include(row,true);if(error) return error;}
  for(const row of rules) {const error=include(row,false);if(error) return error;}
  const incomplete=(policy!=="explicit" && analysis?.complete===false) ||
    [...affected].some(id=>!selected.has(id) && ![...checks,...rules].some(row=>row.id===id));
  const result=incomplete?failure("COVERAGE_UNKNOWN","UNKNOWN"):ok();
  return {...result,mode,selected:[...selected.values()],analysis};
}

function verified(check,report) {
  if(!report || report.passed!==true || report.revoked || report.complete===false ||
    typeof report.observed!=="string" || !report.observed.trim()) return false;
  if(tests.has(check.type) && !(Number.isSafeInteger(report.selected) && report.selected>0 &&
      report.executed===report.selected && !report.skipped && !report.failed)) return false;
  return (check.scenarios??[]).every(s=>report.scenarios?.includes(s));
}
function provenance(check,runner,input) {
  const files=[...new Set([...(runner.files??[]),...(check.files??[])])].sort();
  const sources=files.map(name=>[name,fingerprint(input.root,name)]);
  if(sources.some(([,hash])=>!hash)) return null;
  if(!runner.version||(!files.length&&!input.inputs)) return null;
  return digest({check,version:runner.version,environment:runner.environment,inputs:input.inputs,
    platform:[process.platform,process.arch,process.version],sources,analysis:input.analysis?.inputDigest,
    scope:input.focus,mode:input.mode??"full",policy:input.policy});
}

// Обработчики передаются доверенной стороной по ID. Из документа не исполняется строка команды.
export async function runChecks(input) {
  const plan=planChecks(input);
  if(plan.status!=="READY" || input.mode==="plan") return plan;
  const run=async check=>{
    const row={id:check.id,type:check.type,required:check.required};
    const runner=Object.hasOwn(input.runners??{},check.id)?input.runners[check.id]:undefined;
    if(typeof runner?.run!=="function") return {...row,status:"UNKNOWN",code:"RUNNER_MISSING"};
    try {
      const key=provenance(check,runner,input);
      const old=input.prior?.find(r=>r.id===check.id && r.key===key);
      if(key && old && old.status==="READY" && !runner.fresh && !check.fresh && !old.revoked &&
        old.integrity===digest([key,old.report,old.at]) && verified(check,old.report) &&
        Date.now()>=old.at && Date.now()-old.at<(runner.ttl??Infinity)) return {...old,reused:true};
      const value=await runner.run({id:check.id,unit:check.unit,scenarios:check.scenarios??[],mode:plan.mode,inputs:input.inputs});
      if(key!==provenance(check,runner,input)) return {...row,status:"UNKNOWN",code:"INPUT_CHANGED"};
      const {observed,selected,executed,failed,skipped,passed,scenarios,complete,revoked,artifact,limitations}=value;
      const report={observed,selected,executed,failed,skipped,passed,scenarios,complete,revoked,artifact,limitations};
      const at=Date.now(),valid=verified(check,report);
      return {...row,key,at,report,status:valid?"READY":"BLOCKED",integrity:digest([key,report,at])};
    } catch {return {...row,status:"UNKNOWN",code:"CHECK_UNAVAILABLE"};}
  };
  const pending=[...plan.selected],results=[];
  while(pending.length) {
    const active=new Set(),batch=[];
    for(const check of [...pending]) {
      const resources=[...(check.resources??[]),...(input.runners?.[check.id]?.resources??[])];
      if(resources.some(name=>active.has(name))) continue;
      for(const name of resources) active.add(name);
      batch.push(check);
      pending.splice(pending.indexOf(check),1);
    }
    results.push(...await Promise.all(batch.map(run)));
  }
  const failures=results.filter(row=>row.required && row.status!=="READY");
  return {...plan,results,status:failures.some(r=>r.status==="BLOCKED")?"BLOCKED":failures.length?"UNKNOWN":"READY",
    reasons:failures.map(r=>({code:r.code??"CHECK_FAILED",message:r.id}))};
}

export function verifyImplementation(findings) {
  const areas=["completeness","correctness","architecture","scenarios","regressions","scope","documentation"];
  const missing=areas.filter(area=>!findings.some(f=>f.area===area && f.reason &&
    (f.status==="NOT_APPLICABLE" || (f.status==="VERIFIED" && f.source))));
  const defects=findings.filter(f=>f.status==="FAILED");
  return {...(defects.length?failure("IMPLEMENTATION_FAILED"):missing.length?failure("NOT_VERIFIED","UNKNOWN"):ok()),
    missing,defects,findings};
}

export function checkSnapshot(input) {
  const view=planChecks(input);
  const keys=(view.selected??[]).map(row=>{
    const runner=input.runners?.[row.id];
    return {id:row.id,required:row.required,key:runner?provenance(row,runner,input):null};
  });
  return {view,keys,digest:digest(keys)};
}

export function checkCoverage(input,results) {
  const {view,keys}=checkSnapshot(input);
  if(view.status!=="READY") return view;
  for(const {id,key,required} of keys) {
    if(!required) continue;
    const record=results?.find(r=>r.id===id);
    const runner=input.runners?.[id];
    if(!record || !key || record.key!==key || record.revoked || record.at>Date.now() ||
        Date.now()-record.at>=(runner.ttl??Infinity) || record.integrity!==digest([key,record.report,record.at]))
      return failure("CHECK_NOT_CURRENT","UNKNOWN",id);
    if(record.status!=="READY"||!verified(view.selected.find(c=>c.id===id),record.report))
      return failure("CHECK_FAILED","BLOCKED",id);
  }
  return ok();
}
