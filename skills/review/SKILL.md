---
name: planstage-review
description: Use when reviewing a PlanStage v2–v4 stage, checking a revised proposal or comparing contract evidence across revisions.
---

# Review immutable snapshots

**Format boundary.** For OpenSpec changes, use the separate `planstage` skill and stop before the legacy instructions below. Read status, scope and comparison for the exact generation. Check the schema, source of rules, author independence, mandatory remarks and evidence. Keep the review read-only. Core does not import or execute previous plans, including v5. Preserve their files, history and Git index. The following instructions apply only to the earlier installation described above.

Keep the review read-only. Run `planstage doctor --json` for local orientation. Resolve the plan ID, stage ST and full commit SHAs for the agreed base, previous review and current head. Keep unrelated worktree edits out of the comparison.

```sh
git diff BASE...HEAD_SHA
git diff PRIOR HEAD_SHA
planstage contracts ID --from BASE --ref PRIOR --to HEAD_SHA --stage ST --json
```

Replace the uppercase arguments. On first review omit the second diff and the `--ref PRIOR` pair. Read the plan at its path in each snapshot. Compare the last history entry with the previous review and use top-level changes for the overall scope. Check moved requirements on both sides. Inspect each stage, check and evidence binding against the actual code and test results.

Treat unknown coverage as missing data. A file hint alone cannot prove conflict. Report findings with severity, path, reproduction and impact. Separate unresolved evidence from defects. Leave publication to the project's authorized process.

Compare schemaVersion and strategy by full plan ID with the approved revision. Flag removed plans, changed targets and weaker integration requirements. Check each delivery reference against its stage branch.

Check `ownership` for each enterprise v4 plan. When present, verify the authenticated GitLab authors of the plan and stage MRs against the approved owner for each revision. Verify any transfer separately. Flag published bases or active assignments for these plans. Plans without `ownership` retain their existing assignment rules.

For enterprise check target for the plan MR and stageTarget for each delivery. Require approval and dependencies before each integration. Check mandatory reviews against the exact plan revision or stage result SHA. For independent review require a trusted reviewer and the full verified list of authors. Check manual and automated acceptance separately. The selected executor ID cannot prove identity or approval. Check each plan against its policy and flag format changes or archive exceptions that lack approval.
