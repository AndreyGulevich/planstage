import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { revision } from "planstage";
import { gitlabFixture } from "./gitlab-fixture.mjs";

export function demo() {
  // Этот процесс работает только с новым репозиторием, даже при вызове из Git hook.
  for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
  Object.assign(process.env, { GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:devNull, GIT_ALLOW_PROTOCOL:"" });
  const root = mkdtempSync(join(tmpdir(), "planstage-delivery-"));
  const gitText = (...args) => execFileSync("git", args, { cwd:root, encoding:"utf8" });
  const git = (...args) => gitText(...args).trim();
  const read = path => readFileSync(join(root, path), "utf8");
  const write = (path, text) => writeFileSync(join(root, path), text);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Demo");
  git("config", "user.email", "demo@example.invalid");
  git("commit", "-qm", "Start", "--allow-empty");
  const gitlab = gitlabFixture(git);
  git("remote", "add", "origin", gitlab.provider.project);
  return { root, git, gitText, read, write, ...gitlab };
}

export const steps = ["01", "02"];

export function ready(result) {
  assert.equal(result.status,"READY",JSON.stringify(result));
  return result;
}

export async function createPlan(api,{ name, slug, lines, strategy, issue, base }) {
  const done=[];
  const table = (labels, row) => {
    const header = "| " + labels.join(" | ") + " |";
    return [header, "|" + " --- |".repeat(labels.length), ...steps.map(row)].join("\n");
  };
  const content = {
    goal:"Подготовить русские подписи для раздела «" + name + "».",
    scope:"Только файл " + slug + ".txt.",
    stages:table(["ID","Подпись","Зависит от","+","−","Всего","Поставка","Статус"], (n,i) => {
      const proof = done[i] ?? "- | Pending";
      return `| ST-${n} | ${lines[i]} | ${i ? "ST-01" : "Нет"} | 1 | 0 | 1 | ${proof} |`;
    }),
    checks:table(["ID","Критерий","Статус"], (n,i) =>
      `| CHECK-${n} | ST-${n} Строка «${lines[i]}» | ${done[i] ? "Passed" : "Pending"} |`),
    architecture:"Текст в UTF-8 по одной подписи на строку.",
    risks:"Перестановку строк выявит проверка всего файла.",
    requirements:table(["ID","Требование"], (n,i) => `| FR-${n} | Строка ${i+1} содержит «${lines[i]}» |`),
    traceability:steps.map(n => `FR-${n} → ST-${n} → CHECK-${n}`).join("\n"),
    evidence:"Сверка файла в Git с ожидаемыми строками.",
    limits:"Одна новая строка на этап.",
  };
  const sections = Object.fromEntries(api.profile.sections.map(({ id }) => [id, content[id]]));
  const created = ready(await api.create({ name,slug,issue,base,sections,composition:strategy ? {strategy} : {},
    stageFiles:Object.fromEntries(steps.map(n=>["ST-"+n,[slug+".txt"]])) }));
  return {...created, strategy:api.status(created.id).strategy, name, slug, lines};
}

export async function publish(api,plan,evidence) {
  ready(await api.managed.publishBasis({plan,revision:api.locate(plan).revision,evidence}));
}

// Повторяем проверки для текущей и будущей редакций. При записи второй строки
// сведения о первой нужны ещё до регистрации нового SHA.
export async function register(api, plan, stage, claim, result, evidence, verify) {
  const m=api.managed;
  let current=claim;
  for (const [from,to] of [["- | Pending","- | In progress"],["- | In progress","- | Review"],["- | Review",result]]) {
    const {text,revision:stamp}=api.locate(plan);
    const input=api.model(plan).plan.sections.stages.replace(from,to);
    const records=verify(stamp);
    if (to===result) records.push(...verify(revision(text.replace(from,to))));
    current=ready(await m.write({plan,stage,assignmentVersion:current.assignmentVersion,
      section:"stages",revision:stamp,input,evidence:{...evidence,records}}));
  }
  ready(await m.release({plan,stage,assignmentVersion:current.assignmentVersion}));
  const checks=api.model(plan).plan.sections.checks.replace("Pending","Passed");
  const checked=ready(await m.write({plan,revision:current.localRevision,section:"checks",input:checks}));
  evidence.records=verify(checked.localRevision);
  await publish(api,plan,evidence);
}
