import test from "node:test";
import assert from "node:assert/strict";
import {rmSync,writeFileSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {installedModule,temporaryProject} from "../helpers/openspec.mjs";

const {readPreparation,continueMaterials,experimentCoverage}=await installedModule("kernel/planning/index");
const {exploreChanges}=await installedModule("kernel/context");
const ready=result=>{assert.equal(result.status,"READY",JSON.stringify(result));return result.value;};
const question={id:"Q-02",section:"proposal.md#reset",method:"Проверка",criterion:"Известен список",before:["specs"]};
const answer={id:"A-02",choice:"Весь список",reason:"Вернуться к выдаче",answers:["Q-02"],basis:[{section:"proposal.md#facts"}]};
const proposal="## reset\nЧто видно?\nВесь список. Вернуться к выдаче.\n## facts\nЗапись O-03";
test("P02 P07 P16 решение до specs в proposal до графа и повторная подготовка",async t=>{
  const {root,id,put}=temporaryProject(t);
  const preparation={questions:[question]};
  const read=async proofs=>ready(await readPreparation({root,proofs},id,{preparation}));
  put("proposal.md",proposal);
  assert.deepEqual((await read()).available,["design"]);
  preparation.decisions=[answer];
  const view=await read();
  assert.ok(view.available.includes("specs"));
  const proofs={decisions:view.basis};
  put("proposal.md",proposal.replace("O-03","O-04"));
  assert.ok(!(await read(proofs)).available.includes("specs"));
  put("proposal.md",proposal.replace("видно","произошло"));
  assert.ok(!(await read(proofs)).available.includes("specs"));
  put("proposal.md",proposal+"\n## reset\nДругой вопрос");
  assert.notEqual((await readPreparation({root},id,{preparation})).status,"READY");
  put("proposal.md","## Why\n<!-- TODO -->");
  assert.deepEqual(ready(await readPreparation({root},id,{})).available,["proposal"]);
});

test("P08 P18 самостоятельный опыт требует двух наблюдений, отрицательный вывод допустим",async t=>{
  const {root,id,put}=temporaryProject(t);
  put(".openspec.yaml","schema: spec-driven\nskip_specs: true\n");
  put("proposal.md","## interrupted\nМожно продолжить без чата?");
  const plan={type:"research",noDeltaReason:"Исследуем существующее поведение",units:[
    {id:"S-01",kind:"stage"},{id:"T-01",kind:"task",parent:"S-01"},{id:"T-02",kind:"task",parent:"S-01",dependsOn:["T-01"]}],
    checks:[{id:"C-01",unit:"T-02",required:true,type:"manual",scenarios:["copy-available","copy-unavailable"]}]};
  assert.equal((await readPreparation({root},id,plan)).status,"BLOCKED");
  plan.preparation={questions:[{id:"Q-01",section:"proposal.md#interrupted",method:"Сравнить два клона",
    criterion:"Проверена судьба правок в обоих случаях",units:["T-01","T-02"],checks:["C-01"]}]};
  const view=ready(await readPreparation({root},id,plan));
  assert.ok(view.available.includes("design"));
  const rows=plan.checks[0].scenarios.map(scenario=>({scenario,check:"C-01",question:"Q-01",revision:view.experiments[0].revision,
    confirmed:true,observation:"Состояние не восстановлено",basis:"log/"+scenario,conclusion:"Гипотеза опровергнута"}));
  assert.equal(experimentCoverage(view,rows).length,0);
  assert.equal(experimentCoverage(view,rows.slice(0,1))[0].scenario,"copy-unavailable");
  assert.equal(experimentCoverage(view,rows.map(r=>({...r,revision:"old"}))).length,2);
});

test("P19 поиск по полному пути области, частичный ответ при недоступном источнике",async t=>{
  const {root,put}=temporaryProject(t);
  for(const area of ["auth","identity/auth"]) put("../../specs/"+area+"/spec.md","### Requirement: Login\nСекретные детали");
  put("proposal.md","## Login\nЕщё вопрос");
  put("../archive/old/design.md","## Login\nПрежнее решение");
  const search=await exploreChanges({root},"Login");
  assert.equal(search.partial,false);
  assert.equal(search.items.length,4);
  assert.ok(!JSON.stringify(search).includes("детали"));
  const detail=await exploreChanges({root,area:"identity/auth"},"Login");
  assert.equal(detail.items.length,1);
  assert.match(detail.items[0].text,/детали/);
  put("../archive/broken/design.md",Buffer.from([255]));
  const incomplete=await exploreChanges({root},"Login");
  assert.equal(incomplete.partial,true);
  assert.equal(incomplete.items.length,4);
  assert.ok(incomplete.unavailable.length);
});

async function startDraft(t,graph) {
  const {root,id,put,changeDir}=temporaryProject(t);
  rmSync(changeDir,{recursive:true});
  const {prepareChange,applyChange}=await installedModule("application/core-create");
  const {createStateClient}=await installedModule("kernel/revisions");
  const {policyProof}=await installedModule("kernel/project");
  const {sha256}=await installedModule("kernel/hash");
  const config={version:4,project:"shop"};
  mkdirSync(join(root,".planstage"),{recursive:true});
  writeFileSync(join(root,".planstage/core.yaml"),JSON.stringify(config));
  const options={root,actor:{id:"alice"},projectBinding:{root,store:root,project:"shop",projectHash:sha256(JSON.stringify(config))}};
  options.state=createStateClient({root,project:"shop",store:"main",policyHash:policyProof(options,config)});
  const input={action:"propose",id,graph};
  const {operationId,digest}=ready(await prepareChange(options,input));
  const {stamp}=ready(await applyChange(options,{...input,operationId,digest}));
  return {options,id,put,stamp};
}

test("continue читает выбор 06 и останавливается после сохранения предложения с вопросом",async t=>{
  const {options,id,put}=await startDraft(t);
  const calls=[];
  const result=ready(await continueMaterials(options,id,node=>{
    calls.push(node.id);
    put("proposal.md",proposal+"\n\n```yaml planstage\n"+JSON.stringify({preparation:{questions:[question]}})+"\n```\n");
  }));
  assert.deepEqual(calls,["proposal"]);
  assert.deepEqual(result.missing,["Q-02"]);
  assert.deepEqual(result.available,["design"]);
});

test("P11 planstage проверяет весь набор файлов и ближайший этап",async t=>{
  const tracks="stages/*/tasks.md";
  const artifact=(id,generates,requires=[])=>({id,description:id,template:"list.md",generates,requires});
  const schema={name:"planstage",description:"Plan",version:1,artifacts:[artifact("design","design.md"),
    artifact("specs","specs/**/spec.md"),artifact("stages","stages.yaml",["design","specs"]),artifact("tasks",tracks,["stages"])],
    apply:{tracks,requires:["tasks"]}};
  const {root,id,put}=temporaryProject(t,schema);
  const {resolveSettings}=await installedModule("kernel/settings");
  const units=["A","B","C","D"].map(id=>({id,kind:"stage",criterion:"Готово"}));
  units.push({id:"G",kind:"group",parent:"A",criterion:"Готово"},{id:"T",kind:"task",parent:"G",criterion:"Готово"},
    {id:"Z",kind:"task",criterion:"Готово"});
  const plan=ready(resolveSettings({version:4,project:"shop"},undefined,{units,preparation:{areas:[{area:"a"},{area:"b"}]}})).graph;
  const read=async()=>ready(await readPreparation({root},id,plan));
  put("design.md","## Work\n<!-- Пусто -->");
  put("specs/a/spec.md","Требование A");
  const first=await read();
  assert.equal(first.destinations.T,"stages/A/tasks.md");
  assert.equal(first.destinations.Z,"stages/root/tasks.md");
  assert.ok(!first.available.includes("stages"));
  put("design.md","Выбран вариант");
  put("specs/b/spec.md","Требование B");
  assert.deepEqual((await read()).available,["stages"]);
  put("stages.yaml",JSON.stringify(plan));
  for(const key of ["T","B","C","Z"]) put(first.destinations[key],"- [ ] "+key+" Работа");
  assert.deepEqual((await read()).available,["tasks"]);
  put(first.destinations.D,"- [ ] D Работа");
  assert.equal((await read()).complete,true);
  assert.equal((await readPreparation({root},id,{units:[{id:"root",kind:"stage"}]})).status,"BLOCKED");
});

test("P02 P07 принятое основание до specs открывает граф только после задач",async t=>{
  const {root,id,put}=temporaryProject(t);
  const ref={project:"shop",plan:"catalog-study",generation:1,kind:"observation",id:"O-03",revision:4};
  const preparation={questions:[question],decisions:[{...answer,basis:[ref]}]};
  const proofs={sources:[{ref,sha256:"a".repeat(64),confirmed:true}]};
  const read=()=>readPreparation({root,proofs},id,{preparation});
  put("proposal.md",proposal);
  assert.equal((await readPreparation({root},id,{preparation})).status,"UNKNOWN");
  const original=ready(await read());
  put("design.md","Решение принято");
  put("specs/catalog/spec.md","Требование по каталогу");
  assert.deepEqual(ready(await read()).missing,["Q-02"]);
  proofs.decisions=original.basis;
  assert.deepEqual(ready(await read()).available,["tasks"]);
  put("tasks.md","## 1. Каталог\n- [ ] 1.1 Добавить фильтр");
  assert.deepEqual(ready(await read()).available,["stages.yaml"]);
  proofs.sources[0].sha256="b".repeat(64);
  assert.deepEqual(ready(await read()).missing,["Q-02"]);
});

test("P03 пользовательские ID и зависимости, запрет цикла вопроса",async t=>{
  const tracks="work/*.md";
  const item=(id,generates,requires=[])=>({id,description:id,template:"list.md",generates,requires});
  const schema={name:"team",description:"Plan",version:1,artifacts:[item("intent","idea.md"),
    item("worklist",tracks,["intent"])],apply:{tracks,requires:["worklist"]}};
  const {root,id,put}=temporaryProject(t,schema);
  put("idea.md",proposal);
  const preparation={questions:[{...question,section:"idea.md#reset",before:["worklist"]}]};
  const result=ready(await readPreparation({root},id,{preparation}));
  assert.deepEqual(result.available,[]);
  assert.deepEqual(result.nodes.find(node=>node.id==="worklist").requires,["intent"]);
  preparation.questions[0].before=["intent"];
  assert.equal((await readPreparation({root},id,{preparation})).status,"BLOCKED");
  put("work/a.md","- [ ] T-01 Работа");
  assert.deepEqual(ready(await readPreparation({root},id,{})).available,["stages.yaml"]);
});

const experiment={id:"Q-01",section:"proposal.md#reset",method:"Проверка",criterion:"Установлено поведение"};
const work=[{id:"S-01",kind:"stage",criterion:"Готово"},{id:"T-01",kind:"task",parent:"S-01",criterion:"Ответ"}];
const list="## 1. Каталог\n- [ ] 1.1 T-01 Добавить фильтр";
const block=preparation=>proposal+"\n\n```yaml planstage\n"+JSON.stringify({preparation})+"\n```\n";
const graphFor=async patch=>ready((await installedModule("kernel/settings")).resolveSettings(
  {version:4,project:"shop"},undefined,{units:work,...patch})).graph;

test("P18 переформулировка задачи меняет редакцию опыта, отметка сохраняет",async t=>{
  const {root,id,put}=temporaryProject(t);
  const plan=await graphFor({type:"research",preparation:{questions:[{...experiment,units:["T-01"]}]}});
  put("proposal.md",proposal);
  put("stages.yaml",JSON.stringify(plan));
  put("tasks.md",list);
  const view=async()=>ready(await readPreparation({root},id,plan));
  const evidence=[{...experiment,revision:(await view()).experiments[0].revision,question:"Q-01",unit:"T-01",
    confirmed:true,observation:"Список виден",basis:"log",conclusion:"Подтверждено"}];
  put("tasks.md",list.replace("[ ]","[x]"));
  assert.equal(experimentCoverage(await view(),evidence).length,0);
  put("tasks.md",list.replace("Добавить","Убрать"));
  assert.equal(experimentCoverage(await view(),evidence).length,1);
});

test("P08 continue переносит вопрос с units: [] из черновика в реальный граф",async t=>{
  const {options,id,put,stamp}=await startDraft(t,{type:"research"});
  put("proposal.md",block({questions:[{...experiment,units:[]}]}));
  put("design.md","Метод проверки");
  put("specs/catalog/spec.md","Требование по каталогу");
  const calls=[];
  const result=ready(await continueMaterials(options,id,async node=>{
    calls.push(node.id);
    if(node.id==="tasks") return put("tasks.md",list);
    assert.equal(node.id,"stages.yaml");
    const {prepareChange,applyChange}=await installedModule("application/core-create");
    const input={action:"prepare-graph",id,expected:stamp,graph:{units:work,
      preparation:{questions:[{...experiment,units:["T-01"]}]}}};
    const {operationId,digest}=ready(await prepareChange(options,input));
    ready(await applyChange(options,{...input,operationId,digest}));
  }));
  assert.deepEqual(calls,["tasks","stages.yaml"]);
  assert.equal(result.complete,true);
  assert.equal(result.experiments[0].cases[0].unit,"T-01");
});

test("P07 добавление affects в граф сохраняет принятое до specs решение",async t=>{
  const {root,id,put}=temporaryProject(t);
  put("proposal.md",block({questions:[question],decisions:[answer]}));
  const {basis}=ready(await readPreparation({root},id,{}));
  put("design.md","Решение принято");
  put("specs/catalog/spec.md","Требование по каталогу");
  put("tasks.md",list);
  const plan=await graphFor({preparation:{questions:[question],decisions:[{...answer,affects:[{kind:"delta",id:"D-01"}]}]},
    requirements:[{id:"D-01",area:"catalog",name:"Filter",rule:"filter",operation:"ADDED"}]});
  put("stages.yaml",JSON.stringify(plan));
  const view=ready(await readPreparation({root,proofs:{decisions:basis}},id,plan));
  assert.deepEqual(view.missing,[]);
  assert.equal(view.complete,true);
});

test("P16 affects проверяет вид и существование каждого предмета графа",async t=>{
  const {id,root,put}=temporaryProject(t);
  put("proposal.md",proposal);
  const decision={...answer,answers:[]};
  const plan={preparation:{decisions:[decision]},units:[{kind:"stage",id:"S"}],checks:[{id:"C"}]};
  for(const ref of [{kind:"task",id:"S"},{kind:"check",id:"Ghost"},{kind:"document",id:"Ghost"},{kind:"other",id:"S"}]) {
    decision.affects=[ref];
    const result=await readPreparation({root},id,plan);
    assert.equal(result.status,"BLOCKED");
    assert.equal(result.reasons[0].code,"DECISION_LINK");
  }
  decision.affects=[{kind:"stage",id:"S"},{kind:"check",id:"C"},{kind:"document",id:"proposal"}];
  ready(await readPreparation({root},id,plan));
});
