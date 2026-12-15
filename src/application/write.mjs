import {assertWriteMode} from "../storage/transactions.mjs";
import { assertFormat, readHeader } from '../core/diagnostics.js';
import { branchSlug, inspectPlan } from '../validation/plan.mjs';
import { readFileSync } from 'node:fs';
import { read } from '../storage/transactions.mjs';
import { blocks, edit, lines, revision, schema } from '../markdown/entities.mjs';
import { rebuild } from '../markdown/derived.mjs';
import { markdown, parseDocument } from '../markdown/parser.mjs';
import { range, rows } from '../markdown/sections.mjs';
import { render } from '../markdown/render.js';
import { assemble, currentPlan } from '../markdown/directory.js';
import { catalog } from '../storage/catalog.js';
import { transfer } from '../storage/journal.js';
import { snapshot, references, incoming } from './migrate.js';
import { locked, replace, pendingTransaction } from '../storage/transactions.mjs';
import { stat } from '../config/roots.mjs';
import { withStageStatus } from './stage-edit.js';

// В старых переносимых планах журнал находился внутри последнего раздела.
function historyRows(body) {
  return markdown(body).flatMap(part => part.body.match(
    /^\d{4}-\d{2}-\d{2} · (?:active|blocked|verifying) → (?:active|blocked|verifying|completed|cancelled) — .+$/gm
  ) ?? []);
}

function section(text, key, input, portable, preserveSpacing = false) {
  const { start, depth, body, end } = range(text, key);
  if (
    depth < 2 ||
    [...blocks(text).values()].some((b) => b.from < end && b.to > start) ||
    blocks(input).size ||
    parseDocument(input).sections.some((h) => h.depth <= depth)
  )
    throw Error('Записывайте только авторское тело без соседних заголовков и вычисляемых блоков.');
  if (portable) {
    const history = historyRows(text.slice(body, end));
    if (history.length && JSON.stringify(history) !== JSON.stringify(historyRows(input)))
      throw Error('Сохраните историю переходов в отдельном разделе второго уровня перед записью.');
  }
  const content = text.slice(body, end);
  const replacement = preserveSpacing ? content.replace(content.trim(), () => lines(text,input.trim()))
    : lines(text, '\n' + input.trimEnd() + '\n\n');
  const result = text.slice(0, body) + replacement + text.slice(end);
  if (range(result, key).end !== result.length - (text.length - end))
    throw Error('Нарушена граница раздела ' + key);
  return result;
}

// До записи проверяем неизменность идентификаторов и целостность структуры черновика.
function checkDraft(text, plan, config) {
  const { parts, errors, pending, planId, slug, planning } = inspectPlan(
    { plan: text, mode: 'draft' },
    config,
  );
  if (planId !== plan.id || slug !== plan.slug || branchSlug(planning, config.branch) !== plan.slug)
    throw Error('Сохраните паспорт, ID и slug плана');
  // Ручные строки реестров и заголовки не всегда имеют маркеры source.
  for (const [kind, [section]] of Object.entries(schema)) {
    // У группы есть и паспорт из пяти колонок, и строка в общей дорожной карте.
    const data = rows(parts[kind === 'ST' ? 17 : section]);
    const groups = data.filter((row) => kind === 'ST' && row.length === 5);
    const registry = data.filter((row) => kind !== 'ST' || row.length !== 5);
    const titles = [...parts[section].matchAll(/^#{3,4} ([A-Z]+-\d+(?:\.\d+)?)\b/gm)].map(
      (m) => m[1],
    );
    for (const entries of [registry.map((row) => row[0]), groups.map((row) => row[0]), titles]) {
      const seen = new Set();
      for (const id of entries.filter((id) => id.startsWith(kind + '-'))) {
        if (seen.has(id)) throw Error('Повтор ID ' + id);
        seen.add(id);
      }
    }
  }
  if (errors.length) throw Error(errors.join('\n'));
  return pending;
}

function readInput({ file, input, entity }) {
  if ((file !== undefined) === (input !== undefined))
    throw Error('Укажите input или --file, для stdin используйте -');
  if (file !== undefined) {
    if (!file || typeof file !== 'string') throw Error('Проверьте --file');
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(
      readFileSync(file === '-' ? 0 : file),
    );
    return entity ? JSON.parse(raw) : raw;
  }
  return input;
}

export function write(storage, locate, options, verify = () => {}, selector, assignment) {
  const { entity, id, revision: expected, section: key } = options;
  if (Boolean(entity) === Boolean(key) || (id !== undefined && (!entity || !id)))
    throw Error('Укажите вид карточки или раздел');
  const dry = Boolean(options.dryRun || options['dry-run']);
  function editPlan(plan, input) {
    storage = storage.forDocument?.(plan.text) ?? storage;
    const resolved = storage.resolveDocument?.(plan.text);
    assertWriteMode(storage.root,resolved?.header.schemaVersion);
    const profile = storage.portable && (resolved?.profile ?? storage.portable.profile);
    const { strategy } = resolved?.header ?? readHeader(plan.text, storage.format, profile?.id);
    const target = "refs/heads/" + (strategy.epic ?? strategy.target);
    if (assignment && assignment.target.ref !== target)
      throw Error("Изменилась цель назначения. Повторите coordinate.");
    if (profile && (entity || !profile.sections.some(s => s.id === key))) throw Error("Укажите ID раздела схемы");
    if (!plan.feature) throw Error('Старый формат. Запись без явной миграции невозможна.');
    if (expected !== plan.revision)
      throw Error('Редакция изменилась. Повторите read и перенесите свои правки.');

    if (!entity && typeof input !== 'string') throw Error('Укажите текст раздела');
    const single = options.stage && resolved?.parsed.plan?.composition?.ownership;
    const patch = entity
      ? edit(plan, entity, id, input, storage.stage, strategy.delivery === "commit")
      : { text: section(plan.text, key, input, profile, !!single) };
    if (single && !entity) {
      const step=resolved.parsed.plan.stages.find(s=>s.id===options.stage);
      if (!step || key!=='17') throw Error('Укажите этап из раздела 17');
      const line=patch.text.slice(step.start,patch.text.indexOf('\n',step.start));
      const status=rows(line)[0]?.[7];
      if (!status) throw Error('Нет статуса этапа');
      patch.text=withStageStatus(patch.text,step,status);
    }
    const text = profile ? patch.text : rebuild(patch.text, !entity, storage);
    if (resolved && resolved.header.schemaVersion !== 2) {
      const updated=storage.resolveDocument(text);
      if (!updated.policy || !updated.parsed.plan) throw Error("Проверьте правила плана");
    } else assertFormat(text, storage.format, profile?.id);
    const pending = profile ? storage.portable.parse(text).diagnostics.map(d => d.message) : checkDraft(text, plan, storage);
    return { text, result: {
      id: plan.id,
      entityId: patch.entityId,
      excess: patch.excess,
      pending: pending.filter((s) => s.includes(patch.entityId)),
      revision: revision(text),
      changed: text !== plan.text,
      next: pending[0],
    } };
  }
  // Для обычной правки сохраняем прежний путь одной атомарной замены.
  const single = locked(storage.root, (journal, guard) => {
    if (stat(journal)) return;
    verify();
    const plan = locate();
    if (read(storage.root, plan.path) !== plan.text) return;
    const { text, result } = editPlan(plan, readInput(options));
    const check = () => { verify(); guard(); };
    if (dry) check();
    else replace(storage.root, plan.path, plan.text, text, check);
    return result;
  });
  if (single) return single;

  const input = readInput(options);
  const params = { action:assignment ? 'writeAssigned' : 'write', assignment:assignment ?? null, selector, revision:expected, section:key ?? null,
    entity:entity ?? null, id:id ?? null, input:revision(JSON.stringify(input)) };
  const saved = pendingTransaction(storage.root,params);
  let result;
  transfer(storage.root, params, dry, source => {
    verify();
    const entries = catalog(storage,undefined,undefined,undefined,source);
    const matches = entries.filter(({record:r}) => r.id === selector || r.slug === selector);
    const plan = matches[0]?.record;
    if (matches.length !== 1 || !plan?.id || entries.filter(e => e.record.id === plan.id).length !== 1)
      throw Error('Укажите уникальный ID');
    const before = snapshot(source,plan.path);
    if (!before.directory || before.text !== plan.text) throw Error('Проверьте состав плана');
    const patch = editPlan({...plan,revision:revision(plan.text)}, input);
    result = patch.result;
    const after = render(plan.path,patch.text);
    if (assemble(plan.path,after) !== patch.text) throw Error('Проверьте обратную сборку');
    references(storage.root,plan.path,patch.text,before.files);
    const removed = new Map([...before.files].filter(([path])=>!after.has(path)));
    if (removed.size) incoming(storage.root,source,plan.path,removed);
    const files = [...new Set([...before.files.keys(),...after.keys()])].map(path =>
      ({path,before:before.files.get(path) ?? null,after:after.get(path) ?? null}));
    const dirs = [...new Set([...after.keys()].map(path=>path.slice(0,path.lastIndexOf('/'))))];
    return {files,dirs,plan:{id:plan.id,path:plan.path,status:plan.status,revision:result.revision,
      files:files.filter(f=>f.before!==f.after).map(f=>f.path)}};
  }, plan => {
    if (revision(currentPlan(storage.root,plan.path)) !== plan.revision) throw Error('Проверьте состав плана');
  }, { saved, guard:verify, rollback:false });
  return result;
}
