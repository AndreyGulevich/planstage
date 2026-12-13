import { assertFormat } from '../core/diagnostics.js';
import { branchSlug, inspectPlan } from '../validation/plan.mjs';
import { readFileSync } from 'node:fs';
import { read } from '../storage/transactions.mjs';
import { blocks, edit, lines, revision, schema } from '../markdown/entities.mjs';
import { rebuild } from '../markdown/derived.mjs';
import { markdown, parseDocument } from '../markdown/parser.mjs';
import { range, rows } from '../markdown/sections.mjs';
import { locked, replace } from '../storage/transactions.mjs';
import { stat } from '../config/roots.mjs';

// В старых переносимых планах журнал находился внутри последнего раздела.
function historyRows(body) {
  return markdown(body).flatMap(part => part.body.match(
    /^\d{4}-\d{2}-\d{2} · (?:active|blocked|verifying) → (?:active|blocked|verifying|completed|cancelled) — .+$/gm
  ) ?? []);
}

function section(text, key, input, portable) {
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
  const result =
    text.slice(0, body) + lines(text, '\n' + input.trimEnd() + '\n\n') + text.slice(end);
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

export function write(storage, locate, options, verify = () => {}) {
  const { entity, id, revision: expected, section: key } = options;
  if (Boolean(entity) === Boolean(key) || (id !== undefined && (!entity || !id)))
    throw Error('Укажите вид карточки или раздел');
  return locked(storage.root, (journal, guard) => {
    if (stat(journal)) throw Error('Сначала завершите создание по журналу ' + journal);
    const check = () => {
      verify();
      // Во время проверки ссылок Git блокировка могла перейти другому процессу.
      guard();
    };
    check();
    const plan = locate();
    if (read(storage.root, plan.path) !== plan.text) throw Error('Сначала выполните migrate --to single');
    const profile = storage.portable?.profile;
    assertFormat(plan.text, storage.format, profile?.id);
    if (profile && (entity || !profile.sections.some(s => s.id === key))) throw Error("Укажите ID раздела схемы");
    if (!plan.feature) throw Error('Старый формат. Запись без явной миграции невозможна.');
    if (expected !== plan.revision)
      throw Error('Редакция изменилась. Повторите read и перенесите свои правки.');
    const input = readInput(options);
    if (!entity && typeof input !== 'string') throw Error('Укажите текст раздела');
    const patch = entity
      ? edit(plan, entity, id, input, storage.stage, storage.local)
      : { text: section(plan.text, key, input, profile) };
    const text = profile ? patch.text : rebuild(patch.text, !entity, storage);
    assertFormat(text, storage.format, profile?.id);
    const pending = profile ? storage.portable.parse(text).diagnostics.map(d => d.message) : checkDraft(text, plan, storage);
    if (!options.dryRun && !options['dry-run'])
      replace(storage.root, plan.path, plan.text, text, check);
    else check();
    return {
      id: plan.id,
      entityId: patch.entityId,
      excess: patch.excess,
      pending: pending.filter((s) => s.includes(patch.entityId)),
      revision: revision(text),
      changed: text !== plan.text,
      next: pending[0],
    };
  });
}
