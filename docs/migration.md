# Moving from the PlanFlow preview

Use a separate checkout. Save the original tool, configuration, manifests, instructions, plans and any project-specific adapters together. Finish outstanding writes with the original tool first.

1. Install `planstage@0.1.0` and change imports to `import { createPlanStage } from "planstage"`. The previous factory name `createPlanflow` remains an alias. Update executable paths to `planstage`.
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
