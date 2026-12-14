import { checkSnapshot, protocol, unavailable, validOutcome, type Registry } from "../core/registry.js";

// При отказе чтения нельзя подменять снимок пустым или считать ID свободным.
// До обращения к выбранному адаптеру сверяем его с сохранённой привязкой.
export function checkedRegistry(registry: Registry, source = registry.source): Registry {
  const check = () => {
    if (registry.protocol !== protocol || !source || registry.source !== source)
      throw Error("Проверьте источник и протокол реестра");
  };
  return {
    protocol, source, supportsV4: registry.supportsV4,
    async read(project) {
      check();
      const snap=checkSnapshot(structuredClone(await registry.read(project)), project);
      if (snap.protocol===2 && !registry.supportsV4) throw Error("UNSUPPORTED_PROTOCOL");
      return snap;
    },
    async lookup(project, id) {
      check();
      const saved = structuredClone(await registry.lookup(project,id));
      if (saved !== null && !validOutcome(saved,id,true)) throw Error("Проверьте исход операции");
      return saved;
    },
    async apply(op) {
      try {
        check();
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
