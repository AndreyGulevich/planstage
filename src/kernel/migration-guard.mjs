import { readFileSync, readdirSync } from "node:fs";
import { relative } from "node:path";
import { safe, stat } from "../config/roots.mjs";
import { digest } from "./hash.mjs";
const requireThat=(value,code)=>{if(!value) throw Error(code);};

// Низкоуровневый читатель не зависит от приложения, реестра и транзакций.
// Рабочие деревья одного клона разделяют запрет записи в эту область.
export function migrationRecord(area) {
  if (!stat(area)) return null;
  const path = safe(area,"migration.json");
  const info = stat(path);
  if (!info) {
    requireThat(!readdirSync(area).some(f=>f.startsWith("backup-")),"MIGRATION_JOURNAL_LOST");
    return null;
  }
  requireThat(info.isFile() && info.nlink===1 && info.size<=32*1024*1024,"MIGRATION_JOURNAL_CORRUPT");
  const {checksum,...row} = JSON.parse(readFileSync(path,"utf8"));
  requireThat(checksum===digest(row) && row.version===1 && typeof row.root==="string" &&
    typeof row.operationId==="string" && Array.isArray(row.ids) &&
    ["preparing","writing","active","returning","returned"].includes(row.phase),
    "MIGRATION_JOURNAL_CORRUPT");
  return row;
}

export function migrationBlocksWrites(root,top,common) {
  const local = common ? safe(common,"planstage-v5/"+digest(relative(top,root))) : safe(root,".planstage/local-v5");
  const area = safe(local,"migration");
  if (stat(safe(area,"lock"))) return true;
  const record = migrationRecord(area);
  return record!==null && record.phase!=="returned";
}
