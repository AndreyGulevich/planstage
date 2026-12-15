import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createPlanStage, initProject, revision } from "planstage";
import { directCommit } from "./direct-commit.mjs";
import { epicMr } from "./epic-mr.mjs";
import { epicCommit } from "./epic-commit.mjs";
import { demo, steps, publish, ready, register } from "./demo.mjs";

const { values } = parseArgs({ options:{
  schema:{ type:"string", default:"standard" },
  "team-merge":{ type:"string", default:"mr" },
  "solo-merge":{ type:"string", default:"git" },
} });
const { schema } = values;
if (!["standard", "lightweight", "strict"].includes(schema) ||
    !["team-merge","solo-merge"].every(key => ["git","mr","none"].includes(values[key])))
  throw Error("Укажите --schema standard|lightweight|strict и способы слияния git|mr|none");

const { root, git, gitText, read, write, provider, merge } = demo();
const init = { schema, agents:[] };
const setup = await initProject(root, { ...init, dryRun:true });
ready((await initProject(root, { ...init, revision:setup.revision })).registry);
const config = ".planstage/config.yaml";
appendFileSync(join(root, config), `planDelivery:
  allowed: [direct-commit, epic-mr, epic-commit]
  epicMerge: [none, git, mr]
`);
const configBefore = revision(read(config));
const api = createPlanStage({ root, provider });
const plans = [await directCommit(api), await epicMr(api, values["team-merge"]), await epicCommit(api, values["solo-merge"])];
const byPlan = {};
for (const plan of plans) {
  await publish(api,plan.id);
  byPlan[plan.id] = { records:[] };
}
assert.equal(api.list().length, 3);
git("add", ".");
git("commit", "-qm", "Add three active plans");
const base = git("rev-parse", "HEAD");
for (const { strategy:{ epic } } of plans) if (epic) git("branch", epic, base);

async function deliver(plan, i) {
  const { id, slug, lines, strategy:{ epic, delivery } } = plan;
  const evidence = byPlan[id], stage = "ST-" + steps[i];
  const target = epic ?? "main", branch = slug + "-" + steps[i];
  const file = slug + ".txt", mr = delivery === "mr";
  git("switch", "-q", ...(mr ? ["-c", branch, target] : [target]));
  const claim=ready(await api.managed.claim({plan:id,stage,evidence}));
  appendFileSync(join(root, file), lines[i] + "\n");
  git("add", file);
  git("commit", "-qm", "Add " + slug + " label " + steps[i]);
  if (mr) {
    evidence.mergeRequests ??= {};
    evidence.mergeRequests[stage] = merge(i+1, branch, target);
    // В каждом запросе base указывает на текущую общую вершину назначения.
    for (const request of Object.values(evidence.mergeRequests)) request.base = git("rev-parse", target);
  }
  const input = git("rev-parse", target);
  const result=mr ? "!" + (i+1) + " | Merged" : input + " | Committed";
  // С новой редакцией заново проверяем все завершённые этапы по их собственным SHA.
  evidence.records.push({ stage, input });
  const verify = sha => evidence.records.map(({stage,input}, j) => {
    const actual = gitText("show", input + ":" + file);
    assert.equal(actual, lines.slice(0,j+1).join("\n") + "\n");
    const log = slug + "-" + stage + ".log";
    write(log, input + " " + file + "\n" + actual);
    return { plan:id, stage, check:"CHECK-" + steps[j], input, revision:sha, log, digest:revision(read(log)),
      source:mr ? "gitlab" : "commit", result:"passed", author:"Demo", limitations:["Локальный пример"] };
  });
  await register(api,id,stage,claim,result,evidence,verify);
}

// В каждом проходе доступны три одноимённых этапа. Сопоставляем их по полному ID.
for (const [i,n] of steps.entries()) {
  const { candidates } = await api.verifiedNext(undefined, { byPlan });
  assert.equal(candidates.length, 3);
  for (const plan of plans) {
    assert.equal(candidates.find(c => c.id === plan.id)?.stage, "ST-" + n);
    await deliver(plan, i);
  }
}

git("switch", "-q", "main");
git("add", "docs");
git("commit", "-qm", "Record stage results");
const results = [];
for (const [i, {id, path, slug, strategy}] of plans.entries()) {
  const evidence = byPlan[id], { epic, epicMerge } = strategy;
  const options = { revision:revision(read(path)), evidence, reason:"Обе подписи проверены" };
  assert.deepEqual(api.validate(id, { mode:"final" }).errors, []);
  assert.equal((await api.delivery(id, evidence)).status, "READY");
  let beforeMerge;
  if (epic && epicMerge !== "none") {
    const waiting = await api.complete(id, { ...options, dryRun:true });
    beforeMerge = waiting.status;
    assert.equal(beforeMerge, "BLOCKED");
    assert.equal(waiting.acceptance.epic.status, "BLOCKED");
    if (epicMerge === "mr") evidence.epicRequest = merge(10+i, epic, "main");
    else git("merge", "-q", "--no-ff", "-m", "Merge " + epic, epic);
  }
  options.evidence = slug + "-evidence.json";
  write(options.evidence, JSON.stringify(evidence, null, 2) + "\n");
  const preview = await api.complete(id, { ...options, dryRun:true });
  assert.equal(preview.status, "READY", JSON.stringify(preview.acceptance));
  const result = ready(await api.complete(id, { ...options, dryRun:false, previewDigest:preview.previewDigest }));
  results.push({ id, activePath:path, path:result.path, strategy, beforeMerge, status:result.status,
    evidence:options.evidence, receipt:api.receipt(id).path });
}
git("add", "docs");
git("commit", "-qm", "Close the plans and record receipts");
assert.equal(revision(read(config)), configBefore);
console.log(JSON.stringify({ root, base, schema, plans:results }, null, 2));
