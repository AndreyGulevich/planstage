import { convert as migrateHeader } from './delivery-map.mjs';
import { readSelector } from '../core/diagnostics.js';
import { readBinding } from '../storage/git-registry.js';
import { currentPlan } from '../markdown/directory.js';
import { isDeepStrictEqual as equal } from 'node:util';
import { posix } from 'node:path';
import { git, requireRoot, resolveCommit, resolveBranch } from '../git/snapshot.mjs';
import { activePath, approvalHistory, deliveryTransition, commitOrder, historicalApproval, stageHistory } from './enterprise-proof.mjs';
import { amounts, confirmed, inspectPlan } from '../validation/plan.mjs';
import { measureChanges } from '../git/size.mjs';
import { witness } from '../providers/manual.js';
import {
  contractProject,
  inspectContractLinks,
  verifyDeliveryContracts,
} from '../validation/contracts.mjs';
import { Blocked, pendingReview, recordReview, requireEvidence as check } from '../providers/gitlab.mjs';
import { read } from '../storage/transactions.mjs';
import { markdown, rows } from '../markdown/parser.mjs';
import { revision } from '../markdown/entities.mjs';
import { agreement } from '../validation/snapshot.mjs';
import { card } from './views.mjs';
import { checkOwner } from './owner.mjs';
import { admit } from '../core/admission.js';

export function reference(text, stage, source, project) {
  const iid = Number(text.match(/!(\d+)\b/)?.[1]);
  const sha = text.match(/\b[a-f0-9]{40}\b/)?.[0];
  for (const [, url, num] of text.matchAll(/(https?:\/\/[^\s)]+)\/-\/merge_requests\/(\d+)/g))
    check(url === project && Number(num) === iid, 'Ссылка ведёт на другой MR.');
  if (!iid || !sha) throw Error('Нет номера MR или SHA.');
  return { iid, sha, stage, source };
}
function dependencies(info, step, found = new Set()) {
  for (const id of step.deps) {
    if (found.has(id)) continue;
    const dep = info.steps.get(id);
    check(dep?.status === (info.strategy.delivery === 'commit' ? 'Committed' : 'Merged'),
      'Нет записи о поставке зависимости ' + id + '.');
    found.add(id);
    dependencies(info, dep, found);
  }
  return found;
}
const text = (root, ...args) => git(root, args, {}, { strict: true }).toString().trimEnd();
function checkout(root, base, path) {
  requireRoot(root, true);
  const head = resolveCommit(root, 'HEAD'),
    baseSha = resolveCommit(root, base);
  check(!text(root, 'ls-files', '-u', '-z'), 'В checkout есть неразрешённые конфликты.');
  return {
    baseSha,
    head,
    project: contractProject(root),
    branch: text(root, 'rev-parse', '--abbrev-ref', 'HEAD'),
    mergeBase: text(root, 'merge-base', '--all', baseSha, head),
    revision: revision(currentPlan(root, path)),
  };
}
function mockups(root, dir, plan, info, stage, ref, { baseSha, head, project }) {
  const prefix = dir + 'mockups/';
  const tree = (sha) => text(root, 'ls-tree', '-rz', sha, '--', ':(literal)' + prefix);
  const accepted = tree(ref);
  check(
    tree(baseSha) === accepted && tree(head) === accepted,
    'Макеты изменились после согласования.',
  );
  const files = new Set(
    accepted
      .split('\0')
      .filter((line) => /^100(?:644|755) blob /.test(line))
      .map((line) => line.split('\t')[1]),
  );
  const report = read(root, dir + 'mr/' + stage + '.md') ?? '';
  const raw = project + '/-/raw/' + ref + '/';
  for (const section of markdown(report)) {
    for (const image of section.images)
      if (image.includes('/mockups/'))
        check(
          image.startsWith(raw) && files.has(image.slice(raw.length)),
          'Неверный адрес макета.',
        );
  }
  for (const section of info.sections)
    for (const image of section.images)
      if (image.includes('/mockups/'))
        check(
          files.has(posix.join(posix.dirname(plan.path), image)),
          'Макет отсутствует в слитом плане.',
        );
  check(
    !text(root, 'status', '--porcelain', '--untracked-files=all', '--', ':(literal)' + prefix.slice(0,-1)),
    'Локальные макеты изменены.',
  );
}

export function stageHeader(info,id) {
  return card(info.parts[18],id).split('#### 18.2.')[0].replace(/^- Проверенная редакция — .*$/gm,'');
}
// Только кандидаты для штатной проверки поставки. Не меняем документ и его revision.
export async function discoverEpicStages(storage,plan,info,provider) {
  const {epic,delivery}=info.strategy;
  if (!epic || delivery!=='mr' || !info.ownership || provider?.type!=='gitlab' ||
      provider.mergeCompletesStage!==true || info.errors.length) return;
  const dir=storage.owners.get(plan.scope).assets+'/'+plan.slug+'/mr/';
  const tip=resolveBranch(storage.root,'refs/remotes/origin/'+epic);
  const files=new Set(text(storage.root,'ls-tree','-rz','--name-only',tip,'--',':(literal)'+dir).split('\0'));
  for (const [id,step] of info.steps) {
    const path=dir+id+'.md';
    if (!files.has(path)) continue;
    if (!['Pending','In progress','InProgress','Review'].includes(step.status)) continue;
    const source=storage.stage.replaceAll('{slug}',plan.slug).replaceAll('{stage}',id);
    const matches=await provider.get('/merge_requests',{
      scope:'all',state:'merged',source_branch:source,target_branch:epic,per_page:2,
    });
    check(Array.isArray(matches) && matches.length<=1,'Нужна однозначная поставка '+id+'.');
    if (!matches.length) continue;
    const mr=matches[0];
    const sha=mr.merge_commit_sha??mr.squash_commit_sha??mr.sha;
    check(mr.state==='merged' && mr.source_branch===source && mr.target_branch===epic &&
      Number.isSafeInteger(mr.iid) && mr.iid>0 && typeof sha==='string' && /^[a-f0-9]{40}$/.test(sha),'Другой MR этапа.');
    const passport=markdown(text(storage.root,'show',sha+':'+path)).find(s=>s.title==='Паспорт');
    const [,fact]=amounts(passport?.body.split('\n').find(line=>line.startsWith('- Оценка — '))??'');
    check(fact,'Нет измерения в паспорте '+id+'.');
    info.steps.set(id,{...step,status:'Merged',mr:'!'+mr.iid,fact,
      discovered:{iid:mr.iid,sha,stage:id,source}});
  }
}

function stageReference(info, id, source, project) {
  const step = info.steps.get(id);
  if (step.discovered) return step.discovered;
  const header = stageHeader(info,id);
  check(confirmed(info,id),'Не подтверждена карточка этапа '+id);
  if (info.strategy.delivery === 'commit') {
    const sha = step.mr?.replace(/^`([a-f0-9]+)`$/, '$1');
    check(/^[a-f0-9]{40}$/.test(sha) && header.includes(sha),'Нет SHA коммита этапа.');
    return {sha,stage:id};
  }
  check(header.match(/\b[a-f0-9]{40}\b/g)?.length === 1,'Неоднозначный SHA слияния.');
  const item = reference(header,id,source,project);
  check(step.mr?.match(/!(\d+)/)?.[1] === String(item.iid),'Разные MR зависимости.');
  return item;
}

function logs(root, input, plan, step, sha) {
  const records = (typeof input === 'string' ? JSON.parse(read(root,input)) : input)?.records ?? [];
  const source = step.status === 'Committed' ? 'commit' : 'gitlab';
  check(step.checks?.length,'Нет обязательных CHECK этапа.');
  return step.checks.map(checkId => {
    const entries = records.filter(r=>r?.plan === plan.id && r.revision === plan.revision &&
      r.stage === step.id && r.check === checkId && r.source === source);
    check(entries.length === 1 && entries[0].input === sha && witness(root,entries[0]),
      'Нет однозначного подтверждения '+checkId);
    return {stage:step.id,check:checkId,sha,digest:entries[0].digest};
  });
}

// Для поставленного этапа восстанавливаем согласование, предшествовавшее
// поставке. Каждую ссылку берём из слитой корректировки и проверяем отдельно.
function previousApproval(snapshot, id, ref, project) {
  const {approvedInfo,operation,link}=snapshot;
  if (operation!=='корректировка' ||
      (id && !['Committed','Merged'].includes(approvedInfo.steps.get(id)?.status))) return;
  const previous=reference(approvedInfo.planning,'plan',ref.source,project);
  check(link==='[!'+previous.iid+']('+project+'/-/merge_requests/'+previous.iid+'), SHA '+previous.sha,
    'Другая ссылка на предыдущее согласование.');
  return previous;
}

function stageAgreement(info,id) {
  const step=info.steps.get(id);
  check(step?.checks?.length,'Нет проверок прежнего этапа.');
  const section=info.sections.find(s=>s.title.startsWith('18. '));
  const body=card(agreement([section],true)[0],id);
  check(body,'Нет согласованной карточки этапа.');
  const {title,deps,added,deleted,total,checks}=step;
  const registry=rows(info.parts[15]).filter(([key])=>checks.includes(key)).map(row=>row.slice(0,-1));
  const criteria=[...info.parts[15].matchAll(/^- \[[ xX]\] (CHECK-\d+):[ \t]*(.*)$/gm)]
    .filter(([,key])=>checks.includes(key)).map(([,key,value])=>[key,value]);
  return {title,deps,added,deleted,total,checks,body,registry,criteria};
}

export function sameDeliveredStage(old,info,id) {
  function scope(plan) {
    const {body,registry,criteria,...step}=stageAgreement(plan,id);
    // Парсер относит метку следующей карточки к концу предыдущей.
    const content=body.replace(/\s*<!-- source:ST-\d+(?:\.\d+)* -->\s*$/,'').trim();
    return {step:{...step,content},registry,criteria};
  }
  const before=scope(old), after=scope(info);
  if (equal(before,after)) return true;
  if (!equal(before.step,after.step) || before.registry.length!==after.registry.length ||
      before.criteria.length!==after.criteria.length) return false;
  const extended=new Set();
  for (const [i,row] of before.registry.entries()) {
    const current=after.registry[i];
    if (equal(row,current)) continue;
    if (row.length!==5 || current.length!==5 || !equal(row.slice(0,4),current.slice(0,4))) return false;
    const previous=row[4].split(/,\s*/), linked=current[4].split(/,\s*/);
    if (!previous.includes(id) || !linked.includes(id)) return false;
    if (linked.some(other=>!old.steps.has(other) && info.steps.get(other)?.checks.includes(row[0])))
      extended.add(row[0]);
  }
  // Менять общее условие можно лишь при добавлении нового этапа к этой проверке.
  // Результаты испытаний по-прежнему проверяются по актуальной редакции.
  return before.criteria.every(([key,value],i)=>after.criteria[i][0]===key &&
    (after.criteria[i][1]===value || extended.has(key)));
}

// Общая проверка цепочки согласований для допуска и записи. Подтверждение
// перечитывает все редакции после остальных асинхронных проверок.
async function planHistory(storage,plan,info,dir,project,ref,capture,first) {
  const {root}=storage, {strategy}=info;
  const {target}=strategy;
  const {targetSha,planTargetSha,projectId}=first;
  const current=approvalHistory(storage,plan,info,first,dir,undefined,true);
  const verifyTransitions=[current.verifyTransition];
  const revisions=new Map();
  const inherited=new Map();
  async function earlier(approval,snapshot,saved=false) {
    const historical = await capture([approval]);
    check(historical.targetSha === targetSha && historical.projectId === projectId &&
      historical.planTargetSha === planTargetSha,'Изменилась цель прежней редакции.');
    const source=historical.sources?.[0];
    if (!source?.approvers?.length || source.mergedSha!==approval.sha ||
        source.stage!=='plan' || source.target!==target || source.source!==ref.source || source.pipeline?.status!=='success' ||
        source.pipeline.sha!==source.headSha || !source.pipeline.id) throw Error();
    if (saved) historicalApproval(root,plan,historical,dir,snapshot.base);
    let old;
    try {
      // Проверенный снимок до миграции приводим к v2 только в памяти.
      const text = saved ? migrateHeader(historical.planText,storage.profile.id,strategy) : historical.planText;
      old=inspectPlan({plan:text,mode:'draft'},storage);
    }
    catch { throw new Blocked('Не подтверждён формат прежнего согласования.'); }
    check(old.planId === plan.id && !old.errors.length && old.status==='active' &&
      !!old.ownership===!!info.ownership,
      'Не подтверждена прежняя редакция.');
    const prior=saved?undefined:approvalHistory(storage,plan,old,historical,dir,snapshot.base,true);
    if (prior) verifyTransitions.push(prior.verifyTransition);
    if (!saved && (!equal(old.strategy,snapshot.approvedInfo.strategy) || snapshot.needsReview)) {
      const {input,verify}=deliveryTransition(storage,plan,dir,prior,snapshot);
      verifyTransitions.push(verify);
      if (snapshot.needsReview) inherited.set(snapshot.source.mr,{verify,data:{...input,project,projectId,planTargetSha,
        number:Number(snapshot.source.mr.split('/').at(-1)),author:snapshot.source.author,
        previousNumber:approval.iid,previousHead:source.headSha,reviewer:source.approvers.find(id=>id!==source.author)}});
    }
    return {old,prior,historical,approval};
  }
  // Полномочия автора каждой корректировки восстанавливаем до создания,
  // даже когда в плане ещё нет ни одной поставленной зависимости.
  if (info.ownership) {
    let snapshot=current;
    while (snapshot.operation==='корректировка') {
      const approval=previousApproval(snapshot,undefined,ref,project);
      check(approval.sha!==ref.sha && !revisions.has(approval.sha),'Повтор согласования плана.');
      const entry=await earlier(approval,snapshot);
      revisions.set(approval.sha,entry);
      snapshot=entry.prior;
    }
  }
  async function confirm(history) {
    for (const {historical,approval} of revisions.values()) {
      if (!equal(historical,await capture([approval]))) throw Error();
      history.push({id:'plan',source:historical.sources[0],revision:revision(historical.planText)});
    }
    if (!equal(first,await capture())) throw Error();
  }
  return {current,verifyTransitions,revisions,earlier,inherited,confirm};
}

export async function capturePlanReview(env,id,request,guards) {
  const doc=env.api.locate(id);
  const storage=env.storage.forDocument?.(doc.text)??env.storage;
  const info=inspectPlan({plan:doc.text,mode:'draft',checkContracts:true},storage);
  const project=contractProject(storage.root);
  const ref=reference(info.planning,'plan',storage.branch.replaceAll('{slug}',doc.slug),project);
  check(info.ownership && !info.errors.length && project===env.provider.project &&
    equal(request.refs,[ref]) && equal(request.strategy,info.strategy) &&
    request.planPath===activePath(doc.path),'Изменилось согласование плана.');
  const dir=storage.owners.get(doc.scope).assets+'/'+doc.slug+'/';
  const capture=(refs=[ref])=>env.provider.capture({...structuredClone(request),refs,comparePlanHead:true,
    [pendingReview]:true});
  const data=await capture();
  const {current,verifyTransitions,inherited,confirm}=await planHistory(storage,doc,info,dir,project,ref,capture,data);
  const history=[];
  await confirm(history);
  storage.checkRules();
  guards.push(...verifyTransitions);
  return {data,history,review:current.needsReview ? inherited.get(current.source.mr)?.data : undefined};
}

// Одни и те же ограничения действуют при запуске, зачёте поставки и приёмке.
export async function verifyEnterprise(storage, plan, info, provider, options, guards=[]) {
  const {root} = storage;
  const {stage,delivered,final,evidence} = options;
  const {strategy} = info;
  const parsed = storage.parse(plan.text);
  check(parsed.plan?.id === plan.id && !parsed.diagnostics.length,'Нарушена структура плана.');
  const {deliveryPolicy:{target,stageTarget}} = storage.policy(parsed.plan);
  const project = contractProject(root);
  requireRoot(root,true);
  if (!project || provider?.type !== 'gitlab' || !provider.capture) throw Error();
  check(project === provider.project,'Другой проект origin.');
  if (text(root,'rev-parse','--is-shallow-repository') !== 'false') throw Error();
  const commit = strategy.delivery === 'commit';
  const base = (commit ? 'refs/heads/' : 'refs/remotes/origin/') + stageTarget;
  for (const supplied of [options.targetBranch,options['target-branch']])
    check(supplied === undefined || supplied === stageTarget,'Другая ветка этапов.');
  if (options.base !== undefined)
    check(options.base === base || options.base === (commit ? stageTarget : 'origin/'+stageTarget),
      'Другая база этапа.');
  const local = () => {
    const baseSha = resolveBranch(root,base);
    return delivered ? {baseSha,project:contractProject(root)} : checkout(root,base,plan.path);
  };
  const initial = local();
  const {baseSha,head} = initial;
  if (!delivered) check(initial.mergeBase === baseSha,'Ветка работы не включает базу этапа.');
  const name = template => template.replaceAll('{slug}',plan.slug);
  const ref = reference(info.planning,'plan',name(storage.branch),project);
  // Для серии сохраняем сверку согласованного MR плана и всей истории его редакций.
  // Доказательства этапов поступают из отдельной проверки серии.
  const series = delivered && final && options.seriesOnly === true;
  const deps = series ? new Set() : dependencies(info,info.steps.get(stage));
  if (info.ownership && !delivered) {
    const {composition,stageFiles}=parsed.plan;
    const stages=parsed.plan.stages.map(s=>info.steps.get(s.id)?.discovered?{...s,status:'Merged'}:s);
    const verdict=admit({plan:plan.id,stage,actor:String(info.ownership.owner),
      basis:{...composition.execution,actors:composition.actors,stages},files:stageFiles[stage]??[]},
      {state:{assignments:[]}});
    if (verdict.status==='UNKNOWN') throw Error();
    check(verdict.status==='READY',verdict.reasons[0]);
    // В последовательном плане все предыдущие поставки обязательны,
    // даже если явного ребра в графе нет.
    if (composition.execution.mode==='sequential') for (const step of stages) {
      if (step.id===stage) break;
      if (step.status==='Merged') deps.add(step.id);
    }
  }
  if (delivered && !series) deps.add(stage);
  const reviewStages=info.ownership && (parsed.plan.composition.review.stage==='required' ||
    [...deps].some(id=>info.steps.get(id)?.discovered));
  const items = new Map();
  const unique = new Set([ref.sha]);
  for (const id of deps) {
    const item = stageReference(info,id,name(storage.stage).replaceAll('{stage}',id),project);
    check(!unique.has(item.sha),'Повтор свидетельства поставки.');
    unique.add(item.sha);
    items.set(id,item);
  }
  const refs = [ref,...(commit ? [] : items.values())];
  check(new Set(refs.map(r=>r.iid)).size === refs.length,'Повтор MR.');
  const rows = inspectContractLinks(root,info.contracts,{ref:baseSha});
  const planPath = activePath(plan.path);
  const capture = (requests=refs) => provider.capture({
    ...(info.ownership && strategy.epic && storage.hooks?.deliveryTransition && {[pendingReview]:true}),
    target:stageTarget, strategy, final, refs:requests, planPath,...(reviewStages && {reviewStages}),
    removals:rows.map(r=>r.iid).filter(Boolean),
  });
  const first = await capture();
  const {targetSha,planTargetSha,projectId,sources} = first;
  if (!projectId || !sources?.[0]?.approvers?.length || sources.length !== refs.length ||
      sources.some((s,i)=>s.mergedSha !== refs[i].sha || s.stage !== refs[i].stage ||
        s.target !== (i ? stageTarget : target) || s.source !== refs[i].source ||
        s.pipeline?.sha !== s.headSha || s.pipeline?.status !== 'success' || !s.pipeline.id)) throw Error();
  check(baseSha === targetSha,'База шага расходится с целью GitLab.');
  const dir = storage.owners.get(plan.scope).assets+'/'+plan.slug+'/';
  const {current,verifyTransitions,revisions,earlier,inherited,confirm}=
    await planHistory(storage,plan,info,dir,project,ref,capture,first);
  const {prior,targetPlan,transition}=current;
  check(prior.contracts.every(row=>info.contracts.some(item=>equal(item,row))),
    'Изменена ссылка на принятый контракт.');
  if (!delivered) for (const snapshot of [targetPlan,prior]) {
    const status = snapshot.steps.get(stage)?.status;
    check(snapshot.status === 'active' && (status === info.steps.get(stage).status || status === 'Pending'),
      'Шаг недоступен в цели.');
  }
  verifyDeliveryContracts(root,rows,baseSha,first.deletions);
  const history = [], measurements = [], mockupRefs = new Map();
  const verifyLogs = () => [...items].flatMap(([id,item])=>logs(root,evidence,plan,info.steps.get(id),item.sha));
  const checks = verifyLogs();
  for (const [id,item] of items) {
    const step = info.steps.get(id);
    if (['Merged','Committed'].includes(prior.steps.get(id)?.status))
      check(card(prior.parts[18],id) === card(info.parts[18],id),'Подмена истории зависимости.');
    let approval = ref;
    let snapshot=current;
    const visited=new Set([ref.sha]);
    const source = sources.find(s=>s.stage === id);
    // The immutable stage passport names the approval in force at delivery.
    // Later edits of other stages must not become prerequisites retroactively.
    let origin;
    if (!commit && info.ownership && strategy.epic && revisions.size) {
      const passport=markdown(text(root,'show',source.mergedSha+':'+dir+'mr/'+id+'.md'))
        .find(section=>section.title==='Паспорт');
      const link=passport?.body.split('\n').find(line=>line.startsWith('- MR плана — '));
      const referenceAtMerge=reference(link??'','plan',ref.source,project);
      origin=revisions.get(referenceAtMerge.sha);
      if (origin) {
        check(origin.approval.iid===referenceAtMerge.iid &&
          sameDeliveredStage(origin.old,info,id),
          'Изменены границы уже слитого этапа.');
        approval=origin.approval;
        snapshot=origin.prior;
        if (delivered) {
          const images=sha=>text(root,'ls-tree','-z',sha,'--',':(literal)'+dir+'mockups');
          check(images(approval.sha)===images(ref.sha),'Макеты изменились после согласования.');
          mockupRefs.set(id,approval.sha);
        }
        history.push({id,source:origin.historical.sources[0],revision:revision(origin.historical.planText)});
      }
    }
    while (!origin) {
      const saved=snapshot.transition?.history?.[id];
      if (saved) check(saved.stageSha===item.sha && equal(saved.dependencies,step.deps),'Другая история этапа.');
      const previous=saved ? {...ref,sha:saved.sha,iid:saved.iid} : previousApproval(snapshot,id,ref,project);
      if (!previous) break;
      approval=previous;
      check(!visited.has(approval.sha),'Повтор согласования плана.');
      visited.add(approval.sha);
      const {old,historical,prior}=revisions.get(approval.sha)??await earlier(approval,snapshot,saved);
      check(equal(stageAgreement(old,id),stageAgreement(info,id)),
        'Не подтверждена прежняя редакция.');
      if (!info.ownership && !equal(historical,await capture([approval]))) throw Error();
      history.push({id,source:historical.sources[0],revision:revision(historical.planText)});
      if (saved) break;
      // До следующей корректировки действовало прежнее согласование.
      snapshot=prior;
    }
    const required = [approval.sha,...step.deps.map(dep=>items.get(dep).sha)];
    if (info.ownership) {
      if (!Number.isSafeInteger(source?.author) || source.author<1) throw Error();
      check(source.author===snapshot.approvedInfo.ownership.owner,'Автор MR этапа не совпадает с владельцем той редакции.');
      if (reviewStages) {
        if (!Array.isArray(source.approvers) || !source.approvers.every(n=>Number.isSafeInteger(n) && n>0)) throw Error();
        check(source.approvers.some(id=>id!==source.author),'Нет независимого ревью этапа.');
      }
    }
    const before = commit ? commitOrder(root,item.sha,targetSha,required)
      : stageHistory(root,plan,step,dir,source,targetSha,head,required,approval,project);
    const range = commit ? {base:before,head:item.sha} : {base:source.baseSha,head:source.headSha};
    const measurement = measureChanges({cwd:root,...range},{
      analyzer:'git',warning:Math.min(storage.size.limit ?? 400,350),...storage.size,
    });
    const {added,deleted,total,status} = measurement;
    check(status !== 'fail' && equal([added,deleted,total],step.fact),
      'Фактический объём поставки не совпадает с карточкой этапа.');
    measurements.push({stage:id,...range,added,deleted,total});
  }
  for (const id of series ? options.stages : [stage])
    mockups(root,dir,plan,info,id,mockupRefs.get(id)??ref.sha,delivered?{...initial,head:baseSha}:initial);
  await confirm(history);
  storage.checkRules();
  if (!verifyTransitions.every(verify=>verify()) || !equal(initial,local()) || !equal(checks,verifyLogs()) ||
      (!delivered && initial.revision !== plan.revision)) throw Error();
  guards.push(...verifyTransitions);
  return {project,projectId,target,stageTarget,targetSha,planTargetSha,baseSha,sources,
    ...(inherited.has(sources[0].mr) && {deliveryReview:recordReview(inherited.get(sources[0].mr))}),
    ...(inherited.size && {deliveryReviews:[...inherited.values()].map(recordReview)}),
    approvedRevision:revision(first.planText),deletions:first.deletions,checks,history,measurements,
    ...(transition && {transitionRevision:transition.revision,sourceRevision:transition.sourceRevision})};
}

export async function readiness(storage, plan, options, provider, resume=false) {
  const {stage} = options;
  if (!stage || !plan.feature) throw Error('Укажите план функции и --stage ST-ID.');
  const info = inspectPlan({plan:plan.text,mode:'draft',checkContracts:true},storage);
  if (!info.ownership && readSelector(plan.text).schemaVersion === 4 && readBinding(storage.root)?.draftsOnly)
    return {plan:plan.id,stage,revision:plan.revision,sources:[],readiness:'BLOCKED',reasons:['SHARED_REGISTRY_REQUIRED']};
  const step = info.steps.get(stage);
  if (!step) throw Error('Неизвестный шаг '+stage);
  const result = {plan:plan.id,stage,revision:plan.revision,sources:[],reasons:[],
    ...(info.ownership && {owner:info.ownership.owner})};
  async function denied() {
    if (!info.ownership) return;
    const {status,reasons,message}=await checkOwner({root:storage.root,provider},info.ownership);
    if (status!=='READY') return {...result,readiness:status,reasons,...(message && {message})};
  }
  try {
    const refused=await denied();
    if (refused) return refused;
    check(info.status === 'active' && (['Pending','In progress','InProgress','Review'].includes(step.status) ||
      resume && info.ownership && step.status==='Blocked'),
      'План или шаг вне доступного состояния.');
    check(!info.errors.length && info.slug === plan.slug,'Нарушена структура плана.');
    await discoverEpicStages(storage,plan,info,provider);
    check(!info.steps.get(stage).discovered,'Для этапа уже слит дочерний MR.');
    const guards=[];
    const facts = await verifyEnterprise(storage,plan,info,provider,{
      stage,evidence:options.evidence,base:options.base,targetBranch:options.targetBranch,
      'target-branch':options['target-branch'],
    },guards);
    if (info.ownership) {
      const changed=await denied();
      if (changed) return changed;
      storage.checkRules();
      if (revision(currentPlan(storage.root,plan.path))!==plan.revision) throw Error();
      check(guards.every(verify=>verify()),'Не подтверждён переход плана.');
    }
    return {...result,...facts,readiness:'READY'};
  } catch (error) {
    if (error instanceof Blocked) return {...result,readiness:'BLOCKED',reasons:[error.message]};
    return {...result,readiness:'UNKNOWN',reasons:['Полноту и актуальность сведений GitLab и Git подтвердить не удалось.']};
  }
}
