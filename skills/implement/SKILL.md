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

- For v1, read `workflow.delivery`, `provider.type` and `git.target` from `planstage config --json` and the trusted project policy. Follow the configured commit, GitLab MR, GitHub PR or manual acceptance workflow. For manual acceptance use a named witness and reason. Resolve missing or conflicting rules before proceeding.
- For v2, confirm the approved `strategy` against status and verified context. Use `strategy.epic` when present, otherwise `strategy.target`. Use a distinct commit or MR per stage and keep the epic available for final acceptance.

Run the two queries against the same project and evidence file. For a first stage without prerequisites, omit `--file` from both queries and from `why`. For GitLab add the same trusted `--project HTTPS_URL` to next, context and why. For GitHub use the API with a trusted provider.

```sh
planstage next ID --verified --file proof.json --json
planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

Use the selected ID, stage, revision and eligibilityDigest from the first response. Require exit code 0 and READY in both responses. Explain a refusal with `planstage why ID ST --file proof.json --json` using the same inputs. On mismatch repeat the selection. Resolve missing links in the original document. Stop on BLOCKED, UNKNOWN or a partial catalog. A selection does not assign work.

Preserve unrelated changes. Reproduce the expected behavior with a failing test, implement only the agreed stage and rerun the test. Follow the project’s impact analysis and verification rules. Run `planstage check --all --json` after edits. Record what ran, what failed and what remains unverified. Report the stage and changed paths without advancing another stage.

For vinteo-v1 check the approved plan MR in target even for commit delivery. Require READY for this stage against deliveryPolicy.stageTarget and the current revision. Never infer approval from a local catalog.
