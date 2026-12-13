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

For required dependencies, set EVIDENCE to the project-approved evidence JSON path relative to the repository root. Run `planstage delivery ID --file "$EVIDENCE" --json` and inspect the prerequisite entries in steps. An unfinished current stage can block the overall report. Check prerequisite IDs and revisions separately. A first stage with no prerequisites still needs the project's required approvals. Stop if required evidence is missing, blocked or unknown. Do not infer approval from a clean document.

Preserve unrelated changes. Reproduce the expected behavior with a failing test, implement only the agreed stage and rerun the test. Follow the project’s impact analysis and verification rules. Run `planstage check --all --json` after edits. Record what ran, what failed and what remains unverified. Report the stage and changed paths without advancing another stage.
