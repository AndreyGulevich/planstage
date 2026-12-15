import { realpathSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { revision } from "../../dist/markdown/entities.mjs";
import { planTitles } from "../../dist/markdown/sections.mjs";
import { render } from "../../dist/markdown/render.js";

export function legacyManifest({write,read},version="0.3.2") {
  const templates=["docs","sdk"].map(scope=>scope+"/plans/active/_feature-template.md");
  write(".planstage/manifest.json",JSON.stringify({
    format:1,version,hashes:Object.fromEntries(templates.map(path=>[path,revision(read(path))]))
  },null,2)+"\n");
}

export function legacy(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "delivery-test-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, {cwd:root, encoding:"utf8"}).trim();
  const plumbing = (args, input, env = {}) =>
    execFileSync("git", args, {cwd:root, input, encoding:"utf8", env:{...process.env,...env}}).trim();
  const blob = body => {
    if (!Buffer.isBuffer(body)) return plumbing(["hash-object","-w","--stdin"],body);
    // Большие двоичные объекты могут заблокировать синхронный stdin Git.
    const file=join(root,".git","fixture-blob");
    writeFileSync(file,body,{flag:"wx"});
    try { return git("hash-object","-w","--no-filters",file); }
    finally { rmSync(file); }
  };
  const commitTree = (tree,parent) => git("commit-tree",tree,"-p",parent,"-m","synthetic snapshot");
  const saveLinks = links => {
    for (const [path,target] of Object.entries(links))
      git("update-index","--add","--cacheinfo","120000,"+blob(target)+","+path);
    git("commit","-qm","Git links");
    // У некоторых сред нет разрешения создавать ссылки на диске.
    git("update-index","--skip-worktree","--",...Object.keys(links));
    return git("rev-parse","HEAD");
  };
  const editTree = (ref, rows) => {
    const env={GIT_INDEX_FILE:join(root,".git","test-index")};
    plumbing(["read-tree",ref],undefined,env);
    plumbing(["update-index","--index-info"],rows.join("\n")+"\n",env);
    return plumbing(["write-tree"],undefined,env);
  };
  const write = (file, body) => {
    mkdirSync(dirname(join(root,file)), { recursive:true });
    writeFileSync(join(root,file),body);
  };
  const read = path => readFileSync(join(root,path),"utf8");
  const save = () => { git("add", "."); git("commit", "-qm", "snapshot"); return git("rev-parse","HEAD"); };
  git("init","-qb","next");
  git("config","user.name","Test");
  git("config","user.email","test@example.invalid");
  const config = ".planstage/config.yaml";
  write(config, `version: 1
schema: enterprise
git: {base: origin/next, target: refs/heads/next}
workflow: {delivery: mr}
provider: {type: gitlab}
scopes:
  clients: {plans: docs/plans, template: docs/plans/active/_feature-template.md}
  sdk: {plans: sdk/plans, template: sdk/plans/active/_feature-template.md, format: sdk}
`);
  const body = planTitles.map(title=>"## "+title+"\r\n\r\n").join("");
  const files = [];
  for (const [prefix,scope] of [["docs","clients"],["sdk","sdk"]]) {
    const path = prefix+"/plans/active/"+scope+".md";
    files.push(path);
    const header = scope === "sdk" ? "kind: guide\r\nscope: execution-plans" : "kind: exec-plan\r\nscope: repository";
    const text = "\uFEFF---\r\n"+header+"\r\n---\r\n\r\n# Test\r\n\r\n";
    const fields = "- **Вид плана:** feature\r\n- **ID:** PLAN-20261213-"+scope.toUpperCase()+"\r\n- **"+
      (scope === "sdk" ? "Состояние работы" : "Статус")+":** active\r\n\r\n| Поле | Значение |\r\n| --- | --- |\r\n| Стадия работы | Draft |\r\n| Планирование | codex/plan-"+scope+" |\r\n\r\n";
    const document = text+(scope==="sdk" ? fields.slice(0,fields.indexOf("|"))+body.replace("## 2.",fields.slice(fields.indexOf("|"))+"## 2.") : body.replace("## 2.",fields+"## 2."));
    write(prefix+"/plans/active/_feature-template.md", text+body);
    write(prefix+"/plans/active/README.md","[Test]("+scope+".md)\n");
    if (scope === "sdk") for (const [file,part] of render(path,document)) write(file,part);
    else write(path,document);
  }
  write("docs/feature-assets/old.bin",Buffer.from([255,0,1]));
  const head = save();
  return {root,git,plumbing,blob,commitTree,editTree,write,read,save,saveLinks,config,head,files};
}

export const mapping = ({config,plans}) => ({config,plans:plans.filter(p=>p.feature).map(({id,scope,path,revision})=>({
  id,scope,path,revision,reason:"Выбор владельца",strategy:{delivery:"mr",target:"next"}
}))});
