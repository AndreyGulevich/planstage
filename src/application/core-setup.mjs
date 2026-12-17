import { stringify } from "yaml";
import { configPath, settings, parseProjectConfig } from "../kernel/project.mjs";
import { digest } from "../kernel/hash.mjs";
import { apply, missing } from "../storage/setup.mjs";
import { read, withInitLock } from "../storage/transactions.mjs";
import { guardSetup } from "./installation.js";
import { version } from "../index.mjs";

export function usesCoreSetup(root, format, legacyOperation) {
  const legacy = legacyOperation || read(root, ".planstage/config.yaml") !== null ||
    read(root, ".planflow/config.yaml") !== null;
  if (legacy && format === "5") throw Error("MIGRATION_REQUIRED");
  if (format === "4" && !legacy && read(root, configPath) !== null)
    throw Error("В этом проекте уже настроен Core");
  return !legacy && format !== "4";
}

export function initCoreProject(root, options) {
  const { schema, language, dryRun, revision } = options;
  if (schema !== undefined && !["lightweight", "standard", "strict", "enterprise"].includes(schema))
    throw Error("Проверьте схему Core");
  if (language !== undefined && !["ru", "en"].includes(language)) throw Error("Проверьте язык");
  return withInitLock(root, directory => {
    const state = guardSetup(directory);
    if (state.kind !== "fresh") throw Error("MIGRATION_REQUIRED");
    const { project, raw, initial, policy } = settings(directory, {});
    if (raw !== null && (schema && schema !== (policy.schema ?? "lightweight") ||
        language && language !== (policy.language ?? "ru"))) throw Error("Параметры отличаются от " + configPath);
    const dirs = missing(directory, [".planstage"]);
    const preferences = { ...(schema && { schema }), ...(language && { language }) };
    const after = schema || language ? initial + stringify(preferences) : initial;
    const changes = raw === null ? [{ path: configPath, before: null, after }] : [];
    const inputs = new Map([[configPath, raw], [".planstage/config.yaml", null], [".planflow/config.yaml", null],
      [".planstage/manifest.json", null], [".planflow/manifest.json", null]]);
    const stamp = digest({ project, version, dirs, changes, inputs: [...inputs] });
    if (revision !== undefined && revision !== stamp) throw Error("Редакция изменилась, повторите --dry-run");
    if (!dryRun && changes.length) apply(directory, dirs, changes, inputs);
    return { version, project, schemaVersion: 5, revision: stamp, dryRun, dirs, files: changes.map(c => c.path), conflicts: [] };
  });
}

// Только явная инициализация нового проекта. Существующий файл не заменяем даже при совпадении байтов.
export async function initializeProjectConfig(root,project,{dryRun=false,revision}={}){
  try{
    return await withInitLock(root,(directory,check)=>{
      const before=read(directory,configPath);
      if(before!==null) return {status:"BLOCKED",reasons:[{code:"CONFIG_OCCUPIED",
        message:configPath+" занят. Сохраните прежний файл и явно повторите инициализацию на свободном пути."}]};
      const after=stringify(project);
      const inputs=new Map([[configPath,null]]);
      parseProjectConfig(directory,after,inputs);
      const dirs=missing(directory,[".planstage"]);
      const stamp=digest({directory,after,dirs,inputs:[...inputs]});
      if(revision!==undefined&&revision!==stamp) throw Error("Повторите просмотр");
      if(!dryRun) apply(directory,dirs,[{path:configPath,before,after}],inputs,check);
      return {status:"READY",value:{path:configPath,after,revision:stamp,dryRun}};
    });
  }catch(error){
    return {status:"BLOCKED",reasons:[{code:"CONFIG_INIT",message:configPath+" — "+error.message}]};
  }
}
