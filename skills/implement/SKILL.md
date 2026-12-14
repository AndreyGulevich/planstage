---
name: planstage-implement
description: Use when resuming an approved PlanStage stage or determining whether implementation can start.
---

# Implement one stage

From the repository root, replace ID and ST with the actual identifiers.

```sh
planstage doctor --json
planstage contracts ID --stage ST --json
```

Read the exact Markdown path from doctor. Check the stage, dependencies, affected rules and checks against the requested revision. Use the project's approval and readiness rules to decide whether work can start.

Read `planstage status ID --json` and confirm the delivery rules before starting.

Confirm the approved `strategy` against status and verified context. Use `strategy.epic` when present, otherwise `strategy.target`. Use a distinct commit, GitLab MR or GitHub PR per stage. For manual acceptance use a named witness and reason. Keep the epic available for final acceptance. Stop on missing or conflicting rules.

## Managed v3

Use the full ID and the same registered ACTOR throughout. Confirm the coordinator has published the basis. For a first stage without prerequisites run the following commands in order. For dependencies add the same `--file proof.json` to each command. For GitLab also pass the same trusted `--project HTTPS_URL`. Use the API for GitHub or external authority.

```sh
planstage next ID --verified --actor ACTOR --json
planstage context ID ST --revision REV --eligibility-digest DIGEST --actor ACTOR --json
planstage claim ID --stage ST --revision REV --actor ACTOR --operation-id OP --json
```

Require exit code 0 and READY at each step. Use next, revision and eligibilityDigest from the first response as ST, REV and DIGEST. Use a fresh project-wide OP for a new claim. If selection fails, check `why ID ST --actor ACTOR` with the same evidence. Neither graph nor selection reserves a stage. Start only after a successful claim. When resuming an existing assignment, verify owner, freshness and localRevision with `assignments ID` and the local plan. Resolve stale or conflicting assignments with the coordinator first. Keep localRevision and assignmentVersion for stage writes and refresh both after each write.

## Document v2

Run the two queries against the same project and evidence file. For a first stage without prerequisites, omit `--file` from both queries and from `why`. For GitLab add the same trusted `--project HTTPS_URL` to next, context and why. For GitHub use the API with a trusted provider.

```sh
planstage next ID --verified --file proof.json --json
planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

Use the selected ID, stage, revision and eligibilityDigest from the first response. Require exit code 0 and READY in both responses. Explain a refusal with `planstage why ID ST --file proof.json --json` using the same inputs. On mismatch repeat the selection. Resolve missing links in the original document. Stop on BLOCKED, UNKNOWN or a partial catalog. A selection does not assign work.

## Both formats

Preserve unrelated changes. Reproduce the expected behavior with a failing test, implement only the agreed stage and rerun the test. Follow the project’s impact analysis and verification rules. Run `planstage check --all --json` after edits. Record what ran, what failed and what remains unverified. Report the stage and changed paths without advancing another stage.

For enterprise check the approved plan MR in target even for commit delivery. Require READY for this stage against deliveryPolicy.stageTarget and the current revision. Never infer approval from a local catalog.
