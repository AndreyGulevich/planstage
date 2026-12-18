---
name: planstage-complete
description: Use when checking final acceptance or closing a PlanStage v2–v4 plan after its stages have been delivered.
---

# Check acceptance before closure

**Format boundary.** For OpenSpec changes, use the separate `planstage` skill and stop before the legacy instructions below. Check delivery, verification and authorization for the entire archive and specifications. If publication is pending, follow status.pending and recover the original complete. Never issue a second publication. Core does not import or execute previous plans, including v5. Preserve their files, history and Git index. The following instructions apply only to the earlier installation described above.

Read the plan and project policy. Replace ID with the full plan ID.

```sh
planstage doctor --json
planstage contracts ID --json
planstage check --all --json
```

Before formal acceptance, remind the user to run the `planstage-verify-change` skill with the full plan ID if the current plan revision and implementation have not yet been reviewed together. If a current report exists, surface unresolved findings and verification gaps. This review is optional. Always run the required delivery and acceptance checks before closure.

For connected projects, use the full ID, current REV and the same executor throughout. Resolve outstanding writes before acceptance. For managed v3 and v4 check `planstage status ID --json` for this plan.

- Enterprise v4 with `ownership` requires the authenticated GitLab user matching `ownership.owner`, no published basis and no assignments. Never publish a basis or claim a stage.
- Without `ownership`, including older plans in the same project, confirm the published basis is active and matches the current revision. Check `planstage assignments ID --json` and resolve every active assignment, including stale ones, before closure.

Set EVIDENCE to the project-approved evidence JSON path relative to the repository root. Stop if it is unavailable. Use the same trusted provider throughout. For GitHub use the API. For GitLab configure glab and set PROJECT to the trusted HTTPS project URL. For a fully local or manual workflow omit `--project "$PROJECT"` from the delivery, acceptance and completion commands.

```sh
planstage delivery ID --file "$EVIDENCE" --project "$PROJECT" --json
planstage acceptance ID --file "$EVIDENCE" --project "$PROJECT" --json
```

Require exit code 0 and READY from each check. Delivery covers the stages. Check the strategy and any required epic integration in acceptance. Keep the epic branch until the receipt is written. Recheck both tips after changes.

Match every required check, delivery, approval and CI result to the correct revision. Stop on missing, failed, blocked or unknown required evidence. Never convert an unverified result into acceptance.

Check `git status --short`, `git diff` and `git diff --cached` separately. With ordinary records, a matching preview digest can coexist with unrelated edits in the working tree or index. Confirm that the checks cover the recorded commits.

## Connected projects

Use the API when an external registry or trusted check source is required. With local CLI access retain the same provider flags as above. For local or manual delivery omit `--project`.

```sh
planstage complete ID --revision REV --reason "$REASON" --file "$EVIDENCE" --project "$PROJECT" --dry-run --json
planstage complete ID --revision REV --reason "$REASON" --file "$EVIDENCE" --project "$PROJECT" --digest DIGEST --json
```

Review the READY preview, files and links before applying with authorization. Use its previewDigest as DIGEST. Require READY and exit code 0, then read `receipt ID --json` and run `doctor --json`.

After losing a reply or receiving UNKNOWN, stop new writes until you reconcile the outcome in the original worktree. Preserve the journal. Check `planstage operations --json` for the original ACTOR, OP, input digest and state. Compare actual files, including the receipt and indexes, against the preview. Retrieve a finished result with identical inputs and `--actor ACTOR --operation-id OP`. Omitting OP starts a new operation.

For an open operation stop the previous writer. Separately verify any required epic integration, branch tips, final MR approval and CI. Saved checks may omit the final approval. Stop on changed or unknown facts. For GitLab use the same project as before.

```sh
planstage recover ID --actor ACTOR --operation-id OP --project "$PROJECT" --json
```

Omit `--project "$PROJECT"` for local delivery without GitLab. Use the original adapters through the API if required. Failed checks can leave the operation open with partial file changes. Successful recovery may finish the remaining writes. Recheck the operation state, `applied`, actual files, receipt and doctor. Never assume rollback or follow the local v2 procedure below.

## Existing local v2 projects without a registry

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

Require exit code 0 and READY before reading the receipt. Stop on a stale preview and review fresh evidence. After an interruption preserve the journal and lock. Have the owner exclude concurrent access, check the worktree Git directory and confirm the PID exited before moving the unchanged lock to a backup. Never move a live or unknown lock. Resume with the original apply arguments. The local procedure rechecks external facts and can restore verified files if confirmation is lost. Preserve conflicting edits. Report historical limits and remaining risks. Do not publish or merge as part of closure.

## Both modes

For enterprise check both GitLab branch tips and the plan MR even for commit delivery. Keep the receipt and index changes together for the closure MR. Never reuse a digest after a change of approvals, CI or branch tips.
