// Демонстрация для отдельного временного Git-проекта. GitLab заменён ответами по реальной истории Git.
import assert from "node:assert/strict";
import { mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { dirname,join } from "node:path";
import { parse,stringify } from "yaml";
import { fill } from "../../tests/helpers/enterprise-plan.mjs";

export async function demonstrate({root,git,library}) {
  const {createPlanStage,createGitlabProvider,revision}=library;
  const project="https://gitlab.example.test/group/repo";
  const put=(name,text)=>{
    mkdirSync(dirname(join(root,name)),{recursive:true});
    writeFileSync(join(root,name),text);
  };
  const save=message=>{
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm",message);
    return git("rev-parse","HEAD");
  };
  const get=path=>readFileSync(join(root,path),"utf8");
  const config=".planstage/config.yaml";
  const settings=parse(get(config));
  delete settings.workflow.requireStageMerge;
  delete settings.workflow.requireSuccessfulCI;
  const allowed=["direct-mr","epic-commit","direct-commit","epic-mr"];
  settings.size.analyzer="git";
  settings.planDelivery={allowed,epicMerge:["git","mr"]};
  put(config,stringify(settings));
  git("remote","add","origin",project);
  git("switch","-qc","next");
  save("Project");
  const heads=name=>git("rev-parse","refs/heads/"+name);
  const refresh=name=>git("update-ref","refs/remotes/origin/"+name,heads(name));
  refresh("next");
  const requests=new Map();
  let approved=true;
  const provider=createGitlabProvider({project,async get(path,query) {
    if (!path) return {id:7,web_url:project};
    if (path.startsWith("/repository/branches/")) {
      const name=decodeURIComponent(path.split("/").at(-1));
      return {name,commit:{id:heads(name)}};
    }
    if (path.endsWith("/raw")) return git("show",query.ref+":"+decodeURIComponent(path.split("/")[3]))+"\n";
    if (path==="/repository/merge_base") return {id:git("merge-base",...query["refs[]"])};
    const iid=Number(path.split("/")[2]);
    const {sha,start,source,target}=requests.get(iid);
    if (path.endsWith("/approvals")) return {iid,project_id:7,approved,
      approved_by:[{user:{id:12},approved_at:"2026-12-13T10:01:00Z"}]};
    if (path.endsWith("/versions")) return [{id:iid,head_commit_sha:sha,
      base_commit_sha:start,start_commit_sha:start,created_at:"2026-12-13T10:00:00Z"}];
    if (path.startsWith("/pipelines/")) return {id:iid,sha,source:"merge_request_event",
      ref:"refs/merge-requests/"+iid+"/head",status:"success",project_id:7};
    return {iid,web_url:project+"/-/merge_requests/"+iid,project_id:7,source_project_id:7,target_project_id:7,
      state:"merged",sha,source_branch:source,target_branch:target,author:{id:5},has_conflicts:false,
      merge_commit_sha:null,squash_commit_sha:null,diff_refs:{head_sha:sha,start_sha:start,base_sha:start},
      head_pipeline:{id:iid,sha,status:"success"}};
  }});
  const previews=new Map();
  const api=createPlanStage({root,provider,hooks:{classify:path=>path.startsWith("docs/")?"Описание":null,closure:({id})=>previews.get(id)}});
  const plans=[];
  for(const [index,slug] of allowed.entries()){
    const [mode,delivery]=slug.split("-");
    const epic=mode==="epic"?"epic/"+slug:undefined;
    const start=heads("next"),number=index*3+1;
    const {id,path}=api.create({name:slug,slug,issue:"TEST-"+number,target:"next",delivery,...(epic && {epic,epicMerge:"git"})});
    const template=get(path), file=slug+".js", dir="docs/feature-assets/"+slug+"/mr/";
    const body=opts=>fill(template,{...opts,file,delivery}).replace(/!([23])\b/g,(_,n)=>"!"+(number+Number(n)-1)).trimEnd()+"\n";
    put(path,body({draft:true}));
    const description=api.mr(id,{type:"plan",dryRun:true});
    assert.equal(description.errors,undefined,JSON.stringify(description.errors));
    put(dir+"plan.md",description.description);
    const sha=save("Approve "+id);
    refresh("next");
    requests.set(number,{sha,start,source:"codex/plan-"+slug,target:"next"});
    const update=opts=>put(path,body(opts).replace("codex/plan-"+slug+" |","codex/plan-"+slug+" !"+number+" "+sha+" |"));
    update({draft:true});
    save("Record approval");
    refresh("next");
    plans.push({id,path,file,dir,slug,delivery,epic,update,sha,number});
  }
  assert.deepEqual(api.list().map(p=>p.deliveryPolicy.kind).sort(),[...allowed].sort());
  for(const p of plans){
    const {id,file,dir,slug,delivery,epic,update,sha,number}=p;
    const target=epic??"next";
    if(epic) git("switch","-qc",epic);
    refresh(target);
    const evidence={records:[]}, revisions={};
    const stamp=()=>{ for(const r of evidence.records) r.revision=api.locate(id).revision; };
    for(const n of [1,2]){
      const stage="ST-0"+n;
      const ready=await api.readiness(id,{stage,evidence});
      assert.equal(ready.readiness,"READY",JSON.stringify(ready));
      const start=heads(target);
      put(file,"export const start = 1;\n"+(n===2?"export const stop = 2;\n":""));
      if(delivery==="mr") put(dir+stage+".md","## Паспорт\n\n- ID плана — "+id+"\n- ID шага — "+stage+
        "\n- Оценка — +1/−0 = 1. Факт +1/−0 = 1.\n- MR плана — [!"+number+"]("+project+"/-/merge_requests/"+number+"), SHA "+sha+"\n");
      const input=save(slug+" "+stage);
      if(delivery==="mr") requests.set(number+n,{sha:input,start,source:"codex/stage-"+slug+"-"+stage,target});
      revisions["sha"+n]=input;
      update(revisions);
      const log=slug+"-"+stage+".log";
      put(log,id+" "+stage);
      evidence.records.push({plan:id,stage,check:"CHECK-0"+n,source:delivery==="mr"?"gitlab":"commit",
        author:"Test",limitations:[],result:"passed",input,log,digest:revision(get(log))});
      stamp();
      save("Record "+stage);
      refresh(target);
    }
    if(epic) {git("switch","-q","next");git("merge","--ff-only",epic);refresh("next");}
    if (slug==="direct-mr") {
      const split=api.migrate(id,{to:"directory",dryRun:true});
      api.migrate(id,{to:"directory",revision:split.revision});
      put(p.path.slice(0,-3)+"/assets/image.png",Buffer.from([137,80,78,71,255,0]));
      stamp();
      save("Split plan");
      refresh("next");
    }
    if (slug==="direct-commit") {
      put("obsolete.js","export const old = 1;\n");
      const start=save("Previous API");
      git("rm","-q","obsolete.js");
      const removal=save("Remove obsolete export");
      requests.set(25,{sha:removal,start,source:"remove-api",target});
      put(p.path,get(p.path).replace(/^- Контракт FR-01 — .*$/m,
        "- Удаление FR-01 — [удалено]("+project+"/-/merge_requests/25)"));
      stamp();
      save("Record removal");
      refresh("next");
    }
    p.evidence=evidence;
  }
  for(const {id,evidence} of plans){
    const options={evidence,revision:api.locate(id).revision,reason:"Пройдено [CI]("+project+")",dryRun:true};
    const preview=await api.complete(id,options);
    assert.equal(preview.status,"READY",JSON.stringify([preview.acceptance,await api.delivery(id,evidence)]));
    const apply={...options,dryRun:false,previewDigest:preview.previewDigest};
    approved=false;
    await assert.rejects(api.complete(id,apply));
    approved=true;
    await api.complete(id,apply);
    if (!previews.size) {
      const options={type:"plan",dryRun:true};
      assert.ok(api.mr(id,options).errors.some(e=>e.message.includes("факты закрытия")));
      previews.set(id,preview.previewDigest);
      const mr=api.mr(id,options);
      assert.equal(mr.errors,undefined,JSON.stringify(mr.errors));
      put(mr.canonical,mr.description);
      assert.deepEqual(api.checkMr(id,options).errors,[]);
    }
    const receipt=api.receipt(id).receipt;
    assert.equal(receipt.version,2);
    assert.equal(receipt.checks.length,2);
    assert.equal(receipt.previewDigest,preview.previewDigest);
  }
  return api.list({status:"completed"});
}
