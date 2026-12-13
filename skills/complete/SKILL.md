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

Set EVIDENCE to the project-approved evidence JSON path relative to the repository root. Stop if it is unavailable. Use the same trusted provider throughout. For GitHub use the API. For GitLab configure glab and set PROJECT to the trusted HTTPS project URL. For a fully local or manual workflow omit `--project "$PROJECT"` from all four commands.

```sh
planstage delivery ID --file "$EVIDENCE" --project "$PROJECT" --json
planstage acceptance ID --file "$EVIDENCE" --project "$PROJECT" --json
```

Require exit code 0 and READY from each check. Delivery covers the stages. Check the strategy and any required epic integration in acceptance. Keep the epic branch until the receipt is written. Recheck both tips after changes.

Match every required check, delivery, approval and CI result to the correct revision. Stop on missing, failed, blocked or unknown required evidence. Never convert an unverified result into acceptance.

Check `git status --short`, `git diff` and `git diff --cached` separately. With ordinary records, a matching preview digest can coexist with unrelated edits in the working tree or index. Confirm that the checks cover the recorded commits.

Read the current revision from the plan. Set REV and REASON, then preview.

```sh
planstage complete ID --file "$EVIDENCE" --project "$PROJECT" --reason "$REASON" --revision "$REV" --dry-run --json
```

Check READY, the destination, the expected revision, files and links. Only when closure is authorized, set DIGEST to the returned previewDigest and apply with the same inputs.

```sh
planstage complete ID --file "$EVIDENCE" --project "$PROJECT" --reason "$REASON" --revision "$REV" --preview-digest "$DIGEST" --json
planstage receipt ID --json
planstage doctor --json
```

Require exit code 0 and READY before reading the receipt. Stop on a stale preview and review fresh evidence. After an interruption preserve the journal and lock. Have the owner exclude concurrent access, check the worktree Git directory and confirm the PID exited before moving the unchanged lock to a backup. Never move a live or unknown lock. Resume with the original apply arguments. Preserve conflicting edits. Report historical limits and remaining risks. Do not publish or merge as part of closure.

For enterprise check both GitLab branch tips and the plan MR even for commit delivery. Keep the receipt and index changes together for the closure MR. Never reuse a digest after a change of approvals, CI or branch tips.
