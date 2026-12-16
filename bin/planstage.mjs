#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { existsSync, realpathSync, readFileSync } from "node:fs";
import { migrateDelivery, verifyDeliveryBoundary } from "../dist/index.js";
import { createInterface } from "node:readline";
import { createUsage, runCreate } from "../dist/cli/core.mjs";
import { planCommand, planHelp, runPlan, formatVerification } from "../dist/cli/plans.mjs";
import { managedCommand, managedHelp, runManaged } from "../dist/cli/managed.js";
import { setupCommand } from "../dist/cli/setup.js";
import { parseArgs } from "node:util";
import { agentSkills, listAgents, createGithubProvider, createGitlabProvider, inspectChange, createPlanStage, version, resolveConfig, loadSchema, listSchemas, createSchema } from "../dist/index.js";

export async function runCLI(argv, options = {}) {
const {provider: trustedProvider, verifySeries} = options;
const args = [...argv];
const json = args.includes("--json");
if (json) args.splice(args.indexOf("--json"), 1);
const [command = "--help"] = args;
const help = [
  "PlanStage " + version,
  "planstage [--help | --version] [--json]",
  "planstage core list|status|explore|next|context|receipt|catalog|doctor|compare|evaluate|candidates [--json] < input.json",
  "planstage core ACTION [--preview | --apply] [--json] < input.json",
  "planstage core migrate inspect|preview|apply|verify|rollback [--isolated-copy] [--json] < input.json",
  "planstage core clients list|preview|apply [--json] < input.json",
  createUsage,
  "planstage create --interactive",
  "planstage catalog | migration-report | builder preview|create|previewPreset|savePreset < input.json",
  "planstage ui",
  "planstage ui --core [--codex]",
  "planstage ui --codex",
  "planstage codex check REQUEST_ID --json",
  "planstage planning capabilities --json",
  "planstage planning preview|create|status|reconcile|cancel REQUEST_ID --json",
  ...planHelp,
  ...managedHelp,
  "planstage init [--schema-version 5] [--schema ID] [--language ru|en]",
  "planstage init --schema-version 4 [--type generic|node|game] [--schema ID] [--language ru|en] [--branch NAME]",
  "  [--provider local|github|gitlab|manual] [--agents codex,claude,cursor,copilot|none]",
  "planstage init --import-drafts (--dry-run | --revision SHA256 | --interactive) [--json]",
  "planstage init --independent (--dry-run | --revision SHA256 | --interactive) [--json]",
  "planstage init | update [--interactive | --non-interactive] [--dry-run] [--revision SHA256] [--json]",
  "planstage verify-delivery-boundary --project URL --mr NUMBER --base SHA --head SHA --approval FILE --old-package FILE --old-package-digest SHA256 [--json]",
  "planstage migrate-delivery (--inventory | --map FILE --dry-run | --map FILE --apply --preview-digest SHA256 | --resume REPORT | --restore REPORT (--dry-run | --preview-digest SHA256)) [--json]",
  "planstage migrate ID (--to directory|single | --restore SHA256) [--dry-run] [--revision SHA256] [--json]",
  "planstage agent list [--json]",
  "planstage agent install|update [--agents codex,claude,cursor,copilot] [--client-version VERSION]",
  "  [--revision SHA256] [--dry-run] [--json]",
  "  Без --client-version создаются файлы без проверки версии клиента.",
  "planstage block|resume|cancel ID --reason TEXT --revision SHA256 [--dry-run] [--json]",
  "planstage complete ID --file FILE.json --reason TEXT --revision SHA256 (--dry-run | --preview-digest SHA256) [--project HTTPS_URL] [--json]",
  "planstage receipt ID [--revision SHA256] [--json]",
  "planstage acceptance ID --file FILE.json [--project HTTPS_URL] [--json]",
  "planstage verify ID --to verifying --reason TEXT --revision SHA256 [--dry-run] [--json]",
  "planstage change describe|check|size | ci --provider github|gitlab --project HTTPS_URL --number N",
  "  --target BRANCH --base TARGET_SHA --head SOURCE_SHA [--merged MERGE_SHA] [--json]",
  "  GitHub check/ci: --reviewer USER_ID --app APP_ID --check NAME",
  "planstage contracts ID [--from REF] [--ref REF ...] [--to REF] [--stage ST] [--json]",
  "planstage overlaps ID [--ref REF ...] [--json]",
  "planstage coordinate ID --agent NAME --stage ST [--target REF] [--path PATH ...] [--file PEERS.json] [--json]",
  "planstage graph ID [--file FILE.json] [--project HTTPS_URL] [--json]",
  "planstage delivery ID [--file FILE.json] [--project HTTPS_URL] [--json]",
  "planstage doctor | check --all [--base REF] [--json]",
  "planstage config [--schema ID] [--language ru|en] [--json]",
  "planstage schema list | validate ID | create ID [--extends ID] [--dry-run] [--json]",
  "  -h, --help     Показать справку",
  "  -v, --version  Показать версию",
  "      --json     Вывести ответ в формате JSON",
].join("\n");

if (command==="core") return (await import("../dist/cli/core.mjs")).runCore(process.cwd(),args.slice(1),json,options.core);
const boundary = command === "verify-delivery-boundary";
const migration = command === "migrate-delivery";
const agent = command === "agent";
const setup = command === "init" || command === "update";
const history = command === "contracts" || command === "overlaps";
const remote = command === "change" || command === "ci";
const completion = command === "complete" || command === "receipt";
const move = ["block", "resume", "verify", "cancel"].includes(command);
const coordinate = command === "coordinate";
const proof = command === "acceptance" || command === "delivery" || command === "graph";
const audit = command === "doctor" || command === "check";
const managed = command!=="create" && managedCommand(process.cwd(), command, args.slice(1));
const wizard = ["catalog","builder","migration-report"].includes(command) || command==="create" && args.includes("--interactive");
if (command==="ui" && !json && (args.length===1 || (args.length===2 && ["--core","--codex"].includes(args[1]) || args.length===3 && args[1]==="--core" && args[2]==="--codex"))) {
  const root = process.cwd();
  const desktop = args.includes("--codex") ? (await import("../dist/providers/codex-desktop.mjs")).desktop(root) : undefined;
  const ui = await (await import("../dist/cli/ui.mjs")).startUI(root, { desktop,core:args[1]==="--core"?(options.core??{}):undefined });
  process.once("SIGINT", ui.close);
  process.once("SIGTERM", ui.close);
  console.log("PlanStage · "+ui.url+"\nДля остановки нажмите Ctrl+C");
} else if (command==="planning" || command==="codex" || wizard || managed || planCommand(command)) {
  try {
    const result = command==="planning" ? await (await import("../dist/cli/planning.mjs")).runPlanning(process.cwd(),args.slice(1),json,options) :
      command==="codex" ? await (await import("../dist/cli/codex.mjs")).checkCodex(process.cwd(),args.slice(1),json) :
      wizard ? await (await import("../dist/cli/builder.mjs")).runBuilder(process.cwd(),args,json) :
      command==="create" ? await runCreate(process.cwd(),args.slice(1),options) :
      managed ? await runManaged(process.cwd(), command, args.slice(1), trustedProvider) :
      await runPlan(process.cwd(), command, args.slice(1), command === "verify-change" ? trustedProvider : undefined);
    if (command === "verify-change" && !json && !result.help) console.log(formatVerification(result));
    else console.log(!json && (result.description || result.help) || JSON.stringify(result, null, json ? 0 : 2));
    if (["READY","PASS","BLOCKED","UNKNOWN"].includes(result.status))
      process.exitCode = {READY:0,PASS:0,BLOCKED:1,UNKNOWN:2}[result.status];
    else if (result.readiness === "UNKNOWN") process.exitCode = 2;
    else if (result.readiness === "BLOCKED" || result.errors?.length || (result.mode === "final" && result.pending?.length)) process.exitCode = 1;
  } catch ({ message }) {
    if (json) console.log(JSON.stringify({ errors: [{ message }] }));
    else console.error(message);
    process.exitCode = 2;
  }
} else if (boundary || migration || command === "migrate" || agent || setup || history || remote || command === "schema" || command === "config" || audit || move || completion || proof || coordinate) {
  try {
    const root = process.cwd();
    const string = { type: "string" };
    const flag = { type: "boolean" };
    const options = boundary ? {project:string,mr:string,base:string,head:string,approval:string,"old-package":string,"old-package-digest":string} : migration ? {inventory:flag,map:string,apply:flag,"dry-run":flag,"preview-digest":string,resume:string,restore:string} : command === "migrate" ? {to:string, restore:string, revision:string, "dry-run":flag} : agent ? {
      agents:string, "client-version":string, revision:string, "dry-run":flag
    } : setup ? {
      interactive: flag, "non-interactive": flag, "dry-run": flag, revision: string,
      ...(command === "init" && { "schema-version":string, type:string, schema:string, language:string, provider:string, agents:string, branch:string, independent:flag, "import-drafts":flag })
    } : history ? {
      ref: { ...string, multiple: true }, ...(command === "contracts" && {from:string,to:string,stage:string})
    } : remote ? Object.fromEntries(
      ["provider","project","number","target","base","head","merged","reviewer","app","check"].map(k => [k,string])
    ) : coordinate ? {agent:string,stage:string,target:string,file:string,path:{...string,multiple:true}}
      : command === "complete" ? { project:string, reason:string, revision:string, file:string, "dry-run":flag, "preview-digest":string }
      : command === "receipt" ? { revision:string } : proof ? { file: string, project: string } : move ? { reason: string, revision: string, to: string, "dry-run": { type: "boolean" } }
      : audit ? { base: string, all: { type: "boolean" } } : command === "config" ? { schema: string, language: string }
      : args[1] === "create" ? { extends: string, "dry-run": { type: "boolean" } } : {};
    const { values, positionals } = parseArgs({ args: args.slice(1), options, allowPositionals: true });
    const [action, id] = positionals, { schema, language } = values;
    const proofApi = () => createPlanStage({ root, hooks: verifySeries ? { verifySeries } : {},
      provider: trustedProvider ?? (values.project === undefined ? undefined :
        createGitlabProvider({ project: values.project })) });
    let result;
    if (boundary && !positionals.length) {
      const {project,mr,base,head,approval,"old-package":oldPackage,"old-package-digest":oldPackageDigest} = values;
      if (!Object.keys(options).every(k=>values[k]) || !/^[1-9]\d*$/.test(mr)) throw Error(help);
      result = verifyDeliveryBoundary(root,{project,mr:Number(mr),base,head,approval:JSON.parse(readFileSync(approval,"utf8")),oldPackage,oldPackageDigest});
      if (result.status && result.status !== "READY") process.exitCode = result.status === "BLOCKED" ? 1 : 2;
    } else if (migration && !positionals.length) {
      const {inventory, map, apply, resume, restore, "dry-run":dryRun, "preview-digest":previewDigest} = values;
      if ([inventory,map,resume,restore].filter(Boolean).length !== 1 || (map && !dryRun && !apply) ||
          (restore && !dryRun && !previewDigest)) throw Error(help);
      result = migrateDelivery(root,{inventory,map:map && JSON.parse(readFileSync(map,"utf8")),apply,dryRun,previewDigest,resume,restore});
      if (result.errors?.length || result.blockers?.length) process.exitCode = 1;
    } else if (command === "migrate" && positionals.length === 1)
      result = await createPlanStage({root}).migrate(action, {...values, dryRun:values["dry-run"]});
    else if (agent) {
      if (positionals.length !== 1) throw Error(help);
      if (action === "list" && !Object.keys(values).length) result = listAgents(root);
      else if (action === "install" || action === "update") {
        result = agentSkills(root, action, {
          agents:values.agents?.split(",").map(id=>id.trim()), clientVersion:values["client-version"],
          dryRun:values["dry-run"], revision:values.revision
        });
        if (result.conflicts.length) process.exitCode = 1;
      } else throw Error(help);
    } else if (setup) {
      const {interactive, "non-interactive": silent, ...flags} = values;
      if (positionals.length || (interactive && silent)) throw Error(help);
      const dialog = interactive || (!silent && !json && process.stdin.isTTY);
      const input = dialog && createInterface({input:process.stdin, crlfDelay:Infinity});
      try {
        const answers = input && input[Symbol.asyncIterator]();
        result = await setupCommand(root,command,flags,input ? async question => {
          process.stderr.write(question + " ");
          const answer = await answers.next();
          if (answer.done) throw Error("Диалог прерван");
          return answer.value.trim();
        } : undefined);
        if (result.registry?.status === "UNKNOWN") process.exitCode = 2;
        else if (result.conflicts.length || result.registry?.status === "BLOCKED") process.exitCode = 1;
      } finally { if (input) input.close(); }
    } else if (history && positionals.length === 1) {
      const api = createPlanStage({root});
      const {ref:refs,from,to,stage} = values;
      result = command === "contracts" ? api.contracts(action,{refs,from,to,stage}) : api.overlaps(action,{refs});
    } else if (remote) {
      const { project, provider: type, number, target, base, head, merged, reviewer, app, check } = values;
      const ci = command === "ci";
      if (!["github","gitlab"].includes(type) || !project || !/^\d+$/.test(number) ||
        (ci ? positionals.length : positionals.length !== 1 || !["describe","check","size"].includes(action))) throw Error(help);
      const request = { number:Number(number), target, base, head, merged };
      if (ci && type === "github" && process.env.GITHUB_ACTIONS === "true" &&
          project !== "https://github.com/" + process.env.GITHUB_REPOSITORY)
        throw Error("Другой проект GitHub Actions");
      if (ci && type === "gitlab" && (process.env.CI_PROJECT_URL !== project || !process.env.PLANSTAGE_GITLAB_TOKEN))
        throw Error("Нет доступа к проекту CI");
      const provider = type === "github"
        ? createGithubProvider({project,reviewer:Number(reviewer),app:Number(app),check,token:process.env.GITHUB_TOKEN})
        : createGitlabProvider({project,readToken:ci ? process.env.PLANSTAGE_GITLAB_TOKEN : undefined});
      result = ci ? await inspectChange(provider, "ci", request)
        : await createPlanStage({root,provider}).change(action,request);
      process.exitCode = { READY:0, BLOCKED:1, UNKNOWN:2 }[result.status];
    } else if (coordinate && positionals.length === 1) {
      const { agent, stage, target, file, path } = values;
      result = createPlanStage({ root }).coordinate(action, { agent, stage, target, peers: file, files: path });
    } else if (command === "graph" && positionals.length === 1) {
      result = await proofApi().graph(action, values.file);
    } else if (command === "receipt" && positionals.length === 1) {
      result = createPlanStage({ root }).receipt(action, { revision:values.revision });
    } else if (command === "complete" && positionals.length === 1) {
      const dryRun = !!values["dry-run"], previewDigest = values["preview-digest"];
      if (!values.file || dryRun === (previewDigest !== undefined))
        throw Error("Для complete укажите --file и сначала --dry-run, затем --preview-digest SHA256");
      result = await proofApi().complete(action, {
        reason:values.reason, revision:values.revision, evidence:values.file, dryRun, previewDigest
      });
      process.exitCode = { READY: 0, BLOCKED: 1, UNKNOWN: 2 }[result.status];
    } else if (proof && positionals.length === 1) {
      if (command === "acceptance" && !values.file) throw Error("Укажите --file");
      result = await proofApi()[command](action, values.file);
      process.exitCode = { READY: 0, BLOCKED: 1, UNKNOWN: 2 }[result.status];
    } else if (move && positionals.length === 1)
      result = await createPlanStage({ root }).transition(action, command, { ...values, dryRun: values["dry-run"] });
    else if (audit && !positionals.length && !!values.all === (command === "check")) {
      const api = createPlanStage({ root });
      result = command === "doctor" ? api.doctor(values) : api.checkAll(values);
      if (result.errors.length) process.exitCode = 1;
    } else if (command === "config" && !positionals.length)
      result = resolveConfig(root, { ...(schema !== undefined && { schema }), ...(language !== undefined && { project: { language } }) });
    else if (command === "schema" && action === "list" && positionals.length === 1) result = { schemas: listSchemas(root) };
    else if (command === "schema" && action === "validate" && positionals.length === 2) result = loadSchema(root, id);
    else if (command === "schema" && action === "create" && positionals.length === 2) result = createSchema(root, id, values.extends, values["dry-run"]);
    else throw Error(help);
    console.log(JSON.stringify(result, null, json ? 0 : 2));
  } catch ({ message, field, file }) {
    if (json) console.log(JSON.stringify({ errors: [{ message, field, file }] }));
    else console.error(message);
    process.exitCode = setup && message === "LEGACY_REGISTRY" ? 1 : 2;
  }
} else if (args.length > 1 || !["--help", "-h", "--version", "-v"].includes(command)) {
  const message = ["enroll", "upgrade-registry"].includes(command)
    ? `Команда ${command} удалена. В новом Git-проекте выполните planstage init. Для старого реестра используйте прежний клиент.`
    : "Проверьте аргументы с помощью planstage --help";
  if (json) console.log(JSON.stringify({ errors: [{ message }] }));
  else console.error(message);
  process.exitCode = 2;
} else if (command === "--version" || command === "-v") {
  console.log(json ? JSON.stringify({ version }) : version);
} else {
  console.log(json ? JSON.stringify({ version, help }) : help);
}
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await runCLI(process.argv.slice(2));
