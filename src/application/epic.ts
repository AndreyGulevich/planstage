import type { DeliveryOptions, Status } from "../core/delivery.js";
import type { PlanStrategy } from "../core/strategy.js";
import { inspectEpicGit } from "../providers/local.mjs";
import { inspectChange, validChangeRequest, type DeliveryProvider } from "./change-provider.js";
import { contractProject } from "../validation/contracts.mjs";

export type EpicResult = {
  mode: "git" | "mr"; status: Status; reason?: string;
  source: string; target: string; head?: string; base?: string;
  start?: string; diffBase?: string;
  project?: string; projectId?: number; number?: number; merged?: string; approver?: number; run?: number;
};

export async function inspectEpic(root: string, strategy: PlanStrategy, stageHead: string | null,
  projectId: unknown, provider: DeliveryProvider | undefined,
  request: DeliveryOptions["epicRequest"], enterprise = false, planTargetSha?: string): Promise<EpicResult | undefined> {
  const { epic:source, epicMerge:mode, target } = strategy;
  if (!source || !mode || mode === "none") return;
  const fail = (reason: string, status: Status = "BLOCKED"): EpicResult => ({mode,source,target,status,reason});
  if (!stageHead) return fail("Не определена вершина эпика", "UNKNOWN");
  try {
    if (mode === "git") {
      const remote = async () => {
        if (provider?.type !== "gitlab" || !provider.branchHead) throw Error();
        return [await provider.branchHead(source),await provider.branchHead(target)];
      };
      if (enterprise && provider && provider.project !== contractProject(root)) return fail("Другой проект GitLab");
      const before = enterprise ? await remote() : undefined;
      const {head, base, included} = inspectEpicGit(root,source,target);
      if (before) {
        const after = await remote();
        if (before[0] !== after[0] || before[1] !== after[1]) return fail("Изменились ветки GitLab", "UNKNOWN");
        if (before[0] !== head || before[1] !== base || (planTargetSha && planTargetSha !== base))
          return fail("Локальная история не совпадает с GitLab");
      }
      if (head !== stageHead) return fail("Вершина эпика расходится с проверкой этапов",
        strategy.delivery === "mr" ? "BLOCKED" : "UNKNOWN");
      return { mode, source, target, head, base, status:included ? "READY" : "BLOCKED",
        ...(!included && {reason:"История целевой ветки ещё не включает эпик"}) };
    }
    if (!request?.merged || !validChangeRequest(request))
      return fail("Укажите номер, цель и полные SHA base, head, merged в epicRequest");
    if (request.target !== target || request.head !== stageHead || (planTargetSha && request.base !== planTargetSha)) return fail("Другая цель или вершина итогового MR");
    if (!provider?.branchHead || provider.type !== "gitlab") return fail("Нужен клиент GitLab", "UNKNOWN");
    if (provider.project !== contractProject(root)) return fail("Другой проект GitLab");
    const before = await provider.branchHead(source);
    if (!/^[a-f0-9]{40}$/.test(before)) return fail("Нет данных ветки GitLab", "UNKNOWN");
    if (before !== stageHead) return fail("Итоговый MR не соответствует вершине эпика");
    const config = { git:{base:"origin/"+target,target:"refs/heads/"+target},
      workflow:{delivery:"mr"}, provider:{type:"gitlab"} };
    const result = await inspectChange(provider,"check",request,{root,config,planStrategy:true,enterprise});
    if (await provider.branchHead(source) !== before) return fail("Ветка изменилась во время проверки", "UNKNOWN");
    if (!result.change || result.status !== "READY") return fail(result.reason ?? "Не подтверждён MR",result.status);
    const change = result.change;
    if (change.source !== source || ((enterprise || strategy.delivery === "mr") && projectId !== change.projectId))
      return fail("Другой проект или исходная ветка итогового MR");
    return { mode, status:"READY", source, target, project:result.project, projectId:change.projectId,
      head:change.head, base:change.base, merged:request.merged, number:change.number,
      start:change.start, diffBase:change.diffBase, approver:change.approver, run:change.run };
  } catch {
    return fail("Не удалось проверить ветки или историю эпика", "UNKNOWN");
  }
}
