export function sections(count, sha, shape = "chain") {
  const result = { goal: "Пауза", scope: "Раунд", architecture: "Часы", risks: "Повтор",
    limits: "До 400 строк", evidence: "Локальный прогон" };
  const id = i => String(i).padStart(2, "0");
  const table = fn => Array.from({length:count}, (_, index) => fn(id(index+1), index+1)).join("\n");
  result.stages = table((n,i) => {
    const dependency = i === 1 ? "Нет" : "ST-" + id(shape === "fan" ? 1 : i-1);
    const status = i === 1 && sha ? sha + " | Committed" : "- | Pending";
    return `| ST-${n} | Этап ${n} | ${dependency} | 1 | 0 | 1 | ${status} |`;
  });
  result.checks = table((n,i) => `| CHECK-${n} | ST-${n} Время | ${i === 1 && sha ? "Passed" : "Pending"} |`);
  result.requirements = table(n => `| FR-${n} | Таймер ${n} |`);
  result.traceability = table(n => `FR-${n} → ST-${n} → CHECK-${n}`);
  return result;
}
