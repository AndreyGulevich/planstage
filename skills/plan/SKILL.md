---
name: planstage-plan
description: Use when a feature needs a new PlanStage plan or an existing proposal might already cover it.
---

# Plan one change

Work from the project root. Follow its planning rules. Use the project's installed PlanStage executable in place of `planstage` if needed.

```sh
planstage doctor --json
planstage config --json
```

Search the returned plans by title, slug and ID. Open the matching Markdown path and its linked requirements before creating anything. Check closed plans for relevant decisions. If several plans match, resolve the scope first.

For a new proposal, use the project's creation command or the installed template in the active directory. Fill the identity and index entry. Describe the observable outcome, exclusions, risks and rollback. Link each requirement to a stage and a check with a reproducible expected result. Record prior rules with a file, full commit SHA and anchor where available.

Replace ID with the actual plan ID. Check `planstage overlaps ID --json` and `planstage check --all --json`. Treat file hints as leads and unknown coverage as insufficient evidence. Report unresolved choices and stop at the proposal.

Before opening a second plan, use `planstage next --verified --json` to check active work. A partial catalog or UNKNOWN cannot authorize a start. Keep one ID and one index entry. Declare prerequisite IDs and associate each CHECK with its stage through traceability or an explicit ST reference.

For vinteo-v1 and descendants, always provide --delivery and --target. For an epic also set --epic and --epic-merge git|mr explicitly. Use only effective planDelivery choices. Plan approval always targets the final branch. Stop on migration errors. Only portable profiles support none or implicit v1 delivery.
