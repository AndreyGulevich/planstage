---
name: planstage-plan
description: Use when a feature needs a new PlanStage v2 or v4 plan or an existing v2–v4 proposal might already cover it. For a bound Desktop planning request use planstage-planning.
---

# Plan one change

**Format boundary.** For OpenSpec changes, use the separate `planstage` skill and stop before the legacy instructions below. Search with `explore`. For an ordinary change inspect `status` and preview `attach`. For a new change preview `propose`. Preserve the chosen schema, original tasks and manual text. Activation needs separate authorization. Core does not import or execute previous plans, including v5. Preserve their files, history and Git index. The following instructions apply only to the earlier installation described above.

In a dedicated Desktop chat with a bound planning request, follow `planstage-planning`. Reuse only the search, analysis and composition guidance here. Skip setup, creation, publication and recovery instructions below.

Work from the project root. Follow its planning rules. Use the project's installed PlanStage executable in place of `planstage` if needed.

```sh
planstage doctor --json
planstage config --json
```

Search the returned plans by title, slug and ID. Open the matching Markdown path and its linked requirements before creating anything. Check closed plans for relevant decisions. If several plans match, resolve the scope first.

Check the registry state with `planstage catalog --json` before creating a proposal. Confirm the project policy and the CLI syntax in `planstage create --help`. Stop on an incomplete installation, a legacy registry or an unknown state. Use the original client with its original registry. Never replace a missing registry automatically. Use the project creation command to generate the identity and index entry. Describe the observable outcome, exclusions, risks and rollback. Link each requirement to a stage and a check with a reproducible expected result. Record prior rules with a file, full commit SHA and anchor where available.

Replace ID with the actual plan ID. Check `planstage overlaps ID --json` and `planstage check --all --json`. Treat file hints as leads and unknown coverage as insufficient evidence. Report unresolved choices and stop at the proposal.

Before opening a second plan, use `planstage next --verified --json` to check active work. For GitLab add `--project HTTPS_URL` matching origin. A partial catalog or UNKNOWN cannot authorize a start. Keep one ID and one index entry. Declare prerequisite IDs and associate each CHECK with its stage through traceability or an explicit ST reference.

Require project configuration version 2. In a new Git project run `planstage init --schema-version 4 --non-interactive --json` and confirm registry protocol 3 and READY. In a clone with existing plans, require the shared registry or a separately approved independent start for drafts without results. With a connected registry use `planstage create --schema-version 4 --name TITLE --slug SLUG --issue ISSUE` for v4. For v4 plans without `ownership`, choose the approved assignment mode and supply stage owners in `composition.actors.owners` for `planned`. Use approved composition and stage files. Save the returned actor and operationId. On a lost response check `planstage operations --json` before retrying with the original inputs and IDs. Preview with `--dry-run` before applying. When using the builder, require both READY and `canCreate: true` before confirming. For enterprise specify the strategy in `--composition` or an approved preset. Use managed writes. For plans without `ownership`, leave publication of the basis to the authorized coordinator after review.

For enterprise v4 with `coordination.mode: single-owner`, sign in to GitLab through glab. Replace HTTPS_URL with the trusted project URL matching origin. First preview this MR plan targeting next.

```sh
planstage create --schema-version 4 --name Timer --slug timer --issue TEST-1 --composition '{"strategy":{"delivery":"mr","target":"next"}}' --project HTTPS_URL --dry-run --json
```

Check READY and the proposed owner. Only after authorization, create the plan with the same inputs.

```sh
planstage create --schema-version 4 --name Timer --slug timer --issue TEST-1 --composition '{"strategy":{"delivery":"mr","target":"next"}}' --project HTTPS_URL --json
```

Check `planstage status ID --json` for the individual plan. GitLab supplies the user ID recorded in `ownership.owner`. Never set it from an actor ID. For plans with `ownership` keep the plan MR and review requirements. Skip basis publication and assignments for those plans. Existing plans without this field retain their original policy.

In an existing local v2 installation without a registry require schemaVersion 2 with strategy in every plan. Stop on migration errors and use migrate-delivery on a separate copy. For portable profiles, create saves workflow.delivery and the git.target branch by default. Without planDelivery only the default is available. If planDelivery.allowed is present, check every choice against it, including the default. Only portable profiles allow epic integration mode none.

For enterprise and descendants in local v2, always provide --delivery and --target. For an epic also set --epic and --epic-merge git|mr explicitly. Use only effective planDelivery choices. Plan approval always targets the final branch.
