import {effectivePolicy,inheritedRestriction,verifyConstraints} from "./legacy/parity.mjs";
import {parse,parseDocument,stringify} from "yaml";
import {join} from "node:path";
import {safe,stat} from "../config/roots.mjs";
import {read,fingerprint} from "../storage/transactions.mjs";
import {digest,intentOf,failure} from "./hash.mjs";
import {privateKey,localArea,recover,completedAt,verificationIds} from "./store.mjs";
import {migrationStateAt} from "./legacy/journal.mjs";
import {cycles} from "./planning/common.mjs";
import {migratedPlanning,builtInNames} from "./planning/preparation.mjs";
import {planningStatus,createRequirements} from "./planning/index.mjs";
import {planChecks,checkCoverage,checkSnapshot,checkInputs,analyze,analysisCurrent,verificationScope} from "./checks.mjs";
import {rootIdentity} from "./planning/workspace.mjs";
import {policyIdentity,requestScope,acceptanceUnit,own} from "./decision/common.mjs";
import {decide} from "./decision/decide.mjs";
import {localHistory} from "./decision/review.mjs";
import {resolveCoordination} from "./decision/authority.mjs";
import {creates,newPlan} from "./lifecycle.mjs";
import {planKinds} from "./extensions.mjs";
import {load,validId} from "./document.mjs";

export const configPath=".planstage/core.yaml";
const fields=new Set(["project","version","schema","type","workflow","storage","workflows","schemas","types","coordination",
  "execution","checks","review","delivery","acceptance","requirements","complete","extensions","language","templates","allowedSchemas","allowedTypes","allowedWorkflows","trustedPolicy","declarations","preset"]);
const ok={version:1,status:"READY",reasons:[]};
const catalogs=["schemas","workflows","templates","checks","rules","presets"];
const requireDeclaration=(condition,code="DECLARATION_INVALID")=>{ if(!condition) throw Error(code); };

const keys=(value,allowed)=>record(value)&&Object.keys(value).every(key=>allowed.includes(key));
const ids=items=>Array.isArray(items)&&items.every(validId)&&new Set(items).size===items.length;
const optional=(value,fields,test)=>fields.every(key=>!Object.hasOwn(value,key)||test(value[key]));
const flag=value=>typeof value==="boolean";
const validDocument=doc=>validId(doc)||keys(doc,["id","sections"])&&validId(doc.id)&&optional(doc,["sections"],ids);
const validNode=node=>keys(node,["id","role","template","dependsOn","sections","inputs","criterion","skipIf","approval"])&&
  validId(node.id)&&optional(node,["role","template","criterion","skipIf"],validId)&&
  optional(node,["sections","inputs","dependsOn"],ids)&&optional(node,["approval"],flag);

// Только явные ссылки из core.yaml. В реестр модулей эти данные не попадают.
export function resolveDeclarations(root,config,options={}) {
  const {declarations,preset,...local}=config;
  if(declarations===undefined&&preset===undefined) return {local};
  requireDeclaration(record(declarations)&&Object.keys(declarations).every(key=>catalogs.includes(key)));
  const files={},entries=new Map();
  for(const kind of catalogs) {
    const paths=declarations[kind]??[];
    requireDeclaration(Array.isArray(paths));
    for(const path of paths) {
      const template=kind==="templates";
      requireDeclaration(typeof path==="string"&&path.startsWith(kind+"/")&&
        (template?path.endsWith(".md"):/\.ya?ml$/.test(path)));
      const key=".planstage/"+path;
      const raw=read(root,key);
      requireDeclaration(raw?.trim());
      files[key]=raw;
      const doc=template?null:parseDocument(raw);
      requireDeclaration(!doc?.errors.length&&!doc?.warnings.length);
      const row=template?{id:path.slice(path.lastIndexOf("/")+1,-3),version:1,text:raw}:doc.toJS({maxAliasCount:0});
      requireDeclaration(record(row)&&validId(row.id));
      const {id,version,...definition}=row;
      requireDeclaration(version===1,"DECLARATION_VERSION");
      const inline=kind==="checks"?local.checks?.rules?.some(row=>row.id===id):
        Object.hasOwn(local[kind]??{},id);
      requireDeclaration(!entries.has(id)&&!id.startsWith("builtin.")&&!builtInNames[kind]?.includes(id)&&
        !inline&&!Object.hasOwn(options.policy??{},kind)&&
        options.extensions?.inspect(id).kind===undefined,"DECLARATION_COLLISION");
      entries.set(id,{id,kind,version,path,definition,dependencies:[],affected:[]});
    }
  }
  const known=(kind,id)=>entries.get(id)?.kind===kind||builtInNames[kind]?.includes(id)||
    Object.hasOwn(options.policy?.[kind]??local[kind]??{},id);
  const checks=new Map();
  for(const entry of entries.values()) {
    const {id,kind,definition:value,dependencies}=entry;
    switch(kind) {
      case "schemas":
        requireDeclaration(keys(value,["documents","extends","checks"])&&optional(value,["extends"],validId)&&
          optional(value,["checks"],flag)&&optional(value,["documents"],items=>Array.isArray(items)&&items.every(validDocument)));
        if(value.extends) dependencies.push(value.extends);
        break;
      case "workflows": {
        requireDeclaration(keys(value,["nodes"])&&Array.isArray(value.nodes)&&value.nodes.length&&value.nodes.every(validNode));
        const edges=new Map(value.nodes.map(n=>[n.id,n.dependsOn??[]]));
        requireDeclaration(edges.size===value.nodes.length&&!cycles(edges).length,"DECLARATION_CYCLE");
        for(const node of value.nodes) {
          requireDeclaration((node.dependsOn??[]).every(dep=>edges.has(dep)),"DECLARATION_DEPENDENCY");
          const template=node.template??node.role??node.id;
          if(node.template) requireDeclaration(known("templates",template),"DECLARATION_DEPENDENCY");
          if(known("templates",template)&&!dependencies.includes(template)) dependencies.push(template);
        }
        break;
      }
      case "checks":
        requireDeclaration(keys(value,["type","files","resources","scenarios","fresh","ttl","required"])&&
          optional(value,["fresh","required"],flag)&&optional(value,["resources","scenarios"],ids)&&
          planChecks({checks:[{id,...value}]}).status==="READY");
        for(const file of value.files??[]) safe(root,file);
        checks.set(id,{id,...value});
        break;
      case "rules":
        requireDeclaration(keys(value,["checks"])&&ids(value.checks)&&value.checks.length);
        requireDeclaration(value.checks.every(check=>checks.has(check)),"DECLARATION_DEPENDENCY");
        dependencies.push(...value.checks);
        for(const check of value.checks) checks.get(check).required=true;
        break;
      case "presets":
        requireDeclaration(keys(value,["schema","workflow"])&&Object.keys(value).length&&optional(value,["schema","workflow"],validId));
        requireDeclaration((!value.schema||known("schemas",value.schema))&&
          (!value.workflow||known("workflows",value.workflow)),"DECLARATION_DEPENDENCY");
        if(value.schema) dependencies.push(value.schema);
        if(value.workflow) dependencies.push(value.workflow);
        break;
    }
    if(["schemas","workflows","templates"].includes(kind))
      local[kind]={...local[kind],[id]:kind==="templates"?value.text:value};
  }
  // Как в planningStatus, встроенные определения имеют приоритет. Проверяем
  // каждое звено наследования, в том числе заданное в core.yaml или интегратором.
  const parents=new Map();
  for(const [id,item] of Object.entries(options.policy?.schemas??local.schemas??{})) {
    if(builtInNames.schemas.includes(id)) continue;
    requireDeclaration(record(item)&&optional(item,["extends"],parent=>validId(parent)&&known("schemas",parent)),
      "DECLARATION_DEPENDENCY");
    parents.set(id,item.extends?[item.extends]:[]);
  }
  requireDeclaration(!cycles(parents).length,"DECLARATION_CYCLE");
  if(preset!==undefined) {
    const selected=entries.get(preset);
    requireDeclaration(selected?.kind==="presets");
    for(const key of ["schema","workflow"]) local[key]??=selected.definition[key];
  }
  for(const name of ["schema","workflow"]) if(local[name]!==undefined)
    requireDeclaration(known(name+"s",local[name]),"DECLARATION_DEPENDENCY");
  if(checks.size) local.checks={...local.checks,rules:[...(local.checks?.rules??[]),...checks.values()]};
  for(const entry of entries.values()) for(const dep of entry.dependencies) entries.get(dep)?.affected.push(entry.id);
  const manifest=[...entries.values()].map(({definition,...item})=>({...item,enabled:true,declaration:true}));
  return {local,declarations:manifest,declarationFiles:files};
}

export function settings(root,options,knownArea) {
  const raw=read(root,configPath);
  const parsed=raw===null?{version:3}:parse(raw,{maxAliasCount:0});
  if(parsed?.version!==3 || Object.keys(parsed).some(k=>!fields.has(k)) || (raw!==null&&!parsed.project))
    throw Error("CONFIG_INVALID");
  const {project,version,trustedPolicy,...config}=parsed;
  if(config.extensions!==undefined&&(!keys(config.extensions,["required"])||!optional(config.extensions,["required"],ids)))
    throw Error("CONFIG_INVALID");
  const resolved=resolveDeclarations(root,config,options);
  const {local}=resolved;
  const area=knownArea??localArea(root);
  const migration=migrationStateAt(root,area);
  const id=project??migration.project??options.project??"local-"+digest(root).slice(0,20);
  if(typeof id!=="string" || !id.trim() || (options.project && options.project!==id)
      || (migration.active && id!==migration.project)) throw Error("WRONG_PROJECT");
  const policy={...local,...options.policy};
  const sealPath=privateKey("authority",id);
  const sealValue=privateRecord(area,sealPath,null);
  const services=["observe","identify","workspace","analysis","extensions"].filter(key=>options[key]);
  // Старая общая сумма остаётся идентификатором в YAML и в намерении плана.
  // Раскрыть её впервые можно только с исходным доверенным реестром.
  const registry=options.extensions;
  const full=services.length?digest({policy:options.policy,services,
    extensions:registry?.authority()}):options.policy?digest(options.policy):null;
  const saved=sealValue.value;
  const split=saved!==null && typeof saved==="object";
  const authority=split?saved.authority:full;
  let registration;
  if(registry) {
    const {modules,...routes}=registry.authority(policy.extensions?.required);
    const base=digest({policy:options.policy,services,routes,required:policy.extensions?.required});
    if(split && (saved.base!==base || !Array.isArray(saved.modules) || !authority))
      throw Error("TRUSTED_POLICY_REQUIRED");
    registration=split?saved:{authority,base,modules};
    // Даже для чтения прав и подтверждения перехода нужны доверенные поставщики.
    if(!matchesRegistration(registration,registry.authorityFor(null,{providers:[]})))
      throw Error("TRUSTED_POLICY_REQUIRED");
  }
  if(split?!registry:saved!==null && saved!==authority) throw Error("TRUSTED_POLICY_REQUIRED");
  if(trustedPolicy && trustedPolicy!==authority) throw Error("TRUSTED_POLICY_REQUIRED");
  const initial=stringify({version:3,project:id,...(authority && {trustedPolicy:authority})});
  return {project:id,policy,...resolved,area,raw,initial,migration,sealPath,sealRaw:sealValue.raw,authority,registration};
}

function matchesRegistration(registration,graph) {
  const pinned=new Map(registration.modules.map(mod=>[mod.id,mod]));
  return graph.modules.every(mod=>pinned.has(mod.id)&&digest(pinned.get(mod.id))===digest(mod));
}

function operationGraph(config,extensions,action,subject={}) {
  const providers=[...planKinds(action)];
  if(["shared","external"].includes(config.policy.coordination?.registry)) providers.push("registry");
  const source=extensions.provider("requirements")?.source;
  if(source && subject.plan?.requirements.some(d=>d.source===source)) providers.push("requirements");
  if(action==="status") providers.push("report","ui");
  if(action==="context") providers.push("agent");
  return extensions.authorityFor(action,{providers,required:config.policy.extensions?.required,...subject});
}

export function extensionScope(config,extensions,action,subject={}) {
  const graph=operationGraph(config,extensions,action,subject);
  if(!matchesRegistration(config.registration,graph)) return failure("EXTENSION_CHANGED","UNKNOWN");
  const active=graph.modules.filter(mod=>extensions.inspect(mod.id).enabled).map(mod=>mod.id);
  return {...ok,graph,active};
}

// Разрешённые параметры задают начальные значения. Доверенная политика
// подменяет storage целиком, поэтому её нельзя дополнить локальной записью.
export function projectPreferences(config,options,access) {
  function field(key,value,local,choices) {
    const fixed=Object.hasOwn(options.policy??{},key);
    const source=fixed?"policy":local!==undefined?"local":"default";
    const {status,reasons}=fixed?failure("SETTING_MANAGED"):access;
    return {value,source,choices,status,reasons};
  }
  const {policy,local}=config;
  return {language:field("language",policy.language??"ru",local.language,["ru","en"]),
    layout:field("storage",policy.storage?.layout??"file",local.storage?.layout,["file","directory"])};
}

export function preparePreferences(root,config,options,change) {
  if(config.migration.status!=="READY") return config.migration;
  if(!config.migration.active && [".planstage/config.yaml",".planflow/config.yaml"].some(path=>read(root,path)!==null))
    return failure("MIGRATION_REQUIRED");
  const settings=projectPreferences(config,options,ok);
  if(!change || typeof change!=="object" || Array.isArray(change) || !Object.keys(change).length)
    return failure("INVALID_SETTINGS");
  for(const [key,value] of Object.entries(change)) {
    if(!Object.hasOwn(settings,key)) return failure("SETTING_NOT_ALLOWED");
    const field=settings[key];
    if(field.status!=="READY") return failure(field.reasons[0].code);
    if(!field.choices.includes(value)) return failure("INVALID_SETTING");
  }
  const source=config.raw??config.initial;
  const doc=parseDocument(source);
  const target=parse(source,{maxAliasCount:0});
  if(Object.hasOwn(change,"language")) {
    doc.set("language",change.language);
    target.language=change.language;
  }
  if(Object.hasOwn(change,"layout")) {
    doc.setIn(["storage","layout"],change.layout);
    target.storage={...target.storage,layout:change.layout};
  }
  const eol=source.includes("\r\n")?"\r\n":"\n";
  const next=(source.startsWith("\uFEFF")?"\uFEFF":"")+doc.toString({lineWidth:0}).replaceAll("\n",eol);
  if(digest(parse(next,{maxAliasCount:0}))!==digest(target)) return failure("CONFIG_INVALID");
  const expected={...config.declarationFiles,[configPath]:config.raw},files={[configPath]:next};
  if(config.authority && config.sealRaw===null) {
    expected[config.sealPath]=null;
    files[config.sealPath]=seal(config.registration??config.authority);
  }
  const proposed=projectPreferences({local:target,policy:{...target,...options.policy}},options,ok);
  return {result:{previous:settings,settings:proposed,change},snapshot:{policy:config.policy,authority:config.authority},expected,files,
    access:{tool:"settings",action:"manageSettings"}};
}

export function privateRecord(area,path,empty) {
  const raw=read(area,path);
  if(raw===null) return {raw,value:empty};
  const {checksum,value}=JSON.parse(raw);
  if(checksum!==digest(value)) throw Error("LOCAL_STATE_INVALID");
  return {raw,value};
}

export const seal=value=>JSON.stringify({value,checksum:digest(value)});
export const receiptPath=(plan,generation=plan.generation)=>".planstage/receipts/"+plan.id+"/"+generation+".json";

// Проверяем имена в рабочей копии. Общий каталог Git может быть на другом томе.
// lstat не переходит по ссылкам, а для чтения не нужен пробный файл.
export function caseSensitiveRoot(root) {
  for(const name of [".planstage","docs",".git"]) {
    const entry=stat(join(root,name));
    if(!entry) continue;
    const other=stat(join(root,name.toUpperCase()));
    return !other || entry.dev!==other.dev || entry.ino!==other.ino;
  }
}

function fileRegistry(root,registry,local) {
  const volume=caseSensitiveRoot(root);
  // Связанные рабочие копии могут разделять реестр на разных томах.
  // Пока есть резервы, сохраняем более строгое из подтверждённых условий.
  let caseSensitive;
  if(local && !registry.entries?.length) caseSensitive=volume;
  else if(volume===false || registry.caseSensitive===false) caseSensitive=false;
  else if(volume===true && registry.caseSensitive===true) caseSensitive=true;
  return {...registry,caseSensitive};
}

export function isLocalOwner(policy) {
  const c=resolveCoordination(policy);
  return c.mode==="single-owner" && c.identity==="local";
}

export async function identity(options,context) {
  const actor=options.identify?await options.identify(context):options.actor??{id:"local",source:"local"};
  if(actor?.authorized===false) throw Error("IDENTITY_INVALID");
  if(!actor || typeof actor.id!=="string" || !actor.id.trim()) throw Error("IDENTITY_REQUIRED");
  if(actor.revoked || actor.expiresAt!=null &&
     !(Date.parse(actor.expiresAt)>new Date().getTime())) throw Error("IDENTITY_INVALID");
  const {id,source="local",server,project,kind,principal,workspace,authorized,independent,expiresAt,revoked,actions}=actor;
  return {id,source,server,project,kind,principal,workspace,authorized,independent,expiresAt,revoked,actions};
}

const record=value=>value!==null && typeof value==="object" &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value));

export function invalidPermissions(row) {
  const facts=row.facts??row;
  return Object.hasOwn(facts,"permissions") && !record(facts.permissions);
}

export function observationFailure(row,code) {
  if(!row) return failure(code,"UNKNOWN");
  const blocked=row.status==="BLOCKED";
  if(invalidPermissions(row)) {
    const invalid=failure("PERMISSIONS_INVALID","UNKNOWN");
    if(!blocked) return invalid;
    const denied=failure(code);
    denied.reasons[0].status="BLOCKED";
    denied.reasons.push({...invalid.reasons[0],status:"UNKNOWN"});
    return denied;
  }
  if(row.status && row.status!=="READY") return failure(code,blocked?"BLOCKED":"UNKNOWN");
}

// Ключи принадлежат конкретной области чтения. Порядок ответа не значим.
export async function observations(options,project,actor,revision,scopes) {
  const actorDigest=digest(actor);
  const requests=scopes.map(scope=>{
    const {plan,phase,action,unit,subject,operationId}=scope;
    const key=digest({project,actorDigest,revision,plan:plan.id,generation:plan.generation,phase,action,unit,subject,operationId});
    return {...scope,key};
  });
  try {
    const reply=await options.observeMany(structuredClone({project,actor,revision,requests}));
    if(reply?.revision!==revision || !record(reply.results)) return [];
    return requests.map(({key})=>{
      if(!Object.hasOwn(reply.results,key)) return;
      const row=reply.results[key];
      if(!record(row) || row.key!==undefined && row.key!==key ||
        Object.hasOwn(row,"status") && !["READY","BLOCKED","UNKNOWN"].includes(row.status) ||
        row.revision!==undefined && row.revision!==revision ||
        row.facts!==undefined && !record(row.facts)) return;
      const {key:responseKey,revision:responseRevision,...observation}=row;
      // Расширение координации объединяет только подтверждённые карты прав.
      if(row.status!=="BLOCKED" && invalidPermissions(row)) observation.status="UNKNOWN";
      return structuredClone(observation);
    });
  } catch {return [];}
}

export function singleObserver(options) {
  if(!options.observeMany || options.observe) return options;
  return {...options,observe:async scope=>{
    const project=scope.project??scope.plan.project;
    const [result]=await observations(options,project,scope.actor,digest(scope.plan),[scope]);
    return result;
  }};
}

// Редакцию замысла и политику проверяем отдельно. Ключ CHECK здесь
// относится к составу входов, независимо от режима последнего запуска.
export function resultInputs(checks,view) {
  const {root,plan,inputs}=checks;
  const {revision,policy,...values}=inputs;
  const files=[];
  for(const unit of plan.units) {
    if(unit.retired) continue;
    const paths=new Set(unit.paths??[]);
    for(const path of paths) for(const dep of own(checks.analysis?.dependencies,path)??[]) paths.add(dep);
    for(const path of [...paths].sort()) {
      // Для заявленной области работ отсутствие файла — наблюдаемый факт.
      // Для CHECK требуется файл или подтверждённое Git удаление (checkInputs).
      let key;
      try {key=fingerprint(root,path)??digest({absent:read(root,path)===null});}
      catch {key=null;}
      files.push({unit:unit.id,path,key});
    }
  }
  // Рецензент и исполнитель сверяют один результат, хотя их отчёты CHECK невзаимозаменяемы.
  const input={...checks,actor:undefined,inputs:values,mode:"final",focus:undefined};
  const selected=(view.selected??[]).filter(row=>row.required).map(row=>({
    id:row.id,unit:row.unit,key:checkInputs(input,row).digest??null
  }));
  return {complete:view.status==="READY",files,checks:selected};
}

function resultInputsCurrent(ctx) {
  return analysisCurrent(ctx.checks.root,ctx.checks.analysis) &&
    digest(ctx.facts.resultInputs)===digest(resultInputs(ctx.checks,ctx.checkView.view));
}

// Основание приёмки включает обязательные CHECK. В сводке видны также
// необязательные проверки и ключи, зависящие от режима и области запуска.
export function readInputsCurrent(ctx) {
  return resultInputsCurrent(ctx) && ctx.checkView.digest===checkSnapshot(ctx.checks).digest;
}

export function resultStatus(ctx) {
  if(!resultInputsCurrent(ctx)) return failure("RESULT_CHANGED");
  // После ожидания и чтения файлов повторно применяем правила к тому же
  // снимку. Только решение знает область и действующие условия приёмки.
  if(ctx.action==="accept"||ctx.action==="complete") {
    const now=new Date().toISOString();
    const workspace=ctx.refreshWorkspace?.(now)??ctx.workspace;
    if(workspace && workspace.status!=="READY") return workspace;
    if(workspace?.fingerprint!==ctx.workspace?.fingerprint) return failure("WORKSPACE_CHANGED");
    return decide({...ctx,workspace,now});
  }
  return ok;
}

export const resultCurrent=ctx=>resultStatus(ctx).status==="READY";

// Для истории применяем те же права, что при сверке исхода по ID.
// Действующее доказательство по-прежнему определяется только state.verification.
export async function verificationHistory(root,{config,plan,actor},authorize) {
  const attempts=[];
  for(const operationId of verificationIds(config.area,plan,actor)) {
    const proof=await recover(root,{project:plan.project,operationId,actor},undefined,authorize);
    if(proof.action!=="verify" || proof.id!==plan.id || proof.generation!==plan.generation ||
       proof.operationId!==operationId || !Array.isArray(proof.outcome?.results)) continue;
    for(const {id,status,at,reused} of proof.outcome.results)
      attempts.push({operationId,id,status,at,...(reused&&{reused:true})});
  }
  return attempts;
}

export async function context(root,options,input,actor,config,recoveryPlan,readSource,operation=input.action) {
  const {project,migration}=config;
  let {policy}=config;
  if(migration.status!=="READY") return migration;
  if(!migration.active && input.action!=="status" && (read(root,".planstage/config.yaml")!==null ||
      read(root,".planflow/config.yaml")!==null)) return failure("MIGRATION_REQUIRED");
  const source=recoveryPlan?null:readSource??load(root,input.id);
  if(!recoveryPlan && creates(input.action)===Boolean(source)) return failure(source?"PLAN_EXISTS":"PLAN_MISSING");
  const plan=recoveryPlan??source?.plan??newPlan(input,project,policy);
  if(plan.project!==project) return failure("WRONG_PROJECT");
  const trust=options.extensions&&extensionScope(config,options.extensions,operation,{mode:input.mode,plan});
  if(trust && trust.status!=="READY") return trust;
  if(plan.trustedPolicy && plan.trustedPolicy!==config.authority) return failure("TRUSTED_POLICY_REQUIRED","UNKNOWN");
  if(creates(input.action) && config.authority) plan.trustedPolicy=config.authority;
  if(Boolean(plan.legacy)!==Boolean(migration.active && migration.ids.includes(plan.id))) return failure("MIGRATION_REQUIRED");
  if(plan.legacy) {
    const changed=verifyConstraints(root,plan);
    if(changed) return changed;
  }
  policy=effectivePolicy(policy,plan);
  const {policyDigest,matchesPolicy}=policyIdentity(policy);
  const now=new Date().toISOString();
  const scope={plan,policy,actor,now,unit:input.unit,action:input.action,operationId:input.operationId};
  if(input.action==="accept") {
    scope.subject=requestScope(plan,input);
    scope.unit=acceptanceUnit(scope.subject);
  }
  let observed;
  try {observed=await options.observe?.(structuredClone(scope));}
  catch {return failure("OBSERVATION_UNAVAILABLE","UNKNOWN");}
  const unavailable=options.observe && observationFailure(observed,"OBSERVATION_UNAVAILABLE");
  if(unavailable) return unavailable;
  const facts=structuredClone(observed?.facts??observed??{});
  const checkPolicy=policy.checks??{};
  const checkIds=[...plan.checks,...(checkPolicy.rules??[])].map(row=>row.id);
  const supplied=await options.planResults?.({...scope,facts,subject:scope.subject??input.subject,
    mode:input.mode,focus:input.focus,selectionMode:input.selectionMode},checkIds);
  if(supplied&&supplied.status!=="READY") return supplied;
  const data=supplied?.data??{};
  for(const [kind,key] of [["review","reviews"],["acceptance","acceptances"],["delivery","deliveries"]]) {
    if(!data[kind]) continue;
    const prior=key==="acceptances"?facts.acceptances??facts.approvals:facts[key];
    if(prior!==undefined&&!Array.isArray(prior)) return failure("EXTENSION_CONFLICT","UNKNOWN");
    facts[key]=[...(prior??[]),...data[kind][key]];
  }
  if(data.evidence) {
    const {condition,evidence}=data.evidence;
    if(Object.hasOwn(facts,condition)) return failure("EXTENSION_CONFLICT","UNKNOWN");
    facts[condition]=evidence;
  }
  let admission;
  if(plan.legacy) {
    const action=input.action==="evaluate"?input.operation:input.action;
    const authority=inheritedRestriction(plan,action,input.unit,actor) ??
      await options.legacyAdmission?.(structuredClone({...scope,action}));
    admission=authority??failure("LEGACY_ADMISSION_REQUIRED","UNKNOWN");
    if(input.action!=="status" && admission.status!=="READY") return admission;
  }
  const statePath=privateKey(project,"plan",plan.id);
  const {value:state,raw:stateRaw}=privateRecord(config.area,statePath,{});
  const registryPath=privateKey(project,"registry");
  const {value:registry,raw:registryRaw}=privateRecord(config.area,registryPath,{version:0,entries:[]});
  if(policy.coordination?.registry==="local") facts.registry=registry;
  if(["shared","external"].includes(policy.coordination?.registry) && options.registry) {
    const snapshot=await options.registry.read(structuredClone(scope));
    if(snapshot.status!=="READY") return snapshot;
    facts.registry=snapshot.registry;
  }
  if(policy.coordination?.exclusivity==="files" && facts.registry && !creates(input.action))
    facts.registry=fileRegistry(root,facts.registry,policy.coordination.registry==="local");
  if(isLocalOwner(policy) && state.owner) facts.owner=state.owner;
  // Для сохранённых результатов берём одобренный граф, даже если этот экземпляр
  // ещё использует старый модуль. Журнал самой операции остаётся неизменным.
  const history=(action,rows)=>{
    if(!config.registration) return rows;
    const {initial,modules}=config.registration;
    const key=pinned=>operationGraph(config,options.extensions,action,{pinned,plan}).digest;
    const current=key(modules),legacy=initial?key(initial):current;
    return rows.map(row=>(row.extensionDigest??legacy)===current?row:{...row,stale:true});
  };
  if(state.deliveries) facts.deliveries=[...(facts.deliveries??[]),...history("deliver",state.deliveries)
    .filter(r=>!r.stale && r.revision===intentOf(plan) && matchesPolicy(r.policyDigest))
    .map(r=>({...r,observedAt:completedAt(root,project,r.id)}))];
  if(isLocalOwner(policy) && state.owner?.binding && state.owner.binding!==rootIdentity(root))
    facts.owner={...state.owner,bindingChanged:true};
  const at=id=>completedAt(root,project,id);
  const automatic=input.action==="status" && policy.acceptance?.mode==="automatic" &&
    state.automaticAcceptances?.findLast(r=>r.generation===plan.generation&&r.scope.kind==="plan"&&r.scope.id===plan.id);
  const automaticAcceptedAt=automatic?.operationId?at(automatic.operationId):undefined;
  if(state.reviews) facts.reviews=[...(facts.reviews??[]),...localHistory(history("review",state.reviews),state.reviewTransitions,at)];
  if(state.approvals) facts.acceptances=[...(facts.acceptances??facts.approvals??[]),...localHistory(history("accept",state.approvals),[],at)];
  if(state.links) {
    const selected=state.links.filter(r=>r.revision===intentOf(plan) && r.generation===plan.generation &&
      matchesPolicy(r.policyDigest));
    facts.links={...Object.fromEntries(selected.map(r=>[r.key,r.externalId])),...facts.links};
  }
  let analysis=options.analysis?await analyze({...options.analysis,root}):facts.analysis;
  if(data.analyzer) {
    const extra=data.analyzer;
    if(analysis) analysis={...analysis,complete:analysis.complete===true&&extra.complete,
      checks:[...new Set([...(analysis.checks??[]),...extra.checks])],unknown:[...(analysis.unknown??[]),...extra.unknown],
      inputDigest:digest([analysis.inputDigest,extra])};
    else analysis=extra;
    facts.analysis=analysis;
  }
  const include=rows=>data.checks?rows.map(row=>data.checks.selected.includes(row.id)?{...row,required:true}:row):rows;
  const selection=input.action==="verify"?verificationScope(input):{mode:"final"};
  const verifier=options.extensions?.authorityFor("verify",{providers:["checks","analyzer"],
    required:config.policy.extensions?.required,pinned:config.registration.modules});
  const checks={root,plan,actor,operationId:input.operationId,checks:include(plan.checks),rules:include(checkPolicy.rules??[]),policy:checkPolicy.policy??"explicit",
    ...selection,analysis,runners:options.runners,exactBuild:checkPolicy.exactBuild,
    inputs:{...facts.checkInputs,revision:intentOf(plan),policy:policyDigest,
      ...(verifier?.modules.length&&{extensions:verifier.digest}),
      ...(checkPolicy.exactBuild&&{build:facts.build})}};
  const checkView=checkSnapshot(checks);
  facts.checkSelection=checkView.view;
  facts.resultInputs=resultInputs(checks,checkView.view);
  if(state.verification) {
    const proof=await recover(root,{project,operationId:state.verification,actor});
    if(proof.outcome?.results) {
      checks.prior=proof.outcome.results;
      const coverage=checkCoverage(checks,proof.outcome.results);
      const {mode,focus}=proof.outcome;
      if(["focused","stage"].includes(mode) && focus && (!facts.checks||facts.checks.status==="READY")) {
        const scoped={...checks,mode,focus};
        facts.partialChecks={unit:focus,coverage:checkCoverage(scoped,proof.outcome.results)};
      }
      if(!facts.checks||facts.checks.status==="READY") facts.checks={...facts.checks,...coverage};
      facts.checkEvidence=proof.outcome.results.map(({id,key,at,integrity})=>({id,key,at,integrity,operationId:state.verification}));
    }
  }
  if(checkView.keys.some(k=>k.required) && (!facts.checks || facts.checks.status==="READY" &&
    !checkView.keys.every(k=>!k.required||k.key&&facts.checks.passed?.includes(k.id)&&
      facts.checkEvidence?.some(e=>e.id===k.id&&e.key===k.key)))) facts.checks=failure("CHECK_REQUIRED","UNKNOWN");
  // Время решения не должно предшествовать полученному при опросе наблюдению.
  const entry={...scope,now:new Date().toISOString(),facts};
  const planningFacts={...facts.planning,checks:facts.checks,synchronized:{},extensionDocuments:data.schema?.documents,extensionNodes:data.workflow?.nodes};
  const requirements=createRequirements({root,project,sources:options.sources??{},clients:options.requirementClients});
  const syncIssues=new Map(),syncViews=new Map();
  for(const delta of plan.requirements) {
    const sync=options.sources?.[delta.source]
      ?await requirements.preview({plan,policy,facts:planningFacts,actor,delta})
      :failure("SOURCE_UNAVAILABLE","UNKNOWN");
    if(sync.status!=="READY") syncIssues.set(delta.id,sync);
    else syncViews.set(delta.id,sync);
    if(sync.synchronized && sync.status==="READY" && (delta.operation!=="REMOVED"||sync.implementation.status==="READY"))
      planningFacts.synchronized[delta.id]={revision:sync.revision,confirmed:true};
  }
  const planning=plan.legacy?migratedPlanning(plan,policy,planningFacts):planningStatus({plan,policy,facts:planningFacts});
  for(const row of planning.sync) {
    const view=syncViews.get(row.id);
    row.implementation=view?.implementation??syncIssues.get(row.id);
    if(row.mode==="stage"&&view) row.preparation={patches:view.patches,sourceRevision:view.sourceRevision};
  }
  return {...ok,...entry,automaticAcceptedAt,extensionGraph:trust?.graph,activeModules:trust?.active,providerData:supplied?.data,config,source,statePath,state,stateRaw,registryPath,registryRaw,checks,checkView,planning,
    planningFacts,requirements,syncIssues,syncViews,admission};
}

// Форматы OpenSpec. Авторитетная привязка и хеши приходят из подтверждённого снимка.
import {realpathSync} from "node:fs";
import {sha256} from "./hash.mjs";
import {validateProjectConfig,validateStageGraph,registerDeclarations} from "./settings.mjs";

function strictYaml(raw,path) {
  const doc=parseDocument(raw,{stringKeys:true,uniqueKeys:true});
  if(doc.errors.length||doc.warnings.length) throw Error(path+" "+(doc.errors[0]??doc.warnings[0]).message);
  return doc.toJS({maxAliasCount:0});
}
function configError(path,error){
  return failure(error.code??"CONFIG_INVALID",["EACCES","EIO","EPERM"].includes(error.code)?"UNKNOWN":"BLOCKED",
    path+" — "+error.message);
}

export function parseProjectConfig(root,raw,inputs=new Map()){
  const project=strictYaml(raw,configPath);
  validateProjectConfig(project);
  if(!project.declarations) return project;
  const checks=new Map(),edges=new Map();
  for(const [kind,paths] of Object.entries(project.declarations)) for(const file of paths){
    const path=".planstage/"+file;
    if(!file.startsWith(kind+"/")||!/[.]ya?ml$/.test(file)) throw Error(path);
    const bytes=read(root,path);
    if(bytes===null) throw Error(path);
    inputs.set(path,bytes);
    const row=strictYaml(bytes,path);
    if(row?.version!==1||!validId(row.id)||edges.has(row.id)) throw Error(path);
    const {id,version,...fields}=row;
    if(kind==="checks"){
      edges.set(id,[]);
      for(const file of fields.files??[]) safe(root,file);
      checks.set(id,{id,...fields});
    }else{
      if(Object.keys(fields).length!==1||!ids(fields.checks)||!fields.checks.length) throw Error(path);
      edges.set(id,fields.checks);
    }
  }
  if(cycles(edges).length) throw Object.assign(Error("declarations.rules"),{code:"DECLARATION_CYCLE"});
  for(const refs of edges.values()) for(const id of refs){
    if(!checks.has(id)) throw Object.assign(Error(id),{code:"DECLARATION_DEPENDENCY"});
    checks.get(id).required=true;
  }
  registerDeclarations(project,[...checks.values()]);
  return project;
}

export function readProjectConfig(root,expected,binding={root,store:root}){
  try{
    if(!expected?.projectHash||!expected.project||!expected.store) return failure("PROJECT_UNCONFIRMED","UNKNOWN",configPath);
    if(root!==realpathSync(root)||binding.root!==root||expected.root!==root||binding.store!==expected.store||
      binding.storeId!==expected.storeId||realpathSync(binding.store)!==binding.store)
      return failure("PROJECT_BINDING","BLOCKED",configPath);
    const raw=read(root,configPath);
    if(raw===null) return failure("PROJECT_MISSING","UNKNOWN",configPath);
    if(sha256(raw)!==expected.projectHash) return failure("PROJECT_CHANGED","BLOCKED",configPath);
    const inputs=new Map();
    const value=parseProjectConfig(root,raw,inputs);
    if(value.project!==expected.project) return failure("PROJECT_BINDING","BLOCKED",configPath);
    for(const [path,bytes] of inputs){
      if(!expected.files?.[path]) return failure("DECLARATION_UNCONFIRMED","UNKNOWN",path);
      if(sha256(bytes)!==expected.files[path]) return failure("DECLARATION_CHANGED","BLOCKED",path);
    }
    if(value.trustedPolicy&&value.trustedPolicy!==expected.trustedPolicy)
      return failure("TRUSTED_POLICY_REQUIRED","UNKNOWN",configPath);
    for(const id of value.extensions?.required??[]) if(!Array.isArray(expected.extensions)||!expected.extensions.includes(id))
      return failure("EXTENSION_REQUIRED","UNKNOWN",id);
    return {status:"READY",value};
  }catch(error){ return configError(configPath,error); }
}

export function readStageGraph(binding,expected){
  const path="openspec/changes/"+binding.id+"/stages.yaml";
  try{
    if(!expected?.graphHash||!expected.project||!expected.fingerprint) return failure("GRAPH_UNCONFIRMED","UNKNOWN",path);
    if(!validId(binding.id)||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(binding.id)||["root","store","storeId","id","fingerprint"].some(k=>binding[k]!==expected[k])||
      realpathSync(binding.store)!==binding.store||binding.changeDir!==join(binding.store,"openspec/changes",binding.id))
      return failure("GRAPH_BINDING","BLOCKED",path);
    const project=readProjectConfig(binding.root,expected,binding);
    if(project.status!=="READY") return project;
    const raw=read(binding.store,path);
    if(raw===null) return failure("GRAPH_MISSING","UNKNOWN",path);
    if(sha256(raw)!==expected.graphHash) return failure("GRAPH_CHANGED","BLOCKED",path);
    const value=strictYaml(raw,path);
    validateStageGraph(value);
    return {status:"READY",value};
  }catch(error){ return configError(path,error); }
}

// Единый отпечаток обязательных условий для доверенного StateClient и
// проверки локальных входов. Общие ID не зависят от пути рабочей копии.
/**
 * @param {import("./types.js").CoreOptions} options
 * @param {import("./types.js").ProjectConfig} project
 */
export function policyProof(options,project) {
  const {defaults,language,...policy}=project;
  return digest({policy,store:options.openSpec?.store?.id??"main",
    definitions:options.projectBinding.files,client:options.projectBinding.trustedPolicy,
    constraints:options.policy?.constraints});
}
