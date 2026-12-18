---
name: planstage-implement
description: Use when resuming an approved PlanStage v2–v4 stage or determining whether implementation can start.
---

# Implement one stage

**Format boundary.** For OpenSpec changes, use the separate `planstage` skill and stop before the legacy instructions below. Use `next`, obtain a required `claim`, read `context`, reconcile unfinished attempts and confirm `begin` before editing. Require canEdit=true. Stop on uncertainty. Confirm `finish` only with evidence, then reread the queue. Core does not import or execute previous plans, including v5. Preserve their files, history and Git index. The following instructions apply only to the earlier installation described above.

From the repository root, replace ID and ST with the actual identifiers.

```sh
planstage doctor --json
planstage contracts ID --stage ST --json
```

Read the exact Markdown path from doctor. Check the stage, dependencies, affected rules and checks against the requested revision. Use the project's approval and readiness rules to decide whether work can start.

Read `planstage status ID --json` and confirm the delivery rules before starting.

Confirm the approved `strategy` against status and verified context. Use `strategy.epic` when present, otherwise `strategy.target`. Use a distinct commit, GitLab MR or GitHub PR per stage. For manual acceptance use a named witness and reason. Keep the epic available for final acceptance. Stop on missing or conflicting rules.

## Managed v3 and v4

Use the full plan ID and inspect `ownership` in the status of this specific plan.

### Enterprise v4 with ownership

Confirm the signed-in GitLab user matches `ownership.owner`. Use the trusted HTTPS project URL matching origin. Require exit code 0 and `readiness: READY` for the intended stage against the current stage target. Add `--file proof.json` for dependencies.

```sh
planstage readiness ID --stage ST --project HTTPS_URL --json
```

Read the agreed document, stage and checks. Start only after approval and readiness. For stage changes use managed `write` with `--stage ST --revision REV --project HTTPS_URL` and refresh REV after each write. Use `--evidence FILE` as required. Never publish a basis or use assignments, claim or an assignment version. The GitLab owner coordinates agents across clones.

### Plans without ownership

These instructions also cover older plans in a project now configured for single-owner. Confirm the coordinator has published the basis. Run `planstage assignments ID --json` first. To resume, check that the assignment belongs to you, has `stale: false`, and its `localRevision` matches the local document. Keep the current `localRevision` and `assignmentVersion` for stage writes. Read both values again after each write. Resolve stale or conflicting assignments with the coordinator first.

Before claim or assign, check the exact local branch `refs/heads/<strategy.epic>` or, without an epic, `refs/heads/<strategy.target>`. A remote branch alone can pass selection and still leave a claim uncertain.

For v4 in `coordinator` mode, the authorized coordinator runs `planstage assign ID --stage ST --to ACTOR --json`. Require READY from the assignment and check its current owner and revision with `assignments` before starting. Read the requirements and checks for that stage from the published document and `contracts ID --stage ST`. Personal selection and claim are unavailable in this mode.

For v3 and v4 `self` mode, use the same worktree and executor throughout. In v4 `planned` mode, the named owner follows the same steps. For dependencies add the same `--file proof.json` to selection, context and assignment. For GitLab pass the same trusted `--project HTTPS_URL` to the checks and assignment. Use the API for GitHub or a trusted check source.

```sh
planstage next ID --verified --json
planstage context ID ST --revision REV --eligibility-digest DIGEST --json
planstage claim ID --stage ST --revision REV --json
```

Require exit code 0 and READY at each step. Use `next`, `revision` and `eligibilityDigest` from the first response as ST, REV and DIGEST. Save the returned actor and operationId. After losing a reply or receiving UNKNOWN check `planstage operations --json` and `planstage assignments ID --json` in the same worktree. Resolve the outcome before writing again. For a confirmed pending claim without an assignment retry only with the original inputs, --actor and --operation-id. If selection fails, check `why ID ST` with the same evidence. Start after a successful claim or a verified coordinator assignment. Register GitLab delivery through `api.managed.write` with the trusted provider passed to `createPlanStage`.

## Document v2

Run the two queries against the same project and evidence file. For a first stage without prerequisites, omit `--file` from both queries and from `why`. For GitLab add the same trusted `--project HTTPS_URL` to next, context and why. For GitHub use the API with a trusted provider.

```sh
planstage next ID --verified --file proof.json --json
planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

Use the selected ID, stage, revision and eligibilityDigest from the first response. Require exit code 0 and READY in both responses. Explain a refusal with `planstage why ID ST --file proof.json --json` using the same inputs. On mismatch repeat the selection. Resolve missing links in the original document. Stop on BLOCKED, UNKNOWN or a partial catalog. A selection does not assign work.

## All formats

Preserve unrelated changes. Reproduce the expected behavior with a failing test, implement only the agreed stage and rerun the test. Follow the project’s impact analysis and verification rules. Run `planstage check --all --json` after edits. Record what ran, what failed and what remains unverified. Report the stage and changed paths without advancing another stage.

For enterprise check the approved plan MR in target even for commit delivery. Require READY for this stage against deliveryPolicy.stageTarget and the current revision. Never infer approval from a local catalog.

## After the last stage

When all executable stages of the plan are complete (exclude Group and Retired), recommend running the `planstage-verify-change` skill with the full plan ID before `planstage acceptance`. The review compares the whole plan with the implementation and tests. Leave acceptance and closure to `planstage-complete`.
