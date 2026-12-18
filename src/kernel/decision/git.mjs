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
    return { ...result, output, integrated: ancestor === id, ...(link.kind==='delivery' && {reachable:ancestor===id}), preserved, complete: true }
  } catch {
    return { ...result, unavailable: true }
  }
}

// input — исходный коммит, output — редакция проверки. Для старого
// output требуется отдельное подтверждение сохранности на новой вершине.
export function checkDeliveryHead(rule,row,head,need) {
  const manual=row.source==='manual'
  if (!manual) {
    need(gitId(row.input)||undefined,'DELIVERY_COMMIT')
    need(gitId(row.output)||undefined,'DELIVERY_OUTPUT')
    if (row.source==='git') need(row.input==null || row.id==null?undefined:row.input===row.id,'DELIVERY_COMMIT')
    need(row.integrated,'DELIVERY_INTEGRATION')
    need(row.reachable,'DELIVERY_REACHABILITY')
    if (['squash','rebase'].includes(row.method)) need(row.contentVerified,'DELIVERY_CONTENT')
  }
  const all=rule.workflow?.requireSuccessfulCI
  const names=new Set(rule.jobs)
  if (manual && !rule.exactHead && !all && !names.size) return
  need(row.preserved,'DELIVERY_PRESERVATION')
  need(gitId(head) && gitId(row.output)?row.output===head || !rule.exactHead && row.preservedAt===head:undefined,'DELIVERY_HEAD')
  if (!all && !names.size) return
  const jobs=Array.isArray(row.jobs)?row.jobs.filter(job=>job?.superseded!==true):[]
  const complete=Array.isArray(row.jobs) && row.jobsComplete===true &&
    jobs.every(job=>text(job?.name) && gitId(job.revision))
  if (!complete) need(undefined,'JOB_UNKNOWN')
  if (all) {
    if (!jobs.length && complete) need(false,'JOB_REQUIRED')
    for (const job of jobs) if (text(job?.name)) names.add(job.name)
  }
  for (const name of names) {
    const matches=jobs.filter(job=>job?.name===name)
    if (matches.length!==1 && complete) need(false,'JOB_REQUIRED',name)
    for (const job of matches) {
      if (job.revoked || job.cancelled || job.passed===false ||
          gitId(head) && gitId(job.revision) && job.revision!==head ||
          ['source','server','target','project'].some(k=>job[k]!=null && job[k]!==row[k]))
        need(false,'JOB_REQUIRED',name)
      else need(job.passed,'JOB_UNKNOWN',name)
    }
  }
}
