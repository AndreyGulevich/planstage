# Upgrading from 0.3.0 to 0.3.1

Finish or recover pending writes with 0.3.0 before switching clients. Repeat the
completion preview for plans with a final MR. Its digest now includes the original
comparison SHAs. Existing receipts remain readable. Check that the exact local
branch names exist and that neither name is a directory prefix of the other.

Use the update commands below for project and agent manifests. To exercise the
upgrade and rollback offline, set `PLANSTAGE_030_ARCHIVE` to the absolute path of
the original 0.3.0 archive before running `npm test`. Its SHA-256 is
`28c1e407638067b72ee1cf5e0d66dce608613025d61c47967d925f44b4f3b39b`.

# Upgrading from 0.2.1 to 0.3.1

Keep the previous archive, Git revision, locks, plans, configuration, CI, manifests,
receipts and managed files together. Recover unfinished writes with the original tool.
Use a disposable checkout and install the new package in a separate tool directory.
Preview `planstage update --dry-run --json`, review the diff, then apply
`planstage update --revision SHA256`. Repeat for `agent update --agents codex` with
its own preview revision. Preserve edited files when resolving conflicts.

Run doctor and check --all, then test all clients and CI before adding
[planDelivery](plan-delivery.md). Without the new flags, documents stay on v1.
An explicit project pin to schemaVersion 1 prevents v2. Remove that pin only after
upgrading all readers. Consumers of the TypeScript Plan interface must now account
for schemaVersion 1 or 2 and optional strategy. Schema definitions, receipts,
directory markers and installation manifests keep their own format versions.
The previous client rejects v2. For rollback, save new plans and evidence separately,
finish or recover outstanding transactions, then restore the complete previous snapshot
and original tools. Do not remove strategy metadata to force compatibility.

To test both upgrade and rollback offline, set `PLANSTAGE_021_ARCHIVE` to the
absolute path of the original 0.2.1 archive before running `npm test`. Its SHA-256 is
`5f3a766f3e4c2529b367f3f26896341df5038ad94739c557de5c2fa5ea0a290e`.

# Moving from the PlanFlow preview

Use a separate checkout. Save the original tool, configuration, manifests, instructions, plans and any project-specific adapters together. Finish outstanding writes with the original tool first.

1. Install the reviewed `planstage@0.3.1` archive and change imports to `import { createPlanStage } from "planstage"`. The previous factory name `createPlanflow` remains an alias. Update executable paths to `planstage`.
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
