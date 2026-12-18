import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix, sep } from "node:path";
import { profiles } from "./test-suite.mjs";

const require = createRequire(import.meta.url);

export function changedPaths(root,ref) {
  const git = (...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  const paths = new Set();
  let pathsKnown = true;
  const structuralChanges = [];
  let mergeBase;
  let untracked = [];
  function diff(...range) {
    const parts = git("diff","--name-status","--no-ext-diff","--find-renames","-z",...range,"--").split("\0");
    for (let i=0;i<parts.length-1;) {
      const status = parts[i++];
      const entries = [parts[i++]];
      if (/^[RC]/.test(status)) entries.push(parts[i++]);
      for (const path of entries) paths.add(path);
      if (!["A","M"].includes(status)) structuralChanges.push({status,paths:entries});
    }
  }
  // Ошибка одного сравнения не должна скрывать изменения в других слоях.
  try {
    const target = git("rev-parse","--verify","--end-of-options",ref+"^{commit}").trim();
    const base = git("merge-base","--all","HEAD",target).trim();
    if (!/^[a-f0-9]{40,64}$/.test(base)) throw Error("Нет единой базы");
    mergeBase = base;
    diff(base,"HEAD");
  } catch { pathsKnown = false; }
  try { diff("--cached","HEAD"); } catch { pathsKnown = false; }
  try { diff(); } catch { pathsKnown = false; }
  try {
    untracked = git("ls-files","--others","--exclude-standard","-z").split("\0").filter(Boolean);
    for (const path of untracked) paths.add(path);
  } catch { pathsKnown = false; }
  return {changes:[...paths],pathsKnown,complete:pathsKnown && !structuralChanges.length,
    structuralChanges,mergeBase,untracked};
}

// Чтение через fs и извлечение команд из Markdown не видны в графе импортов.
// При добавлении потребителя внесите сюда его входы, в том числе из внутренних каталогов.
const documentationConsumers = [
  [/^docs\/core-configuration-target\.ru\.md$/, ["core-outcomes", "core-reference"]],
  [/^docs\/core(?:-(clients|configuration|decisions|planning))?\.ru\.md$/, ["core-docs"]],
  [/^docs\/core-migration\.ru\.md$|^docs\/schemas(?:\.ru)?\.md$/, ["migration-docs"]],
  [/^docs\/migration\.md$/, ["delivery-docs", "migration-docs"]],
  [/^docs\/coordination\.md$/, ["composition-08", "delivery-docs", "migration-docs"]],
  [/^docs\/(?:plan-delivery(?:\.ru)?|reviewed-plan\.ru)\.md$/, ["delivery-docs"]],
  [/^examples\/README\.md$/, ["composition-20"]],
  [/^examples\/builder\/input\.json$/, ["builder-cli"]],
  [/^examples\/core\/(superpowers|spec-driven)\//, ["core-recipes", "core-superpowers-example"]],
  [/^examples\/core\//, ["core-recipes"]],
  [/^examples\/delivery\//, ["delivery-docs", "delivery-examples", "standalone"]],
];

function documentationTests(path) {
  const entry = documentationConsumers.find(([pattern]) => pattern.test(path));
  if (entry) return [...entry[1], "document-links"].map(name => "tests/e2e/" + name + ".test.mjs");
  // Эти документы не поставляются и проверяются как Markdown. Правила поиска
  // связанных документов в проектах потребителей проверяются на своих данных.
  if (/^docs\/superpowers\/(?:specs|plans|reviews)\/.+\.md$/.test(path) ||
      path === "AGENTS.md" || path === "docs/performance.md") return [];
}

// Разобранные вручную входы в пакет, CLI, UI и внешние испытания.
// Сверяем и файл, и выражение. Изменённый потребитель требует полного набора.
const externalModules = new Set([
  'tests/e2e/codex-desktop.test.mjs:join(temp, "node_modules/planstage/dist/providers/codex-desktop.mjs")',
  'tests/e2e/codex-run.test.mjs:join(prefix, "node_modules/planstage/dist/index.js")',
  'tests/e2e/codex-ui.test.mjs:join(temp, "node_modules/planstage/dist/index.js")',
  'tests/e2e/core-extension-results.test.mjs:pathToFileURL(join(bin,"../../dist/index.js"))',
  'tests/e2e/core-installed.test.mjs:pathToFileURL(join(bin,"../../dist/index.js"))',
  'tests/e2e/core-installed.test.mjs:pathToFileURL(join(bin,"../..",path))',
  'tests/e2e/core-installed.test.mjs:pathToFileURL(join(copy,"dist/index.js"))',
  'tests/e2e/core-openspec-cli.test.mjs:pathToFileURL(module)',
  'tests/e2e/core-openspec-root.test.mjs:pathToFileURL(module)',
  'tests/e2e/core-openspec-root.test.mjs:pathToFileURL(join(bin,"../../dist/application/core-root.mjs"))',
  'tests/e2e/core-planning-sync.test.mjs:pathToFileURL(join(bin,"../../dist/index.js"))',
  'tests/e2e/core-services.test.mjs:pathToFileURL(join(dir,"node_modules/planstage/dist/index.js"))',
  'tests/e2e/core-services.test.mjs:pathToFileURL(join(candidate,"dist/index.js"))',
  'tests/helpers/core-public.mjs:pathToFileURL(join(bin,"../../dist/index.js"))',
  'tests/helpers/openspec.mjs:pathToFileURL(join(bin,"../../dist",path+".mjs"))',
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
  "tests/qualification/service-simulation.mjs:previous",
]);

function reverseImports(root,files,onlyTests,changes) {
  const ts = require("typescript");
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

export function selectTests({files,changes,complete,pathsKnown=complete,structuralChanges,root=process.cwd(),graph}) {
  const browser = !pathsKnown || changes.some(path=>
    /^(ui\/|src\/cli\/ui\.|tests\/browser\/)/.test(path) ||
    /^tests\/helpers\/(openspec|core-public|core-publication|core-finish)\.mjs$/.test(path));
  const all = reason=>({files,full:true,reasons:[reason],browser});
  if (!pathsKnown) return all("Не удалось определить все изменения Git, нужен полный набор с Chrome");
  const docs = new Map(changes.map(path => [path, documentationTests(path)]));
  const knownDocumentMoves = structuralChanges?.length && structuralChanges.every(({status,paths}) =>
    /^[DR]/.test(status) && paths.every(path => docs.get(path) !== undefined));
  if ((!complete && !knownDocumentMoves) || graph?.complete===false)
    return all("Неполные данные, удаление или переименование за пределами известных документов");
  if (!changes.length) return all("Нет изменений для точного выбора");
  const groups = profiles(files);
  const selected = new Set();
  const reasons = [];
  const executableChanges = new Set();
  const documents = [];
  for (const path of changes) {
    const docTests = docs.get(path);
    if (docTests !== undefined) {
      if (docTests.some(file => !files.includes(file))) return all("Не найден профиль проверки документа: " + path);
      for (const file of docTests) selected.add(file);
      if (!docTests.length) documents.push(path);
      reasons.push(docTests.length
        ? "Профильные проверки документа или примера: " + path
        : "Только проверка содержимого документа: " + path);
      continue;
    }
    executableChanges.add(path);
    if (files.includes(path)) selected.add(path);
    else if (path.startsWith("src/kernel/") && /\.(mjs|ts)$/.test(path)) {
      for (const file of [...groups.core,...groups.package]) selected.add(file);
    } else if (/^(bin\/|ui\/|schemas\/|src\/(cli|config|schemas)\/|src\/application\/init\.ts)/.test(path))
      return all("Общий вход CLI, UI, схем или шаблонов: "+path);
    else return all("Общая или неизвестная зависимость: "+path);
    reasons.push(path);
  }
  if (executableChanges.size) {
    try {
      const onlyTests = [...executableChanges].every(path=>files.includes(path));
      const {reverse,consumers} = reverseImports(root,files,onlyTests,executableChanges);
      const affected = new Set(executableChanges);
      if (!onlyTests) for (const file of consumers) affected.add(file);
      for (const path of affected) for (const importer of reverse.get(path) ?? []) affected.add(importer);
      for (const file of files) if (affected.has(file)) selected.add(file);
    } catch (error) { return all(error.message); }
  }
  if (!selected.size && !executableChanges.size) {
    reasons.push("Программные тесты не требуются");
    return {files:[],full:false,reasons,browser,documents};
  }
  if (!selected.size) return all("Нет подтверждённой выборки");
  return {files:files.filter(f=>selected.has(f)),full:selected.size===files.length,reasons,browser,documents};
}
