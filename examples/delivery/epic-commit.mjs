export function epicCommit(api, epicMerge) {
  const name = "Таймер", slug = "timer";
  const plan = api.create({ name, slug, issue:"DEMO-3", delivery:"commit", epic:"epic/solo", epicMerge });
  return { ...plan, name, slug, lines:["Запустить таймер", "Время вышло"] };
}
