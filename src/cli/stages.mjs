// Общее представление этапов для терминала и браузера. Все проверки остаются открытыми.
export function stageSections(steps, enterprise, delivery) {
  const stages = [],
    checks = [],
    criteria = [];
  let total = 0;
  for (const { id, title, size, deps, check } of steps) {
    if (
      !title.trim() ||
      !check.trim() ||
      !/^\d+$/.test(size) ||
      [title, deps, check].some((value) => /[|\r\n]/.test(value))
    )
      throw Error("Проверьте название, зависимости, оценку и проверку этапа " + id);
    total += Number(size);
    const key = id.replace("ST-", "CHECK-");
    stages.push(
      `| ${id} | ${title} | ${deps || "Нет"} | ${size} | 0 | ${size} | ${enterprise ? "Нет" : "-"} | Pending |`,
    );
    if (enterprise) {
      checks.push(`| ${key} | ${check} | Нет | Нет | ${id} | Запланировано |`);
      criteria.push(`- [ ] ${key}: ${check}\n- Статус — Запланировано`);
    } else checks.push(`| ${key} | ${id} ${check} | Pending |`);
  }
  if (enterprise) {
    const unit = delivery === "commit" ? "Коммиты реализации" : "MR реализации";
    stages.unshift(
      "| Показатель | Значение |",
      "| --- | --- |",
      `| Этапы верхнего уровня | ${steps.length} |`,
      "| Подэтапы | 0 |",
      `| ${unit} | ${steps.length} |`,
      `| Добавления логики | ${total} |`,
      "| Удаления логики | 0 |",
      `| Общий объём логики | ${total} |`,
      "",
      `| ID | Название | Зависимости | + | − | Всего | ${delivery === "commit" ? "SHA" : "MR"} | Статус |`,
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    checks.unshift(
      "| ID | Название | Требование | Сценарий | Этап | Статус |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    checks.push("", criteria.join("\n\n"));
  }
  return { stages: stages.join("\n"), checks: checks.join("\n") };
}
