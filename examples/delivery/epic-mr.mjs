export function epicMr(api, epicMerge) {
  const name = "Поиск", slug = "search";
  const plan = api.create({ name, slug, issue:"DEMO-2", delivery:"mr", epic:"epic/team", epicMerge });
  return { ...plan, name, slug, lines:["Введите запрос", "Ничего не найдено"] };
}
