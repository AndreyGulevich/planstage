import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, posix, sep } from "node:path";
import ts from "typescript";
import { profiles } from "./test-suite.mjs";

export function changedPaths(root,ref) {
  const git = (...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  const paths = new Set();
  let pathsKnown = true;
  let onlyAddedOrModified = true;
  function diff(...range) {
    const parts = git("diff","--name-status","--no-ext-diff","--find-renames","-z",...range,"--").split("\0");
    for (let i=0;i<parts.length-1;) {
      const status = parts[i++];
      if (!["A","M"].includes(status)) onlyAddedOrModified = false;
      paths.add(parts[i++]);
      if (/^[RC]/.test(status)) paths.add(parts[i++]);
    }
  }
  // Ошибка одного сравнения не должна скрывать изменения в других слоях.
  try {
    const target = git("rev-parse","--verify","--end-of-options",ref+"^{commit}").trim();
    const base = git("merge-base","--all","HEAD",target).trim();
    if (!/^[a-f0-9]{40,64}$/.test(base)) throw Error("Нет единой базы");
    diff(base,"HEAD");
  } catch { pathsKnown = false; }
  try { diff("--cached","HEAD"); } catch { pathsKnown = false; }
  try { diff(); } catch { pathsKnown = false; }
  try {
    for (const path of git("ls-files","--others","--exclude-standard","-z").split("\0")) if (path) paths.add(path);
  } catch { pathsKnown = false; }
  return {changes:[...paths],pathsKnown,complete:pathsKnown && onlyAddedOrModified};
}

// Разобранные вручную входы в пакет, CLI, UI и внешние испытания.
// Сверяем и файл, и выражение. Изменённый потребитель требует полного набора.
const externalModules = new Set([
  'tests/e2e/codex-desktop.test.mjs:join(temp, "node_modules/planstage/dist/providers/codex-desktop.mjs")',
  'tests/e2e/codex-run.test.mjs:join(prefix, "node_modules/planstage/dist/index.js")',
  'tests/e2e/codex-ui.test.mjs:join(temp, "node_modules/planstage/dist/index.js")',
  'tests/e2e/core-extension-results.test.mjs:pathToFileURL(join(bin,"../../dist/index.js"))',
  'tests/e2e/core-installed.test.mjs:pathToFileURL(join(bin,"../../dist/index.js"))',
  'tests/e2e/core-installed.test.mjs:pathToFileURL(join(copy,"dist/index.js"))',
  'tests/e2e/core-legacy.test.mjs:pathToFileURL(join(dir,"node_modules/planstage/dist/index.js"))',
  'tests/e2e/public-upgrade.test.mjs:pathToFileURL(resolve(old,"../../dist/index.js"))',
  'tests/e2e/public-upgrade.test.mjs:pathToFileURL(join(pkg, "dist/index.js"))',
  'tests/helpers/scenario.mjs:pathToFileURL(join(temp, "node_modules/planstage/dist/index.js"))',
  'tests/qualification/consumer.mjs:pathToFileURL(join(root,"dist/index.js"))',
  "tests/qualification/delivery.mjs:pathToFileURL(join(candidate, 'dist/index.js'))",
  "tests/e2e/codex-links.test.mjs:moduleUrl",
  "tests/e2e/planning-journal.test.mjs:moduleUrl",
  "tests/e2e/commit-series.test.mjs:bin",
  "tests/e2e/verify-change.test.mjs:bin",
  "tests/e2e/enterprise-boundary.test.mjs:api",
  "tests/e2e/planning-ui.test.mjs:pathToFileURL(path)",
  "tests/qualification/run.mjs:pathToFileURL(path)",
  "tests/qualification/services.mjs:module",
  "tests/qualification/registry-simulation.mjs:module",
  "tests/qualification/registry-client.mjs:process.argv[2]",
  "tests/qualification/service-simulation.mjs:previous",
]);

function reverseImports(root,files,onlyTests,changes) {
  const sources = new Set([...files,...changes]);
  // packed запускает установленный CLI в дочернем процессе, без import.
  const consumers = new Set(["tests/helpers/packed.mjs"]);
  const reverse = new Map();
  const base = realpathSync(root);
  for (const file of sources) {
    const absolute = realpathSync(join(root,file));
    if (!absolute.startsWith(base+sep)) throw Error("Путь за пределами проекта");
    const text = readFileSync(absolute,"utf8");
    const tree = ts.createSourceFile(file,text,ts.ScriptTarget.Latest);
    if (tree.parseDiagnostics.length) throw Error("Ошибка разбора "+file);
    function edge(module) {
      if (!module || !ts.isStringLiteralLike(module)) {
        const expr = module?.getText(tree);
        if (!changes.has(file) && externalModules.has(file+":"+expr)) {
          consumers.add(file);
          return;
        }
        throw Error("Динамический импорт в "+file);
      }
      if (/^planstage(?:\/|$)/.test(module.text)) consumers.add(file);
      if (!module.text.startsWith(".")) return;
      let path = posix.join(posix.dirname(file),module.text);
      if (path.startsWith("../")) throw Error("Неизвестный импорт "+path);
      if (path.startsWith("dist/")) path = path.replace(/^dist\//,"src/").replace(/\.js$/,".ts");
      if (path.startsWith("src/") && path.endsWith(".js")) path = path.replace(/\.js$/,".ts");
      if (!existsSync(join(root,path))) throw Error("Неизвестный импорт "+path);
      if (onlyTests && !path.startsWith("tests/")) return;
      if (/\.(?:mjs|js|ts)$/.test(path)) sources.add(path);
      if (!reverse.has(path)) reverse.set(path,new Set());
      reverse.get(path).add(file);
    }
    function visit(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) && node.moduleSpecifier)
        edge(node.moduleSpecifier);
      if (ts.isCallExpression(node) && (node.expression.kind===ts.SyntaxKind.ImportKeyword ||
          ts.isIdentifier(node.expression) && node.expression.text==="require")) edge(node.arguments[0]);
      ts.forEachChild(node,visit);
    }
    visit(tree);
  }
  return {reverse,consumers};
}

export function selectTests({files,changes,complete,pathsKnown=complete,root=process.cwd(),graph}) {
  const browser = !pathsKnown || changes.some(path=>/^(ui\/|src\/cli\/ui\.|tests\/browser\/)/.test(path));
  const all = reason=>({files,full:true,reasons:[reason],browser});
  if (!pathsKnown) return all("Не удалось определить все изменения Git, нужен полный набор с Chrome");
  if (!complete || graph?.complete===false) return all("Неполные данные, удаление или переименование");
  if (!changes.length) return all("Нет изменений для точного выбора");
  const groups = profiles(files);
  const selected = new Set();
  const reasons = [];
  for (const path of changes) {
    if (files.includes(path)) selected.add(path);
    else if (path.startsWith("src/kernel/") && /\.(mjs|ts)$/.test(path)) {
      for (const file of [...groups.core,...groups.package]) selected.add(file);
    } else if (/^(bin\/|ui\/|schemas\/|src\/(cli|config|schemas)\/|src\/application\/init\.ts)/.test(path))
      return all("Общий вход CLI, UI, схем или шаблонов: "+path);
    else return all("Общая или неизвестная зависимость: "+path);
    reasons.push(path);
  }
  try {
    const onlyTests = changes.every(path=>files.includes(path));
    const {reverse,consumers} = reverseImports(root,files,onlyTests,new Set(changes));
    const affected = new Set(changes);
    if (!onlyTests) for (const file of consumers) affected.add(file);
    for (const path of affected) for (const importer of reverse.get(path) ?? []) affected.add(importer);
    for (const file of files) if (affected.has(file)) selected.add(file);
  } catch (error) { return all(error.message); }
  if (!selected.size) return all("Нет подтверждённой выборки");
  return {files:files.filter(f=>selected.has(f)),full:selected.size===files.length,reasons,browser};
}
