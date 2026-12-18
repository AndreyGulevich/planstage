import fs from "node:fs";
import {syncBuiltinESMExports} from "node:module";
import {join,sep} from "node:path";
import assert from "node:assert/strict";

// Запись уже видна в файловой системе, журнал ещё не обновлён.
// Не перехватываем журнал, рабочие проекты или создание кандидата.
export async function interrupted(root,step,run) {
  const {linkSync,renameSync}=fs;
  const prefix=join(fs.realpathSync(root),"openspec","changes")+sep;
  let changed=0;
  function after(path) {
    if(path.startsWith(prefix) && /(tasks\.md|stages\.yaml)$/.test(path) && ++changed===step) throw Error("TEST_INTERRUPTION");
  }
  try {
    fs.linkSync=(from,to)=>{linkSync(from,to);after(to)};
    fs.renameSync=(from,to)=>{renameSync(from,to);after(to)};
    syncBuiltinESMExports();
    const result=await run();
    assert.equal(changed,step);
    assert.notEqual(result.status,"READY");
  } finally {
    fs.linkSync=linkSync;
    fs.renameSync=renameSync;
    syncBuiltinESMExports();
  }
}
