import { rmSync } from 'node:fs';
import { digest, sha256 } from '../kernel/hash.mjs';
import { changes, compareSnapshot, comparisonDirectory, hunks } from './snapshot.mjs';
import { typescriptAnalyzer } from './typescript.mjs';

function count(lines, start, length = '1') {
  if (!lines) return Number(length);
  let result = 0;
  for (let i = 0; i < Number(length); i++) if (lines.has(Number(start) + i)) result++;
  return result;
}

function measureFile(dir, before, after, analyze) {
  const { path, reason } = after ?? before;
  const excluded = Boolean(reason);
  function prepare(side) {
    if (!side || excluded) return;
    try {
      if (analyze) return analyze(side);
      if (side.data.includes(0)) throw Error('двоичный файл, задайте правило исключения');
    } catch (error) {
      throw new Error(`${side.path}: ${error instanceof Error ? error.message : error}`, {
        cause: error,
      });
    }
  }
  const oldLines = prepare(before);
  const newLines = prepare(after);
  let added = 0,
    deleted = 0;
  for (const hunk of hunks(dir, before, after)) {
    deleted += count(oldLines, hunk[1], hunk[2]);
    added += count(newLines, hunk[3], hunk[4]);
  }
  return {
    path,
    ...(before && before.path !== path && { previousPath: before.path }),
    excluded,
    reason:
      reason ?? (analyze ? 'продуктовый исходник JS/TS, включая JSX и типы' : 'текстовый файл Git'),
    added,
    deleted,
    total: added + deleted,
  };
}

// base — уже выбранная база сравнения. Оба снимка могут быть коммитами или
// деревьями. У исключённых путей в files показана текстовая разница без фильтра кода.
export function measureChanges(input, policy = {}) {
  return measure(input, policy);
}

function measure({ cwd, base, head }, policy, fingerprints) {
  const { analyzer, warning = 350, limit = 400, classify = () => null } = policy;
  if (!['git', 'typescript'].includes(analyzer))
    throw Error('Укажите анализатор git или typescript');
  if (
    !Number.isSafeInteger(limit) ||
    !Number.isSafeInteger(warning) ||
    warning < 0 ||
    limit < warning
  )
    throw Error('Проверьте порог предупреждения и лимит');
  if (typeof classify !== 'function') throw Error('Укажите классификатор файлов');
  const analyze = analyzer === 'typescript' ? typescriptAnalyzer() : undefined;
  const dir = comparisonDirectory();
  try {
    let added = 0;
    let deleted = 0;
    const files = [];
    for (const [before, after] of changes(cwd, base, head, dir, classify)) {
      const file = measureFile(dir, before, after, analyze);
      files.push(file);
      if (!file.excluded) {
        if (fingerprints) {
          const side = row => row && [row.path, sha256(row.data)];
          fingerprints.push(digest([side(before), side(after)]));
        }
        added += file.added;
        deleted += file.deleted;
      }
    }
    const total = added + deleted;
    const status = total > limit ? 'fail' : total > warning ? 'warn' : 'pass';
    return {
      unit: analyze ? 'code-lines' : 'git-lines',
      files,
      added,
      deleted,
      total,
      remaining: limit - total,
      status,
    };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

// Один общий предок на единицу, даже если задачи этапа правили одни строки.
// Снимок рабочего дерева включает неиндексированные изменения.
export function measureWork(root, base, progress = []) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) return {};
  try {
    return compareSnapshot(root, { base }, snapshot => {
      if (snapshot.base !== base) return {};
      const files = [];
      const { added, deleted, total } = measure(snapshot, {
        analyzer: 'git',
        classify: path => progress.includes(path) || /^\.planstage\/local-core(?:\.registered|\/|$)/.test(path)
          ? 'Состояние исполнения' : null,
      }, files);
      return { from: base, added, deleted, actual: total, files };
    });
  } catch {
    return {};
  }
}
