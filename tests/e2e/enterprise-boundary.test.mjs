import {codeBlocks} from "../helpers/doc-examples.mjs";
import {test,mock} from "node:test";
import childProcess from "node:child_process";
import fs from "node:fs";
import {syncBuiltinESMExports} from "node:module";
import assert from "node:assert/strict";
import {basename,dirname,join} from "node:path";
import {renameSync,mkdirSync,symlinkSync} from "node:fs";
import {legacyManifest,legacy,mapping} from "../helpers/legacy-delivery.mjs";
import {migrateDelivery,verifyDeliveryBoundary} from "../../dist/application/migrate-delivery.js";
import {createPlanStage} from "../../dist/index.js";
import {revision} from "../../dist/markdown/entities.mjs";
import {comparisonDirectory} from "../../dist/git/snapshot.mjs";
import {readPlan} from "../../dist/markdown/directory.js";
import {render} from "../../dist/markdown/render.js";
import {live} from "../../dist/storage/source.mjs";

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

function archiveExample(fixture,version) {
  const {root,write,read,save,files}=fixture;
  const incoming="guide.md",oldLink="См. [план](docs/plans/active/clients.md#test)";
  const newLink="См. [план](archive/clients.md#test)";
  legacyManifest(fixture,version);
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
  const values={BASE:base,HEAD:head,PLAN:plan.revision,INDEX:revision(text),
    PREVIOUS:revision(before),NEXT:revision("# Active"),LINK:revision(oldLink),REDIRECT:revision(newLink)};
  const [example]=codeBlocks("docs/enterprise-transition.ru.md","json");
  assert.ok(example,"Пример разрешения на архивирование");
  const approval=JSON.parse(example,(_,value)=>typeof value==="string" && Object.hasOwn(values,value) ? values[value] : value);
  assert.deepEqual(approval,{project,mr,head,base,mode:"archive",archive,companions});
  return {approval,plan,incoming,newLink,oldLink,text,to};
}

test("Пример разрешения на архивирование проходит сверку деревьев до проверки старого пакета",t=>{
  const fixture=historicalProject(t);
  const {root,git}=fixture;
  const {approval}=archiveExample(fixture);
  git("remote","add","origin","https://git.example/demo/plans.git");
  // Не подменяем прежний клиент. Полный сценарий с архивом выполняется ниже.
  const check=a=>verify(root,a,[root,packages[0][1]]);
  assert.throws(()=>check({...approval,archive:undefined}),/состав архива/);
  const changed=structuredClone(approval);
  changed.archive.files[0].sha256="0".repeat(64);
  assert.throws(()=>check(changed),/clients.md/);
  assert.throws(()=>check(approval),/архив версии/);
});

for (const [oldPackage,oldPackageDigest,version] of packages) {
  const options={skip:oldPackage ? false : "Нужен закреплённый архив "+version};
  test("Переход и обратный MR с отдельным описанием CI "+version,options,t=>{
    const {root,write,save,git}=largeProject(t);
    const base=git("rev-parse","HEAD");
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
    const fixture=largeProject(t);
    const {root,write,read,save,git,editTree,commitTree,blob}=fixture;
    const {approval,plan,incoming,newLink,oldLink,text,to}=archiveExample(fixture,version);
    const {archive,companions,head}=approval;
    const {index,path:from}=archive;
    const run=a=>verify(root,a,[oldPackage,oldPackageDigest]);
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
    assert.throws(()=>run({...approval,head:withEmpty(fixture,head,head,"archive/empty")}),/archive\/empty/);
    const map=mapping(migrateDelivery(root,{inventory:true}));
    assert.throws(()=>migrateDelivery(root,{map}),/архив/);
    map.archives=[{...archived,project:"other/repo"}];
    assert.throws(()=>migrateDelivery(root,{map}),/архив/);
    map.archives=[archived];
    const {previewDigest,report}=migrateDelivery(root,{map});
    assert.throws(()=>migrateDelivery(root,{map:{...map,archives:[{...archived,head:"0".repeat(40)}]}}));
    migrateDelivery(root,{map,previewDigest,apply:true});
    const converted=save();
    const forward={project,mr:mr+1,mode:"forward",base:head,head:converted,map,report,companions:[]};
    assert.equal(run(forward).transitions.length,1);
    const reverse={...forward,mr:mr+2,base:converted,mode:"reverse",forward:{base:head,head:converted},
      head:git("commit-tree",git("rev-parse",head+"^{tree}"),"-p",converted,"-m","Reverse")};
    const traced=traceBoundary(()=>run(reverse));
    assert.deepEqual(traced.result.transitions,[]);
    assert.equal(traced.metrics.trees,3); // рабочая пара и исходная редакция архива
    const external="elsewhere.md", body="[Старая ссылка]("+from+")";
    for (const a of [approval,forward]) for (const name of [external,incoming]) {
      const oid=blob(body+" "+a.mode+" "+name);
      const bad=commitTree(editTree(a.head,["100644 "+oid+"\t"+name]),a.head);
      const {metrics}=traceBoundary(()=>assert.throws(()=>run({...a,head:bad,companions:a.companions.filter(f=>f.path!==name)}),
        error=>error.message.includes(name)));
      assert.equal(metrics.bodies.has(oid),false);
    }
    const api=createPlanStage({root});
    const sdk=api.locate("sdk");
    const cancelled=api.transition(sdk.id,"cancel",{revision:sdk.revision,reason:"Тест"});
    assert.equal(cancelled.status,"cancelled");
    assert.equal(read(index),text);
    assert.equal(read(to).includes(plan.id),true);
    write(to,"unexpected");
    assert.throws(()=>api.transition(sdk.id,"cancel",{revision:sdk.revision,reason:"Тест"}),/архив/);
    git("restore","--source",converted,"--staged","--worktree",".");
    git("checkout","-qb","tamper",head);
    git("clean","-fd");

    write(to,"changed");
    assert.throws(()=>run({...approval,head:save()}),/clients.md/);
  });
}

test("Снимок отклоняет отсутствующий обычный объект и объект ссылки вне inventory",async t=>{
  const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
  const {root,head,git,commitTree,blob}=legacy(t);
  git("update-index","--add","--cacheinfo","100644,"+blob("")+",empty");
  assert.doesNotThrow(()=>snapshot(root,commitTree(git("write-tree"),head)));
  for (const mode of ["100644","120000"]) {
    git("update-index","--add","--cacheinfo",mode+","+"1".repeat(40)+",missing");
    const tree=git("write-tree","--missing-ok");
    const base=commitTree(tree,head),next=commitTree(tree,base);
    for (const sha of [base,next]) assert.throws(()=>snapshot(root,sha),/missing/);
  }
});

function converted(t, setup = () => {}) {
  const fixture=historicalProject(t);
  setup(fixture);
  const {root,git,save}=fixture;
  const base=git("rev-parse","HEAD"), map=mapping(migrateDelivery(root,{inventory:true}));
  const {previewDigest,report}=migrateDelivery(root,{map});
  migrateDelivery(root,{map,previewDigest,apply:true});
  const head=save();
  return {...fixture,approval:{project,mr,base,head,map,mode:"forward",report,companions:[]}};
}

function verify(root, approval, [oldPackage,oldPackageDigest]) {
  const {project,mr,base,head}=approval;
  return verifyDeliveryBoundary(root,{project,mr,base,head,approval,oldPackage,oldPackageDigest});
}

function withEmpty(fixture,ref,parent,path = "empty") {
  const {git,plumbing,commitTree}=fixture;
  const add=(tree, parts)=>{
    const entries=git("ls-tree",tree).split("\n").filter(Boolean);
    const [name,...rest]=parts;
    const i=entries.findIndex(line=>line.endsWith("\t"+name));
    const subtree=rest.length ? add(entries[i].split(/[\t ]/)[2],rest) : plumbing(["mktree"],"");
    const entry="040000 tree "+subtree+"\t"+name;
    if (i<0) entries.push(entry);
    else entries[i]=entry;
    return plumbing(["mktree"],entries.join("\n")+"\n");
  };
  return commitTree(add(ref,path.split("/")),parent);
}

const oldRelease=packages[1];
test("Forward и обе стороны reverse сверяют пустые деревья", {skip:!oldRelease[0]},t=>{
  const f=converted(t);
  const {root,git,commitTree,approval}=f;
  const {base,head}=approval;
  const emptyHead=withEmpty(f,head,head,"docs/plans/active/empty");
  assert.equal(git("ls-tree","-rlz",head),git("ls-tree","-rlz",emptyHead));
  assert.throws(()=>verify(root,{...approval,head:emptyHead},oldRelease),/docs\/plans\/active\/empty/);
  const reverse={...approval,mr:11,mode:"reverse",base:head,
    head:commitTree(git("rev-parse",base+"^{tree}"),head),forward:{base,head}};
  assert.deepEqual(verify(root,reverse,oldRelease).transitions,[]);
  assert.throws(()=>verify(root,{...reverse,head:withEmpty(f,base,head)},oldRelease),/снимок возврата/);
  assert.throws(()=>verify(root,{...reverse,base:emptyHead,
    head:commitTree(git("rev-parse",base+"^{tree}"),emptyHead)},oldRelease),/снимок возврата/);

  const nested="docs/plans/active/empty", emptyBase=withEmpty(f,base,base,nested);
  git("reset","--hard",emptyBase);
  const map=mapping(migrateDelivery(root,{inventory:true}));
  const {previewDigest,report}=migrateDelivery(root,{map});
  migrateDelivery(root,{map,previewDigest,apply:true});
  const without=f.save();
  const deletion={...approval,base:emptyBase,head:without,map,report};
  assert.throws(()=>verify(root,deletion,oldRelease),e=>e.message.includes(nested));
  const move=withEmpty(f,without,without,"docs/plans/active/moved-empty");
  assert.throws(()=>verify(root,{...deletion,head:move},oldRelease),e=>e.message.includes(nested));
});

test("Граница проверяет корень по Git, локальный перенос проверяет диск",
  {skip:!oldRelease[0] || process.platform==="win32"},t=>{
    const f=converted(t);
    renameSync(join(f.root,"docs"),join(f.root,"other"));
    symlinkSync("other",join(f.root,"docs"));
    assert.throws(()=>migrateDelivery(f.root,{inventory:true}),/Символическая ссылка/);
    assert.equal(verify(f.root,f.approval,oldRelease).transitions.length,2);
  });

test("Preview и граница проверяют файлы и префиксы в историческом archive.head",t=>{
  const {root,head:base,write,git,blob,commitTree,read,files,editTree,save}=historicalProject(t);
  const from=files[0], to="archive/material/README.md", index="archive/README.md";
  const [record]=migrateDelivery(root,{inventory:true}).plans;
  renameSync(join(root,from),join(root,"clients.saved"));
  write(to,read("clients.saved"));
  git("add",to);
  git("update-index","--force-remove",from);
  const note="Прежние обязательства";
  const pointer="<!-- planstage:archive -->\n"+record.id+" [План](material/README.md) "+
    "[Источник](https://git.example/demo/plans/-/tree/"+base+")\n"+note;
  write(index,pointer);
  write("docs/plans/active/README.md","# Active");
  git("add",index,"docs/plans/active/README.md");
  git("remote","add","origin","https://git.example/demo/plans.git");
  const clean=git("write-tree");
  git("update-index","--add","--cacheinfo","120000,"+blob("absent")+","+from);
  const archived=commitTree(git("write-tree"),base);
  const current=commitTree(clean,archived);
  git("reset","--hard",current);
  renameSync(join(root,"clients.saved"),join(root,".git","clients.saved"));
  const map=mapping(migrateDelivery(root,{inventory:true}));
  const archive={...record, path:from, base,head:archived,project,index,indexDigest:revision(pointer),
    files:[{from,to,sha256:revision(read(to))}],obligations:[note]};
  map.archives=[archive];
  const movedOid=git("rev-parse",current+":"+to);
  traceBoundary(metrics=>{
    assert.throws(()=>migrateDelivery(root,{map}),error=>error.message.includes(from)&&error.message.includes(archived));
    assert.equal(metrics.bodies.has(movedOid),false);
  });
  const goodBase=commitTree(clean,base);
  git("reset","--hard",goodBase);
  map.archives=[{...archive,head:goodBase}];
  const {previewDigest,report}=migrateDelivery(root,{map});
  assert.ok(report);
  if (!oldRelease[0]) return;
  migrateDelivery(root,{map,previewDigest,apply:true});
  const goodHead=save(), convertedTree=git("rev-parse",goodHead+"^{tree}");
  const link=blob("outside");
  for (const [linked,path] of [[archived,from],...[dirname(from),to].map(path=>[
    commitTree(editTree(goodBase,["120000 "+link+"\t"+path]),base),path
  ])]) {
    const badBase=commitTree(clean,linked), badHead=commitTree(convertedTree,badBase);
    const badMap={...map,archives:[{...archive,head:linked}]};
    const forward={project,mr,mode:"forward",base:badBase,head:badHead,map:badMap,report,companions:[]};
    const reverse={...forward,mr:mr+1,mode:"reverse",base:badHead,head:commitTree(clean,badHead),
      forward:{base:badBase,head:badHead}};
    traceBoundary(metrics=>{
      for (const a of [forward,reverse])
        assert.throws(()=>verify(root,a,oldRelease),error=>error.message.includes(path)&&error.message.includes(linked));
      assert.equal(metrics.bodies.has(movedOid),false);
    });
  }
});

test("Неизменённые посторонние ссылки и бинарные файлы сохраняют результат forward",
  {skip:!oldRelease[0]},async t=>{
    const setup={
      control:()=>{},
      symlinks:f=>f.saveLinks({
        "external-link":"absent", absolute:"/absent", cycle:"cycle", relative:"docs/plans"
      }),
      large:f=>{ f.write("video.bin",Buffer.alloc(16*1024*1024+1)); f.save(); },
      total:f=>{
        for (let i=0;i<9;i++) f.write("movie-"+i+".bin",Buffer.alloc(15*1024*1024,i));
        f.save();
      },
    };
    let expected,volume;
    for (const [name,prepare] of Object.entries(setup)) await t.test(name,t=>{
      const {root,approval}=converted(t,prepare);
      const {result:{base,head,...meaning},metrics}=traceBoundary(()=>verify(root,approval,oldRelease));
      assert.equal(metrics.trees,2);
      t.diagnostic(JSON.stringify({read:metrics.bytes,written:metrics.written}));
      assert.equal(base,approval.base);
      assert.equal(head,approval.head);
      assert.equal(meaning.transitions.length,2);
      if (expected) {
        assert.deepEqual(meaning,expected);
        assert.deepEqual([metrics.bytes,metrics.written],volume);
      } else {
        expected=meaning;
        volume=[metrics.bytes,metrics.written];
      }
    });
  });

test("Снимок отклоняет неканонический режим, который ls-tree округляет до 100644",async t=>{
  const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
  const {root,head,git,plumbing,commitTree,blob}=legacy(t);
  const object=Buffer.from(blob("content"),"hex");
  const raw=Buffer.concat([Buffer.from("100664 sample\0"),object]);
  const tree=plumbing(["hash-object","-t","tree","--literally","-w","--stdin"],raw);
  const sha=commitTree(tree,head);
  assert.match(git("ls-tree",sha),/^100644/);
  assert.throws(()=>snapshot(root,sha),/sample/);
});

test("Объект другого типа не считается blob даже с размером в ls-tree",async t=>{
  const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
  const {root,head,git,plumbing,commitTree}=legacy(t);
  const object=Buffer.from(git("rev-parse",head+"^{tree}"),"hex");
  const raw=Buffer.concat([Buffer.from("100644 sample\0"),object]);
  const tree=plumbing(["hash-object","-t","tree","--literally","-w","--stdin"],raw);
  const sha=commitTree(tree,head);
  assert.match(git("ls-tree","-l",sha),/^100644 blob \w+ +\d+\tsample/);
  assert.throws(()=>snapshot(root,sha),/sample/);
});

function largeProject(t) {
  const fixture=historicalProject(t);
  const {write,save,saveLinks}=fixture;
  write("unrelated/video.bin",Buffer.alloc(73_989_045,42));
  for (let i=0;i<4;i++) write("unrelated/part-"+i+".bin",Buffer.alloc(15*1024*1024,i));
  save();
  saveLinks({"unrelated/link":"../absent"});
  return fixture;
}

function traceBoundary(run, options={}) {
  const spawn=childProcess.spawnSync, write=fs.writeFileSync, mkdtemp=fs.mkdtempSync;
  const metrics={trees:0,bytes:0,written:0,bodies:new Set(),temps:[]};
  const probes=[
    mock.method(childProcess,"spawnSync",(command,args,settings)=>{
      if (options.failDoctor && args[0]==="--input-type=module") return {error:Error("test doctor")};
      const result=spawn(command,args,settings);
      if (args[1]==="ls-tree") metrics.trees++;
      if (args[1]==="cat-file" && args[2]==="blob") {
        metrics.bodies.add(args[3]);
        metrics.bytes+=result.stdout?.length ?? 0;
      }
      return result;
    }),
    mock.method(fs,"writeFileSync",(path,body,settings)=>{
      if (typeof path==="string" && settings?.flag==="wx") {
        const parts=path.split(/[\\/]/);
        const dir=parts.findIndex(p=>p.startsWith("feature-size-"));
        if (dir>=0 && ["base","head"].includes(parts[dir+1])) {
          if (options.failWrite) throw Error("test write");
          metrics.written+=Buffer.byteLength(body);
        }
        if (dir>=0 && /^\d+$/.test(parts[dir+1]) && options.failSpill) throw Error("test spill");
      }
      return write(path,body,settings);
    }),
    mock.method(fs,"mkdtempSync",(...args)=>{
      const result=mkdtemp(...args);
      if (basename(result).startsWith("feature-size-")) metrics.temps.push(result);
      return result;
    }),
  ];
  syncBuiltinESMExports();
  try { return {result:run(metrics),metrics}; }
  finally {
    for (const probe of probes) probe.mock.restore();
    syncBuiltinESMExports();
    for (const path of metrics.temps) assert.equal(fs.existsSync(path),false,path);
  }
}

test("Forward отклоняет изменения пути, OID, режима и ссылок до чтения новых тел",
  {skip:!oldRelease[0]},t=>{
    const f=converted(t,f=>{ f.write("external/old","AB"); f.save(); f.saveLinks({"external/link":"missing"}); });
    const {root,approval,blob,editTree,commitTree,git}=f;
    const {base,head}=approval;
    const old=git("rev-parse",head+":external/old"), fresh=blob("CD");
    const link=blob("another destination");
    const remove=path=>"0 "+"0".repeat(40)+"\t"+path;
    const row=(mode,oid,path)=>mode+" "+oid+"\t"+path;
    for (const [path,rows,companion] of [
      ["external/add",[row("100644",fresh,"external/add")]],
      ["external/old",[remove("external/old")]],
      ["external/old",[remove("external/old"),row("100644",old,"external/new")]],
      ["external/old",[row("100755",old,"external/old")]],
      ["external/old",[row("100644",fresh,"external/old")]],
      ["external/link",[row("120000",link,"external/link")],{path:"external/link",before:meta("missing"),after:meta("another destination")}],
      ["external/old",[row("120000",link,"external/old")]],
    ]) {
      const altered=commitTree(editTree(head,rows),head);
      const forward={...approval,head:altered,companions:companion ? [companion] : []};
      const reverse={...approval,mr:11,mode:"reverse",base:altered,
        head:commitTree(git("rev-parse",base+"^{tree}"),altered),forward:{base,head}};
      traceBoundary(metrics=>{
        assert.throws(()=>verify(root,forward,oldRelease),e=>e.message.includes(path));
        assert.throws(()=>verify(root,reverse,oldRelease),/снимок возврата/);
        assert.equal(metrics.bodies.has(fresh),false);
        assert.equal(metrics.bodies.has(link),false);
      });
    }
  });

test("Репетиция с 21 425 путями и более 533 МБ читает только данные проверки",
  {skip:!oldRelease[0]},async t=>{
    const f=converted(t,f=>{
      const rows=[], small=f.blob("data");
      for (let i=0;i<21_425;i++) rows.push("100644 "+small+"\tbulk/"+i+".bin");
      rows.push("100644 "+f.blob(Buffer.alloc(73_989_045,42))+"\tbulk/video.bin");
      for (let i=0;i<30;i++) rows.push("100644 "+f.blob(Buffer.alloc(15*1024*1024,i))+"\tbulk/clip-"+i);
      const ref=f.git("rev-parse","HEAD");
      const tree=f.editTree(ref,rows);
      f.git("read-tree",tree);
      f.plumbing(["update-index","--skip-worktree","--stdin"],rows.map(row=>row.split("\t")[1]).join("\n")+"\n");
      f.git("update-ref","HEAD",f.commitTree(tree,ref),ref);
    });
    const {root,approval,git}=f;
    const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
    const rows=[...snapshot(root,approval.base).tree.values()];
    const total=rows.reduce((bytes,row)=>bytes+row.size,0);
    assert.ok(rows.length>=21_425 && total>=533_000_000);
    const {result,metrics}=traceBoundary(()=>verify(root,approval,oldRelease));
    assert.equal(result.transitions.length,2);
    assert.equal(metrics.trees,2);
    assert.equal(metrics.bodies.has(git("rev-parse",approval.base+":bulk/video.bin")),false);
    assert.ok(metrics.bytes<1024*1024 && metrics.written<1024*1024);
    t.diagnostic(JSON.stringify({paths:rows.length,total,read:metrics.bytes,written:metrics.written}));
  });

test("Обязательный Markdown сохраняет лимит файла и общий бюджет описи, companions и doctor",
  {skip:!oldRelease[0]},t=>{
    for (const shared of [false,true]) {
      const anchor="outside/anchor.md", companion="pipeline.bin";
      const size=(shared ? 2 : 16)*1024*1024+1;
      const before=Buffer.alloc(15*1024*1024,65),after=Buffer.alloc(before.length,66);
      const f=converted(t,f=>{
        f.write(anchor,Buffer.alloc(size,65));
        f.write("docs/plans/active/README.md","[Test](clients.md) [Anchor](../../../"+anchor+"#title)");
        if (shared) {
          for (let i=0;i<7;i++) f.write("docs/feature-assets/load-"+i,Buffer.alloc(16*1024*1024,i));
          f.write(companion,before);
        }
        f.save();
      });
      const {root,approval,blob,editTree,commitTree}=f;
      if (shared) {
        approval.head=commitTree(editTree(approval.head,["100644 "+blob(after)+"\t"+companion]),approval.head);
        approval.companions=[{path:companion,before:meta(before),after:meta(after)}];
      }
      const {metrics}=traceBoundary(()=>assert.throws(()=>verify(root,approval,oldRelease),/outside\/anchor.md/));
      assert.ok(metrics.bytes<(shared ? 144 : 1)*1024*1024);
    }
  });

test("Каталог doctor очищается после успеха, сбоя записи и отказа процесса",
  {skip:!oldRelease[0]},t=>{
    const {root,approval}=converted(t);
    const run=()=>verify(root,approval,oldRelease);
    assert.ok(traceBoundary(run).metrics.temps.length);
    for (const [option,pattern] of [["failWrite",/test write/],["failDoctor",/test doctor/]]) {
      const {metrics}=traceBoundary(()=>assert.throws(run,pattern),{[option]:true});
      assert.ok(metrics.temps.length);
    }
  });

test("Исторический кеш выгружает более 256 МиБ, не перечитывает Git и очищает временные тела",async t=>{
  const {withSnapshots}=await import("../../dist/storage/delivery-migration.mjs");
  const {root,head,git,blob,editTree,commitTree}=legacy(t);
  const bytes=16*1024*1024, versions=[];
  for (let i=0;i<17;i++) {
    const oid=blob(Buffer.alloc(bytes,i));
    versions.push(commitTree(editTree(head,["100644 "+oid+"\tarchive.bin"]),head));
  }
  const check=fn=>withSnapshots(root,[head],fn);
  const {metrics}=traceBoundary(()=>check(({get})=>{
    const active=get(head);
    active.bytes("docs/plans/active/README.md");
    let peak=0;
    for (const [index,sha] of versions.entries()) {
      const snapshot=get(sha);
      assert.equal(snapshot,get(sha));
      const size=snapshot.bytes("archive.bin").length;
      assert.equal(size,bytes);
      assert.equal(snapshot.bytes("archive.bin")[0],index);
      assert.equal(snapshot.retainedBytes,0);
      peak=Math.max(peak,size+active.retainedBytes);
    }
    t.diagnostic(JSON.stringify({history:bytes*versions.length,peakBodyBytes:peak}));
    assert.ok(peak<=bytes+active.retainedBytes);
  }));
  assert.equal(metrics.trees,versions.length+1);
  assert.equal(metrics.bytes,versions.length*bytes+Buffer.byteLength("[Test](clients.md)\n"));
  const failure=traceBoundary(()=>assert.throws(()=>check(({get})=>get(versions[0]).bytes("archive.bin")),/test spill/),
    {failSpill:true});
  assert.equal(failure.metrics.temps.length,1);
  assert.equal(traceBoundary(()=>check(({get})=>get(versions[0]).bytes("archive.bin"))).metrics.bytes,bytes);
});

test("Точный каталог doctor сохраняет диагностику двух исторических и текущего клиента",async t=>{
  const {checkSnapshot,previous}=await import("../../dist/application/delivery-boundary.mjs");
  const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
  const {doctorInputs}=await import("../../dist/storage/doctor-snapshot.mjs");
  const clients=[...packages.filter(([archive])=>archive),[null,null,"0.16.0-alpha.4"]];
  for (const [oldPackage,oldPackageDigest,version] of clients) await t.test(version,async t=>{
    const f=oldPackage ? historicalProject(t) : converted(t);
    const {root,write,read,save}=f;
    const tmp=comparisonDirectory();
    t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
    const api=oldPackage ? previous(tmp,{oldPackage,oldPackageDigest}) : new URL("../../dist/index.js",import.meta.url).href;
    const {createPlanStage}=await import(api);
    renameSync(join(root,".planstage"),join(root,".planflow"));
    renameSync(join(root,"docs"),join(root,"handbook"));
    const config=".planflow/config.yaml";
    write(config,read(config).replaceAll("docs/","handbook/"));
    const external="outside/guide one.md";
    write(external,"# Title\r\n");
    write("outside/parent","blocking file");
    write("outside/tile.png","image");
    write("outside/dir/file","unnecessary bytes");
    write("handbook/plans/active/README.md",[
      "[Test](clients.md) [Duplicate](clients.md) [SDK](../../../sdk/plans/active/sdk.md#test)",
      "![Image][tile] [Directory](../../../outside/dir/) [No file](../../../outside/missing)",
      "[Wrong anchor](../../../outside/guide%20one.md#missing) [Exists](../../../outside/guide%20one.md)",
      "[Bad parent](../../../outside/parent/child)",
      "",
      "[tile]: ../../../outside/tile.png",
    ].join("\r\n"));
    const sdk=f.files[1];
    const assembled=readPlan(live(root),sdk,read(sdk));
    for (const [name,text] of render(sdk,assembled+"\n[Guide](../../../outside/guide%20one.md#title)\r\n"))
      write(name,text);
    const ref=save();
    const snap=snapshot(root,ref);
    const inputs=doctorInputs(root,snap);
    assert.ok(inputs.files.has(external));
    assert.ok(inputs.presence.has("outside/tile.png"));
    assert.ok(inputs.directories.has("outside/dir"));
    assert.ok(inputs.missing.includes("outside/missing"));
    assert.equal(inputs.presence.has("outside/dir/file"),false);
    assert.equal(inputs.presence.has(external),false);
    function compareSnapshot(commit,dir) {
      const expected=createPlanStage({root}).doctor();
      const actual=checkSnapshot(root,join(tmp,dir),api,snapshot(root,commit));
      assert.deepEqual(actual,{ids:expected.plans.map(p=>p.id),errors:JSON.parse(JSON.stringify(expected.errors))});
      return actual.errors;
    }
    const errors=compareSnapshot(ref,"whole");
    for (const code of ["BROKEN_LINK","BROKEN_ANCHOR","DUPLICATE_INDEX","UNSAFE_PATH"])
      assert.ok(errors.some(e=>e.code===code),code);
    write("sdk/plans/active/sdk/unexpected.txt","unexpected");
    assert.ok(compareSnapshot(save(),"broken").some(e=>e.code==="UNREADABLE_FILE"));
  });
});

test("Неоднозначная ссылка и Git-ссылка в проверяемом пути блокируют подготовку doctor",async t=>{
  const {doctorInputs}=await import("../../dist/storage/doctor-snapshot.mjs");
  const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
  const f=historicalProject(t);
  const {root,write,save,blob,editTree,commitTree}=f;
  const index="docs/plans/active/README.md", body="[Test](clients.md)";
  write("external/Guide.md","# Test");
  write(index,body+" [Case](../../../external/guide.md#test)");
  assert.throws(()=>doctorInputs(root,snapshot(root,save())),/Неоднозначный путь/);

  write(index,body+" [Target](../../../linked/absent.md#test)");
  const base=save(), link=blob("outside"), folder="docs/plans/active", frag="sdk/plans/active/sdk/plan.md";
  for (const path of ["linked",".planstage",".planstage/config.yaml",folder,frag]) {
    const tree=editTree(base,["120000 "+link+"\t"+path]);
    traceBoundary(metrics=>{
      assert.throws(()=>doctorInputs(root,snapshot(root,commitTree(tree,base))),e=>e.message.includes("Символическая ссылка "+path));
      assert.equal(metrics.bodies.has(link),false);
    });
  }
});

test("Индекс с другим регистром не заменяет отсутствующий README.md",async t=>{
  const {doctorInputs}=await import("../../dist/storage/doctor-snapshot.mjs");
  const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
  const {root,head,git,editTree,commitTree}=historicalProject(t);
  const old="docs/plans/active/README.md", alias="docs/plans/active/readme.md";
  const oid=git("rev-parse",head+":"+old);
  const tree=editTree(head,["0 "+"0".repeat(40)+"\t"+old,"100644 "+oid+"\t"+alias]);
  assert.throws(()=>doctorInputs(root,snapshot(root,commitTree(tree,head))),/Неоднозначный путь/);
});

test("Вложенное состояние другой области сохраняет неожиданный элемент составного плана",async t=>{
  const {doctorInputs}=await import("../../dist/storage/doctor-snapshot.mjs");
  const {snapshot}=await import("../../dist/storage/delivery-migration.mjs");
  const {root,config,files,read,write,save}=historicalProject(t);
  write(config,read(config)+"  nested: {plans: docs/plans/active}\n");
  const path="docs/plans/active/active.md";
  for (const [file,body] of render(path,read(files[0]))) write(file,body);
  const unexpected="docs/plans/active/active/_extra";
  write(unexpected,"unexpected element");
  const inputs=doctorInputs(root,snapshot(root,save()));
  assert.ok(inputs.presence.has(unexpected));
});

test("Новая ошибка doctor блокирует переход, даже если прежняя исчезла",{skip:!oldRelease[0]},t=>{
  const path="outside/guide.md",before="# New anchor",after="# Old anchor";
  const f=converted(t,f=>{
    f.write(path,before);
    f.write("docs/plans/active/README.md","[Test](clients.md) [A](../../../"+path+"#old-anchor) [B](../../../"+path+"#new-anchor)");
    f.save();
  });
  const {root,approval,blob,editTree,commitTree}=f;
  assert.ok(verify(root,approval,oldRelease).diagnostics.some(e=>e.detail.endsWith("#old-anchor")));
  const head=commitTree(editTree(approval.head,["100644 "+blob(after)+"\t"+path]),approval.head);
  const companions=[{path,before:meta(before),after:meta(after)}];
  assert.throws(()=>verify(root,{...approval,head,companions},oldRelease),/новая диагностика BROKEN_ANCHOR/);
});
