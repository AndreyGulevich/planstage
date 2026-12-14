import { isDeepStrictEqual as same } from "node:util";
import { stringify } from "yaml";
import { roots } from "../config/roots.mjs";
import { resolveProject } from "../config/resolve.js";
import { validStrategy } from "../core/strategy.js";
import { delivered } from "../core/lifecycle.js";
import { resolveStrategy } from "../config/strategy.js";
import { readHeader, assertTemplate } from "../core/diagnostics.js";
import { revision, lines } from "../markdown/entities.mjs";
import { markdown, rows } from "../markdown/parser.mjs";
import { sectionsOf, planTitles } from "../markdown/sections.mjs";
import { marker, render } from "../markdown/render.js";
import { catalog } from "../storage/catalog.js";
import { profileFiles, settingsDir } from "../storage/profiles.mjs";
import { ProfileError, record, resolveSchema, rules, yaml } from "../schemas/registry.js";
import { planLinkIssues } from "../validation/workspace.js";
import { ownership } from "./update.js";
import { version } from "../index.mjs";
import { git } from "../git/snapshot.mjs";

const hash = data => revision(JSON.stringify(data));
const sha = /\b[a-f0-9]{40}(?:[a-f0-9]{24})?\b/;
const iid = /!(\d+)\b/;
const invalid = path => { throw Error("Проверьте карту переноса — " + path); };

export function legacyConfig(root,source,checkRoot) {
  const files=profileFiles(root,source), file=files.config;
  const old=yaml(files.read(file),file);
  const schema=old.schema ?? "enterprise";
  if (![1,2].includes(old.version)) throw Error("Проверьте версию конфигурации");
  const {portable}=resolveSchema(root,schema,files);
  const storage=roots(root,old,checkRoot);
  if (old.version===2) return {old,storage,config:old,files,portable};
  if (old.schemaVersion!==undefined && old.schemaVersion!==1 || !portable && old.planDelivery!==undefined)
    throw Error("Смешаны форматы конфигурации");
  const {schemaVersion,...common}=old;
  if (portable) {
    // В v1 проверка поставки по умолчанию использовала MR в GitLab.
    const {provider={},workflow={}}=common;
    if (!record(provider) || !record(workflow)) throw Error("Проверьте provider и workflow");
    const config={...common,version:2,schema,provider:{type:"gitlab",...provider},workflow:{delivery:"mr",...workflow}};
    return {old,storage,config,files,portable};
  }
  const config={...common,version:2,schema,
    provider:{type:"gitlab"},workflow:Object.fromEntries(rules.map(key=>[key,true])),
    planDelivery:{allowed:["direct-mr"],epicMerge:[]}};
  return {old,storage,config,files,portable};
}

function split(text,schema,portable=false) {
  const bom=text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body=text.slice(bom.length);
  const matched=/^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(body);
  if (!portable && !/^---[ \t]*(?:\r?\n|$)/.test(body)) return {bom,body,meta:{kind:"exec-plan"}};
  if (matched?.index!==0) throw Error("Повреждён заголовок");
  const meta=yaml(matched[1],"header");
  if (portable && meta.schemaVersion===2) return {meta};
  if ((portable || meta.schema!==undefined) && meta.schema!==schema ||
      meta.schemaVersion!==undefined && meta.schemaVersion!==1 || Object.hasOwn(meta,"strategy"))
    throw Error("Смешаны форматы плана");
  return {bom,body:body.slice(matched[0].length),meta};
}

export function convert(text,schema,strategy) {
  const {bom,body,meta}=split(text,schema);
  const header=stringify({...meta,schema,schemaVersion:2,...(strategy && {strategy})});
  return bom+lines(text,"---\n"+header+"---\n")+body;
}

function facts(record,owner,source,root,head) {
  const errors=[];
  const parts=sectionsOf(markdown(record.text.replace(/^\uFEFF/,"")),planTitles,errors);
  if (errors.length) throw Error(errors.join(", "));
  const fields=rows(parts[1]);
  const planning=fields.filter(([k])=>k==="Планирование");
  if (planning.length>1) throw Error("Повтор планирования");
  const proof=planning[0]?.[1] ?? "";
  function unique(text,re) {
    const matches=new Set([...text.matchAll(new RegExp(re.source,"g"))].map(m=>m[1] ?? m[0]));
    if (matches.size>1) throw Error("Неоднозначная история поставки");
    return [...matches][0];
  }
  const approved=unique(proof,sha), mr=unique(proof,iid);
  const stages=[], seen=new Set(), groups=new Set();
  for (const row of rows(parts[17]).filter(([id])=>id.startsWith("ST-"))) {
    const [id,,deps,,,,result,status]=row;
    if (row.length===5) {
      if (groups.has(id) || !row.slice(3).every(n=>/^\d+$/.test(n))) throw Error("Проверьте группу "+id);
      groups.add(id);
      continue;
    }
    if (seen.has(id) || row.length!==8 || !["Pending","Merged","Committed","Group","Retired","In progress","InProgress","Review","Blocked"].includes(status))
      throw Error("Проверьте этап "+id);
    seen.add(id);
    const card=parts[18].split(/^### /m).find(block=>block.split(/\s/)[0]===id)?.split("#### 18.2.")[0] ?? "";
    const commit=unique(result+" "+card,sha), number=unique(result+" "+card,iid);
    if (status==="Merged" && (!number || !commit) || status==="Committed" && (!commit || number) ||
        ["Pending","Group"].includes(status) && (commit || number))
      throw Error("Неоднозначная поставка "+id);
    stages.push({id,status,commit,mr:number,dependencies:deps.match(/ST-\d+(?:\.\d+)*/g) ?? []});
  }
  for (const id of groups) if (!stages.some(s=>s.id===id && s.status==="Group")) throw Error("Нет группы "+id);
  const reports=owner.assets+"/"+record.slug+"/mr";
  const descriptions=source.files(reports) ?? [];
  const unstarted=()=>{
    if (git(root,["rev-parse","--is-shallow-repository"]).toString().trim()!=="false") return false;
    const wasChanged=(args,paths)=>git(root,["log","-1","--format=%H","--no-ext-diff","--no-textconv",
      ...args,head,"--",...paths.map(p=>":(literal)"+p)]).length>0;
    if (wasChanged([], [reports])) return false;
    const paths=["active","verifying","completed","cancelled"].flatMap(state=>{
      const file=owner.dir+"/"+state+"/"+record.path.split("/").pop();
      return [file,file.slice(0,-3)+"/plan.md"];
    });
    return !wasChanged(["-G","Планирование.*![0-9]|[|][[:space:]]*(Merged|Committed|Review|In ?[Pp]rogress)[[:space:]]*[|]"],paths);
  };
  const draft=!approved && !mr && !descriptions.length &&
    ["active","blocked","cancelled"].includes(record.status) &&
    fields.some(([key,val])=>key==="Стадия работы" && val==="Draft") &&
    stages.every(s=>["Pending","Group"].includes(s.status)) &&
    !/(?:!\d+|\b[a-f0-9]{40}\b)/.test(parts[18]) && unstarted();
  return {draft,approved,mr,stages};
}

// В карту попадают только факты из проверенной владельцем истории. Локально
// сверяем редакции, включение и порядок, не превращая карту в допуск к работе.
function history(root,head,plan,entry) {
  if (plan.draft) return;
  const {strategy,history}=entry;
  const fail=()=>invalid("история "+plan.path);
  if (!plan.approved || !plan.mr || !history || history.plan!==plan.approved ||
      history.target!==strategy.target || history.stageTarget!==(strategy.epic ?? strategy.target)) fail();
  const precedes=(a,b,strict=false)=>{
    if (!a || !b || (strict && a===b) || !sha.test(a) || !sha.test(b)) fail();
    git(root,["merge-base","--is-ancestor",a,b]);
  };
  precedes(plan.approved,head);
  if (strategy.epic && !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(history.tip)) fail();
  const byId=new Map(plan.stages.map(s=>[s.id,s]));
  if (!strategy.epic && history.tip!==undefined) fail();
  const delivered=plan.stages.filter(s=>["Merged","Committed"].includes(s.status));
  if (delivered.length!==history.stages?.length) fail();
  const commits=new Set([plan.approved]), requests=new Set([Number(plan.mr)]);
  for (const stage of delivered) {
    if (commits.has(stage.commit) || (stage.mr && requests.has(Number(stage.mr))))
      invalid("повтор SHA или MR этапа "+stage.id+" в "+plan.path);
    commits.add(stage.commit);
    if (stage.mr) requests.add(Number(stage.mr));
    const item=history.stages.find(s=>s.id===stage.id);
    if (!item || item.sha!==stage.commit || item.mr!==stage.mr ||
        (stage.status==="Merged" ? "mr":"commit")!==strategy.delivery) fail();
    const approval=item.approval ?? {iid:Number(plan.mr),sha:plan.approved};
    if (!Number.isSafeInteger(approval.iid) || approval.iid<1 ||
        !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(approval.sha)) fail();
    precedes(approval.sha,stage.commit,true);
    plan.history ??= {};
    plan.history[stage.id]={iid:approval.iid,sha:approval.sha,stageSha:stage.commit,dependencies:stage.dependencies};
    for (const id of stage.dependencies) precedes(byId.get(id)?.commit,stage.commit,true);
    precedes(stage.commit,history.tip ?? head);
  }
  if (strategy.epic) {
    if (!history.tip || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(history.tip)) fail();
    precedes(plan.approved,history.tip);
    if (plan.status==="completed") precedes(history.tip,head);
  }
}

function conflictingStage(text,delivery) {
  for (const {title,body} of markdown(text)) {
    if (!title.endsWith("{#stages}")) continue;
    for (const [id,,,,,,result,status] of rows(body)) {
      if (!/^ST-\d+(?:\.\d+)?$/.test(id) || !["Committed","Merged","Accepted"].includes(status)) continue;
      if (!delivered(status,delivery) ||
          (delivery==="mr" && !/^![1-9]\d*$/.test(result)) ||
          (delivery==="pr" && !/^#[1-9]\d*$/.test(result)) ||
          (delivery==="commit" && result && result!=="-" && !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(result)))
        return id;
    }
  }
}

export function prepareMap(root,head,source,inventory,map,trusted={},checkRoot) {
  const {storage,old,config,files,portable}=legacyConfig(root,source,checkRoot);
  const schema=config.schema;
  const issues=[],blockers=[],plans=[],ids=new Set(),changes=new Map();
  const settings=portable ? resolveProject(root,{},trusted,{
    ...files,read:path=>path===files.config ? stringify(config) : files.read(path)
  }).config : {...config,family:"enterprise"};
  const entries=catalog(storage,undefined,undefined,issues,source);
  blockers.push(...issues.map(e=>e.code+" "+e.path));
  const manifest=settingsDir(root,source.exists)+"/manifest.json";
  const raw=source.read(manifest);
  const templates=new Set([...storage.owners.values()].map(o=>o.template));
  // У переносимого профиля без init шаблон по умолчанию может отсутствовать.
  if (portable && raw===null && !old.storage?.template) {
    const configured=new Set(Object.values(old.scopes ?? {}).map(scope=>scope.template));
    for (const path of templates) if (!configured.has(path) && source.read(path)===null) templates.delete(path);
  }
  const managed=entries.filter(e=>!templates.has(e.record.path));
  for (const {record,fields,validStatus} of managed) {
    const {id,path,scope,status,text,feature}=record;
    const plan={id,path,scope,status,feature,revision:revision(text)};
    plans.push(plan);
    try {
      const problems=[];
      if (!id || !/^PLAN-\d{8}-[A-Z0-9-]+$/.test(id)) problems.push("Проверьте паспорт и формат ID");
      else if(ids.has(id)) problems.push("Повтор ID");
      if (!validStatus) problems.push("Проверьте статус плана");
      if (!["feature","legacy"].includes(fields.get("Вид плана"))) problems.push("Проверьте поле «Вид плана»");
      if (problems.length) {
        if(id)ids.add(id);
        throw Error(problems.join(". "));
      }
      ids.add(id);
      plan.diagnostics=planLinkIssues(source,path,text,[]);
      if (!feature) continue;
      if (portable ? split(text,schema,true).meta.schemaVersion===2 : old.version===2) {
        plan.strategy=readHeader(text,settings,schema).strategy;
        if (portable) resolveStrategy(settings,trusted,plan.strategy);
        continue;
      }
      if (portable) {
        try {
          const proposal=resolveStrategy(settings,trusted,{});
          if (!conflictingStage(text,proposal.delivery)) plan.proposal=proposal;
        }
        catch (error) {
          // Отказ для варианта по умолчанию не исключает явный выбор в карте.
          if (!(error instanceof ProfileError) || !error.field.startsWith("strategy.")) throw error;
        }
        continue;
      }
      split(text,schema);
      Object.assign(plan,facts(record,storage.owners.get(scope),source,root,head));
      if (plan.approved && plan.mr && plan.stages.every(s=>s.status!=="Committed") && old.git?.target?.startsWith("refs/heads/"))
        plan.proposal={delivery:"mr",target:old.git.target.slice(11)};
    } catch (error) { blockers.push(path+" — "+error.message); }
  }
  const current=old.version===2 && (!portable || !plans.some(p=>p.feature && !p.strategy) &&
    [...templates].every(path=>{
      const text=source.read(path);
      if (text===null || split(text,schema,true).meta.schemaVersion!==2) return false;
      assertTemplate(text,schema,true);
      return true;
    }));
  const summary={version,head,inventory,plans,config,blockers,changes:[]};
  if (!map && !current) return {summary};
  if (blockers.length) throw Error(blockers.join("\n"));
  if (current) {
    const effective=resolveProject(root,{},trusted,files).config;
    for (const p of plans.filter(p=>p.feature)) resolveStrategy(effective,trusted,p.strategy);
    return {summary};
  }
  const expected=plans.filter(p=>p.feature);
  if (!Array.isArray(map.plans) || map.plans.length!==expected.length || !map.config) invalid("plans");
  const fixed=({workflow,provider,planDelivery,...rest})=>rest;
  const confirmed=structuredClone(config);
  if (!confirmed.git?.target && map.config.git?.target) {
    confirmed.git ??= {};
    confirmed.git.target=map.config.git.target;
    confirmed.git.base ??= map.config.git.base;
  }
  if (portable ? !same(map.config,confirmed) : !same(fixed(map.config),fixed(confirmed))) invalid("config");
  if (portable && map.archives?.length) invalid("archives");
  summary.config=map.config;
  const update=(path,after)=>{
    const before=source.read(path);
    if (before===null) invalid(path);
    if (before!==after) changes.set(path,{path,before,after});
  };
  if (old.version===1) update(files.config,lines(source.read(files.config),stringify(map.config)));
  if (map.archives?.length) {
    const path=settingsDir(root,source.exists)+"/delivery-archives.json";
    if (source.exists(path)) invalid(path);
    const after=JSON.stringify({format:1,archives:map.archives},null,2)+"\n";
    if (Buffer.byteLength(after)>1024*1024) invalid(path);
    changes.set(path,{path,before:null,after});
  }
  const next={...source,read:path=>changes.get(path)?.after ?? source.read(path)};
  const effective=resolveProject(root,{},trusted,profileFiles(root,next)).config;
  for (const plan of expected) {
    const {id,scope,path,revision:stamp}=plan;
    const entry=map.plans.find(p=>p?.id===id && p.path===path && p.scope===scope);
    if (entry?.revision!==stamp || typeof entry.reason!=="string" || !entry.reason.trim()) invalid(path);
    if (!validStrategy(entry.strategy,!portable)) invalid(path);
    const strategy=resolveStrategy(effective,trusted,entry.strategy);
    if (plan.strategy) {
      if (!same(entry.strategy,plan.strategy)) invalid(path);
      plan.nextRevision=stamp;
      continue;
    }
    const text=managed.find(e=>e.record.path===path).record.text;
    if (portable) {
      const conflict=conflictingStage(text,strategy.delivery);
      if (conflict) invalid("история "+path+" "+conflict);
    } else history(root,head,plan,entry);
    const after=convert(text,schema,strategy);
    readHeader(after,portable ? effective : {...effective,family:"enterprise"},schema);
    if (source.read(path).startsWith(marker)) for (const [part,content] of render(path,after)) update(part,content);
    else update(path,after);
    Object.assign(plan,{strategy,nextRevision:revision(after)});
  }
  const hashes=ownership(raw,manifest);
  for (const path of templates) {
    const text=source.read(path);
    if (text===null || raw && hashes[path]!==revision(text)) invalid(path);
    if (!portable) {
      const errors=[];
      sectionsOf(markdown(text.replace(/^\uFEFF/,"")),planTitles,errors);
      if (errors.length) invalid(path);
    }
    const after=portable && split(text,schema,true).meta.schemaVersion===2 ? text : convert(text,schema);
    assertTemplate(after,schema,portable);
    update(path,after);
    if (raw) hashes[path]=revision(after);
  }
  if (raw) update(manifest,JSON.stringify({format:1,version,hashes},null,2)+"\n");
  const reread=catalog(storage,undefined,undefined,undefined,next);
  for (const p of plans) {
    const candidate=reread.find(e=>e.record.path===p.path)?.record;
    if (!candidate || candidate.id!==p.id || candidate.status!==p.status ||
        revision(candidate.text)!==(p.nextRevision ?? p.revision) ||
        !same(planLinkIssues(next,p.path,candidate.text,[]),p.diagnostics)) invalid(p.path);
  }
  const filesChanged=[...changes.values()];
  summary.changes=filesChanged.map(({path,before,after})=>({path,before:before===null ? null : revision(before),after:revision(after)}));
  summary.previewDigest=hash([summary,map,trusted]);
  return {summary,files:filesChanged};
}
