import { createGitlabProvider, createPlanStage, type DeliveryProvider } from "../index.js";
import { commandInstallation, installation, localInstallation, refusal } from "../application/installation.js";
import { actorId as validActor } from "../core/composition.js";
import { opId } from "../application/enroll.mjs";
import { parseOptions } from "./plans.mjs";

const actor = "[--actor NAME] [--operation-id ID]";
const stage = "ID --stage ST " + actor;
const version = " --assignment-version N";
const select = "[--preset ID] [--schema ID] [--type ID] [--composition JSON] [--stage-files JSON]";
const evidence = " [--file FILE] [--project HTTPS_URL]";
const revision = "ID --revision SHA256 " + actor;
const preview = " (--dry-run | --digest SHA256)";
const move = revision + " --reason TEXT [--dry-run] [--project HTTPS_URL]";
const specs: Record<string,string> = {
  assign:stage+" --to NAME [--assignment-version N]" + evidence,
  available: "ID [--actor NAME]" + evidence,
  assignments: "[ID]",
  operations: "",
  claim: stage + " [--assignment-version N] [--revision SHA256]" + evidence,
  handoff: stage + version + " --to NAME" + evidence,
  release: stage + version + " [--reason TEXT]",
  "publish-basis": revision + evidence,
  recover: "ID [--actor NAME] --operation-id ID [--project HTTPS_URL]",
  "migrate-composition": revision + " [--schema-version 4] " + select + preview,
  create: "--schema-version 4 --name TITLE --slug SLUG --issue TEXT [--base REF] [--scope NAME] " +
    actor + " " + select + " [--sections JSON] [--dry-run] [--project HTTPS_URL]",
  write: "ID SECTION|--entity KIND [--id KEY] --file PATH|- --revision SHA256 " +
    actor + " [--stage ST [--assignment-version N]] [--evidence FILE] [--dry-run] [--project HTTPS_URL]",
  block:move, resume:move, cancel:move, verify:move + " --to verifying",
  complete: revision + " --reason TEXT --file FILE [--project HTTPS_URL]" + preview,
  migrate: revision + " (--to directory|single | --restore SHA256) [--dry-run]",
};
const usage = (op:string) => "planstage "+op+" "+specs[op]+" [--json]";
export const managedHelp = [...Object.keys(specs).map(usage),
  "  JSON передаётся объектом. Для просмотра --dry-run идентификатор операции не требуется."];
const shared = new Set(["create","write","block","resume","cancel","verify","complete","migrate"]);

export function managedCommand(root:string, op:string, args:string[]) {
  if (!Object.hasOwn(specs,op)) return false;
  if (!shared.has(op) || args.some(s=>/^--(actor|operation-id|schema-version|preset|schema|type|composition|stage-files|sections|assignment-version)(=|$)/.test(s)))
    return true;
  return !localInstallation(commandInstallation(root,op));
}

function object(text:string) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Не печатаем содержимое входных файлов в диагностике. */ }
  throw Error("Ожидается объект JSON");
}

export async function runManaged(root:string, op:string, args:string[], trustedProvider?:DeliveryProvider):Promise<unknown> {
  if (args.length===1 && ["--help","-h"].includes(args[0]!)) return {help:usage(op)};
  const denied = refusal(installation(root));
  if (denied) return op==="operations" ? {...denied,operations:[]} : denied;
  // При переносе команды v2 в проект v4 библиотека укажет правильное поле.
  const strategy = op === "create" ? " --delivery --target --epic --epic-merge" : "";
  const {values:v,positionals} = parseOptions(args,specs[op]+strategy);
  const [plan,section] = positionals;
  const count = ["create","operations"].includes(op) || op==="assignments" && !plan ? 0 :
    op==="write" && !v.entity ? 2 : 1;
  const dryRun = v["dry-run"];
  const required = (...fields:string[]) => {
    if (fields.some(k=>!v[k])) throw Error(usage(op));
  };
  if (positionals.length!==count || positionals.includes("") || Object.values(v).includes("") ||
      (v.actor && !validActor(v.actor)) ||
      (op==="recover" && !v["operation-id"]) || (v["operation-id"] && !opId(v["operation-id"])))
    throw Error(usage(op));
  if (specs[op]!.includes("--revision") && op!=="claim" && !(op==="migrate" && dryRun)) required("revision");
  if (v.revision && !/^[0-9a-f]{64}$/.test(v.revision)) throw Error(usage(op));
  if (specs[op]!.includes("--digest") && (!!v.digest===!!dryRun ||
      (v.digest && !/^[0-9a-f]{64}$/.test(v.digest)))) throw Error(usage(op));
  const provider = trustedProvider ?? (v.project ? createGitlabProvider({project:v.project}) : undefined);
  const api = createPlanStage({root,provider});
  const m = api.managed;
  const input = {...v,plan};
  delete input["dry-run"];
  delete input["operation-id"];
  delete input["assignment-version"];
  delete input.project;
  if (!plan) delete input.plan;
  if (dryRun) input.dryRun = true;
  if (v["operation-id"]) input.operationId = v["operation-id"];
  if (op!=="write" && v.file) { input.evidence = v.file; delete input.file; }
  if (v["assignment-version"]) {
    input.assignmentVersion = Number(v["assignment-version"]);
    if (!/^[1-9]\d*$/.test(v["assignment-version"]) || !Number.isSafeInteger(input.assignmentVersion)) throw Error(usage(op));
  }
  if (op==="create" && v["schema-version"]!=="4") throw Error(usage(op));
  if (op==="create" || op==="migrate-composition") {
    if (v["epic-merge"]) {
      input.epicMerge = v["epic-merge"];
      delete input["epic-merge"];
    }
    input.composition = v.composition ? object(v.composition) : {};
    for (const key of ["preset","type","schema"]) if (v[key]) {
      if (Object.hasOwn(input.composition,key)) throw Error("Повтор параметра "+key);
      input.composition[key] = v[key];
      delete input[key];
    }
    if(v["schema-version"]){
      if(v["schema-version"]!=="4" || "schemaVersion" in input.composition) throw Error(usage(op));
      input.composition.schemaVersion=4;
      delete input["schema-version"];
    }
    if (v.sections) input.sections = object(v.sections);
    if (v["stage-files"]) input.stageFiles = object(v["stage-files"]);
    delete input["stage-files"];
  }
  switch (op) {
    case "operations": return m.operations();
    case "assignments": return m.assignments(input);
    case "available": return m.available(input);
    case "assign":
      required("stage","to");
      if(!validActor(v.to))throw Error(usage(op));
      return m.assign(input);
    case "create":
      required("name","slug","issue");
      return m.createComposed(input);
    case "publish-basis": return m.publishBasis(input);
    case "claim":
      required("stage");
      return m.claim(input);
    case "handoff":
      required("stage","assignment-version","to");
      if (!validActor(v.to)) throw Error(usage(op));
      return m.handoff(input);
    case "release":
      required("stage","assignment-version");
      return m.release(input);
    case "recover": return m.recover(input);
    case "write":
      required("file");
      if ((!!v.stage!==!!input.assignmentVersion && !(v.stage && plan && api.status(plan).ownership)) || v.id && !v.entity) throw Error(usage(op));
      return m.write({...input,section});
    case "migrate-composition": return dryRun ? m.previewComposition(input) : m.applyComposition(input);
    case "complete":
      required("file","reason");
      return m.complete({...input,dryRun:!!dryRun,previewDigest:v.digest});
    case "migrate":
      if (!!v.to===!!v.restore) throw Error(usage(op));
      return api.migrate(plan,input);
    case "block": case "cancel": case "resume": case "verify":
      required("reason");
      if (op==="verify" && v.to!=="verifying") throw Error(usage(op));
      return m.transition({...input,action:op});
    default: throw Error(usage(op));
  }
}
