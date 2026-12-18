import { stringify } from "yaml";
import { configPath, parseProjectConfig } from "../kernel/project.mjs";
import { installation } from "./installation.js";
import { digest, failure } from "../kernel/hash.mjs";
import { apply, missing } from "../storage/setup.mjs";
import { read, withInitLock } from "../storage/transactions.mjs";
import { version } from "../index.mjs";

export async function initCoreProject(root,options) {
  const project="local-"+digest(root).slice(0,20);
  const result=await initializeProjectConfig(root,{version:4,project,...(options.language!==undefined&&{language:options.language})},options);
  if(result.status!=="READY") return result;
  return {version,project,schemaVersion:6,...result.value,files:[configPath],conflicts:[]};
}

// Только явная инициализация нового проекта. Существующий файл не заменяем даже при совпадении байтов.
/**
 * @param root
 * @param project
 * @param {{dryRun?:boolean,revision?:string}} [options]
 */
export async function initializeProjectConfig(root,project,{dryRun=false,revision}={}) {
  try{
    return await withInitLock(root,(directory,check)=>{
      const before=read(directory,configPath);
      if(before!==null) return {status:"BLOCKED",reasons:[{code:"CONFIG_OCCUPIED",
        message:configPath+" занят. Сохраните прежний файл и явно повторите инициализацию на свободном пути."}]};
      const state=installation(directory);
      if(state.kind==="uncertain") return failure(state.reason,"UNKNOWN",
        "Не удалось подтвердить прежнюю установку. Проверьте конфигурацию и реестр.");
      const after=stringify(project);
      const inputs=new Map([[configPath,null]]);
      parseProjectConfig(directory,after,inputs);
      const dirs=missing(directory,[".planstage"]);
      const stamp=digest({directory,after,dirs,inputs:[...inputs]});
      if(revision!==undefined&&revision!==stamp) throw Error("Повторите просмотр");
      if(!dryRun) apply(directory,dirs,[{path:configPath,before,after}],inputs,check);
      return {status:"READY",value:{path:configPath,after,revision:stamp,dryRun,dirs}};
    });
  }catch(error){
    return {status:"BLOCKED",reasons:[{code:"CONFIG_INIT",message:configPath+" — "+error.message}]};
  }
}
