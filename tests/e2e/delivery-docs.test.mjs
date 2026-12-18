import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve, join, dirname, basename } from "node:path";
import { emptyProject, manifest, project, legacyProject, temp } from "../helpers/packed.mjs";
import { installed } from "../helpers/scenario.mjs";
import { sections } from "../helpers/sections.mjs";
import { codeBlocks } from "../helpers/doc-examples.mjs";

const argsOf=line=>line.slice(10).replaceAll("'","").split(" ");

for(const guide of ["docs/plan-delivery.md","docs/plan-delivery.ru.md"]) test("Примеры create из "+guide,async()=>{
  const text=readFileSync(guide,"utf8");
  for (const [,url] of text.matchAll(/\]\(([^)#]+)\)/g))
    if(!/^https?:/.test(url)) assert.ok(existsSync(resolve(dirname(guide),url)),url);
  const {cwd,run}=project();
  const path=join(cwd,".planstage/config.yaml");
  const config=readFileSync(path,"utf8")+text.match(/```yaml\n(planDelivery:[\s\S]*?)```/)[1];
  writeFileSync(path,config);
  const api=(await installed()).createPlanStage({root:cwd});
  const commands=text.split("## enterprise")[0].match(/^planstage create .*$/gm);
  const expected=[
    {delivery:"commit",target:"main"},
    {delivery:"mr",target:"main",epic:"epic/team",epicMerge:"mr"},
    {delivery:"commit",target:"main",epic:"epic/solo",epicMerge:"git"}
  ];
  assert.equal(commands.length,3);
  assert.match(run(["create","--help"]).help,/--composition/);
  for (const [i,line] of commands.entries()) {
    const args=argsOf(line);
    const preview=run([...args,"--dry-run"]);
    assert.equal(preview.status,"READY");
    const plan=run(args);
    assert.equal(plan.localRevision,preview.localRevision);
    assert.deepEqual(api.model(plan.id).plan.strategy,expected[i]);
    assert.equal(api.model(plan.id).plan.schemaVersion,4);
  }
  assert.equal(readFileSync(path,"utf8"),config);
  assert.equal(api.list().length,3);
});

for (const guide of ["docs/plan-delivery.md", "docs/plan-delivery.ru.md"]) {
  test("Локальная ветка эпика для claim по " + guide, async () => {
    const {cwd,git,run} = project();
    const config = join(cwd, ".planstage/config.yaml");
    const policy = codeBlocks(guide, "yaml").find(block => block.startsWith("planDelivery:"));
    assert.ok(policy,guide + " → planDelivery");
    writeFileSync(config, readFileSync(config, "utf8") + policy + "\n");
    const lines = codeBlocks(guide, "sh").flatMap(block => block.split("\n"));
    const create = lines.find(line => line.startsWith("planstage create ") && line.includes("epic/team"));
    assert.ok(create,guide + " → create epic/team");
    const {limits,evidence,traceability,...standard} = sections(2);
    const {id,localRevision} = run([...argsOf(create),"--sections",JSON.stringify(standard)]);
    const {managed} = (await installed()).createPlanStage({root:cwd});
    const target = "epic/team";
    git("update-ref","refs/remotes/origin/" + target,"HEAD");
    git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","--allow-empty","-qm","Advance main");
    assert.equal((await managed.publishBasis({plan:id,revision:localRevision})).status,"READY");
    const choice = await managed.available({plan:id});
    assert.equal(choice.next,"ST-01");
    const request = {plan:id,stage:choice.next,revision:choice.revision};
    const {actor,operationId,status,reasons} = await managed.claim(request);
    assert.equal(status,"UNKNOWN");
    assert.deepEqual(reasons,["WRITE_UNCERTAIN"]);
    const operations = await managed.operations();
    assert.equal(operations.status,"READY");
    assert.equal(operations.operations.find(op => op.operationId === operationId)?.state,"pending");
    assert.deepEqual((await managed.assignments({plan:id})).assignments,[]);

    function gitExample(command) {
      const line = lines.find(line => line.startsWith("git " + command + " "));
      assert.ok(line,guide + " → git " + command);
      return git(...line.slice(4).replaceAll(/['"]/g,"").replaceAll("$STAGE_TARGET",target).split(" "));
    }
    assert.equal(gitExample("for-each-ref"),"");
    gitExample("branch");
    const sha = git("rev-parse","refs/remotes/origin/" + target);
    assert.equal(gitExample("for-each-ref"),"refs/heads/epic/team\t" + sha);
    assert.equal((await managed.claim({...request,actor,operationId})).status,"READY");
    const {assignments} = await managed.assignments({plan:id});
    assert.deepEqual(assignments.map(a => a.target),[{ref:"refs/heads/epic/team",sha}]);
  });
}

test("Доверенная проверка замечает новый, удалённый или переопределённый план",async()=>{
  const {checkStrategies}=await import("../../examples/delivery/check-strategy.mjs");
  const {cwd,run,create}=legacyProject("lightweight");
  const config=join(cwd,".planstage/config.yaml");
  writeFileSync(config,readFileSync(config,"utf8")+"planDelivery:\n  allowed: [direct-commit, epic-commit]\n  epicMerge: [git, none]\n");
  const {id,path,strategy}=run([...create,"--delivery","commit","--epic","epic/solo","--epic-merge","git"]);
  const approved={[id]:{schemaVersion:2,strategy}};
  assert.throws(()=>checkStrategies(cwd,{}));
  checkStrategies(cwd,approved);
  assert.throws(()=>checkStrategies(cwd,{...approved,"PLAN-20261213-MISSING":approved[id]}));
  const file=join(cwd,path);
  writeFileSync(file,readFileSync(file,"utf8").replace("epicMerge: git","epicMerge: none"));
  assert.throws(()=>checkStrategies(cwd,approved));
});

test("Команды руководства сочетают MR в main с тремя стратегиями v4", async () => {
  const guide = readFileSync("docs/reviewed-plan.ru.md","utf8");
  const {cwd,git,run} = project("standard","gitlab");
  git("update-ref","refs/remotes/origin/main","main");
  const file = join(cwd,".planstage/config.yaml");
  const options = readFileSync("docs/plan-delivery.ru.md","utf8");
  const config = readFileSync(file,"utf8") + options.match(/```yaml\n(planDelivery:[\s\S]*?)```/)[1];
  writeFileSync(file,config);
  const api = (await installed()).createPlanStage({root:cwd});
  const create = guide.match(/^planstage (create .*?) --json$/m)[1].split(" ");
  const {id,path} = run(create);
  assert.ok(existsSync(join(cwd,dirname(path),"README.md")));
  assert.ok(guide.includes('git add -- "$PLAN_PATH" '+dirname(path)+'/README.md'));
  const {plan} = api.model(id);
  assert.equal(plan.schemaVersion,4);
  assert.deepEqual(plan.strategy,{delivery:"mr",target:"main"});
  const direct=await api.create({name:"Direct",slug:"direct",issue:"DEMO-5",composition:{strategy:plan.strategy},dryRun:true});
  assert.equal(direct.status,"READY");
  for (const command of options.split("## enterprise")[0].match(/^planstage create .*$/gm))
    assert.equal(run(argsOf(command)).status,"READY");
  assert.equal(api.list().length,4);
  assert.equal(readFileSync(file,"utf8"),config);
  const invalid=await api.create({name:"Bad",slug:"bad",issue:"DEMO",composition:{strategy:{delivery:"mr",target:"other"}}});
  assert.notEqual(invalid.status,"READY");
  assert.equal(api.list().length,4);
});

test("Ссылки из обоих README и иллюстрированного руководства в архиве ведут к доступным файлам и разделам", async () => {
  const { parseDocument } = await installed();
  const root = join(temp, "node_modules/planstage");
  const guides = manifest.files.filter(f => /^guide\/.*\.md$/.test(f.path)).map(f => f.path);
  const pictures = new Set();
  for (const name of ["README.md", "README.ru.md", ...guides]) {
    const markdown = readFileSync(join(root, name), "utf8");
    for (const [, alt, path] of markdown.matchAll(/^!\[([^\]]+)\]\(([^)]+\.svg)\)$/gm)) {
      const file = join(dirname(name), path);
      assert.match(file, /^assets[\\/]planstage.*\.ru\.svg$/);
      assert.ok(!pictures.has(file), file);
      pictures.add(file);
      assert.ok(readFileSync(join(root, file), "utf8").includes('<desc id="desc">' + alt + '</desc>'), file);
    }
    const doc = parseDocument(markdown);
    for (const url of doc.urls) {
      const [path, anchor] = url.split("#");
      const source = path.match(/^https:\/\/github\.com\/Krivega\/planstage\/(?:blob|tree)\/main\/(.+)$/);
      if (path.startsWith("https://github.com/Krivega/planstage/")) assert.ok(source, url);
      else if (/^https?:/.test(path)) continue;
      const file = source ? resolve(source[1]) : join(root, dirname(name), path || basename(name));
      assert.ok(existsSync(file), name + " → " + url);
      if (anchor) assert.ok(parseDocument(readFileSync(file, "utf8")).anchors.has(anchor), url);
    }
  }
  assert.equal(pictures.size, 50);
});

test("Установка по README переносится вместе с vendor и запускает локальный CLI", () => {
  const readme = readFileSync(join(temp, "node_modules/planstage/README.md"), "utf8");
  const cwd = mkdtempSync(join(temp, "first "));
  const home = mkdtempSync(join(temp, "home "));
  const env = {
    PATH: process.env.PATH, HOME: home, npm_config_cache: join(home, "cache"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "",
  };
  const alias = join(temp, "checkout");
  symlinkSync(cwd, alias, "junction");
  const archive = join("vendor", manifest.filename);
  mkdirSync(join(cwd, "vendor"));
  copyFileSync(join(temp, manifest.filename), join(cwd, archive));
  writeFileSync(join(cwd, "package.json"), '{"private":true}');
  const spec = readme.match(/^npm install --save-dev --save-exact --ignore-scripts (\S+)/m)?.[1];
  assert.ok(spec === '"$ARCHIVE"' || spec === "./vendor/" + manifest.filename, spec);
  const options = ["--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=peer"];
  execFileSync("npm", ["install", ...options, "--save-dev", "--save-exact",
    spec === '"$ARCHIVE"' ? join(alias, archive) : spec], { cwd: alias });

  const first = codeBlocks(join(cwd, "node_modules/planstage/README.md"), "sh")
    .find(block => block.startsWith("npm install ")).split("\n").slice(1);
  const replies = [];
  for (const line of first) {
    if (line === "mkdir -p openspec/changes") mkdirSync(join(cwd, "openspec/changes"), { recursive: true });
    else if (line === "printf 'schema: spec-driven\\n' > openspec/config.yaml")
      writeFileSync(join(cwd, "openspec/config.yaml"), "schema: spec-driven\n");
    else if (line === "git init -q") {
      execFileSync("git", ["init", "-q"], { cwd, env });
      assert.ok(existsSync(join(cwd, ".git/HEAD")), "Git должен инициализировать новый проект");
    } else {
      assert.match(line, /^npx --offline planstage (init|core list) --json$/);
      replies.push(JSON.parse(execFileSync("npx", line.split(" ").slice(1), { cwd, env, encoding: "utf8" })));
    }
  }
  assert.equal(replies[0].schemaVersion, 6);
  assert.equal(replies[1].status, "READY");
  assert.deepEqual(replies[1].plans, []);
  assert.deepEqual(replies[1].changes, []);
  assert.deepEqual(replies[1].nextActions, ["create"]);
  assert.match(readme, /README\.ru\.md#добавьте-материалы/);
  const practice = readFileSync(join(cwd, "node_modules/planstage/README.ru.md"), "utf8")
    .split("### Добавьте материалы")[1];
  assert.match(practice, /core status --json/);
  assert.doesNotMatch(practice, / init --json/);

  const copy = emptyProject().cwd;
  mkdirSync(join(copy, "vendor"));
  for (const file of ["package.json", "package-lock.json", archive])
    copyFileSync(join(cwd, file), join(copy, file));
  const pkg = JSON.parse(readFileSync(join(copy, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(copy, "package-lock.json"), "utf8"));
  for (const path of [pkg.devDependencies.planstage, lock.packages["node_modules/planstage"].resolved])
    assert.equal(path, "file:vendor/" + manifest.filename);
  execFileSync("npm", ["ci", ...options], { cwd: copy });

  const commands = [...readme.matchAll(/`([^`\n]*?planstage agent install --agents codex [^`\n]+)`/g)];
  assert.equal(commands.length, 2);
  function install(command, revision) {
    const [bin, ...args] = command.split(" ");
    assert.equal(bin, "npx");
    assert.deepEqual(args.slice(0, 2), ["--offline", "planstage"]);
    return JSON.parse(execFileSync(bin, args.map(arg => arg === "SHA256" ? revision : arg),
      { cwd: copy, env, encoding: "utf8" }));
  }
  const preview = install(commands[0][1]);
  assert.equal(preview.dryRun, true);
  assert.equal(existsSync(join(copy, ".agents/skills/.planstage.json")), false);
  assert.equal(install(commands[1][1], preview.revision).version, manifest.version);
  assert.ok(existsSync(join(copy, ".agents/skills/.planstage.json")));
});

async function pendingPlan(local=false) {
  if (!local) {
    const {cwd,run,create}=project();
    const {limits,evidence,traceability,...standard}=sections(2);
    const {id,localRevision}=run([...create,"--sections",JSON.stringify(standard)]);
    run(["publish-basis",id,"--revision",localRevision]);
    return {cwd,id,run};
  }
  const { cwd, run, create } = legacyProject();
  const { id, path, strategy } = run(create);
  const api = (await installed()).createPlanStage({ root: cwd });
  const { goal, scope, stages, checks, architecture, risks, requirements } = sections(2);
  writeFileSync(join(cwd, path), api.render({ id, strategy, title: "Таймер",
    sections: { goal, scope, stages, checks, architecture, risks, requirements } }));
  return { cwd, id, run };
}

test("Настройки из руководства допускают подключение реестра и создание v4", async () => {
  const guide = readFileSync("docs/coordination.md", "utf8");
  const { cwd, run } = project("standard", "local");
  const config = join(cwd, ".planstage/config.yaml");
  const composition = guide.match(/```yaml\n(composition:[\s\S]*?)```/)[1];
  writeFileSync(config, readFileSync(config, "utf8") + composition);

  const draft = {
    name: "Clock",
    slug: "clock",
    issue: "TASK-1",
    composition: { preset: "pair" },
    sections: JSON.parse(guide.match(/--sections '([^']+)'/)[1]),
    stageFiles: JSON.parse(guide.match(/--stage-files '([^']+)'/)[1]),
  };
  const previewDraft = () => run(["builder", "preview"], 0, JSON.stringify(draft));
  assert.equal(run(["catalog"]).protocol,3);
  assert.deepEqual(run(["operations"]).operations,[]);

  const preview = previewDraft();
  assert.equal(preview.status, "READY");
  assert.equal(preview.canCreate, true);
  const { id } = run(["builder", "create"], 0,
    JSON.stringify({ ...draft, digest: preview.digest }));
  const api = (await installed()).createPlanStage({ root: cwd });
  assert.equal(api.locate(id).schemaVersion, 4);
});

for (const guide of ["docs/plan-delivery.md", "docs/plan-delivery.ru.md"]) {
  test("Первый этап без proof.json по " + guide, async () => {
    const { id, run } = await pendingPlan();
    const text = readFileSync(guide, "utf8");
    const values = { ID: id };
    function command(name) {
      const line = text.split("\n").find(s => s.startsWith("planstage " + name + " "));
      assert.ok(line, guide + " → " + name);
      const args = line.replace(/"\$(\w+)"/g, (_, key) => {
        assert.ok(values[key], "Не задан параметр " + key);
        return values[key];
      }).split(/\s+/);
      return run(args.slice(1).filter(arg => arg !== "--json"));
    }
    const next = command("next");
    assert.equal(next.next, "ST-01");
    Object.assign(values, { ST: next.next, REV: next.revision, DIGEST: next.eligibilityDigest });
    assert.equal(command("context").status, "READY");
    assert.equal(command("claim").assignmentVersion,1);
  });
}

test("Примеры coordinate используют цель, заданную init", async () => {
  const { cwd, id, run } = await pendingPlan(true);
  const commands = readFileSync("docs/coordination.md", "utf8").replace(/\\\n\s*/g, " ")
    .match(/^planstage coordinate .+? --json/gm);
  const [alice, bob] = commands.map(line =>
    line.replace("PLAN-20261213-GAME", id).split(/\s+/).slice(1, -1));
  const report = run(alice);
  assert.equal(report.assignment.target.ref, "refs/heads/main");
  writeFileSync(join(cwd, "alice.json"), JSON.stringify(report));
  assert.ok(run(bob).warnings.some(w => w.kind === "dependency"));
});

for(const guide of ["docs/plan-delivery.md","docs/plan-delivery.ru.md"]) test("Четыре явных стратегии Enterprise по "+guide,async()=>{
  const text=readFileSync(guide,"utf8").split("## enterprise")[1];
  assert.ok(text);
  const {cwd,run}=project("enterprise");
  const file=join(cwd,".planstage/config.yaml");
  const {parse,stringify}=await import("yaml");
  const settings=parse(readFileSync(file,"utf8"));
  const lines=text.match(/^planstage create .*$/gm);
  assert.equal(lines.length,4);
  const commands=lines.map(argsOf);
  run([...commands[0],"--dry-run"]);
  for(const command of commands.slice(1)) run([...command,"--dry-run"],2);
  const expanded=parse(text.match(/```yaml\n([\s\S]*?)```/)[1]);
  const config=stringify({...settings,...expanded});
  writeFileSync(file,config);
  const api=(await installed()).createPlanStage({root:cwd});
  for(const [index,args] of commands.entries()){
    const {id}=run(args);
    const strategy=api.model(id).plan.strategy;
    const card=api.status(id);
    assert.deepEqual(card.strategy,strategy);
    assert.equal(card.deliveryPolicy.kind,["direct-mr","epic-mr","direct-commit","epic-commit"][index]);
    assert.equal(card.deliveryPolicy.stageTarget,strategy.epic??"next");
  }
  assert.equal(readFileSync(file,"utf8"),config);
});

test("Защищённые задания CI проверяют закреплённую версию CLI",async()=>{
  const {parse}=await import("yaml");
  for(const path of ["integrations/github-actions/check.yml","integrations/gitlab-ci/check.yml"]){
    const text=readFileSync(join(temp,"node_modules/planstage",path),"utf8");
    assert.ok(parse(text));
    assert.ok(text.includes('test "$(planstage --version)" = "'+manifest.version+'"'));
  }
});

test("Команды переноса и возврата из migration.md работают на двух областях",async t=>{
  const {legacy,mapping}=await import("../helpers/legacy-delivery.mjs");
  const {root,git}=legacy(t);
  const guide=readFileSync("docs/migration.md","utf8");
  const values={MAP:join(temp,"migration.json")};
  const run=mode=>{
    const command=guide.split("\n").find(s=>s.startsWith('"$PF" migrate-delivery ') && s.includes(mode));
    assert.ok(command,mode);
    const args=command.split(" ").slice(1).map(word=>word.replace(/^"\$(\w+)"$/,(_,key)=>values[key]));
    return JSON.parse(execFileSync(process.execPath,[join(temp,"node_modules/planstage/bin/planstage.mjs"),...args],{cwd:root,encoding:"utf8"}));
  };
  writeFileSync(values.MAP,JSON.stringify(mapping(run("--inventory"))));
  const preview=run('--map "$MAP" --dry-run');
  assert.equal(git("status","--short"),"");
  values.DIGEST=preview.previewDigest;
  values.REPORT=run("--apply").report;
  assert.equal(values.REPORT,preview.report);
  assert.ok(git("status","--short"));
  values.RESTORE=run('--restore "$REPORT" --dry-run').previewDigest;
  assert.equal(run('--restore "$REPORT" --preview-digest').restored,true);
  assert.equal(git("status","--short"),"");
});
