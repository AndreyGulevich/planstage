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

Read the current revision from the plan. Set REV and REASON, then preview.

```sh
planstage complete ID --file "$EVIDENCE" --reason "$REASON" --revision "$REV" --dry-run --json
```

Check READY, the destination, the expected revision, files and links. Only when closure is authorized, set DIGEST to the returned previewDigest and apply with the same inputs.

```sh
planstage complete ID --file "$EVIDENCE" --reason "$REASON" --revision "$REV" --preview-digest "$DIGEST" --json
planstage receipt ID --json
planstage doctor --json
```

Remote projects require the trusted API client for both calls. Stop on a stale preview and review fresh evidence. After an interruption preserve the journal and lock. Have the owner exclude concurrent access, check the worktree Git directory and confirm the PID exited before moving the unchanged lock to a backup. Never move a live or unknown lock. Resume with the original apply arguments. Preserve conflicting edits. Report historical limits and remaining risks. Do not publish or merge as part of closure.

Check strategy and the separate epic result in acceptance. Keep the epic branch until the receipt is written. For GitLab pass the same trusted --project URL to acceptance and both complete calls. Recheck both tips after changes.
