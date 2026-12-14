import type { Stage } from "../core/model.js";
import type { PlanStrategy } from "../core/strategy.js";
import { delivered } from "../core/lifecycle.js";
import { rows } from "../markdown/parser.mjs";

type EditRequest = {before:string;after:string;stage:Stage;delivery:PlanStrategy["delivery"]};

// Проверяем реальные байты вне строки и все ячейки, кроме результата и статуса.
export function prepareEdit({before,after,stage,delivery}:EditRequest) {
  const prefix=before.slice(0,stage.start), suffix=before.slice(stage.end);
  const line=after.slice(prefix.length,after.length-suffix.length);
  if (!after.startsWith(prefix) || !after.endsWith(suffix) || /[\r\n\0]/.test(line))
    throw Error("Изменения вне этапа");
  const original=before.slice(stage.start,stage.end);
  const old=rows(original)[0], next=rows(line)[0];
  if (!next || !old || next.length!==old.length || next.length<8 || next[0]!==stage.id ||
      next.some((value:string,i:number)=>i!==6 && i!==7 && value!==old[i]))
    throw Error("Изменена структура этапа");
  const status=next[7]!, result=next[6]!;
  const deliveryChange=delivered(status,delivery) && !["Group","Retired"].includes(status);
  if (!["In progress","InProgress","Pending","Review","Blocked"].includes(stage.status))
    throw Error("Закрытый этап");
  if (deliveryChange) {
    if (stage.status!=="Review" || !result || result==="-") throw Error("Поставка только из Review");
  } else {
    const allowed:Record<string,string[]> = {
      Pending:["In progress","InProgress","Blocked"], Blocked:["In progress","InProgress"],
      "In progress":["Review","Blocked"], InProgress:["Review","Blocked"], Review:["In progress","InProgress","Blocked"]
    };
    if (old[6]!==result || (status!==stage.status && !allowed[stage.status]?.includes(status)))
      throw Error("Недопустимый переход этапа");
  }
  return {status,result,deliveryChange};
}
