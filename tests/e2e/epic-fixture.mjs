import { createPlanStage, revision } from "../../dist/index.js";
import { fixture } from "./accept-fixture.mjs";

export function epic(t, epicMerge="git", delivery="commit") {
  const f=fixture(t);
  const {git,put,get,provider,root,id,path,body,evidence,record}=f;
  provider.type="gitlab";
  git("switch","-qc","epic/test");
  put("stage.txt","step one");
  git("add","stage.txt");
  f.commit();
  const head=git("rev-parse","HEAD");
  git("switch","-q","main");
  put(".planstage/config.yaml",get(".planstage/config.yaml")+
    "planDelivery:\n  allowed: [direct-commit, epic-mr, epic-commit]\n  epicMerge: [git, mr, none]\n");
  const api=createPlanStage({ root,provider });
  const strategy={delivery,epic:"epic/test",target:"main",epicMerge};
  const text=body.replace(/^strategy:\n(?:  .*\n)+/m,"strategy: "+JSON.stringify(strategy)+"\n")
    .replace(record.input,delivery==="mr"?"!17":head).replace("Committed",delivery==="mr"?"Merged":"Committed");
  put(path,text);
  Object.assign(record,{revision:revision(text),input:head});
  if (delivery==="mr") {
    record.source="gitlab";
    evidence.mergeRequests={"ST-01":{number:17,head,base:head,target:"epic/test",merged:head}};
  }
  const merge=(...opts)=>git("-c","user.name=Test","-c","user.email=test@example.invalid","merge",...opts,"epic/test");
  return {...f,api,text,head,merge,strategy,check:()=>api.acceptance(id,evidence),
    preview:()=>api.complete(id,{revision:record.revision,evidence,dryRun:true,reason:"OK"})};
}
