import { checkSnapshot, protocol, unavailable, validOutcome, type Operation, type Registry, type Snapshot } from "../core/registry.js";

// При отказе чтения нельзя подменять снимок пустым или считать ID свободным.
// До обращения к выбранному адаптеру сверяем его с сохранённой привязкой.
export function checkedRegistry(registry: Registry, source = registry.source, validate?: (snapshot: Snapshot) => void): Registry & {
  apply(op: Operation, beforeApply?: () => void): ReturnType<Registry["apply"]>;
} {
  const check = () => {
    if (registry.protocol !== protocol || !source || registry.source !== source)
      throw Error("Проверьте источник и протокол реестра");
  };
  async function read(project: string) {
    check();
    const snap = checkSnapshot(structuredClone(await registry.read(project)), project);
    check();
    validate?.(snap);
    return snap;
  }
  return {
    protocol, source, read,
    get supportsV3Snapshot() { return registry.supportsV3Snapshot; },
    async lookup(project, id) {
      check();
      const saved = structuredClone(await registry.lookup(project,id));
      if (saved !== null && !validOutcome(saved,id,true)) throw Error("Проверьте исход операции");
      return saved;
    },
    async apply(op: Operation, beforeApply?: () => void) {
      try {
        const snap = await read(op.project);
        if (snap.protocol !== 3)
          return {...unavailable(op,source),status:"BLOCKED",reasons:["LEGACY_REGISTRY"]};
        if (registry.supportsV3Snapshot !== true) return unavailable(op,source);
      } catch {
        return unavailable(op, source);
      }
      // Сохраняем причину локального отказа отдельно от ошибок адаптера.
      beforeApply?.();
      try {
        const result = structuredClone(await registry.apply(structuredClone(op)));
        if (!validOutcome(result,op.id,result.status === "READY") ||
            result.status === "READY" && (result.inputDigest !== op.inputDigest || result.kind !== op.kind))
          return unavailable(op, source);
        return result;
      } catch {
        return unavailable(op, source);
      }
    },
  };
}
