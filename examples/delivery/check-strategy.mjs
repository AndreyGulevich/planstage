import { createPlanStage } from "planstage";
import { isDeepStrictEqual } from "node:util";

// Запускать доверенную копию этого файла и пакета из CI.
// approved берётся из согласованной редакции, отдельно от проверяемой ветки.
export function checkStrategies(root, approved, trusted) {
  const api = createPlanStage({ root, trusted });
  const { plans, errors } = api.doctor();
  if (errors.length) throw Error("Проверьте каталог планов");
  const remaining = new Set(Object.keys(approved));
  for (const { id, feature } of plans) {
    if (!feature) continue;
    if (!remaining.delete(id)) throw Error("Нужно согласовать новый план " + id);
    const { plan } = api.model(id);
    if (!plan || plan.id !== id || plan.schemaVersion !== approved[id].schemaVersion ||
        !isDeepStrictEqual(plan.strategy, approved[id].strategy))
      throw Error("Изменилась версия или стратегия " + id);
  }
  if (remaining.size) throw Error("Отсутствуют согласованные планы " + [...remaining].join(", "));
}
