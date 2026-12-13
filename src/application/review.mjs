import { posix } from 'node:path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { inspectContractLinks } from '../validation/contracts.mjs';
import { compareSnapshot, git } from '../git/snapshot.mjs';
import { parseDocument } from '../markdown/parser.mjs';
import { rows } from '../markdown/sections.mjs';
import { ids, inspectPlan, contractTarget } from '../validation/plan.mjs';
import { sources, revision } from '../markdown/entities.mjs';
import { card } from './views.mjs';

const unique = (values) => [...new Set(values)];

export function acceptanceCard(section, id) {
  // У ручной карточки может не быть заголовка, её начало задаёт критерий.
  return (
    section
      .split(/(?=^- \[[ xX]\] CHECK-\d+:)/m)
      .find((block) => block.startsWith('- [') && ids(block, 'CHECK')[0] === id)
      ?.split(/^#{3,4} /m)[0]
      .trim() ?? ''
  );
}

function scenarioSteps(description) {
  const steps = [];
  let action = -1;
  let expected = -1;
  for (const row of rows(description)) {
    if (row.some((cell) => cell.startsWith('Действие'))) {
      action = row.findIndex((cell) => cell.startsWith('Действие'));
      expected = row.findIndex((cell) =>
        ['Реакция системы', 'Ожидаемый результат', 'Результат'].includes(cell),
      );
    } else if (row[action] && row[expected])
      steps.push({ action: row[action], expected: row[expected] });
  }
  return steps;
}

export function stageFiles(section, stage) {
  const files = [];
  let column = -1;
  for (const row of rows(section)) {
    if (row.includes('Этап')) column = row.indexOf('Этап');
    else if (ids(row[column], 'ST').includes(stage)) {
      const [path, ...details] = row;
      files.push({ path, details });
    }
  }
  return files;
}

export function proofEntries(id, acceptance, stageTests, definitions) {
  const candidates = [];
  function add(section, text) {
    if (!text || text.includes('{{')) return;
    const document = parseDocument(text + '\n\n' + definitions, { includeImages: true });
    const links = unique(document.urls.filter(Boolean));
    if (links.length) candidates.push({ section, text, links });
  }
  for (const [, fact] of acceptance.matchAll(/^- Факт и доказательства — (.+)$/gm)) add('15', fact);
  for (const line of stageTests.split('\n')) {
    if (line.startsWith('|')) {
      const row = rows(line)[0];
      if (row?.[0] === id) add('18.6', row[3]);
    } else if (
      line.startsWith(id) &&
      ids(line, 'CHECK')[0] === id &&
      unique(ids(line, 'CHECK')).length === 1
    ) {
      // В прозе перед фактом могут быть ссылки на методику. Берём только факт.
      const fact = line.match(
        /(?:^|[\s.—:])((?:Факт|[Пп]ройден[аоы]?|[Нн]е пройден[аоы]?|[Пп]ровален[аоы]?|[Оо]тч[её]т|[Жж]урнал)(?:[\s,:—].*)?)$/u,
      );
      add('18.6', fact?.[1]);
    }
  }
  return candidates;
}

// Для пути из diff требуется полное совпадение. Одинаковые имена файлов
// в разных каталогах и упоминания в чужом CHECK ничего не связывают.
function mentions(text, path) {
  let index = text.indexOf(path);
  while (index >= 0) {
    const before = text[index - 1] ?? '';
    const remainder = text.slice(index + path.length, index + path.length + 2);
    if (
      !/[\p{L}\p{N}_./-]/u.test(before) &&
      !/^(?:[\p{L}\p{N}_/-]|\.[\p{L}\p{N}])/u.test(remainder)
    )
      return true;
    index = text.indexOf(path, index + path.length);
  }
  return false;
}

// Текст ссылки может совпадать с путём, даже когда её адрес ведёт в другой проект.
function plainMentions(text) {
  const values = [];
  function visit(node) {
    if (['link', 'linkReference', 'image', 'imageReference', 'definition'].includes(node.type))
      return;
    if (node.type === 'text' || node.type === 'inlineCode') {
      values.push(node.value.replace(/https?:\/\/[^\s]+/gi, ''));
    }
    node.children?.forEach(visit);
  }
  visit(fromMarkdown(text));
  return values;
}

const codePath = (path) => /\.(?:[cm]?[jt]sx?|s?css|less|html)$/i.test(path);

function codeReferences(check, changedFiles, planPath, definitions, verify) {
  const sources = [
    [check.id, check.acceptance],
    ...check.scenarios.map((scenario) => [scenario.id, scenario.description]),
    ...check.evidence.map((entry) => [entry.section + ' ' + check.id, entry.text]),
  ];
  const references = [];
  const contextReferences = [];
  for (const [source, text] of sources) {
    if (!text) continue;
    const prose = plainMentions(text + '\n\n' + definitions);
    const paths = changedFiles.filter((path) => prose.some((part) => mentions(part, path)));
    const context = [];
    const links = [];
    for (const url of parseDocument(text + '\n\n' + definitions).urls.filter(Boolean)) {
      const target = contractTarget('Контракт', url);
      if (target?.path && codePath(target.path)) {
        if (changedFiles.includes(target.path) && verify(url, target)) {
          paths.push(target.path);
          links.push(url);
        } else context.push(url);
      }
      if (!/^(?:[a-z][\w+.-]*:|[/#])/i.test(url)) {
        const path = posix.join(posix.dirname(planPath), url.split(/[?#]/)[0]);
        if (changedFiles.includes(path)) paths.push(path);
      }
    }
    if (context.length) contextReferences.push({ source, links: unique(context) });
    if (paths.length)
      references.push({ source, changedFiles: unique(paths), links: unique(links) });
  }
  return { codeReferences: references, contextReferences };
}

// Проверяем только наличие обычного файла в том же снимке. Сеть и файловая
// система текущего checkout не подтверждают результат в проверяемой редакции.
function evidenceFile(cwd, head, planPath, url) {
  if (/^(?:[a-z][\w+.-]*:|[/#?])/i.test(url)) return { url, status: 'unverified' };
  let path;
  try {
    const value = decodeURIComponent(url.split(/[?#]/)[0]);
    if (/^(?:\/|[a-z][\w+.-]*:)|[\\\0]/i.test(value)) return { url, status: 'unverified' };
    path = posix.join(posix.dirname(planPath), value);
  } catch {
    return { url, status: 'unverified' };
  }
  if (path === '..' || path.startsWith('../')) return { url, status: 'unverified' };
  const entry = git(cwd, ['ls-tree', '-z', head, '--', ':(literal)' + path]).toString();
  return { url, path, status: /^100(?:644|755) blob /.test(entry) ? 'present' : 'missing' };
}

export function planReview(root, plan, options, storage) {
  const { stage } = options;
  // Парсер Markdown отбрасывает BOM до расчёта позиций. Для revision нужны исходные байты.
  const text = plan.text.replace(/^\uFEFF/, '');
  const { parts, steps, sections } = inspectPlan({ plan: text, mode: 'draft' }, storage);
  const step = steps.get(stage);
  if (!step || ['Group', 'Retired'].includes(step.status))
    throw Error('Укажите --stage с ID отдельного действующего шага.');
  const detail = card(parts[18], stage).split(/^#### 18\.\d+\..*$/m);
  const chains = rows(parts[19]).filter((row) => row[4] === stage);
  const records = sources(text);
  const definitions = sections.flatMap((section) => section.definitions).join('\n');
  const requirements = new Map(rows(parts[9]).map(([id, , criterion]) => [id, criterion]));
  const checks = unique([...(step.checks ?? []), ...chains.map((row) => row[5])]).map((id) => {
    const links = chains.filter((row) => row[5] === id);
    const acceptance = acceptanceCard(parts[15], id);
    const evidence = proofEntries(id, acceptance, detail[6] ?? '', definitions);
    return {
      id,
      requirements: unique(links.map((row) => row[2])).map((key) => ({
        id: key,
        criterion:
          records.get(key)?.criterion ??
          requirements.get(key) ??
          (card(parts[8], key).split('\n').slice(1).join('\n').trim() || null),
      })),
      scenarios: unique(links.map((row) => row[1])).map((key) => {
        const description = card(parts[6], key);
        return {
          id: key,
          steps: records.get(key)?.steps ?? scenarioSteps(description),
          description: description || null,
        };
      }),
      acceptance: acceptance || null,
      evidence,
      evidenceGap: evidence.length ? null : 'Нет отдельной ссылки на доказательство ' + id,
    };
  });
  return compareSnapshot(root, options, ({ cwd, base, head }, target, source) => {
    const changedFiles = git(cwd, [
      'diff-tree',
      '-r',
      '--name-only',
      '-z',
      '--no-commit-id',
      '--no-renames',
      base,
      head,
      '--',
    ])
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
    const changedCode = changedFiles.filter(codePath);
    const checked = new Map();
    function verify(url, target) {
      if (!checked.has(url)) {
        const [proof] = inspectContractLinks(root, [{ kind: 'Контракт', url }], {
          ref: options.head ?? 'HEAD',
        });
        let matches = false;
        if (proof.status === 'verified') {
          const entry = (ref) => git(cwd, ['ls-tree', '-z', ref, '--', ':(literal)' + target.path]);
          const inRange = git(cwd, ['rev-list', '-1', target.sha, '^' + base]).length > 0;
          matches = inRange && entry(target.sha).equals(entry(head));
        }
        checked.set(url, matches);
      }
      return checked.get(url);
    }
    return {
      id: plan.id,
      stage,
      planPath: plan.path,
      revision: revision(plan.text),
      comparison: { target, source, base, head },
      plannedFiles: stageFiles(parts[12], stage),
      fileDetails: detail[3]?.trim() || null,
      changedFiles,
      checks: checks.map((check) => {
        const references = codeReferences(check, changedCode, plan.path, definitions, verify);
        return {
          ...check,
          ...references,
          ...(options.checkEvidence && {
            evidenceFiles: unique(check.evidence.flatMap((e) => e.links)).map((url) =>
              evidenceFile(cwd, head, plan.path, url),
            ),
          }),
          codeGap: references.codeReferences.length
            ? null
            : 'В материалах ' +
              check.id +
              ' нет привязки к коду. Сверьте общий diff этапа (changedFiles).',
        };
      }),
    };
  });
}
