import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { temp } from "../helpers/packed.mjs";
import { hash, installed } from "../helpers/scenario.mjs";

for (const [args, schema, team, solo] of [
  [[], "standard", "mr", "git"],
  [["--solo-merge", "mr"], "standard", "mr", "mr"],
  [["--solo-merge", "none"], "standard", "mr", "none"],
  [["--team-merge", "git"], "standard", "git", "git"],
  [["--schema", "lightweight"], "lightweight", "mr", "git"],
  [["--schema", "strict"], "strict", "mr", "git"],
]) test("Три плана из установленного архива " + args.join(" "), async () => {
  const script = join(temp, "delivery", "run.mjs");
  const source = join(import.meta.dirname, "../../examples/delivery");
  assert.ok(existsSync(join(source, "run.mjs")), "Нет общего запуска примеров");
  cpSync(source, join(temp, "delivery"), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: temp, TMPDIR: temp, TEMP: temp, TMP: temp,
    GIT_ALLOW_PROTOCOL: "", GIT_CONFIG_NOSYSTEM: "1" };
  const output = execFileSync(process.execPath, [script, ...args], { cwd:temp, env, encoding:"utf8" });
  const { root, plans, base } = JSON.parse(output);
  const git = (...args) => execFileSync("git", args, { cwd:root, env, encoding:"utf8" });
  const { createPlanStage } = await installed();
  const api = createPlanStage({ root });
  const config = ".planstage/config.yaml";
  assert.equal(hash(git("show", base + ":" + config)), hash(readFileSync(join(root,config))));
  assert.equal(api.profile.id, schema);
  assert.equal(api.list({ status:"completed" }).length, 3);
  assert.equal(api.list().length, 0);
  assert.equal(plans.length, 3);
  assert.equal(new Set(plans.map(p => p.id)).size, 3);
  const expected = [
    { delivery:"commit", target:"main" },
    { delivery:"mr", target:"main", epic:"epic/team", epicMerge:team },
    { delivery:"commit", target:"main", epic:"epic/solo", epicMerge:solo },
  ];
  for (const [i, {id, activePath, path, evidence, beforeMerge}] of plans.entries()) {
    const {plan} = api.parse(git("show", base + ":" + activePath));
    assert.equal(plan.status, "active");
    assert.equal(plan.schemaVersion,4);
    assert.equal(plan.id, id);
    assert.deepEqual(plan.stages.map(s => [s.status,s.dependencies]), [["Pending",[]],["Pending",["ST-01"]]]);
    const {receipt, matchesCurrent} = api.receipt(id);
    assert.ok(matchesCurrent);
    assert.equal(api.locate(id).path, path);
    const {records} = JSON.parse(readFileSync(join(root, evidence), "utf8"));
    assert.equal(records.length, 2);
    for (const record of records) {
      assert.equal(record.plan, id);
      assert.equal(record.revision, receipt.sourceRevision);
      assert.equal(record.digest, hash(readFileSync(join(root, record.log))));
    }
    const strategy = expected[i];
    assert.deepEqual(plan.strategy, strategy);
    assert.deepEqual(receipt.facts.find(f => f.role === "strategy"), {role:"strategy", ...strategy});
    assert.equal(receipt.position.target, "refs/heads/" + (strategy.epic ?? "main"));
    assert.deepEqual(receipt.checks.map(c => c.stage), ["ST-01","ST-02"]);
    assert.notEqual(receipt.checks[0].input, receipt.checks[1].input);
    const required = strategy.epic && strategy.epicMerge !== "none";
    assert.equal(beforeMerge, required ? "BLOCKED" : undefined);
    assert.equal(receipt.facts.find(f => f.role === "epic")?.mode, required ? strategy.epicMerge : undefined);
    if (strategy.epic) assert.equal(git("merge-base", strategy.epic, "main").trim(),
      required ? git("rev-parse", strategy.epic).trim() : base);
  }
});

test("Сначала ревью и слияние плана, затем два независимых MR в main", async () => {
  cpSync(join(import.meta.dirname,"../../examples/delivery"), join(temp,"delivery"), {recursive:true});
  const env = {PATH:process.env.PATH, HOME:temp, TMPDIR:temp, TEMP:temp, TMP:temp,
    GIT_ALLOW_PROTOCOL:"", GIT_CONFIG_NOSYSTEM:"1"};
  const result = execFileSync(process.execPath, [join(temp,"delivery","reviewed-plan.mjs")],
    {cwd:temp,env,encoding:"utf8"});
  const {root,id,path,review,planning,stages,closing} = JSON.parse(result);
  const git = (...args) => execFileSync("git", args, {cwd:root,env,encoding:"utf8"}).trim();
  const {createPlanStage} = await installed();
  const api = createPlanStage({root});
  assert.deepEqual(review, ["BLOCKED","READY","READY"]);
  const {plan} = api.parse(git("show",planning.merged+":"+path));
  assert.equal(plan.schemaVersion,4);
  assert.deepEqual(plan.strategy,{delivery:"mr",target:"main"});
  assert.equal(plan.id,id);
  assert.deepEqual(plan.stages.map(s=>s.status),["Pending","Pending"]);
  assert.ok(git("diff","--name-only",planning.merged+"^",planning.merged)
    .split("\n").every(file=>file.startsWith("docs/plans/")));
  const requests = [planning,...stages,closing];
  assert.deepEqual(requests.map(r=>r.number),[10,11,12,13]);
  for (const [i,r] of requests.entries()) {
    assert.equal(r.target,"main");
    assert.equal(git("rev-parse",r.merged+"^2"),r.head);
    if(i) assert.equal(git("rev-parse",r.head+"^"),requests[i-1].merged);
  }
  assert.equal(git("rev-parse","main"),closing.merged);
  const {receipt,matchesCurrent} = api.receipt(id);
  assert.ok(matchesCurrent);
  assert.deepEqual(receipt.facts.find(f=>f.role==="strategy"),{role:"strategy",...plan.strategy});
  assert.deepEqual(receipt.facts.filter(f=>f.stage).map(f=>[f.stage,f.number,f.target]),
    [["ST-01",11,"main"],["ST-02",12,"main"]]);
  assert.equal(api.locate(id).status,"completed");
});
