import {pathParts} from "../config/roots.mjs";
import {validId} from "./document.mjs";
import {cycles} from "./planning/common.mjs";
import {checkTypes,planChecks} from "./checks.mjs";
import {digest} from "./hash.mjs";
import {acceptanceScope} from "./decision/common.mjs";
import {reviewTypes,supportsReview} from "./decision/review-action.mjs";

function need(ok,path,code="INVALID_SETTINGS") {
  if(!ok) throw Object.assign(Error(path),{code});
}
const record=v=>v!==null && typeof v==="object" && Object.getPrototypeOf(v)===Object.prototype;
const text=v=>typeof v==="string" && !!v.trim() && !v.includes("\0");
const flag=v=>typeof v==="boolean";
const count=v=>Number.isSafeInteger(v) && v>=0;
const positive=v=>count(v)&&v>0;
const path=v=>text(v)&&pathParts(v).length>0;
const one=(...values)=>v=>values.includes(v);
const list=(test,min=0,key=digest)=>(rows,p)=>{
  if(!Array.isArray(rows)||rows.length<min) return false;
  rows.forEach((v,i)=>need(test(v,p+"["+i+"]"),p+"["+i+"]"));
  return new Set(rows.map(v=>key(v))).size===rows.length;
};
const fields=(shape,required=[])=>(value,p)=>{
  if(!record(value)) return false;
  for(const name of required) need(Object.hasOwn(value,name),p+"."+name);
  for(const [name,v] of Object.entries(value)){
    const key=p+"."+name;
    need(Object.hasOwn(shape,name)&&shape[name](v,key),key);
  }
  return true;
};
const rows=(shape,required=[])=>list(fields(shape,["id",...required]),0,v=>v.id);
const ids=list(validId);
const dependency=one("done","delivered");
const kinds=one("task","stage","group");
const workType=one("feature","bugfix","research","refactoring","migration");
const limits=test=>fields({task:test,stage:test,group:test});
const hard=fields({mode:one("hard"),limit:count},["mode","limit"]);
const size=(v,p)=>fields({mode:one("off","warn","hard","custom"),limit:count},
  ["warn","hard"].includes(v?.mode)?["mode","limit"]:["mode"])(v,p);
const subject=fields({kind:validId,id:validId},["kind","id"]);
const source=one("user","agent","gitlab","github","external");
const vote={source,sources:list(source,1),independent:flag,quorum:positive};
const hasSources=v=>Boolean(v.source)!==Boolean(v.sources);
const reviewRule=(v,p)=>fields({...vote,required:flag,type:one(...reviewTypes),subject,
  actions:list(action=>supportsReview(v.type,action),1)})(v,p);
const rule=(v,p)=>reviewRule(v,p)&&(v.required===false||hasSources(v));
const group=(v,p)=>fields({minimum:positive,rules:list(rule,1)},["rules"])(v,p)&&(v.minimum??1)<=v.rules.length;
const review={plan:(v,p)=>reviewRule(v,p)&&(!v.required||hasSources(v)),rules:list(rule),groups:list(group)};
const scenario=fields({delta:validId,scenario:validId},["delta","scenario"]);
const checkShape={id:validId,type:one(...checkTypes),required:flag,unit:validId,files:list(path),resources:ids,
  scenarios:list((v,p)=>text(v)||scenario(v,p)),fresh:flag,ttl:count};
const checks=rows(checkShape,["type"]);
const requireList=list(one("implementation","checks","verification","planning","review","delivery","release","deployment"));
const requirements=fields({require:requireList});
const constraints=fields({allowedTypes:list(workType),execution:fields({size:limits(hard)}),
  checks:fields({rules:checks}),review:fields(review),acceptance:requirements,complete:requirements});
const route=["epic","stageTarget","epicMerge","integrationRequired"];
const delivery={strategy:one("none","plan","stage","group","incremental","manual"),
  provider:one("git","gitlab","github","manual","external"),server:text,target:text,epic:text,stageTarget:text,
  epicMerge:one("mr","git","none"),integrationRequired:flag,targets:rows({id:text,required:flag}),
  groups:list(list(validId,1),1),parts:list(validId,1),exactHead:flag,jobs:list(text),
  workflow:fields({requireSuccessfulCI:flag})};
const settings={
  execution:fields({dependency,size:limits(size)}),
  checks:fields({policy:one("explicit","adaptive","strict"),verifyImplementation:flag,exactBuild:flag}),
  review:fields({...review,mode:one("full","impact","manual"),minimum:list(subject),required:flag}),
  delivery:fields(delivery),
  acceptance:fields({mode:one("none","manual","automatic","independent","agent","external","combined"),
    require:requireList,scope:(v,p)=>one("plan","group","stage","task","requirement")(v)||subject(v,p),
    approvals:list((v,p)=>fields(vote)(v,p)&&hasSources(v),1)}),
  complete:fields({enabled:flag,require:requireList,verifyBeforeReceipt:flag})
};
const projectShape=fields({version:one(4),project:validId,language:one("ru","en"),trustedPolicy:text,
  extensions:fields({required:ids}),defaults:fields({type:workType,...settings}),constraints,
  coordination:fields({registry:one("local","shared"),exclusivity:one("task","stage","files"),
    limit:positive,leaseSeconds:positive},["registry"]),
  declarations:fields({checks:list(path),rules:list(path)})},["version","project"]);
const edge=fields({id:validId,condition:dependency},["id"]);
const preparation=fields({
  areas:list(fields({area:path},["area"]),0,v=>v.area),
  questions:rows({id:validId,section:text,method:text,criterion:text,before:ids,units:ids,checks:ids},["section","method","criterion"]),
  decisions:rows({id:validId,answers:ids,choice:text,reason:text,affects:list(subject),replaces:validId,
    basis:list((v,p)=>v?.section!==undefined?fields({section:text},["section"])(v,p):fields({project:validId,plan:validId,generation:positive,kind:validId,id:validId,revision:positive},
      ["project","plan","generation","kind","id","revision"])(v,p),1)},["choice","reason","basis"])
});
const graphShape={version:one(6),type:workType,settings:fields(settings),checks,preparation,noDeltaReason:text,
  units:rows({id:validId,kind:kinds,parent:validId,title:text,criterion:text,required:flag,paths:list(path),sourcePath:path,
    assignee:validId,priority:Number.isSafeInteger,dependsOn:list((v,p)=>validId(v)||edge(v,p),0,v=>v.id??v)},["kind","criterion"]),
  requirements:rows({id:validId,area:path,name:text,rule:validId,operation:one("ADDED","MODIFIED","REMOVED","RENAMED"),
    units:ids,checks:ids,absenceCheck:validId,toName:text},["area","operation","rule","name"])};

export function validateProjectConfig(project) {
  need(projectShape(project,"project"),"project");
}
export function validateStageGraph(graph,planId) {
  validateSavedGraph(graph);
  const {scope}=graph.settings.acceptance;
  // Идентификатор change известен только после привязки к проекту.
  if(record(scope) && !(scope.kind==="plan" && planId===undefined))
    need(acceptanceScope({...graph,id:planId},scope),"settings.acceptance.scope");
}

// Прежняя редакция может содержать ошибочную ссылку. Проверяем её цель
// после применения правок, сохраняя все структурные проверки до слияния.
export function validateSavedGraph(graph) {
  need(fields(graphShape,["version","type","settings","units"])(graph,"graph"),"graph");
  need(graph.settings.execution?.dependency && graph.settings.checks?.policy && graph.settings.delivery?.strategy &&
    graph.settings.acceptance?.mode,"graph.settings");
  validateModes(graph.settings);
  for(const u of graph.units) need(u.kind!=="task"||!u.title,"units.title");
  const edges=new Map(graph.units.map(u=>[u.id,[...(u.parent?[u.parent]:[]),...(u.dependsOn??[]).map(d=>d.id??d)]]));
  for(const refs of edges.values()) need(refs.every(id=>edges.has(id)),"units.dependsOn");
  need(!cycles(edges).length,"units.dependsOn","DEPENDENCY_CYCLE");
  for(const row of graph.checks??[]) need(!row.unit||edges.has(row.unit),"checks.unit");
  if(graph.settings.delivery.strategy==="none")
    for(const unit of graph.units) for(const dep of unit.dependsOn??[])
      need((dep.condition??graph.settings.execution.dependency)!=="delivered","units.dependsOn / settings.delivery.strategy");
}
function validateModes({delivery:d,acceptance:a}) {
  need((a.mode==="combined")===!!a.approvals,"settings.acceptance.approvals");
  validateDeliverySettings(d);
}
export function validateDeliverySettings(d) {
  need(fields(delivery,["strategy"])(d,"settings.delivery"),"settings.delivery");
  if(d.strategy==="none") return need(Object.keys(d).length===1,"settings.delivery.strategy");
  need(!!d.provider && (d.strategy==="manual")===(d.provider==="manual"),"settings.delivery.provider");
  if(d.strategy!=="manual") need(d.target,"settings.delivery.target");
  need((d.strategy==="group")===!!d.groups && (d.strategy==="incremental")===!!d.parts,"settings.delivery.groups/parts");
  const branch=s=>s?.replace(/^refs\/heads\//,"");
  if(route.some(k=>k in d)){
    need(d.strategy==="stage"&&d.epic&&branch(d.epic)===branch(d.stageTarget)&&branch(d.target)!==branch(d.epic)
      &&d.epicMerge,"settings.delivery.epicMerge");
    need(d.integrationRequired===undefined||d.integrationRequired===(d.epicMerge!=="none"),"settings.delivery.integrationRequired");
  }
  const seen=new Set([branch(d.epic??d.target)]);
  for(const {id,required} of d.targets??[]){
    need(!seen.has(branch(id))&&!(required&&d.epic&&branch(id)===branch(d.target)),"settings.delivery.targets");
    seen.add(branch(id));
  }
}

const builtin={version:6,type:"feature",units:[],checks:[],requirements:[],settings:{
  execution:{dependency:"done"},checks:{policy:"explicit"},review:{mode:"full"},
  delivery:{strategy:"none"},acceptance:{mode:"none"},complete:{}}};

// Метки относятся к конечным полям. Вместе с заменяемым разделом снимаем все его прежние метки.
function overlay(target,patch,sources,source,prefix="") {
  function remove(key) {
    for(const p of Object.keys(sources)) if(p===key||p.startsWith(key+".")) delete sources[p];
  }
  for(const [name,value] of Object.entries(patch)){
    const key=prefix?prefix+"."+name:name;
    if(!record(value)){
      remove(key);
      target[name]=structuredClone(value);
      sources[key]=source;
      continue;
    }
    const mode=key==="settings.delivery"?"strategy":key==="settings.acceptance"?"mode":undefined;
    if(!record(target[name])||key==="settings.review.plan"||prefix==="settings.execution.size"||
      (mode && mode in value && value[mode]!==target[name][mode])){
      remove(key);
      target[name]={};
    }
    overlay(target[name],value,sources,source,key);
  }
}
function compose(saved,defaults,patch){
  const graph={},sources={};
  if(saved) overlay(graph,saved,sources,"saved");
  else {
    overlay(graph,builtin,sources,"builtin");
    const {type,...settings}=defaults;
    overlay(graph,type?{type,settings}:{settings},sources,"defaults");
  }
  const clear=patch.settings?.delivery?.epic===null;
  if(clear){
    patch=structuredClone(patch);
    const d=patch.settings.delivery;
    need(!route.slice(1).some(k=>k in d),"settings.delivery.epic");
    delete d.epic;
    for(const k of route){
      delete graph.settings.delivery[k];
      delete sources["settings.delivery."+k];
    }
  }
  need(fields(graphShape)(patch,"request"),"request");
  overlay(graph,patch,sources,"author");
  return {graph,sources};
}

function obligationsFor(graph,layers,declared){
  const obligations={review:[],acceptance:[],complete:[],limits:{},checks:[],sources:{}};
  const rules=[...declared];
  function origin(key,source){
    (obligations.sources[key]??=[]).push(source);
  }
  for(const row of declared) origin("checks."+row.id,"declarations");
  for(const row of graph.checks??[]) origin("checks."+row.id,"plan");
  for(const [source,layer] of layers){
    if(layer.allowedTypes) origin("allowedTypes",source);
    need(!layer.allowedTypes||layer.allowedTypes.includes(graph.type),source+".constraints.allowedTypes / type");
    if(layer.review) obligations.review.push({source,review:layer.review});
    for(const [kind,value] of Object.entries(layer.execution?.size??{})){
      if(value.mode==="hard"){
        obligations.limits[kind]=Math.min(obligations.limits[kind]??Infinity,value.limit);
        origin("limits."+kind,source);
      }
    }
    if(source!=="plan") for(const check of layer.checks?.rules??[]){
      origin("checks."+check.id,source);
      rules.push({...check,required:true});
    }
    for(const key of ["acceptance","complete"]){
      if(source==="plan"&&key==="complete"&&layer.complete?.enabled===false) continue;
      for(const value of layer[key]?.require??[]){
        const field=(source==="plan"?"settings":source+".constraints")+"."+key+".require";
        need(value!=="delivery"||graph.settings.delivery.strategy!=="none",field+" / settings.delivery.strategy");
        if(!obligations[key].includes(value)) obligations[key].push(value);
        origin(key+"."+value,field);
      }
    }
  }
  // planChecks пока принимает строки. Кодируем пары без потери типа и неоднозначных разделителей.
  const encode=row=>row.scenarios?{...row,scenarios:row.scenarios.map(v=>JSON.stringify(typeof v==="string"?v:{delta:v.delta,scenario:v.scenario}))}:row;
  // Перенос правила проверяется парой дельт. Наличие согласованной пары
  // или absenceCheck обязательно проверит compareDeltas перед активацией.
  const plan={...graph,requirements:graph.requirements?.filter(d=>d.operation!=="REMOVED"||d.absenceCheck)};
  const combined=planChecks({plan,checks:(graph.checks??[]).map(encode),rules:rules.map(encode)});
  if(combined.status!=="READY") return {status:combined.status,reasons:combined.reasons};
  obligations.checks=combined.selected.map(row=>{
    if(graph.settings.checks.policy==="strict") row.required=true;
    if(row.scenarios) row.scenarios=row.scenarios.map(v=>JSON.parse(v));
    return row;
  });
  return {status:"READY",value:obligations};
}

// Прочитанные определения не могут быть объявлены внутри YAML в обход проверок файлов.
const definitions=new WeakMap();
export function registerDeclarations(project,declared){
  need(checks(declared,"declarations.checks"),"declarations.checks");
  definitions.set(project,{digest:digest(project.declarations??{}),declared});
}

/**
 * @param {import("./types.js").ProjectConfig} project
 * @param {import("./types.js").StageGraph|undefined} saved
 * @param {import("./types.js").StageGraphPatch} [patch]
 * @param {import("./types.js").Constraints} [client]
 * @param {string} [planId]
 * @returns {import("./types.js").CoreOperationResult<import("./types.js").EffectiveSettings>}
 */
export function resolveSettings(project,saved,patch={},client={},planId){
  return resolve(project,saved,patch,client,graph=>validateStageGraph(graph,planId));
}

// В старой редакции могла остаться ссылка на удалённый предмет приёмки.
// Сверка готовой отметки finish не принимает план и не меняет его настройки.
export function writtenFinishSettings(project,saved,client={}){
  return resolve(project,saved,{},client,validateSavedGraph);
}

function resolve(project,saved,patch,client,validate){
  try{
    validateProjectConfig(project);
    need(constraints(client,"client.constraints"),"client.constraints");
    if(saved!==undefined) validateSavedGraph(saved);
    const {graph,sources}=compose(saved,project.defaults??{},patch);
    validate(graph);
    const definitionsForProject=definitions.get(project);
    if(project.declarations&&definitionsForProject?.digest!==digest(project.declarations))
      return {status:"UNKNOWN",reasons:[{code:"DECLARATION_REQUIRED",message:"project.declarations"}]};
    const layers=[["project",project.constraints??{}],["client",client],["plan",graph.settings]];
    const result=obligationsFor(graph,layers,definitionsForProject?.declared??[]);
    if(result.status!=="READY") return result;
    const obligations=result.value;
    return {status:"READY",value:structuredClone({graph,type:graph.type,settings:graph.settings,sources,obligations,
      coordination:project.coordination&&{leaseSeconds:1800,exclusivity:"task",...project.coordination}})};
  }catch(error){
    return {status:"BLOCKED",reasons:[{code:error.code??"INVALID_SETTINGS",message:error.message}]};
  }
}
export function measureSize(effective,kind,actual,allowed){
  const rule=effective.settings.execution.size?.[kind],limit=effective.obligations.limits[kind];
  const fail=(status,code)=>({status,reasons:[{code,message:"execution.size."+kind}]});
  if(limit!==undefined&&count(actual)&&actual>limit) return fail("BLOCKED","SIZE_LIMIT");
  if(rule?.mode==="custom"&&allowed===false) return fail("BLOCKED","SIZE_CUSTOM");
  if(limit!==undefined&&!count(actual)) return fail("UNKNOWN","SIZE_UNKNOWN");
  if(rule?.mode==="custom"&&allowed!==true) return fail("UNKNOWN","SIZE_CUSTOM");
  const warning=rule?.mode==="warn"&&(!count(actual)||actual>rule.limit);
  return {status:"READY",value:{warnings:warning?[count(actual)?"SIZE_LIMIT":"SIZE_UNKNOWN"]:[]}};
}
