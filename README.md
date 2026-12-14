# PlanStage

**Share work with coding agents in Git**

You take the API, your agent takes the interface. A Markdown plan lives alongside your code. PlanStage shows which stages can run in parallel, who owns them and which checks will verify the result.

With managed v3 plans, you can hand off a stage with its requirements and acceptance criteria. Choose a workflow for each plan in the same repository. Review a new feature stage by stage and ship a small fix in one commit.

[Quick start](#quick-start) · [Managed plans](#project-schema) · [Parallel work](#parallel-work) · [Resume work](#resume-and-close) · [Acceptance](#acceptance-and-completion) · [Русский](README.ru.md)

![Developers and agents share a Markdown plan. In a managed project, the registry tracks assignments and Git tracks changes to code and plans.](assets/planstage.svg)

The CLI and JavaScript API work with the same files. You can start locally with Git, Node.js and npm. Independent clones need a shared registry to coordinate assignments.

[Configure plan schemas](https://github.com/Krivega/planstage/blob/main/docs/schemas.md) · [Upgrade guide](https://github.com/Krivega/planstage/blob/main/docs/migration.md) · [Examples](https://github.com/Krivega/planstage/tree/main/examples)

**Breaking change for 0.6.1 installations.** Before switching versions, [recreate the managed files and manifests](https://github.com/Krivega/planstage/blob/main/docs/migration.md#from-061). Direct `update` and `agent update` reject 0.6.1 manifests. Existing v2 plans can stay in v2.

This guide covers the **0.7.2 release candidate**. Install it from the local archive below.
Links to guides and examples follow the main branch. For the exact instructions that match your build, use the same source checkout.

![See which stage can start, who owns it and which checks support the result.](assets/planstage-benefits.svg)

The quick start, editing and completion commands below assume a project without enrollment. [Before enrollment](https://github.com/Krivega/planstage/blob/main/docs/migration.md#before-enrollment), update write commands even for existing v2 plans. For v3 use the [assignment workflow](https://github.com/Krivega/planstage/blob/main/docs/coordination.md) and [managed completion](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md#завершение-через-реестр).

## Stages and plan status

Split work into stages and record which ones depend on each other. If an external dependency stalls the plan, use `block` to pause it and `resume` when you can continue.

![Pause and resume an active plan, then verify and close it. Handing off a stage keeps the overall plan status unchanged.](assets/planstage-lifecycle.svg)

## Project schema

The schema defines the plan sections. The task type adds its own requirements. A `bugfix` needs reproduction steps, a root cause and a regression check. A `migration` needs the current state, target state and a rollback procedure.

Plans in v2 use the project schema. In v3, [choose a permitted schema and workflow for each plan](https://github.com/Krivega/planstage/blob/main/docs/schemas.md#two-plans-in-one-project). Portable projects can mix `lightweight`, `standard` and `strict`. Enterprise projects use only the `enterprise` family and the `feature` type.

![Example v3 plans. A feature uses strict, two parallel stages at most and merge requests. A bug fix uses standard, one stage at a time and commits. Both follow project restrictions.](assets/planstage-schemas.svg)

## Per-plan delivery

Each plan can use a delivery strategy allowed by the project. These four examples target `main`. Your team creates branches and merge requests (MRs). PlanStage checks the result.

![Four examples. Commits or merge requests go directly to main or through an epic branch. The plan strategy sets the final integration requirement.](assets/planstage-delivery.svg)

All profiles use project configuration `version: 2`. Plans store their strategy in v2 or in the managed v3 format. For older configurations or plans, use [migrate-delivery](https://github.com/Krivega/planstage/blob/main/docs/migration.md#catalog-migration) on a copy first. Keep the original package and history for rollback.

**[Enterprise and derived profiles](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md#enterprise)** require an explicit strategy. For the default GitLab setup use `--delivery mr --target next` in v2 or `--composition '{"strategy":{"delivery":"mr","target":"next"}}'` in v3.

### Portable schemas

The following example uses v2 without registry enrollment.

**[Review the plan first, then merge each stage directly into main](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md#review-the-plan-first).**
For portable schemas, initialize with `--provider gitlab --branch main`. Use plain `create` and start each stage from the updated target after the plan MR has merged. Run `node examples/delivery/reviewed-plan.mjs` after building.

By default `create` saves `workflow.delivery` (commit, mr, pr or manual) and the branch from `git.target`. Without `planDelivery` only the default is available. If you set `planDelivery.allowed`, list every permitted mode, including the default. Choose direct commits for small changes, one GitLab MR per stage into an epic for independent reviews, or commits on an epic for a single review. Set `--epic-merge none|git|mr` to decide when the plan can close.

[Delivery configuration](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md) · [Runnable delivery examples](https://github.com/Krivega/planstage/tree/main/examples/delivery)

## Quick start

The walkthrough creates a local v2 plan without a registry. To use v3 assignments, follow the [enrollment guide](https://github.com/Krivega/planstage/blob/main/docs/coordination.md) after `init`.

Upgrading from 0.1.0? The `complete` command now requires evidence and a preview digest.
Read the [migration guide](https://github.com/Krivega/planstage/blob/main/docs/migration.md) before upgrading.

Use Node.js 22.12 or later, Git and npm. In the source checkout build the archive.

```sh
npm ci --ignore-scripts
npm test
npm pack
ARCHIVE="$PWD/planstage-0.7.2.tgz"
```

If you received an archive, verify its SHA-256 and set `ARCHIVE` to its absolute path.
In the same shell, switch to the root of a trusted Git project with a package.json and
at least one commit. Substitute your local target branch for `main` if needed.
Copy the verified archive to `vendor/planstage-0.7.2.tgz` in the project.
Install it by relative path so the dependency works in other checkouts.
Keep the archive, package.json and package-lock.json together.

```sh
npm install --save-dev --save-exact --ignore-scripts ./vendor/planstage-0.7.2.tgz
npx --offline planstage@0.7.2 --version
npx planstage init --non-interactive --schema lightweight --language en --branch main --agents none --dry-run
```

Review the proposed files, then apply the same options. For automation, pass the SHA-256 from the preview as `--revision` to reject a stale preview.

```sh
npx planstage init --non-interactive --schema lightweight --language en --branch main --agents none
npx planstage create --name "Pause timer" --slug timer --issue DEMO-1 --base main
npx planstage list --search timer
npx planstage status timer
```

PlanStage creates `.planstage/config.yaml`, an index and a Markdown draft under `docs/plans/active/`. Open the draft and fill in the four sections. Keep the headings and their anchors.

```md
## 1. Goal {#goal}

Players can pause the clock.

## 2. Scope {#scope}

One offline round.

## 3. Stages {#stages}

| ST-01 | Pause the clock | None | 10 | 0 | 10 | - | Pending |

## 4. Checks {#checks}

| CHECK-01 | ST-01 Time stays constant while paused | Pending |
```

Each stage row records its ID, title, dependencies, added lines, removed lines, total lines, delivery reference and status. Separate dependency IDs with commas.

```sh
npx planstage validate timer --mode review
npx planstage check --all
npx planstage next timer --json
npx planstage graph timer --json
```

The next suggested stage is `ST-01`. A suggestion only describes the document. Use `delivery` to verify supporting evidence.

For projects without npm metadata, install the CLI separately with `npm install -g --ignore-scripts "$ARCHIVE"` and run `planstage` from the project root.

## Parallel work

Once the coordinator accepts `ST-01`, a developer can take `ST-02` and an agent can take `ST-03` in separate Git branches and working copies. Here `maxParallel` allows two assignments on this plan. On `claim`, the registry checks the declared `stageFiles` against paths reserved across all project plans.

![After ST-01 is accepted, a developer and an agent can claim ST-02 and ST-03 with separate paths. ST-04 needs both. The registry rejects overlapping path reservations.](assets/planstage-parallel.svg)

**Handing off a stage.** In an [enrolled project](https://github.com/Krivega/planstage/blob/main/docs/coordination.md), `handoff` changes the assigned contributor. Sync files through Git when switching working copies. Inspect ownership with `assignments` and free a stage with `release`.

Linked Git worktrees share the local registry. Independent clones need the same registry to coordinate assignments. The `coordinate` command compares reports without reserving paths.

## Reviewing a revised stage

In v3 you can require review of the plan, its stages or both. Independent review needs a trusted provider to attest to the reviewer and the authors. Missing evidence yields `UNKNOWN`.

Use `git diff BASE...HEAD` to see the full change and `git diff PRIOR HEAD` to isolate edits since the previous review. For plans with contract links, compare the same three revisions with `planstage contracts ID --from BASE --ref PRIOR --to HEAD --stage ST`. Replace `ID` and `ST` with the plan and stage IDs.

![Compare the full change against the base and recent edits against the last review. Independent review excludes the authors of the result.](assets/planstage-review.svg)

## Editing and verification

For local delivery, add a record to `proof.json` for each stage and check pair. The record ties the result to a specific commit and plan revision.

![A local evidence record links a stage and check to a plan revision, commit SHA, result and log digest. Refresh evidence when the plan changes.](assets/planstage-evidence.svg)

In v3 the coordinator publishes a verified revision with `publish-basis`. Acceptance of a result unlocks dependent stages. Refresh stale assignments or release them after the published revision changes.

**Local v2 example without enrollment**

- Use `read timer goal --json` to get the section and the revision of the whole plan. Preview an edit with `write timer goal --file goal.md --revision SHA256 --dry-run`. Review the result and repeat without `--dry-run`. If another contributor changed the document, read it again and reconcile the edits.
- Use `doctor` for catalog checks and `validate` for draft, review, stage and final checks. For final acceptance, both `errors` and `pending` must be empty.
- With local delivery, record a full commit SHA reachable from the target branch and set the stage to `Committed`. Record successful checks as `Passed`. For manual acceptance use `Accepted` with a named witness, author and reason.
- Run `delivery timer --file proof.json` and require `READY` before closing the plan. Evidence includes a plan revision, a stage, a check, the input revision and a log digest. A change to the plan invalidates the previous evidence. See [the evidence example](https://github.com/Krivega/planstage/blob/main/docs/migration.md#local-evidence).
- Transitions include `block`, `resume`, `verify --to verifying`, `complete` and `cancel`. Supply the plan ID, a reason and the current revision. Preview first. Since 0.2.0, closing requires a verified preview and its digest. Older clients must migrate before upgrading. See [recovery and receipts](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md).

## Resume and close

**Starting a v3 stage.** After the coordinator publishes the plan, pass the same `--actor` to `next --verified`, `context` and `claim`. In the API, use `await plans.next(id, {actor: "alice"})` to select a stage and `plans.managed.claim` to reserve it.

![For a new v3 assignment, use the same actor for next, context and claim. Only a successful claim reserves the stage. Check assignments before resuming existing work.](assets/planstage-resume.svg)

**Resuming an assigned stage.** Check ownership and freshness with `assignments`. Keep the current `localRevision` and `assignmentVersion` for writes. Stop and investigate on `BLOCKED` or `UNKNOWN`.

**Selecting a stage in the local v2 example**

Use the full ID returned by `list`. For a first step without prerequisites, omit both file flags on selection and context. For subsequent steps supply the same evidence, including prerequisite checks. Replace ST, REV and DIGEST with the returned stage, revision and eligibilityDigest. A partial catalog, BLOCKED or UNKNOWN stops selection. Use `why ID ST` with the same evidence to investigate.

```sh
npx planstage next ID --verified --file proof.json --json
npx planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

## Acceptance and completion

Run `planstage acceptance ID --file proof.json` and proceed only with `READY` and exit code 0. Acceptance also checks the final epic merge when the plan requires it.

![In v3 the published revision must be current and assignments cleared. Check acceptance, preview changes, complete with the preview digest and read the receipt.](assets/planstage-acceptance.svg)

**Enrolled projects.** For v3, confirm the published revision is current and all assignments are released. For registered v2 and v3 plans, include `--actor` in both the preview and the final command. Apply with `--digest` set to `previewDigest` and a fresh `--operation-id`. See [completion and recovery](https://github.com/Krivega/planstage/blob/main/skills/complete/SKILL.md).

**Closing a local v2 plan without enrollment**

After updating the document, collect fresh evidence for every check. Review the file list and use the exact previewDigest as PREVIEW. Keep the reason, revision and evidence unchanged. With ordinary evidence records, review staged and unstaged source edits separately. They can leave the digest unchanged. For GitLab, pass a trusted provider or supply `--project HTTPS_URL` to the CLI and configure glab.

```sh
npx planstage complete ID --reason "Tests passed" --revision REV --file proof.json --dry-run --json
npx planstage complete ID --reason "Tests passed" --revision REV --file proof.json --preview-digest PREVIEW --json
npx planstage receipt ID --json
```

If a later link update changed the closed plan, use `receipt ID --revision SHA256` with the revision returned by `complete`. When `matchesCurrent` is false, the receipt applies only to the selected historical revision.
- Most commands support `--json`. Exit code 1 indicates a failed check, setup conflict or blocked result. Code 2 indicates an invalid invocation, stale revision, access issue or unknown result. See `planstage --help` for command syntax. Diagnostics are primarily in Russian.

## Profiles and integrations

`init` defaults to the standard profile, Russian headings and Codex instructions. Specify `--agents none` to leave agent instructions alone. The lightweight profile above has four sections. Standard adds requirements, architecture and risks. Strict also requires traceability, evidence and limits. The `enterprise` profile requires 24 sections and an explicit strategy. Missing configuration stops the operation.

For a local installation, preview optional agent skills with `npx --offline planstage agent install --agents codex --dry-run --json`.
Review the listed paths and resolve any conflicts. Replace SHA256 with the latest preview’s `revision` and run
`npx --offline planstage agent install --agents codex --revision SHA256 --json`.

GitHub and GitLab checks require trusted provider settings. The repository includes CI examples and read-only prototypes for MCP, schema catalogs and OpenSpec comparisons.

## Performance

In the [200-plan v2 archive test](https://github.com/Krivega/planstage/blob/main/tests/e2e/context.test.mjs), `verifiedNext` and `verifiedContext` each read at most 8 KiB per archived file. This measures bytes read for ordinary documents. Complex formatting or duplicate IDs may require a full read.

![In the v2 API test, stage selection and context retrieval each read at most 8 KiB per archived file. None of the 200 archived plans was read in full.](assets/planstage-performance.svg)

## JavaScript and TypeScript

```js
// Local v2 plans

import { createPlanStage } from "planstage";

const plans = createPlanStage({ root: process.cwd() });
for (const { id } of plans.list({ type: "feature" })) {
  console.log(id, plans.status(id), await plans.next(id));
}
```

The package is ESM and ships TypeScript declarations. The Git line counter works without TypeScript. The optional TypeScript analyzer requires TypeScript 6 from 6.0.3.

## Development

```sh
npm ci --ignore-scripts
npm test
npm pack --dry-run
```

The tests install the packed CLI in temporary Git projects. They do not need a GitHub or GitLab account. The historical preview upgrade matrix requires separate private fixtures.

## License

[MIT](https://github.com/Krivega/planstage/blob/main/LICENSE)
