import { text, validTime } from './common.mjs'
import { branch as shortBranch } from '../../core/strategy.js'

const gitId = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
const prefix = 'refs/heads/'
const shortName = name => name.startsWith(prefix) ? name.slice(prefix.length) : name
const branch = value => text(value) && shortBranch(shortName(value))
export const branchRef = name => prefix + shortName(name)
const safePath = path => text(path) && !/[\0\\]/.test(path) && path.split('/').every(p => p && p !== '.' && p !== '..')

// Ссылку и персональную ответственность предоставляет доверенная сторона.
// Git проверяет только историю и состав дерева. Никакой авторизации через git author.
export async function localGitEvidence({ git, link, now }) {
  const { id, target, paths } = link
  if (typeof git !== 'function' || !gitId(id) || !validTime(now) || !branch(target) ||
      link.epicMerge === 'git' && (!branch(link.finalTarget) || branchRef(target) === branchRef(link.finalTarget) || link.epic !== target) ||
      !Array.isArray(paths) || !paths.length || !paths.every(safePath)) throw Error('GIT_EVIDENCE')
  const result = { ...link, source: 'git', input: id, observedAt: now }
  // Поле из ссылки не доказывает продвижение, а Git не удостоверяет MR.
  delete result.epicIntegrated
  const head = name => git('show-ref', '--verify', '--hash', branchRef(name))
  try {
    const output = await head(target)
    if (!gitId(output)) throw Error('GIT_EVIDENCE')
    const ancestor = await git('merge-base', id, output)
    const changed = await git('diff-tree', '--root', '-r', '-z', '--no-renames', '--no-commit-id', '--name-only', id)
    const touched = new Set(changed.split('\0'))
    const tree = async revision => git('--literal-pathspecs', 'ls-tree', '-r', '-z', revision, '--', ...paths)
    let preserved = paths.every(path => touched.has(path)) && await tree(id) === await tree(output)
    if (link.epicMerge === 'git') {
      const final = await head(link.finalTarget)
      if (!gitId(final)) throw Error('GIT_EVIDENCE')
      result.epicIntegrated = await git('merge-base', output, final) === output
      preserved = preserved && await tree(output) === await tree(final)
    }
    return { ...result, output, integrated: ancestor === id, preserved, complete: true }
  } catch {
    return { ...result, unavailable: true }
  }
}
