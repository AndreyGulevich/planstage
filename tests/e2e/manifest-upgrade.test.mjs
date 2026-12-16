import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emptyProject, legacyProject, manifest } from "../helpers/packed.mjs";
import fixture from "../fixtures/managed-0.1.0.json" with { type: "json" };

test("В проекте только v5 прежние команды навыков направляют к просмотру Core без записи",()=>{
  const {cwd,run}=emptyProject();
  assert.equal(run(["init"]).schemaVersion,5);
  let input;
  for(const args of [["install","--agents","codex"],["install","--dry-run"],["update","--agents","codex"],["list"]]) {
    const message=run(["agent",...args],2).errors[0].message;
    const example=message.match(/echo '([^']+)' \| planstage core clients preview --json/);
    assert.ok(example,message);
    input=example[1];
    assert.deepEqual(JSON.parse(input),{clients:["codex"]});
  }
  const preview=run(["core","clients","preview"],0,input);
  assert.equal(preview.status,"READY");
  assert.equal(existsSync(join(cwd,".agents")),false);
});

test("В смешанном проекте команды навыков сохраняют доступ к прежним планам",()=>{
  const {cwd,run}=legacyProject();
  writeFileSync(join(cwd,".planstage/core.yaml"),"version: 3\nproject: test\n");
  const args=["agent","install","--agents","codex"];
  const preview=run([...args,"--dry-run"]);
  run([...args,"--revision",preview.revision]);
  assert.ok(existsSync(join(cwd,".agents/skills/planstage-plan/SKILL.md")));
  assert.deepEqual(run(["agent","update","--agents","codex"]).files,[]);
});

test("Редакция установки навыков не переносится в другой проект",()=>{
  const first=emptyProject(),second=emptyProject();
  const args=["agent","install","--agents","codex"];
  const {revision}=first.run([...args,"--dry-run"]);
  assert.match(second.run([...args,"--revision",revision],2).errors[0].message,/--dry-run/);
  assert.equal(existsSync(join(second.cwd,".agents")),false);
  first.run([...args,"--revision",revision]);
});

test("Замена каталога навыка после просмотра требует новой редакции",()=>{
  const {cwd,run}=emptyProject();
  const args=["agent","install","--agents","codex"];
  const directory=join(cwd,".agents/skills/planstage-plan");
  mkdirSync(directory,{recursive:true});
  const {revision}=run([...args,"--dry-run"]);
  renameSync(directory,join(cwd,"saved"));
  mkdirSync(directory);
  assert.match(run([...args,"--revision",revision],2).errors[0].message,/--dry-run/);
  assert.deepEqual(readdirSync(directory),[]);
  assert.deepEqual(readdirSync(dirname(directory)),["planstage-plan"]);
});

for (const [command, file, managed] of [
  [["update"], ".planstage/manifest.json", "docs/plans/active/_feature-template.md"],
  [["agent", "update", "--agents", "codex"], ".agents/skills/.planstage.json", ".agents/skills/planstage-plan/SKILL.md"],
]) test(command.join(" ") + " обновляет только проверенный набор 0.1.0", () => {
  const { cwd, run } = emptyProject();
  const read = path => readFileSync(join(cwd, path), "utf8");
  const save = (path, text) => writeFileSync(join(cwd, path), text);
  run(command, 2);
  for (const [path, text] of Object.entries(fixture)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    save(path, text);
  }
  // Обновление управляемых файлов выполняется после перехода конфигурации на v2.
  const config = ".planstage/config.yaml";
  save(config, read(config).replace(/^version: 1/m, "version: 2"));
  const old = JSON.parse(read(file));
  for (const version of ["0.2.1","0.3.0","0.3.1","0.3.2","0.4.0","0.4.1","0.4.2","0.5.0","0.5.1","0.6.0","0.7.0","0.7.1","0.7.2","0.8.0","0.9.0","0.9.1","0.9.2","0.9.3","0.10.0","0.10.1","0.11.0-codex.0","0.11.0-codex.1","0.11.0"]) {
    save(file,JSON.stringify({...old,version}));
    assert.ok(run([...command,"--dry-run"]).files.includes(file));
  }
  save(file,JSON.stringify({...old,version:"0.11.1"}));
  assert.ok(run([...command,"--dry-run"]).files.includes(file));
  if (!old.id) for (const version of ["0.12.0","0.12.1","0.13.0","0.13.1","0.14.0"]) {
    save(file,JSON.stringify({...old,version}));
    assert.ok(run([...command,"--dry-run"]).files.includes(file));
  }
  for (const patch of [{ version: "0.1.1" }, { version: "0.1.0-alpha.25" }, { format: 2 },
    { id: "other" }, { hashes: {} }, { hashes: { ...old.hashes, [Object.keys(old.hashes)[0]]: "BAD" } }]) {
    const raw = JSON.stringify({ ...old, ...patch });
    save(file, raw);
    run(command, 2);
    for (const [path, text] of Object.entries(fixture)) assert.equal(read(path), path === file ? raw : path === config ? text.replace(/^version: 1/m, "version: 2") : text);
  }
  save(file, fixture[file]);
  const preview = run([...command, "--dry-run"]);
  assert.ok(preview.files.includes(file));
  save(managed, "edited");
  run([...command, "--revision", preview.revision], 2);
  assert.equal(run(command, 1).conflicts[0].path, managed);
  assert.equal(read(managed), "edited");
  assert.equal(read(file), fixture[file]);
  save(managed, fixture[managed]);
  run([...command, "--revision", preview.revision]);
  const current = JSON.parse(read(file));
  assert.equal(current.version, manifest.version);
  assert.equal(current.registryFormat, undefined);
  for (const [name, hash] of Object.entries(current.hashes)) {
    const path = old.id ? ".agents/skills/" + name + "/SKILL.md" : name;
    assert.equal(createHash("sha256").update(read(path)).digest("hex"), hash);
  }
  for (const args of [[...command, "--dry-run"], command]) {
    const result = run(args);
    for (const key of ["files", "dirs", "conflicts"]) assert.deepEqual(result[key], []);
  }
});

test("Четыре адаптера сохраняют местные изменения и отклоняют непроверенную версию",()=>{
  const {cwd,run}=emptyProject();
  const {agents,skills}=run(["agent","list"]);
  assert.ok(skills.includes("planstage-verify-change"));
  assert.deepEqual(agents.map(a=>a.id),["codex","claude","cursor","copilot"]);
  const all=["--agents",agents.map(a=>a.id).join(",")];
  run(["agent","install",...all]);
  assert.deepEqual(run(["agent","update",...all]).files,[]);
  for(const {id,directory,format} of agents) {
    const args=["agent","update","--agents",id];
    run([...args,"--client-version","99.0.0"],2);
    const manifestPath=join(directory,".planstage.json");
    const meta=JSON.parse(readFileSync(join(cwd,manifestPath)));
    assert.equal(meta.format,format);
    for(const name of skills) assert.ok(readFileSync(join(cwd,directory,name,"SKILL.md"),"utf8").includes("name: "+name));
    const {["planstage-planning"]:planning,...hashes}=meta.hashes;
    writeFileSync(join(cwd,manifestPath),JSON.stringify({...meta,version:"0.12.0",hashes}));
    unlinkSync(join(cwd,directory,"planstage-planning/SKILL.md"));
    const preview=run([...args,"--dry-run"]);
    assert.deepEqual(preview.files,[join(directory,"planstage-planning/SKILL.md"),manifestPath]);
    run([...args,"--revision",preview.revision]);
    assert.deepEqual(JSON.parse(readFileSync(join(cwd,manifestPath))),meta);
    const file=join(cwd,directory,skills[0],"SKILL.md");
    writeFileSync(file,"Manual");
    assert.equal(run(args,1).conflicts.length,1);
    assert.equal(readFileSync(file,"utf8"),"Manual");
  }
});

test("Повторный init без npm сохраняет ручную часть AGENTS.md",()=>{
  const {cwd,run}=emptyProject();
  const file=join(cwd,"AGENTS.md");
  writeFileSync(file,"# Manual\n");
  const args=["init","--schema-version","4","--non-interactive","--language","en","--provider","local","--schema","standard","--agents","codex"];
  const preview=run([...args,"--dry-run"]);
  assert.equal(readFileSync(file,"utf8"),"# Manual\n");
  run([...args,"--revision",preview.revision]);
  const first=readFileSync(file,"utf8");
  assert.ok(first.includes("# Manual"));
  for (const command of [[...args,"--dry-run"],args]) {
    const {files,dirs,conflicts}=run(command);
    assert.deepEqual([files,dirs,conflicts],[[],[],[]]);
    assert.equal(readFileSync(file,"utf8"),first);
  }
});

test("Обновление с пяти навыков не присваивает чужой файл и требует полный новый манифест", () => {
  const {cwd,run}=emptyProject();
  const args=["agent","update","--agents","codex"];
  const dir=join(cwd,".agents/skills"), name="planstage-verify-change";
  const file=join(dir,name,"SKILL.md"), meta=join(dir,".planstage.json");
  const old=JSON.parse(fixture[".agents/skills/.planstage.json"]);
  const raw=JSON.stringify({...old,version:"0.11.0"});
  mkdirSync(join(dir,name),{recursive:true});
  writeFileSync(meta,raw);
  const preview=run([...args,"--dry-run"]);
  assert.ok(preview.files.includes(".agents/skills/"+name+"/SKILL.md"));
  writeFileSync(file,"Manual");
  run([...args,"--revision",preview.revision],2);
  assert.equal(run(args,1).conflicts[0].path,".agents/skills/"+name+"/SKILL.md");
  assert.equal(readFileSync(file,"utf8"),"Manual");
  assert.equal(readFileSync(meta,"utf8"),raw);
  writeFileSync(meta,JSON.stringify({...old,version:manifest.version}));
  run(args,2);
  writeFileSync(meta,JSON.stringify({...old,hashes:{...old.hashes,extra:"1".repeat(64)}}));
  run(args,2);
});

test("пять и шесть навыков обновляются до семи",()=>{
  const {cwd,run}=emptyProject();
  const {agents,skills}=run(["agent","list"]);
  const names=["plan","implement","review","revise","complete","verify-change","planning"].map(key=>"planstage-"+key);
  assert.deepEqual(skills,names);
  assert.deepEqual(agents.find(a=>a.id==="codex").discoveryVersions,["0.177.4"]);
  const codex=["agent","install","--agents","codex","--client-version","0.177.4"];
  const preview=run([...codex,"--dry-run"]);
  assert.equal(preview.files.filter(path=>path.endsWith("/SKILL.md")).length,7);
  run([...codex,"--revision",preview.revision]);
  run(["agent","install","--agents","codex","--client-version","0.174.0"],2);
  run(["agent","install","--agents","claude","--client-version","0.177.4"],2);
  const all=["--agents",agents.map(a=>a.id).join(",")];
  const args=["agent","update",...all];
  const read=path=>readFileSync(join(cwd,path),"utf8");
  const save=(path,text)=>writeFileSync(join(cwd,path),text);
  run(["agent","install",...all]);
  const files=agents.map(({directory})=>{
    const file=join(directory,".planstage.json");
    const current=JSON.parse(read(file));
    assert.equal(current.registryFormat,undefined);
    assert.equal(Object.keys(current.hashes).length,7);
    for(const name of names)
      assert.equal(current.hashes[name],createHash("sha256").update(read(join(directory,name,"SKILL.md"))).digest("hex"));
    return {directory,file,current};
  });
  for (const [version,count] of [["0.11.1",5],["0.12.0",6],["0.12.1",6],["0.13.0",6],["0.13.1",6],["0.14.0",6],
    ["0.15.0",7],["0.16.0-alpha.2",7],["0.16.0-alpha.3",7],[manifest.version,7]]) {
    for(const {file,current,directory} of files) {
      const hashes=Object.fromEntries(names.slice(0,count).map(key=>[key,current.hashes[key]]));
      const raw=JSON.stringify({...current,version,hashes});
      for(const name of names.slice(count)) unlinkSync(join(cwd,directory,name,"SKILL.md"));
      const incomplete={...hashes};
      delete incomplete[names[count-1]];
      save(file,JSON.stringify({...current,version,hashes:incomplete}));
      run(args,2);
      save(file,raw);
    }
    const before=files.map(({file})=>read(file));
    const preview=run([...args,"--dry-run"]);
    assert.deepEqual(files.map(({file})=>read(file)),before);
    if(count<7) {
      const occupied=join(files.at(-1).directory,"planstage-planning/SKILL.md");
      assert.ok(preview.files.includes(occupied));
      save(occupied,"Manual");
      run([...args,"--revision",preview.revision],2);
      assert.deepEqual(run(args,1).conflicts.map(c=>c.path),[occupied]);
      assert.equal(read(occupied),"Manual");
      unlinkSync(join(cwd,occupied));
      assert.deepEqual(files.map(({file})=>read(file)),before);
      for(const {directory} of files) for(const name of names.slice(count))
        assert.ok(!existsSync(join(cwd,directory,name,"SKILL.md")));
    }
    run([...args,"--revision",preview.revision]);
    for(const {file,current} of files) assert.deepEqual(JSON.parse(read(file)),current);
    assert.deepEqual(run(args).files,[]);
  }
});
