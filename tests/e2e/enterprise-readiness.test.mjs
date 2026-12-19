import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGitlabProvider, Blocked } from '../../dist/providers/gitlab.mjs';

const project = 'https://git.example.test/team/project';
const sha = n => String(n).repeat(40);
function fixture(state = {}) {
  const refs = ['plan','ST-01','ST-02'].map((stage,i) => ({ stage, iid:i+1, sha:sha(i+1), source:'work/'+stage }));
  const strategy = { target:'next', epic:'epic/a', delivery:'mr', epicMerge:'mr' };
  const args = { target:'epic/a', strategy, refs, removals:[], planPath:'active/test.md' };
  const provider = createGitlabProvider({ project, async get(path,query) {
    if (!path) return { id:7, web_url:project, ...state.project };
    if (path.startsWith('/repository/branches/')) {
      const name = decodeURIComponent(path.split('/').at(-1));
      return { name, commit:{ id:name==='next' ? sha(8) : sha(9) } };
    }
    if (path === '/repository/merge_base') return { id:query['refs[]'][0] };
    if (path.endsWith('/raw')) return state.planText ?? '# Plan';
    if (path.endsWith('/versions')) return state.versions;
    if (path === '/merge_requests') return [{ iid:4, state:'opened',project_id:7,
      source_project_id:7, target_project_id:7, source_branch:'epic/a',target_branch:'next',sha:sha(9),...state.parent }];
    if (path.endsWith('/approvals')) return { project_id:7, iid:1, sha:sha(1),approved:true,
      approved_by:[{ user:{ id:12 } }], ...state.approval };
    const number = Number(path.split('/').at(-1));
    const { iid,sha:head,source } = refs[number - 1];
    if (path.startsWith('/pipelines/')) return { id:iid, sha:head, project_id:7, status:'success',
      source:'merge_request_event',ref:'refs/merge-requests/'+iid+'/head',...state.ci };
    return { iid,sha:head,source_branch:source,target_branch:iid === 1 ? 'next':'epic/a',
      author:{id:5},has_conflicts:false,project_id:7,source_project_id:7,target_project_id:7,
      web_url:project+'/-/merge_requests/'+iid,state:'merged',diff_refs:{base_sha:sha(7),start_sha:sha(7),head_sha:head},
      merge_commit_sha:null,squash_commit_sha:null,head_pipeline:{ id:iid,sha:head,status:'success' },...state.mr };
  }});
  return { provider, args };
}

test('Цель плана, вершина эпика и актуальность одобрения с CI подтверждаются отдельно', async () => {
  const {provider,args} = fixture();
  const result = await provider.capture(args);
  assert.equal(result.planTargetSha,sha(8));
  assert.equal(result.targetSha,sha(9));
  assert.equal(result.sources[0].start,sha(7));
  for (const state of [{project:{web_url:project+'2'}},{mr:{project_id:11}},{mr:{target_branch:'epic/a'}},
    {approval:{sha:sha(6)}},{approval:{approved_by:[{user:{id:5}}]}},{parent:{sha:sha(4)}},
    {ci:{source:'push'}},{ci:{project_id:9}},{ci:{status:'running'}}]) {
    const {provider,args} = fixture(state);
    await assert.rejects(provider.capture(args),Blocked);
  }
  for(const state of [{approval:{sha:undefined}},{ci:{source:undefined}}]){
    const {provider,args} = fixture(state);
    await assert.rejects(provider.capture(args),error=>!(error instanceof Blocked));
  }
  const noParent = fixture({parent:{state:'closed'}});
  for(const option of [{strategy:{...args.strategy,epicMerge:'git'}},{final:true}])
    await noParent.provider.capture({...args,...option});
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function repo(t) {
  const root = mkdtempSync(join(tmpdir(),'enterprise-proof-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  git('init','-q','-b','main');
  git('config','user.name','Example');
  git('config','user.email','test@example.org');
  const save = path => {
    writeFileSync(join(root,path),path);
    git('add',path);
    git('commit','-qm',path);
    return git('rev-parse','HEAD');
  };
  return {root,git,save};
}

for (const mode of ['merge','squash','ff']) test('Включение MR и порядок зависимостей — '+mode, async t => {
  const {root,git,save}=repo(t);
  const start = save('root');
  const include = file => {
    const baseSha=git('rev-parse','HEAD');
    git('switch','-qc','feature/'+file);
    const headSha = save(file);
    git('switch','-q','main');
    git('merge','-q',mode==='merge'?'--no-ff':mode==='ff'?'--ff-only':'--squash','feature/'+file);
    if(mode==='squash') git('commit','-qm','squashed');
    const mergedSha=git('rev-parse','HEAD');
    return {start:baseSha,baseSha,headSha,mergedSha,merge:mode==='merge'?mergedSha:null,squash:mode==='squash'?mergedSha:null};
  };
  const plan=include('plan');
  const dep=include('dep');
  const step=include('step');
  if(mode==='merge') assert.equal(git('log','-1','--format=%H','--','plan'),plan.headSha);
  const {inclusion}=await import('../../dist/application/enterprise-proof.mjs');
  const target=step.mergedSha;
  assert.equal(inclusion(root,plan,target,'plan',[]),start);
  assert.equal(inclusion(root,dep,target,'dep',[plan.mergedSha]),plan.mergedSha);
  assert.equal(inclusion(root,step,target,'step',[plan.mergedSha,dep.mergedSha]),dep.mergedSha);
  assert.throws(()=>inclusion(root,dep,target,'dep',[step.mergedSha]),Blocked);
  assert.throws(()=>inclusion(root,step,target,'dep',[]),Blocked);
  if(mode==='ff') {
    assert.throws(()=>inclusion(root,{...step,start:plan.mergedSha,baseSha:plan.mergedSha},target,'step',[dep.mergedSha]),Blocked);
    assert.throws(()=>inclusion(root,{...step,start:undefined},target,'step',[]),error=>!(error instanceof Blocked));
  }
});

test('Обычный коммит после согласования и зависимостей, обе вершины эпика подтверждены GitLab',async t=>{
  const {root,git,save}=repo(t);
  const old=save('old'), plan=save('plan');
  git('switch','-qc','feature');
  const dep=save('dep'), step=save('step');
  const {commitOrder}=await import('../../dist/application/enterprise-proof.mjs');
  assert.equal(commitOrder(root,step,step,[plan,dep]),dep);
  assert.throws(()=>commitOrder(root,dep,step,[plan,step]),Blocked);
  assert.throws(()=>commitOrder(root,old,step,[plan]),Blocked);
  const {inspectEpic}=await import('../../dist/application/epic.js');
  const strategy={delivery:'commit',epic:'feature',target:'main',epicMerge:'git'};
  git('remote','add','origin',project);
  const heads={feature:step,main:plan};
  const provider={type:'gitlab',project,branchHead:async branch=>heads[branch]};
  const inspect=()=>inspectEpic(root,strategy,step,7,provider,undefined,true);
  assert.equal((await inspect()).status,'BLOCKED');
  git('branch','-f','main',step);
  assert.notEqual((await inspect()).status,'READY');
  heads.main=step;
  assert.equal((await inspect()).status,'READY');
  let n=0;
  provider.branchHead=async branch=>++n > 2 ? dep : heads[branch];
  assert.equal((await inspect()).status,'UNKNOWN');
});

import {legacyManifest,legacy } from '../helpers/legacy-delivery.mjs';
import { createPlanStage, revision } from '../../dist/index.js';

for (const mode of ['первое согласование','история','возврат','замена CHECK','замена границ','замена критерия','корректировка v2','commit','mr']) test('Две ветки, отзыв одобрения, подмена содержимого и цели — '+mode,async t=>{
  const migrated=mode==='первое согласование', mr=mode==='mr';
  const {root,git,write,read,save,config,files:[path]}=legacy(t);
  legacyManifest({write,read});
  const id='PLAN-20261213-CLIENTS', stage='ST-01';
  git('remote','add','origin',project);
  write(config,`version: 2
schema: enterprise
git: {base: origin/next, target: refs/heads/next}
workflow: {requirePlanApproval: true, requirePlanMerge: true, requireFinalAcceptance: true}
provider: {type: gitlab}
planDelivery: {allowed: [epic-commit, epic-mr], epicMerge: [git]}
storage: {plans: docs/plans}
`);
  const original=read(path);
  git('rm','-q',path);
  const body=original.replaceAll('\r','').replace(/^[\s\S]*?# Test/, `---
kind: exec-plan
schema: enterprise
schemaVersion: 2
strategy: {target: next, delivery: commit, epic: epic/a, epicMerge: git}
---

# Test`).replace('## 18.',`| ID | Название | Зависимости | + | - | Всего | MR | Статус |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ST-01 | Первый | Нет | 1 | 0 | 1 | Нет | Pending |
| ST-02 | Второй | ST-01 | 1 | 0 | 1 | Нет | Pending |

## 18.`).replace('## 19.',`### ST-01 — Первый

#### 18.1. Паспорт этапа

Родитель — нет. Зависимости — нет.
Ветка \`codex/stage-clients-ST-01\`, Pending. MR ожидается после открытия.
Оценка +1/−0 = 1. Факт ожидается перед сдачей.

| Impact | Сценарий | Требование | Интерфейс | Тест |
| --- | --- | --- | --- | --- |
| IM-01 | US-01 | FR-01 | Нет | CHECK-01 |

#### 18.2. Границы этапа

Новый экран

#### 18.3. Изменения файлов

| Файл | Операция | + | − |
| --- | --- | --- | --- |
| client.js | Изменить | 1 | 0 |

#### 18.4. Техническое решение

Добавить проверку

#### 18.5. Пошаговая реализация

Запустить тест

#### 18.6. Проверки этапа

CHECK-01. Протокол ожидается

#### 18.7. Контроль размера

Оценка +1/−0 = 1, остаток 399.

#### 18.8. Критерии завершения этапа

Тест пройден

## 19.`).replace(/^(## .+)$/gm,'$1\n\nРабочий пример').replace('delivery: commit','delivery: '+(mr?'mr':'commit'));
  if(!migrated && !mr && mode!=='commit') {
    const report='docs/feature-assets/clients/mr/plan.md';
    const native=mode==='корректировка v2';
    let old=native ? body : body.replace(/^---[\s\S]*?---\n/,'');
    if(mode==='замена критерия') old=old.replace(/^(## 15\..+)$/m,'$1\n\n- [ ] CHECK-01: Другой критерий');
    if(mode==='замена CHECK') old=old.replaceAll('CHECK-01','CHECK-99');
    if(mode==='замена границ') old=old.replace('Новый экран','Другая задача');
    const before=save();
    write(path,old);
    write(report,'## Паспорт\n\n- ID плана — '+id+'\n- Операция — создание\n');
    const first=save();
    write('client.js','export const x = 1;');
    const commit=save();
    let converted=body.replace('codex/plan-clients','codex/plan-clients !1 '+first)
      .replace('| Нет | Pending |','| '+commit+' | Committed |')
      .replace(', Pending. MR ожидается после открытия.',', Committed. Коммит '+commit+'.')
      .replace('Факт ожидается перед сдачей','Факт +1/−0 = 1')
      .replace('Протокол ожидается','Пройдено, [результат](test.log)');
    const moved=mode==='возврат';
    const initial=moved?converted.replace('Статус:** active','Статус:** verifying'):converted;
    const origin=moved?path.replace('/active/','/verifying/'):path;
    if(moved) {
      git('rm',path);
      write(origin,initial);
      write('docs/plans/active/README.md','# Active');
      write('docs/plans/verifying/README.md','[Test](clients.md)\n');
      save();
      createPlanStage({root}).transition(id,'resume',{revision:revision(initial),reason:'Повторная проверка'});
      converted=read(path);
      write(report,'## Паспорт\n\n- ID плана — '+id+'\n- Операция — lifecycle\n');
    }
    write(path,converted);
    const base=save();
    write(report,'## Паспорт\n\n- ID плана — '+id+'\n- Операция — корректировка\n- MR плана — [!1]('+project+'/-/merge_requests/1), SHA '+first+'\n');
    const approval=save();
    git('switch','-qc','epic/a');
    const current=converted.replace('!1 '+first,'!2 '+approval);
    write(path,current);
    const tip=save();
    const provider=createGitlabProvider({project,async get(path,query,options){
      if(path==='/repository/branches/next') return {name:'next',commit:{id:approval}};
      if(path==='/repository/branches/epic%2Fa') return {name:'epic/a',commit:{id:tip}};
      if(path.endsWith('/raw')) return query.ref===first ? old : converted;
      const iid=Number(path.split('/')[2]);
      const sha=iid===1?first:approval,start=iid===1?before:base;
      if(path.endsWith('/approvals')) return {iid,project_id:7,sha,approved:true,approved_by:[{user:{id:12}}]};
      if(path.startsWith('/pipelines/')) return {id:iid,sha,source:'merge_request_event',ref:'refs/merge-requests/'+iid+'/head',status:'success',project_id:7};
      if(path.startsWith('/merge_requests/')) return {iid,web_url:project+'/-/merge_requests/'+iid,project_id:7,source_project_id:7,target_project_id:7,
        state:'merged',sha,source_branch:'codex/plan-clients',target_branch:'next',author:{id:5},has_conflicts:false,
        merge_commit_sha:null,squash_commit_sha:null,diff_refs:{head_sha:sha,start_sha:start,base_sha:start},head_pipeline:{id:iid,sha,status:'success'}};
      return fixture().provider.get(path,query,options);
    }});
    write('test.log','Passed');
    const evidence={records:[{plan:id,stage,source:'commit',revision:revision(current),check:'CHECK-01',input:commit,
      log:'test.log',digest:revision('Passed'),author:'Reviewer',limitations:[],result:'passed'}]};
    const transition={id,scope:'project',path:origin,revision:revision(initial),sourceRevision:revision(old),firstApproval:false,
      history:{[stage]:{iid:1,sha:first,stageSha:commit,dependencies:[]}}};
    const checkHistory=hooks=>createPlanStage({root,provider,hooks}).readiness(id,{stage:'ST-02',evidence});
    if(native) {
      assert.equal((await checkHistory({})).readiness,'READY');
      return;
    }
    assert.equal((await checkHistory({})).readiness,'BLOCKED');
    const hooks={transition:req=>req.base===base?transition:undefined};
    const accepted=await checkHistory(hooks);
    if(mode.startsWith('замена')) {
      assert.equal(accepted.readiness,'BLOCKED');
      const report=await createPlanStage({root,provider,hooks}).delivery(id,evidence);
      assert.equal(report.steps[0].status,'BLOCKED');
      return;
    }
    assert.equal(accepted.readiness,'READY',JSON.stringify(accepted));
    transition.revision=revision('another');
    assert.equal((await checkHistory(hooks)).readiness,'BLOCKED');
    return;
  }
  if(migrated) write(path,body);
  const start=save();
  write(path,body);
  const operation=migrated?'первое согласование':'создание';
  write('docs/feature-assets/clients/mr/plan.md','## Паспорт\n\n- ID плана — '+id+
    '\n- Операция — '+operation+'\n- MR плана — Ожидается после открытия\n');
  const head=save();
  git('switch','-qc','epic/a',mr?start:head);
  if(mr) git('merge','--no-ff','-qm','Bring approved plan into epic',head);
  const current=body.replace('codex/plan-clients','codex/plan-clients !1 '+head);
  write(path,current);
  let tip=save();
  const priorTip=tip;
  const sync=()=>git('update-ref','refs/remotes/origin/epic/a',tip);
  if(mr) sync();
  let calls=0, revoke=false, planTip=head;
  const provider=createGitlabProvider({project,async get(path,query,options){
    if (path==='/repository/branches/next') return {name:'next',commit:{id:planTip}};
    if (path==='/repository/branches/epic%2Fa') return {name:'epic/a',commit:{id:tip}};
    if(path.endsWith('/raw')) return body;
    if(path.endsWith('/approvals')) return {iid:1,project_id:7,sha:head,approved:!revoke||++calls===1,approved_by:[{user:{id:12}}]};
    if(path==='/pipelines/1') return {id:1,sha:head,source:'merge_request_event',ref:'refs/merge-requests/1/head',status:'success',project_id:7};
    if(path==='/merge_requests/1') return {iid:1,web_url:project+'/-/merge_requests/1',project_id:7,source_project_id:7,target_project_id:7,
      state:'merged',sha:head,source_branch:'codex/plan-clients',target_branch:'next',author:{id:5},has_conflicts:false,
      merge_commit_sha:null,squash_commit_sha:null,diff_refs:{head_sha:head,start_sha:start,base_sha:start},head_pipeline:{id:1,sha:head,status:'success'}};
    if(path==='/pipelines/2') return {id:2,sha:tip,source:'merge_request_event',ref:'refs/merge-requests/2/head',status:'success',project_id:7};
    if(path==='/merge_requests/2') return {iid:2,web_url:project+'/-/merge_requests/2',project_id:7,source_project_id:7,target_project_id:7,
      state:'merged',sha:tip,source_branch:'codex/stage-clients-ST-01',target_branch:'epic/a',author:{id:5},has_conflicts:false,
      merge_commit_sha:null,squash_commit_sha:null,diff_refs:{head_sha:tip,start_sha:priorTip,base_sha:priorTip},head_pipeline:{id:2,sha:tip,status:'success'}};
    return fixture().provider.get(path,query,options);
  }});
  const transition={id,scope:'project',path,revision:revision(body),sourceRevision:revision(original),firstApproval:true};
  const hooks=migrated?{transition:input=>input.base===start?transition:undefined}:{};
  hooks.classify=path=>path.startsWith('docs/feature-assets/')?'Описание':null;
  const api=createPlanStage({root,provider,hooks});
  const ready=options=>api.readiness(id,{stage,...options});
  const report=await api.delivery(id);
  assert.equal(report.steps[0].stageStatus,'Pending');
  const result=await ready();
  assert.equal(result.readiness,'READY',JSON.stringify(result));
  assert.equal(result.stageTarget,'epic/a');
  if (migrated) {
    transition.sourceRevision='invalid';
    assert.equal((await ready()).readiness,'BLOCKED');
    transition.sourceRevision=revision(original);
    transition.revision=revision('another');
    assert.equal((await ready()).readiness,'BLOCKED');
    assert.notEqual((await createPlanStage({root,provider}).readiness(id,{stage})).readiness,'READY');
    return;
  }
  if (!mr) {
    git('switch','-q','next');
    write(path,body.replace('Статус:** active','Статус:** blocked'));
    write('docs/feature-assets/clients/mr/plan.md','## Паспорт\n\n- ID плана — '+id+'\n- Операция — lifecycle\n');
    planTip=save();
    git('switch','-q','epic/a');
    assert.equal((await ready()).readiness,'BLOCKED');
    git('switch','-q','next');
    git('rm','-q',path);
    write(path.replace('/active/','/verifying/'),body.replace('Статус:** active','Статус:** verifying'));
    planTip=save();
    git('switch','-q','epic/a');
    assert.equal((await ready()).readiness,'BLOCKED');
    planTip=head;
  }
  assert.equal((await ready({stage:'ST-02'})).readiness,'BLOCKED');
  assert.equal((await ready({base:'next'})).readiness,'BLOCKED');
  revoke=true;
  assert.notEqual((await ready()).readiness,'READY');
  revoke=false;
  write(path,current.replace('# Test','# Other'));
  assert.equal((await ready()).readiness,'BLOCKED');
  write(path,current);
  write('client.js','export const x = 1;');
  if(mr) write('docs/feature-assets/clients/mr/ST-01.md', '## Паспорт\n\n- ID плана — '+id+
    '\n- ID шага — ST-01\n- Оценка — +1/−0 = 1. Факт — +1/−0 = 1\n- MR плана — [!1]('+project+'/-/merge_requests/1), SHA '+head+'\n');
  tip=save();
  if(mr) sync();
  const delivered=current.replace('| Нет | Pending |',mr?'| !2 | Merged |':'| '+tip+' | Committed |')
    .replace(', Pending. MR ожидается после открытия.',mr?', Merged. MR !2. CI '+tip+'.':', Committed. Коммит '+tip+'.')
    .replace('Факт ожидается перед сдачей','Факт +1/−0 = 1')
    .replace('Протокол ожидается','Пройдено, [результат](test.log)');
  write(path,delivered);
  write('test.log','Passed');
  const record={plan:id,stage,source:mr?'gitlab':'commit',revision:revision(delivered),check:'CHECK-01',input:tip,
    log:'test.log',digest:revision('Passed'),author:'Reviewer',limitations:[],result:'passed'};
  const evidence={records:[record]};
  const delivery=await api.delivery(id,evidence);
  assert.equal(delivery.steps[0].status,'READY',JSON.stringify(delivery));
  const selection=await api.verifiedNext(id,evidence);
  assert.equal(selection.next,'ST-02',JSON.stringify(selection));
  assert.equal(selection.deliveryPolicy.stageTarget,'epic/a');
  const absent=await createPlanStage({root}).eligibility(id,'ST-02',evidence);
  assert.equal(absent.status,'UNKNOWN');
  const next=await ready({stage:'ST-02',evidence});
  assert.equal(next.readiness,'READY',JSON.stringify(next));
  assert.equal((await ready({stage:'ST-02',evidence:{records:[record,record]}})).readiness,'BLOCKED');
  if(!mr) {
    const wrong=delivered.replace('Факт +1/−0 = 1','Факт +2/−0 = 2');
    write(path,wrong);
    const changed={records:[{...record,revision:revision(wrong)}]};
    assert.equal((await api.delivery(id,changed)).steps[0].status,'BLOCKED');
  }
  write(path,current);
  git('remote','set-url','origin',project+'2');
  assert.equal((await ready()).readiness,'BLOCKED');
});

test('GitLab без SHA в approvals подтверждает только актуальную версию',async()=>{
  const version={id:10,head_commit_sha:sha(1),base_commit_sha:sha(7),start_commit_sha:sha(7),
    created_at:'2026-12-01T10:00:00Z'};
  const approval={sha:undefined,approved_by:[{user:{id:12},approved_at:'2026-12-01T10:01:00Z'}]};
  const capture=versions=>{
    const {provider,args}=fixture({approval,versions});
    return provider.capture(args);
  };
  assert.deepEqual((await capture([version])).sources[0].approvers,[12]);
  await assert.rejects(capture([{...version,start_commit_sha:sha(6)}]),Blocked);
  await assert.rejects(capture([version,{...version,id:11,created_at:'2026-12-01T10:02:00Z'}]),Blocked);
  await assert.rejects(capture([]),e=>!(e instanceof Blocked));
});

test('Строгая проверка итогового MR использует версию GitLab и дату одобрения',async()=>{
  const versions=[{id:2,head_commit_sha:sha(1),base_commit_sha:sha(7),start_commit_sha:sha(7),
    created_at:'2026-12-01T10:00:00Z'}];
  const approval={sha:undefined,approved_by:[{user:{id:12},approved_at:'2026-12-01T10:01:00Z'}]};
  const {provider}=fixture({approval,versions,mr:{title:'Epic',draft:false}});
  const inspect=()=>provider.inspect({number:1,head:sha(1),merged:sha(1),base:sha(8),target:'next'},true,true);
  assert.equal((await inspect()).approver,12);
  approval.approved_by[0].approved_at='2026-12-01T09:00:00Z';
  await assert.rejects(inspect(),Blocked);
});

import {reviewBasis} from "../../dist/application/managed-transition.mjs";
import {recheck} from "../../dist/application/check-evidence.js";

test("Слитый эпик допускает итоговую проверку плана и повторную сверку",async t=>{
  const {root,git}=repo(t);
  git("remote","add","origin",project);
  const text=`---
kind: exec-plan
schema: enterprise
schemaVersion: 2
strategy: {target: next, delivery: mr, epic: epic/a, epicMerge: mr}
---

# Test

## 1. Паспорт функциональности

| Планирование | work/plan !1 ${sha(1)} |
`;
  const {provider,args}=fixture({planText:text,parent:{state:"merged"}});
  const env={project:"repo",provider,root,storage:{branch:"work/{slug}"}};
  const doc={slug:"plan",path:"docs/plans/active/plan.md",text,revision:revision(text)};
  const model={strategy:args.strategy,stages:[],composition:{review:{plan:"required"},acceptance:{}}};
  const input={plan:"PLAN-20261214-TEST"};
  assert.equal((await reviewBasis(env,input,doc,model)).status,"BLOCKED");
  const checks=await reviewBasis(env,input,doc,model,{});
  assert.equal(checks.status,"READY",JSON.stringify(checks));
  assert.equal((await recheck(env,checks)).status,"READY");
});

test('GitLab подтверждает пользователя только через переданный источник или пользовательский токен', async () => {
  const injected=createGitlabProvider({project,get:async()=>({}),currentUser:async()=>({id:10})});
  assert.equal(typeof injected.currentUser,'function');
  assert.deepEqual(await injected.currentUser(),{id:10});
  for (const options of [{get:async()=>({})},{jobToken:'test'}])
    assert.equal(createGitlabProvider({project,...options}).currentUser,undefined);
  const api=createGitlabProvider({project,readToken:'test',fetch:async(url,options)=>{
    if (url!=='https://git.example.test/api/v4/user' || options.headers['PRIVATE-TOKEN']!=='test' || options.redirect!=='error')
      throw Error();
    return {ok:true,json:async()=>({id:15,username:'reviewer'})};
  }});
  assert.deepEqual(await api.currentUser(),{id:15});
});

test('GitLab передаёт автора принятого этапа для сверки с прежним владельцем', async ()=>{
  const {provider,args}=fixture();
  const result=await provider.capture(args);
  assert.deepEqual(result.sources.map(s=>s.author),[5,5,5]);
});

import {initProject} from '../../dist/index.js';
import {fill} from '../helpers/enterprise-plan.mjs';
import {appendFileSync,mkdirSync,readFileSync} from 'node:fs';
import {dirname} from 'node:path';

async function singleHistory(t,{separate=false,review}={}) {
  const {root,git,save}=repo(t);
  const write=(file,body)=>{
    mkdirSync(dirname(join(root,file)),{recursive:true});
    writeFileSync(join(root,file),body);
  };
  const branch='codex/plan-timer', stage='ST-01';
  git('remote','add','origin',project);
  git('update-ref','refs/remotes/origin/next',save('start'));
  await initProject(root,{schema:'enterprise',agents:[]});
  appendFileSync(join(root,'.planstage/config.yaml'),'\ncoordination: {mode: single-owner}\n');
  const facts={user:10,author:10,stageAuthor:10,transferAuthor:10};
  const requests=[];
  const provider=createGitlabProvider({project,currentUser:async()=>({id:typeof facts.user==='function'?facts.user():facts.user}),
    async get(url,query) {
      facts.onGet?.(url);
      if (!url) return {id:7,web_url:project};
      if (url==='/repository/branches/epic') return {name:'epic',commit:{id:requests.at(-1).sha}};
      if (url==='/merge_requests' && query.state==='merged')
        return query.source_branch==='codex/stage-timer-ST-01'?facts.children:[];
      if (url==='/merge_requests') return [{iid:42,state:'opened',project_id:7,source_project_id:7,
        target_project_id:7,source_branch:'epic',target_branch:'next',sha:requests.at(-1).sha}];
      if (url==='/repository/branches/next') return {name:'next',commit:{id:requests.at(-1).sha}};
      if (url==='/repository/merge_base') return {id:query['refs[]'][0]};
      if (url.endsWith('/raw')) return requests.find(r=>r.sha===query.ref)?.body;
      const iid=Number(url.split('/')[2]);
      const {sha,start,source,author}=requests[iid-1];
      if (url.endsWith('/approvals')) return {iid,project_id:7,sha,approved:facts.revoked!==iid,approved_by:[].concat(facts.reviewers?.[iid]??facts.reviewer??12).map(id=>({user:{id}}))};
      if (url.startsWith('/pipelines/')) return {id:iid,sha,source:'merge_request_event',ref:'refs/merge-requests/'+iid+'/head',status:'success',project_id:7};
      return {iid,web_url:project+'/-/merge_requests/'+iid,project_id:7,source_project_id:7,target_project_id:7,
        state:'merged',title:'Таймер',draft:false,sha,source_branch:source,target_branch:facts.targets?.[iid]??'next',author:{id:facts[author]},has_conflicts:false,
        merge_commit_sha:null,squash_commit_sha:null,diff_refs:{head_sha:sha,start_sha:start,base_sha:start},head_pipeline:{id:iid,sha,status:'success'}};
    }});
  const api=createPlanStage({root,provider,hooks:{classify:path=>path.startsWith('docs/feature-assets/')?'Описание':null}});
  const commit=()=>{
    git('add','.');
    git('commit','-qm','Fixture');
    return git('rev-parse','HEAD');
  };
  commit();
  const created=await api.create({name:'Таймер',slug:'timer',issue:'TEST-1',composition:{strategy:{delivery:'mr',target:'next'},...(review&&{review})}});
  assert.equal(created.status,'READY',JSON.stringify(created));
  const {id,path}=created;
  const raw=readFileSync(join(root,path),'utf8');
  const report='docs/feature-assets/timer/mr/';
  const header='## Паспорт\n\n- ID плана — '+id+'\n';
  const merge=(source,author,body)=>{
    const start=git('rev-parse','HEAD');
    const sha=commit();
    requests.push({source,author,body,start,sha});
    git('update-ref','refs/remotes/origin/next',sha);
    return sha;
  };
  const contents=options=>{
    const text=fill(raw,{...options,project});
    return separate?text.replace('Остановка | ST-01 |','Остановка | Нет |').replace('Зависимости — ST-01.','Зависимости — Нет.'):text;
  };
  const body=contents({draft:true});
  write(path,body);
  write(report+'plan.md',header+'- Операция — создание\n- MR плана — Ожидается после открытия\n');
  const first=merge(branch,'author',body);
  const link='[!1]('+project+'/-/merge_requests/1), SHA '+first;
  const current=body.replace(branch,branch+' !1 '+first);
  write(path,current);
  const deliver=()=>{
    write(path,body);
    write('client.js','export const a = 1;\n');
    write(report+stage+'.md',header+'- ID шага — ST-01\n- Оценка — +1/−0 = 1. Факт — +1/−0 = 1\n- MR плана — '+link+'\n');
    const sha1=merge('codex/stage-timer-ST-01','stageAuthor');
    const delivered=contents({sha1}).replace(branch,branch+' !1 '+first);
    write(path,delivered);
    write('test.log','Passed');
    const evidence=text=>({records:[{plan:id,stage,source:'gitlab',revision:revision(text),check:'CHECK-01',input:sha1,
      log:'test.log',digest:revision('Passed'),author:'Reviewer',limitations:[],result:'passed'}]});
    return {delivered,evidence};
  };
  const transfer=(text)=>{
    write(path,text);
    commit();
    const next=text.replace('owner: 10','owner: 20');
    write(path,next);
    write(report+'plan.md',header+'- Операция — корректировка\n- MR плана — '+link+'\n');
    const sha=merge(branch,'transferAuthor',next);
    const active=next.replace('!1 '+first,'!'+requests.length+' '+sha);
    write(path,active);
    return active;
  };
  return {api,id,stage,facts,transfer,deliver,current,raw,git,change:text=>write(path,text),
    provider,root,write,merge,path,branch,report,header,link,first};
}

async function switchDelivery(t,edit=text=>text) {
  const {id,stage,facts,current,git,change,provider,root,write,merge,path,branch,report,header,link,first}=await singleHistory(t);
  const config='.planstage/config.yaml';
  write(config,readFileSync(join(root,config),'utf8').replace('- direct-mr','- direct-mr\n    - epic-mr').replace('epicMerge: []','epicMerge: [mr]'));
  const updated=edit(current.replace('target: next','target: next\n  epic: epic\n  epicMerge: mr'));
  change(updated);
  write(report+'plan.md',header+'- Операция — корректировка\n- MR плана — '+link+'\n');
  const merged=merge(branch,'author',updated);
  git('update-ref','refs/remotes/origin/epic',merged);
  change(updated.replace('!1 '+first,'!2 '+merged));
  facts.reviewers={2:10};
  const ready=hook=>createPlanStage({root,provider,hooks:hook?{deliveryTransition:hook}:{}}).readiness(id,{stage,base:'origin/epic'});
  const api=createPlanStage({root,provider,hooks:{deliveryTransition:()=>facts.allowed!==false}});
  const start=operationId=>api.write(id,{stage,operationId,revision:api.locate(id).revision,
    section:'17',input:api.model(id).plan.sections.stages.replace('Pending','In progress')});
  const correct=()=>{
    const body=updated.replace('!1 '+first,'!2 '+merged).replace('Открытых вопросов нет.','Сверить итоговую сборку.');
    change(body);
    write(report+'plan.md',header+'- Операция — корректировка\n- MR плана — [!2]('+project+'/-/merge_requests/2), SHA '+merged+'\n');
    const next=merge(branch,'author',body);
    git('update-ref','refs/remotes/origin/epic',next);
    change(body.replace('!2 '+merged,'!3 '+next));
    return next;
  };
  return {ready,facts,provider,first,merged,updated,api,id,stage,root,start,correct,git,write,merge,report,header,path};
}

test('Перенос в Epic сохраняет проверенное ревью только для разрешённой пары редакций',async t=>{
  const {ready,facts,provider,first,merged,updated}=await switchDelivery(t);
  const allow=input=>input.previous===first && input.head===merged && input.merged===merged &&
    input.epic==='epic' && input.target==='next' && input.revision===revision(updated);
  const result=await ready(allow);
  assert.equal(result.readiness,'READY',JSON.stringify(result));
  assert.equal((await ready()).readiness,'BLOCKED');
  assert.equal((await ready(()=>false)).readiness,'BLOCKED');
  assert.deepEqual(result.sources[0].approvers,[10]);
  const inspect=proof=>provider.inspect({number:2,head:merged,merged,target:'next',base:merged},true,true,proof);
  await assert.rejects(inspect());
  await assert.rejects(inspect({...result.deliveryReview}));
  const checked=await inspect(result.deliveryReview);
  assert.equal(checked.approver,12);
  assert.equal(checked.approvalHead,first);
  assert.equal(checked.inheritedReview.previous,first);
  facts.reviewers[1]=[11,12];
  assert.equal((await inspect(result.deliveryReview)).approver,12);
  facts.reviewers[1]=[11];
  await assert.rejects(inspect(result.deliveryReview));
  facts.reviewers[1]=10;
  await assert.rejects(inspect(result.deliveryReview));
  assert.equal((await ready(allow)).readiness,'BLOCKED');
  facts.reviewers[1]=12;
  facts.revoked=1;
  await assert.rejects(inspect(result.deliveryReview));
  assert.equal((await ready(allow)).readiness,'BLOCKED');
});

test('Перенос в Epic проверяет разрешение после последней проверки владельца',async t=>{
  const {ready,facts}=await switchDelivery(t);
  let calls=0;
  facts.user=()=>{ calls++; return 10; };
  const result=await ready(()=>calls<2);
  assert.equal(calls,2);
  assert.equal(result.readiness,'BLOCKED');
});

test('Перенос в Epic учитывает отзыв при проверке пайплайна корректировки',async t=>{
  const {ready,facts,provider,merged}=await switchDelivery(t);
  let allowed=true;
  const result=await ready(()=>allowed);
  assert.equal(result.readiness,'READY');
  facts.onGet=url=>{ if (url==='/pipelines/2') allowed=false; };
  await assert.rejects(provider.inspect({number:2,head:merged,merged,target:'next',base:merged},
    true,true,result.deliveryReview),Blocked);
  assert.equal(allowed,false);
});

test('Перенос в Epic позволяет записать статус после допуска и учитывает отзыв ревью',async t=>{
  const {api,id,stage,facts,start}=await switchDelivery(t);
  assert.equal((await api.readiness(id,{stage})).readiness,'READY');
  const before=api.locate(id).revision;
  facts.revoked=1;
  assert.equal((await start('revoked')).status,'BLOCKED');
  assert.equal(api.locate(id).revision,before);
  facts.revoked=undefined;
  const written=await start('start');
  assert.equal(written.status,'READY',JSON.stringify(written));
  assert.equal(api.model(id).plan.stages[0].status,'In progress');
});

test('Перенос в Epic сохраняет проверку истории при блокировке плана',async t=>{
  const {api,id,stage,facts}=await switchDelivery(t);
  assert.equal((await api.readiness(id,{stage})).readiness,'READY');
  const revision=api.locate(id).revision;
  const block=()=>api.transition(id,'block',{revision,reason:'Стоп'});
  facts.revoked=1;
  assert.equal((await block()).status,'BLOCKED');
  assert.equal(api.locate(id).revision,revision);
  facts.revoked=undefined;
  const result=await block();
  assert.equal(result.status,'READY',JSON.stringify(result));
});

for (const revoke of ['ревью','разрешения']) {
  test('Перенос в Epic отменяет запись после открытия операции при отзыве '+revoke,async t=>{
    const {api,id,root,facts,start}=await switchDelivery(t);
    const before=api.locate(id).revision;
    const {project}=readBinding(root);
    const opened=()=>localSnapshot(root,project).state.open.late;
    if (revoke==='ревью') {
      facts.onGet=url=>{
        if (url==='/merge_requests/1/approvals' && opened()) facts.revoked=1;
      };
    } else {
      facts.user=()=>{
        if (opened()) facts.allowed=false;
        return 10;
      };
    }
    const result=await start('late');
    assert.equal(result.status,'BLOCKED',JSON.stringify(result));
    if (revoke==='ревью') assert.equal(facts.revoked,1);
    else assert.equal(facts.allowed,false);
    assert.equal(api.locate(id).revision,before);
    assert.equal(opened(),undefined);
  });
}

test('Перенос в Epic не разрешает менять содержание шага',async t=>{
  const {ready}=await switchDelivery(t,text=>text.replaceAll('Остановка','Завершение'));
  assert.equal((await ready(()=>true)).readiness,'BLOCKED');
});

test('Владелец получает проверенный этап и контекст без назначения, actor не удостоверяет личность',async t=>{
  const {api,id,stage,facts,current,change}=await singleHistory(t);
  assert.equal(api.relatedStage(id,stage).step.id,stage);
  const ready=()=>api.readiness(id,{stage});
  const result=await ready();
  assert.equal(result.readiness,'READY',JSON.stringify(result));
  assert.equal(result.owner,10);
  const selection=await api.verifiedNext(id);
  assert.equal(selection.next,stage,JSON.stringify(selection));
  assert.equal(selection.owner,10);
  assert.equal((await api.verifiedNext()).next,stage);
  const {revision,eligibilityDigest}=selection;
  const context=()=>api.verifiedContext(id,stage,{revision,eligibilityDigest});
  assert.equal((await context()).step.id,stage);
  assert.equal((await api.managed.claim({plan:id,stage,actor:'10'})).status,'BLOCKED');
  assert.deepEqual((await api.managed.assignments({plan:id})).assignments,[]);
  facts.user=20;
  assert.equal((await context()).status,'BLOCKED');
  assert.equal((await api.verifiedNext(id,undefined,{actor:'10'})).status,'BLOCKED');
  change(current.replace('owner: 10','owner: 20'));
  assert.equal((await ready()).readiness,'BLOCKED');
  change(current);
  facts.user=10;
  facts.author=20;
  assert.equal((await ready()).readiness,'BLOCKED');
  facts.author=10;
  facts.user='10';
  assert.equal((await ready()).readiness,'UNKNOWN');
  let calls=0;
  facts.user=()=>++calls===1?10:20;
  assert.notEqual((await ready()).readiness,'READY');
});

test('Передача после поставки сверяет автора этапа с владельцем той редакции и проверяет цепочку согласований',async t=>{
  const {api,id,facts,transfer,deliver}=await singleHistory(t);
  const {delivered,evidence}=deliver();
  const ready=text=>api.readiness(id,{stage:'ST-02',evidence:evidence(text)});
  const before=await ready(delivered);
  assert.equal(before.readiness,'READY',JSON.stringify(before));
  const next=transfer(delivered);
  assert.equal((await ready(next)).readiness,'BLOCKED');
  facts.user=20;
  const after=await ready(next);
  assert.equal(after.readiness,'READY',JSON.stringify(after));
  facts.stageAuthor=20;
  assert.equal((await ready(next)).readiness,'BLOCKED');
  facts.stageAuthor=10;
  facts.transferAuthor=20;
  assert.equal((await ready(next)).readiness,'BLOCKED');
  facts.transferAuthor=10;
  facts.revoked=1;
  assert.equal((await ready(next)).readiness,'BLOCKED');
});

test('Даже без поставок новый владелец не может сам себе передать план',async t=>{
  const {api,id,stage,facts,transfer,current}=await singleHistory(t);
  transfer(current);
  facts.user=20;
  const ready=()=>api.readiness(id,{stage});
  const result=await ready();
  assert.equal(result.readiness,'READY',JSON.stringify(result));
  facts.transferAuthor=20;
  assert.equal((await ready()).readiness,'BLOCKED');
  facts.transferAuthor=10;
  facts.author=20;
  assert.equal((await ready()).readiness,'BLOCKED');
});

test('Запись статуса одним владельцем меняет только строку и паспорт разрешённого этапа',async t=>{
  const {api,id,stage,current,facts}=await singleHistory(t);
  const {sections}=api.model(id).plan;
  const input=sections.stages.replace('Pending','In progress');
  const edit={stage,revision:revision(current),section:'17',input};
  assert.equal((await api.write(id,{...edit,assignmentVersion:1})).status,'BLOCKED');
  facts.user=20;
  assert.equal((await api.write(id,edit)).status,'BLOCKED');
  facts.user=10;
  assert.notEqual((await api.write(id,{...edit,input:input.replace('Pending','Review')})).status,'READY');
  assert.equal(api.locate(id).text,current);
  const written=await api.write(id,edit);
  assert.equal(written.status,'READY',JSON.stringify(written));
  const expected=current.replace('Нет | Pending |','Нет | In progress |')
    .replace('ST-01`, Pending.','ST-01`, In progress.');
  assert.equal(api.locate(id).revision,revision(expected));
  assert.deepEqual((await api.managed.assignments({plan:id})).assignments,[]);
});

test('Прямой readiness соблюдает последовательность даже без явной зависимости',async t=>{
  const {api,id}=await singleHistory(t,{separate:true});
  assert.deepEqual(api.model(id).plan.stages[1].dependencies,[]);
  const report=await api.readiness(id,{stage:'ST-02'});
  assert.equal(report.readiness,'BLOCKED',JSON.stringify(report));
  assert.deepEqual(report.reasons,['ORDER']);
});

test('Прямой readiness отказывает при отзыве обязательного ревью поставленного этапа',async t=>{
  const review={stage:'required',plan:'required',independent:true};
  const {api,id,deliver,facts}=await singleHistory(t,{review});
  const {delivered,evidence}=deliver();
  const ready=()=>api.readiness(id,{stage:'ST-02',evidence:evidence(delivered)});
  const accepted=await ready();
  assert.equal(accepted.readiness,'READY',JSON.stringify(accepted));
  facts.revoked=2;
  assert.equal((await ready()).readiness,'BLOCKED');
});

test('Возобновление Blocked требует действующего согласования и подтверждения владельца',async t=>{
  const {api,id,stage,facts}=await singleHistory(t);
  const update=(from,to)=>api.write(id,{stage,revision:api.locate(id).revision,section:'17',
    input:api.model(id).plan.sections.stages.replace(from,to)});
  const blocked=await update('Pending','Blocked');
  assert.equal(blocked.status,'READY',JSON.stringify(blocked));
  assert.equal((await api.readiness(id,{stage})).readiness,'BLOCKED');
  assert.equal((await api.verifiedNext(id)).next,null);
  facts.revoked=1;
  assert.equal((await update('Blocked','In progress')).status,'BLOCKED');
  facts.revoked=undefined;
  facts.user=20;
  assert.equal((await update('Blocked','In progress')).status,'BLOCKED');
  facts.user=10;
  assert.equal(api.locate(id).revision,blocked.localRevision);
  const resumed=await update('Blocked','In progress');
  assert.equal(resumed.status,'READY',JSON.stringify(resumed));
  assert.equal(api.model(id).plan.stages[0].status,'In progress');
});

import {localSnapshot,readBinding} from '../../dist/storage/git-registry.js';

test('Смена SHA цели после открытия операции отменяет запись статуса владельцем',async t=>{
  const {api,id,stage,facts,git,current}=await singleHistory(t);
  const root=git('rev-parse','--show-toplevel');
  const {project}=readBinding(root);
  const operationId='move-target';
  let moved=false;
  facts.user=()=>{
    if (!moved && localSnapshot(root,project).state.open[operationId]) {
      git('update-ref','refs/remotes/origin/next','HEAD^');
      moved=true;
    }
    return 10;
  };
  const input=api.model(id).plan.sections.stages.replace('Pending','In progress');
  const result=await api.write(id,{stage,revision:revision(current),section:'17',input,operationId});
  assert.ok(moved,'Операция должна дойти до повторной проверки владельца после регистрации');
  assert.notEqual(result.status,'READY',JSON.stringify(result));
  assert.equal(api.locate(id).text,current);
});

test('Отзыв согласования принятого плана до записи статуса отменяет правку даже при optional',async t=>{
  const {api,id,stage,facts,current}=await singleHistory(t);
  assert.equal(api.model(id).plan.composition.review.plan,'optional');
  let approvals=0,revoked=false;
  Object.defineProperty(facts,'revoked',{get(){
    approvals++;
    return revoked?1:undefined;
  }});
  facts.user=()=>{
    if (approvals>=2) revoked=true;
    return 10;
  };
  const input=api.model(id).plan.sections.stages.replace('Pending','In progress');
  const result=await api.write(id,{stage,revision:revision(current),section:'17',input});
  assert.ok(revoked,'Согласование отозвано после двух чтений GitLab');
  assert.notEqual(result.status,'READY',JSON.stringify(result));
  assert.equal(api.locate(id).text,current);
});

test('Локальная подмена владельца не даёт заблокировать принятый план',async t=>{
  const {api,id,facts,current,change}=await singleHistory(t);
  facts.user=20;
  change(current.replace('owner: 10','owner: 20'));
  const before=api.locate(id);
  const result=await api.transition(id,'block',{revision:before.revision,reason:'Стоп'});
  assert.notEqual(result.status,'READY');
  assert.equal(api.locate(id).text,before.text);
});

test('После передачи прежняя редакция не даёт владельцу заблокировать план',async t=>{
  const {api,id,current,change,transfer}=await singleHistory(t);
  transfer(current);
  change(current);
  const outcome=await api.transition(id,'block',{revision:revision(current),reason:'Стоп'});
  assert.notEqual(outcome.status,'READY');
  assert.equal(api.locate(id).text,current);
});

test('Синхронизация переносит только согласованное описание через второго родителя',async t=>{
  const {epicPlanHistoryStart}=await import('../../dist/application/enterprise-proof.mjs');
  const {root,git,save}=repo(t);
  const base=save('start');
  const approved=save('report');
  git('switch','-qc','epic',base);
  save('stage');
  git('merge','--no-edit','main');
  const sync=git('rev-parse','HEAD');
  const tip=save('note');
  const visited=[];
  const verify=()=>epicPlanHistoryStart(root,approved,approved,tip,'report',sha=>visited.push(sha));
  assert.equal(verify(),sync);
  assert.deepEqual(visited,[sync]);
  git('switch','-qc','other',sync);
  writeFileSync(join(root,'report'),'changed');
  git('commit','-qam','edit','--amend');
  const wrong=git('rev-parse','HEAD');
  assert.throws(()=>epicPlanHistoryStart(root,approved,approved,wrong,'report',()=>{}));
});

test('Пересборка плана сохраняет запись в эпике и добавление следующего этапа',async t=>{
  const {root,raw}=await singleHistory(t);
  const {gitlabDelivery,rebuild}=await import('planstage');
  const {edit}=await import('../../dist/markdown/entities.mjs');
  const step=(title,file)=>({title,files:[{path:file,added:1,deleted:0}],
    chains:[['IM-01','US-01','FR-01','Нет','CHECK-01']]});
  const update=(text,key,input)=>rebuild(edit({text,slug:'timer'},'ST',key,input).text);
  const base=update(raw,undefined,step('Запуск','timer.js'));
  const epic=update(base,'ST-01',{status:'Review'});
  const target=update(base,undefined,step('Остановка','stop.js'));
  const result=gitlabDelivery.mergePlan(root,{base,epic,target});
  assert.equal(result,update(target,'ST-01',{status:'Review'}));
  assert.throws(()=>gitlabDelivery.mergePlan(root,{base,epic,target:update(base,'ST-01',{status:'Blocked'})}));
  assert.throws(()=>gitlabDelivery.mergePlan(root,{base,epic:epic.replace('<!-- plan:17 ','<!-- plan:17 0'),target}));
});

test('Новая корректировка не получает чужое одобрение перехода и сохраняет его в истории',async t=>{
  const {ready,correct,first,merged,facts}=await switchDelivery(t);
  const next=correct();
  const allow=input=>input.previous===first && input.merged===merged;
  const result=await ready(allow);
  assert.equal(result.readiness,'READY',JSON.stringify(result));
  assert.equal(result.deliveryReview,undefined);
  assert.deepEqual(result.deliveryReviews.map(row=>[row.number,row.planTargetSha]),[[2,next]]);
  facts.revoked=1;
  assert.notEqual((await ready(allow)).readiness,'READY');
});

test('Новый этап расширяет общую проверку без подмены поставленной карточки', async () => {
  const {sameDeliveredStage}=await import('../../dist/application/readiness.mjs');
  function plan({extra=false,criterion='Чтение',body='Прочитать',requirement='FR-01'}={}) {
    const steps=new Map([['ST-01',{checks:['CHECK-01']}]]);
    if (extra) steps.set('ST-02',{checks:['CHECK-01']});
    const links=extra?'ST-01, ST-02':'ST-01';
    const raw='### ST-01\n'+body+(extra?'\n<!-- source:ST-02 -->\n### ST-02\nЗаписать':'');
    const registry='| CHECK-01 | Доступ | '+requirement+' | US-01 | '+links+' | Pending |';
    return {steps,sections:[{title:'18. Этапы',raw}],
      parts:{15:registry+'\n- [ ] CHECK-01: '+criterion}};
  }
  const matches=options=>sameDeliveredStage(plan(),plan(options),'ST-01');
  const extended={extra:true,criterion:'Чтение и запись'};
  assert.equal(matches(extended),true);
  assert.equal(matches({criterion:'Запись'}),false);
  assert.equal(matches({...extended,body:'Удалить'}),false);
  assert.equal(matches({...extended,requirement:'FR-02'}),false);
});

test('Epic без закрывающего коммита допускает следующий этап только после проверенного слияния',async t=>{
  const {id,stage,root,git,write,merge,report,header,merged,provider,facts,path}=await switchDelivery(t);
  const source='codex/stage-timer-ST-01';
  write('client.js','export const a = 1;\n');
  write(report+stage+'.md',header+'- ID шага — ST-01\n- Оценка — +1/−0 = 1. Факт — +1/−0 = 1\n'+
    '- MR плана — [!2]('+project+'/-/merge_requests/2), SHA '+merged+'\n');
  const sha=merge(source,'stageAuthor');
  git('update-ref','refs/remotes/origin/epic',sha);
  const body=readFileSync(join(root,path),'utf8');
  write('test.log','Passed');
  const evidence={records:[{plan:id,stage,source:'gitlab',revision:revision(body),check:'CHECK-01',input:sha,
    log:'test.log',digest:revision('Passed'),author:'Reviewer',limitations:[],result:'passed'}]};
  const api=createPlanStage({root,hooks:{deliveryTransition:()=>true,classify:file=>file.startsWith('docs/')?'Описание':null},
    provider:createGitlabProvider({project,get:provider.get,currentUser:provider.currentUser,mergeCompletesStage:true})});
  facts.targets={3:'epic'};
  const child=await provider.get('/merge_requests/3');
  facts.children=[child];
  const ready=()=>api.readiness(id,{stage:'ST-02',evidence});
  const result=await ready();
  assert.equal(result.readiness,'READY',JSON.stringify(result));
  const next=await api.verifiedNext(id,evidence);
  assert.equal(next.next,'ST-02',JSON.stringify(next));
  assert.equal((await api.readiness(id,{stage,evidence})).readiness,'BLOCKED');
  assert.equal(git('rev-parse','HEAD'),sha);
  assert.equal(readFileSync(join(root,path),'utf8'),body);
  const legacy=createPlanStage({root,provider,hooks:{deliveryTransition:()=>true}});
  assert.notEqual((await legacy.readiness(id,{stage:'ST-02',evidence})).readiness,'READY');
  facts.reviewers[3]=10;
  assert.notEqual((await ready()).readiness,'READY');
  facts.reviewers[3]=12;
  facts.revoked=3;
  assert.notEqual((await ready()).readiness,'READY');
  facts.revoked=undefined;
  for (const children of [[],[child,child],[{...child,target_branch:'next'}],[{...child,state:'opened'}]]) {
    facts.children=children;
    assert.notEqual((await ready()).readiness,'READY');
  }
});
