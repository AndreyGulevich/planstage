import fs from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import { sections } from "../helpers/sections.mjs";

const pkg = resolve(process.argv[2] ?? ".");
const cli = join(pkg, "bin/planstage.mjs");
let reads, insideFullRead = false;
const { readFileSync, readSync } = fs;
fs.readFileSync = (path, ...args) => {
  let result;
  insideFullRead = true;
  try { result = readFileSync(path,...args); } finally { insideFullRead = false; }
  if (reads && String(path).endsWith(".md")) {
    reads.full++;
    reads.bytes += Buffer.byteLength(result);
  }
  return result;
};
fs.readSync = (...args) => {
  const n = readSync(...args);
  if (reads && !insideFullRead) { reads.partial++; reads.prefix += n; }
  return n;
};
syncBuiltinESMExports();
const { version, createPlanStage, initProject } = await import(pathToFileURL(join(pkg,"dist/index.js")));
const legacy = version === "0.1.0";
async function measure(name, task, repeats = 30) {
  await task();
  const times = [];
  let output;
  for (let i=0; i<repeats; ++i) {
    reads = {full:0, bytes:0, partial:0, prefix:0};
    const start = performance.now();
    output = await task();
    times.push(performance.now()-start);
  }
  times.sort((a,b)=>a-b);
  console.log(JSON.stringify({version,node:process.version,name,commands:output.length,
    repeats, median:+((times[Math.floor((repeats-1)/2)]+times[Math.floor(repeats/2)])/2).toFixed(2),
    ...(repeats === 30 && {p95:+times[28].toFixed(2)}),response:Buffer.byteLength(JSON.stringify(output)),
    ...(name.includes("CLI") ? {} : reads)}));
  reads = undefined;
}
for (const [size,count,shape] of [[1,2,"chain"],[50,5,"fan"],[200,50,"chain"]]) {
  const root = fs.mkdtempSync(join(tmpdir(),"planstage-bench-"));
  const run = (bin,...args) => execFileSync(bin,args,{cwd:root,encoding:"utf8"}).trim();
  try {
    run("git","init","-qb","main");
    run("git","-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","init","--allow-empty");
    if (["0.13.0","0.13.1","0.14.0","0.15.0","0.16.0-alpha.2"].includes(version)) {
      const {installLegacy} = await import("../helpers/legacy-setup.mjs");
      installLegacy(root,{schema:"strict"});
    } else await initProject(root,{schema:"strict",agents:[]});
    const api = createPlanStage({root});
    const id = "PLAN-20261213-BENCH";
    const text = api.render({id,title:"Таймер",sections:sections(count,null,shape)});
    fs.writeFileSync(join(root,"docs/plans/active/bench.md"),text);
    for(let i=1;i<size;++i) fs.writeFileSync(join(root,"docs/plans/completed",i+".md"),
      text.replace(id,id+i).replace("active","completed")+"\n"+"x".repeat(65536));
    await measure(size+" API read",()=>[api.read(id,"goal")]);
    await measure(size+" API workflow",async()=>{
      if (legacy) {
        const graph = await api.graph(id);
        const step = graph.nodes.find(n=>!n.blocked.length);
        assert.equal(step.id,"ST-01");
        const details = ["goal","scope","requirements","checks","traceability"].map(key=>api.read(id,key));
        for(const [i,s] of ["Пауза","Раунд","FR-01","CHECK-01","ST-01"].entries()) assert.ok(details[i].text.includes(s));
        return [graph,...details];
      }
      const next = await api.verifiedNext(id);
      assert.equal(next.next,"ST-01");
      const context = await api.verifiedContext(id,next.next,next);
      assert.equal(context.status,"READY");
      for (const s of ["Пауза","Раунд","FR-01","CHECK-01","ST-01"]) assert.ok(JSON.stringify(context).includes(s));
      return [next,context];
    });
    const command = (...args) => JSON.parse(run(process.execPath,cli,...args,"--json"));
    for (const [name, ...args] of [["read","goal"],["status"],["roadmap"]]) {
      const task = () => [command(name, id, ...args)];
      if (size === 200) await measure(size+" CLI "+name, task, 7);
      if (size === 200 || name === "read") await measure(size+" CLI "+name, task);
    }
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
}
