import {createHash} from "node:crypto";
import {readFileSync,statSync} from "node:fs";
import pins from "../fixtures/upgrade-archives.json" with {type:"json"};

export const archives = Object.entries(pins).map(([version,pin])=>({version,...pin}));

export function upgradeTitle({version,kind},target) {
  if (kind==="baseline") return "Откат восстанавливает прежние настройки и навыки вместе "+version;
  if (kind==="rollback") return `Чтение и откат к ${version} сохраняют SHA-256 документов и версию реестра`;
  return `Обновление установленного PlanStage ${version} до ${target}`;
}

export function requireUpgradeArchives() {
  for (const {key,sha256} of archives) {
    const path=process.env[key];
    if (!path || !statSync(path,{throwIfNoEntry:false})?.isFile())
      throw Error("Нужен закреплённый архив "+key);
    if (createHash("sha256").update(readFileSync(path)).digest("hex")!==sha256)
      throw Error("Не совпадает SHA-256 "+key);
  }
}

export function verifyUpgradeReport(report,target) {
  const file="tests/e2e/public-upgrade.test.mjs";
  const cases=report.cases.filter(row=>row.file===file);
  const passed=new Set(cases.filter(row=>row.outcome==="PASS").map(row=>row.key));
  if (!report.upgrade || passed.size!==cases.length) throw Error("Пропуск обязательной проверки перехода");
  for (const row of archives) {
    if (report.archives[row.key]!==row.sha256) throw Error("Не совпадает SHA-256 "+row.key);
    if (!passed.has(JSON.stringify([file,[upgradeTitle(row,target)],1])))
      throw Error("Пропуск обязательной проверки перехода "+row.version);
  }
}
