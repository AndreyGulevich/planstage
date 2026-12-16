import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { completeProfile } from "../tests/bench/compare.mjs";
import { preparePackage } from "../tests/helpers/package-fixture.mjs";
import { needsPackage, profiles, schedule, suiteFiles } from "./test-suite.mjs";

const reporter = new URL("../tests/bench/test-profile.mjs",import.meta.url).href;
const sha = path=>createHash("sha256").update(readFileSync(path)).digest("hex");

function metadata(root,files) {
  const archives = Object.entries(process.env)
    .filter(([name,value])=>/^PLANSTAGE_\w+_ARCHIVE$/.test(name) && value)
    .map(([name,value])=>[name,sha(value)]);
  return {node:process.version,platform:process.platform,arch:process.arch,
    git:execFileSync("git",["--version"],{encoding:"utf8"}).trim(),
    npm:execFileSync("npm",["--version"],{encoding:"utf8"}).trim(),
    archives:Object.fromEntries(archives),upgrade:!!process.env.PLANSTAGE_ACCEPT_UPGRADE,
    openspec:!!process.env.PLANSTAGE_OPENSPEC_CLI,
    inputs:Object.fromEntries(files.map(file=>[file,sha(join(root,file))]))};
}

export async function runSuite({root=process.cwd(),files,concurrency=4,profilePath,build=false,stdio='inherit',
  tempRoot=tmpdir(),packageRoot=root,prepare,durations}) {
  const start = performance.now();
  if (!files.length || new Set(files).size!==files.length || !Number.isSafeInteger(concurrency) || concurrency<1)
    throw Error("Нужны уникальные файлы и положительное число процессов");
  const env = {...process.env};
  const parentCounters = env.PLANSTAGE_TEST_COUNTS;
  delete env.NODE_TEST_CONTEXT;
  delete env.PLANSTAGE_TEST_PACKAGE;
  delete env.PLANSTAGE_TEST_SHA;
  const children = new Set();
  const detached = process.platform!=="win32";
  let signal;
  function stop(name) {
    signal = name;
    for (const child of children) {
      try {
        if (detached) process.kill(-child.pid,name);
        else child.kill(name);
      } catch (error) { if (error.code!=="ESRCH") throw error; }
    }
  }
  const signals = ["SIGINT","SIGTERM"];
  for (const name of signals) process.on(name,stop);
  function execute(args) {
    return new Promise((done,fail)=>{
      const child = spawn(process.execPath,args,{cwd:root,env,stdio,detached});
      children.add(child);
      child.on("error",fail);
      child.on("close",(code,killed)=>{
        children.delete(child);
        done(killed ? 128+constants.signals[killed] : code ?? 1);
      });
    });
  }
  const temp = mkdtempSync(join(tempRoot,"planstage-run-"));
  env.PLANSTAGE_TEST_TMP = temp;
  const times = {};
  let report;
  try {
    if (profilePath) writeFileSync(profilePath,JSON.stringify({complete:false}));
    if (build) {
      const code = await execute(["scripts/build.mjs","-p","tsconfig.json"]);
      if (code) return code;
    }
    const prepared = performance.now();
    times.build = prepared-start;
    const info = profilePath && metadata(root,files);
    if (prepare ?? (files.length>concurrency && files.filter(f=>needsPackage(root,[f])).length>concurrency)) {
      const dir = join(temp,"installed");
      mkdirSync(dir);
      const {sha256} = preparePackage(packageRoot,dir);
      env.PLANSTAGE_TEST_PACKAGE = dir;
      env.PLANSTAGE_TEST_SHA = sha256;
      if (info) info.packageSHA256 = sha256;
    }
    const batches = durations ? schedule(files,durations,concurrency) : [files];
    const counters = join(temp,"counts");
    if (profilePath) {
      writeFileSync(counters,"");
      env.PLANSTAGE_TEST_COUNTS = counters;
    }
    times.prepare = performance.now()-prepared;
    const results = await Promise.allSettled(batches.map(async (batch,i)=>{
      const events = join(temp,"events-"+i+".json");
      const flags = [
        ...(env.PLANSTAGE_TEST_COUNTS ? ["--import",new URL("../tests/bench/npm-counts.mjs",import.meta.url).href] : []),
        "--test-reporter=spec","--test-reporter-destination=stdout",
        "--test-reporter="+reporter,"--test-reporter-destination="+events];
      const code = await execute(["--test","--test-concurrency="+(durations?1:concurrency),...flags,...batch]);
      if (signal) return {code};
      const {cases,summary,order,finished,durations:measured} = JSON.parse(readFileSync(events,"utf8"));
      const complete = code===0 && finished && summary?.success===true &&
        summary.counts.tests===cases.length && batch.length===Object.keys(measured).length &&
        batch.every(file=>Object.hasOwn(measured,file));
      if (!complete && !code && stdio!=="ignore") console.error("Не получены полные результаты",batch);
      return {code:complete ? 0 : code || 1,cases,measured,group:{files:batch,order,summary,complete}};
    }));
    if (signal) return 128+constants.signals[signal];
    const runs = results.map(result=>{
      if (result.status==="rejected") throw result.reason;
      return result.value;
    });
    const code = runs.find(r=>r.code)?.code ?? 0;
    if (profilePath) {
      const cases = runs.flatMap(r=>r.cases);
      const groups = runs.map(r=>r.group);
      const complete = groups.every(g=>g.complete);
      const counts = {};
      for (const group of groups) for (const [k,v] of Object.entries(group.summary?.counts ?? {}))
        counts[k] = (counts[k] ?? 0)+v;
      const summary = {counts,success:complete};
      const measured = Object.assign({},...runs.map(r=>r.measured));
      // Подготовка выполняется здесь, её уже видит счётчик родительского процесса.
      // Передаём ему только события из дочерних тестов.
      const events = readFileSync(counters,"utf8");
      if (parentCounters) appendFileSync(parentCounters,events);
      const preparedCount = info.packageSHA256 ? 1 : 0;
      const packages = {pack:preparedCount,install:preparedCount,copies:0};
      for (const line of events.split("\n")) if (line) packages[line]++;
      report = {...info,groups,cases,summary,durations:measured,files,concurrency,complete,times,packages};
      if (!complete) return code || 1;
    }
    return code;
  } finally {
    const end = performance.now();
    for (const name of signals) process.off(name,stop);
    rmSync(temp,{recursive:true,force:true});
    times.cleanup = performance.now()-end;
    times.total = performance.now()-start;
    if (report) writeFileSync(profilePath,JSON.stringify(report,null,2));
  }
}

async function main() {
  const args = process.argv.slice(2);
  const all = suiteFiles(process.cwd());
  const groups = profiles(all);
  const option = name=>{
    const i = args.indexOf(name);
    if (i===-1) return;
    if (!args[i+1] || args[i+1].startsWith("--")) throw Error("Нужно значение "+name);
    return args.splice(i,2)[1];
  };
  const flag = name=>args.includes(name) && !!args.splice(args.indexOf(name),1);
  const output = option("--output");
  if (flag("--profile") && !output) throw Error("Укажите --output PATH");
  const group = option("--group");
  const concurrency = Number(option("--workers") ?? 4);
  const timings = option("--timings");
  const history = timings && JSON.parse(readFileSync(timings,"utf8"));
  const durations = completeProfile(history) ? history.durations : undefined;
  if (timings && !durations) console.warn("Нет полного профиля, используется порядок Node");
  let files = all;
  if (flag("--affected")) {
    const {changedPaths,selectTests} = await import("./affected-tests.mjs");
    const base = option("--base");
    const list = flag("--list");
    if (args.length || group || !base) throw Error("Укажите --base REF [--list]");
    const root = process.cwd();
    const changes = changedPaths(root,base);
    const selection = selectTests({files:all,...changes,root});
    if (list) {
      console.log(JSON.stringify(selection,null,2));
      return;
    }
    console.log(selection.reasons.join("\n"));
    files = selection.browser ? [...selection.files,...groups.browser] : selection.files;
    if (selection.documents?.length) {
      if (output) writeFileSync(output,JSON.stringify({complete:false}));
      const {checkDocuments} = await import("./check-document-links.mjs");
      await checkDocuments(root,selection.documents,changes);
      if (!files.length) return;
    }
  } else if (group) {
    if (args.length || !Object.hasOwn(groups,group)) throw Error("Проверьте профиль");
    files = groups[group];
  } else if (args.length) {
    if (args.shift()!=="--files" || args.some(f=>!all.includes(f))) throw Error("Проверьте выбор тестов");
    files = [...new Set(args)];
  }
  process.exitCode = await runSuite({files,durations,concurrency,profilePath:output && resolve(output),build:true});
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) await main();
