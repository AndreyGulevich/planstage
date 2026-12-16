import {mkdirSync,linkSync,unlinkSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {safe} from "../config/roots.mjs";
import {durable,syncDirectory} from "../storage/git-files.mjs";
import {read} from "../storage/transactions.mjs";
import {digest} from "./hash.mjs";

const nameOf=({project,operationId})=>"keys/"+digest([project,operationId])+".json";

// Не создаём файл при просмотре. Окно предыдущего интервала позволяет
// старому клиенту передать только ID и SHA-256 даже на границе интервалов.
export function confirmation(value,expected) {
  const interval=300000;
  const start=Math.floor(Date.now()/interval)*interval;
  const sign=time=>{
    const expiresAt=new Date(time).toISOString();
    return {digest:digest({value,expiresAt}),expiresAt};
  };
  const current=sign(start+interval*2);
  return !expected||expected===current.digest?current:sign(start+interval);
}

export function lookupOperation(area,request) {
  const raw=read(area,nameOf(request));
  if(raw===null) return null;
  const {checksum,...row}=JSON.parse(raw);
  if(checksum!==digest(row)||row.project!==request.project||row.operationId!==request.operationId)
    throw Error("JOURNAL_CORRUPT");
  return row;
}

// И миграция, и обычная запись занимают ключ одним атомарным link.
// Раздельные журналы шагов остаются совместимы с предыдущей версией.
export function reserveOperation(area,{project,operationId,kind,fingerprint},ownerPreview) {
  // При обрыве до создания журнала шагов этот ключ уже означает,
  // что расходование согласия могло начаться. Разрешена только сверка.
  const row={project,operationId,kind,fingerprint,...(ownerPreview&&{ownerPreview})};
  const directory=safe(area,"keys");
  mkdirSync(directory,{recursive:true,mode:0o700});
  const tmp=safe(directory,".pending-"+randomUUID());
  durable(tmp,JSON.stringify({...row,checksum:digest(row)}));
  try {
    linkSync(tmp,safe(area,nameOf(row)));
    syncDirectory(directory);
    return true;
  } catch(error) {
    if(error.code!=="EEXIST") throw error;
    return digest(lookupOperation(area,row))===digest(row);
  } finally {unlinkSync(tmp);}
}
