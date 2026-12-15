import { createPlan } from "./demo.mjs";

export function epicCommit(api, epicMerge) {
  const name = "Таймер", slug = "timer";
  return createPlan(api,{name,slug,issue:"DEMO-3",strategy:{delivery:"commit", epic:"epic/solo", epicMerge},
    lines:["Запустить таймер", "Время вышло"]});
}
