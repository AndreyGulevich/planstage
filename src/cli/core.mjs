import { parseArgs } from "node:util";
import { createCoreDraft } from "../application/core-create.mjs";
import { parseOptions, planHelp, runPlan } from "./plans.mjs";
import { managedHelp, runManaged } from "./managed.js";
import { installation, refusal } from "../application/installation.js";
import {readFileSync} from "node:fs";
import {createPlanStageCore} from "../application/core.mjs";
import {operationCatalog} from "../application/core-actions.mjs";

export async function runCore(root,args,json,options={}) {
  const [action="list",mode]=args;
  let result;
  try {
    const isolated=args.length===3&&args[2]==="--isolated-copy"&&action==="migrate"&&["apply","rollback"].includes(mode);
    if(args.length>2&&!isolated) throw Error();
    const raw=process.stdin.isTTY?"":readFileSync(0,"utf8").trim();
    const input=raw?JSON.parse(raw):{};
    if(!input || typeof input!=="object" || Array.isArray(input)) throw Error();
    const api=createPlanStageCore({...options,root,...(isolated&&{migration:{...options.migration,exclusive:true}})});
    const route=operationCatalog(options).find(op=>op.id===action);
    if(route?.kind==="tool") result=await api.tools({...input,tool:action,mode});
    else if(route?.kind==="recovery"&&!mode) result=await api.recover(input);
    else if(route?.kind==="read"&&!mode) result=await api.read({...input,action});
    else if(route?.kind==="change"&&(!mode||mode==="--preview"||mode==="--apply"))
      result=await api[mode==="--apply"?"apply":"preview"]({...input,action});
    if(!result) throw Error();
  } catch { result={status:"UNKNOWN",reasons:[{code:"INVALID_CALL",message:"Проверьте параметры команды и JSON."}]}; }
  console.log(JSON.stringify(result,null,json?0:2));
  process.exitCode=({READY:0,BLOCKED:1,UNKNOWN:2})[result.status]??2;
}

export const createUsage = "planstage create --name TITLE --slug SLUG --issue TEXT [--schema-version 5] " +
  "[--base REF] [--schema ID] [--type ID] [--operation-id ID] [--dry-run | --digest SHA256] [--json]";

export async function runCreate(root, args, options) {
  const legacy = [...planHelp, ...managedHelp].filter(line => line.startsWith("planstage create "));
  const help = [createUsage, "По умолчанию создаётся черновик v5. Для прежних форматов укажите версию.", ...legacy].join("\n");
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { help };
  // Каждый обработчик строго проверяет свои флаги, включая повторы версии.
  const selector = parseArgs({ args, strict: false, options: { "schema-version": { type: "string" } } });
  const version = selector.values["schema-version"] ?? "5";
  if (version === "4") return runManaged(root, "create", args, options.provider);
  if (version === "2") {
    const state = installation(root);
    const denied = refusal(state);
    if (denied) return denied;
    if (state.kind !== "local-v2") throw Error("Версия 2 доступна только в локальном проекте v2");
    return runPlan(root, "create", args, options.provider);
  }
  const { values, positionals } = parseOptions(args, createUsage);
  const { name, slug, issue, base, schema, type, "operation-id": operationId, digest, "dry-run": dryRun } = values;
  if (version !== "5" || positionals.length || !name || !slug || !issue ||
      Object.values(values).includes("") || (digest && (dryRun || !operationId || !/^[a-f0-9]{64}$/.test(digest))))
    throw Error(help);
  return createCoreDraft({ ...options.core, root }, { name, slug, issue, base, schema, type, operationId, digest, dryRun });
}
