import test from "node:test";
import assert from "node:assert/strict";
import { createPlanStage, createSchema, migrateDelivery, revision } from "../../dist/index.js";
import { fixture } from "./accept-fixture.mjs";
import { epic } from "./epic-fixture.mjs";

test("Проверка с базой не скрывает запрет стратегии после коммита правил", t => {
  const {root,git,commit,get,put,path}=epic(t);
  const config=".planstage/config.yaml";
  git("add", "docs", ".planstage");
  commit();
  put(config,get(config).replace(", epic-commit",""));
  const api=createPlanStage({root});
  const invalid=issues=>issues.some(i=>i.path===path && i.code==="INVALID_STRATEGY");
  assert.ok(invalid(api.checkAll({base:"HEAD"}).errors));
  git("add",config);
  commit();
  const result=api.checkAll({base:"HEAD"});
  assert.ok(invalid(result.errors));
  assert.ok(!invalid(result.legacy));
});

test("Базовый документ использует прежние правила наследуемой схемы", t => {
  const {root,git,commit,get,put,path,text}=epic(t);
  const config=".planstage/config.yaml";
  const schema=createSchema(root,"team","lightweight").path;
  put(config,get(config).replace("lightweight","team"));
  put(path,text.replace("schema: lightweight","schema: team"));
  git("add", "docs", ".planstage");
  commit();
  assert.deepEqual(createPlanStage({root}).doctor().errors,[]);
  put(schema,get(schema)+"workflow: {requireSuccessfulCI: true}\n");
  const result=createPlanStage({root}).checkAll({base:"HEAD"});
  assert.ok(result.errors.some(i=>i.path===path && i.code==="INVALID_STRATEGY"));
});

function mixed(t) {
  const f = fixture(t);
  const { root, provider, git, get, put, record } = f;
  provider.type = "gitlab";
  const config = ".planstage/config.yaml";
  put(config, get(config) + "planDelivery:\n  allowed: [direct-commit, epic-mr, epic-commit]\n  epicMerge: [none, git, mr]\n");
  const original = get(config);
  const api = createPlanStage({ root, provider });
  function add(slug, delivery, epic, done = true) {
    const { id, path } = api.create({ name: slug, issue:"PLAN", slug, delivery, epic });
    const first = git("rev-parse","HEAD");
    if (epic) git("switch","-qc",epic);
    put(slug,slug);
    git("add",slug);
    f.commit();
    const last = git("rev-parse","HEAD");
    if (epic) git("switch","-q","main");
    const remote = delivery === "mr";
    const cell = i => remote ? "!" + i + " | Merged" : (i === 1 ? first : last) + " | Committed";
    const stages = "| ST-01 | A | Нет | 1 | 0 | 1 | " + cell(1) + " |\n" +
      "| ST-02 | B | ST-01 | 1 | 0 | 1 | " + (done ? cell(2) : "- | Pending") + " |";
    const checks = "| CHECK-01 | ST-01 A | Passed |\n| CHECK-02 | ST-02 B | Passed |";
    const values = ["goal","scope",stages,checks];
    const body = get(path).replace(/^## .*$/gm,h => h + "\n\n" + values.shift());
    put(path,body);
    const records = [first,last].map((input,i) => ({...record, plan:id, input, revision:revision(body),
      stage:"ST-0"+(i+1), check:"CHECK-0"+(i+1), source:remote?"gitlab":"commit"}));
    const evidence = { records, ...(remote && {mergeRequests:Object.fromEntries(records.map((r,i) =>
      [r.stage, {number:i+1, target:epic, base:last, head:r.input, merged:r.input}]))}) };
    return {id,path,body,evidence,first,last};
  }
  return {...f, api, add, unchanged:()=>assert.equal(get(config),original)};
}

test("Три стратегии одновременно используют разные цели и проверки", async t => {
  const { api, add, unchanged, put } = mixed(t);
  const a=add("main-plan","commit"), b=add("team","mr","epic/team"), c=add("solo","commit","epic/solo");
  const reports=await Promise.all([a,b,c,b].map(({id,evidence})=>api.acceptance(id,evidence)));
  assert.deepEqual(reports.map(({status,progress:p})=>[status,p.committed,p.merged]),
    [["READY",2,0],["READY",0,2],["READY",2,0],["READY",0,2]]);
  assert.equal(api.status(b.id).strategy.epic,"epic/team");
  assert.deepEqual(api.validate(b.id,{mode:"final"}).errors,[]);
  assert.equal((await api.complete(b.id,{revision:revision(b.body),evidence:b.evidence,reason:"OK",dryRun:true})).status,"READY");
  for (const [plan,src,dst] of [[a,"Committed","Merged"],[a,a.last,a.first],[c,c.last,b.last],[c,c.last,"-"],[b,"!2","!1"]]) {
    const body=plan.body.replace(src,dst);
    put(plan.path,body);
    const evidence=structuredClone(plan.evidence);
    evidence.records.forEach(r=>r.revision=revision(body));
    if (plan===b) {
      evidence.mergeRequests["ST-02"].number=1;
    } else if (src!=="Committed" && dst!=="-") evidence.records[1].input=dst;
    assert.equal((await api.delivery(plan.id,evidence)).status,"BLOCKED");
    put(plan.path,plan.body);
  }
  unchanged();
});

test("Назначения, выбор и контекст привязаны к стратегии и полному ID",async t=>{
  const {api,add,put,unchanged}=mixed(t);
  const a=add("one","mr","epic/one",false), b=add("two","mr","epic/two",false);
  const byPlan={[a.id]:a.evidence,[b.id]:b.evidence};
  put("proof.json",JSON.stringify({byPlan}));
  for(const input of [{byPlan},"proof.json"]) {
    const result=await api.verifiedNext(undefined,input);
    assert.deepEqual(result.candidates.map(c=>[c.id,c.stage,c.strategy.epic]),[[a.id,"ST-02","epic/one"],[b.id,"ST-02","epic/two"]]);
  }
  assert.equal((await api.verifiedNext(undefined,{byPlan:{[a.id]:b.evidence}})).next,null);
  await assert.rejects(api.verifiedNext(undefined,{byPlan,records:[]}));
  const choice=await api.eligibility(b.id,"ST-02",b.evidence);
  const context={...choice,evidence:b.evidence};
  assert.equal((await api.verifiedContext(b.id,"ST-02",context)).strategy.epic,"epic/two");
  const { assignment }=api.coordinate(b.id,{agent:"dev",stage:"ST-02"});
  assert.equal(assignment.target.ref,"refs/heads/epic/two");
  put(b.path,b.body.replace("epic/two","epic/one"));
  await assert.rejects(api.verifiedContext(b.id,"ST-02",context));
  assert.throws(()=>api.writeAssigned(b.id,assignment,{section:"goal",input:"change"}));
  put(b.path,b.body.replace("epic/two","main"));
  assert.ok(api.doctor().errors.some(i=>i.path===b.path));
  unchanged();
});

test("Общий выбор перепроверяет более раннюю локальную ветку после ответа GitLab",async t=>{
  const {api,add,provider,git}=mixed(t);
  const a=add("alpha","commit","epic/one",false), b=add("beta","mr","epic/two",false);
  const inspect=provider.inspect.bind(provider);
  provider.inspect=async req=>{
    git("branch","-f","epic/one","main");
    return inspect(req);
  };
  const result=await api.verifiedNext(undefined,{byPlan:{[a.id]:a.evidence,[b.id]:b.evidence}});
  assert.equal(result.next,null);
  assert.equal(result.status,"UNKNOWN");
});

test("Редактирование и перенос не обходят новую политику проекта",t=>{
  const {api,add,get,put}=mixed(t);
  const {id,path,body}=add("solo","commit","epic/solo");
  const config=".planstage/config.yaml";
  put(config,get(config).replace(", epic-commit",""));
  const options={revision:revision(body)};
  assert.throws(()=>api.migrate(id,{to:"directory",dryRun:true}));
  assert.throws(()=>api.transition(id,"verify",{...options,to:"verifying",reason:"OK"}));
  assert.throws(()=>api.write(id,{...options,section:"goal",input:"change"}));
  assert.equal(get(path),body);
});

test("doctor и check видят дубли ключей и неизвестную версию в заголовке стратегии",t=>{
  const {api,add,put}=mixed(t);
  const {path,body}=add("solo","commit","epic/solo");
  for (const bad of [body.replace("target: main","target: main\n  target: main"),
                     body.replace("schemaVersion: 2","schemaVersion: 3")]) {
    put(path,bad);
    for(const result of [api.doctor(),api.checkAll()])
      assert.ok(result.errors.some(i=>i.path===path));
  }
});

const v1 = text => text.replace(/schemaVersion: 2\nstrategy:[\s\S]*?\n---/, "schemaVersion: 1\n---");

function portableMigration(t, provider, settings, pending = false) {
  const {root, git, commit, body, stage, path, put} = fixture(t, provider);
  put(".planstage/config.yaml", "version: 1\nschema: lightweight\nstorage: {plans: docs/plans}\n" +
    "git: {target: refs/heads/main, base: origin/main}\n" + settings);
  put(path, v1(pending ? body.replace(stage, "| ST-01 | test | Нет | 1 | 0 | 1 | - | Pending |") : body));
  git("add", ".");
  commit();
  const report = migrateDelivery(root, {inventory:true});
  const map = delivery => ({config:report.config, plans:report.plans.map(({id,scope,path,revision}) =>
    ({id,scope,path,revision,reason:"Проверено",strategy:{delivery,target:"main"}}))});
  return {root, git, report, map};
}

test("Перенос v1 сохраняет прежние умолчания GitLab и MR", t => {
  for (const settings of ["", "provider: {type: gitlab}\n", "workflow: {delivery: mr}\n"]) {
    const {root, report, map} = portableMigration(t, "gitlab", settings);
    assert.deepEqual(report.blockers, []);
    assert.deepEqual(report.plans[0].proposal, {delivery:"mr",target:"main"});
    const options = {map:map("mr")};
    const {previewDigest} = migrateDelivery(root, options);
    migrateDelivery(root, {...options,apply:true,previewDigest});
    assert.equal(createPlanStage({root}).status("test").strategy.delivery, "mr");
  }
});

const alternatives = "planDelivery: {allowed: [direct-commit, direct-mr, direct-pr, direct-manual], epicMerge: []}\n";
test("Перенос v1 сверяет статус и номер поставки с выбранной стратегией", t => {
  for (const [provider, correct, wrong] of [
    ["local","commit","mr"], ["gitlab","mr","pr"], ["github","pr","mr"], ["manual","manual","commit"]
  ]) {
    const {root, git, report, map} = portableMigration(t, provider, alternatives);
    if (correct !== "mr") assert.equal(report.plans[0].proposal, undefined);
    assert.throws(() => migrateDelivery(root, {map:map(wrong)}), /ST-01/);
    assert.ok(migrateDelivery(root, {map:map(correct)}).previewDigest);
    assert.equal(git("status","--short"), "");
  }
});

test("Перенос v1 принимает разрешённый MR при запрете коммита по умолчанию", t => {
  const {root, report, map} = portableMigration(t, "local", alternatives +
    "workflow: {delivery: commit, requireSuccessfulCI: true}\nprovider: {type: local}\n", true);
  assert.deepEqual(report.blockers, []);
  assert.equal(report.plans[0].proposal, undefined);
  assert.ok(migrateDelivery(root, {map:map("mr")}).previewDigest);
  assert.throws(() => migrateDelivery(root, {map:map("commit")}), /strategy.workflow/);
});

test("Снимок без файла настроек проверяет версию и ограничения API", t => {
  const {root, git, commit, body, path, put} = fixture(t);
  const api = createPlanStage({root, config:{schema:"lightweight",storage:{plans:"docs/plans"},
    planDelivery:{allowed:["direct-commit","direct-mr"],epicMerge:[]}},
    trusted:{planDelivery:{allowed:["direct-commit"]}}});
  assert.deepEqual(api.snapshotPlans("HEAD").plans, []);
  for (const [text, code] of [[v1(body),"MIGRATION_REQUIRED"], [body.replace("delivery: commit","delivery: mr"),"INVALID_STRATEGY"], [body]]) {
    put(path,text);
    git("add",path);
    commit();
    if (code) assert.throws(() => api.snapshotPlans("HEAD"), {code});
    else assert.equal(api.snapshotPlans("HEAD").plans[0].text, body);
  }
});
