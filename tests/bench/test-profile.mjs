import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";

const local = file => relative(process.cwd(),realpathSync(file)).split(sep).join("/");

// События start/pass выдаются в порядке дерева даже при параллельном запуске файлов.
export default async function* profile(source) {
  const cases = [], parents = [], repeats = new Map(), order = [];
  const durations = {};
  let summary, offset = 0, finished = true;
  for await (const {type,data} of source) {
    if (type==="test:dequeue" && data.file && (data.name===data.file || data.name===local(data.file)))
      order.push(local(data.file));
    if (type==="test:start") parents[data.nesting] = data.name;
    if (type==="test:summary") {
      if (!data.file) { summary = data; continue; }
      // У test:pass путь может указывать на общий модуль регистрации.
      const owner = local(data.file);
      if (Object.hasOwn(durations,owner) || !data.success || !data.counts.tests ||
          data.counts.tests!==cases.length-offset) finished = false;
      durations[owner] = data.duration_ms;
      while (offset<cases.length) cases[offset++].file = owner;
    }
    if ((type!=="test:pass" && type!=="test:fail") || data.details.type==="suite") continue;
    const names = [...parents.slice(0,data.nesting), data.name];
    const outcome = data.skip ? "SKIP" : data.todo ? "TODO" : type==="test:pass" ? "PASS" :
      ["cancelledByParent","testTimeoutFailure"].includes(data.details.error?.failureType) ? "CANCEL" : "FAIL";
    cases.push({names,file:data.file && local(data.file),outcome,ms:data.details.duration_ms});
  }
  for (const item of cases) {
    const {file,names} = item;
    const id = JSON.stringify([file,names]);
    const repeat = (repeats.get(id) ?? 0)+1;
    repeats.set(id,repeat);
    item.key = JSON.stringify([file,names,repeat]);
    delete item.names;
  }
  yield JSON.stringify({cases,durations,order,summary,finished:finished && offset===cases.length});
}
