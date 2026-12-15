import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {parse} from "yaml";
import * as api from "../../dist/index.js";

const clients=api.coreClients;
function project(t) {
  const root=mkdtempSync(join(tmpdir(),"planstage-clients-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
const targets={
  codex:".agents/skills","codex-desktop":".agents/skills",claude:".claude/skills",
  cursor:".cursor/skills",copilot:".github/skills",gemini:".gemini/skills",
  opencode:".opencode/skills",universal:"skills"
};
test("Восемь явных назначений сохраняют навык без заявления об обнаружении",t=>{
  assert.ok(clients);
  const list=clients.list();
  assert.deepEqual(list.clients.map(c=>c.id).sort(),Object.keys(targets).sort());
  for(const [id,prefix] of Object.entries(targets)) {
    const root=project(t),input={clients:[id]},path=prefix+"/planstage/SKILL.md";
    const view=clients.preview(root,input);
    assert.equal(view.status,"READY",JSON.stringify(view));
    assert.deepEqual(view.files.map(f=>f.path),[path]);
    assert.deepEqual(readdirSync(root),[]);
    assert.equal(view.clients[0].discovery,"UNKNOWN");
    assert.equal(clients.apply(root,{...input,digest:view.digest}).status,"READY");
    const text=readFileSync(join(root,path),"utf8");
    assert.equal(text,readFileSync(new URL("../../skills/planstage/SKILL.md",import.meta.url),"utf8"));
    assert.equal(parse(text.split(/^---$/m)[1]).name,"planstage");
    assert.equal(clients.preview(root,input).files[0].action,"unchanged");
  }
});

test("Отпечаток связан с клиентом, каталогом и его привязкой",t=>{
  const root=project(t),other=project(t),input={clients:["codex"]};
  mkdirSync(join(root,".agents"));
  const {digest}=clients.preview(root,input);
  assert.match(digest,/^[0-9a-f]{64}$/);
  for(const invalid of [[],Array(1),["codex","codex"],["../outside"],["__proto__"],["codex","bad"]])
    assert.equal(clients.preview(root,{clients:invalid}).status,"BLOCKED");
  assert.equal(clients.apply(root,input).status,"BLOCKED");
  assert.equal(clients.apply(root,{...input,digest,path:"../other"}).status,"BLOCKED");
  assert.equal(clients.apply(root,{clients:["codex-desktop"],digest}).status,"BLOCKED");
  assert.equal(clients.apply(other,{...input,digest}).status,"BLOCKED");
  renameSync(join(root,".agents"),join(root,"old"));
  mkdirSync(join(root,".agents"));
  assert.equal(clients.apply(root,{...input,digest}).status,"BLOCKED");
  rmSync(join(root,".agents"),{recursive:true});
  symlinkSync(other,join(root,".agents"),"dir");
  assert.equal(clients.apply(root,{...input,digest}).status,"BLOCKED");
  assert.deepEqual(readdirSync(other),[]);
});

test("Общий путь Codex записывается один раз, ручная правка останавливает всю установку",t=>{
  const root=project(t),input={clients:["claude","codex","codex-desktop"]};
  const view=clients.preview(root,input);
  assert.equal(view.files.length,2);
  const dir=join(root,".agents/skills/planstage"),path=join(dir,"SKILL.md");
  mkdirSync(dir,{recursive:true});
  writeFileSync(path,"Мой текст");
  assert.equal(clients.apply(root,{...input,digest:view.digest}).status,"BLOCKED");
  assert.equal(clients.preview(root,input).status,"BLOCKED");
  assert.deepEqual(readdirSync(root),[".agents"]);
  assert.equal(readFileSync(path,"utf8"),"Мой текст");
  rmSync(path);
  symlinkSync(join(root,"other"),path);
  assert.equal(clients.preview(root,input).status,"BLOCKED");
});

test("Пример из навыка создаёт план, по ID операции восстанавливает тот же результат",t=>{
  const cwd=project(t),bin=fileURLToPath(new URL("../../bin/planstage.mjs",import.meta.url));
  const skill=readFileSync(new URL("../../skills/planstage/SKILL.md",import.meta.url),"utf8");
  const calls=[...skill.matchAll(/^echo '(.+)' \| planstage core (create --preview|create --apply|recover) --json$/gm)];
  const run=([,data,command],view={})=>JSON.parse(execFileSync(process.execPath,[bin,"core",...command.split(" "),"--json"],
    {cwd,input:data.replace("OPERATION_ID",view.operationId).replace("DIGEST",view.digest)}));
  const view=run(calls[0]);
  assert.deepEqual(readdirSync(cwd),[]);
  const result=run(calls[1],view);
  assert.equal(result.plan.version,5);
  assert.deepEqual(run(calls[2],view),result);
});
