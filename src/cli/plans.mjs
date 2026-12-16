import { parseArgs } from "node:util";
import { createGitlabProvider, createPlanStage } from "../index.js";

const commands = {
  list: "[--scope NAME] [--status active|blocked|verifying|completed|cancelled] [--type feature|legacy] [--search TEXT]",
  create: "--schema-version 2 --name TITLE --slug SLUG --issue TEXT [--delivery commit|mr|pr|manual [--target BRANCH] [--epic BRANCH [--epic-merge none|git|mr]]] [--base REF] [--scope NAME] [--dry-run]",
  status: "ID [--stage ST]",
  "verify-change": "ID [--file FILE] [--project HTTPS_URL]",
  next: "[ID] [--actor NAME] [--verified [--file FILE] [--project HTTPS_URL]]",
  why: "ID ST [--actor NAME] [--file FILE] [--project HTTPS_URL]",
  context: "ID ST --revision SHA256 --eligibility-digest SHA256 [--actor NAME] [--file FILE] [--project HTTPS_URL]",
  read: "ID SECTION [--links]",
  write: "ID SECTION|--entity KIND [--id KEY] --file PATH|- --revision SHA256 [--dry-run]",
  roadmap: "ID [--stage ST]",
  stage: "ID ST",
  validate: "ID --mode draft|review|stage|final [--stage ST] [--base REF]",
  impact: "ID [--stage ST]",
  readiness: "ID --stage ST [--file FILE] [--base REF] [--target-branch NAME] [--project HTTPS_URL]",
  mr: "ID --type plan|--stage ST [--ref SHA] [--base REF] [--out PATH] [--dry-run]",
  diff: "ID --from REF --to REF",
  review: "ID --stage ST [--base REF] [--head REF]",
};
const legacy = new Set(["impact", "readiness", "mr", "diff", "review"]);
const usage = (op) => "planstage " + op + " " + commands[op] + " [--json]";
export const planHelp = [
  ...Object.keys(commands).map(usage),
  "  Для v4 задайте поставку в --composition JSON, поле strategy.",
  "  Для enterprise v2 обязательны --delivery и --target, с --epic укажите --epic-merge git|mr.",
  "  impact, readiness, mr, diff, review и запись карточек требуют профиля enterprise.",
  "  Код 1 — ошибки документа или блокировка. Код 2 — аргументы, конфликт или UNKNOWN.",
];
export const planCommand = (op) => Object.hasOwn(commands, op);

export function parseOptions(args, spec) {
  const options = Object.fromEntries(
    [...spec.matchAll(/--([\w-]+)/g)].map(([, name]) => [
      name,
      { type: ["dry-run", "links", "verified"].includes(name) ? "boolean" : "string" },
    ]),
  );
  const parsed = parseArgs({ args, options, allowPositionals: true, tokens:true });
  const seen = new Set();
  for (const token of parsed.tokens) if (token.kind === "option") {
    if (seen.has(token.name)) throw Error("Повтор параметра --"+token.name);
    seen.add(token.name);
  }
  return parsed;
}

export async function runPlan(root, op, args, trustedProvider) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) return { help: usage(op) };
  const {values,positionals} = parseOptions(args,commands[op]);
  const [key, section] = positionals;
  const count = ["list", "create"].includes(op) || (op === "next" && values.verified && !key)
    ? 0
    : ["stage", "read", "why", "context"].includes(op) || (op === "write" && !values.entity)
      ? 2
      : 1;
  if (
    positionals.length !== count ||
    positionals.some((v) => !v) ||
    Object.values(values).includes("") ||
    (op === "validate" && !values.mode)
  )
    throw Error(usage(op));
  const provider = trustedProvider ?? (values.project && createGitlabProvider({ project: values.project }));
  const api = createPlanStage({ root, provider });
  if (legacy.has(op)) {
    const historical = values.head ?? values.ref ?? values.to;
    const profile = historical
      ? api.snapshotPlans(historical).plans.find(p => p.id === key || p.slug === key)
      : api.resolveDocument(api.locate(key).text).profile;
    if (profile?.family !== "enterprise")
      throw Error(op + " требует профиля enterprise. Для переносимых схем используйте graph и delivery.");
  }
  switch (op) {
    case "verify-change":
      if (values.project && !values.file) throw Error(usage(op));
      return api.verifyChange(key, values.file);
    case "next":
      if (values.verified) return api.verifiedNext(key,values.file,{actor:values.actor});
      if (values.file || values.project) throw Error(usage(op));
      return api.next(key,{actor:values.actor});
    case "readiness":
      return api.readiness(key,{...values,evidence:values.file});
    case "why":
      return api.eligibility(key,section,values.file,{actor:values.actor});
    case "context":
      if (!values.revision || !values["eligibility-digest"]) throw Error(usage(op));
      return api.verifiedContext(key,section,{actor:values.actor,revision:values.revision,eligibilityDigest:values["eligibility-digest"],evidence:values.file});
    case "list":
      return { plans: api.list(values) };
    case "create": {
      const { "epic-merge": epicMerge, "schema-version": version, ...params } = values;
      if (version !== "2") throw Error(usage(op));
      return api.create({ ...params, epicMerge });
    }
    case "read":
      return api.read(key, section, values);
    case "write":
      return api.write(key, { ...values, section });
    case "stage":
      return api.stage(key, section);
    default:
      return api[op](key, values);
  }
}

/** @param {import("../index.js").VerificationReport} report */
export function formatVerification(report) {
  const { id, path, head, revision, completeness, issues, references, links } = report;
  const lines = [
    id + " · " + path + " · " + report.schema + " v" + report.schemaVersion,
    "Редакция " + revision + " · HEAD " + head,
    "Автоматические проверки · " + report.status,
    "Полнота · завершено по плану " + completeness.completed + "/" + completeness.total +
      " этапов, требований " + report.requirements.length + ", проверок " + report.checks.length,
    "Подтверждения поставки · " + (report.delivery === "NOT_VERIFIED" ? "не проверены" : report.delivery),
    "Корректность · поведение и сценарии требуют проверки кода и тестов",
    "Согласованность · " + (report.coherence === "NOT_APPLICABLE" ? "схема не задаёт проектных решений" : "сверьте код с проектными решениями"),
    ...links.map(l => [l.requirement,l.stage,l.check].join(" → ")),
    ...report.stages.filter(s => s.files.length).map(s => s.id + " · " + s.files.join(", ")),
    ...issues.map(i => [i.severity,i.id,i.message].filter(Boolean).join(" · ")),
  ];
  if (references.length) lines.push("Упоминания в HEAD (подсказки для поиска)",
    ...references.map(r => r.id + " · " + r.path + ":" + r.line));
  if (report.truncated) lines.push("Показаны только первые " + references.length + " упоминаний");
  lines.push("Для проверки реализации вызовите навык planstage-verify-change " + id + ". Приёмка проводится отдельно.");
  return lines.join("\n").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g," ");
}
