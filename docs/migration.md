# Upgrading to PlanStage 0.12.1

**Breaking change for 0.6.1.** Read [From 0.6.1](#from-061) before running any updates. Keep the old executable available until verification is complete.

Keep the previous archive, Git revision, locks, plans, configuration, CI, manifests,
receipts and managed files together. Recover unfinished writes with the original tool.
Use a disposable checkout to test the upgrade and rollback.

<a id="install-the-candidate"></a>

## Install the CLI separately

For this unreleased build, set `ARCHIVE` to the absolute path of the [verified 0.12.1 archive](../README.md#install-from-an-archive). Install it in a temporary tool directory.

```sh
TOOLS=$(mktemp -d)
npm install --prefix "$TOOLS" --ignore-scripts --omit=peer "$ARCHIVE"
PF="$TOOLS/node_modules/.bin/planstage"
"$PF" --version
```

Project and skill manifests from 0.11.0, the local 0.11.1 build and 0.12.0 are accepted. Before using `ui --codex`, back up the local Codex journal and its registration marker. Opening a chat with current Desktop permissions makes the journal incompatible with 0.11.0 and 0.12.0 even if you send nothing. Reconcile pending work in Desktop before restoring the backup. Restoring the journal cannot restore chat permissions. On rollback, use a new chat for a restricted adapter if Desktop opened the previous chat with current permissions. See the [Desktop guide](codex-desktop.ru.md).

Confirm that the version is `0.12.1`. In the same shell, run the following commands
from the root of the disposable checkout.

## Updating the agent skills from 0.11.0

Installing the package leaves existing project skills unchanged. For each installed adapter,
preview `"$PF" agent update --agents codex --dry-run --json` and review the new
`planstage-verify-change/SKILL.md` and manifest. Replace `codex` with the adapter ID.
If the new path already exists outside the old manifest, preserve that file separately
and resolve the conflict before repeating the preview. Apply the latest revision with
`"$PF" agent update --agents codex --revision SHA256`. For rollback restore the previous
skill directory and its manifest together. No plan migration is required for this feature.

## Before enrollment

Complete [catalog migration](#catalog-migration) first if the project still uses v1.
Stop older writers and run `planstage doctor --json`. Compare IDs, paths, scopes and document
headers against your backup. Run `planstage list --status STATE --json` for each of
`active`, `blocked`, `verifying`, `completed` and `cancelled`. Check the total against
`plans` in the enrollment preview. Stop on errors or discrepancies.

Since 0.7.0 always use `await api.next(id)`. After [enrollment](coordination.md), even
registered v2 documents use the managed write interface. Keep their original eligibility
rules until explicit migration. Use the full ID, current revision and actor for writes,
plus a unique operation ID on apply. For example, preview a portable goal edit with
`planstage write ID goal --file goal.md --revision REV --actor alice --dry-run --json`.
After review replace `--dry-run` with `--operation-id OP`. Save the returned `localRevision`.
Use `await api.managed.write(...)` in place of `writeAssigned`. For completion pass
`--digest` with the previewDigest instead of `--preview-digest`. Preserve the registry
and clone bindings with your backup. Restoring Markdown alone cannot undo a migration.

## Catalog migration

Before optional [v3 enrollment](coordination.md), PlanStage 0.12.1 requires `version: 2` in project settings and `schemaVersion: 2` with
`strategy` on each plan, including plans in derived profiles. If either the configuration
or plans use the old format, use `migrate-delivery` before normal commands or managed
updates. Never bump a version by hand. Keep old and new tools separate. Finish pending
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

Complete [catalog migration](#catalog-migration) before updating older managed installations.
Installation and skill manifests from 0.3.2 and 0.6.0 remain readable.
For an offline upgrade test in the package checkout, point `PLANSTAGE_032_ARCHIVE`,
`PLANSTAGE_021_ARCHIVE` and `PLANSTAGE_060_ARCHIVE` at their original archives and run
`PLANSTAGE_ACCEPT_UPGRADE=1 node --test tests/e2e/public-upgrade.test.mjs` after building.
The original 0.3.2 SHA-256 is `3c00266eb323d22b715be51392a628ca721ba03397818f845de8e4cec59cac6b`.


1. If a project manifest exists, run `"$PF" update --dry-run --json`.
   Review `dirs`, `files` and `conflicts`. The preview lists paths. Only project
   conflicts include a `diff` field, which may contain instructions. Save local
   edits separately, resolve conflicts and preview again. Apply with
   `"$PF" update --revision SHA256` using the latest preview revision.
2. Run `"$PF" agent list --json` to find client IDs and directories.
   Check for `.planstage.json` in each skill directory. The `selected` flag reflects
   configuration. Running `init` alone does not install skills. Skip skill updates
   if there are no installed skills. If a previously managed manifest is missing,
   recover it from the backup before updating.
3. For each installed client, use its ID in both commands below. This example
   assumes `.agents/skills/.planstage.json` exists for Codex. Use the revision
   from that client's own preview and resolve any conflicts before applying.

```sh
"$PF" agent update --agents codex --dry-run --json
"$PF" agent update --agents codex --revision SHA256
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
can stay at v2. Neither `migrate-delivery` nor `enroll` is needed for an existing v2 catalog.

### 1. Preserve and check the old installation

Stop writers and finish interrupted operations with 0.6.1. Save a complete snapshot
outside the checkout, including untracked files, local edits, settings, plans, assets,
receipts, evidence, client instructions, manifests, the old package and lockfile.
Work in a disposable copy. Set `OLD` to the absolute path of the 0.6.1 executable
and [install 0.12.1 separately](#install-the-cli-separately) as `PF`.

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

### 2. Generate clean replacements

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
  "$PF" init --non-interactive --type generic --schema standard --language ru --provider local --branch main --agents codex &&
  "$PF" agent install --agents codex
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

### 4. Verify and switch

From the disposable copy, repeat the applicable previews with the new executable.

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
3. For a managed installation, run `"$PF" update --dry-run --json`. Inspect the file list and conflicts. Apply with `"$PF" update --revision SHA256` using the preview revision. Keep a backup of old manifests for rollback. The preview tool may reject updated manifests.
4. Save any local agent skill changes. The new installer writes separate `planstage-*` skills. Review `"$PF" agent install --agents codex --dry-run`, install the selected skills and retire old copies after verifying the new instructions. CI templates use the `PLANSTAGE_` variable prefix. Configure credentials through the trusted runner.
5. Check `"$PF" doctor`, `"$PF" check --all` and the project's acceptance checks. Restore the original snapshot and tool together if anything fails. Directory format version 1 preserves its existing internal markers and backup names.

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

## Registry protocol 2

Run `"$PF" migration-report --json` first. Review each reported path and action.
Existing v2 and v3 plans can stay in their current format. Upgrade every writer
before enabling v4. Finish open operations and release assignments first.
For a new local project, follow [enrollment](coordination.md) before upgrading.
In declared mode, actor IDs are self-declared. Use a trusted authority for verified identities.

```sh
"$PF" upgrade-registry --actor alice --dry-run --json
```

If the preview returns `POLICY_CONFLICT`, use its `fields` array to find the
conflicting settings under `composition`. Check `defaults.actors.mode` and
`presets.<name>.actors.mode` for v3-only actor modes. For example, in the
[pair preset](coordination.md#управляемые-планы-v3) remove the old `mode: mixed`
entry and retain `requireAssignment: true`. If `allowed.actors` excludes
`mixed`, review the permitted values with the project owner. V4 controls
assignments with `actors.count`, `actors.assignment` and, for `planned`,
`actors.owners`. Preserve the restrictions stored in existing v3 plans.
Agree on any policy changes and rerun the preview.

After a `READY` preview, set DIGEST to its `digest` and save `previousDigest`
for rollback. Repeat the preview if the registry or settings change.

```sh
"$PF" upgrade-registry --actor alice --digest "$DIGEST" --operation-id upgrade-1 --json
```

The local adapter saves the old snapshot as `snapshot.json.<previousDigest>.backup`
beside `snapshot.json` in the project's registry directory under the Git common
directory. Get the Git common directory with `git rev-parse --path-format=absolute --git-common-dir`
and locate the backup with the saved `previousDigest` in its name.
For rollback before any further writes, stop all clients, save the current
snapshot separately and restore the matching backup as `snapshot.json`.
After subsequent writes, reconcile them before restoring a consistent project and registry backup.
External adapters must implement the protocol transition, advertise `supportsV4: true`
and provide their own recovery procedure.

For an unassigned v3 plan, preview with
`"$PF" migrate-composition ID --revision SHA256 --actor alice --schema-version 4 --dry-run --json`.
Review the removal of category restrictions and the executor count. To apply, replace
`--dry-run` with `--digest "$DIGEST" --operation-id migrate-1` using this preview.
For v2, complete the existing v2 to v3 migration first. Upgrade alone preserves v3 rules.

Use `"$PF" builder preview --json < input.json` with the same draft as
`api.builder.preview(input)`. Review the text and file changes. Confirm only
when the preview returns `status: READY` and `canCreate: true`. A successful
preview can return `canCreate: false`. Use `restrictions` to resolve the
obstacles and run a fresh preview. Add its `digest` and a unique `operationId`
to the original draft and pass it to `"$PF" builder create --json` on stdin.
For coordinator assignment use
`"$PF" assign ID --stage ST-01 --actor alice --to bob --operation-id assign-1`.
After republishing the basis, refresh a stale assignment with the same owner,
a new operation ID and `--assignment-version N` from `"$PF" assignments ID --json`.
The stage remains reserved throughout the update. Use `handoff` to change the owner.

## Builder example

Use a disposable Git project on `main` with a local commit delivery strategy,
[alice as a declared actor](coordination.md#управляемые-планы-v3) and
[registry protocol 2](#registry-protocol-2). Check `"$PF" catalog --json` for the
`solo-feature` preset, the `standard` schema and the `feature` type. Choose an unused slug.
Copy [input.json](../examples/builder/input.json) from the source repository into the
project root. The example supplies the required section bodies in `sections` and
selects the preset through `composition.preset`. Adjust the actor, base and issue as needed.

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
const operationId = require("node:crypto").randomUUID();
fs.writeFileSync(dir + "/request.json",
  JSON.stringify({ ...draft, digest: preview.digest, operationId }), { flag: "wx" });
JS
```

After the script succeeds, create the plan and verify the returned ID and path.

```sh
"$PF" builder create --json < "$BUILD_DIR/request.json"
"$PF" doctor --json
```

Require exit code 0 and `READY` from creation. If the reply is lost, retry the same
request file with the same operation ID. On `STALE_PREVIEW`, start again with a fresh
preview directory. Creation leaves publication and assignment to the coordinator.
