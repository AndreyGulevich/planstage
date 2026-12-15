import { safe } from "../config/roots.mjs";
import { checkConnection, checkRegistryState } from "../core/registry.js";
import { version } from "../index.mjs";
import { checkIndependentSlots, gitIdentity, hasLocalSnapshot, withInitClaim } from "../storage/git-files.mjs";
import { localRegistry, readBinding, writeBinding } from "../storage/git-registry.js";
import { checkedRegistry } from "../storage/registry.js";
import { apply, missing } from "../storage/setup.mjs";
import { clearTemps, read, temporaryPath, withInitLock } from "../storage/transactions.mjs";
import { resolveDocument } from "./document.js";
import { activeDraft, blocked, classifyPlan, hash, inventory, success, unknown } from "./enroll.mjs";
import { inspectIndependent } from "./independent-start.js";
import { installation } from "./installation.js";

class InitError extends Error {}

function confirm(options, revision) {
  if (options.revision !== undefined && options.revision !== revision)
    throw new InitError("Редакция изменилась, повторите --dry-run");
}

function filesOnly(files, root, options, reason) {
  const {report, inputs, changes} = files;
  const revision = hash([report.revision, reason]);
  confirm(options,revision);
  if (!report.dryRun && !report.conflicts.length) apply(root,report.dirs,changes,inputs);
  return {...report, revision, registry:{action:"none", status:"READY", reasons:[reason],
    ...(reason==="GIT_REQUIRED" && {message:"Реестр доступен в Git. После git init повторите planstage init."})}};
}

function catalogAt(root, files, independent, drafts) {
  if (independent) {
    const inspection = inspectIndependent(root,files.settings);
    const documents = inspection.plans.map(({id,path,revision,schemaVersion})=>[id,path,revision,schemaVersion]);
    return {inspection,documents,legacy:{}};
  }
  const definitions = [], archived = drafts ? [] : undefined;
  const api = {parse(text) {
    const {parsed,definitionsSha256,profile,policy} = resolveDocument(root,text);
    definitions.push(hash([definitionsSha256,profile,policy]));
    if (drafts && parsed.plan?.schemaVersion!==2 &&
        (!policy || !activeDraft(parsed.plan) && !(parsed.plan?.schemaVersion===4 &&
          parsed.plan.composition?.ownership && files.settings.coordination?.mode==="single-owner" &&
          !parsed.diagnostics.length)))
      throw Error("INIT_NOT_DRAFT");
    return parsed;
  }};
  return {...inventory({root,settings:files.settings,api},!files.installed && !drafts,archived),definitions,archived};
}

function checkCatalog(snapshot, {documents, legacy}, drafts) {
  for (const [id,path,,format] of documents) {
    if (format===2 ? classifyPlan(snapshot,id,path)!=="legacy" || snapshot.state.legacy[id].scope!==legacy[id].scope
      : drafts ? snapshot.state.legacy[id] : classifyPlan(snapshot,id,path)!=="managed") return blocked("UNTRACKED_PLAN");
  }
}

function register(snapshot, project, clone, tracked) {
  const state = snapshot.version ? structuredClone(snapshot.state) : {
    project, phase:"active", legacy:{}, migrated:[], tracked, clones:[],
    bases:{}, assignments:[], counters:{}, open:{}, history:[],
  };
  state.clones.push(clone);
  return state;
}

// В привязке до активации сохраняем входы для повторного расчёта установщиком.
// Список команд для записи не читаем из журнала. Даже при частичной установке
// сверяем каждый файл с обеими редакциями до первой следующей записи.
function originalFiles(files) {
  return {inputs:files.changes.map(({path,before})=>[path,before]), dirs:files.report.dirs};
}

function inspectFiles(root, files, recovering, final=false) {
  const after = new Map(files.changes.map(file=>[file.path,file.after]));
  const inputs = new Map(), changes = [];
  for (const [path,before] of files.inputs) {
    const current = read(root,path);
    const expected = after.get(path) ?? before;
    if (current!==before && (!recovering || current!==expected) || final && current!==expected)
      throw Error("INIT_FILES_CHANGED");
    inputs.set(path,current);
  }
  for (const change of files.changes) if (inputs.get(change.path)!==change.after) changes.push(change);
  const dirs = missing(root,files.report.dirs);
  if (final && dirs.length || !recovering && dirs.length!==files.report.dirs.length) throw Error("INIT_FILES_CHANGED");
  return {inputs, changes, dirs};
}

async function connect(ctx, files, binding, identity, check, project) {
  const {root,options,prepare} = ctx;
  const drafts = options.importDrafts;
  const pending = binding?.intent;
  const external = !!options.registry;
  const raw = options.registry ?? localRegistry(root,project);
  const {source} = raw;
  let committing = false;
  const registry = checkedRegistry(raw,source,()=>{
    if (committing) verify(true);
  });
  const unavailable = reason=>ctx.result(unknown(reason));
  if (binding && (binding.project!==project || binding.external!==external || binding.source!==source) ||
      raw.supportsV3Snapshot!==true || typeof raw.lookup!=="function" || typeof raw.apply!=="function")
    return unavailable("REGISTRY_UNAVAILABLE");

  const clone = identity.clone, worktree = hash(identity);
  const prior = pending ? pending.prior : binding;
  if (pending && (pending.worktree!==worktree || binding.active || pending.files!==files.report.revision ||
      pending.id!=="init-"+pending.revision || !/^[a-f0-9]{64}$/.test(pending.revision)))
    return unavailable("INIT_INPUT_CHANGED");
  inspectFiles(root,files,!!pending);
  const catalog = catalogAt(root,files,options.independent,drafts);
  const review = catalog.inspection;
  if (review) {
    ctx.registry = {action:"independent",project,plans:review.plans,
      message:"Резервирование файлов и назначения из других клонов здесь не видны."};
    if (review.status!=="READY") return ctx.result(review);
  }
  const snapshot = await registry.read(project);
  if (snapshot.protocol!==3) return ctx.result(blocked("LEGACY_REGISTRY"));
  if (snapshot.version) {
    checkRegistryState(snapshot);
    if (!!snapshot.state.draftsOnly !== !!drafts) return ctx.result(blocked("INCOMPATIBLE_REGISTRY"));
    if (snapshot.state.phase!=="active") return unavailable("FROZEN");
    const denied = checkCatalog(snapshot,catalog,drafts);
    if (denied) return ctx.result(denied);
  }
  if (prior) checkConnection(snapshot,prior,clone);
  const saved = pending && !prior ? await registry.lookup(project,pending.id) : null;
  if (pending && (snapshot.scope!==pending.scope || snapshot.version<pending.version ||
      hash(snapshot.operations[pending.id]??null)!==hash(saved))) return unavailable("INIT_SOURCE_CHANGED");
  if (saved && (saved.kind!=="init" || saved.inputDigest!==pending.revision || saved.status!=="READY" ||
      saved.scope!==snapshot.scope || saved.version!==pending.version+1)) return unavailable("INIT_OPERATION_CHANGED");
  if (!prior && !saved && snapshot.version && (!external || snapshot.state.clones.includes(clone)))
    return unavailable("REGISTRY_UNAVAILABLE");
  if (!snapshot.version && catalog.documents.length && !review && !drafts)
    return ctx.result({...blocked("INDEPENDENT_REQUIRED"),
      message:"Подключите общий источник или для черновиков без результатов выполните init --independent --dry-run."});

  const action = drafts && !prior ? "import-drafts" : review ? "independent" : prior ? "reuse" : saved ? pending.action : snapshot.version ? "attach" : "create";
  const active = prior ?? {format:3, project, source, external, active:true, origin:worktree, ...(drafts && {draftsOnly:true})};
  const digest = saved ? pending.snapshot : snapshot.digest;
  const revision = hash([action,worktree,active,files.report.revision,catalog,digest]);
  if (pending && (saved || digest===pending.snapshot) && revision!==pending.revision)
    return unavailable("INIT_INPUT_CHANGED");
  // Пока восстанавливали файлы, другой клон мог обновить общий реестр.
  // Смена версии требует нового подтверждения. Проект, источник, клон и
  // все документы уже сверены с актуальным снимком выше.
  if (pending && !saved && digest!==pending.snapshot) {
    if (snapshot.version<=pending.version || !external) return unavailable("INIT_SOURCE_CHANGED");
    if (!options.dryRun && options.revision===undefined) return ctx.result(blocked("STALE_PREVIEW"));
  }
  const id = "init-"+revision;
  const state = !prior && !saved && register(snapshot,project,clone,review ? review.plans.map(p=>p.id) : []);
  if (state && drafts && !snapshot.version) {
    state.draftsOnly = true;
    state.legacy = catalog.legacy;
    state.tracked = catalog.documents.filter(row=>row[3]===4).map(row=>row[0]);
  }
  const operation = !prior && !saved ? {project,id,kind:"init",inputDigest:revision,
    expectedVersion:snapshot.version,payload:{state}} : null;
  const intent = {id,revision,worktree,prior,action,scope:snapshot.scope,snapshot:digest,
    operation:operation ? hash(operation) : pending?.operation ?? null,
    version:saved ? pending.version : snapshot.version, files:files.report.revision, original:originalFiles(files)};
  const intended = {...active, active:false, intent};
  const proposed = {action,project,protocol:3};
  ctx.registry = {...ctx.registry,...proposed};
  if (drafts) ctx.registry.message = files.settings.coordination?.mode==="single-owner"
    ? "Новые планы enterprise v4 ведёт их владелец в GitLab. Назначения недоступны."
    : "Локальные черновики v4. Назначения и допуск к реализации недоступны.";
  if ((review || drafts && !prior) && !options.dryRun && options.revision===undefined) {
    ctx.report = {...files.report,revision:""};
    return ctx.result(blocked("REVISION_REQUIRED"));
  }
  ctx.report = {...files.report,revision};
  confirm(options,revision);
  let current = binding;
  function guard() {
    check();
    if (hash(gitIdentity(root))!==worktree || hash(readBinding(root))!==hash(current) ||
        raw.source!==source || raw.supportsV3Snapshot!==true || raw.protocol!==1)
      throw Error("INIT_SOURCE_CHANGED");
  }
  function verify(final) {
    guard();
    if (!current && hasLocalSnapshot(identity)) throw Error("INIT_REGISTRY_TRACES");
    if (review || drafts && !prior) checkIndependentSlots(identity,project,!!current);
    const planned = prepare(root,intent.original);
    if (planned.report.revision!==intent.files || hash(catalogAt(root,planned,options.independent,drafts))!==hash(catalog))
      throw Error("INIT_INPUT_CHANGED");
    return inspectFiles(root,files,!!pending || final,final);
  }
  const decision = ctx.result(success({}));
  if ((await registry.read(project)).digest!==snapshot.digest) return unavailable("INIT_SOURCE_CHANGED");
  const next = verify(false);
  if (options.dryRun || prior && !pending && !next.dirs.length && !next.changes.length) return decision;
  if (pending) clearTemps(root,files.changes,pending.id,false,guard);
  const temporary = file=>temporaryPath(file.path,id,files.changes.indexOf(file));
  if (files.changes.some(file=>read(root,temporary(file))!==null)) return unavailable("INIT_TEMP_CHANGED");
  if (hash(intended)!==hash(binding)) writeBinding(root,intended,binding);
  current = intended;
  apply(root,next.dirs,next.changes,next.inputs,guard,file=>safe(root,temporary(file)));
  verify(true);
  if (operation) {
    committing = true;
    const result = await registry.apply(operation);
    committing = false;
    if (result.status!=="READY") return ctx.result({status:result.status,reasons:result.reasons});
  }
  const outcome = prior ? null : await registry.lookup(project,id);
  const latest = await registry.read(project);
  checkConnection(latest,active,clone);
  if (latest.protocol!==3 || latest.scope!==snapshot.scope || latest.state.phase!=="active" ||
      prior && latest.digest!==snapshot.digest ||
      !prior && (!outcome || outcome.status!=="READY" || outcome.kind!=="init" ||
        outcome.inputDigest!==revision || outcome.scope!==latest.scope || outcome.version!==intent.version+1 ||
        hash(latest.operations[id]??null)!==hash(outcome)) ||
      checkCatalog(latest,catalog,drafts)) return unavailable("INIT_OPERATION_CHANGED");
  verify(true);
  writeBinding(root,active,intended);
  current = active;
  verify(true);
  return decision;
}

async function run(ctx,identity,check) {
  const {root,options,prepare} = ctx;
  const binding = readBinding(root);
  const pending = binding?.intent;
  const state = installation(root,options.registry);
  if (state.kind==="legacy") throw new InitError("LEGACY_REGISTRY");
  if (binding && binding.format!==3 || binding && !binding.active && !pending)
    return ctx.result(unknown("REGISTRY_UNAVAILABLE"));
  if (options.importDrafts && (!identity || options.registry || options.independent || binding && !binding.draftsOnly) ||
      binding?.draftsOnly && !options.importDrafts)
    return ctx.result(blocked("IMPORT_DRAFTS_REQUIRED"));
  let files;
  try { files = prepare(root,pending?.original); }
  catch (error) {
    if (pending || state.kind==="uncertain") return ctx.result(unknown("INIT_INPUT_CHANGED"));
    throw new InitError(error.message,{cause:error});
  }
  ctx.report = files.report;
  if (files.report.conflicts.length)
    return ctx.result(pending || state.kind==="uncertain" && binding ? unknown("INIT_INPUT_CHANGED") : blocked("FILE_CONFLICT"));
  const sibling = binding?.active && binding.origin && binding.origin!==hash(identity) && !files.installed;
  if (state.kind==="uncertain" && !pending && !sibling && !(options.importDrafts && !binding && !files.installed)) {
    if (options.independent && !binding && identity && !options.registry) {
      const review=inspectIndependent(root,files.settings);
      if (review.status!=="READY") return ctx.result({...review,action:"independent"});
    }
    return ctx.result(unknown("REGISTRY_UNAVAILABLE"));
  }
  const configured = files.settings.composition?.projectId;
  if (options.projectId!==undefined && configured!==undefined && options.projectId!==configured)
    throw new InitError("projectId не совпадает с composition.projectId");
  if (options.independent && (options.registry || !identity || binding && pending?.action!=="independent"))
    return ctx.result(blocked("INDEPENDENT_UNAVAILABLE"));
  if (!options.independent && pending?.action==="independent") return ctx.result(blocked("INDEPENDENT_REQUIRED"));
  if (state.kind==="local-v2" && !options.independent && !options.importDrafts || !identity) {
    const reason = state.kind==="local-v2" ? "LOCAL_V2" : "GIT_REQUIRED";
    if (options.registry) return ctx.result(blocked(reason));
    return filesOnly(files,root,options,reason);
  }
  const project = configured ?? options.projectId ?? binding?.project ?? "local-"+identity.clone;
  return connect(ctx,files,binding,identity,check,project);
}

export async function initialize(directory, options, prepare) {
  const {registry,projectId,independent} = options;
  if (registry!==undefined && (!registry || projectId===undefined) ||
      projectId!==undefined && (typeof projectId!=="string" || !projectId.trim() || /[\0\n\r]/.test(projectId)))
    throw Error("Укажите явный projectId для реестра");
  if (options.importDrafts!==undefined && typeof options.importDrafts!=="boolean") throw Error("Проверьте importDrafts");
  if (independent!==undefined && typeof independent!=="boolean") throw Error("Проверьте independent");
  return withInitLock(directory,async (root,check)=>{
    const ctx = {root,options,prepare,registry:{action:"none"},
      report:{version,revision:"",dryRun:!!options.dryRun,files:[],dirs:[],conflicts:[]},
      result(decision) { return {...this.report,registry:{...this.registry,...decision}}; }};
    try {
      const identity = check && gitIdentity(root);
      if (!identity || options.dryRun)
        return await run(ctx,identity,check);
      return await withInitClaim(identity,()=>run(ctx,identity,check));
    } catch (error) {
      if (error instanceof InitError) throw error;
      return ctx.result(unknown(/^INIT_/.test(error.message)?error.message:"REGISTRY_UNAVAILABLE"));
    }
  });
}
