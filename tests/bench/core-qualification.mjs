import assert from "node:assert/strict";
import {spawnSync,execFileSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";

const pkg=resolve(process.argv[2]);
const {version}=JSON.parse(readFileSync(join(pkg,"package.json"),"utf8"));
for(const git of [false,true]) {
  const cwd=mkdtempSync(join(tmpdir(),"planstage-qualification-"));
  const env={PATH:process.env.PATH,HOME:cwd,GIT_CONFIG_NOSYSTEM:"1",GIT_ALLOW_PROTOCOL:""};
  const id="timer";
  const results=[];
  let falseAllows=0,falseDenials=0,manualShaEdits=0;
  function run(action,mode,input={},expected="READY",confirmation={}) {
    // Учитываем SHA-1 и SHA-256 в данных сценария. Пара из preview передаётся автоматически.
    manualShaEdits+=JSON.stringify(input).match(/\b(?:[a-f0-9]{40}|[a-f0-9]{64})\b/gi)?.length??0;
    const args=[join(pkg,"bin/planstage.mjs"),"core",action,...(mode?["--"+mode]:[]),"--json"];
    const proc=spawnSync(process.execPath,args,{cwd,env,encoding:"utf8",input:JSON.stringify({...input,...confirmation})});
    const {status,...reply}=JSON.parse(proc.stdout);
    assert.equal(proc.status,{READY:0,BLOCKED:1,UNKNOWN:2}[status],proc.stderr);
    results.push({action,mode,expected,status});
    if(expected!==status) {
      if(status==="READY") falseAllows++;
      else falseDenials++;
    }
    return reply;
  }
  function change(action,data={}) {
    const params={id,...data};
    const {operationId,digest}=run(action,"preview",params);
    assert.ok(operationId&&digest,JSON.stringify(results));
    run(action,"apply",params,"READY",{operationId,digest});
  }
  const first={unit:"ST-01"},second={unit:"ST-02"};
  try {
    if(git) {
      execFileSync("git",["init","-qb","main"],{cwd,env});
      mkdirSync(join(cwd,".planstage"));
      writeFileSync(join(cwd,".planstage/core.yaml"),
        "version: 3\nproject: timer\nschema: lightweight\ncoordination: {mode: single-owner, identity: local}\n");
    }
    run("explore");
    change("create",{goal:"Таймер",units:[
      {id:first.unit,kind:"stage",title:"Установить 60 секунд"},
      {id:second.unit,kind:"stage",title:"Проверить показания",dependsOn:[first.unit]}]});
    assert.equal(run("next",null,{id}).next?.id,first.unit);
    change("begin",first);
    const start=results.length;
    run("begin","preview",{id,...second},"BLOCKED");
    run("complete","preview",{id},"BLOCKED");
    change("finish",first);
    assert.equal(run("next",null,{id}).next?.id,second.unit);
    change("begin",second);
    change("finish",second);
    change("complete");
    assert.equal(run("receipt",null,{id}).receipt?.generation,1);
    assert.equal(falseAllows+falseDenials,0,JSON.stringify(results));
    assert.equal(manualShaEdits,0);
    assert.equal(start,6);
    assert.equal(results.length,18);
    console.log(JSON.stringify({version,git,start,falseAllows,falseDenials,manualShaEdits,results}));
  } finally {rmSync(cwd,{recursive:true,force:true});}
}
