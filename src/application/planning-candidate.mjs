import { check, v4Shape } from "../core/composition.js";
import { validStageFiles } from "../core/diagnostics.js";
import { deliveryKind } from "../core/strategy.js";
import { revision } from "../markdown/entities.mjs";
import { empty, markdown } from "../markdown/parser.mjs";
import { inspectResults } from "./draft-results.js";
import { blocked, hash, unknown } from "./enroll.mjs";
import { normalizeConstraints } from "./planning-input.mjs";

const fields = ["name","slug","issue","scope","base","passport","schemaVersion","composition","sections","stageFiles"];
const record = value => value && typeof value==="object" && Object.getPrototypeOf(value)===Object.prototype;
const only = (obj,keys) => record(obj) && Object.keys(obj).every(key=>keys.includes(key));
const line = value => typeof value==="string" && value.trim() && !/[\x00-\x1f|\[\]]/.test(value);
const version = obj => !Object.hasOwn(obj,"schemaVersion") || obj.schemaVersion===4;

export function normalizeCandidate(input) {
  if (!only(input,fields) || !version(input) || !line(input.name) || !line(input.issue) ||
      typeof input.slug!=="string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.slug) ||
      ["scope","base"].some(key=>key in input && !line(input[key])) ||
      "stageFiles" in input && (!record(input.stageFiles) || !validStageFiles(input.stageFiles)) ||
      "passport" in input && !only(input.passport,["owner","participants","reviewDate"]) ||
      !record(input.sections) || !Object.values(input.sections).every(v=>typeof v==="string")) return;
  if ("composition" in input) {
    if (!record(input.composition) || !version(input.composition)) return;
    const {schemaVersion,...composition} = input.composition;
    try { check(composition,v4Shape); }
    catch { return; }
  }
  return {...input,name:input.name.trim(),issue:input.issue.trim()};
}

const prefix = language => language==="en" ? "Related issue — " : "Связь — ";
const labels = text => [...text.matchAll(/^[ \t]*(?:Связь|Related issue)[ \t]*—[ \t]*(.*)$/gmiu)];
const goalText = sections => sections.goal?.replaceAll("\r\n","\n").trim() ?? "";
const hasGoal = text => !empty(markdown(text).map(part=>part.body).join("\n").trim());

function decorate(candidate,language,issueSection) {
  const {sections,issue} = candidate;
  if (issueSection==="passport") return candidate;
  const goal = goalText(sections), label = prefix(language)+issue;
  const count = labels(goal).length;
  if (count) {
    if (count!==1 || !goal.startsWith(label+"\n\n") || !hasGoal(goal.slice(label.length))) return;
    return candidate;
  }
  if (!hasGoal(goal)) return;
  return {...candidate,sections:{...sections,goal:label+"\n\n"+sections.goal}};
}

// Повторно используется для сверки прочитанного документа после записи.
export function documentIssue(plan,issueSection) {
  const text = issueSection==="goal" ? goalText(plan.sections) : plan.sections[issueSection];
  if (!text) return;
  if (issueSection==="passport") {
    const matches = [...text.matchAll(/^[ \t]*- \*\*Связано:\*\*[ \t]*(.*)$/gm)];
    if (matches.length===1) return matches[0][1].trim();
    return;
  }
  const found = labels(text);
  if (found.length!==1 || found[0].index!==0 || !text.startsWith(found[0][0]+"\n\n") ||
      !hasGoal(text.slice(found[0][0].length))) return;
  return found[0][1].trim();
}

function agrees(constraints,candidate,plan) {
  const actual = plan.composition;
  if (candidate.name!==plan.title || !plan.id.endsWith("-"+candidate.slug.toUpperCase()) ||
      constraints.name!==undefined && constraints.name!==plan.title ||
      constraints.issue!==undefined && constraints.issue!==candidate.issue ||
      constraints.schema!==undefined && constraints.schema!==actual.schema ||
      constraints.type!==undefined && constraints.type!==actual.type) return false;
  const requested = candidate.composition?.execution?.maxParallel;
  if (requested!==undefined && requested!==actual.execution.maxParallel) return false;
  for (const section of ["strategy","execution","review","acceptance"]) {
    for (const [key,value] of Object.entries(constraints[section] ?? {})) {
      const field = key==="kind" ? deliveryKind(actual.strategy) : actual[section][key];
      if (value!==field) return false;
    }
  }
  return true;
}

export function candidateDigest({requestId,candidateGeneration},{inputHash,contextDigest,builderDigest}) {
  return hash({requestId,candidateGeneration,inputHash,contextDigest,builderDigest});
}

export async function inspectCandidate(base,api,row,input,scope) {
  if (!only(input,["constraints","candidate"])) return blocked("INVALID_CANDIDATE");
  const {catalog,contextDigest} = scope;
  const constraints = normalizeConstraints(catalog,input.constraints);
  if (hash(constraints)!==row.constraintsDigest) return blocked("CONSTRAINTS_CHANGED");
  const candidate = normalizeCandidate(input.candidate);
  if (!candidate) return blocked("INVALID_CANDIDATE");
  const schema = candidate.composition?.schema ?? catalog.defaults.schema ?? catalog.schema;
  const issueSection = catalog.planning.profiles[schema]?.issueSection;
  if (!issueSection) return blocked("INVALID_SCHEMA");
  const language = base.settings.project?.language;
  const builderInput = decorate(candidate,language,issueSection);
  if (!builderInput) return blocked("ISSUE_MISMATCH");
  const result = await api.builder.preview(builderInput);
  scope.guardActor();
  if (result.status!=="READY") return {status:result.status,reasons:result.reasons};
  if (result.actor!==scope.actor) return unknown("ACTOR_CHANGED");
  const {id,path,text,files,localRevision,warnings,digest:builderDigest} = result;
  const {parsed:{plan,diagnostics},profile} = api.resolveDocument(text);
  if (!plan || plan.schemaVersion!==4 || diagnostics.length || id!==plan.id || revision(text)!==localRevision)
    return blocked("INVALID_DOCUMENT");
  const restrictions = new Set(result.restrictions);
  const enterprise = profile.family==="enterprise";
  if (issueSection!==(enterprise?"passport":"goal") || documentIssue(plan,issueSection)!==candidate.issue ||
      !enterprise && !goalText(plan.sections).startsWith(prefix(language)+candidate.issue+"\n\n"))
    restrictions.add("ISSUE_MISMATCH");
  if (!agrees(constraints,candidate,plan)) restrictions.add("CONSTRAINTS_MISMATCH");
  inspectResults(plan,enterprise,restrictions);
  const inputHash = hash({constraints,candidate});
  const proof = {inputHash,contextDigest,builderDigest};
  const canCreate = result.canCreate===true && !restrictions.size;
  const sentDay = new Intl.DateTimeFormat("sv-SE").format(row.sentAt).replaceAll("-","");
  const contextChanged = row.contextDigest!==contextDigest || !id.startsWith("PLAN-"+sentDay+"-");
  const view = {state:"candidate",id,path,revision:localRevision,text,files,composition:plan.composition,
    warnings,canCreate,restrictions:[...restrictions],contextChanged,
    ...(canCreate && {digest:candidateDigest(row,proof)})};
  return {status:"READY",value:{view,scope,builderInput, ...proof,id,revision:localRevision,issueSection,
    issueDigest:hash([issueSection,builderInput.issue])}};
}
