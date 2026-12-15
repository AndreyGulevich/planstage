import { text, validTime } from './common.mjs'

const gitId = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
const safePath = path => text(path) && !/[\0\\]/.test(path) && path.split('/').every(p => p && p !== '.' && p !== '..')

// Ссылку и персональную ответственность предоставляет доверенная сторона.
// Git проверяет только историю и состав дерева. Никакой авторизации через git author.
export async function localGitEvidence({ git, link, now }) {
  const { id, target, paths } = link
  if (typeof git !== 'function' || !gitId(id) || !validTime(now) || !text(target) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(target) || target.includes('..') ||
      !Array.isArray(paths) || !paths.length || !paths.every(safePath)) throw Error('GIT_EVIDENCE')
  const result = { ...link, source: 'git', input: id, observedAt: now }
  try {
    const output = await git('rev-parse', '--verify', '--end-of-options', target + '^{commit}')
    if (!gitId(output)) throw Error('GIT_EVIDENCE')
    const ancestor = await git('merge-base', id, output)
    const changed = await git('diff-tree', '--root', '-r', '-z', '--no-renames', '--no-commit-id', '--name-only', id)
    const touched = new Set(changed.split('\0'))
    const tree = async revision => git('--literal-pathspecs', 'ls-tree', '-r', '-z', revision, '--', ...paths)
    const preserved = paths.every(path => touched.has(path)) && await tree(id) === await tree(output)
    return { ...result, output, integrated: ancestor === id, preserved, complete: true }
  } catch {
    return { ...result, unavailable: true }
  }
}
