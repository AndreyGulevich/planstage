import { Blocked, ForeignSource, requireEvidence as check } from "../providers/gitlab.mjs";
import { contractProject } from "../validation/contracts.mjs";
import { compareSnapshot } from "../git/snapshot.mjs";
import { measureChanges } from "../git/size.mjs";
import { snapshotDigest, type Status } from "../core/delivery.js";
import type { Data } from "../schemas/registry.js";

export type ChangeRequest = { number: number; target: string; base: string; head: string; merged?: string };
export type ChangeAction = "describe" | "size" | "check" | "ci";
export type Change = Omit<ChangeRequest, "merged"> & {
  projectId: number;
  title: string;
  source: string;
  merged: string | null;
  author?: number;
  approver?: number;
  approvalHead?: string;
  runHead?: string;
  reviewId?: number;
  run?: number;
  start: string;
  diffBase?: string;
};
export interface DeliveryProvider {
  type: "github" | "gitlab";
  project: string;
  currentUser?(): Promise<{id:number}>;
  branchHead?(branch: string): Promise<string>;
  inspect(request: ChangeRequest, verify: boolean, strictApproval?: boolean): Promise<Change>;
}
export type ChangeResult = {
  status: Status;
  reason?: string;
  verified: boolean;
  provider?: DeliveryProvider["type"];
  project?: string;
  change?: Change;
  size?: ReturnType<typeof measureChanges>;
};
type Workspace = {
  planStrategy?: boolean;
  enterprise?: boolean;
  root: string;
  config: { git?: Data; workflow?: Data; provider?: Data; size?: Data; schema?: string };
};
const sha = (s: unknown) => typeof s === "string" && /^[a-f0-9]{40}$/.test(s);
export function validChangeRequest({number, target, head, base, merged}: ChangeRequest) {
  return Number.isSafeInteger(number) && number > 0 && typeof target === "string" && !!target.trim() &&
    sha(head) && sha(base) && (merged === undefined || sha(merged));
}
const branch = (s: unknown) => String(s).replace(/^(?:refs\/heads\/|(?:refs\/remotes\/)?origin\/)/, "");

export async function inspectChange(
  provider: DeliveryProvider,
  action: ChangeAction,
  request: ChangeRequest,
  workspace?: Workspace
): Promise<ChangeResult> {
  const verify = action === "ci" || action === "check";
  try {
    if (!provider?.inspect || !["github", "gitlab"].includes(provider.type)) throw Error();
    const { type, project } = provider;
    const { number, target, head, base, merged } = request;
    if (!["ci", "check", "describe", "size"].includes(action) || !validChangeRequest(request))
      throw Error();
    if (workspace) {
      const { git: refs, provider: selected, workflow, schema } = workspace.config;
      check(contractProject(workspace.root) === project, "Другой проект origin");
      check(
        (selected?.type ?? "gitlab") === type &&
          (!workflow?.delivery || workflow.delivery === (type === "github" ? "pr" : "mr")),
        "Провайдер расходится с политикой"
      );
      check(type !== "github" || (schema && schema !== "enterprise"), "Enterprise требует GitLab");
      for (const ref of [refs?.target, refs?.base])
        if (ref) check(sha(ref) ? ref === base : branch(ref) === target, "Другая цель проекта");
    }
    const input = Object.freeze({ number, target, head, base, merged });
    const change = await provider.inspect(input, verify, workspace?.enterprise);
    const id = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;
    if (
      !id(change.projectId) || !sha(change.start) ||
      !change.source ||
      typeof change.title !== "string" ||
      (verify && (!id(change.approver) || !id(change.run)))
    )
      throw Error();
    check(
      (change.approvalHead === undefined || change.approvalHead === head) &&
        (change.runHead === undefined || change.runHead === head) &&
        change.number === number &&
        change.target === target &&
        change.head === head &&
        change.base === base &&
        change.merged === (merged ?? null),
      "Ответ не соответствует запросу"
    );
    const digest = (data: Change) => snapshotDigest(JSON.parse(JSON.stringify(data)));
    const original = digest(change);
    const result: ChangeResult = { status: "READY", verified: verify, provider: type, project, change };
    if (action === "size") {
      if (!workspace) throw Error();
      const { root, config } = workspace;
      // Исходная пара сохранена провайдером и после fast-forward, squash или rebase.
      if (type === "gitlab" && !sha(change.diffBase)) throw Error();
      const snapshot = compareSnapshot(root, { base: change.start, head }, (s: unknown) => s);
      if (snapshot.base === head || (change.diffBase && change.diffBase !== snapshot.base)) throw Error();
      result.size = measureChanges(snapshot, {
        analyzer: "git",
        warning: Math.min(350, Number(config.size?.limit ?? 400)),
        ...config.size,
      });
      if (result.size.status === "fail") {
        result.status = "BLOCKED";
        result.reason = "Превышен размер изменения";
      }
    }
    const again = await provider.inspect(input, verify, workspace?.enterprise);
    if (digest(again) !== original)
      return {status:workspace?.planStrategy ? "UNKNOWN" : "BLOCKED", verified:false, reason:"Изменились данные поставки"};
    return result;
  } catch (e) {
    // Для проверок без стратегии сохраняем прежний UNKNOWN для MR из форка.
    return e instanceof Blocked || (workspace?.planStrategy && e instanceof ForeignSource)
      ? { status: "BLOCKED", verified: false, reason: e.message }
      : {
          status: "UNKNOWN",
          verified: false,
          reason: "Не удалось подтвердить данные провайдера, параметры или историю Git",
        };
  }
}
