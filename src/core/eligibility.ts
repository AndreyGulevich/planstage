import { delivered } from "./lifecycle.js";
import type { Plan, Stage } from "./model.js";
import type { DeliveryReport, Status } from "./delivery.js";

type Reason = { code: string; status: Exclude<Status,"READY">; path: string[] };
export interface Eligibility {
  stage: string;
  status: Status;
  action: "start" | "continue" | "closed";
  reasons: Reason[];
  dependencies: string[];
  revision: string;
}

export function evaluateEligibility(plan: Pick<Plan,"id"|"status"|"stages">, revision: string,
                                    report: DeliveryReport, mode?: string) {
  const vertices = new Map(plan.stages.map(s => [s.id,s]));
  const queue: Stage[] = [];
  const incoming = new Map<string,number>();
  const children = new Map<string,Stage[]>();
  if (vertices.size !== plan.stages.length) throw Error("Повтор ID этапа");
  for (const stage of plan.stages) {
    const deps = stage.status === "Retired" ? [] : stage.dependencies;
    if (new Set(deps).size !== deps.length) throw Error("Повтор зависимости");
    if (!deps.length) queue.push(stage);
    incoming.set(stage.id,deps.length);
    for (const id of deps) {
      const parent = vertices.get(id);
      if (!parent || ["Retired","Group"].includes(parent.status)) throw Error("Недопустимая зависимость " + id);
      if (!children.has(id)) children.set(id,[]);
      children.get(id)!.push(stage);
    }
  }
  const steps = new Map(report.steps.map(s => [s.id,s]));
  const stale = report.id !== plan.id || report.revision !== revision || steps.size !== report.steps.length;
  const results = new Map<string,Eligibility>();
  const paths = new Map<string,Map<string,string[]>>();
  for (const stage of queue) {
    const {id,status} = stage;
    const parents = new Map<string,string[]>();
    if (status !== "Retired") for (const dep of stage.dependencies) {
      parents.set(dep,[id,dep]);
      for (const [ancestor,path] of paths.get(dep)!)
        if (!parents.has(ancestor)) parents.set(ancestor,[id,...path]);
    }
    paths.set(id,parents);
    const reasons: Reason[] = [];
    const action = status === "Pending" ? "start" :
      ["In progress","InProgress","Review"].includes(status) ? "continue" : "closed";
    if (plan.status !== "active") reasons.push({code:"PLAN_INACTIVE",status:"BLOCKED",path:[id]});
    if (action === "closed") reasons.push({code:"STAGE_CLOSED",status:"BLOCKED",path:[id]});
    if (stale) reasons.push({code:"STALE_REPORT",status:"UNKNOWN",path:[id]});
    else for (const [ancestor,path] of parents) {
      const state = steps.get(ancestor)?.status ?? "UNKNOWN";
      const declared = vertices.get(ancestor)!.status;
      if (mode ? !delivered(declared,mode) : !["Committed","Merged","Accepted"].includes(declared))
        reasons.push({code:"DEPENDENCY_OPEN",status:"BLOCKED",path});
      else if (state !== "READY") reasons.push({code:"DEPENDENCY_UNVERIFIED",status:state,path});
    }
    results.set(id,{stage:id,action,revision,dependencies:[...parents.keys()],reasons,status:decision(reasons)});
    for (const child of children.get(id) ?? []) {
      incoming.set(child.id,incoming.get(child.id)!-1);
      if (!incoming.get(child.id)) queue.push(child);
    }
  }
  if (results.size !== vertices.size) throw Error("Цикл зависимостей");
  return results;
}

export function decision(reasons: Reason[]): Status {
  return reasons.some(r=>r.status==="BLOCKED") ? "BLOCKED" : reasons.length ? "UNKNOWN" : "READY";
}
