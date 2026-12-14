import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  statSync,
  utimesSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { devNull, homedir, tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { roots } from '../config/roots.mjs';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function gitEnvironment() {
  return {
    PATH: process.env.PATH,
    LC_ALL: 'C',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0',
  };
}

// -z отделяет путь и номер строки, -o оставляет только совпадение.
// consume возвращает false, когда следующие совпадения уже не нужны.
/** @param {(path:string, line:number, match:string) => boolean} consume */
export async function grepMatches(cwd, head, args, consume) {
  const child = spawn('git', ['--no-replace-objects', 'grep', '--threads=1',
    '--no-column', '--no-textconv', '--no-color', '-I', '-n', '-z', '-o', ...args, head,
    '--', '.', ':(exclude,icase)*.md', ':(exclude,icase)*.mdx'],
    { cwd, env: gitEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let stderr = '', pending = '', stopped = false;
  child.stderr.setEncoding('utf8').on('data', chunk => {
    if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
  });
  const record = /([^\0]+)\0(\d+)\0([^\n]+)\n/y;
  child.stdout.setEncoding('utf8').on('data', chunk => {
    if (stopped) return;
    pending += chunk;
    let offset = 0, match;
    while ((match = record.exec(pending))) {
      offset = record.lastIndex;
      if (!consume(match[1].slice(head.length + 1), Number(match[2]), match[3])) {
        stopped = true;
        child.kill();
        return;
      }
    }
    pending = pending.slice(offset);
  });
  const [code, signal] = await closed;
  if (stderr || (!stopped && (pending || (code !== 0 && code !== 1))))
    throw Error('git grep: ' + (stderr.trim() || signal || 'неполный результат поиска'));
}

export function git(cwd, args, env = {}, { diff = false, input = undefined, strict = false } = {}) {
  const result = spawnSync('git', ['--no-replace-objects', ...args], {
    cwd,
    input,
    maxBuffer: 128 * 1024 * 1024,
    env: { ...gitEnvironment(), ...env },
  });
  if (result.error) throw result.error;
  if ((result.status !== 0 && !(diff && result.status === 1)) || (strict && result.stderr.length)) {
    throw Object.assign(new Error(`git ${args[0]}: ${result.stderr.toString().trim() || result.signal}`), { status: result.status });
  }
  return result.stdout;
}

// TMPDIR может указывать внутрь checkout, в том числе через символьную ссылку.
export function comparisonDirectory() {
  const fallback =
    process.platform === 'win32' ? join(homedir(), 'AppData', 'Local', 'Temp') : '/tmp';
  for (const root of [tmpdir(), fallback]) {
    const parent = realpathSync(root);
    for (let dir = parent; ; dir = dirname(dir)) {
      if (
        existsSync(join(dir, '.git')) ||
        (existsSync(join(dir, 'HEAD')) && existsSync(join(dir, 'objects')))
      )
        break;
      if (dirname(dir) === dir) return mkdtempSync(join(parent, 'feature-size-'));
    }
  }
  throw new Error('Для сравнения нужен временный каталог вне репозитория Git');
}

// diff-tree возвращает пути от корня, ls-tree — от текущего каталога.
// В режиме двух снимков поддерживается также корень bare-репозитория.
export function requireRoot(cwd, worktree = false) {
  const resolve = (flag) => git(cwd, ['rev-parse', flag]).toString().replace(/\n$/, '');
  const bare = resolve('--is-bare-repository') === 'true';
  if (worktree && bare) throw Error('Укажите корень рабочего дерева Git');
  const root = resolve(bare ? '--absolute-git-dir' : '--show-toplevel');
  if (realpathSync(root) !== realpathSync(cwd)) throw Error('Укажите корень репозитория Git');
}

export function resolveCommit(cwd, ref) {
  if (typeof ref !== 'string' || !ref) throw Error('Укажите редакцию Git');
  try {
    // При совпадении имён тега и ветки rev-parse возвращает SHA и предупреждение.
    return git(
      cwd,
      [
        '-c',
        'core.warnAmbiguousRefs=true',
        'rev-parse',
        '--verify',
        '--end-of-options',
        ref + '^{commit}',
      ],
      {},
      { strict: true },
    )
      .toString()
      .trim();
  } catch (error) {
    throw new Error(
      `Неизвестный или неоднозначный коммит «${ref}». Укажите полный ref или SHA в --base и --head.`,
      {
        cause: error,
      },
    );
  }
}

// show-ref --verify может открыть main по имени Main на файловой системе без учёта регистра.
// Сверяем само имя из реестра Git и исключаем символические ссылки на другие ветки.
export function resolveBranch(cwd, ref) {
  if (!/^refs\/(?:heads|remotes)\//.test(ref)) throw Error('Нужна полная ссылка на ветку');
  const rows = git(cwd, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', '--', ref],
    {}, { strict: true }).toString().split('\n');
  const [name, sha, symbolic] = rows[0].split('\0');
  if (name !== ref || symbolic !== '') throw Error('Не найдена самостоятельная ветка ' + ref);
  if (resolveCommit(cwd, sha) !== sha) throw Error('Ветка не указывает на коммит');
  return sha;
}

export function compareSnapshot(cwd, values, inspect) {
  if (typeof values?.base !== 'string' || !values.base)
    throw Error('Укажите базу сравнения --base');
  if (values.head !== undefined && (typeof values.head !== 'string' || !values.head))
    throw Error('Укажите коммит --head');
  if (typeof inspect !== 'function') throw Error('Укажите обработчик снимка');
  const read = (...args) => git(cwd, args).toString().replace(/\n$/, '');

  function commonBase(target, head) {
    const sha = resolveCommit(cwd, target);
    let bases;
    try {
      bases = read('merge-base', '--all', sha, head).split('\n');
    } catch (error) {
      throw new Error(`Нет общего предка с «${target}». Проверьте --base и полноту истории Git.`, {
        cause: error,
      });
    }
    if (bases.length !== 1)
      throw new Error('Несколько общих предков. Укажите точный SHA через --base.');
    return bases[0];
  }

  // Не запускаем настроенные пользователем обработчики даже при новых
  // .gitattributes. Если без фильтра содержимое коммита неизвестно, Git откажет.
  function disableFilters(env) {
    const keys = git(cwd, ['config', '--null', '--name-only', '--list'], env)
      .toString()
      .split('\0');
    const filters = new Set(
      keys
        .filter((key) => /^filter\..+\.(clean|process)$/.test(key))
        .map((key) => key.slice(0, key.lastIndexOf('.'))),
    );
    return [...filters].flatMap((key) => [
      '-c',
      key + '.clean=',
      '-c',
      key + '.process=',
      '-c',
      key + '.required=true',
    ]);
  }

  function refreshFlags(snapshot) {
    const entries = snapshot(['ls-files', '-v', '-z']).toString().split('\0');
    const assumed = [];
    const skipped = [];
    for (const entry of entries) {
      const path = entry.slice(2);
      if (/^[a-z]/.test(entry)) assumed.push(path);
      // Пропуски разреженной копии остаются в индексе, пока файла нет на диске.
      if (/^[Ss]/.test(entry) && existsSync(join(cwd, path))) skipped.push(path);
    }
    for (const [flag, paths] of Object.entries({
      'assume-unchanged': assumed,
      'skip-worktree': skipped,
    })) {
      if (paths.length)
        snapshot(['update-index', '--no-' + flag, '-z', '--stdin'], paths.join('\0') + '\0');
    }
  }

  // Временное хранилище видит прежние объекты, но новые блобы и деревья
  // остаются в нём. Копия индекса сохраняет в том числе файлы из git add -f.
  function withWorkingTree(base, inspect) {
    const dir = comparisonDirectory();
    let pending = false;
    const cleanup = () => rmSync(dir, { recursive: true, force: true });
    try {
      const path = (name) => read('rev-parse', '--path-format=absolute', '--git-path', name);
      const index = path('index');
      const objects = join(dir, 'objects');
      const format = read('rev-parse', '--show-object-format');
      git(dir, ['init', '--bare', '--template=', '--object-format=' + format, dir]);
      writeFileSync(join(objects, 'info/alternates'), JSON.stringify(path('objects')) + '\n');
      const env = {
        GIT_INDEX_FILE: join(dir, 'index'),
        GIT_OBJECT_DIRECTORY: objects,
        // Для git add действуют и пользовательские правила игнорирования.
        HOME: process.env.HOME,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      };
      if (existsSync(index)) {
        // Git перепроверяет содержимое, если mtime файла не старше индекса.
        // Время создания копии может скрыть односекундную правку той же длины.
        const seconds = Math.floor(statSync(index).mtimeMs / 1000);
        copyFileSync(index, env.GIT_INDEX_FILE);
        utimesSync(env.GIT_INDEX_FILE, seconds, seconds);
      }
      const filters = disableFilters(env);
      const snapshot = (args, input = undefined) =>
        git(
          cwd,
          [
            '-c',
            'core.hooksPath=' + join(dir, 'hooks'),
            '-c',
            'core.fsmonitor=false',
            '-c',
            'core.splitIndex=false',
            ...filters,
            ...args,
          ],
          env,
          { input },
        );
      if (snapshot(['ls-files', '--unmerged', '-z']).length) {
        throw new Error('Разрешите конфликты в индексе перед расчётом размера.');
      }
      refreshFlags(snapshot);
      snapshot(['add', '-A']);
      const head = snapshot(['write-tree']).toString().trim();
      const result = inspect({ cwd: dir, base, head });
      if (typeof result?.then === 'function') {
        const promise = Promise.resolve(result).finally(cleanup);
        pending = true;
        return promise;
      }
      return result;
    } finally {
      if (!pending) cleanup();
    }
  }

  requireRoot(cwd, values.head === undefined);
  const head = resolveCommit(cwd, values.head ?? 'HEAD');
  const target = values.base;
  const base = commonBase(target, head);
  const run = (snapshot) => inspect(snapshot, target, values.head ?? 'working tree');
  return values.head ? run({ cwd, base, head }) : withWorkingTree(base, run);
}

export function treeOid(cwd, ref) {
  if (typeof ref !== 'string' || !ref) throw Error('Нужны два снимка Git');
  return git(
    cwd,
    [
      '-c',
      'core.warnAmbiguousRefs=true',
      'rev-parse',
      '--verify',
      '--end-of-options',
      ref + '^{tree}',
    ],
    {},
    { strict: true },
  )
    .toString()
    .trim();
}

// Берём все изменённые пути, включая обе стороны переносов и удаления.
// Для бинарных данных достаточно идентичности Git-объекта.
export function readChanges({ cwd, base, head }, config = {}) {
  requireRoot(cwd);
  const { owners } = roots(cwd, config);
  const folders = [...owners.values()];
  const integrationRoot = (config.storage?.integrations ?? 'docs/integrations') + '/';
  const integration = (path) =>
    path.startsWith(integrationRoot) &&
    /^[^/]+\/(?:design|legacy-map)\.md$/.test(path.slice(integrationRoot.length));
  const plan = (path) =>
    folders.some(
      ({ dir }) =>
        path.startsWith(dir + '/') &&
        /^(?:active|verifying|completed|cancelled)\/(?!README\.md$|_)[^/]+\.md$/.test(
          path.slice(dir.length + 1),
        ),
    );
  const baseCommit = base;
  base = treeOid(cwd, base);
  head = treeOid(cwd, head);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const read = (...args) => decoder.decode(git(cwd, args));
  const names = read(
    'diff-tree',
    '-r',
    '--name-only',
    '-z',
    '--no-commit-id',
    '--no-renames',
    base,
    head,
    '--',
  ).split('\0');
  const changed = new Set(names);
  const integrationDesigns = new Set(
    names
      .filter((name) => integration(name))
      .map((name) => posix.join(posix.dirname(name), 'design.md')),
  );
  /** @param {string} tree @param {Set<string>} [integrationModes] */
  function side(tree, integrationModes) {
    const files = new Map();
    for (const entry of read('ls-tree', '-rz', tree).split('\0')) {
      if (!entry) continue;
      const split = entry.indexOf('\t');
      const path = entry.slice(split + 1);
      const [mode, , oid] = entry.slice(0, split).split(' ');
      const part = folders.some(({dir}) => path.startsWith(dir + '/') &&
        /^(active|verifying|completed|cancelled)\/[^/]+\/(?:stages\/)?[^/]+\.md$/.test(path.slice(dir.length+1)));
      if (!changed.has(path) && !plan(path) && !part) {
        if (integrationDesigns.has(path) && mode === '100644') {
          const bytes = git(cwd, ['cat-file', 'blob', oid]);
          try {
            files.set(path, decoder.decode(bytes));
          } catch {
            // Неизменённый нечитаемый проект не подтверждает связь с планом.
          }
        }
        continue;
      }
      // В проекте есть обычные README с 100755. Сохраняем их режим и объект
      // как для остальных ресурсов. Документы процесса читаем только как 100644.
      const markdown = path.endsWith('.md') || folders.some(({dir}) => path.startsWith(dir+'/receipts/') && path.endsWith('.json'));
      const protectedPath = folders.some(
        ({ dir, assets }) => path.startsWith(dir + '/') || path.startsWith(assets + '/'),
      );
      const material = folders.some(({dir}) => path.startsWith(dir + '/') &&
        /^(active|verifying|completed|cancelled)\/[^/]+\/assets\//.test(path.slice(dir.length+1)));
      if (material && !/\.md$/i.test(path)) {
        if (mode !== '100644') throw Error('Недопустимый тип материала ' + path);
        files.set(path, git(cwd,['cat-file','blob',oid]).toString('base64'));
        continue;
      }
      if (markdown && mode !== '100644' && (protectedPath || mode !== '100755'))
        throw new Error('Недопустимый тип Markdown — ' + path);
      if (mode !== '100644' && integration(path)) integrationModes?.add(path);
      files.set(
        path,
        markdown && mode === '100644' ? read('cat-file', 'blob', oid) : mode + ' ' + oid,
      );
    }
    return files;
  }
  const integrationDocumentsWithOtherModes = new Set();
  return {
    baseCommit, before: side(base),
    after: side(head, integrationDocumentsWithOtherModes),
    integrationDocumentsWithOtherModes,
  };
}

// Из исходного репозитория берём только идентификаторы деревьев и хранилище
// объектов. В пустом bare-репозитории нет локальных настроек и атрибутов checkout.
export function* changes(cwd, base, head, dir, classify) {
  requireRoot(cwd);
  const trees = [treeOid(cwd, base), treeOid(cwd, head)];
  const objects = utf8
    .decode(git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']))
    .slice(0, -1);
  const bare = join(dir, 'repo');
  const format = trees[0].length === 64 ? 'sha256' : 'sha1';
  git(dir, ['init', '--bare', '--template=', '--object-format=' + format, bare]);
  const read = (...args) => git(bare, args, { GIT_OBJECT_DIRECTORY: objects });
  const raw = read(
    'diff-tree',
    '-r',
    '--raw',
    '-z',
    '--no-abbrev',
    '--no-commit-id',
    '--find-renames=50%',
    '-l0',
    '--no-ext-diff',
    '--no-textconv',
    ...trees,
    '--',
  );
  const fields = utf8.decode(raw).split('\0');
  for (let i = 0; i < fields.length - 1;) {
    const [oldMode, newMode, oldId, newId, status] = fields[i++].slice(1).split(' ');
    const path = fields[i++];
    const next = status.startsWith('R') ? fields[i++] : path;
    function side(name, mode, id) {
      if (mode === '000000') return null;
      if (!mode.startsWith('100'))
        throw new Error(`${name}: неподдерживаемый тип объекта Git ${mode}`);
      const reason = classify(name);
      if (reason !== null && (typeof reason !== 'string' || !reason.trim()))
        throw Error('Классификатор должен вернуть null или причину исключения: ' + name);
      return { path: name, reason, data: read('cat-file', 'blob', id) };
    }
    const before = side(path, oldMode, oldId);
    const after = side(next, newMode, newId);
    if (before && after && before.reason !== after.reason) {
      yield [before, null];
      yield [null, after];
    } else yield [before, after];
  }
}

export function* hunks(dir, before, after) {
  writeFileSync(join(dir, 'old'), before?.data ?? Buffer.alloc(0));
  writeFileSync(join(dir, 'new'), after?.data ?? Buffer.alloc(0));
  const patch = git(
    dir,
    [
      'diff',
      '--no-index',
      '--text',
      '--diff-algorithm=myers',
      '--no-indent-heuristic',
      '--no-ext-diff',
      '--no-textconv',
      '-U0',
      '--',
      'old',
      'new',
    ],
    { GIT_DIR: join(dir, 'repo') },
    { diff: true },
  );
  for (const line of patch.toString().split('\n')) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    yield hunk;
  }
}
