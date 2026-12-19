# Upgrading to PlanStage 0.16.0-beta.1

## Default plan format

For a new OpenSpec project, `planstage init` creates `.planstage/core.yaml` version 4. Plain `planstage create` previews a draft. Apply it separately with the operation ID and digest. Installing the package preserves old files.

| Goal | Procedure |
| --- | --- |
| Keep v2–v4 with configuration version 2 | For a supported local v2 installation or a connected format 3 registry, [update managed files and installed skills](#managed-installations) using separate previews. Check [registry compatibility](#registry-format-3) first. |
| Convert v1 settings or plans to v2 | Follow [catalog migration](#catalog-migration) before managed updates. With a registry binding, only inventory is available. |
| Start an OpenSpec plan | No previous plans, including Core v5, can be imported or executed by this Core. Preserve history, local changes and the Git index. Reconcile outstanding operations. Configure a new project separately and use [attach for an existing OpenSpec change](core-migration.ru.md#просмотр). |

In alpha.4 the CHECK reuse key includes the project, plan, generation and actor. Before accepting open work, obtain fresh reports through a trusted Core client with the project's `runners`. Preview and apply `verify` with `mode: "final"`, review the results and preview `complete` separately. The CLI alone cannot execute project handlers.

For scripts that use the format 3 registry, pass `--schema-version 4` to `init` and `create`. Local v2 scripts can use `create --schema-version 2`. The library entry points for those workflows are `initProject` and `createPlanStage`.

### Empty v4 project

Core rejects the earlier configuration with `UNSUPPORTED_FORMAT` on plain creation. Keep the configuration and registry. To continue in v4, use the explicit format. For example, in a local project with a commit on `main`, create the first real plan as follows, substituting your own task.

```sh
planstage create --schema-version 4 --name Timer --slug timer --issue DEV-1 --base main --json
```

## Single-owner

For GitLab projects using enterprise v4 with merge requests, set the following
top-level key in `.planstage/config.yaml` before creating a plan.

```yaml
coordination: {mode: single-owner}
```

Pass `--project https://gitlab.example/team/project` matching origin to the
managed CLI commands, or supply a GitLab provider to `createPlanStage`.
Sign in with glab on that host. A new plan records the authenticated numeric
user ID in `ownership: {mode: single, owner: 42}`. Keep the working copy ID
and operation ID for retries. Each clone still needs initialization for its
local journal. The mixed catalog import below also accepts valid single-owner
plans with stage results when this mode is enabled.

Check readiness against the current target before working on a stage. Use
`write` with the current revision and stage, without a claim or assignment
version. A different user is blocked. Missing identity yields UNKNOWN.
One owner coordinates concurrent agents across clones. Local revision checks
cannot reserve a file in a different clone.

Require trusted CI to verify the plan and stage MR authors against the accepted
owner. To transfer a plan, the current owner opens a separate correction MR
changing only the owner ID and planning references. Keep independent review,
CI and merge checks. Update the epic branch too before resuming work.
Existing plans without ownership keep their original coordination policy.

## Local v4 drafts in a mixed catalog

In a Git checkout with an existing config and no registry, run
`planstage init --import-drafts --dry-run --json`. Review the catalog and files,
then run `planstage init --import-drafts --revision SHA256` with that revision.
Commit the manifest. Repeat the preview and confirmation in each new clone.
The operation keeps custom templates, instructions and older documents intact.
It supports legacy documents, v2 and active v4 drafts with pending stages.
For plans without ownership, use `create --schema-version 4` and `write` for drafts. The local registry cannot publish a basis,
assign work, authorize v4 implementation or migrate v2 plans. There is no
automatic switch from this mode to a shared registry. Ordinary init and
independent start retain their existing restrictions.

**Before changing clients**, check [registry compatibility](#registry-format-3). An accepted installation manifest does not authorize writes to an old registry.

**Breaking change for 0.6.1.** Read [From 0.6.1](#from-061) before running any updates. Keep the old executable available until verification is complete.

Keep the previous archive, Git revision, locks, plans, configuration, CI, manifests,
receipts and managed files together. Recover unfinished writes with the original tool.
Use a disposable checkout to test the upgrade and rollback.

<a id="install-the-candidate"></a>

## Install the CLI separately

Install this local build in a temporary tool directory. Set `ARCHIVE` to the absolute path of the [verified archive](../README.ru.md#установка-из-архива) for 0.16.0-beta.1. Use a populated dependency cache for offline installation. Once your registry provides `planstage@0.16.0-beta.1`, you can use that exact version in place of the archive.

```sh
TOOLS=$(mktemp -d)
npm install --prefix "$TOOLS" --ignore-scripts --omit=peer "$ARCHIVE"
PF="$TOOLS/node_modules/.bin/planstage"
"$PF" --version
```

Project and skill manifests from 0.11.0, the local 0.11.1 build, 0.12.0, 0.12.1, 0.13.0, 0.13.1, 0.14.0, 0.15.0, 0.16.0-alpha.2, 0.16.0-alpha.3, 0.16.0-alpha.4, 0.16.0-alpha.5 and 0.16.0-alpha.6 are accepted. Before using `ui --codex`, back up the local Codex journal and its registration marker. Opening a chat with current Desktop permissions makes the journal incompatible with 0.11.0 and 0.12.0 even if you send nothing. Reconcile pending work in Desktop before restoring the backup. Restoring the journal cannot restore chat permissions. On rollback, use a new chat for a restricted adapter if Desktop opened the previous chat with current permissions. See the [Desktop guide](codex-desktop.ru.md).

**Rollback after planning.** Keep the original working copy, selected executor, operation history, registry, both worktree journals (`planstage-codex/v1.json` and `planstage-planning/v1.json`) and their registration markers together. The first planning link with `planning: true` makes the **whole** Codex journal unreadable by versions 0.13.0 through 0.14.0. Even earlier chats return `UNKNOWN`. Disabling the integration leaves these records in place. Resolve pending operations with 0.16.0-beta.1, preserve subsequent changes separately and restore a consistent pre-upgrade backup before switching back. Never remove individual links or edit the markers.

Confirm that the version is `0.16.0-beta.1`. In the same shell, run the following commands
from the root of the disposable checkout.

### Core v6 from alpha.5

Save a consistent copy of the project, registry and journals before upgrading. For plans using a built-in schema, keep the OpenSpec installation at its original path. Compare `core list --json` and `core status --json` with the same plan ID before and after the upgrade. A different schema path can return `OPENSPEC_CHANGED` even if the package versions match. Stop and restore the original schema source. To roll back, restore the complete snapshot at its original path and reinstall the previous client.

### From alpha.6 to beta.1

Use the same snapshot and schema precautions as for alpha.5. If a pending `finish` refers to an invalid `settings.acceptance.scope` and some marks are missing, reconcile it with the original client before switching. If all marks are present, recover with the original key in the same working copy, then correct the scope with `revise`. Compare the inventory and plan status before resuming work. A v4 manifest upgrade does not convert the plan to Core v6.

### Earlier alpha manifests

This build reads v4 project and skill manifests from 0.16.0-alpha.2, 0.16.0-alpha.3, 0.16.0-alpha.4, 0.16.0-alpha.5 and 0.16.0-alpha.6. The skill manifest must contain all seven managed skills. Earlier archives labelled alpha.3 could reject alpha.2 manifests with `REGISTRY_UNAVAILABLE` or `MIGRATION_UNCERTAIN`. Verify the exact archive before updating.

For a local alpha.4, alpha.5 or alpha.6 registry, restore the complete snapshot at its original path. Moving it to a different directory can invalidate the binding. For alpha.2 through alpha.4 use the original client for `core migrate inspect`. Starting with alpha.5, use `doctor --json` for v4 plans and `core list --json` for Core v6. Core 6 rejects `core migrate inspect` and does not import the old plan.

On a disposable v4 copy, set `OLD_PF` to the absolute path of the original CLI. Before updating, save its inventory outside the checkout. Stop if the command fails or reports errors.

```sh
"$OLD_PF" doctor --json
```

Record each ID and revision from `plans[].id` and `plans[].revision`. The two independent previews below cover managed files only. Use the Codex command only if Codex skills were installed.

```sh
"$PF" update --dry-run --json
"$PF" agent update --agents codex --dry-run --json
```

Run the same doctor command again after the previews and compare the IDs and revisions against the saved inventory. An unsupported version returns `UNSUPPORTED_MANIFEST_VERSION` with the manifest path in the update error. Follow [managed installations](#managed-installations) to review conflicts, apply each update with its own revision and verify that repeating it produces no changes.

Stop on failure. Preserve later changes separately and return to the original client with its matching configuration, manifests, managed files, registry, bindings and journals. Never edit versions or checksums to bypass validation.

## Updating the agent skills from 0.11.0

Installing the package leaves existing project skills unchanged. Only update in a supported local v2 or connected format 3 installation. Supported versions before 0.12.0 have five skills. Versions 0.12.0, 0.12.1, 0.13.0, 0.13.1 and 0.14.0 have six, including `planstage-verify-change`. The seventh skill is `planstage-planning`. Install Superpowers separately.

The bundled Codex CLI 0.177.4 listed all seven skills via `skills/list`. The older 0.174.0 check covered only six. Use `--agents codex --client-version 0.177.4` for the tested version or omit `--client-version` for file installation. Discovery alone does not establish model behavior or enable Desktop planning.

For each installed adapter, preview `"$PF" agent update --agents codex --dry-run --json` and review all new or changed files and the manifest. Replace `codex` with the adapter ID.
If the new path already exists outside the old manifest, preserve that file separately
and resolve the conflict before repeating the preview. Apply the latest revision with
`"$PF" agent update --agents codex --revision SHA256`. For rollback restore the previous
skill directory and its manifest together. No plan migration is required for this feature.

## Installation checks

These checks apply to v2–v4. Complete [catalog migration](#catalog-migration) first if the project still uses v1.
Stop older writers and run `planstage doctor --json`. Compare IDs, paths, scopes and document
headers against your backup. Run `planstage list --status STATE --json` for each of
`active`, `blocked`, `verifying`, `completed` and `cancelled`. Stop on errors or discrepancies. Preserve the registry
and clone bindings with your backup. Restoring Markdown alone cannot undo a migration.

Run `"$PF" migration-report --json` on a separate checkout. Check each reported path
and action. Confirm the original installation state separately, since a Git clone
does not copy local registry data. Never use a fresh clone to bypass recovery.

## Catalog migration

Use `migrate-delivery` for the local v1 to v2 transition when the configuration or plans still use v1.
The result has `version: 2` in project settings and `schemaVersion: 2` with `strategy` on each
feature plan, including plans in derived profiles. Skip this procedure for an existing v2–v4 catalog.

With a registry binding, only `--inventory` is available. The tool rejects even a map preview,
as well as apply, resume and restore. Preserve the binding and consult the original registry
and client before any changes. A new clone without the binding cannot establish that the project was local.

Never bump a version by hand. Keep old and new tools separate. Finish pending
writes and approve the transition plan with the old client. Freeze writers and use a
clean, complete Git checkout at the agreed commit. Preserve all plans, archives, assets,
receipts, dependencies, checks and manifests.

```sh
"$PF" migrate-delivery --inventory --json
```

Check the returned head and file hashes against the backup. Resolve every blocker.
Save the owner's reviewed JSON map **outside** the checkout. Set MAP to its absolute
path. Use the proposed `config` after confirming the target and restrictions. For each
feature in every scope include one object in `plans` with its exact `id`, `scope`,
`path`, `revision`, a nonempty `reason` and the chosen `strategy`. Include completed and cancelled plans.

### Portable profiles

Review the proposed configuration. Migration preserves the v1 defaults of GitLab
and MR delivery when `provider.type` or `workflow.delivery` is absent.
For each older plan compare any `proposal` with the
original workflow, branch and evidence. An explicit `planDelivery.allowed` also limits
the default. If no proposal is available, choose a permitted strategy that matches
the actual history. Stop if none matches and review the policy with the owner. For example, local commits on main use
`{"delivery":"commit","target":"main"}`. In a mixed catalog copy each existing
`strategy` unchanged into the map. Include plans split across multiple files only
once per ID. Check that manual acceptance uses `Accepted`, commits use `Committed`
and GitHub PRs and GitLab MRs use `Merged`. Preview checks the recorded status
and distinguishes GitHub `#123` from GitLab `!123`. An incompatible default
leaves the proposal empty. Resolve conflicting histories with the
original tool before migrating. Rebuild evidence for changed revisions. Continue
with the [preview](#preview-and-rollback).

## enterprise

For the 24-section profile, set `schema: enterprise` in project settings and in any plan headers that name the built-in profile.
Update references to its former name in derived schemas (`extends`), CLI scripts and API calls.
The former identifier is no longer accepted. Keep a copy of the original settings for rollback.
Use a fresh installation for managed templates and skills. Do not edit manifest hashes by hand.
The migration command reads the committed Git snapshot. Commit the name change in your disposable checkout before inventory.
For the historical MR checks, both clients must be able to read the base snapshot. Version 1 settings without an explicit schema use the 24-section profile in both clients.

Follow the [consumer acceptance checklist in Russian](enterprise-transition.ru.md)
and [inventory steps](#catalog-migration). For example, a draft
may use `{"delivery":"mr","target":"next"}`. For previously approved work also supply
`history` with `plan` (the original approval result SHA), short `target`, `stageTarget`,
and `stages` listing each delivered stage's `id`, full `sha` and MR number as a string
in `mr` for MR delivery. Verify project, branch, ordering and tip independently.
If evidence is insufficient, stop and resolve the history under the old rules.
Never silently omit an ID. Archive exceptions require separate protected approval.

## Preview and rollback

```sh
"$PF" migrate-delivery --map "$MAP" --dry-run --json
```

Review all path pairs, hashes and scope totals. Save `report` as REPORT and
`previewDigest` as DIGEST. Only apply the owner-approved preview.

```sh
"$PF" migrate-delivery --map "$MAP" --apply --preview-digest "$DIGEST" --json
```

Keep the journal and backup private. If interrupted, exclude concurrent access and
check the lock owner before resuming the exact operation on the same HEAD.

```sh
"$PF" migrate-delivery --resume "$REPORT" --json
```

To undo the local conversion before staging or committing, preview the reverse changes.
Use the reverse preview's `previewDigest` as RESTORE after reviewing them.

```sh
"$PF" migrate-delivery --restore "$REPORT" --dry-run --json
"$PF" migrate-delivery --restore "$REPORT" --preview-digest "$RESTORE" --json
```

After merge use a separate reviewed reverse MR for the complete transition.
Preserve later work and stop if any delivery cannot be represented by the old client.
Compare the original hashes before restoring the old tool.

Switch adapters, lockfile, CI and package together. Pass validated settings as
`config`, protected restrictions as `trusted`, executable callbacks under `hooks`
and the trusted remote client as `provider` to `createPlanStage` for remote checks.
Run `doctor` and `check --all`. Verify plan counts, IDs, manual sections, strategies,
links and evidence against the saved catalog. Follow the [managed installation steps](#managed-installations)
if applicable.

For Enterprise, require fresh approval in target for every open plan, first approval for a
draft or amendment for approved work. Preserve blocked states and all historical
evidence. Leave completed and cancelled plans closed. Verify the approved plan in
the stage destination and require READY before continuing. Validate real GitLab,
required CI jobs and both scopes separately before enabling a consumer.

## Managed installations

For manifests written by 0.6.1, follow [the manual migration](#from-061) instead of the in-place steps below.

Only v1 settings or plans need [catalog migration](#catalog-migration) before managed updates.
For v4, check the [format 3 registry](#registry-format-3) and the project manifest first.
Installation and skill manifests from 0.3.2 and 0.6.0 remain readable.
For an offline upgrade test in the package checkout, point `PLANSTAGE_021_ARCHIVE`,
`PLANSTAGE_032_ARCHIVE`, `PLANSTAGE_060_ARCHIVE`, `PLANSTAGE_0100_ARCHIVE`,
`PLANSTAGE_0110_ARCHIVE`, `PLANSTAGE_0121_ARCHIVE`, `PLANSTAGE_0130_ARCHIVE`,
`PLANSTAGE_0131_ARCHIVE`, `PLANSTAGE_0140_ARCHIVE`, `PLANSTAGE_0150_ARCHIVE`, `PLANSTAGE_0160_ALPHA2_ARCHIVE`, `PLANSTAGE_0160_ALPHA3_ARCHIVE`, `PLANSTAGE_0160_ALPHA4_ARCHIVE`, `PLANSTAGE_0160_ALPHA5_ARCHIVE` and `PLANSTAGE_0160_ALPHA6_ARCHIVE`
at verified archives of 0.2.1, 0.3.2, 0.6.0, 0.10.0, 0.11.0, 0.12.1, 0.13.0, 0.13.1, 0.14.0, 0.15.0, 0.16.0-alpha.2, 0.16.0-alpha.3, 0.16.0-alpha.4, 0.16.0-alpha.5 and 0.16.0-alpha.6 respectively. Run
`PLANSTAGE_ACCEPT_UPGRADE=1 node --test tests/e2e/public-upgrade.test.mjs` after building.
The 0.16.0-alpha.2 archive from `5c1ae3e` has SHA-256 `c67aec26752a2180757d12ae6689143dcf9fa48ca1d0d0624f5fdd1c34153749`.
The published 0.16.0-alpha.6 archive from npm has SHA-256 `d5aaaa18d56c3aecbe75e27193d88794e2148014a2a2687fbc0150eb3b071484`.
The published 0.16.0-alpha.5 archive from npm has SHA-256 `1f134fdba3532a8b7cb46020639367b1ee7eca1bbee45419b05f106630fe0024`.
The published 0.16.0-alpha.4 archive from npm has SHA-256 `56f45bb2cb3a71de48136f5e7a5b9275266f31eb28ba704eaac79d01d288880a`.
The published 0.16.0-alpha.3 archive from npm has SHA-256 `fe249458e653a84167974732e4191776e4da3344eb85cb1ec25befc3ad090aaf`.
The original 0.3.2 SHA-256 is `3c00266eb323d22b715be51392a628ca721ba03397818f845de8e4cec59cac6b`.


If a project manifest exists, preview the managed template, instructions and manifest.

```sh
"$PF" update --dry-run --json
```

Review `dirs`, `files` and `conflicts`. Only project conflicts include a `diff` field,
which may contain instructions. Save local edits separately, resolve conflicts and preview again.
Set `PROJECT_REV` to the latest reviewed project `revision` in this checkout.

```sh
"$PF" update --revision "$PROJECT_REV" --json
```

Run `"$PF" agent list --json` to find client IDs and directories.
Check for `.planstage.json` in each skill directory. The `selected` flag reflects
configuration. Running `init` alone does not install skills. Skip skill updates
if there are no installed skills. If a previously managed manifest is missing,
recover it from the backup before updating.

For each installed client, use its ID in both commands below. This example
assumes `.agents/skills/.planstage.json` exists for Codex.

```sh
"$PF" agent update --agents codex --dry-run --json
```

Resolve any conflicts and repeat the preview. Set `SKILLS_REV` to the latest reviewed
`revision` for this client's skills in this checkout. The project revision cannot authorize this update.

```sh
"$PF" agent update --agents codex --revision "$SKILLS_REV" --json
```

Compare the resulting files with the saved snapshot in the disposable checkout.
Include untracked files. Repeat applicable previews and expect empty `dirs`,
`files` and `conflicts`. Run `"$PF" doctor`, `"$PF" check --all` and project checks.
Repeat the previews in the target checkout before applying there.
For rollback, recover pending operations first, preserve later work separately,
then restore the previous snapshot and tool together.

## From 0.6.1

**Breaking change.** Both `update` and `agent update` exit with code 2 on a 0.6.1
manifest, including during preview. Recreate each affected installation as a unit.
Never edit the version or hashes in a manifest. The project configuration and plans
can stay at v2. No catalog migration is needed for an existing v2 installation.

These steps apply only to local v2 projects without a registry. Generate replacement
files with **0.11.0**, then update them in place with 0.16.0-beta.1. In a fresh Git project, 0.16.0-beta.1
`init --schema-version 4` writes `registryFormat: 3` into the project manifest.
Plain `init` creates `.planstage/core.yaml` for OpenSpec. Copying the v4 manifest
into an unbound local project blocks updates and local writes with `INIT_REQUIRED`.

### 1. Preserve and check the old installation

Stop writers and finish interrupted operations with 0.6.1. Save a complete snapshot
outside the checkout, including untracked files, local edits, settings, plans, assets,
receipts, evidence, client instructions, manifests, the old package and lockfile.
Work in a disposable copy. Set `OLD` to the absolute path of the 0.6.1 executable
and [install 0.16.0-beta.1 separately](#install-the-cli-separately) as `PF`.

Check `.planstage/manifest.json` (or `.planflow/manifest.json`) and each client
directory reported by `agent list` for `.planstage.json`. Skip components that were
never installed. Restore missing manifests from backup if files were previously managed.
The example uses a standard Russian project with local delivery and Codex skills.

```sh
"$OLD" --version
"$PF" --version
"$OLD" doctor --json
"$OLD" check --all --json
"$OLD" agent list --json
"$OLD" update --dry-run --json
"$OLD" agent update --agents codex --dry-run --json
```

Run the last two checks only for installed components. Record the project preview's
`selected` settings. Stop on errors, unexpected changes or conflicts. Save customizations
separately and compare them with the original 0.6.1 files before proceeding.

### 2. Generate clean replacements with 0.11.0

Set `ARCHIVE_0110` to the absolute path of a verified PlanStage 0.11.0 archive.
Install it separately and check that `BRIDGE` reports `0.11.0`.

```sh
BRIDGE_TOOLS=$(mktemp -d)
npm install --prefix "$BRIDGE_TOOLS" --ignore-scripts --omit=peer "$ARCHIVE_0110"
BRIDGE="$BRIDGE_TOOLS/node_modules/.bin/planstage"
"$BRIDGE" --version
```

Use an empty Git project outside both the backup and the working copy. Match the old
schema, language, project type, provider, target branch and configured agents.
For a local schema, copy its trusted definitions and parents to the corresponding
schema directory first. Repeat skill installation for each previously installed client.
Skip skill installation if there were no skills. A skills-only migration needs only
`agent install` with an explicit client ID.

```sh
FRESH=$(mktemp -d)
git init -q -b main "$FRESH"
(
  cd "$FRESH" || exit 1
  "$BRIDGE" init --non-interactive --type generic --schema standard --language ru --provider local --branch main --agents codex &&
  "$BRIDGE" agent install --agents codex
)
```

Stop if generation fails. For custom storage paths or multiple scopes that `init`
cannot reproduce, keep the old installation until the project owner has mapped the
paths and verified the replacement. Do not initialize over the existing project.

### 3. Transfer only managed files

In the disposable copy, compare both manifests and the files listed in `hashes`.
Review the diff before replacing anything. Stop if paths, client IDs or block
boundaries do not match the intended installation.

- For the project, copy the generated template to the same relative path.
  If the manifest includes `AGENTS.md`, replace only the block from
  `<!-- planstage:start -->` through `<!-- planstage:end -->`, including its final
  newline. Keep all surrounding text. Copy the generated project manifest last.
- For each affected client, copy only the generated `<skill>/SKILL.md` files
  listed in that client's manifest, then its `.planstage.json`. For Codex these
  paths are under `.agents/skills/`. Preserve unrelated skills and supporting files.
- Keep the original `config.yaml`, local schemas, plan indexes, plans, assets and
  receipts. Do not copy the fresh project's configuration, empty index or Git directory.

### 4. Verify the intermediate installation

From the disposable copy, check each replaced component with 0.11.0.

```sh
"$BRIDGE" update --dry-run --json
"$BRIDGE" agent update --agents codex --dry-run --json
"$BRIDGE" doctor --json
"$BRIDGE" check --all --json
```

Expect empty `dirs`, `files` and `conflicts` in the previews. Check the original
plan IDs and revisions. Stop if anything differs.

### 5. Update in place and switch to 0.16.0-beta.1

With `PF` pointing to 0.16.0-beta.1, follow the [managed installation steps](#managed-installations)
on the replacement 0.11.0 manifests. Review and apply the project update first,
then each installed client's update with its own preview revision. Expect changes
on the first previews, including the [new skill for Codex](#updating-the-agent-skills-from-0110).
Do not run `init`. Repeat the applicable checks after applying the updates.

```sh
"$PF" update --dry-run --json
"$PF" agent update --agents codex --dry-run --json
"$PF" doctor --json
"$PF" check --all --json
```

Expect empty `dirs`, `files` and `conflicts` in the previews. Verify plan IDs,
revisions, manual text and project checks against the backup. Reconcile saved
customizations separately. Edits inside managed files can cause future conflicts.
Update JavaScript callers to use `await api.next(id)`. Switch the pinned package
and lockfile together with the reviewed replacements and repeat verification.
On failure, stop writers, preserve any subsequent edits and restore the entire
snapshot and 0.6.1 executable together. Repeat the original checks.

## From 0.6.0

Use the [managed installation steps](#managed-installations) to refresh settings
and installed skills. Finish any interrupted conversion with the original client
and repeat the migration preview with the new tool before approving new results.
For the offline upgrade test, the original 0.6.0 archive has SHA-256
`91946bcdf737a26ede5e33645786ee373a9f7f17ec5befe9a4a9caa2e3055c44`.

## From local candidate 0.3.1

Use the [managed installation steps](#managed-installations) to refresh the project
manifest and the implement and complete skills. To exercise rollback offline,
set `PLANSTAGE_031_ARCHIVE` to the absolute path of the original local 0.3.1 archive
before running `npm test`. Its SHA-256 is
`2b9dda777f6d71c9f2e5044bc7ed78527cfb520bb4626a0f005f830f56726868`.

## From 0.3.0

Finish or recover pending writes with 0.3.0 before switching clients. Repeat the
completion preview for plans with a final MR. Its digest now includes the original
comparison SHAs. Existing receipts remain readable. Check that the exact local
branch names exist and that neither name is a directory prefix of the other.

Follow the [managed installation steps](#managed-installations). To exercise the
upgrade and rollback offline, set `PLANSTAGE_030_ARCHIVE` to the absolute path of
the original 0.3.0 archive before running `npm test`. Its SHA-256 is
`28c1e407638067b72ee1cf5e0d66dce608613025d61c47967d925f44b4f3b39b`.

## From 0.2.1

Follow the [managed installation steps](#managed-installations).

Test all clients and CI before enabling additional [delivery modes](plan-delivery.md).
The TypeScript `Plan` type covers v2 and [managed v3 and v4 plans](schemas.md#choose-a-base). All carry a `strategy`. Check `plan.schemaVersion !== 2` before reading `plan.composition`.
Schema definitions, receipts, directory markers and installation manifests keep
their own format versions.
The previous client rejects v2. For rollback, save new plans and evidence separately,
finish or recover outstanding transactions, then restore the complete previous snapshot
and original tools. Do not remove strategy metadata to force compatibility.

To test both upgrade and rollback offline, set `PLANSTAGE_021_ARCHIVE` to the
absolute path of the original 0.2.1 archive before running `npm test`. Its SHA-256 is
`5f3a766f3e4c2529b367f3f26896341df5038ad94739c557de5c2fa5ea0a290e`.

# Moving from the PlanFlow preview

Use a separate checkout. Save the original tool, configuration, manifests, instructions, plans and any project-specific adapters together. Finish outstanding writes with the original tool first.

1. Follow the [installation steps](#install-the-cli-separately) to set `PF` and change imports to `import { createPlanStage } from "planstage"`. The previous factory name `createPlanflow` remains an alias. Update executable paths to `planstage`.
2. Existing projects keep `.planflow/`, including local schemas. New projects use `.planstage/`. If both directories exist, reconcile them manually before running the tool. Follow [catalog migration](#catalog-migration) even for a project without an installation manifest. Do not initialize over an existing configuration.
3. Check that `.planflow/config.yaml` and `.planflow/manifest.json` belong to one supported installation. Catalog migration updates an existing manifest only. If the manifest is absent, **stop before managed updates or skill installation**. Even the skill preview returns `REGISTRY_UNAVAILABLE`. If previously managed, restore the complete matching snapshot and repeat the migration. Otherwise agree on a [supported installation](#registry-format-3) first. [Importing drafts](#local-v4-drafts-in-a-mixed-catalog) changes the project to local v4 coordination and requires a separate decision.
4. For a managed installation, run `"$PF" update --dry-run --json`. Inspect the file list and conflicts. Apply with `"$PF" update --revision SHA256` using the preview revision. Keep a backup of old manifests for rollback. The preview tool may reject updated manifests.
5. Save any local agent skill changes. The new installer writes separate `planstage-*` skills. Preview the selected agent in the verified installation.

```sh
"$PF" agent install --agents codex --dry-run --json
```

6. Resolve conflicts, repeat the preview and install the selected skills with `"$PF" agent install --agents codex --revision SHA256` using the skill preview revision. Retire old copies after verifying the new instructions. CI templates use the `PLANSTAGE_` variable prefix. Configure credentials through the trusted runner.
7. Check `"$PF" doctor`, `"$PF" check --all` and the project's acceptance checks. Restore the original snapshot and tool together if anything fails. Directory format version 1 preserves its existing internal markers and backup names.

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

This historical procedure targets **0.2.1 only**. Keep the original catalog format.
Do not run `migrate-delivery` or the current managed installation procedure here.
To continue from 0.2.1 to the current release, use [From 0.2.1](#from-021) in a separate copy.

Start in a disposable copy. Keep the 0.1.0 archive (SHA-256
`c8e18a441d87e181c4f8108995a7d6344a68aa99851244cc90a58ccae80a01f6`),
its lockfile and the current Git revision. Save the tree including untracked plans,
indexes, assets, local schemas, adapters, configuration, CI rules, agent instructions
and both installation manifests. Record missing manifests too. Save the 0.2.1
archive and its SHA-256 separately. Compare the same package bytes in every copy.

Run the old and new clients from separate tool directories. Set `PF` to the absolute
path of the 0.2.1 executable and verify it with `"$PF" --version`. For a managed project,
run `"$PF" update --dry-run --json`. Review the files and resolve conflicts before
applying `"$PF" update --revision SHA256` with that preview's revision.
For each installed skill set, replace `codex` with its adapter ID and run
`"$PF" agent update --agents codex --dry-run --json`. Review the changes and apply
`"$PF" agent update --agents codex --revision SHA256` with the skill preview's own revision.
Repeat both previews and check that files, directories and conflicts are empty.
Resolve manual edits outside the installer first. A client without a manifest keeps
its current adapter. Never initialize over it.

Run the historical tests from the [0.2.1 source tree](https://github.com/Krivega/planstage/tree/6c6a4810aab81f287c2f0e08d0426660034f2839).
Tests in the current checkout target the current build. In the 0.2.1 checkout, setting
`PLANSTAGE_BASE_ARCHIVE` to an absolute path to the saved 0.1.0 archive runs the two
synthetic installations with the old executable during `npm test`. This requires
a populated npm cache. The normal offline fixture contains the managed files from 0.1.0.
For a second upgrade and rollback from candidate 0.2.0, also set
`PLANSTAGE_PREVIOUS_ARCHIVE` to the absolute path of that archive (SHA-256
`d557bbd2acb40f0df575e13ce270efb70096b82667c6756ea9b350cf5042a5e3`).

**Breaking change.** Replace `transition(id,"complete",...)` and the old CLI invocation.
Use [the 0.2.1 completion and recovery procedure](https://github.com/Krivega/planstage/blob/6c6a4810aab81f287c2f0e08d0426660034f2839/docs/acceptance.md). Supply evidence for the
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

## Registry format 3

**Breaking changes in 0.13.0.** `initProject` is asynchronous. Remove `enroll` and
`upgrade-registry` calls and their API equivalents. The `authority` option, including
`currentActor`, is rejected. Back up files, settings, manifests, the index, registry,
bindings and worktree journals together. Use a single compatible writer generation.

| Initial state | Supported path |
| --- | --- |
| New Git project | Run `"$PF" init --schema-version 4 --non-interactive --json`. Expect `registry.status: READY` and protocol 3. A named branch and an initial commit are required to create a plan. Repeating init reuses the binding. |
| Outside Git | Only project files are configured. Run init again after creating Git in an empty installation. |
| Existing local v2 without a registry | Keep configuration 2, local edits, `complete --preview-digest` and ordinary managed file updates. No automatic migration or registry is added. |
| Older registry, declared or verified | Document reads and diagnostics only. Use the original client with its original registry for writes. No registry history migration or downgrade is provided. Older clients must reject the new binding. |
| Incomplete or damaged installation | Stop writes. Inspect the manifest, binding, snapshot and journals. Recover with the original source. After an interrupted initialization repeat the same init, preserving all files. Never remove state to force a new registry. |
| New clone of a format 3 installation | With the existing `config.yaml`, manifest and no plans, plain `init` selects the previous installer and sets up the local registry. In a clean project it selects Core format 6. With plans, connect to the shared source through the API or explicitly approve a separate start below. |

The tracked installation manifest remains format 1 with `registryFormat: 3` on new
installations. Configuration version is 2. New plans are v4. The registry snapshot
and binding format is 3. A trusted external adapter supplied to both
`await initProject(root, {registry, projectId})` and `createPlanStage({root, registry})`
must support adapter protocol 1 and `supportsV3Snapshot: true`. Supply a stable,
explicit project ID. Linked Git worktrees share a local registry. Separate clones
do not share local assignments.

### Independent start

Use only in a new clone with no previous local registry or pending operations.
Confirm that an isolated history is intended. This cannot detect work in other clones.

```sh
"$PF" init --independent --dry-run --json
# Compare every ID, path, schemaVersion and revision. Use the top-level revision as REV.
"$PF" init --independent --revision "$REV" --json
```

Only a complete catalog of active v3/v4 drafts without results qualifies. Stages must
be Group or Pending, checks pending and delivery fields empty. A completed stage,
receipt, malformed document or changed preview stops the entire operation.
Resolve `POLICY_CONFLICT` with the project owner if `allowed.actors` excludes mixed or
`defaults.actors.mode` or `presets.<name>.actors.mode` is set. Only document IDs are
registered. Markdown, rules and planned owners remain intact. Publish each revision
before assignment. Existing v3 category restrictions remain in effect.

### Writes and retries

```sh
"$PF" create --schema-version 4 --name Clock --slug clock --issue TASK-1 --json
# Only after losing a response, find the original identifiers in this worktree.
"$PF" operations --json
"$PF" create --schema-version 4 --name Clock --slug clock --issue TASK-1 --operation-id "$OP" --actor "$ACTOR" --json
```

Use the full ID and the whole document revision for writes. Save `localRevision`,
`assignmentVersion`, `actor` and `operationId` when returned. Use `await api.next(id)`,
`await api.managed.write(...)` and `complete --digest` with the exact `previewDigest`.
A saved executor overrides the stable Git worktree ID. Explicit `--actor` overrides
both. It cannot prove identity or approval. Keep the explicit recipient for `assign`
and `handoff`. Trusted clients or `hooks.verifyChecks` must attest to required reviews
and acceptance. A missing source can yield UNKNOWN. Only READY allows progress.

Each new write without an ID is a new operation. Reads and previews do not allocate
one. After a lost reply repeat identical inputs and the original ID. Changed inputs
conflict, including a different executor. For an open write stop the previous writer,
preserve the journal and use `"$PF" recover ID --operation-id "$OP" --actor "$ACTOR" --json`
in the original worktree. A pending intent is no proof of success. Stop on uncertainty.
See [coordination and recovery](coordination.md#доверие-и-восстановление).

For an unassigned v3 plan preview with
`"$PF" migrate-composition ID --revision SHA256 --schema-version 4 --dry-run --json`.
Review category restrictions and executor count before applying with `--digest "$DIGEST"`.
After changing the process, republish before claiming. For coordinator assignment use
`"$PF" assign ID --stage ST-01 --to bob`. Refresh a stale assignment for the same owner
with `--assignment-version N` from `"$PF" assignments ID --json`.

## Builder example

Use a disposable Git project on `main` with a local commit delivery strategy and
[registry format 3](#registry-format-3). Check `"$PF" catalog --json` for the
`solo-feature` preset, the `standard` schema and the `feature` type. Choose an unused slug.
Copy [input.json](../examples/builder/input.json) from the source repository into the
project root. The example supplies the required section bodies in `sections` and
selects the preset through `composition.preset`. Adjust the base and issue as needed. For the built-in solo-feature preset, arrange a trusted source for mandatory review and automated acceptance before starting work.

```sh
BUILD_DIR=$(mktemp -d)
"$PF" builder preview --json < input.json > "$BUILD_DIR/preview.json"
cat "$BUILD_DIR/preview.json"
```

Check exit code 0 from the preview, inspect the proposed text and files, and confirm
`status: READY` and `canCreate: true`. If blocked, inspect `reasons`, `diagnostics` and
`restrictions`. Repeat the preview after any edits. Only after approving the result,
run the following in the same shell. Keep the request file for retries.

```sh
node - "$BUILD_DIR" <<'JS'
const fs = require("node:fs");
const dir = process.argv[2];
const draft = JSON.parse(fs.readFileSync("input.json", "utf8"));
const preview = JSON.parse(fs.readFileSync(dir + "/preview.json", "utf8"));
if (preview.status !== "READY" || preview.canCreate !== true || !preview.digest)
  throw new Error("Preview does not authorize creation");
fs.writeFileSync(dir + "/request.json",
  JSON.stringify({ ...draft, digest: preview.digest }), { flag: "wx" });
JS
```

After the script succeeds, create the plan and verify the returned ID and path.

```sh
"$PF" builder create --json < "$BUILD_DIR/request.json"
"$PF" doctor --json
```

Require exit code 0 and `READY` from creation. If the reply is lost, look up the original actor and operation ID via `operations --json`, add them as `actor` and `operationId` to a copy of the request and retry with that copy. On `STALE_PREVIEW`, start again with a fresh
preview directory. Creation leaves publication and assignment to the coordinator.
