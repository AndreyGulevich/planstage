import assert from "node:assert/strict";
import {cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import test from "node:test";
import {pathToFileURL} from "node:url";
import {bin,emptyProject,temp} from "../helpers/packed.mjs";

const put=(path,text)=>{
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,text);
};
const snapshot=root=>readdirSync(root,{recursive:true,withFileTypes:true}).map(e=>{
  const path=join(e.parentPath,e.name);
  return [path,e.isFile()?readFileSync(path):null];
}).sort(([a],[b])=>a.localeCompare(b));

test("OpenSpec проверяет привязку и все пресеты до выбора схемы",async()=>{
  const module=join(bin,"../../dist/application/core-root.mjs");
  const {resolveBinding}=await import(pathToFileURL(module));
  const {cwd,git}=emptyProject(),root=realpathSync(cwd);
  const local=join(realpathSync(temp),"local"),cache=join(realpathSync(temp),"cache");
  const id="catalog",repo="https://example.invalid/team/presets.git",sha="b".repeat(40);
  const config=join(root,"openspec/config.yaml");
  const change=join(root,"openspec/changes",id);
  const create={action:"create",id:"another"};
  const read={action:"status",id};
  const ready=async(options,input)=>{
    const result=await resolveBinding(options,input);
    assert.equal(result.status,"READY",JSON.stringify(result));
    return result.value;
  };
  put(join(change,"tasks.md"),"- [ ] item\n");
  put(join(root,"openspec/specs",id,"spec.md"),"# catalog");
  git("add","openspec");
  const before=snapshot(root);
  const initial=await ready({root},read);
  assert.equal(initial.schema,"spec-driven");
  assert.equal(initial.apply.tracks,"tasks.md");
  assert.deepEqual(snapshot(root),before);
  const builtin=join(temp,"node_modules/@fission-ai/openspec/schemas/spec-driven");
  const userSchemas=join(realpathSync(temp),"user");
  cpSync(builtin,join(userSchemas,"spec-driven"),{recursive:true});
  const override=await ready({root,openSpec:{userSchemas}},read);
  assert.equal(override.source,join(userSchemas,"spec-driven/schema.yaml"));
  assert.notEqual(override.fingerprint,initial.fingerprint);
  const projectSchema=join(root,"openspec/schemas/spec-driven");
  cpSync(builtin,projectSchema,{recursive:true});
  assert.equal((await resolveBinding({root,openSpec:{expected:initial}},read)).status,"BLOCKED");
  const custom=join(local,"schemas/custom");
  cpSync(builtin,custom,{recursive:true});
  const schema=join(custom,"schema.yaml");
  put(schema,readFileSync(schema,"utf8").replace("name: spec-driven","name: custom"));
  cpSync(custom,join(root,"openspec/schemas/custom"),{recursive:true});
  put(config,"schema: custom\n");
  assert.equal((await ready({root},create)).schema,"custom");
  assert.equal((await ready({root},read)).schema,"custom");
  put(join(local,"presets/first.yaml"),"schema: custom\n");
  put(config,JSON.stringify({schema:"spec-driven",presets:[{path:local,use:["first"]},{repo,sha,use:["second"]}]}));
  const options={root,openSpec:{collections:[{path:local},{repo,sha,path:cache}]}};
  const files=snapshot(root);
  for(const input of [create,{...create,schema:"spec-driven"},read]){
    const missing=await resolveBinding(options,input);
    assert.equal(missing.status,"UNKNOWN");
    assert.match(missing.reasons[0].message,/second/);
  }
  put(join(cache,"presets/second.yaml"),"schema: spec-driven\n");
  assert.equal((await resolveBinding({root},{...create,...options})).status,"BLOCKED");
  assert.equal((await resolveBinding(options,{...create,schema:"custom",preset:"second"})).status,"BLOCKED");
  assert.equal((await resolveBinding(options,{...read,schema:"custom"})).status,"BLOCKED");
  const calls=[];
  const online={root,openSpec:{collections:[{path:local},{repo,sha,path:cache+"-missing"}],
    fetchCollection(pin){calls.push(pin);return cache;}}};
  await ready(online,read);
  assert.deepEqual(calls,[{repo,sha}]);
  online.openSpec.collections[1].sha="a".repeat(40);
  assert.equal((await resolveBinding(online,read)).status,"BLOCKED");
  assert.equal(calls.length,1);
  const first=await ready(options,create);
  assert.equal(first.preset,"first");
  assert.equal(first.schema,"custom");
  const explicit=await ready(options,{...create,schema:"spec-driven"});
  assert.equal(explicit.preset,undefined);
  assert.equal(explicit.source,join(projectSchema,"schema.yaml"));
  const second=await ready(options,{...create,preset:"second"});
  assert.equal(second.preset,"second");
  assert.notEqual(second.fingerprint,explicit.fingerprint);
  assert.equal((await ready(options,read)).schema,"spec-driven");
  assert.deepEqual(snapshot(root),files);
  put(join(change,".openspec.yaml"),"schema: spec-driven\npreset: first\n");
  assert.equal((await ready(options,read)).schema,"custom");
  symlinkSync(local,join(change,"outside"),"dir");
  assert.equal((await resolveBinding(options,read)).status,"BLOCKED");
});

test("Привязанный store выбирается явно при создании и чтении",async()=>{
  const {resolveBinding}=await import(pathToFileURL(join(bin,"../../dist/application/core-root.mjs")));
  const root=realpathSync(emptyProject().cwd),path=realpathSync(emptyProject().cwd);
  const options={root,openSpec:{store:{id:"team",path}}};
  put(join(root,"openspec/config.yaml"),"store: team\n");
  put(join(path,".openspec-store/store.yaml"),"version: 1\nid: team\n");
  put(join(path,"openspec/config.yaml"),"schema: spec-driven\n");
  put(join(path,"openspec/changes/item/tasks.md"),"- [ ] item\n");
  const before=snapshot(path);
  for(const input of [{action:"create",id:"new-item"},{action:"status",id:"item"}]){
    const result=await resolveBinding(options,input);
    assert.equal(result.status,"READY",JSON.stringify(result));
    assert.equal(result.value.store,path);
    assert.equal(result.value.storeId,"team");
  }
  assert.deepEqual(snapshot(path),before);
  const input={action:"status",id:"item"};
  put(join(root,"openspec/config.yaml"),"store: {id: team, checkout: shared}\n");
  assert.equal((await resolveBinding(options,input)).status,"READY");
  for(const store of [{id:"other"},{id:"team",checkout:"dedicated"},{id:"team",checkout:"unknown"}]){
    put(join(root,"openspec/config.yaml"),JSON.stringify({store}));
    assert.equal((await resolveBinding(options,input)).status,"BLOCKED");
  }
  assert.equal((await resolveBinding({root},{action:"status",id:"item"})).status,"BLOCKED");
});

test("Имена схем OpenSpec не ограничены грамматикой change",async()=>{
  const {resolveBinding}=await import(pathToFileURL(join(bin,"../../dist/application/core-root.mjs")));
  const root=realpathSync(emptyProject().cwd);
  const target=join(root,"openspec/schemas/team_v2");
  cpSync(join(temp,"node_modules/@fission-ai/openspec/schemas/spec-driven"),target,{recursive:true});
  put(join(target,"schema.yaml"),readFileSync(join(target,"schema.yaml"),"utf8").replace("name: spec-driven","name: team_v2"));
  put(join(root,"openspec/config.yaml"),"schema: team_v2\n");
  const input={action:"create",id:"item",schema:"team_v2"};
  const result=await resolveBinding({root},input);
  assert.equal(result.status,"READY",JSON.stringify(result));
  assert.equal(result.value.schema,"team_v2");
  for(const schema of ["..","../team_v2","bad\\path","--json"])
    assert.equal((await resolveBinding({root},{...input,schema})).status,"BLOCKED");
});

test("Недопустимый адрес отклоняется до подстановки коллекции",async()=>{
  const {resolveBinding}=await import(pathToFileURL(join(bin,"../../dist/application/core-root.mjs")));
  const root=realpathSync(emptyProject().cwd),path=join(realpathSync(temp),"remote");
  put(join(path,"presets/example.yaml"),"schema: spec-driven\n");
  const sha="c".repeat(40);
  for(const repo of ["https://user@host/repo","ssh://user:pass@host/path","git@-host:path"]){
    put(join(root,"openspec/config.yaml"),JSON.stringify({presets:[{repo,sha,use:["example"]}]}));
    const options={root,openSpec:{collections:[{path,repo,sha}]}};
    assert.equal((await resolveBinding(options,{action:"create",id:"item"})).status,"BLOCKED");
  }
});

test("Пресет выбирает каталог по точному имени и сверяет apply",async()=>{
  const {resolveBinding}=await import(pathToFileURL(join(bin,"../../dist/application/core-root.mjs")));
  const root=realpathSync(emptyProject().cwd),path=join(realpathSync(temp),"case");
  const options={root,openSpec:{collections:[{path}]}};
  const input={action:"status",id:"item"};
  put(join(root,"openspec/config.yaml"),JSON.stringify({presets:[{path,use:["example"]}]}));
  put(join(root,"openspec/changes/item/.openspec.yaml"),"preset: example\nschema: spec-driven\n");
  put(join(path,"presets/example.yaml"),"schema: spec-driven\n");
  const target=join(path,"schemas/Spec-Driven");
  cpSync(join(temp,"node_modules/@fission-ai/openspec/schemas/spec-driven"),target,{recursive:true});
  put(join(target,"schema.yaml"),readFileSync(join(target,"schema.yaml"),"utf8").replace("requires: [tasks]","requires: [design]"));
  const builtin=await resolveBinding(options,input);
  assert.equal(builtin.status,"READY",JSON.stringify(builtin));
  assert.deepEqual(builtin.value.apply.requires,["tasks"]);
  renameSync(target,target+"-tmp");
  renameSync(target+"-tmp",join(path,"schemas/spec-driven"));
  const local=await resolveBinding(options,input);
  assert.equal(local.status,"READY",JSON.stringify(local));
  assert.deepEqual(local.value.apply.requires,["design"]);
  assert.notEqual(local.value.fingerprint,builtin.value.fingerprint);
});

test("Подмена preset или applyRequires в status останавливает привязку",async t=>{
  const {resolveBinding}=await import(pathToFileURL(join(bin,"../../dist/application/core-root.mjs")));
  const root=realpathSync(emptyProject().cwd);
  put(join(root,"openspec/changes/item/tasks.md"),"- [ ] item\n");
  const cli=join(temp,"node_modules/@fission-ai/openspec/bin/openspec.js");
  const source=readFileSync(cli,"utf8");
  for(const patch of [{preset:"unexpected"},{applyRequires:["design"]}]) await t.test(Object.keys(patch)[0],async()=>{
    try {
      put(cli,`const log=console.log;
console.log=value=>log(JSON.stringify({...JSON.parse(value),...${JSON.stringify(patch)}}));
`+source.replace(/^#!.*\n/,""));
      const result=await resolveBinding({root},{action:"status",id:"item"});
      assert.equal(result.status,"BLOCKED",JSON.stringify(result));
    } finally {put(cli,source);}
  });
});

test("Суффикс схемы снимается только при поиске вне пресета",async()=>{
  const {resolveBinding}=await import(pathToFileURL(join(bin,"../../dist/application/core-root.mjs")));
  const root=realpathSync(emptyProject().cwd),path=join(root,"openspec");
  const input={action:"status",id:"item"};
  const meta=join(path,"changes/item/.openspec.yaml");
  const builtin=join(temp,"node_modules/@fission-ai/openspec/schemas/spec-driven");
  for(const name of ["team","team.yaml","team.yml"]){
    const target=join(path,"schemas",name);
    cpSync(builtin,target,{recursive:true});
    const schema=join(target,"schema.yaml");
    put(schema,readFileSync(schema,"utf8").replace("name: spec-driven","name: "+name)
      .replace("tracks: tasks.md",name==="team"?"tracks: tasks.md":"tracks: design.md"));
  }
  put(join(path,"presets/example.yaml"),"schema: team.yaml\n");
  put(join(path,"config.yaml"),JSON.stringify({presets:[{path,use:["example"]}]}));
  const options={root,openSpec:{collections:[{path}]}};
  for(const name of ["team.yaml","team.yml"]){
    put(meta,"schema: "+name+"\n");
    const result=await resolveBinding(options,input);
    assert.equal(result.status,"READY",JSON.stringify(result));
    assert.equal(result.value.schema,name);
    assert.equal(result.value.apply.tracks,"tasks.md");
    assert.equal(result.value.source,join(path,"schemas/team/schema.yaml"));
  }
  put(meta,"schema: team.yaml\npreset: example\n");
  const result=await resolveBinding(options,input);
  assert.equal(result.status,"READY",JSON.stringify(result));
  assert.equal(result.value.apply.tracks,"design.md");
  assert.equal(result.value.source,join(path,"schemas/team.yaml/schema.yaml"));
});

test("проверка восстановления в копии не генерирует новую дату и не создаёт исходный каталог",async()=>{
  const module=join(bin,"../../dist/application/core-root.mjs");
  const {withVerifiedBinding}=await import(pathToFileURL(module));
  const root=realpathSync(emptyProject().cwd);
  const bytes=Buffer.from("schema: spec-driven\ncreated: 2020-01-02\n");
  put(join(root,"openspec/config.yaml"),"schema: team\n");
  const before=snapshot(root);
  const result=await withVerifiedBinding({root},{action:"attach",id:"catalog"},({change,binding})=>({
    status:"READY",value:{schema:binding.schema,bytes:readFileSync(join(change,".openspec.yaml"))}
  }),bytes);
  assert.deepEqual(result,{status:"READY",value:{schema:"spec-driven",bytes}});
  assert.deepEqual(snapshot(root),before);
});
