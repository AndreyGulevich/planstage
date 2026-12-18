import {execFile} from "node:child_process";
import {readFile, realpath, stat} from "node:fs/promises";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";

const execute=promisify(execFile);
const packageName="@fission-ai/openspec";

async function installedCLI() {
  const entry=await realpath(fileURLToPath(import.meta.resolve(packageName)));
  const dir=dirname(dirname(entry));
  const manifest=JSON.parse(await readFile(join(dir,"package.json"),"utf8"));
  if (manifest.name!==packageName || manifest.version!=="2.4.1" ||
      !["./bin/openspec.js","bin/openspec.js"].includes(manifest.bin?.openspec) || entry!==join(dir,"dist/index.js")) return;
  const cli=join(dir,manifest.bin.openspec);
  if (await realpath(cli)===cli && (await stat(cli)).isFile()) return cli;
}

const record=value=>value!==null && typeof value==="object" && !Array.isArray(value);
const text=value=>typeof value==="string" && value.length>0;

const texts=value=>Array.isArray(value) && value.every(text);
const output=value=>text(value?.outputPath) && text(value.resolvedOutputPath) && texts(value.existingOutputPaths);

function actionContext(value) {
  return value?.mode==="repo-local" && value.sourceOfTruth==="repo" && texts(value.planningArtifacts) &&
    Array.isArray(value.linkedContext) && value.linkedContext.every(item=>text(item?.name)) &&
    texts(value.allowedEditRoots) && typeof value.requiresAffectedAreaSelection==="boolean" && texts(value.constraints);
}

function changeStatus(value) {
  if (!text(value.changeRoot) || !texts(value.nextSteps) || !actionContext(value.actionContext) ||
      typeof value.isPlanningComplete!=="boolean" || value.isComplete!==value.isPlanningComplete ||
      !texts(value.applyRequires) || !record(value.artifactPaths) || !Array.isArray(value.artifacts)) return false;
  const ids=new Set(value.artifacts.map(item=>item?.id));
  const known=id=>ids.has(id);
  return ids.size===value.artifacts.length && ids.size===Object.keys(value.artifactPaths).length &&
    value.applyRequires.every(known) && value.artifacts.every(item=>{
      if (!text(item?.id) || !["ready","blocked","done","skipped"].includes(item.status) ||
          !texts(item.requires) || !item.requires.every(known)) return false;
      const paths=value.artifactPaths[item.id];
      return output(paths) && item.outputPath===paths.outputPath &&
        (item.missingDeps===undefined || (texts(item.missingDeps) && item.missingDeps.every(known)));
    });
}

function artifactInstructions(value,id) {
  return text(id) && value.artifactId===id && output(value) && typeof value.description==="string" &&
    typeof value.template==="string" && texts(value.unlocks) && Array.isArray(value.dependencies) &&
    value.dependencies.every(dep=>text(dep?.id) && typeof dep.done==="boolean" &&
      text(dep.path) && typeof dep.description==="string");
}

function matches(argv,value,expectedId) {
  const subject=id=>text(id) && (expectedId===undefined || id===expectedId);
  switch (argv[0]) {
    case "status":
      return subject(value.changeName) && text(value.schemaName) && changeStatus(value);
    case "new":
      return argv[1]==="change" && subject(value.change?.id) && text(value.change.path) &&
        text(value.change.metadataPath) && text(value.change.schema);
    case "instructions":
      return subject(value.changeName) && text(value.schemaName) && text(value.changeDir) &&
        (argv[1]==="apply" ? Array.isArray(value.tasks) && record(value.progress) && text(value.state) :
          artifactInstructions(value,argv[1]));
    case "archive":
      return subject(value.archive?.change) && text(value.archive.archivedAs) && text(value.archive.path);
    case "validate": {
      const type=argv[argv.indexOf("--type")+1];
      return Array.isArray(value.items) && (expectedId===undefined || value.items.length===1) &&
        value.items.every(item=>subject(item?.id) && item.valid===true && Array.isArray(item.issues) &&
          item.issues.every(issue=>issue?.level!=="ERROR" && (!argv.includes("--strict") || issue?.level!=="WARNING")) && (!argv.includes("--type") || item.type===type));
    }
    default: return false;
  }
}

/**
 * Только для изолированного корня. Вызывающая сторона проверяет разрешения и источники.
 * @param {string} root
 * @param {readonly string[]} argv
 * @param {string} [expectedId]
 * @param {string} [home] Изолированное окружение проверенной копии
 * @returns {Promise<import("../kernel/types.js").CoreOperationResult<Record<string, unknown>>>}
 */
export async function runOpenSpec(root,argv,expectedId,home) {
  const failure=(status,code,message)=>({status,reasons:[{code,message}]});
  const [command,subcommand]=argv;
  if (!argv.includes("--json") || !["new","status","instructions","validate","archive"].includes(command) ||
      (command==="new" && subcommand!=="change"))
    return failure("BLOCKED","OPENSPEC_COMMAND","Неподдерживаемая команда OpenSpec.");
  const write=command==="new" || command==="archive";
  if (write && expectedId!==undefined && expectedId!==argv[command==="new" ? 2 : 1])
    return failure("BLOCKED","OPENSPEC_SUBJECT","Команда записи относится к другому изменению.");
  let cli;
  try {
    cli=await installedCLI();
  } catch {
    return failure("UNKNOWN","OPENSPEC_UNAVAILABLE","Проверьте установку @fission-ai/openspec 2.4.1.");
  }
  if (!cli) return failure("BLOCKED","OPENSPEC_INCOMPATIBLE","Несовместимая установка OpenSpec.");
  const failed=(status,code,message)=>write ?
    failure("UNKNOWN","OPENSPEC_RECONCILE",message+" До повтора сверьте результат записи.") :
    failure(status,code,message);
  let value;
  try {
    const {stdout,stderr}=await execute(process.execPath,[cli,...argv],{
      cwd:root,timeout:30000,killSignal:"SIGKILL",maxBuffer:8*1024*1024,
      env:{HOME:home??process.env.HOME,XDG_CONFIG_HOME:home??process.env.XDG_CONFIG_HOME,
        XDG_CACHE_HOME:home??process.env.XDG_CACHE_HOME,XDG_DATA_HOME:home??process.env.XDG_DATA_HOME,
        OPENSPEC_TELEMETRY:"0",CI:"1"},
    });
    if (stderr.trim()) return failed("UNKNOWN","OPENSPEC_DIAGNOSTIC","OpenSpec вывел диагностику.");
    value=JSON.parse(stdout);
  } catch (error) {
    if(error.code===1 && !error.stderr?.trim() && (command==="archive" ||
        command==="validate" && argv.includes("--archived"))) {
      try {
        const report=JSON.parse(error.stdout);
        if(report.root?.path===root && !("error" in report) && !("lifecycleError" in report)) {
          if(command==="archive" && report.archive===null && report.status?.length===1 &&
              report.status[0]?.code==="archive_target_exists" && report.status[0]?.severity==="error")
            return failure("BLOCKED","ARCHIVE_TARGET_EXISTS","OpenSpec сообщил о занятом пути архива.");
          if(command==="validate" && Array.isArray(report.items) &&
              report.items.some(i=>i?.valid===false && i.issues?.some(issue=>issue?.level==="ERROR")))
            return {...failure("BLOCKED","ARCHIVE_INVALID","Обнаружены ошибки проверки архивов."),report};
        }
      } catch { /* Нет подтверждённого отчёта. */ }
    }
    if (command==="validate" && expectedId && error.code===1 && !error.stderr?.trim() && argv.includes("--type")) {
      try {
        const {items}=JSON.parse(error.stdout);
        const item=items?.[0];
        const violation=issue=>text(issue?.message) &&
          (issue.level==="ERROR" || argv.includes("--strict") && issue.level==="WARNING");
        if(Array.isArray(items) && items.length===1 && item?.id===expectedId && item.valid===false &&
          item.type===argv[argv.indexOf("--type")+1] && Array.isArray(item.issues) &&
          item.issues.some(violation))
          return failure("BLOCKED","OPENSPEC_INVALID",item.issues.filter(violation).map(i=>i.message).join("\n"));
      } catch { /* Аварийный выход без проверяемой диагностики остаётся UNKNOWN. */ }
    }
    if (error instanceof SyntaxError) return failed("UNKNOWN","OPENSPEC_JSON","Повреждён JSON OpenSpec.");
    return failed("UNKNOWN","OPENSPEC_PROCESS","Не удалось получить успешный ответ OpenSpec.");
  }
  if (record(value) && ("lifecycleError" in value || "error" in value))
    return failed("BLOCKED","OPENSPEC_ERROR","OpenSpec сообщил об ошибке.");
  if (record(value) && "unavailableTrackingFiles" in value &&
      (!Array.isArray(value.unavailableTrackingFiles) || value.unavailableTrackingFiles.length))
    return failed("UNKNOWN","OPENSPEC_TRACKING","Некоторые файлы задач недоступны.");
  if (!record(value) || !matches(argv,value,expectedId))
    return failed("UNKNOWN","OPENSPEC_RESPONSE","Ответ OpenSpec неполон или относится к другому объекту.");
  return {status:"READY",value};
}
