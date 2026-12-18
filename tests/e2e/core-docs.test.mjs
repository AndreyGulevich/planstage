import test from "node:test";
import assert from "node:assert/strict";
import {Script} from "node:vm";
import {join} from "node:path";
import {readFileSync} from "node:fs";
import {bin} from "../helpers/packed.mjs";
import {codeBlocks} from "../helpers/doc-examples.mjs";
import {catalog,ready,call,snapshot} from "../helpers/core-public.mjs";

function example(page,name,pkg) {
  const path="docs/core"+(page?"-"+page:"")+".ru.md";
  const blocks=codeBlocks(path,"js").filter(js=>js.includes("function "+name+"("));
  assert.equal(blocks.length,1,path+" · "+name);
  const source=blocks[0].replace(/^import (\{[^}]+\}) from 'planstage'/,"const $1 = planstage").replace("export ","");
  return new Script(source+"\n"+name,{filename:path}).runInNewContext({planstage:pkg},
    {contextCodeGeneration:{strings:false,wasm:false}});
}

test("Просмотр навыка и подключения из справочника не создаёт файлов",async t=>{
  const {root,options,pkg,request}=await catalog(t);
  const before=snapshot(root);
  const skill=ready(example("clients","previewSkill",pkg)(root));
  assert.deepEqual(skill.files.map(row=>row.path),[".agents/skills/planstage/SKILL.md"]);
  const change=ready(await example("","previewChange",pkg)(options,request));
  assert.ok(change.diff.some(row=>row.path==="stages.yaml"));
  assert.deepEqual(snapshot(root),before);
});

test("N04 N14 просмотр схемы и условия поставки из руководства доступны клиенту",async t=>{
  const {options,request,pkg,id}=await catalog(t);
  const api=example("configuration","deliveryClient",pkg)(options,{main:{preservation:true,jobs:{tests:true}}});
  const inspect=example("configuration","previewSchema",pkg);
  assert.deepEqual(ready(await inspect(api,"schema: spec-driven\n")).affected,[]);
  request.graph.settings={delivery:{strategy:"stage",provider:"git",target:"main",exactHead:true,jobs:["tests"]}};
  const draft=await call(api,request);
  await call(api,{id,action:"activate",expected:draft.stamp});
});

test("P19. Поиск из справочника видит активное изменение и сообщает о неполноте",async t=>{
  const {pkg,api,put}=await catalog(t);
  const search=example("planning","searchChanges",pkg);
  const found=ready(await search(api,"Catalog"));
  assert.equal(found.partial,false);
  assert.ok(found.items.length);
  put("openspec/changes/archive/old/design.md",Buffer.from([255]));
  const partial=ready(await search(api,"Catalog"));
  assert.equal(partial.partial,true);
  assert.ok(partial.unavailable.length);
});

test("R20. Источник правил, русские причины и следующее действие совпадают с CLI",async t=>{
  const {root,run,id,unit,request,pkg,api}=await catalog(t,{coordination:{registry:"local",exclusivity:"task"}});
  const session=example("clients","openSession",pkg)({root});
  t.after(()=>session.close());
  const compare=async(action,input,exit=0)=>{
    const fromApi=await session.read({action,...input});
    const cli=run(["core",action],exit,JSON.stringify(input));
    assert.deepEqual(cli.reasons,fromApi.reasons);
    assert.deepEqual(cli.nextActions,fromApi.nextActions);
    return {cli,fromApi};
  };
  const bad=await compare("context",{id,unit,mode:"full"},1);
  assert.match(bad.cli.reasons[0].message,/Проверьте операцию/);
  const {stamp}=await call(api,request);
  const {cli,fromApi}=await compare("status",{id});
  assert.equal(cli.binding.schema,"spec-driven");
  assert.deepEqual(cli.effective.sources,fromApi.effective.sources);
  assert.deepEqual(cli.effective.obligations.sources,fromApi.effective.obligations.sources);
  await call(api,{id,action:"activate",expected:stamp});
  assert.deepEqual((await compare("next",{id})).cli.nextActions,["claim"]);
  assert.equal(ready(await session.tools({tool:"desktop",mode:"inspect"})).capabilities.execute.available,false);
});

test("P42. Восстановление из статьи сохраняет исходный ключ и различает подготовку и публикацию",async t=>{
  const {pkg,request,open,id,unit}=await catalog(t);
  const recover=example("decisions","recoverPublished",pkg);
  const result="a".repeat(64);
  const api=open({outcomeFacts:{result},publication:{authorize:(_,route)=>route.mode==="local",assess:()=>({result})}});
  const {stamp}=await call(api,request);
  const active=await call(api,{id,action:"activate",expected:stamp});
  const {stamp:expected}=await call(api,{id,unit,action:"finish",expected:active.stamp});
  const {operationId,digest,receipt}=await call(api,{id,action:"complete",expected});
  const row={operationId,digest,expected,phase:"external",action:"complete",stage:"published"};
  assert.equal(await recover(api,{...row,phase:"preparing"}),null);
  assert.deepEqual(ready(await recover(api,row)).receipt,receipt);
  assert.deepEqual(ready(await api.read({id,action:"receipt",generation:1})).receipt,receipt);
  assert.notEqual((await recover(api,{...row,digest:"0".repeat(64)})).status,"READY");
});

test("N33. Установленные руководства и навыки отделяют Core от прежних установок",()=>{
  for(const name of ["planstage","plan","planning","implement","review","revise","complete","verify-change"]){
    const text=readFileSync(join(bin,"../../skills",name,"SKILL.md"),"utf8");
    assert.match(text,/OpenSpec/);
    assert.match(text,/v5/);
    assert.doesNotMatch(text,/core (migrate|clients|assign|transfer)\b/);
  }
  for(const name of ["README.md","README.ru.md",...["configuration","agents","verification","continuation","specification","legacy"]
    .map(page=>"guide/"+page+".md")]){
    const text=readFileSync(join(bin,"../..",name),"utf8");
    assert.match(text,/OpenSpec/);
    assert.doesNotMatch(text,/core (migrate|clients|assign|transfer)\b/);
    if(name==="guide/legacy.md"){
      assert.doesNotMatch(text,/используют формат 5/);
      assert.match(text,/формат 6/);
      assert.match(text,/`create` показывает черновик/);
    }
  }
});

for(const action of ["attach","create","propose"])
test("Пример восстановления получает исход "+action+" по сохранённому запросу",async t=>{
  const {api,open,request:attach,pkg}=await catalog(t);
  const request=action==="attach"?attach:{action,id:"clock",goal:"Таймер"};
  const {operationId,digest}=ready(await api.preview(request));
  const saved={...request,operationId,digest};
  const {stamp}=ready(await api.apply(saved));
  const restore=example("","recoverSaved",pkg);
  assert.deepEqual(ready(await restore(open(),saved)).stamp,stamp);
});
