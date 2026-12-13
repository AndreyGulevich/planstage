import {test} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {renameSync,mkdirSync} from "node:fs";
import {legacy,mapping} from "../helpers/legacy-delivery.mjs";
import {migrateDelivery,verifyDeliveryBoundary} from "../../dist/application/migrate-delivery.js";
import {createPlanStage} from "../../dist/index.js";
import {revision} from "../../dist/markdown/entities.mjs";

const project="demo/plans", mr=10;
const meta=text=>({mode:"100644",sha256:revision(text)});
const packages=[
  [process.env.PLANSTAGE_032_ARCHIVE,"3c00266eb323d22b715be51392a628ca721ba03397818f845de8e4cec59cac6b","0.3.2"],
  [process.env.PLANSTAGE_021_ARCHIVE,"5f3a766f3e4c2529b367f3f26896341df5038ad94739c557de5c2fa5ea0a290e","0.2.1"]
];
test("Разрешение обязательно и привязано к двум полным SHA, проекту и MR",t=>{
  const {root,head:base,write,save}=legacy(t);
  write("ci.yml","test");
  const head=save();
  for (const approval of [undefined,{base,head,project,mr:1},{base,head,project:"other",mr},{base,head:base,project,mr}])
    assert.throws(()=>verifyDeliveryBoundary(root,{base,head,project,mr,approval}),/разрешение/);
});
// Без явного имени схемы обе версии выбирают профиль с 24 разделами.
function historicalProject(t) {
  const project = legacy(t);
  const { config, read, write, save } = project;
  write(config, read(config).replace("schema: enterprise\n", ""));
  return { ...project, head: save() };
}

for (const [oldPackage,oldPackageDigest,version] of packages) {
  const options={skip:oldPackage ? false : "Нужен закреплённый архив "+version};
  test("Переход и обратный MR с отдельным описанием CI "+version,options,t=>{
    const {root,head:base,write,save,git}=historicalProject(t);
    const map=mapping(migrateDelivery(root,{inventory:true}));
    const {previewDigest,report}=migrateDelivery(root,{map});
    migrateDelivery(root,{map,previewDigest,apply:true});
    write("ci.yml","approved");
    const head=save();
    const companions=[{path:"ci.yml",before:null,after:meta("approved")}];
    const approval={project,mr,base,head,map,mode:"forward",report,companions};
    const run=a=>verifyDeliveryBoundary(root,{project,mr:a.mr,base:a.base,head:a.head,approval:a,oldPackage,oldPackageDigest});
    assert.throws(()=>run({...approval,companions:[]}),/ci.yml/);
    assert.throws(()=>run({...approval,report:"f".repeat(64)}),/журнал/);
    const result=run(approval);
    assert.equal(result.transitions.length,2);
    assert.ok(result.transitions.every(p=>p.firstApproval));
    write("docs/plans/active/README.md","[Other](clients.md)\n");
    assert.throws(()=>run({...approval,head:save(),companions:[...companions,{
      path:"docs/plans/active/README.md",before:meta("[Test](clients.md)\n"),after:meta("[Other](clients.md)\n")
    }]}),/README.md/);
    write("docs/plans/active/README.md","[Test](clients.md)\n");
    write("ci.yml","changed");
    assert.throws(()=>run({...approval,head:save()}),/ci.yml/);
    git("checkout","-qb","rollback",head);
    git("restore","--source",base,"--staged","--worktree",".");
    const reverse={...approval,mr:11,mode:"reverse",base:head,head:save(),forward:{base,head},
      companions:[{path:"ci.yml",before:meta("approved"),after:null}]};
    assert.throws(()=>run({...reverse,companions}),/ci.yml/);
    assert.deepEqual(run(reverse).transitions,[]);
  });
  test("Архивирование одного ID сохраняет материалы и обязательства "+version,options,t=>{
    const {root,write,read,save,files,git}=historicalProject(t);
    const incoming="guide.md",oldLink="См. [план](docs/plans/active/clients.md#test)";
    const newLink="См. [план](archive/clients.md#test)";
    write(incoming,oldLink);
    const base=save();
    const [plan]=migrateDelivery(root,{inventory:true}).plans;
    const from=files[0],to="archive/clients.md",index="archive/README.md";
    const pointer="docs/plans/active/README.md";
    const before=read(pointer);
    mkdirSync(join(root,"archive"));
    renameSync(join(root,from),join(root,to));
    const note="Открыта приёмка";
    const text="<!-- planstage:archive -->\n[SDK](../sdk/plans/active/sdk.md)\n"+plan.id+" [План](clients.md) [Источник](https://git.example/demo/plans/-/tree/"+base+")\n"+note;
    write(index,text);write(pointer,"# Active");write(incoming,newLink);
    const head=save();
    const archive={id:plan.id,scope:plan.scope,path:from,status:plan.status,revision:plan.revision,
      files:[{from,to,sha256:revision(read(to))}],index,obligations:[note]};
    const companions=[{path:index,before:null,after:meta(text)},{path:pointer,before:meta(before),after:meta("# Active")},
      {path:incoming,before:meta(oldLink),after:meta(newLink)}];
    const approval={project,mr,head,base,mode:"archive",archive,companions};
    const run=a=>verifyDeliveryBoundary(root,{project,mr,base,head:a.head,approval:a,oldPackage,oldPackageDigest});
    assert.throws(()=>run(approval),/README.md/);
    git("remote","add","origin","https://git.example/demo/plans.git");
    assert.throws(()=>run({...approval,archive:{...archive,obligations:[]}}),/обязательств/);
    write("unrelated/README.md","Other");
    assert.throws(()=>run({...approval,head:save(),companions:[...companions,
      {path:"unrelated/README.md",before:null,after:meta("Other")}]}),/unrelated/);
    git("checkout","-qb","approved",head);
    write(incoming,newLink+" и изменённые требования");
    assert.throws(()=>run({...approval,head:save(),companions:companions.map(item=>item.path===incoming?
      {...item,after:meta(read(incoming))}:item)}),/guide.md/);
    git("checkout","-qb","links",head);
    write(incoming,oldLink);
    assert.throws(()=>run({...approval,head:save(),companions:companions.filter(c=>c.path!==incoming)}),/guide.md/);
    git("checkout","-qb","source",head);
    const wrong=text.replace("demo/plans","other/repo");
    write(index,wrong);
    assert.throws(()=>run({...approval,head:save(),companions:companions.map(c=>c.path===index?
      {...c,after:meta(wrong)}:c)}),/README.md/);
    git("checkout","-qb","correct",head);
    git("remote","set-url","origin","https://other.example/demo/plans.git");
    assert.throws(()=>run(approval),/README.md/);
    git("remote","set-url","origin","git@git.example:demo/plans.git");
    const {archived}=run(approval);
    assert.equal(archived.id,plan.id);
    const map=mapping(migrateDelivery(root,{inventory:true}));
    assert.throws(()=>migrateDelivery(root,{map}),/архив/);
    map.archives=[{...archived,project:"other/repo"}];
    assert.throws(()=>migrateDelivery(root,{map}),/архив/);
    map.archives=[archived];
    const {previewDigest}=migrateDelivery(root,{map});
    assert.throws(()=>migrateDelivery(root,{map:{...map,archives:[{...archived,head:"0".repeat(40)}]}}));
    migrateDelivery(root,{map,previewDigest,apply:true});
    const converted=save();
    const api=createPlanStage({root});
    const sdk=api.locate("sdk");
    api.transition(sdk.id,"cancel",{revision:sdk.revision,reason:"Тест"});
    assert.equal(read(index),text);
    assert.equal(read(to).includes(plan.id),true);
    write(to,"unexpected");
    assert.throws(()=>api.transition(sdk.id,"cancel",{revision:sdk.revision,reason:"Тест"}),/архив/);
    git("restore","--source",converted,"--staged","--worktree",".");
    git("checkout","-qb","tamper",head);

    write(to,"changed");
    assert.throws(()=>run({...approval,head:save()}),/clients.md/);
  });
}
