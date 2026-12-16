import { readFileSync } from "node:fs";
import { isDeepStrictEqual as equal } from "node:util";
import { pathToFileURL } from "node:url";

function median(values) {
  values.sort((a,b)=>a-b);
  return (values[Math.floor(values.length/2)] + values[Math.floor((values.length-1)/2)])/2;
}

function countsMatch(summary,cases) {
  const counts = summary?.counts;
  const skipped = cases.filter(c=>c.outcome==="SKIP").length;
  return summary?.success===true && counts?.tests===cases.length &&
    counts.failed===0 && counts.cancelled===0 && counts.todo===0 &&
    counts.skipped===skipped && counts.passed===cases.length-skipped;
}

const sameFiles = (a,b)=>Array.isArray(a) && Array.isArray(b) && equal(a.toSorted(),b.toSorted());

const digest = value=>typeof value==="string" && /^[a-f0-9]{64}$/.test(value);
const duration = n=>Number.isFinite(n) && n>=0;
const record = value=>value!==null && typeof value==="object" && !Array.isArray(value);
const list = value=>Array.isArray(value) && value.length>0;
const text = value=>typeof value==="string" && value.length>0;

function validCase(c) {
  if (!text(c?.key) || !["PASS","SKIP"].includes(c.outcome) || !duration(c.ms)) return false;
  let key;
  try { key=JSON.parse(c.key); } catch { return false; }
  return Array.isArray(key) && key.length===3 && key[0]===c.file && list(key[1]) &&
    key[1].every(name=>typeof name==="string") && Number.isSafeInteger(key[2]) && key[2]>0 &&
    JSON.stringify(key)===c.key;
}

export function completeProfile(r) {
  if (r?.complete!==true || !list(r.cases) || !list(r.files) || !list(r.groups) ||
      !r.files.every(text) || !r.cases.every(validCase) ||
      !["node","git","npm","arch","platform"].every(k=>text(r[k])) ||
      !Number.isSafeInteger(r.concurrency) || r.concurrency<1 ||
      typeof r.upgrade!=="boolean" || typeof r.openspec!=="boolean" ||
      !record(r.archives) || !Object.values(r.archives).every(digest) ||
      (r.packageSHA256!==undefined && !digest(r.packageSHA256)) ||
      !record(r.inputs) || !sameFiles(r.files,Object.keys(r.inputs)) || !Object.values(r.inputs).every(digest) ||
      !record(r.durations) || !sameFiles(r.files,Object.keys(r.durations)) || !Object.values(r.durations).every(duration) ||
      !["pack","install","copies"].every(k=>Number.isSafeInteger(r.packages?.[k]) && r.packages[k]>=0) ||
      !["build","prepare","cleanup","total"].every(k=>duration(r.times?.[k])) ||
      !countsMatch(r.summary,r.cases) || new Set(r.cases.map(c=>c.key)).size!==r.cases.length ||
      !sameFiles(r.files,[...new Set(r.cases.map(c=>c.file))])) return false;
  return r.groups.every(g=>g?.complete===true && list(g.files) && sameFiles(g.files,g.order) &&
    countsMatch(g.summary,r.cases.filter(c=>g.files.includes(c.file)))) &&
    sameFiles(r.files,r.groups.flatMap(g=>g.files));
}

export function compareRuns(before,after) {
  const differences = [];
  if (!Array.isArray(before) || !Array.isArray(after)) {
    if (!completeProfile(before) || !completeProfile(after)) differences.push("incomplete");
    for (const key of ["node","platform","arch","git","npm","archives","upgrade","openspec","concurrency"])
      if (before?.[key]===undefined || !equal(before[key],after?.[key])) differences.push(key);
    const outcomes = r=>new Map(Array.isArray(r?.cases) ? r.cases.map(c=>[c?.key,c?.outcome]) : []);
    const old = outcomes(before), current = outcomes(after);
    const missing = [...old.keys()].filter(k=>!current.has(k));
    const changed = [...old.keys()].filter(k=>current.has(k) && old.get(k)!==current.get(k));
    const added = [...current.keys()].filter(k=>!old.has(k));
    if (missing.length || changed.length || added.length) differences.push({missing,changed,added});
    return {comparable:!differences.length,differences,metrics:[before?.times,after?.times]};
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
  if (process.argv.length!==4) throw Error("Укажите два отчёта");
  const result = compareRuns(...process.argv.slice(2).map(readReport));
  console.log(JSON.stringify(result));
  if (!result.comparable) process.exitCode = 1;
}

function readReport(path) {
  const raw = readFileSync(path,"utf8").trim();
  try {
    const report = JSON.parse(raw);
    return report.scenario ? [report] : report;
  } catch {
    return raw.split("\n").map(line=>JSON.parse(line));
  }
}
