import {execFileSync} from "node:child_process";
import {createRequire} from "node:module";
import {readdirSync} from "node:fs";
import {relative,resolve,sep,isAbsolute} from "node:path";
import {read,fingerprint} from "../storage/transactions.mjs";
import {pathParts,safe} from "../config/roots.mjs";
import {scopeIds,own,text,hash,sameScope,fresh} from "./decision/common.mjs";
import {digest,failure,sha256} from "./hash.mjs";

export const checkTypes=Object.freeze(["unit","integration","e2e","lint","typecheck","build","contract",
  "documentation","visual","performance","security","accessibility","manual","agent","external","custom"]);
const tests=new Set(checkTypes.slice(0,3));
const specialized=new Set(["visual","performance","security","accessibility"]);
const witnesses=new Set(["manual","agent","external","custom"]);
const modes=["focused","affected","stage","full","final"];
const ok=()=>({version:1,status:"READY",reasons:[]});

const validTtl=ttl=>ttl===undefined || Number.isSafeInteger(ttl)&&ttl>=0;

function matches(glob,path) {
  const pattern=glob.split("**").map(chunk=>chunk.split("*").map(piece=>
    piece.replace(/[.*+?^$|(){}[\]\\]/g,"\\$&")).join("[^/]*")).join(".*");
  return new RegExp("^"+pattern+"$").test(path);
}

function gitChanges(root,base) {
  if(typeof base!=="string" || !/^[a-z0-9][a-z0-9/_.-]*$/i.test(base)) throw Error("GIT_BASE");
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("GIT_")));
  const git=(...args)=>execFileSync("git",args,{cwd:root,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).split("\0").filter(Boolean);
  // Разрешаем изменяемый HEAD один раз для дерева и индекса.
  const revision=git("rev-parse","--verify",base+"^{object}")[0].trim();
  const diff=git("diff","--relative","--name-status","--no-renames","-z",revision,"--");
  const paths=[],deleted=[];
  for(let i=0;i<diff.length;i+=2) {
    const path=diff[i+1];
    paths.push(path);
    if(diff[i]==="D" && read(root,path)===null) deleted.push(path);
  }
  return {git,revision,paths,deleted};
}

function gitPaths(root,base) {
  const {git,revision,paths,deleted}=gitChanges(root,base);
  return {paths:paths.concat(git("diff","--relative","--cached","--name-only","--no-renames","-z",revision,"--"),
    git("ls-files","--others","--exclude-standard","-z","--")),revision,deleted};
}

// preProcessFile пропускает import(name) и require(name). Без точного
// имени не можем подтвердить полноту обратных зависимостей.
function moduleNames(ts,tree,info) {
  const names=new Set(info.importedFiles.map(item=>item.fileName));
  function visit(node) {
    if(ts.isCallExpression(node)) {
      const callee=node.expression;
      const load=callee.kind===ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(callee)&&callee.text==="require" ||
        ts.isPropertyAccessExpression(callee)&&["module.require","require.resolve"].includes(callee.getText(tree));
      if(load) {
        const [name]=node.arguments;
        if(!name||!ts.isStringLiteralLike(name)) throw Error("UNRESOLVED_IMPORT");
        names.add(name.text);
      }
    }
    ts.forEachChild(node,visit);
  }
  visit(tree);
  return names;
}

function sourceEntries(root,path,extensions) {
  const entries=readdirSync(path==="."?root:safe(root,path),{withFileTypes:true});
  return {
    files:entries.filter(e=>(e.isFile()||e.isSymbolicLink()) &&
      (!extensions||extensions.some(ext=>e.name.endsWith(ext)))).map(e=>e.name).sort(),
    directories:entries.filter(e=>e.isDirectory()||e.isSymbolicLink()).map(e=>e.name).sort()
  };
}

const require=createRequire(import.meta.url);
function typescriptProject(root) {
  const ts=require("typescript");
  const directory=resolve(root);
  const local=file=>{
    const name=relative(directory,file);
    if(!name||name===".."||name.startsWith(".."+sep)||isAbsolute(name)) return;
    return name.split(sep).join("/");
  };
  // TypeScript ищет package.json и за границей проекта. Читаем только через
  // защищённый корень, фиксируя в том числе отсутствие конфигурации.
  const inputs=new Map();
  const load=file=>{
    const path=local(file);
    if(!path) return;
    const source=read(root,path);
    inputs.set(path,source===null?null:sha256(source));
    return source??undefined;
  };
  const host={
    useCaseSensitiveFileNames:true,
    // Охват include определяется проектом, а не переданной выборкой.
    readDirectory:(path,extensions,excludes,includes,depth)=>ts.matchFiles(path,extensions,excludes,includes,
      true,directory,depth,dir=>{
        const path=resolve(dir)===directory?".":local(dir);
        return sourceEntries(root,path,extensions);
      },dir=>dir),
    readFile:load,
    fileExists(file) {
      const path=local(file);
      if(!path) return false;
      const key=fingerprint(root,path);
      inputs.set(path,key);
      return key!==null;
    }
  };
  const config=resolve(directory,"tsconfig.json");
  let options={},included=[];
  if(host.fileExists(config)) {
    const parsed=ts.readConfigFile(config,load);
    if(parsed.error) throw Error("INVALID_CONFIG");
    const settings=ts.parseJsonConfigFileContent(parsed.config,host,directory,{},config);
    if(settings.errors.length || settings.projectReferences?.length) throw Error("INCOMPLETE_CONFIG");
    included=settings.fileNames.map(local).sort();
    options=settings.options;
  }
  return {ts,local,directory,inputs,load,host,options,included};
}

function imports(root,files) {
  if(!Array.isArray(files)||!files.length) throw Error("SOURCE_MISSING");
  const {ts,local,directory,inputs,load,host,options,included}=typescriptProject(root);
  if(!included.every(file=>files.includes(file))) throw Error("INCOMPLETE_CONFIG");
  const dependencies=Object.create(null);
  for(const name of files) {
    pathParts(name);
    const file=resolve(directory,name);
    const source=load(file);
    if(source===undefined) throw Error("SOURCE_MISSING");
    const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest);
    if(tree.parseDiagnostics.length) throw Error("INVALID_SOURCE");
    const info=ts.preProcessFile(source,true,true);
    if(info.typeReferenceDirectives.length) throw Error("UNRESOLVED_REFERENCE");
    const targets=info.referencedFiles.map(item=>local(resolve(file,"..",item.fileName)));
    for(const name of moduleNames(ts,tree,info)) {
      const {resolvedModule}=ts.resolveModuleName(name,file,options,host);
      if(!resolvedModule) throw Error("UNRESOLVED_IMPORT");
      targets.push(local(resolvedModule.resolvedFileName));
    }
    if(!targets.every(target=>files.includes(target))) throw Error("UNRESOLVED_IMPORT");
    dependencies[name]=targets;
  }
  return {dependencies,inputs:[...inputs],included,version:ts.version};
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
  let typescript,git;
  for(const name of analyzers) {
    try {
      if(name==="git") {
        const changes=gitPaths(root,input.base);
        git={base:input.base,revision:changes.revision,deleted:changes.deleted,paths:digest(changes.paths)};
        for(const path of changes.paths) paths.add(path);
      } else if(name==="typescript") {
        const {dependencies,...settings}=imports(root,input.files);
        typescript=settings;
        maps.push(dependencies);
      } else if(name==="dependencies") {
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
  const snapshot={paths:[...paths].sort(),checks:[...checks].sort(),details,dependencies,...(typescript&&{typescript}),...(git&&{git}),
    settingsDigest:digest({settings,externalInputs}),unknown:[...new Set(unknown)]};
  return {...snapshot,complete:!unknown.length,inputDigest:digest(snapshot)};
}

/** @param {Pick<import("./types.js").VerificationScope,"mode"|"focus"|"unit"|"selectionMode">} input */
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
 * Pick<import("./types.js").VerificationScope,"mode"|"focus"|"selectionMode">} input */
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
      row.required!=null&&typeof row.required!=="boolean" || !validTtl(row.ttl) ||
      ["files","resources"].some(k=>row[k]!=null&&(!Array.isArray(row[k])||!row[k].every(text))) ||
      row.scenarios!=null&&(!Array.isArray(row.scenarios)||!row.scenarios.every(ref=>
        text(ref)||plan?.version===6&&text(ref?.delta)&&text(ref.scenario))))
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
      if(prev.ttl!==undefined) combined.ttl=Math.min(prev.ttl,row.ttl??Infinity);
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

export function verified(check,report) {
  if(!report || report.passed!==true || report.revoked || report.complete===false ||
    typeof report.observed!=="string" || !report.observed.trim()) return false;
  if(tests.has(check.type) && !(Number.isSafeInteger(report.selected) && report.selected>0 &&
      report.executed===report.selected && report.skipped===0 && report.failed===0)) return false;
  if(specialized.has(check.type) && !text(report.artifact)) return false;
  if(witnesses.has(check.type) && ![report.performer,report.limitations,report.artifact].every(text)) return false;
  const {scenarios=[]}=report;
  return Array.isArray(scenarios) && scenarios.every(text) && (check.scenarios??[]).every(id=>scenarios.includes(id));
}
// Проверяем локальные основания выбора даже при пустом наборе CHECK.
// Перечитываем файлы и состав каталогов без повторного вызова адаптеров.
export function analysisCurrent(root,analysis) {
  try {
    const {typescript,git}=analysis??{};
    for(const [path,key] of typescript?.inputs??[]) if(fingerprint(root,path)!==key) return false;
    if(typescript && digest(typescriptProject(root).included)!==digest(typescript.included)) return false;
    if(git) {
      const current=gitPaths(root,git.base);
      if(git.revision!==current.revision||digest(git.deleted)!==digest(current.deleted)||
        git.paths!==digest(current.paths)) return false;
    }
    return true;
  } catch {return false;}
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
  if(input.analysis?.complete===false||!analysisCurrent(input.root,input.analysis)) missing.push("analysis");
  const git=input.analysis?.git;
  for(const path of files) {
    try {
      const value=fingerprint(input.root,path);
      if(Array.isArray(git?.deleted)&&git.deleted.includes(path)) {
        if(value===null && read(input.root,path)===null) sources.push([path,{absent:true,revision:git.revision}]);
        else missing.push(path);
      } else if(value) sources.push([path,value]);
      else missing.push(path);
    } catch {missing.push(path);}
  }
  if(missing.length) return {complete:false,files,missing};
  const {project,id:plan,generation}=input.plan??{};
  const {id,source,kind,principal,server,project:actorProject,workspace}=input.actor??{};
  const subject={project,plan,generation,actor:{id,source,kind,principal,server,project:actorProject,workspace}};
  return {complete:true,files,missing,digest:digest({subject,check,version:runner.version,environment:runner.environment,
    noFilesReason:runner.noFilesReason,inputs:input.inputs,platform:[process.platform,process.arch,process.version],
    sources,analysis:input.analysis?.inputDigest,scope:input.focus,mode:input.mode??"full",policy:input.policy})};
}
const provenance=(check,input)=>checkInputs(input,check).digest??null;

function reusable(record,key,runner,check) {
  const age=Date.now()-record?.at;
  return key && record && record.key===key && !record.revoked && !runner.revoked && Number.isSafeInteger(record.at) &&
    validTtl(runner.ttl) && age>=0 && age<Math.min(runner.ttl??Infinity,check.ttl??Infinity) &&
    record.integrity===digest([key,record.report,record.at]);
}

// Один порядок использования ресурсов для старого клиента и наблюдений OpenSpec.
export async function scheduleChecks(selected,runners,run) {
  const pending=[...selected],results=[];
  while(pending.length) {
    const active=new Set(),batch=[];
    for(const check of [...pending]) {
      const resources=[...(check.resources??[]),...(own(runners,check.id)?.resources??[])];
      if(resources.some(name=>active.has(name))) continue;
      for(const name of resources) active.add(name);
      batch.push(check);
      pending.splice(pending.indexOf(check),1);
    }
    results.push(...await Promise.all(batch.map(run)));
  }
  return results;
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
      const value=await runner.run({id:check.id,key,project:input.plan?.project,operationId:input.operationId,
        actor:input.actor?.id,unit:check.unit,scenarios:check.scenarios??[],mode:plan.mode,focus:input.focus,inputs:input.inputs});
      if(key!==provenance(check,input)) return {...row,status:"UNKNOWN",code:"INPUT_CHANGED"};
      const {observed,selected,executed,failed,skipped,passed,scenarios,complete,revoked,artifact,limitations,performer}=value;
      const report={observed,selected,executed,failed,skipped,passed,scenarios,complete,revoked,artifact,limitations,performer};
      const at=Date.now(),valid=verified(check,report);
      return {...row,key,at,report,status:valid?"READY":"BLOCKED",integrity:digest([key,report,at])};
    } catch {return {...row,status:"UNKNOWN",code:"CHECK_UNAVAILABLE"};}
  };
  const results=await scheduleChecks(plan.selected,input.runners,run);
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

const areas=["completeness","correctness","architecture","scenarios","regressions","scope","documentation"];
const behavioral=new Set(["correctness","scenarios","regressions"]);
const behaviorSources=new Set(["test","manual","ci","agent","external"]);
const structureSources=new Set([...behaviorSources,"schema","review"]);

function supports(f,expected) {
  if(!areas.includes(f?.area) || !sameScope(f.subject,expected?.subject) ||
    !text(f.subject.id) || !["plan","task","stage","group","requirement"].includes(f.subject.kind) ||
    !hash(f.revision) || f.revision!==expected.revision || !hash(f.result) || f.result!==expected.result ||
    f.authorized!==true || f.revoked!==false || f.stale || f.unavailable || f.superseded ||
    f.expiresAt!=null && !fresh(f,expected.now) || f.source==="agent" && f.reportVerified!==true ||
    ![f.location,f.reason,f.recommendation].every(text) || !Array.isArray(f.gaps) || f.gaps.length ||
    !["info","low","medium","high","critical"].includes(f.severity)) return false;
  const behavior=f.kind==="behavior" && behaviorSources.has(f.source);
  const structure=f.kind==="structure" && structureSources.has(f.source);
  if(!behavior&&!structure || behavioral.has(f.area)&&!behavior) return false;
  if(f.status==="NOT_APPLICABLE") return !behavioral.has(f.area);
  return f.status==="VERIFIED" && text(f.observed);
}

/**
 * @param {object[]} findings
 * @param {{subject: import("./types.js").CoreAcceptanceSubject, revision:string,
 *   result:string, now?:string, required?:{requirement:string, behavior:"absent"|"preserved", scenario:string, checks:string[]}[]}} [expected]
 * @returns {import("./types.js").CoreResult & {missing:string[], defects:object[], findings:object[]}}
 */
export function verifyImplementation(findings,expected) {
  if(!Array.isArray(findings)) findings=[];
  const verified=findings.filter(f=>supports(f,expected));
  const missing=areas.filter(area=>!verified.some(f=>f.area===area));
  const required=expected?.required??[];
  if(!Array.isArray(required)) missing.push("requirements");
  else for(const row of required) {
    const matches=verified.filter(f=>f.requirement===row?.requirement && f.scenario===row?.scenario);
    if(!text(row?.requirement)||!text(row.scenario)||!["absent","preserved"].includes(row.behavior) ||
      !Array.isArray(row.checks)||!row.checks.every(text)||!matches.length ||
      !matches.every(f=>f.area==="scenarios" && f.status==="VERIFIED" &&
        f.behavior===row.behavior && row.checks.includes(f.check))) missing.push(row?.requirement??"requirements");
  }
  const defects=findings.filter(f=>f?.status==="FAILED");
  const incomplete=missing.length || verified.length!==findings.length;
  return {...(defects.length?failure("IMPLEMENTATION_FAILED"):incomplete?failure("NOT_VERIFIED","UNKNOWN"):ok()),
    missing,defects,findings};
}

export function checkSnapshot(input) {
  const view=planChecks(input);
  const keys=(view.selected??[]).map(row=>{
    const runner=input.runners?.[row.id];
    return {id:row.id,required:row.required,key:runner?provenance(row,input):null};
  });
  return {view,keys,digest:digest({mode:view.mode,focus:view.focus,status:view.status,keys,analysis:input.analysis?.inputDigest})};
}

export function checkCoverage(input,results) {
  const {view,keys}=checkSnapshot(input);
  if(view.status!=="READY") return view;
  const passed=[],reasons=[];
  let validUntil=Infinity;
  for(const {id,key,required} of keys) {
    const record=results?.find(r=>r.id===id);
    const runner=own(input.runners,id);
    const check=view.selected.find(c=>c.id===id);
    if(!reusable(record,key,runner,check)) {
      if(required) reasons.push({status:"UNKNOWN",code:"CHECK_NOT_CURRENT",message:id,target:id});
    } else if(record.status!=="READY"||!verified(check,record.report)) {
      if(required) reasons.push({status:"BLOCKED",code:"CHECK_FAILED",message:id,target:id});
    } else {
      passed.push(id);
      if(required) validUntil=Math.min(validUntil,record.at+Math.min(runner.ttl??Infinity,check.ttl??Infinity));
    }
  }
  return {...ok(),passed,reasons,...(Number.isFinite(validUntil)&&{validUntil}),status:reasons.some(r=>r.status==="BLOCKED")?"BLOCKED":reasons.length?"UNKNOWN":"READY"};
}
