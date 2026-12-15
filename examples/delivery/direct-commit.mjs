import { createPlan } from "./demo.mjs";

export function directCommit(api) {
  const name = "Опечатки", slug = "copy";
  return createPlan(api,{name,slug,issue:"DEMO-1",strategy:{delivery:"commit", target:"main"},
    lines:["Сохранить изменения", "Закрыть окно"]});
}
