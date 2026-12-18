import {closeSync,constants,openSync,readFileSync} from "node:fs";
import {join} from "node:path";

// Только для отдельной учебной копии. Фиксированный вход, без команд из change.
export function catalogChecks(root) {
  return {
    runners:{
      "C-01":{
        version:"1",
        files:["catalog.json"],
        run(){
          const file=openSync(join(root,"catalog.json"),constants.O_RDONLY|constants.O_NOFOLLOW);
          try {
            const names=JSON.parse(readFileSync(file,"utf8"));
            const passed=Array.isArray(names)&&names.includes("Чай");
            return {
              passed,complete:true,performer:"alice",artifact:"catalog.json",
              observed:passed?"В каталоге есть Чай":"В каталоге нет записи Чай",
              limitations:"Проверяется только набор тестовых данных",
              selected:1,executed:1,skipped:0,failed:passed?0:1
            };
          } finally {
            closeSync(file);
          }
        }
      }
    }
  };
}
