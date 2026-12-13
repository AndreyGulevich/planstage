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

Run the two queries against the same project and evidence file. Omit both file flags if no evidence is needed.

```sh
planstage next ID --verified --file proof.json --json
planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

Use the selected ID, stage, revision and eligibilityDigest from the first response. Check READY in both responses. Explain a refusal with `planstage why ID ST --file proof.json --json`. On mismatch repeat the selection. Resolve missing links in the original document. Stop on BLOCKED, UNKNOWN or a partial catalog. Required network checks need the same trusted provider passed by the caller to the API. A selection does not assign work.

Preserve unrelated changes. Reproduce the expected behavior with a failing test, implement only the agreed stage and rerun the test. Follow the project’s impact analysis and verification rules. Run `planstage check --all --json` after edits. Record what ran, what failed and what remains unverified. Report the stage and changed paths without advancing another stage.

Read strategy from status and verified context. Deliver to strategy.epic when present, otherwise strategy.target. Use a distinct commit or MR per stage. For GitLab supply the same trusted --project URL to next, why and context.
