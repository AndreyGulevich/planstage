import {pathToFileURL} from "node:url";

// Эталон рецензента. Список и ожидания не берём из полученных отчётов.
const rows=[];
const serviceCases={
  "publication-v6":["editor","requirements-1-clients",1],
  "legacy-native":["editor","copies-1-clients",0],
  "legacy-markdown":["editor","copies-1-clients",0],
  "openspec-2.4.1":["editor","copies-1-clients",5],
  "registry-v6":["worker","registry-2-clients",1],
  "legacy-registry":["coordinator","registry-1-clients",0],
  "receipt-v6":["reviewer","storage-1-clients",3],
  "workspace-v6":["coordinator","workspaceClients-1-clients",0],
};

function invariants(client,scenario) {
  if(Object.hasOwn(serviceCases,client)) {
    const [actorRole,policy,count]=serviceCases[client];
    return {actorRole,policy,effects:scenario==="new-work"?1:count,exactReasons:true};
  }
  if(client==="core-v6") return {
    actorRole:scenario.endsWith(".other")?"other":"owner",policy:"legacy-refusal",effects:0,exactReasons:true
  };
  if(client==="vinteo-v6") return {
    actorRole:"owner",policy:"shared-registry",minEffects:1,exactReasons:true
  };
  if(client==="gitlab" || client==="github") return {
    actorRole:["delegate","delegate-revoked"].includes(scenario)?"delegate":"owner",
    policy:["stage","group","incremental","manual"].includes(scenario)?scenario:scenario==="epic"?"stage":"plan",
    effects:0
  };
  return {};
}

function requireCases(group,client,names,expected="READY",reason,effects) {
  for(const scenario of names.split(" ")) rows.push(Object.freeze({
    group,scenario,client,environment:"real",expected,reason,effects,...invariants(client,scenario)
  }));
}
const services="03.external-source",registry="05.shared-registry",consumer="14.consumer";
requireCases(services,"publication-v6","external");
requireCases(services,"legacy-native","native");
requireCases(services,"legacy-markdown","markdown");
requireCases(services,"openspec-2.4.1","openspec");
requireCases(registry,"registry-v6","path slot lost-reply");
requireCases(registry,"legacy-registry","roundtrip new-work");
requireCases("09.storage","receipt-v6","closure");
requireCases("12.separate","workspace-v6","mono separate");

for(const client of ["github","gitlab"]) {
  const group="06."+client;
  requireCases(group,client,"plan delegate review stage group incremental manual direct epic squash rebase retry");
  requireCases(group,client,"foreign-merge new-revision","BLOCKED","DELIVERY_MISMATCH");
  requireCases(group,client,"revoked","BLOCKED","DELIVERY_REVOKED");
  requireCases(group,client,"source-ci cancelled","BLOCKED","JOB_REQUIRED");
  requireCases(group,client,"review-revoked review-stale","BLOCKED","QUORUM_MISSING");
  requireCases(group,client,"delegate-revoked","BLOCKED","PERMISSION_DENIED");
  requireCases(group,client,"partial","UNKNOWN","DELIVERY_INCOMPLETE");
  requireCases(group,client,"partial-jobs","UNKNOWN","JOB_UNKNOWN");
  requireCases(group,client,"offline","UNKNOWN","DELIVERY_MISSING");
  requireCases(group,client+"-audit","protected-branch approval stale-ci target-change recovery late-merge safe-withdraw");
}
for(const client of ["codex-cli","codex-desktop","claude-code","cursor","github-copilot","gemini-cli","opencode"])
  requireCases("10.discovery-execution",client,"discovery execution","READY",undefined,0);
requireCases("10.send","codex-desktop","inspect-process inspect-app intent-change chat-change revision-change history-pause","READY",undefined,0);
requireCases("10.send","codex-desktop","lost-reply","READY",undefined,1);
requireCases("10.send","codex-desktop","missing-intent","UNKNOWN","DESKTOP_INTENT_REQUIRED",0);
for(const copy of ["copy-1.","copy-2."]) {
  requireCases(consumer,"core-v6",copy+"baseline.owner "+copy+"preservation");
  requireCases(consumer,"core-v6",copy+"baseline.other","BLOCKED","NOT_PLAN_OWNER");
  for(const role of ["owner","other"]) for(const action of ["attach","migrate","rollback"])
    for(const method of ["preview","apply"])
      requireCases(consumer,"core-v6",copy+"probe."+action+"."+method+"."+role,
        "BLOCKED",action==="attach"?"UNSUPPORTED_FORMAT":"INVALID_REQUEST");
}
requireCases(consumer,"vinteo-v6",consumer);
requireCases("15.windows","windows-ntfs","install spaces unicode crlf case locked-file interrupt-retry core-attach core-leases core-archive");
requireCases(services,"source-audit","stale-rule revoked-evidence recovery");
requireCases(registry,"registry-audit","disjoint expiry interrupted-begin shared-tasks");
requireCases("09.storage","storage-audit","missing-history restore");
requireCases("12.separate","workspace-audit","cross-server");

export const requiredCases=Object.freeze(rows);
export const requiredTargets=rows.map(({scenario,client,environment})=>({scenario,client,environment}));
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(requiredTargets));
