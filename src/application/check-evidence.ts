import {snapshotDigest, type CheckFact, type CheckRequest} from "../core/delivery.js";
import type {Decision} from "../core/registry.js";
import {inspectChange, type ChangeRequest, type DeliveryProvider} from "./change-provider.js";
import {capturePlanReview} from "./readiness.mjs";
import {Blocked} from "../providers/gitlab.mjs";
import {agreement} from "../validation/snapshot.mjs";
import {markdown} from "../markdown/parser.mjs";
import {revision} from "../markdown/entities.mjs";

export type VerifyChecks = (request: CheckRequest) => Promise<CheckFact[]>;
interface PlanCapture {
  projectId:number;
  targetSha?:string;
  planTargetSha?:string;
  planText:string;
  headPlanText?:string;
  sources:{author?:number;stage:string;source:string;headSha:string;mergedSha:string;approvers:number[];
    pipeline:{id:number;sha:string;status:string}}[];
}
type Client = DeliveryProvider & {capture?: (input: object) => Promise<PlanCapture>};
type Environment = {storage?:{hooks?:{deliveryTransition?:unknown}}; project:string; root:string; verifyChecks?:VerifyChecks; provider?:Client};
type Requirement = {
  request:CheckRequest;
  independent?:boolean;
  single?:boolean;
  remote?:{agreement?:string;targetSha?:string;planTargetSha?:string;project:string; type:Client["type"]; projectId?:number;
    change?:ChangeRequest; enterprise?:boolean; capture?:{strategy?:{epic?:string};refs:{sha:string;source:string}[]}};
};
type Result = Decision & {digest?:string; requirements?:Requirement[]};
const id = (v:unknown):v is string => typeof v==="string" && !!v && v===v.trim() && !/[\r\n\0]/.test(v);
const hash = (value:unknown) => snapshotDigest(JSON.parse(JSON.stringify(value)));
const blocked = (reason:string):Decision => ({status:"BLOCKED",reasons:[reason]});
const missing = ():Decision => ({status:"UNKNOWN",reasons:["CHECK_EVIDENCE_REQUIRED"]});

// В журнал попадает адрес проверяемого изменения. При повторе обращаемся к
// клиенту заново, без сохранения токена, ответа API или локальных заявлений.
type ReviewGuard = () => boolean;
export function reviewValid(guards:ReviewGuard[]) {
  try { return guards.every(verify=>verify()); }
  catch { return false; }
}

async function remoteFacts(env:Environment,{request,remote,single}:Requirement,guards:ReviewGuard[]):Promise<CheckFact[]> {
  const {provider,root}=env;
  if (!remote) return [];
  if (!provider) throw Error();
  if (provider.type!==remote.type || provider.project!==remote.project) throw new Blocked("WRONG_PROVIDER");
  const source=provider.type;
  if (remote.capture) {
    if (!provider.capture) throw Error();
    const verified=single && remote.capture.strategy?.epic && env.storage?.hooks?.deliveryTransition
      ? await capturePlanReview(env,request.plan,remote.capture,guards) : undefined;
    const data:PlanCapture=verified?.data ?? await provider.capture({...structuredClone(remote.capture),comparePlanHead:true});
    const ref=remote.capture.refs[0]!, plan=data.sources?.[0];
    const positive=(n:number)=>Number.isSafeInteger(n) && n>0;
    if (!plan || typeof data.planText!=="string" || !positive(data.projectId) || !positive(plan.pipeline?.id) ||
        !Array.isArray(plan.approvers) || !plan.approvers.length || !Array.from(plan.approvers).every(positive) ||
        !/^[a-f0-9]{40}$/.test(plan.headSha)) throw Error();
    if (plan.stage!=="plan" || plan.source!==ref.source || plan.mergedSha!==ref.sha ||
        plan.pipeline.sha!==plan.headSha || plan.pipeline.status!=="success") throw new Blocked("WRONG_PLAN");
    // Согласованный MR может относиться к более раннему состоянию плана.
    if (single) {
      if (!remote.targetSha || data.targetSha!==remote.targetSha || data.planTargetSha!==remote.planTargetSha ||
          !remote.agreement || hash(agreement(markdown(data.planText),true))!==remote.agreement)
        throw new Blocked("WRONG_PLAN");
      if (!Number.isSafeInteger(plan.author) || !plan.author || plan.author<1) throw Error();
      if (!verified?.review && !plan.approvers.some(id=>id!==plan.author)) throw new Blocked("SELF_REVIEW");
    } else if (revision(data.planText)!==request.revision) return [];
    if (plan.headSha!==plan.mergedSha) {
      if (typeof data.headPlanText!=="string") return [];
      if (data.headPlanText!==data.planText) throw new Blocked("WRONG_PLAN");
    }
    const reviewers=verified?.review ? [verified.review.reviewer] : plan.approvers;
    const version=hash(verified ? [data.projectId,plan,verified.history] : [data.projectId,plan]);
    return reviewers.map((user:number)=>({...request,source,version,
      reviewer:String(user),result:"passed"}));
  }
  if (!remote.change || request.resultSha!==remote.change.merged) throw new Blocked("WRONG_CHANGE");
  const result=await inspectChange(provider,"check",remote.change,remote.enterprise?
    {root,config:{},enterprise:true,planStrategy:true}:undefined);
  if (result.status==="BLOCKED") throw new Blocked("CHECK_DENIED");
  if (result.status!=="READY" || !result.change) throw Error();
  const change=result.change;
  if (change.projectId!==remote.projectId) throw new Blocked("WRONG_PROJECT");
  const review=request.kind==="reviewStage";
  if (single && review) {
    if (!remote.enterprise || !Number.isSafeInteger(change.author) || !change.author || change.author<1) throw Error();
    if (change.author===change.approver) throw new Blocked("SELF_REVIEW");
  }
  if ((review ? change.approvalHead : change.runHead)!==change.head) return [];
  return [{...request,source,version:hash(change),result:"passed",...(review && {reviewer:String(change.approver)})}];
}

export async function checkEvidence(env:Environment, requirements:Requirement[], guards:ReviewGuard[]=[]):Promise<Result> {
  const versions:string[]=[];
  let incomplete=false;
  for (const spec of requirements) {
    const {request,independent}=spec;
    if (request.project!==env.project) return blocked("WRONG_PROJECT");
    const review=request.kind==="reviewPlan" || request.kind==="reviewStage";
    let facts:CheckFact[]=[];
    try {
      facts=await remoteFacts(env,spec,guards);
    } catch (error) {
      if (error instanceof Blocked) return blocked("CHECK_DENIED");
      incomplete=true;
    }
    // Одобрение клиента без перечня авторов само по себе не доказывает независимость.
    const ownerProof=spec.single && spec.remote?.type==="gitlab" && facts.length>0;
    let confirmed=facts.length>0 && (!independent || ownerProof===true);
    const remoteCount=facts.length;
    if (spec.single && request.kind==="reviewPlan" && !ownerProof) incomplete=true;
    if (env.verifyChecks) {
      try {
        const supplied=structuredClone(await env.verifyChecks({...request}));
        if (!Array.isArray(supplied)) incomplete=true;
        else facts.push(...supplied);
      } catch { incomplete=true; }
    }
    const authors=new Map<string,string>();
    for (const [index,f] of facts.entries()) {
      if (!f || typeof f!=="object") { incomplete=true; continue; }
      for (const key of ["project","plan","stage","kind","revision","resultSha"] as const) {
        if (f[key]===undefined && request[key]!==undefined) incomplete=true;
        else if (f[key]!==request[key]) return blocked("CHECK_MISMATCH");
      }
      if (f.result==="revoked" || f.result==="failed") return blocked("CHECK_DENIED");
      if (f.result!=="passed" || !id(f.version) || !["github","gitlab","ci"].includes(f.source) ||
          (review && !id(f.reviewer))) { incomplete=true; continue; }
      if (independent && index>=remoteCount) {
        if (!Array.isArray(f.authors) || !f.authors.length || !Array.from(f.authors).every(id)) { incomplete=true; continue; }
        if (f.authors.includes(f.reviewer!)) return blocked("SELF_REVIEW");
        const list=hash(f.authors.sort());
        if (authors.has(f.source) && authors.get(f.source)!==list) return blocked("AUTHOR_CONFLICT");
        authors.set(f.source,list);
      }
      if (index>=remoteCount) confirmed=true;
      // Локальные журналы разных клонов имеют разные project ID.
      // При повторе закрытия привязываем результат к одному проекту GitLab.
      versions.push(hash({...request,...(spec.single && {project:env.provider?.project}),
        source:f.source,version:f.version,result:f.result,
        ...(review && {reviewer:f.reviewer}),...(independent && index>=remoteCount && {authors:f.authors!})}));
    }
    if (!confirmed) incomplete=true;
  }
  if (!reviewValid(guards)) return blocked("CHECK_DENIED");
  return incomplete ? missing() : {status:"READY",reasons:[],digest:hash(versions.sort()),requirements};
}

export async function recheck(env:Environment,checks:Result,guards:ReviewGuard[]=[]) {
  if (!checks.requirements || !checks.digest) return missing();
  const next=await checkEvidence(env,checks.requirements,guards);
  return next.status==="READY" && next.digest!==checks.digest ? blocked("CHECK_CHANGED") : next;
}
