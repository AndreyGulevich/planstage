# Moving from the PlanFlow preview

Use a separate checkout. Save the original tool, configuration, manifests, instructions, plans and any project-specific adapters together. Finish outstanding writes with the original tool first.

1. Install the reviewed `planstage@0.2.1` archive and change imports to `import { createPlanStage } from "planstage"`. The previous factory name `createPlanflow` remains an alias. Update executable paths to `planstage`.
2. Existing projects keep `.planflow/`, including local schemas. New projects use `.planstage/`. If both directories exist, reconcile them manually before running the tool. A project with configuration but no installation manifest can use the reader directly. Do not initialize over an existing configuration.
3. For a managed installation, run `planstage update --dry-run --json`. Inspect the file list and conflicts. Apply with `planstage update --revision SHA256` using the preview revision. Keep a backup of old manifests for rollback. The preview tool may reject updated manifests.
4. Save any local agent skill changes. The new installer writes separate `planstage-*` skills. Review `planstage agent install --agents codex --dry-run`, install the selected skills and retire old copies after verifying the new instructions. CI templates use the `PLANSTAGE_` variable prefix. Configure credentials through the trusted runner.
5. Check `planstage doctor`, `planstage check --all` and the project's acceptance checks. Restore the original snapshot and tool together if anything fails. Directory format version 1 preserves its existing internal markers and backup names.

## Local evidence

For a project configured with the local provider, replace each example value with the actual test result. Include one successful record per stage and check. Use a regular commit with one parent that belongs to the target branch. The log must be a nonempty UTF-8 file inside the project.

```json
{
  "records": [
    {
      "plan": "PLAN-20261213-TIMER",
      "stage": "ST-01",
      "check": "CHECK-01",
      "source": "commit",
      "revision": "SHA-256 of the current plan",
      "input": "Full commit SHA",
      "author": "Reviewer",
      "limitations": ["Local verification only"],
      "log": "logs/timer.txt",
      "digest": "SHA-256 of the log",
      "result": "passed"
    }
  ]
}
```

Run `planstage delivery timer --file proof.json --json`. Only READY counts as verified. Keep sensitive logs private. GitHub and GitLab delivery verification uses a trusted provider passed to the JavaScript API.

The [historical matrix](preview-upgrade.ru.md) covers two private preview releases and requires their exact archives.

## From 0.1.0 to 0.2.1

Start in a disposable copy. Keep the 0.1.0 archive (SHA-256
`c8e18a441d87e181c4f8108995a7d6344a68aa99851244cc90a58ccae80a01f6`),
its lockfile and the current Git revision. Save the tree including untracked plans,
indexes, assets, local schemas, adapters, configuration, CI rules, agent instructions
and both installation manifests. Record missing manifests too. Save the 0.2.1
archive and its SHA-256 separately. Compare the same package bytes in every copy.

Run the old and new clients from separate tool directories. For managed installations
preview `update --dry-run --json`, review the diff, then apply `update --revision SHA256`.
Repeat with `agent update --agents codex --dry-run --json` and that command's own
`--revision SHA256`. Repeat both previews and expect empty files, directories and conflicts.
Resolve manual edits outside the installer first. A client without a manifest keeps
its current adapter. Never initialize over it. In this repository, setting
`PLANSTAGE_BASE_ARCHIVE` to an absolute path to the saved 0.1.0 archive runs the two
synthetic installations with the old executable during `npm test`. This requires
a populated npm cache. The normal offline fixture contains the managed files from 0.1.0.
For a second upgrade and rollback from candidate 0.2.0, also set
`PLANSTAGE_PREVIOUS_ARCHIVE` to the absolute path of that archive (SHA-256
`d557bbd2acb40f0df575e13ce270efb70096b82667c6756ea9b350cf5042a5e3`).

**Breaking change.** Replace `transition(id,"complete",...)` and the old CLI invocation.
Use [the two calls and recovery procedure](acceptance.md). Supply evidence for the
current revision. Keep proof and logs outside all paths being moved or updated.
Archive the receipt separately from mutable logs. An existing completed plan without
a receipt has no new historical verification. Run the project's positive and negative
checks before changing either adapter.

For rollback, finish or recover the outstanding transaction first. Preserve subsequent
edits, logs, receipts and any data the old client cannot represent separately.
Restore each saved installation with its exact manifests, managed files, lockfile,
adapter and CI rules before switching executables. Check absent files are still absent.
Compare hashes and the index, run doctor and repeat both baseline cases. Resolve
subsequent edits manually. Do not point 0.1.0 at a newer manifest.
