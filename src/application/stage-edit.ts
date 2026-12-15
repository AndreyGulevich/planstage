import type { Stage } from "../core/model.js";
import type { PlanStrategy } from "../core/strategy.js";
import { delivered } from "../core/lifecycle.js";
import { parseDocument, rows } from "../markdown/parser.mjs";
import { blocks } from "../markdown/entities.mjs";
import { range } from "../markdown/sections.mjs";

type EditRequest = {before:string;after:string;stage:Stage;delivery:PlanStrategy["delivery"];single?:boolean};

// В enterprise статус ручной строки повторён в паспорте этапа. Заголовки
// определяем по Markdown, чтобы пример кода не мог сместить границу правки.
export function withStageStatus(text:string,stage:Stage,status:string):string {
  if (stage.status===status) return text;
  const {body,end}=range(text,"18");
  const section=text.slice(body,end);
  const headings=parseDocument(section).sections as {depth:number;start:number}[];
  const titles=headings.filter(h=>h.depth===3);
  const index=titles.findIndex(h=>/^### (ST-\d+(?:\.\d+)?)\s/.exec(section.slice(h.start))?.[1]===stage.id);
  if (index<0) throw Error("Нет карточки этапа");
  const fields=headings.filter(h=>h.depth===4 && h.start>titles[index]!.start &&
    h.start<(titles[index+1]?.start??section.length));
  const header=section.slice(fields[0]?.start,fields[1]?.start);
  const [line,extra]=header.matchAll(/^(Ветка `[^`\r\n]+`, )([^\r\n.]+)\./gm);
  if (!header.startsWith("#### 18.1.") || !fields[1] || !line || extra || line[2]!==stage.status)
    throw Error("Проверьте статус в паспорте этапа");
  const offset=body+fields[0]!.start+line.index+line[1]!.length;
  return text.slice(0,offset)+status+text.slice(offset+stage.status.length);
}

// Проверяем реальные байты вне строки и все ячейки, кроме результата и статуса.
export function prepareEdit({before,after,stage,delivery,single}:EditRequest) {
  if (single) {
    const status=rows(after.slice(stage.start,after.indexOf("\n",stage.start)))[0]?.[7];
    if (!status) throw Error("Нет статуса этапа");
    before=withStageStatus(before,stage,status);
  }
  // Сопоставляем только проверенные SHA-256 одного и того же реестра.
  // Все остальные байты, включая соседние строки таблицы, проверяются ниже.
  if (before.includes("<!-- plan:17 ")) {
    const registry=blocks(before).get("17");
    if (registry?.kind==="plan" && registry.body<=stage.start && stage.end<registry.to) {
      const updated=blocks(after).get("17");
      if (updated?.kind!=="plan" || updated.from!==registry.from)
        throw Error("Изменения вне этапа");
      before=before.slice(0,registry.from)+
        before.slice(registry.from,registry.body).replace(registry.hash,updated.hash)+
        before.slice(registry.body);
    }
  }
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
