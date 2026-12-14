import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, connect, draft, ready, request } from "../helpers/managed.mjs";
import { admit } from "../../dist/core/admission.js";
test("допуск v4 учитывает владельца, порядок и места независимо от категории", () => {
  for (const mode of ["sequential", "parallel"])
    for (const count of ["single", "multiple"])
      for (const assignment of ["self", "coordinator", "planned"]) {
        const actors = { count, assignment, owners: { A: "sam", B: "rita" } };
        const basis = {
          mode,
          maxParallel: mode === "parallel" ? 2 : 1,
          actors,
          stages: [{ id: "A" }, { id: "B" }],
        };
        const input = {
          basis,
          actor: "sam",
          plan: "p",
          stage: "A",
          files: ["x"],
          coordinated: assignment === "coordinator",
        };
        const snap = { state: { assignments: [] } };
        assert.equal(admit(input, snap).status, "READY");
        if (assignment === "planned")
          assert.equal(admit({ ...input, actor: "rita" }, snap).status, "BLOCKED");
        snap.state.assignments.push({ plan: "p", stage: "A", actor: "sam", files: ["x"] });
        assert.equal(
          admit({ ...input, stage: "B", files: ["y"], actor: "rita" }, snap).status,
          mode === "parallel" && count === "multiple" ? "READY" : "BLOCKED",
        );
      }
});
test("координатор назначает и передаёт, исполнитель не занимает сам", async () => {
  const { m, api } = setup();
  await connect(m);
  ready(await m.upgrade(request({ digest: ready(await m.upgrade(request({ dryRun: true }))).digest })));
  const d = await draft(m, {
    composition: { preset: "batch", actors: { count: "single", assignment: "coordinator" } },
  });
  ready(await m.publishBasis(request(d)));
  const a = { plan: d.plan, stage: "ST-01" };
  assert.equal((await m.claim(request(a))).status, "BLOCKED");
  const first = ready(await m.assign(request({ ...a, to: "unknown-category" })));
  const moved = ready(
    await m.handoff(request({ ...a, to: "joe", assignmentVersion: first.assignmentVersion })),
  );
  assert.equal((await m.assign(request({ ...a, stage: "ST-02", to: "bob" }))).status, "BLOCKED");
  const edit = {
    ...a,
    section: "stages",
    input: api.model(d.plan).plan.sections.stages.replace("Pending", "In progress"),
    revision: d.revision,
    assignmentVersion: moved.assignmentVersion,
  };
  assert.equal((await m.write(request({ ...edit, actor: "bob" }))).status, "BLOCKED");
  ready(await m.write(request({ ...edit, actor: "joe" })));
  assert.equal((await m.assign(request({ ...a, stage: "ST-02", to: "bob" }))).status, "UNKNOWN");
});

import { createPlanStage } from "../../dist/index.js";
test("два worktree не могут занять один заранее распределённый этап", async () => {
  const { m, git, root } = setup();
  await connect(m);
  ready(await m.upgrade(request({ digest: ready(await m.upgrade(request({ dryRun: true }))).digest })));
  const d = await draft(m, {
    composition: {
      preset: "batch",
      actors: { count: "multiple", assignment: "planned", owners: { "ST-01": "alice", "ST-02": "joe" } },
    },
  });
  ready(await m.publishBasis(request(d)));
  git("add", "-A");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Basis");
  git("worktree", "add", "-q", "-b", "other", root + "-second");
  const peer = createPlanStage({ root: root + "-second" }).managed;
  const input = { plan: d.plan, stage: "ST-01" };
  assert.equal((await peer.claim(request({ ...input, actor: "joe" }))).status, "BLOCKED");
  const pair = await Promise.all([peer.claim(request(input)), m.claim(request(input))]);
  assert.equal(pair.filter((x) => x.status === "READY").length, 1);
  ready(await peer.claim(request({ ...input, stage: "ST-02", actor: "joe" })));
});

test("Координатор обновляет устаревшее назначение без освобождения места", async () => {
  const { m, run } = setup();
  await connect(m);
  ready(await m.upgrade(request({ digest: ready(await m.upgrade(request({ dryRun: true }))).digest })));
  const d = await draft(m, { composition: { actors: { assignment: "coordinator" } } });
  ready(await m.publishBasis(request(d)));
  const a = { plan: d.plan, stage: "ST-01", to: "joe" };
  const { assignmentVersion } = ready(await m.assign(request(a)));
  const refresh = request({ ...a, assignmentVersion });
  assert.equal((await m.assign(refresh)).status, "BLOCKED");
  ready(await m.publishBasis(request(d)));
  assert.equal((await m.assign(request({ ...refresh, to: "bob" }))).status, "BLOCKED");
  assert.equal((await m.assign(request(a))).status, "BLOCKED");
  const updated = ready(await m.assign(refresh));
  assert.equal(updated.assignmentVersion, assignmentVersion + 1);
  assert.equal(ready(await m.assign(refresh)).assignmentVersion, updated.assignmentVersion);
  assert.equal((await m.assign(request({ ...a, assignmentVersion }))).status, "BLOCKED");
  ready(await m.publishBasis(request(d)));
  ready(run(["assign", d.plan, "--stage", a.stage, "--actor", "alice", "--to", a.to,
    "--assignment-version", String(updated.assignmentVersion), "--operation-id", "renew-joe"]));
  const { assignments } = ready(await m.assignments({ plan: d.plan }));
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].actor, "joe");
  assert.equal(assignments[0].stale, false);
});
