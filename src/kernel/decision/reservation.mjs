import { activeTree, current, descendants, own, requiredWork, text } from './common.mjs'

const intersects = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
const overlaps = (reserved, area) => reserved.some(a => area.some(b => intersects(a, b)))
// Сначала упорядочиваем диакритику, затем раскрываем сочетания (например, ß → SS).
// Буква ı без точки не входит в пару i/I при стандартном сравнении Unicode.
const fold = path => path.normalize('NFD').split('ı').map(s => s.toLowerCase().toUpperCase()).join('ı').normalize('NFC')

function normalized(paths, out) {
  if (!Array.isArray(paths) || !paths.length) {
    out.unknown('PATHS_UNKNOWN', 'Не подтверждена область файлов')
    return []
  }
  const normalized = new Set()
  for (const raw of paths) {
    const path = text(raw) ? raw.normalize('NFC').replaceAll('\\', '/') : ''
    const parts = path.split('/').filter(p => p && p !== '.')
    if (!parts.length || parts.includes('..') || /^(?:[A-Za-z]:|\/)|\0/.test(path)) {
      out.block('PATH_INVALID', 'Недопустимый путь резерва')
    } else normalized.add(parts.join('/'))
  }
  return [...normalized].sort()
}

function paths(plan, unit, out, tree) {
  const required = new Set(requiredWork(plan, unit, tree).required)
  const rows = descendants(plan, unit, tree).filter(row => row.paths?.length || required.has(row))
  if (!rows.length) return normalized([], out)
  return [...new Set(rows.flatMap(row => normalized(row.paths, out)))].sort()
}

export function reservation(input, out, c, lineage) {
  const { action, actor, unit, facts, plan } = input
  const registry = facts.registry
  const update = ['claim', 'assign', 'release'].includes(action)
  if (c.registry === 'none') {
    if (update) out.block('REGISTRY_DISABLED', 'Резервирование отключено')
    return
  }
  if (!update && !['implement', 'resume', 'write', 'accept', 'complete'].includes(action)) return
  if (action === 'write' && unit == null) return
  if (!current(registry, input.now, out, 'REGISTRY_UNAVAILABLE') || registry.complete === false) {
    if (registry?.complete === false) out.unknown('REGISTRY_INCOMPLETE', 'Нужен полный снимок реестра')
    return
  }
  if (registry.frozen || registry.phase && registry.phase !== 'active') out.block('REGISTRY_FROZEN', 'Реестр закрыт для записи')
  if (!Number.isSafeInteger(registry.version) || registry.version < 0 || !Array.isArray(registry.entries)) {
    return out.unknown('REGISTRY_INVALID', 'Нет версии или записей реестра')
  }
  const belongs = e => e.project === plan.project && e.plan === plan.id && e.generation === plan.generation
  if (['complete', 'accept'].includes(action)) {
    const ids = input.relevant ?? new Set(descendants(plan, unit).map(u => u.id))
    if (registry.entries.some(e => belongs(e) && (unit == null && !input.relevant || ids.has(e.unit)) && !e.advisory)) {
      out.block('ACTIVE_RESERVATION', 'Освободите действующие резервы')
    }
    return
  }
  if (!lineage.length) return
  const item = c.exclusivity === 'stage' ? lineage.find(u => u.kind === 'stage') ?? lineage[0] : lineage[0]
  const ancestors = lineage.slice(lineage.indexOf(item) + 1).map(u => u.id)
  const exact = registry.entries.find(e => belongs(e) && e.unit === item.id)
  const mine = e => e.actor === actor?.id && (e.workspace ?? null) === (actor?.workspace ?? null) &&
    (e.principal ?? null) === (actor?.principal ?? null) && (e.source ?? 'local') === (actor?.source ?? 'local') &&
    (e.server ?? null) === (actor?.server ?? null)
  if (action === 'release') {
    if (!exact || !mine(exact)) out.block('RELEASE_DENIED', 'Нет своего назначения на эту единицу')
    return { previous: exact }
  }
  if (c.mode === 'planned' && own(c.planned, item.id) !== actor?.id) out.block('NOT_PLANNED', 'Исполнитель не назначен планом')
  if (action === 'claim' && (c.mode === 'coordinator' || c.exclusivity === 'none' && !c.claimRequired)) {
    out.block('CLAIM_DENIED', 'Самостоятельный захват запрещён')
  }
  const advisory = c.exclusivity === 'advisory'
  const conflict = advisory ? out.warn : out.block
  const tree = c.exclusivity === 'files' ? activeTree(plan) : undefined
  const area = tree ? paths(plan, item.id, out, tree) : []
  // В реестре сохраняем написание путей. Старые снимки без правила сравнения
  // позволяют принять решение, только когда оно не зависит от регистра.
  const folded = registry.caseSensitive === true ? undefined : area.map(fold)
  const stale = e => e.revision !== out.revision || !out.matchesPolicy(e.policyDigest)
  const replacing = action === 'assign' && exact && stale(exact)
  let covered = false
  for (const e of registry.entries) {
    if (e === exact && replacing) continue
    const parent = belongs(e) && (item.id === e.unit || ancestors.includes(e.unit))
    if (!update && parent && mine(e)) {
      covered = true
      if (stale(e)) out.block('STALE_ASSIGNMENT', 'Назначение устарело')
      continue
    }
    if (parent || belongs(e) && e.ancestors?.includes(item.id)) conflict('UNIT_BUSY', 'Единица или её предок уже заняты', item.id)
    if (area.length) {
      const reserved = normalized(e.paths, out)
      // Прежняя запись могла содержать только собственные пути этапа.
      if (belongs(e) && tree.get(e.unit)?.length) reserved.push(...paths(plan, e.unit, out, tree))
      const exactPath = overlaps(reserved, area)
      if (exactPath || folded && overlaps(reserved.map(fold), folded)) {
        if (exactPath || registry.caseSensitive === false) conflict('PATH_BUSY', 'Файлы пересекаются с действующим резервом')
        else out.unknown('PATH_CASE_UNKNOWN', 'Неизвестно, различает ли хранилище регистр путей')
      }
    }
  }
  if (!update && c.claimRequired && !covered) out.block('CLAIM_REQUIRED', 'Требуется действующее назначение')
  if (!covered && !replacing && c.limit && registry.entries.length >= c.limit) out.block('SLOT_LIMIT', 'Нет свободного места для исполнения')
  return { unit: item.id, paths: area, ancestors, advisory, previous: replacing ? exact : undefined }
}

// Утверждённое дерево v6 — единственный источник области. Произвольный
// список путей или предков из команды не может сузить защиту.
import {executableUnits} from "../document.mjs";
import {pathParts} from "../../config/roots.mjs";
import {digest} from "../hash.mjs";

export function leaseScope(graph,unit,exclusivity,check,verifyPath) {
  check(graph?.version===6 && Array.isArray(graph.units),"REVISION_SNAPSHOT","UNKNOWN");
  const result=executableUnits(graph);
  check(result.status==="READY","TASK_BINDING");
  const {units,stages,executable}=result.value;
  check(units.has(unit),"UNIT_UNKNOWN");
  const target=exclusivity==="stage"?stages.get(unit)??unit:unit;
  function ancestors(id) {
    const chain=[];
    for(let parent=units.get(id).parent;parent;parent=units.get(parent).parent) chain.push(parent);
    return chain;
  }
  const rows=graph.units.filter(row=>row.id===target||ancestors(row.id).includes(target));
  const members=rows.map(row=>row.id).sort();
  const pathsComplete=rows.every(row=>!executable.has(row.id)||row.paths?.length);
  const paths=new Set();
  for(const row of rows) {
    if(exclusivity==="files" && executable.has(row.id)) check(row.paths?.length,"PATHS_UNKNOWN","UNKNOWN");
    for(const raw of row.paths??[]) {
      let path;
      try {
        pathParts(raw);
        path=raw.normalize("NFC");
        if(exclusivity==="files") {
          verifyPath(raw);
          if(path!==raw) verifyPath(path);
        }
      } catch {check(false,"PATH_INVALID");}
      paths.add(path);
    }
  }
  if(exclusivity==="files") check(paths.size,"PATHS_UNKNOWN","UNKNOWN");
  const tree=rows.map(({id,parent,kind,paths=[]})=>({id,parent,kind,paths:[...paths].sort()}))
    .sort((a,b)=>a.id<b.id?-1:1);
  return {unit:target,ancestors:ancestors(target),members,paths:[...paths].sort(),
    pathsComplete:pathsComplete && paths.size>0,tree:digest(tree)};
}

export function leaseConflict(entries,expected,scope,coordination,caseSensitive,check) {
  for(const entry of entries) {
    const other=entry.scope;
    if(entry.expected.id===expected.id && entry.expected.generation===expected.generation)
      check(!scope.members.includes(other.unit)&&!other.members.includes(scope.unit),"UNIT_BUSY");
    if(coordination.exclusivity==="files") {
      check(other.paths.length,"PATHS_UNKNOWN","UNKNOWN");
      check(!overlaps(scope.paths,other.paths),"PATH_BUSY");
      if(!caseSensitive||!entry.caseSensitive)
        check(!overlaps(scope.paths.map(fold),other.paths.map(fold)),"PATH_BUSY");
    }
  }
  check(!coordination.limit||entries.length<coordination.limit,"SLOT_LIMIT");
}

export function pathsIntersect(left,right,caseSensitive=false) {
  const canonical=path=>caseSensitive?path.normalize("NFC"):fold(path);
  return overlaps(left.map(canonical),right.map(canonical));
}
