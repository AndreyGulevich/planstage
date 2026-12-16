import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";

const local = file => relative(process.cwd(),realpathSync(file)).split(sep).join("/");

// События start/pass выдаются в порядке дерева даже при параллельном запуске файлов.
export default async function* profile(source) {
  const cases = [], parents = [], repeats = new Map(), order = [];
  const durations = {};
  let summary, plan;
  for await (const {type,data} of source) {
    if (type==="test:dequeue" && data.file && (data.name===data.file || data.name===local(data.file))) order.push(local(data.file));
    if (type==="test:start") parents[data.nesting] = data.name;
    if (type==="test:plan" && !data.nesting && !data.file) plan = data.count;
    if (type==="test:summary") {
      if (data.file) durations[local(data.file)] = data.duration_ms;
      else summary = data;
    }
    if (type!=="test:pass" && type!=="test:fail") continue;
    const file = local(data.file);
    const names = [...parents.slice(0,data.nesting), data.name];
    const id = JSON.stringify([file,names]);
    const repeat = (repeats.get(id) ?? 0)+1;
    repeats.set(id,repeat);
    const outcome = data.skip ? "SKIP" : data.todo ? "TODO" : type==="test:pass" ? "PASS" :
      ["cancelledByParent","testTimeoutFailure"].includes(data.details.error?.failureType) ? "CANCEL" : "FAIL";
    cases.push({key:JSON.stringify([file,names,repeat]),file,outcome,ms:data.details.duration_ms});
  }
  // Старые версии Node завершают поток планом верхнего уровня.
  if (!summary && plan>0 && plan===cases.filter(c=>JSON.parse(c.key)[1].length===1).length) {
    summary = {counts:{tests:cases.length},success:cases.every(c=>["PASS","SKIP"].includes(c.outcome))};
  }
  yield JSON.stringify({cases,durations,order,summary});
}
