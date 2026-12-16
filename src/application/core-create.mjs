import { createPlanStageCore } from "./core.mjs";
import { installation } from "./installation.js";
import { failure } from "../kernel/hash.mjs";
import { canonicalPath } from "../kernel/layout.mjs";
import { validId } from "../kernel/document.mjs";
import { git, legacyWriteBlocked } from "../storage/transactions.mjs";

// Обычная команда сохраняет черновик. Активация требует заполненных задач
// и отдельной проверки готовности по правилам проекта.
export async function createCoreDraft(options, input) {
  const { name, slug, issue, base, schema, type, operationId, digest, dryRun } = input;
  if (!validId(slug) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      ![name, issue, base, schema, type].every(value => value === undefined ||
        (value.trim() && !/[\r\n\0]/.test(value)))) throw Error("Проверьте параметры плана");
  // После переноса доступом управляет журнал Core. До него потеря старой
  // конфигурации при наличии привязки или манифеста не означает новый проект.
  if (!legacyWriteBlocked(options.root)) {
    const state = installation(options.root);
    if (state.kind === "uncertain") return failure(state.reason, "UNKNOWN");
  }
  const documents = { issue };
  if (base) {
    const sha = git(options.root, "rev-parse", "--verify", "--end-of-options", base + "^{commit}");
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha)) throw Error("Проверьте SHA базы");
    documents.base = base + " " + sha;
  }
  const api = createPlanStageCore(options);
  const request = { action: "propose", id: slug, title: name, goal: name, documents,
    ...(schema && { schema }), ...(type && { type }), ...(operationId && { operationId }) };
  let result;
  if (digest) {
    result = await api.apply({ ...request, digest });
  } else {
    result = await api.preview(request);
    if (!dryRun && result.status === "READY") {
      result = await api.apply({ ...request, operationId: result.operationId, digest: result.digest });
    } else if (!dryRun && operationId && result.reasons?.[0]?.code === "OPERATION_CONFLICT") {
      // Повтор после потери ответа. Только apply сверяет весь исходный запрос.
      const prior = await api.recover({ operationId });
      if (prior.status === "READY" && prior.action === "propose" && prior.digest)
        result = await api.apply({ ...request, digest: prior.digest });
      else if (prior.status === "UNKNOWN") return prior;
    }
  }
  if (result.reasons?.[0]?.code === "MIGRATION_REQUIRED")
    return failure("MIGRATION_REQUIRED", result.status, "Проверьте перенос проекта через planstage core migrate inspect --json.");
  if (!result.plan) return result;
  const path = result.plan.layout === "directory" ? "docs/plans/" + slug + "/plan.md" : canonicalPath(slug);
  const actor = result.plan.history.at(-1).actor;
  return { ...result, path, slug, actor, schemaVersion: result.plan.version, dryRun: Boolean(dryRun) };
}
