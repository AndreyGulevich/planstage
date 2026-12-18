import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { parseArgs } from "node:util";
import { createPlanStageCore, transientSession } from "../application/core.mjs";
import { createCoreClient } from "../application/core-client.mjs";
import { operationCatalog } from "../application/core-catalog.mjs";
import { installation, refusal } from "../application/installation.js";
import { digest, failure } from "../kernel/hash.mjs";
import { parseOptions, planHelp, runPlan } from "./plans.mjs";
import { managedHelp, runManaged } from "./managed.js";

const sessionHelp = "На один сеанс задайте PLANSTAGE_SESSION случайной строкой из 64 шестнадцатеричных цифр. " +
  "В новой оболочке или чате создайте другой ключ.";
const trustHelp = "Критерии, правила архива, наблюдения и разрешение на публикацию передаёт доверенный клиент через runCLI(argv, {core}). " +
  "Если подтверждений нет, операция недоступна. Не передавайте их в JSON.";
const operations = operationCatalog();
const commands = kind => operations.filter(op => op.kind === kind).map(op => op.id).join("|");
export const coreHelp = [
  "planstage core " + commands("read") + " [--json] < input.json",
  "planstage core " + commands("change") + " [--preview | --apply] [--json] < input.json",
  "planstage core recover [--json] < input.json",
  "Список полей доступен через planstage core catalog --json. Передайте объект без action.",
  "По умолчанию выполняется просмотр. Для --apply добавьте к запросу operationId, digest и полученное confirmation.",
  sessionHelp,
  `export PLANSTAGE_SESSION="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"`,
  trustHelp
];

// В проект и в ответ попадает только отпечаток сеанса. Личность от
// приложения проверяет библиотека, переменные окружения её не заменяют.
export function client(root, options = {}) {
  const token = process.env.PLANSTAGE_SESSION;
  if (token === undefined || options.identify || options.actor !== undefined || options.extensions?.provider("identity"))
    return { ...options, root };
  if (!/^[a-f0-9]{64}$/i.test(token)) throw Error(sessionHelp);
  const id = userInfo().username;
  const actor = { id, source: "local", workspace: digest(root), session: digest({id, root, token}) };
  return { ...options, actor, root };
}

export async function runCore(root, args, json, options) {
  const [action = "list", mode] = args;
  if (args.length === 1 && ["--help", "-h"].includes(action)) {
    const help = coreHelp.join("\n");
    console.log(json ? JSON.stringify({help}) : help);
    return;
  }
  let result;
  try {
    const route = operations.find(op => op.id === action);
    if (!route || args.length > 2 || mode !== undefined &&
        (route.kind !== "change" || !["--preview", "--apply"].includes(mode))) throw Error();
    const raw = process.stdin.isTTY ? "" : readFileSync(0, "utf8").trim();
    const input = raw ? JSON.parse(raw) : {};
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        route.kind !== "recovery" && Object.hasOwn(input,"action") && input.action !== action) throw Error();
    const context = {...client(root, options), [transientSession]:sessionHelp};
    const session = context.actor || context.identify || context.extensions?.provider("identity");
    // У одноразовой команды нет таймера. Для ухода сеанс обязателен,
    // а точка продолжения и очередь те же, что у долгоживущего клиента.
    const api = action === "history" || action === "release" && session ?
      createCoreClient({...context,activity:undefined,desktop:undefined}) : createPlanStageCore(context);
    try {
      if (route.kind === "read") result = await api.read({...input, action});
      else if (route.kind === "recovery") result = await api.recover(input);
      else {
        const method = mode === "--apply" ? "apply" : "preview";
        result = await api[method]({...input, action});
        if (action === "release" && result.nextActions?.includes("resumeLease"))
          result = {...result,nextActions:["release"],retryHint:"Повторите release --apply с прежним запросом в том же сеансе."};
      }
    } finally { api.close?.(); }
  } catch (error) {
    const message = error.message === sessionHelp ? sessionHelp : "Проверьте параметры команды и JSON через planstage core --help.";
    result = {...failure("INVALID_CALL","UNKNOWN",message),nextActions:[]};
  }
  console.log(JSON.stringify(result, null, json ? 0 : 2));
  if (!json && result.status === "UNKNOWN" && result.reasons.some(reason =>
      ["CRITERION_REQUIRED","ARCHIVE_POLICY","PUBLICATION_UNAVAILABLE","PUBLICATION_IMPACT","POLICY_UNCONFIRMED"].includes(reason.code)))
    console.error(trustHelp);
  process.exitCode = ({READY:0,BLOCKED:1,UNKNOWN:2})[result.status] ?? 2;
}

export const createUsage = "planstage create --slug ID [--name TITLE] [--issue GOAL] [--schema-version 6] " +
  "[--schema ID | --preset ID] [--type ID] [--operation-id ID] [--dry-run | --digest SHA256] [--json]";

export async function runCreate(root, args, options) {
  const legacy = [...planHelp, ...managedHelp].filter(line => line.startsWith("planstage create "));
  const help = [createUsage, "В проекте OpenSpec выполните planstage init. По умолчанию create показывает черновик.",
    "Для записи повторите команду с --operation-id и --digest из просмотра. Прежние форматы требуют явной версии.",
    ...legacy].join("\n");
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { help };
  const selector = parseArgs({args, strict:false, options:{"schema-version":{type:"string",multiple:true}}});
  const versions = selector.values["schema-version"] ?? [];
  if (versions.length > 1) throw Error(help);
  const version = versions[0] ?? "6";
  if (version === "4") return runManaged(root, "create", args, options.provider);
  if (version === "2") {
    const state = installation(root);
    const denied = refusal(state);
    if (denied) return denied;
    if (state.kind !== "local-v2") throw Error("Версия 2 доступна только в локальном проекте v2");
    return runPlan(root, "create", args, options.provider);
  }
  const {values, positionals} = parseOptions(args, createUsage);
  const {name, slug, issue, schema, preset, type, "operation-id":operationId, digest:hash, "dry-run":dryRun} = values;
  if (version !== "6" || positionals.length || !slug || schema && preset ||
      Object.values(values).some(value => typeof value === "string" && (!value.trim() || /[\r\n\0]/.test(value))) ||
      hash && (dryRun || !operationId || !/^[a-f0-9]{64}$/.test(hash))) throw Error(help);
  const api = createPlanStageCore(client(root,options.core));
  const request = {action:"create", id:slug, ...(name && {title:name}), ...(issue && {goal:issue}),
    ...(schema && {schema}), ...(preset && {preset}), ...(type && {graph:{type}}), ...(operationId && {operationId})};
  return hash ? api.apply({...request,digest:hash}) : api.preview(request);
}
