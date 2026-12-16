import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { suiteFiles } from "./test-suite.mjs";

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

export async function runSuite({root=process.cwd(),files,concurrency=4,profilePath,build=false,stdio='inherit'}) {
  const start = performance.now();
  if (!files.length || new Set(files).size!==files.length || !Number.isSafeInteger(concurrency) || concurrency<1)
    throw Error("Нужны уникальные файлы и положительное число процессов");
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const children = new Set();
  let signal;
  function stop(name) {
    signal = name;
    for (const child of children) child.kill(name);
  }
  const signals = ["SIGINT","SIGTERM"];
  for (const name of signals) process.on(name,stop);
  function execute(args) {
    return new Promise((done,fail)=>{
      const child = spawn(process.execPath,args,{cwd:root,env,stdio});
      children.add(child);
      child.on("error",fail);
      child.on("close",(code,killed)=>{
        children.delete(child);
        done(killed ? 128+constants.signals[killed] : code ?? 1);
      });
    });
  }
  const temp = mkdtempSync(join(tmpdir(),"planstage-run-"));
  const times = {};
  let report;
  try {
    if (profilePath) writeFileSync(profilePath,JSON.stringify({complete:false}));
    if (build) {
      const code = await execute(["node_modules/typescript/bin/tsc","-p","tsconfig.json"]);
      if (code) return code;
    }
    const prepared = performance.now();
    times.build = prepared-start;
    const info = profilePath && metadata(root,files);
    const events = join(temp,"events.json");
    const flags = profilePath ? ["--test-reporter=spec","--test-reporter-destination=stdout",
      "--test-reporter="+reporter,"--test-reporter-destination="+events] : [];
    times.prepare = performance.now()-prepared;
    const code = await execute(["--test","--test-concurrency="+concurrency,...flags,...files]);
    if (signal) return 128+constants.signals[signal];
    if (profilePath) {
      const group = JSON.parse(readFileSync(events,"utf8"));
      const complete = code===0 && group.summary?.success===true &&
        group.summary.counts.tests===group.cases.length && files.every(f=>group.cases.some(c=>c.file===f));
      report = {...info,...group,files,concurrency,complete,times};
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

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const args = process.argv.slice(2);
  const all = suiteFiles(process.cwd());
  const profile = args[0]==="--profile" && args.shift();
  const output = args[0]==="--output" && args.splice(0,2)[1];
  if (profile && !output) throw Error("Укажите --output PATH");
  const files = args.length ? args[0]==="--files" && args.slice(1) : all;
  if (!files || files.some(f=>!all.includes(f))) throw Error("Проверьте выбор тестов");
  process.exitCode = await runSuite({files,profilePath:output && resolve(output),build:true});
}
