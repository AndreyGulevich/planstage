---
name: planstage-revise
description: Use when correcting PlanStage v2–v4 criteria, changing stage boundaries or incorporating review feedback into a plan.
---

# Revise a plan without losing edits

**Format boundary.** For OpenSpec changes, use the separate `planstage` skill and stop before the legacy instructions below. Compare current materials against the accepted snapshot. Preview `revise` with the full current stamp as expected. Check mappings, lost evidence and required approvals before confirming the exact proposal. Core does not import or execute previous plans, including v5. Preserve their files, history and Git index. The following instructions apply only to the earlier installation described above.

Start at the project root. Use the full plan ID for ID.

```sh
planstage doctor --json
planstage contracts ID --json
```

Read the current Markdown path and record its revision. Check the requested correction against the contract and the project's change policy. For a criterion such as FR-02, trace every associated stage and check. Preserve stable IDs, author notes, existing evidence and unrelated changes.

Before writing, repeat doctor. If the revision changed, reread and reconcile first. In a connected project use managed write with the full ID and current revision. Save the returned actor and operationId. After losing a response check `planstage operations --json` and retry only with the original inputs, --actor and --operation-id. Check `planstage status ID --json` for this plan. In enterprise v4 with `ownership`, require the matching authenticated GitLab owner. Use the trusted `--project HTTPS_URL`, verify readiness for a stage edit and include the stage and current revision without an assignment version. Skip publication and assignments.

For plans without `ownership`, follow the existing coordination policy. For an assigned v3 or v4 stage, use `assignments ID --json` to confirm that you own a current assignment and that its `localRevision` matches the document. Include `--stage` and the current `--assignment-version`. Keep the returned `localRevision` and `assignmentVersion`. Send revisions that affect other stages or the plan basis to the coordinator. In v4 coordinator mode, the coordinator also refreshes stale assignments. Use managed writes for all registered documents. In a local v2 installation use the project's revision-aware editor where available. Otherwise make a narrow patch against the exact original text. Leave generated regions to their owner.

Run `planstage contracts ID --from HEAD --json` for a tracked plan and `planstage check --all --json`. Review the diff for unexpected changes and invalidated checks. Report any required reapproval before implementation.

Preserve the strategy header and shared configuration. Reconfirm a change of strategy against the approved plan ID. Refresh evidence after the revision changes. Refresh assignments only where applicable.

For enterprise require a new plan MR before starting after a strategy change. Once work begins, preserve the original strategy and use a separate plan for a different process.
