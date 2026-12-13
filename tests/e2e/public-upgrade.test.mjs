import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync,readFileSync,writeFileSync,cpSync,readdirSync,statSync,rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join,resolve } from "node:path";
import { temp,emptyProject,manifest } from "../helpers/packed.mjs";
import { sections } from "../helpers/sections.mjs";
import { hash, installed } from "../helpers/scenario.mjs";
import fixture from "../fixtures/managed-0.1.0.json" with { type:"json" };

function hashes(root) {
  return Object.fromEntries(readdirSync(root,{recursive:true}).sort()
    .filter(p=>!p.startsWith(".git/")&&statSync(join(root,p)).isFile())
    .map(p=>[p,hash(readFileSync(join(root,p)))]));
}

const baselines = [
  ["0.1.0", process.env.PLANSTAGE_BASE_ARCHIVE, "c8e18a441d87e181c4f8108995a7d6344a68aa99851244cc90a58ccae80a01f6"],
];
if (process.env.PLANSTAGE_ACCEPT_UPGRADE) {
  assert.ok(process.env.PLANSTAGE_021_ARCHIVE && process.env.PLANSTAGE_032_ARCHIVE,"Нужны оба исходных архива");
}
if (process.env.PLANSTAGE_032_ARCHIVE)
  baselines.push(["0.3.2", process.env.PLANSTAGE_032_ARCHIVE, "3c00266eb323d22b715be51392a628ca721ba03397818f845de8e4cec59cac6b"]);
if (process.env.PLANSTAGE_031_ARCHIVE)
  baselines.push(["0.3.1", process.env.PLANSTAGE_031_ARCHIVE, "2b9dda777f6d71c9f2e5044bc7ed78527cfb520bb4626a0f005f830f56726868"]);
if (process.env.PLANSTAGE_030_ARCHIVE)
  baselines.push(["0.3.0", process.env.PLANSTAGE_030_ARCHIVE, "28c1e407638067b72ee1cf5e0d66dce608613025d61c47967d925f44b4f3b39b"]);
if (process.env.PLANSTAGE_021_ARCHIVE)
  baselines.push(["0.2.1", process.env.PLANSTAGE_021_ARCHIVE, "5f3a766f3e4c2529b367f3f26896341df5038ad94739c557de5c2fa5ea0a290e"]);
if (process.env.PLANSTAGE_PREVIOUS_ARCHIVE)
  baselines.push(["0.2.0", process.env.PLANSTAGE_PREVIOUS_ARCHIVE, "d557bbd2acb40f0df575e13ce270efb70096b82667c6756ea9b350cf5042a5e3"]);

for (const [version, archive, digest] of baselines)
test("Откат восстанавливает прежние настройки и навыки вместе " + version,async()=>{
  let old;
  if (archive) {
    assert.equal(hash(readFileSync(archive)),digest);
    const dir=join(temp,"baseline-" + version);
    mkdirSync(dir);
    writeFileSync(join(dir,"package.json"),'{"private":true}');
    execFileSync("npm",["install","--offline","--no-audit","--no-fund","--ignore-scripts","--omit=peer",resolve(archive)],{cwd:dir});
    old=join(dir,"node_modules/planstage/bin/planstage.mjs");
  }
  const candidate=hash(readFileSync(join(temp,manifest.filename)));
  if (["0.2.1","0.3.2"].includes(version)) {
    const {cwd,git,run}=emptyProject();
    const previous=(...args)=>JSON.parse(execFileSync(process.execPath,[old,...args,"--json"],{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}));
    const profiles = readdirSync(resolve(old, "../../schemas"))
      .filter(name => !["lightweight", "standard", "strict"].includes(name));
    assert.equal(profiles.length, 1);
    previous("init","--non-interactive","--schema",profiles[0],"--agents","none");
    const {id}=previous("create","--slug","demo","--name","Тест","--issue","TASK","--base","main");
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Legacy");
    const original=hashes(cwd);
    run(["update","--dry-run"],2);
    assert.deepEqual(hashes(cwd),original);
    const base = git("rev-parse","HEAD").trim();
    run(["migrate-delivery","--inventory"], 2);
    assert.deepEqual(hashes(cwd), original);
    // Подготовить отдельный снимок с новым именем до переноса формата.
    const file = join(cwd, ".planstage/manifest.json");
    const managed = JSON.parse(readFileSync(file, "utf8"));
    for (const path of [".planstage/config.yaml", ...Object.keys(managed.hashes)]) {
      const before = readFileSync(join(cwd, path), "utf8");
      const after = before.replace("schema: " + profiles[0], "schema: enterprise");
      if (Object.hasOwn(managed.hashes, path)) {
        assert.equal(managed.hashes[path], hash(before));
        managed.hashes[path] = hash(after);
      }
      writeFileSync(join(cwd, path), after);
    }
    writeFileSync(file, JSON.stringify(managed, null, 2) + "\n");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qam","Rename profile");
    const renamed = hashes(cwd);
    const {config,plans}=run(["migrate-delivery","--inventory"]);
    assert.equal(plans[0].id,id);
    const map=join(temp,"map-"+version+".json");
    writeFileSync(map,JSON.stringify({config,plans:plans.map(({scope,id,path,revision})=>({
      scope,id,path,revision,reason:"Direct",strategy:{delivery:"mr",target:"next"}
    }))}));
    const args=["migrate-delivery","--map",map];
    const {previewDigest}=run([...args,"--dry-run"]);
    const {report}=run([...args,"--apply","--preview-digest",previewDigest]);
    assert.equal(run(["list"]).plans[0].deliveryPolicy.kind,"direct-mr");
    assert.throws(()=>previous("list"));
    const undo=["migrate-delivery","--restore",report];
    run([...undo,"--preview-digest",run([...undo,"--dry-run"]).previewDigest]);
    assert.deepEqual(hashes(cwd),renamed);
    git("restore","--source",base,"--staged","--worktree",".");
    assert.deepEqual(hashes(cwd),original);
    assert.equal(previous("list").plans[0].id,id);
  }
  const previousModule=old?await import(pathToFileURL(resolve(old,"../../dist/index.js"))):await installed();
  for(const schema of old?["standard","lightweight"]:["standard"]) {
    const {cwd,run,git}=emptyProject();
    const previous=(...args)=>JSON.parse(execFileSync(process.execPath,[old,...args,"--json"],{cwd,encoding:"utf8"}));
    if(old) {
      previous("init","--non-interactive","--schema",schema,"--agents","codex");
      previous("agent","install","--agents","codex");
    } else {
      for (const [path,text] of Object.entries(fixture)) {
        const file=join(cwd,path);
        mkdirSync(join(file,".."),{recursive:true});
        writeFileSync(file,text);
      }
    }
    const create=["create","--slug","sample","--name","Тест","--issue","TASK","--base","main"];
    const {id,path}=old?previous(...create):{id:"PLAN-20261213-SAMPLE",path:"docs/plans/active/sample.md"};
    const api=old && previousModule.createPlanStage({root:cwd});
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Sample","--allow-empty");
    const input=git("rev-parse","HEAD");
    const data=sections(1,input);
    const template="docs/plans/active/_feature-template.md";
    const source=fixture[template];
    for(const key of Object.keys(data))
      if(api ? !api.profile.sections.some(s=>s.id===key) : !source.includes("{#"+key+"}")) delete data[key];
    const text=api ? api.render({id,title:"Тест",sections:data}) :
      source.replace("{{ID}}",id).replace(/\{#(\w+)\}/g,(heading,key)=>heading+"\n\n"+data[key]);
    writeFileSync(join(cwd,path),text);
    if (!old) writeFileSync(join(cwd,"docs/plans/active/README.md"),"| P2 | [Тест](sample.md) | ST-01 | — |\n",{flag:"a"});
    writeFileSync(join(cwd,"test.log"),"OK");
    const proof={plan:id,stage:"ST-01",check:"CHECK-01",source:"commit",author:"Test",limitations:[],
      result:"passed",input,revision:hash(text),log:"test.log",digest:hash("OK")};
    const verify=async client=>{
      proof.revision=hash(readFileSync(join(cwd,path)));
      assert.equal((await client.delivery(id,{records:[proof]})).status,"READY");
      assert.equal((await client.delivery(id,{records:[{...proof,digest:"0".repeat(64)}]})).status,"BLOCKED");
      assert.deepEqual(client.doctor().errors,[]);
    };
    if (api) await verify(api);
    const baseline=old && previous("list");
    git("add",".");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","Legacy");
    const original=hashes(cwd);
    run(["update","--dry-run"],2);
    run(["list"],2);
    const {config,plans}=run(["migrate-delivery","--inventory"]);
    assert.equal(config.version,2);
    assert.deepEqual(plans.map(p=>p.id),[id]);
    const map=join(temp,"map-"+version+"-"+schema+".json");
    writeFileSync(map,JSON.stringify({config,plans:plans.map(({scope,id,path,revision,proposal})=>({
      scope,id,path,revision,reason:"Direct",strategy:proposal
    }))}));
    const args=["migrate-delivery","--map",map];
    const {previewDigest}=run([...args,"--dry-run"]);
    assert.deepEqual(hashes(cwd),original);
    const apply=[...args,"--apply","--preview-digest",previewDigest];
    const {report}=run(apply);
    const undo=["migrate-delivery","--restore",report];
    run([...undo,"--preview-digest",run([...undo,"--dry-run"]).previewDigest]);
    assert.deepEqual(hashes(cwd),original);
    const backup=cwd+"-backup";
    cpSync(cwd,backup,{recursive:true});
    run(apply);
    const migrated=readFileSync(join(cwd,path),"utf8");
    assert.equal(migrated.split("---\n").slice(2).join("---\n"),text.split("---\n").slice(2).join("---\n"));
    assert.equal(JSON.parse(readFileSync(join(cwd,".planstage/manifest.json"))).hashes[template],hash(readFileSync(join(cwd,template))));
    const after=run(["list"]);
    assert.deepEqual(after.plans[0].strategy,{delivery:"commit",target:"main"});
    for(const args of [["update"],["agent","update","--agents","codex"]]) {
      const preview=run([...args,"--dry-run"]);
      run([...args,"--revision","0".repeat(64)],2);
      assert.equal(run([...args,"--revision",preview.revision]).version,manifest.version);
      const repeat=run([...args,"--dry-run"]);
      assert.deepEqual([repeat.files,repeat.dirs,repeat.conflicts],[[],[],[]]);
    }
    assert.equal(candidate,hash(readFileSync(join(temp,manifest.filename))));
    assert.deepEqual(run(["list"]),after);
    await verify((await installed()).createPlanStage({root:cwd}));
    if (version==="0.2.1") {
      const v2=migrated;
      assert.equal(api.validate(id,{mode:"review"}).errors[0].code,"UNSUPPORTED_SCHEMA_VERSION");
      assert.throws(()=>api.write(id,{revision:hash(v2),section:"goal",input:"Lost"}));
      assert.equal(readFileSync(join(cwd,path),"utf8"),v2);
    }
    writeFileSync(join(cwd,"AGENTS.md"),"Manual");
    cpSync(cwd,cwd+"-saved",{recursive:true});
    for(const name of readdirSync(cwd)) if(name!==".git") rmSync(join(cwd,name),{recursive:true});
    for(const name of readdirSync(backup)) if(name!==".git") cpSync(join(backup,name),join(cwd,name),{recursive:true});
    assert.deepEqual(hashes(cwd),original);
    if (old) await verify(previousModule.createPlanStage({root:cwd}));
    assert.equal(readFileSync(join(cwd+"-saved","AGENTS.md"),"utf8"),"Manual");
    if (old) assert.deepEqual(previous("list"),baseline);
    else run(["list"],2);
  }
});
