---
name: planstage-revise
description: Use when correcting PlanStage criteria, changing stage boundaries or incorporating review feedback into a plan.
---

# Revise a plan without losing edits

Start at the project root. Use the full plan ID for ID.

```sh
planstage doctor --json
planstage contracts ID --json
```

Read the current Markdown path and record its revision. Check the requested correction against the contract and the project's change policy. For a criterion such as FR-02, trace every associated stage and check. Preserve stable IDs, author notes, existing evidence and unrelated changes.

Before writing, repeat doctor. If the revision changed, reread and reconcile first. In an enrolled project use managed write with full ID, current revision, --actor and a unique --operation-id for each change, including registered v2 plans. For an assigned v3 stage include --stage and the current --assignment-version. Keep the returned localRevision and assignmentVersion. Coordinate changes to the basis with the owner. Never patch managed documents outside the registry. Without enrollment use the project's revision-aware editor where available. Otherwise make a narrow patch against the exact original text. Leave generated regions to their owner.

Run `planstage contracts ID --from HEAD --json` for a tracked plan and `planstage check --all --json`. Review the diff for unexpected changes and invalidated checks. Report any required reapproval before implementation.

Preserve the strategy header and shared configuration. Reconfirm a change of strategy against the approved plan ID. Refresh evidence and assignments after the revision changes.

For enterprise require a new plan MR before starting after a strategy change. Once work begins, preserve the original strategy and use a separate plan for a different process.
