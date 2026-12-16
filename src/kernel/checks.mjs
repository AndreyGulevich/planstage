import {execFileSync} from "node:child_process";
import {posix} from "node:path";
import {read,fingerprint} from "../storage/transactions.mjs";
import {pathParts} from "../config/roots.mjs";
import {scopeIds,own,text,hash} from "./decision/common.mjs";
import {digest,failure} from "./hash.mjs";

export const checkTypes=Object.freeze(["unit","integration","e2e","lint","typecheck","build","contract",
  "documentation","visual","performance","security","accessibility","manual","agent","external","custom"]);
const tests=new Set(checkTypes.slice(0,3));
const specialized=new Set(["visual","performance","security","accessibility"]);
const witnesses=new Set(["manual","agent","external","custom"]);
const modes=["focused","affected","stage","full","final"];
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
  if(!analyzers.length) unknown.push("analyzers");
  if(analyzers.includes("coverage")&&!input.coverage) unknown.push("coverage");
  if(analyzers.includes("workspace")&&!Array.isArray(input.packages)) unknown.push("workspace");
  const usesPaths=analyzers.some(name=>["paths","typescript","dependencies","workspace","coverage"].includes(name));
  if(usesPaths&&!Array.isArray(input.paths)&&!analyzers.includes("git")) unknown.push("paths");
  const maps=[];
  const externalInputs=[];
  for(const name of analyzers) {
    try {
      if(name==="git") for(const path of gitPaths(root,input.base)) paths.add(path);
      else if(name==="typescript") maps.push(await imports(root,input.files));
      else if(name==="dependencies") {
        if(!input.dependencies) throw Error();
        maps.push(input.dependencies);
      } else if(name==="external") {
        const report=await input.external({paths:[...paths]});
        if(report.complete!==true || !hash(report.inputDigest)) unknown.push(name);
        externalInputs.push(report.inputDigest);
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
      if(Array.isArray(dependencies) && !paths.has(consumer) && dependencies.some(path=>paths.has(path))) {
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
  const dependencies={};
  for(const map of maps) for(const [name,deps] of Object.entries(map)) {
    if(!Array.isArray(deps)||!deps.every(text)) {unknown.push("dependencies");continue;}
    Object.defineProperty(dependencies,name,{value:[...new Set([...(own(dependencies,name)??[]),...deps])].sort(),
      enumerable:true,configurable:true});
  }
  const {root:ignored,external,...settings}=input;
  const snapshot={paths:[...paths].sort(),checks:[...checks].sort(),details,dependencies,
    settingsDigest:digest({settings,externalInputs}),unknown:[...new Set(unknown)]};
  return {...snapshot,complete:!unknown.length,inputDigest:digest(snapshot)};
}

/** @param {Pick<import("./types.js").CoreChange,"mode"|"focus"|"unit"|"selectionMode">} input */
export function verificationScope({mode,focus,unit,selectionMode}) {
  const explain=mode==="plan";
  if(!explain && selectionMode!==undefined) throw Error("CHECK_POLICY");
  if(focus!==undefined && unit!==undefined && focus!==unit) throw Error("CHECK_FOCUS");
  const target=focus===undefined?unit:focus;
  const requested=explain?selectionMode:mode;
  const selection=requested===undefined?(target===undefined?"final":"focused"):requested;
  if(!modes.includes(selection)) throw Error("CHECK_POLICY");
  return {mode:selection,focus:target,explain};
}

/** @param {{plan?:object, checks?:object[], rules?:object[], policy?:string, analysis?:object} &
 * Pick<import("./types.js").CoreChange,"mode"|"focus"|"selectionMode">} input */
export function planChecks({plan,checks=[],rules=[],mode="full",policy="explicit",focus,analysis,selectionMode}) {
  if(mode==="plan") {
    try {mode=verificationScope({mode,focus,selectionMode}).mode;}
    catch {return failure("CHECK_POLICY");}
  }
  if(!modes.includes(mode)||!["strict","adaptive","explicit"].includes(policy) || !Array.isArray(checks) ||
     !Array.isArray(rules)) return failure("CHECK_POLICY");
  const bounded=mode==="stage"||mode==="focused";
  if(!bounded && focus!==undefined) return failure("CHECK_FOCUS");
  if(bounded && (!text(focus)||plan&&!plan.units.some(u=>u.id===focus&&!u.retired&&(mode!=="stage"||u.kind==="stage"))))
    return failure("CHECK_FOCUS");
  const affected=new Set(Array.isArray(analysis?.checks)?analysis.checks:[]);
  const mandatory=new Set(plan?.requirements?.filter(d=>d.operation==="REMOVED").map(d=>d.absenceCheck));
  const rows=new Map();
  const ids=bounded?scopeIds(plan,focus):null;
  for(const [list,explicit] of [[checks,true],[rules,false]]) for(const row of list) {
    if(!checkTypes.includes(row?.type)||!text(row.id)||row.unit!=null&&plan&&!plan.units.some(u=>u.id===row.unit)||
      row.required!=null&&typeof row.required!=="boolean" ||
      ["files","resources","scenarios"].some(k=>row[k]!=null&&(!Array.isArray(row[k])||!row[k].every(text))))
      return failure("INVALID_CHECK");
    const required=policy==="strict" || row.required===true || (explicit && row.required!==false) ||
      mandatory.has(row.id) || (policy==="adaptive" && affected.has(row.id));
    const prev=rows.get(row.id);
    if(prev && ["type","unit","command","environment","files","inputs"].some(k=>digest(prev[k]??null)!==digest(row[k]??null)))
      return failure("CHECK_CONFLICT");
    const combined={...prev,...row,required:required||Boolean(prev?.required),
      reason:explicit?"explicit":prev?.reason??(affected.has(row.id)?"affected":"policy")};
    if(prev) {
      for(const field of ["resources","scenarios"]) combined[field]=[...new Set([...(prev[field]??[]),...(row[field]??[])])];
      combined.fresh=Boolean(prev.fresh||row.fresh);
    }
    rows.set(row.id,combined);
  }
  const needsAnalysis=policy!=="explicit" || mode==="affected";
  const incomplete=needsAnalysis && (analysis?.complete!==true || !Array.isArray(analysis.checks) || analysis.unknown?.length) ||
    policy!=="explicit" && !hash(analysis?.inputDigest) ||
    [...affected,...mandatory].some(id=>!rows.has(id));
  const selected=[],excluded=[];
  for(const row of rows.values()) {
    const {id,unit,required}=row;
    if(bounded && unit && !ids.has(unit)) excluded.push({id,unit,required,reason:"outside_focus"});
    else if(mode==="affected" && !required && !affected.has(id))
      excluded.push({id,unit,required,reason:incomplete?"coverage_unknown":"unaffected"});
    else if(mode!=="full" && !required && row.reason==="policy") excluded.push({id,unit,required,reason:"optional"});
    else selected.push(row);
  }
  const result=incomplete?failure("COVERAGE_UNKNOWN","UNKNOWN"):ok();
  return {...result,mode,focus,selected,excluded,analysis};
}

function verified(check,report) {
  if(!report || report.passed!==true || report.revoked || report.complete===false ||
    typeof report.observed!=="string" || !report.observed.trim()) return false;
  if(tests.has(check.type) && !(Number.isSafeInteger(report.selected) && report.selected>0 &&
      report.executed===report.selected && report.skipped===0 && report.failed===0)) return false;
  if(specialized.has(check.type) && !text(report.artifact)) return false;
  if(witnesses.has(check.type) && ![report.performer,report.limitations,report.artifact].every(text)) return false;
  const {scenarios=[]}=report;
  return Array.isArray(scenarios) && scenarios.every(text) && (check.scenarios??[]).every(id=>scenarios.includes(id));
}
export function checkInputs(input,check) {
  const runner=own(input.runners,check.id);
  const area=scopeIds(input.plan,check.unit);
  const paths=new Set([...(runner?.files??[]),...(check.files??[]),...(input.analysis?.paths??[])]);
  for(const item of input.plan?.units??[]) if(area.has(item.id)&&!item.retired)
    for(const name of item.paths??[]) paths.add(name);
  for(const name of paths) for(const dependency of own(input.analysis?.dependencies,name)??[]) paths.add(dependency);
  const files=[...paths].sort(),missing=[],sources=[];
  if(!files.length&&!text(runner?.noFilesReason)) missing.push("files");
  if(!text(runner?.version)) missing.push("runner.version");
  if(input.exactBuild&&!text(input.inputs?.build)) missing.push("build");
  if(input.analysis?.complete===false) missing.push("analysis");
  for(const path of files) {
    let value;
    try {value=fingerprint(input.root,path);} catch {value=null;}
    if(!value) missing.push(path);
    else sources.push([path,value]);
  }
  if(missing.length) return {complete:false,files,missing};
  return {complete:true,files,missing,digest:digest({check,version:runner.version,environment:runner.environment,
    noFilesReason:runner.noFilesReason,inputs:input.inputs,platform:[process.platform,process.arch,process.version],
    sources,analysis:input.analysis?.inputDigest,scope:input.focus,mode:input.mode??"full",policy:input.policy})};
}
const provenance=(check,input)=>checkInputs(input,check).digest??null;

function reusable(record,key,runner,check) {
  return key && record && record.key===key && !record.revoked && !runner.revoked && Number.isSafeInteger(record.at) &&
    Date.now()>=record.at && Date.now()-record.at<Math.min(runner.ttl??Infinity,check.ttl??Infinity) &&
    record.integrity===digest([key,record.report,record.at]);
}

// Обработчики передаются доверенной стороной по ID. Из документа не исполняется строка команды.
export async function runChecks(input) {
  const plan=planChecks(input);
  if(plan.status!=="READY" || input.explain || input.mode==="plan") return plan;
  const snapshot=new Map(plan.selected.map(check=>[check.id,{check,key:provenance(check,input)}]));
  const run=async check=>{
    const row={id:check.id,type:check.type,required:check.required};
    const runner=Object.hasOwn(input.runners??{},check.id)?input.runners[check.id]:undefined;
    if(typeof runner?.run!=="function") return {...row,status:"UNKNOWN",code:"RUNNER_MISSING"};
    try {
      const {key}=snapshot.get(check.id);
      if(key!==provenance(check,input)) return {...row,status:"UNKNOWN",code:"INPUT_CHANGED"};
      const old=input.prior?.find(r=>r.id===check.id && r.key===key);
      if(runner.revoked) return {...row,status:"BLOCKED",code:"RUNNER_REVOKED"};
      if(reusable(old,key,runner,check) && old.status==="READY" && !runner.fresh && !check.fresh &&
        verified(check,old.report)) return {...old,reused:true};
      const value=await runner.run({id:check.id,unit:check.unit,scenarios:check.scenarios??[],mode:plan.mode,focus:input.focus,inputs:input.inputs});
      if(key!==provenance(check,input)) return {...row,status:"UNKNOWN",code:"INPUT_CHANGED"};
      const {observed,selected,executed,failed,skipped,passed,scenarios,complete,revoked,artifact,limitations,performer}=value;
      const report={observed,selected,executed,failed,skipped,passed,scenarios,complete,revoked,artifact,limitations,performer};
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
  // Поздний обработчик может изменить вход уже проверенного задания.
  // В таком случае даже предыдущий успешный отчёт нельзя сохранить для повтора.
  for(const [index,{id,type,required}] of results.entries()) {
    const {check,key}=snapshot.get(id);
    if(key!==provenance(check,input)) results[index]={id,type,required,status:"UNKNOWN",code:"INPUT_CHANGED"};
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
    return {id:row.id,required:row.required,key:runner?provenance(row,input):null};
  });
  return {view,keys,digest:digest({mode:view.mode,focus:view.focus,status:view.status,keys})};
}

export function checkCoverage(input,results) {
  const {view,keys}=checkSnapshot(input);
  if(view.status!=="READY") return view;
  const passed=[],reasons=[];
  for(const {id,key,required} of keys) {
    const record=results?.find(r=>r.id===id);
    const runner=own(input.runners,id);
    const check=view.selected.find(c=>c.id===id);
    if(!reusable(record,key,runner,check)) {
      if(required) reasons.push({status:"UNKNOWN",code:"CHECK_NOT_CURRENT",message:id,target:id});
    } else if(record.status!=="READY"||!verified(check,record.report)) {
      if(required) reasons.push({status:"BLOCKED",code:"CHECK_FAILED",message:id,target:id});
    } else passed.push(id);
  }
  return {...ok(),passed,reasons,status:reasons.some(r=>r.status==="BLOCKED")?"BLOCKED":reasons.length?"UNKNOWN":"READY"};
}
