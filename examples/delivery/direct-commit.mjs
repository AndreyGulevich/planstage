export function directCommit(api) {
  const name = "Опечатки", slug = "copy";
  const plan = api.create({ name, slug, issue:"DEMO-1", delivery:"commit", target:"main" });
  return { ...plan, name, slug, lines:["Сохранить изменения", "Закрыть окно"] };
}
