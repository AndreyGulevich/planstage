import { readFileSync } from "node:fs";
import { isDeepStrictEqual as equal } from "node:util";
import { pathToFileURL } from "node:url";

function median(values) {
  values.sort((a,b)=>a-b);
  return (values[Math.floor(values.length/2)] + values[Math.floor((values.length-1)/2)])/2;
}

export function compareRuns(before,after) {
  const differences = [];
  if (!Array.isArray(before) || !Array.isArray(after)) {
    for (const r of [before,after]) {
      if (!r.complete || !r.summary?.success || !r.cases?.length || r.cases.length!==r.summary.counts.tests ||
          new Set(r.cases.map(c=>c.key)).size!==r.cases.length) differences.push("incomplete");
    }
    for (const key of ["node","platform","arch","git","npm","archives","upgrade","openspec"])
      if (!equal(before[key],after[key])) differences.push(key);
    const keys = r=>r.cases?.map(c=>JSON.stringify([c.key,c.outcome])).sort();
    if (!equal(keys(before),keys(after))) differences.push("cases");
    return {comparable:!differences.length,differences,metrics:[before.times,after.times]};
  }
  if (!before.length || before.length !== after.length) differences.push("runs");
  for (const key of ["scenario","args","node","git","platform","arch","outcome","stacks"]) {
    if (![...before,...after].every(r=>equal(r[key],before[0]?.[key]))) differences.push(key);
  }
  for (const runs of [before,after]) {
    if (!runs.every(r => r.scenario && r.node && r.git && r.platform && r.arch && Array.isArray(r.args)
      && r.outcome?.length && /^[a-f0-9]{64}$/.test(r.sha256) && runs[0].sha256===r.sha256
      && [r.async,r.sync,r.ms].every(n=>Number.isFinite(n) && n>=0))) differences.push("invalid run");
  }
  const metrics = differences.length ? [] : [before,after].map(runs=>({
    ms:median(runs.map(r=>r.ms)), git:median(runs.map(r=>r.sync+r.async)),
  }));
  return {comparable:!differences.length,differences,metrics};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = compareRuns(...process.argv.slice(2).map(path=>
    readReport(path)));
  console.log(JSON.stringify(result));
  if (!result.comparable) process.exitCode = 1;
}

function readReport(path) {
  const raw = readFileSync(path,"utf8").trim();
  if (raw.startsWith('{"scenario"')) return raw.split("\n").map(line=>JSON.parse(line));
  return JSON.parse(raw);
}
