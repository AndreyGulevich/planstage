import cp from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";

// Только для test:profile. Дочерние тесты вызывают npm через обе функции.
const log = process.env.PLANSTAGE_TEST_COUNTS;
if (log) {
  for (const name of ["execFileSync","spawnSync"]) {
    const original = cp[name];
    cp[name] = function (file,args,...rest) {
      if (basename(file)==="npm" && ["pack","install"].includes(args?.[0]))
        appendFileSync(log,args[0]+"\n");
      return original.call(this,file,args,...rest);
    };
  }
  syncBuiltinESMExports();
}
