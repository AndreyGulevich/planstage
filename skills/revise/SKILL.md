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

Before writing, repeat doctor. If the revision changed, reread and reconcile first. In a connected project use managed write with the full ID and current revision. Save the returned actor and operationId. After losing a response check `planstage operations --json` and retry only with the original inputs, --actor and --operation-id. For an assigned v3 or v4 stage, use `assignments ID --json` to confirm that you own a current assignment and that its `localRevision` matches the document. Include `--stage` and the current `--assignment-version`. Keep the returned `localRevision` and `assignmentVersion`. Send revisions that affect other stages or the plan basis to the coordinator. In v4 coordinator mode, the coordinator also refreshes stale assignments. Use managed writes for all registered documents. In a local v2 installation use the project's revision-aware editor where available. Otherwise make a narrow patch against the exact original text. Leave generated regions to their owner.

Run `planstage contracts ID --from HEAD --json` for a tracked plan and `planstage check --all --json`. Review the diff for unexpected changes and invalidated checks. Report any required reapproval before implementation.

Preserve the strategy header and shared configuration. Reconfirm a change of strategy against the approved plan ID. Refresh evidence and assignments after the revision changes.

For enterprise require a new plan MR before starting after a strategy change. Once work begins, preserve the original strategy and use a separate plan for a different process.
