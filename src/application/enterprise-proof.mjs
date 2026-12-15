import { git, resolveCommit } from '../git/snapshot.mjs';
import { requireEvidence as check } from '../providers/gitlab.mjs';
import { historicalPlan } from '../markdown/directory.js';
import { folder } from '../markdown/render.js';
import { markdown } from '../markdown/parser.mjs';
import { revision } from '../markdown/entities.mjs';
import { fieldsOf } from '../validation/documents.mjs';
import { agreement, firstApproval, matchesTransition, ownerTransfer } from '../validation/snapshot.mjs';
import { amounts, inspectPlan } from '../validation/plan.mjs';
import { isDeepStrictEqual as equal } from 'node:util';
import { read } from '../storage/transactions.mjs';

const run = (root, ...args) => git(root, args, {}, {strict:true}).toString().trimEnd();
const full = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
function known(root, sha) {
  if (!full(sha) || resolveCommit(root,sha) !== sha) throw Error('Нет границы истории MR.');
}
function ancestor(root, sha, tip) {
  known(root,sha);
  try {
    run(root,'merge-base','--is-ancestor',sha,tip);
  } catch (error) {
    check(error.status !== 1, 'Нарушена последовательность поставки.');
    throw error;
  }
}
function firstParent(root, sha, tip) {
  ancestor(root,sha,tip);
  const first = run(root,'rev-list','--first-parent','--parents',sha+'..'+tip);
  check(sha === tip || first.split('\n').at(-1)?.split(' ')[1] === sha,
    'Результат MR отсутствует в истории первых родителей цели.');
}
function previous(root, sha) {
  const [, parent, ...others] = run(root,'rev-list','-1','--parents',sha).split(' ');
  return { parent, others };
}

// При fast-forward порядок проверяется до всей серии, даже если коммит зависимости
// достижим из родителя последнего коммита этой серии.
export function inclusion(root, source, tip, path, required) {
  const { mergedSha, headSha, merge, squash, start, baseSha } = source;
  for (const sha of [mergedSha,headSha,start,baseSha,tip]) known(root,sha);
  firstParent(root,mergedSha,tip);
  check(run(root,'merge-base','--all',start,headSha) === baseSha, 'Другая база MR.');
  const {parent,others} = previous(root,mergedSha);
  let before;
  if (merge && merge !== headSha && merge !== squash) {
    check(mergedSha === merge && others.length === 1 && others[0] === (squash ?? headSha),
      'Другая исходная ветка слияния.');
    before = parent;
    ancestor(root,start,before);
  } else if (squash) {
    check(mergedSha === squash && !others.length,'Другой результат squash.');
    before = parent;
    ancestor(root,start,before);
  } else {
    check(mergedSha === headSha && baseSha === start,'Неверный диапазон fast-forward.');
    firstParent(root,start,headSha);
    before = start;
  }
  for (const sha of required) ancestor(root,sha,before);
  const file = sha => run(root,'ls-tree','-z',sha,'--',':(literal)'+path);
  const result = file(mergedSha);
  check(/^100(?:644|755) blob /.test(result) && result === file(headSha) && result !== file(before),
    'Описание не внесено этим MR.');
  return before;
}

export function commitOrder(root, sha, tip, required) {
  known(root,tip);
  ancestor(root,sha,tip);
  const {parent,others} = previous(root,sha);
  check(parent && !others.length,'Поставка должна быть обычным коммитом.');
  for (const dep of required) ancestor(root,dep,parent);
  return parent;
}


export const activePath = path => path.replace(/\/(verifying|completed)\//, '/active/');
const blob = (root, sha, path) => git(root,['cat-file','blob',sha+':'+path]).toString();
function document(root, sha, path) {
  const alternate = path.replace('/active/','/verifying/');
  const location = run(root,'ls-tree','-z',sha,'--',':(literal)'+path) ? path : alternate;
  return historicalPlan(root,location,sha,blob(root,sha,location));
}
function metadata(root, sha, path, id) {
  const errors = [];
  const header = markdown(blob(root,sha,path)).find(section => section.title === 'Паспорт');
  const data = fieldsOf(header?.body ?? '',errors);
  check(!errors.length && data.get('ID плана') === id, 'Другой план в описании MR.');
  return data;
}
function changed(root, from, to, paths) {
  const list = run(root,'log','--first-parent','--format=%H',from+'..'+to,'--',...paths.map(p=>':(literal)'+p));
  return list ? list.split('\n') : [];
}

export function approvalHistory(storage, plan, info, capture, dir, until) {
  const {root} = storage;
  const {planText, sources:[source]} = capture;
  const targetSha=until ?? capture.targetSha;
  const planTargetSha=until ?? capture.planTargetSha;
  const path = activePath(plan.path);
  const report = dir+'mr/plan.md';
  const base = inclusion(root,source,planTargetSha,report,[]);
  const approved = source.mergedSha;
  ancestor(root,approved,targetSha);
  check(planText === document(root,approved,path) && planText === document(root,source.headSha,path),
    'Другая редакция слитого плана.');
  const fields = metadata(root,approved,report,plan.id);
  const operation = fields.get('Операция');
  check(['создание','корректировка','первое согласование'].includes(operation),'Не подтверждено согласование плана.');
  const input = {id:plan.id,scope:plan.scope,path,base};
  const transition = structuredClone(storage.hooks?.transition?.(input));
  if (transition) {
    check(transition.id === plan.id && transition.scope === plan.scope &&
      /^[a-f0-9]{64}$/.test(transition.sourceRevision) && /^[a-f0-9]{64}$/.test(transition.revision) &&
      transition.firstApproval === (operation === 'первое согласование') &&
      matchesTransition(storage,transition,base,path,document(root,base,path)),
      'Подмена записи перехода.');
  }
  if (operation === 'первое согласование') {
    const original = document(root,base,path);
    const old = {id:plan.id,path,owner:storage.owners.get(plan.scope),text:original};
    check(firstApproval(storage,old,base) && fields.get('MR плана') === 'Ожидается после открытия',
      'Не подтверждено первое согласование.');
    for(const sha of run(root,'log','--first-parent','--format=%H',base,'--',':(literal)'+report).split('\n').filter(Boolean))
      check(metadata(root,sha,report,plan.id).get('Операция') === 'lifecycle','Повтор первого согласования.');
  }
  if (operation === 'создание')
    check(!run(root,'ls-tree','-z',base,'--',':(literal)'+path),'План уже существовал в базе создания.');
  const agreed = agreement(info.sections,true);
  function inspect(body) {
    const snapshot = inspectPlan({plan:body,mode:'draft',checkContracts:true},storage);
    check(snapshot.planId === plan.id && !snapshot.errors.length &&
      equal(snapshot.strategy,info.strategy) && equal(agreement(snapshot.sections,true),agreed),
      'Согласованная часть плана отличается.');
    return snapshot;
  }
  const approvedInfo=inspect(planText);
  check(approvedInfo.status === 'active','Согласованный план неактивен.');
  if (info.ownership) {
    check(!transition && operation!=='первое согласование','Перенос не подтверждает владельца плана.');
    const positive=n=>Number.isSafeInteger(n) && n>0;
    if (!positive(source.author) || !Array.isArray(source.approvers) || !source.approvers.every(positive))
      throw Error('Нет сведений об авторе и ревью MR.');
    check(source.approvers.some(id=>id!==source.author),'Нет независимого ревью плана.');
    let owner=approvedInfo.ownership.owner;
    if (operation==='корректировка') {
      const before=document(root,base,path);
      const old=inspectPlan({plan:before,mode:'draft'},storage);
      check(old.planId===plan.id && !old.errors.length && old.ownership,
        'В базе корректировки нет прежнего владельца.');
      owner=old.ownership.owner;
      if (owner!==approvedInfo.ownership.owner)
        check(ownerTransfer(before,planText,storage.format),'Смена владельца требует отдельного MR.');
    }
    check(source.author===owner,'Автор MR плана не совпадает с владельцем.');
  }
  const verifying = path.replace('/active/','/verifying/');
  for (const tip of new Set([planTargetSha,targetSha])) {
    for(const sha of changed(root,approved,tip,[report]))
      check(metadata(root,sha,report,plan.id).get('Операция') === 'lifecycle','Устаревшая редакция плана.');
    for(const sha of changed(root,approved,tip,[path,folder(path),verifying,folder(verifying)]))
      inspect(document(root,sha,path));
  }
  const prior = inspect(document(root,targetSha,path));
  const targetPlan = targetSha === planTargetSha ? prior : inspect(document(root,planTargetSha,path));
  return {prior,targetPlan,transition,base,operation,approvedInfo,link:fields.get('MR плана'),
    verifyTransition:()=>equal(transition,storage.hooks?.transition?.(input))};
}

export function stageHistory(root, plan, step, dir, source, tip, head, required, approval, project) {
  const path = dir+'mr/'+step.id+'.md';
  const before = inclusion(root,source,tip,path,required);
  const data = metadata(root,source.mergedSha,path,plan.id);
  const [,fact] = amounts(data.get('Оценка') ?? '');
  const body = blob(root,source.mergedSha,path);
  check(data.get('ID шага') === step.id && !changed(root,source.mergedSha,tip,[path]).length &&
    (!head || body === blob(root,head,path)) && body === read(root,path), 'Подмена описания зависимости.');
  check(fact && equal(fact,step.fact),'Размер зависимости не совпадает с MR.');
  const link = data.get('MR плана');
  check(link === '[!'+approval.iid+']('+project+'/-/merge_requests/'+approval.iid+'), SHA '+approval.sha,'Другая редакция MR плана.');
  return before;
}

export function historicalApproval(root, plan, capture, dir, before) {
  const {planTargetSha,planText,sources:[source]} = capture;
  const report = dir+'mr/plan.md';
  inclusion(root,source,planTargetSha,report,[]);
  ancestor(root,source.mergedSha,before);
  const fields=metadata(root,source.mergedSha,report,plan.id);
  const operation=fields.get('Операция');
  const path = activePath(plan.path);
  check(document(root,source.mergedSha,path) === planText && document(root,source.headSha,path) === planText &&
    ['создание','корректировка'].includes(operation),'Не подтверждено прежнее согласование.');
  return planText;
}
