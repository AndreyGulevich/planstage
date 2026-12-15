import { createPlan } from "./demo.mjs";

export function epicMr(api, epicMerge) {
  const name = "Поиск", slug = "search";
  return createPlan(api,{name,slug,issue:"DEMO-2",strategy:{delivery:"mr", epic:"epic/team", epicMerge},
    lines:["Введите запрос", "Ничего не найдено"]});
}
