import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {parse,stringify} from "yaml";
import {legacyProject} from "../helpers/packed.mjs";
import {installed} from "../helpers/scenario.mjs";
import {fill} from "../helpers/enterprise-plan.mjs";

for(const delivery of ["mr","commit"]) for(const format of ["feature","sdk"])
test("Паспорт, матрица и карточки Enterprise сохраняют согласование для "+delivery+" в "+format,async()=>{
  const {cwd:root,git}=legacyProject("enterprise");
  const {createPlanStage,markdown,agreement}=await installed();
  const config=join(root,".planstage/config.yaml");
  const settings=parse(readFileSync(config,"utf8"));
  delete settings.workflow.requireStageMerge;
  delete settings.workflow.requireSuccessfulCI;
  settings.scopes={project:{format}};
  settings.planDelivery={allowed:["direct-"+delivery],epicMerge:[]};
  writeFileSync(config,stringify(settings));
  git("remote","add","origin","https://gitlab.example.test/group/repo");
  const api=createPlanStage({root});
  const {id,path}=api.create({name:"Таймер",slug:"clock",issue:"DEMO-1",target:"next",delivery});
  const file=join(root,path);
  const original=readFileSync(file,"utf8");
  const draft=fill(original,{draft:true,delivery});
  const generated=api.write(id,{revision:api.locate(id).revision,entity:"ST",
    input:{title:"Запуск", files:[{path:"client.js",added:1,deleted:0}],chains:[["IM-01","US-01","FR-01","Нет","CHECK-01"]]}});
  const preview=api.locate(id).text;
  if(delivery==="commit"){
    assert.match(preview,/1 коммит реализации/);
    assert.match(preview,/Всего \| SHA \| Статус/);
    assert.match(preview,/Тест \| SHA \|/);
    assert.doesNotMatch(preview,/MR|после слияния/);
  } else assert.match(preview,/1 MR реализации/);
  assert.equal(generated.entityId,"ST-01");
  const save=(content)=>{
    writeFileSync(join(root,"client.js"),content);
    git("add","client.js");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Step");
    return git("rev-parse","HEAD");
  };
  const sha1=save("export const start = 1;\n");
  const sha2=save("export const start = 1;\nexport const stop = 2;\n");
  git("update-ref","refs/remotes/origin/next",sha2);
  for(const [options,mode] of [[{draft:true},"review"],[{sha1},"review"],[{sha1,sha2},"final"]]){
    const source=fill(original,{delivery,...options});
    assert.deepEqual(agreement(markdown(source),true),agreement(markdown(draft),true));
    if(options.sha2 && delivery==="commit") assert.ok(source.includes("Коммит "+sha2+"."));
    writeFileSync(file,source);
    const {errors,pending}=api.validate(id,{mode});
    assert.deepEqual([...errors,...pending],[]);
    const {plan,diagnostics}=api.model(id);
    assert.deepEqual(diagnostics,[]);
    const done=delivery==="mr"?"Merged":"Committed";
    assert.deepEqual(plan.stages.map(s=>s.status),[options.sha1?done:"Pending",options.sha2?done:"Pending"]);
    assert.deepEqual(plan.stages[1].dependencies,["ST-01"]);
  }
});
