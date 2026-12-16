import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {caseResult} from "../qualification/run.mjs";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,relative,resolve} from "node:path";
import {pathToFileURL} from "node:url";

// Сквозная проба установленного пакета. Внешних вызовов Desktop нет.
function packageFiles(dir) {
  return readdirSync(dir,{recursive:true,withFileTypes:true}).filter(entry=>!entry.isDirectory()).map(entry=>{
    const file=relative(dir,join(entry.parentPath,entry.name));
    assert.ok(entry.isFile(),file);
    return file;
  }).sort();
}

const installed=resolve(process.argv[2]);
if (!process.env.PLANSTAGE_ARCHIVE) throw Error("Укажите PLANSTAGE_ARCHIVE");
const bytes=readFileSync(process.env.PLANSTAGE_ARCHIVE);
const trial={environment:"simulation",packageDigest:createHash("sha256").update(bytes).digest("hex")};
const temp=mkdtempSync(join(tmpdir(),"ps-integrated-"));
const pkg=join(temp,"node_modules/planstage");
const root=join(temp,"project");
const id="timer",unit="ST-01";
const cases=[];
function record(scenario,client,actual="READY",options={}) {
  cases.push(caseResult(trial,{scenario,client,policy:"single-owner",actorRole:"owner",
    expected:"READY",actual,...options}));
}
function cli(command,input) {
  const proc=spawnSync(process.execPath,[join(pkg,"bin/planstage.mjs"),"core",command,"--json"],{
    cwd:root,env:{PATH:process.env.PATH,HOME:root},input:JSON.stringify(input),encoding:"utf8"});
  assert.equal(proc.status,0,proc.stdout+proc.stderr);
  return JSON.parse(proc.stdout);
}
try {
  writeFileSync(join(temp,"package.json"),'{"private":true}');
  writeFileSync(join(temp,"candidate.tgz"),bytes);
  execFileSync("npm",["install","--offline","--no-audit","--no-fund","--ignore-scripts","--omit=peer","./candidate.tgz"],{cwd:temp});
  const files=packageFiles(pkg);
  assert.deepEqual(packageFiles(installed),files);
  for (const file of files)
    assert.ok(readFileSync(join(pkg,file)).equals(readFileSync(join(installed,file))),"Файл отличается от архива: "+file);
  const {createPlanStageCore,version}=await import(pathToFileURL(join(pkg,"dist/index.js")));
  mkdirSync(join(root,".planstage"),{recursive:true});
  writeFileSync(join(root,".planstage/core.yaml"),
    "version: 3\nproject: timer\ncoordination: {mode: single-owner, identity: local}\n");
  let calls=0,lookups=0,queued;
  const desktop={
    probe:()=>({profileHash:"test",canImplement:true,canOpen:true,canDiscuss:true,canPlan:false}),
    read:thread=>({id:thread,cwd:root,status:{type:"idle"}}),
    confirmIntent:async(thread,intent)=>thread==="bound"&&intent==="implement",
    enqueue(thread,operationId) {
      calls++;
      queued={thread,operationId};
      throw Error("Ответ потерян");
    },
    lookup(thread,operationId) {
      lookups++;
      assert.deepEqual(queued,{thread,operationId});
      return {status:"READY",queueId:"one"};
    }
  };
  const open=(actor="local")=>createPlanStageCore({root,actor:{id:actor},desktop});
  const api=open();
  const creation={action:"create",id,goal:"Таймер",units:[{id:unit,kind:"stage",title:"Установить 60 секунд"}]};
  const create=await api.preview(creation);
  assert.equal((await api.apply({...creation,operationId:create.operationId,digest:create.digest})).status,"READY");
  const paths={codex:".agents/skills","codex-desktop":".agents/skills",claude:".claude/skills",
    cursor:".cursor/skills",copilot:".github/skills",gemini:".gemini/skills",opencode:".opencode/skills",universal:"skills"};
  const install={tool:"clients",mode:"preview",clients:Object.keys(paths)};
  const exportView=await api.tools(install);
  assert.equal((await api.tools({...install,mode:"apply",operationId:exportView.operationId,digest:exportView.digest})).status,"READY");
  const skill=readFileSync(join(pkg,"skills/planstage/SKILL.md"),"utf8");
  assert.match(skill,/planstage core list --json/);
  assert.match(skill,/`next`.*`context`.*`begin`/);
  assert.equal(exportView.files.length,7);
  for(const [client,prefix] of Object.entries(paths)) {
    assert.equal(readFileSync(join(root,prefix,"planstage/SKILL.md"),"utf8"),skill);
    record("export-read",client);
    if(client==="universal") continue;
    const target=exportView.clients.find(row=>row.id===client);
    for(const key of ["discovery","execution"]) {
      assert.equal(target[key],"UNKNOWN");
      record(key,client,target[key],{reasons:["NOT_RUN"],limitations:["REAL_CLIENT_NOT_TESTED"]});
    }
  }
  assert.equal(cli("list",{}).plans[0].id,id);
  const next=cli("next",{id}).next;
  assert.equal(next.id,unit);
  const scope={id,unit:next.id,operation:"begin"};
  const request={tool:"desktop",mode:"preview",thread:"bound",intent:"execute",id,unit};
  const view=await api.tools(request);
  assert.equal(view.status,"READY",JSON.stringify(view.reasons));
  assert.equal(view.capabilities.plan.available,false);
  assert.match(view.text,/ST-01/);
  for(const item of [await api.read({...scope,action:"evaluate"}),cli("evaluate",scope),
    cli("context",{id,unit,mode:"adaptive"}),view.decision]) {
    assert.equal(item.status,"READY");
    assert.equal(item.coordination.claimRequired,false);
    assert.equal(item.coordination.owner,"local");
  }
  record("ST-01","api");
  record("ST-01","cli");
  const original=cli("status",{id}).revisions;
  const refusal=await open("other").tools(request);
  assert.equal(refusal.status,"BLOCKED");
  assert.ok(refusal.reasons.some(r=>r.code==="NOT_OWNER"));
  assert.equal((await open("other").read({...scope,action:"evaluate"})).status,"BLOCKED");
  record("ST-01","desktop",refusal.status,{expected:"BLOCKED",actorRole:"other",reasons:["NOT_OWNER"]});
  const {digest,operationId}=view;
  const confirmed={...request,mode:"apply",operationId,digest};
  assert.notEqual((await open("other").tools(confirmed)).status,"READY");
  assert.equal(calls,0);
  assert.deepEqual(cli("status",{id}).revisions,original);
  assert.equal((await api.tools(confirmed)).status,"UNKNOWN");
  assert.notEqual((await open("other").recover({operationId})).status,"READY");
  const pending=await open().recover({operationId});
  assert.equal(pending.phase,"external");
  const outcome=await open().recover({operationId,digest:pending.digest});
  assert.equal(outcome.outcome.queueId,"one");
  assert.deepEqual(await open().tools(confirmed),JSON.parse(JSON.stringify(outcome)));
  assert.deepEqual([calls,lookups],[1,1]);
  record("ST-01","desktop",outcome.status,{effects:calls});
  record("send","codex-desktop","UNKNOWN",{reasons:["NOT_RUN"],limitations:["REAL_SEND_NOT_TESTED"]});
  console.log(JSON.stringify({version,unit,owner:"READY",other:"BLOCKED",canPlan:false,calls,lookups,cases}));
} finally {rmSync(temp,{recursive:true,force:true});}
