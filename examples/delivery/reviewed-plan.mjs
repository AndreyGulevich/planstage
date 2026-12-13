import assert from "node:assert/strict";
import { createPlanStage, initProject, revision } from "planstage";
import { demo, document, steps } from "./demo.mjs";

const { root, git, gitText, read, write, provider, open, approve, merge } = demo();
const init = { schema:"standard", provider:"gitlab", branch:"main", agents:[] };
initProject(root, { ...init, revision:initProject(root, { ...init, dryRun:true }).revision });
git("add", ".");
git("commit", "-qm", "Configure GitLab delivery");
const fetchMain = () => git("update-ref", "refs/remotes/origin/main", "main");
fetchMain();
const api = createPlanStage({ root, provider });

// !10 содержит только план и индекс. В проекте GitLab обычный create наследует MR в main.
git("switch", "-qc", "plan/labels", "origin/main");
const name = "Подписи", slug = "labels";
const { id, path, strategy } = api.create({ name, slug, issue:"DEMO-4", base:"origin/main" });
const lines = ["Сохранить", "Отменить"], done = [];
const render = () => document(api, write, { id, path, name, slug, lines, strategy, done });
render();
assert.deepEqual(api.validate(id, { mode:"draft" }).errors, []);
git("add", "docs/plans");
git("commit", "-qm", "Plan the two labels");
const agreed = read(path);
const request = open(10, "plan/labels", "main");
const review = [(await api.change("check", request)).status];
assert.equal(review[0], "BLOCKED");

// Это правила учебного процесса. Сам verifiedNext не проверяет MR плана в standard.
async function reviewedMerge(number, source, pending = open(number, source, "main")) {
  approve(number);
  const before = await api.change("check", pending);
  assert.equal(before.status, "READY", before.reason);
  const merged = merge(number, source, "main");
  fetchMain();
  const after = await api.change("check", merged);
  assert.equal(after.status, "READY", after.reason);
  assert.equal(after.change.source, source);
  if (number === 10) review.push(before.status, after.status);
  return merged;
}
const planning = await reviewedMerge(10, "plan/labels", request);
assert.equal(gitText("show", planning.merged + ":" + path), agreed);
assert.equal(read(path), agreed);

// !11 и !12. Отметку о каждом слиянии переносим в следующий MR после сверки SHA.
const stages = [], evidence = { records:[], mergeRequests:{} };
for (const [i,n] of steps.entries()) {
  const stage = "ST-" + n, branch = "labels/" + stage;
  assert.equal((await api.verifiedNext(id, evidence)).next, stage);
  git("switch", "-qc", branch, "origin/main");
  write("labels.txt", lines.slice(0,i+1).join("\n") + "\n");
  git("add", path, "labels.txt");
  git("commit", "-qm", "Add label " + n);
  const mr = await reviewedMerge(11+i, branch);
  stages.push(mr);
  done.push("!" + mr.number + " | Merged");
  render();

  // Для новой редакции плана повторяем CHECK по каждому SHA слияния.
  evidence.records = stages.map((entry,j) => {
    const key = "ST-" + steps[j], log = key + ".log";
    evidence.mergeRequests[key] = { ...entry, base:git("rev-parse","origin/main") };
    const actual = gitText("show", entry.merged + ":labels.txt");
    assert.equal(actual, lines.slice(0,j+1).join("\n") + "\n");
    write(log, entry.merged + "\n" + actual);
    return { plan:id, stage:key, check:"CHECK-" + steps[j], revision:revision(read(path)),
      source:"gitlab", input:entry.merged, log, digest:revision(read(log)), result:"passed",
      author:"Demo", limitations:["Ответы GitLab имитируются"] };
  });
}

// !13 сохраняет последнее подтверждение, перенос плана и протокол на защищённой main.
git("switch", "-qc", "close/labels", "origin/main");
write("proof.json", JSON.stringify(evidence, null, 2) + "\n");
const options = { revision:revision(read(path)), evidence:"proof.json", reason:"Проверены оба MR этапов" };
const preview = await api.complete(id, { ...options, dryRun:true });
assert.equal(preview.status, "READY", JSON.stringify(preview.acceptance));
await api.complete(id, { ...options, dryRun:false, previewDigest:preview.previewDigest });
git("add", "docs/plans");
git("commit", "-qm", "Record acceptance and close the plan");
const closing = await reviewedMerge(13, "close/labels");
console.log(JSON.stringify({ root, id, path, review, planning, stages, closing,
  receipt:api.receipt(id).path }, null, 2));
