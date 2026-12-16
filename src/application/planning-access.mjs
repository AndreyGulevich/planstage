import { realpathSync, statSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { version } from "../index.mjs";
import { planningExecutable, probePlanningCli } from "../providers/codex-rpc.mjs";
import { catalog as documents } from "../storage/catalog.js";
import { gitIdentity, worktreeKey } from "../storage/git-files.mjs";
import { readGitState } from "../storage/git-registry.js";
import { position, read, worktreeId } from "../storage/transactions.mjs";
import { actorContext, actorEnvironment } from "./actor.mjs";
import { blocked, checkCreateHead, environment, hash, unknown } from "./enroll.mjs";
import { installation, refusal } from "./installation.js";

const actions = ["preview", "create", "status", "cancel", "reconcile"];
const installationId = hash([version, realpathSync(new URL("../../bin/planstage.mjs", import.meta.url))]);
const ready = value => ({status:"READY",value});

function policy(base) {
  const {provider,settings,trusted,storage:{configRevision,hooks}} = base;
  const methods = (obj,keys) => keys.filter(key => typeof obj?.[key] === "function");
  const identifier = value => typeof value === "string" ? value : undefined;
  return hash({
    settings, trusted, configRevision,
    provider: provider && {
      type:identifier(provider.type), project:identifier(provider.project),
      methods:methods(provider,["inspect","capture","branchHead"]),
    },
    hooks:methods(hooks,["verifyChecks","verifySeries","closure","unstarted","classify","transition","deliveryTransition"]),
  });
}

function owner(root, binding, selected, identity = gitIdentity(root)) {
  const worktree = hash([identity.clone,worktreeKey(identity),realpathSync(root)]);
  const ownerScopeDigest = hash([worktree,binding,selected.actorDigest]);
  return {ownerScopeDigest,worktree,identity};
}

function sameOwner(row, selected, digest) {
  return row.actor === selected.actor && row.actorSource === selected.actorSource &&
    row.actorDigest === selected.actorDigest && row.ownerScopeDigest === digest;
}

/** @param {import("../storage/planning-journal.mjs").PlanningRow} row */
export function checkPlanningOwner(base,row) {
  const selected = actorContext(base), {identity,binding} = readGitState(base.root);
  if (!binding?.active || binding.format !== 3 ||
      base.settings.composition?.projectId && base.settings.composition.projectId !== binding.project ||
      !sameOwner(row,selected,owner(base.root,binding,selected,identity).ownerScopeDigest))
    throw Error("PLANNING_OWNER_CHANGED");
  // До создания плана статус и отмена доступны без Desktop и сетевого запроса. Адаптер
  // всё равно должен соответствовать действующей привязке рабочего проекта.
  if (binding.external !== !!base.adapter || binding.external &&
      (base.adapter.source !== binding.source || base.adapter.protocol !== 1 || base.adapter.supportsV3Snapshot !== true))
    throw Error("REGISTRY_UNAVAILABLE");
}

function start(base,prior) {
  const state = installation(base.root,base.adapter);
  const denied = refusal(state);
  if (denied) return denied;
  if (state.kind !== "connected" || state.binding.format !== 3) return blocked(state.reason);
  const missingHead = checkCreateHead(base.root);
  if (missingHead) return blocked("HEAD_REQUIRED");
  const selected = actorContext(base);
  if (!["worktree","selected"].includes(selected.actorSource)) return unknown("ACTOR_SELECTION_INVALID");
  // Смена выбора, замеченная после любого ожидания, необратима для этого вызова.
  let invalid = false;
  function guardActor() {
    if (invalid) throw Error("ACTOR_CHANGED");
    try { selected.guardActor(); }
    catch (error) { invalid = true; throw error; }
  }
  async function observe(promise) {
    try { return await promise; }
    finally { guardActor(); }
  }
  const env = actorEnvironment(environment(base),{...selected,guardActor});
  const area = owner(base.root,env.binding,selected);
  if (prior && !sameOwner(prior,selected,area.ownerScopeDigest)) return blocked("PLANNING_OWNER_CHANGED");
  if ((prior?.lastPhase ?? prior?.phase) === "writing") return unknown("WRITE_UNCERTAIN");
  const git = position(base.root);
  if (prior && prior.scopeDigest !== hash([area.ownerScopeDigest,git.branch,prior.desktopDigest]))
    return blocked("PLANNING_SCOPE_CHANGED");
  function capabilities() {
    return {
      protocol:1,actions:[...actions],installationId,worktree:area.worktree,
      project:env.project,registrySource:env.binding.source,registryFormat:3,
      actor:selected.actor,actorSource:selected.actorSource,policyDigest:policy(base),
    };
  }
  async function snapshot() {
    guardActor();
    const snap = await observe(env.registry.read(env.project));
    if (env.registry.protocol !== 1 || env.registry.supportsV3Snapshot !== true || snap.protocol !== 3)
      throw Error("REGISTRY_UNAVAILABLE");
    if (snap.state.phase !== "active") throw Error("FROZEN");
    env.guard();
    if (!isDeepStrictEqual(git,position(base.root)) ||
        area.ownerScopeDigest !== owner(base.root,env.binding,selected).ownerScopeDigest)
      throw Error("INPUT_CHANGED");
    return snap;
  }
  return ready({selected:{...selected,guardActor},git,area,observe,capabilities,snapshot});
}

function failure(error) {
  const code = error.message;
  if (["LEGACY_REGISTRY","PLANNING_UNAVAILABLE","PLANNING_CLI_MISMATCH","PLANNING_SCOPE_CHANGED"].includes(code))
    return blocked(code);
  if (["ACTOR_SELECTION_INVALID","ACTOR_CHANGED","FROZEN","STALE_SNAPSHOT","INPUT_CHANGED",
    "PLANNING_CLI_UNAVAILABLE","CODEX_UNAVAILABLE","CATALOG_UNAVAILABLE"].includes(code)) return unknown(code);
  return unknown("REGISTRY_UNAVAILABLE");
}

/** @returns {Promise<import("./codex-types.js").Result<import("./planning-types.js").PlanningCliCapabilities>>} */
export async function planningCliCapabilities(base) {
  try {
    const access = start(base);
    if (access.status !== "READY") return access;
    await access.value.snapshot();
    access.value.selected.guardActor();
    return ready(access.value.capabilities());
  } catch (error) { return failure(error); }
}

function commands({root,desktop}) {
  function resolve(command) {
    const path = planningExecutable(root,command);
    if (!path) throw Error("PLANNING_UNAVAILABLE");
    const {dev,ino,size,mtimeNs,ctimeNs} = statSync(path,{bigint:true});
    return {command,path,stamp:[dev,ino,size,mtimeNs,ctimeNs].join("/")};
  }
  return {check:resolve(desktop.checkCommand),planning:resolve(desktop.planningCommand)};
}

// Подтверждение уже записанного результата не требует разрешения на
// новую отправку, но остаётся в исходном профиле и установке.
export async function checkPlanningProfile(base,row) {
  const {profileHash,permissions}=await base.desktop.probe();
  checkPlanningOwner(base,row);
  if (row.desktopDigest!==hash({profileHash,permissions,cli:commands(base),installationId}))
    throw Error("PLANNING_SCOPE_CHANGED");
}

async function desktopAccess(base,observe,expected) {
  if (!base.desktop) throw Error("PLANNING_UNAVAILABLE");
  const cap = await observe(Promise.resolve().then(()=>base.desktop.probe()).catch(()=>{
    throw Error("CODEX_UNAVAILABLE");
  }));
  if (cap?.canPlan !== true || cap.canOpen !== true || cap.canImplement !== true || cap.canDiscuss !== true ||
      cap.permissions !== "desktop-current" || typeof cap.profileHash !== "string" || !/^[a-f0-9]{64}$/.test(cap.profileHash))
    throw Error("PLANNING_UNAVAILABLE");
  const {profileHash,permissions} = cap, cli = commands(base);
  const answer = await observe(probePlanningCli(cli.planning.path,base.root));
  if (answer?.status === "UNKNOWN") throw Error("PLANNING_CLI_UNAVAILABLE");
  if (!Array.isArray(answer?.value?.actions) ||
      !isDeepStrictEqual(answer.value.actions.toSorted(),actions.toSorted()) ||
      !isDeepStrictEqual(answer,ready({...expected,actions:answer.value.actions})) ||
      !isDeepStrictEqual(cli,commands(base))) throw Error("PLANNING_CLI_MISMATCH");
  const desktopDigest = hash({profileHash,permissions,cli,installationId});
  return {cli,desktopDigest,profileHash,permissions,planningCommand:cli.planning.command};
}

// Обход не захватывает блокировку повторно. В снимок входят и ручные изменения индексов.
function inventory(storage) {
  const issues = [], indexes = new Set();
  const entries = documents(storage,undefined,undefined,issues,undefined,indexes,true);
  if (issues.some(issue=>issue.code !== "MISSING_DIRECTORY")) throw Error("CATALOG_UNAVAILABLE");
  return hash([entries.map(({record})=>[record.scope,record.path,hash(record.text)]),
    [...indexes].sort().map(path=>[path,read(storage.root,path)]),issues]);
}

function beforeRegistration(base,snap,attempt,selected,identity) {
  const {operationId:id,registration} = attempt;
  const op = snap.state.open[id], receipt = snap.operations[registration?.id];
  if (!registration || registration.id !== "open:"+hash(id) || registration.expectedVersion !== snap.version-1 ||
      !op || op.operationId !== id || op.kind !== "builderCreate" || op.actor !== selected.actor ||
      op.plan !== attempt.planId || op.localRevision !== attempt.revision || op.inputDigest !== attempt.inputDigest ||
      op.worktree !== worktreeId(base.root,identity.dir) || op.exclusive !== true ||
      receipt?.kind !== "open" || receipt.status !== "READY" || receipt.version !== snap.version ||
      receipt.inputDigest !== hash(op)) throw Error("REGISTRATION_CHANGED");
  // Обратим только нашу регистрацию. Все остальные байты предыдущего снимка должны совпасть.
  const {digest,...previous} = structuredClone(snap);
  delete previous.operations[registration.id];
  delete previous.state.open[id];
  previous.version--;
  return hash(previous);
}

/**
 * @param {import("../storage/planning-journal.mjs").PlanningRow} [prior]
 * @returns {Promise<import("./codex-types.js").Result<import("./planning-types.js").PlanningScope>>}
 */
export async function planningAccess(base,api,prior) {
  try {
    const access = start(base,prior);
    if (access.status !== "READY") return access;
    const {selected,git,area,observe,capabilities,snapshot} = access.value;
    const {ownerScopeDigest} = area;
    async function inspect(attempt,phase) {
      const expected = capabilities(), disk = inventory(base.storage);
      const snap = await snapshot();
      const catalog = await observe(api.builder.catalog());
      if (catalog.registry.state !== "connected" || catalog.protocol !== 3) throw Error("CATALOG_UNAVAILABLE");
      const desktop = await desktopAccess(base,observe,expected);
      const scopeDigest = hash([ownerScopeDigest,git.branch,desktop.desktopDigest]);
      if (prior && (prior.desktopDigest !== desktop.desktopDigest || prior.scopeDigest !== scopeDigest))
        throw Error("PLANNING_SCOPE_CHANGED");
      const current = await snapshot();
      if (current.digest !== snap.digest || !isDeepStrictEqual(expected,capabilities()) ||
          disk !== inventory(base.storage)) throw Error("STALE_SNAPSHOT");
      const registry = phase === "beforeCommit"
        ? beforeRegistration(base,current,attempt,selected,area.identity)
        : current.digest;
      const contextDigest = hash([git.head,expected.policyDigest,catalog,disk,registry]);
      if (prior && prior.sentAt === undefined && prior.contextDigest !== contextDigest)
        throw Error("INPUT_CHANGED");
      return {...desktop,catalog,scopeDigest,contextDigest};
    }
    // Пока читали последний снимок, адаптер мог сменить команду или сам исполняемый файл.
    function checked({cli,...scope}) {
      selected.guardActor();
      if (!isDeepStrictEqual(cli,commands(base))) throw Error("PLANNING_CLI_MISMATCH");
      return scope;
    }
    const initial = await inspect();
    const original = checked(initial);
    const policyDigest = policy(base);
    function guardRegistration() {
      selected.guardActor();
      if (!isDeepStrictEqual(initial.cli,commands(base)) || policy(base)!==policyDigest ||
          !isDeepStrictEqual(git,position(base.root))) throw Error("INPUT_CHANGED");
    }
    async function guard(attempt,phase) {
      selected.guardActor();
      if (attempt && !["beforeRegister","beforeCommit"].includes(phase)) throw Error("INVALID_WRITE_PHASE");
      const current = checked(await inspect(attempt,phase));
      if (current.scopeDigest !== original.scopeDigest || current.contextDigest !== original.contextDigest)
        throw Error("INPUT_CHANGED");
    }
    return ready({...selected,...git,...original,ownerScopeDigest,guardRegistration,
      guard:()=>guard(),guardWriting:(attempt,phase)=>guard(attempt,phase)});
  } catch (error) { return failure(error); }
}
