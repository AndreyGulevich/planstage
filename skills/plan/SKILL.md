---
name: planstage-plan
description: Use when a feature needs a new PlanStage plan or an existing proposal might already cover it.
---

# Plan one change

Work from the project root. Follow its planning rules. Use the project's installed PlanStage executable in place of `planstage` if needed.

```sh
planstage doctor --json
planstage config --json
```

Search the returned plans by title, slug and ID. Open the matching Markdown path and its linked requirements before creating anything. Check closed plans for relevant decisions. If several plans match, resolve the scope first.

Check whether the project is enrolled before creating a proposal. Confirm the project policy and the CLI syntax in `planstage create --help`. Stop if enrollment is uncertain. Use the project creation command to generate the identity and index entry. Describe the observable outcome, exclusions, risks and rollback. Link each requirement to a stage and a check with a reproducible expected result. Record prior rules with a file, full commit SHA and anchor where available.

Replace ID with the actual plan ID. Check `planstage overlaps ID --json` and `planstage check --all --json`. Treat file hints as leads and unknown coverage as insufficient evidence. Report unresolved choices and stop at the proposal.

Before opening a second plan, use `planstage next --verified --json` (add `--actor ACTOR` in an enrolled project) to check active work. A partial catalog or UNKNOWN cannot authorize a start. Keep one ID and one index entry. Declare prerequisite IDs and associate each CHECK with its stage through traceability or an explicit ST reference.

Require project configuration version 2. In an enrolled project keep existing plans in their current format until explicit migration. Read the registry protocol from `planstage catalog --json`. With protocol 1, use `create --name TITLE --slug SLUG --issue ISSUE --actor ACTOR --operation-id OP` for v3. Protocol 2 creates v4 by default. For v4, choose the approved assignment mode and supply stage owners in `composition.actors.owners` for `planned`. Use a fresh project-wide operation ID, approved composition and stage files. Preview with `--dry-run` before applying. When using the builder, require both READY and `canCreate: true` before confirming. For enterprise specify the strategy in `--composition` or an approved preset. Use managed writes. Leave publication of the basis to the authorized coordinator after review.

Without enrollment require schemaVersion 2 with strategy in every plan. Stop on migration errors and use migrate-delivery on a separate copy. For portable profiles, create saves workflow.delivery and the git.target branch by default. Without planDelivery only the default is available. If planDelivery.allowed is present, check every choice against it, including the default. Only portable profiles allow epic integration mode none.

For enterprise and descendants before enrollment, always provide --delivery and --target. For an epic also set --epic and --epic-merge git|mr explicitly. Use only effective planDelivery choices. Plan approval always targets the final branch.
