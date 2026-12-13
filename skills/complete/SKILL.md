---
name: planstage-complete
description: Use when checking final acceptance or closing a PlanStage plan after its stages have been delivered.
---

# Check acceptance before closure

Read the plan and project policy. Replace ID with the full plan ID.

```sh
planstage doctor --json
planstage contracts ID --json
planstage check --all --json
```

Set EVIDENCE to the project-approved evidence JSON path relative to the repository root. Stop if it is unavailable. Run `planstage delivery ID --file "$EVIDENCE" --json` and require READY. If the project requires a provider connection, use its trusted integration to verify delivery.

Match every required check, delivery, approval and CI result to the correct revision. Stop on missing, failed, blocked or unknown required evidence. Never convert an unverified result into acceptance.

Only when closure is authorized and all requirements pass, set REV to the plan's current revision from doctor and REASON to the acceptance rationale. Preview with `planstage complete ID --reason "$REASON" --revision "$REV" --dry-run --json`. Inspect the destination, changed files and links. If the document changed, repeat verification. Otherwise rerun that exact command without `--dry-run` and verify the resulting status and index with doctor. Report remaining risks. Do not publish or merge as part of closure.
