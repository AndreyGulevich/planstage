import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export function suiteFiles(root) {
  return readdirSync(join(root,"tests/e2e"),{withFileTypes:true})
    .filter(entry=>entry.isFile() && entry.name.endsWith(".test.mjs") && entry.name!=="upgrade.test.mjs")
    .map(entry=>"tests/e2e/"+entry.name).sort();
}

// Учитываем и косвенный импорт packed из общих сценариев.
export function needsPackage(root,files) {
  const visited = new Set();
  function needs(file) {
    if (visited.has(file)) return false;
    visited.add(file);
    if (file===resolve(root,"tests/helpers/packed.mjs")) return true;
    const source = readFileSync(file,"utf8");
    for (const [,specifier] of source.matchAll(/(?:from\s*|import\s*\(?\s*)["'](\.[^"']+)["']/g)) {
      const target = resolve(dirname(file),specifier);
      if (target.startsWith(resolve(root,"tests")+sep) && existsSync(target) && needs(target)) return true;
    }
    return false;
  }
  return files.some(file=>needs(resolve(root,file)));
}

export function profiles(files) {
  const match = names=>files.filter(file=>names.some(name=>file==="tests/e2e/"+name+".test.mjs"));
  const unit = match(["core-decision","bench-metrics"]);
  const core = files.filter(file=>file.startsWith("tests/e2e/core-"));
  const pkg = match(["standalone","core-installed","installation","public-api","public-upgrade","package-fixture","release"]);
  const named = new Set([...core,...unit,...pkg]);
  return {unit,core,package:pkg,integration:files.filter(file=>!named.has(file)),browser:["tests/browser/core.test.mjs"]};
}

export function schedule(files,durations,workers) {
  if (!Number.isSafeInteger(workers) || workers<1 || !files.length || new Set(files).size!==files.length)
    throw Error("Проверьте число процессов и опись");
  const count = Math.min(workers,files.length);
  const weights = files.map(file=>durations?.[file]).filter(ms=>Number.isFinite(ms) && ms>0);
  if (!weights.length) return Array.from({length:count},(_,i)=>
    files.slice(Math.floor(i*files.length/count),Math.floor((i+1)*files.length/count)));
  const fallback = weights.sort((a,b)=>a-b)[Math.floor(weights.length/2)];
  const weight = file=>Number.isFinite(durations[file]) && durations[file]>0 ? durations[file] : fallback;
  const loads = Array(count).fill(0);
  const groups = loads.map(()=>[]);
  for (const file of files.toSorted((a,b)=>weight(b)-weight(a) || (a<b?-1:1))) {
    const index = loads.indexOf(Math.min(...loads));
    groups[index].push(file);
    loads[index] += weight(file);
  }
  return groups;
}
