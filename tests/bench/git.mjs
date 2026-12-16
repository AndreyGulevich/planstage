import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";

const {values,positionals} = parseArgs({allowPositionals:true,options:{
  runs:{type:"string",default:"1"},stacks:{type:"boolean",default:false},
}});
const runs = Number(values.runs);
assert.ok(Number.isSafeInteger(runs) && runs>0 && positionals.length===1);
const home = resolve(positionals[0],"../..");
assert.equal(resolve(positionals[0]),join(home,"node_modules/planstage"));
const pkg = JSON.parse(readFileSync(join(home,"package-lock.json"))).packages["node_modules/planstage"];
assert.ok(pkg.resolved.startsWith("file:"));
const bytes = readFileSync(resolve(home,decodeURI(pkg.resolved.slice(5))));
assert.equal(pkg.integrity,"sha512-"+createHash("sha512").update(bytes).digest("base64"));
const sha256 = createHash("sha256").update(bytes).digest("hex");
const git = execFileSync("git",["--version"],{encoding:"utf8"}).trim();

for (let i=0; i<runs; i++) {
  const cwd = mkdtempSync(join(home,"bench-"));
  try {
    cpSync(resolve(import.meta.dirname,"../../examples/delivery"),join(cwd,"delivery"),{recursive:true});
    const counts = join(cwd,"counts");
    const env = {PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,TEMP:cwd,TMP:cwd,GIT_ALLOW_PROTOCOL:"",
      GIT_CONFIG_NOSYSTEM:"1",PLANSTAGE_GIT_COUNTS:counts,PLANSTAGE_GIT_STACKS:values.stacks?"1":""};
    const start = performance.now();
    const output = execFileSync(process.execPath,["--import",new URL("./git-counts.mjs",import.meta.url).href,
      "delivery/run.mjs"],{cwd,env,encoding:"utf8"});
    const ms = performance.now()-start;
    const {schema,plans} = JSON.parse(output);
    assert.deepEqual(plans.map(p=>p.status),["READY","READY","READY"]);
    assert.equal(new Set(plans.map(p=>p.id)).size,3);
    const outcome = plans.map(({strategy,status,beforeMerge})=>({schema,strategy,status,beforeMerge}));
    const report = JSON.parse(readFileSync(counts));
    assert.ok(report.sync+report.async>0);
    console.log(JSON.stringify({scenario:"delivery",args:[],node:process.version,platform:process.platform,
      arch:process.arch,git,sha256,ms,stacks:values.stacks,outcome,...report}));
  } finally { rmSync(cwd,{recursive:true,force:true}); }
}
