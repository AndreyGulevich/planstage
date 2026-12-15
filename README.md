# PlanStage

**Write a detailed technical spec and implementation plan that coding agents can follow autonomously.**

Use PlanStage to describe the starting conditions, actions and expected outcome for each scenario. Cover edge cases, failures and constraints. Map each requirement to an implementation stage and an acceptance check. The spec and plan live in Markdown alongside your code.

Decide which stages agents can run in parallel, which files they can change and when you need to review their work. Define acceptance criteria up front so you can verify the outcome regardless of which agent wrote the code.

The opt-in [PlanStage Core preview](https://github.com/Krivega/planstage/blob/main/docs/core.ru.md) adds format 5. Try `planstage ui --core` in an empty directory or use `createPlanStageCore({root})`. The commands below continue to use existing formats. Upgrading the package leaves existing plans in place. [Migration guide](https://github.com/Krivega/planstage/blob/main/docs/core-migration.ru.md).

[Quick start](#quick-start) · [Web UI](#plan-builder-for-v4) · [Schemas](#project-schema) · [Parallel work](#parallel-work) · [Resume work](#resume-and-close) · [Acceptance](#acceptance-and-completion) · [Русский](README.ru.md)

![The author defines requirements and an implementation plan in Git. Coding agents carry out the stages. Each requirement maps to a stage and an acceptance check.](assets/planstage.svg)

## How to make outcomes predictable

Suppose you ask two agents to add catalog search. Agree on the API contract first. One agent can then implement the API while the other builds the interface. Specify how the interface should distinguish an empty result from a timeout.

![Catalog search checks. Show matching products for a successful search, “No results” for an empty response and a Retry button after a timeout.](assets/planstage-benefits.svg)

For example, requirement `FR-01` says users can retry a search after a timeout. It belongs to the interface stage, `ST-03`. Check `CHECK-01` simulates a timeout, clicks Retry and verifies that the application sends the same query again.

**Deterministic acceptance** means that the same plan revision, project state and evidence lead to the same decision under the same rules. Agents may write different code. If PlanStage cannot verify a required check, it will not count it as passed.

## Handing a plan to an agent

Give the agent the plan ID in your shared project. It can find an available stage, retrieve its requirements and checks, and resume work in a new session. Each plan can have its own assignment rules, parallelism limit, review requirements and delivery method.

## Plan builder for v4

![Illustration of the local Web UI. The API and interface stages depend on the same contract. Switch between the graph and YAML. The actual controls are in Russian.](assets/planstage-ui.svg)

Overview, Plans and My work support English and Russian. The builder, catalog and migration assistant use Russian. [Install PlanStage](#quick-start) with Node.js 22.12 or later, Git and npm.

[Configure plan schemas](https://github.com/Krivega/planstage/blob/main/docs/schemas.md) · [Upgrade guide](https://github.com/Krivega/planstage/blob/main/docs/migration.md) · [Examples](https://github.com/Krivega/planstage/tree/main/examples)

Run `planstage ui` from the configured project root. Open the single-use link printed in the terminal. The server listens only on `127.0.0.1` until you press Ctrl+C.

**Optional Codex Desktop pilot in 0.16.0-alpha.1.** [Install PlanStage](#quick-start) and run `./node_modules/.bin/planstage ui --codex` in a trusted working copy. On macOS with ChatGPT Desktop 26.1209.41427 and bundled CLI 0.177.4, open a plan and use the Codex menu to discuss it or start an eligible stage. Choose separate stage chats or keep one conversation for the whole plan.

**Planning in a separate chat.** The system adapter keeps `canPlan: false`. In a previous live trial, the bundled CLI could not confirm that the planning chat was idle. In **Add plan**, you can copy a prompt without a creation command or use the manual builder. Installing the package leaves Desktop, project skills and Superpowers unchanged.

A compatible adapter needs an active format 3 registry, a named branch with HEAD, the same worktree and CLI, the `planstage-planning` skill and Superpowers. Review the materials and approve the design and the exact plan separately. An independent reviewer checks the preview before creation. A request lasts 24 hours. After a lost response use `planstage planning status REQUEST_ID --json`, then `planning reconcile REQUEST_ID --json` with the original client setup. Use `planning cancel REQUEST_ID --json` before writing starts. Continuing in that chat requires a separate decision. Back up the worktree journals first. After the first planning link, versions 0.13.0 through 0.14.0 cannot read the entire Codex journal.

**Even discussions can run with full access to files outside the project and to the network.** Desktop applies its current permissions when it processes the message. PlanStage cannot verify or change them. Review the executor, assignment and full text, then explicitly accept these permissions for each send or continuation. If the installation is incompatible, you can still copy an authorized discussion preview. Restart without `--codex` to disable the integration. Stop pending tasks in Desktop itself. See `docs/codex-desktop.ru.md` in the matching source checkout for recovery instructions.

- **Overview.** Select active plans, overdue reviews, blocked plans or plans awaiting acceptance. Counts reflect document states. The last group includes verifying plans and active plans with all working stages marked delivered.
- **Plans.** Search and filter across all states. Open a plan to compare graph-confirmed delivery, base eligibility and acceptance. Creating a plan opens its details.
- **My work.** Assignments, cards and Codex share the saved executor or a stable Git worktree ID starting with `wt-`. Select another ID in the header when needed. Removing and recreating a linked worktree gives it a new ID and a separate operation log. Identity and permissions are enforced externally. Local v2 suggestions appear separately. Reading does not change assignments.
- **Builder (Конструктор).** Define stages, dependencies, paths and checks. Select a stage on the graph to edit it. Switch to YAML to inspect the settings. Choose **Просмотреть** to review the plan text and proposed file changes before creating it.
- **Catalog (Каталог).** Apply an existing preset. You can also save your own presets in the builder.
- **Migration (Миграция).** Inspect the changes your project needs. This diagnostic leaves files untouched.

In the terminal, use `planstage create --interactive` for the wizard and `planstage catalog --json` to list schemas and presets. Follow the [worked example with input.json](https://github.com/Krivega/planstage/blob/main/docs/migration.md#builder-example) to preview and create a plan. Automate the same preview with `planstage builder preview --json < input.json` or `api.builder.preview(input)`.
Confirm creation only when the preview reports `READY` and `canCreate: true`.

**In a new Git project**, run `planstage init --non-interactive --json` to connect a format 3 registry shared by linked worktrees. On a named branch with an initial commit, `planstage create --name Clock --slug clock --issue TASK-1 --json` creates a v4 draft and returns `actor` and `operationId`.

## Stages and plan status

Split work into stages and record which ones depend on each other. If an external dependency stalls the plan, use `block` to pause it and `resume` when you can continue.

![Block a plan and resume it later. This example moves from active work to verification and closes the plan after acceptance.](assets/planstage-lifecycle.svg)

## Project schema

The schema defines the plan sections. The task type adds its own requirements. A `bugfix` needs reproduction steps, a root cause and a regression check. A `migration` needs the current state, target state and a rollback procedure.

In v4 you can use `enterprise` alongside `lightweight`, `standard` and `strict` in one project, subject to project and trusted policies. Enterprise plans require the `feature` type, 24 Russian sections, and commit or MR delivery with an explicit target. Stage eligibility requires proof of plan approval and merge in GitLab. If the project requires plan approval or merge, portable v4 schemas are preview-only. Choose the `enterprise` family to create a plan. The API reports `PLAN_APPROVAL_UNKNOWN`.

![In v4, permitted lightweight, standard, strict and enterprise plans can coexist. Projects that require plan approval or merge only allow writes using the enterprise family.](assets/planstage-schemas.svg)

Plans in v2 use the project schema. In v3, [choose a permitted schema and workflow for each plan](https://github.com/Krivega/planstage/blob/main/docs/schemas.md#two-plans-in-one-project). Portable projects can mix `lightweight`, `standard` and `strict`. In v3 the two schema families remain separate.

## Per-plan delivery

Each plan can use a delivery strategy allowed by the project. These four examples target `main`. Your team creates branches and merge requests (MRs). PlanStage checks the result.

![Four Git and GitLab examples. Send commits or MRs to main, or combine stages on an epic branch before integration.](assets/planstage-delivery.svg)

All profiles use project configuration `version: 2`. Plans store their strategy in v2 or in managed v3 and v4 plans. For older configurations or plans, use [migrate-delivery](https://github.com/Krivega/planstage/blob/main/docs/migration.md#catalog-migration) on a copy first. Keep the original package and history for rollback.

**[Enterprise and derived profiles](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md#enterprise)** require an explicit strategy. For the default GitLab setup use `--delivery mr --target next` in v2 or `--composition '{"strategy":{"delivery":"mr","target":"next"}}'` in v4.

### Portable schemas

The following example creates a managed v4 plan.

**[Review the plan first, then merge each stage directly into main](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md#review-the-plan-first).**
For portable schemas, initialize with `--provider gitlab --branch main`. Use plain `create` and start each stage from the updated target after the plan MR has merged. Run `node examples/delivery/reviewed-plan.mjs` after building.

By default `create` saves `workflow.delivery` (commit, mr, pr or manual) and the branch from `git.target`. Without `planDelivery` only the default is available. If you set `planDelivery.allowed`, list every permitted mode, including the default. Choose direct commits for small changes, one GitLab MR per stage into an epic for independent reviews, or commits on an epic for a single review. Set `composition.strategy.epicMerge` to `none`, `git` or `mr` to decide when the plan can close.

[Delivery configuration](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md) · [Runnable delivery examples](https://github.com/Krivega/planstage/tree/main/examples/delivery)

## Quick start

**Breaking change for 0.6.1 installations.** Before switching versions, [recreate the managed files and manifests](https://github.com/Krivega/planstage/blob/main/docs/migration.md#from-061). Direct `update` and `agent update` reject 0.6.1 manifests. Existing v2 plans can stay in v2.

Use the [local 0.16.0-alpha.1 archive](#install-from-an-archive) for this candidate. Once your npm registry provides the exact release, you can install it from your Git project root.

```sh
npm install --ignore-scripts --save-dev --save-exact planstage@0.16.0-alpha.1
npx --offline planstage --version
```

Guides and examples follow the main branch. When testing a local build, use the source checkout that produced the archive.

**Breaking change.** Use `await initProject(root, options)`. Commands `enroll`, `upgrade-registry` and the `authority` option have been removed. Older registries allow document reads and diagnostics only. Keep the original client and registry for writes. Existing local v2 installations stay local. See [registry format 3](https://github.com/Krivega/planstage/blob/main/docs/migration.md#registry-format-3).

For a clone with plans, check for a shared registry. An independent start for drafts without results requires `init --independent --dry-run --json` followed by `init --independent --revision SHA256`. See [assignment and recovery](https://github.com/Krivega/planstage/blob/main/docs/coordination.md) and [managed completion](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md#завершение-через-реестр).

Upgrading from 0.1.0? The `complete` command now requires evidence and a preview digest.
Read the [migration guide](https://github.com/Krivega/planstage/blob/main/docs/migration.md) before upgrading.

### Install from an archive

To test a local build, build the archive in the source checkout.

```sh
npm ci --ignore-scripts
npm test
npm pack
ARCHIVE="$PWD/planstage-0.16.0-alpha.1.tgz"
```

If you received an archive, verify its SHA-256 and set `ARCHIVE` to its absolute path.
In the same shell, switch to the root of a trusted Git project with a package.json and
at least one commit.
Copy the verified archive to `vendor/planstage-0.16.0-alpha.1.tgz` in the project.
Install it by relative path so the dependency works in other checkouts.
Keep the archive, package.json and package-lock.json together.

```sh
npm install --save-dev --save-exact --ignore-scripts ./vendor/planstage-0.16.0-alpha.1.tgz
./node_modules/.bin/planstage --version
```

### Create your first plan

Preview initialization from the root of the project where you installed PlanStage.
Use a project with at least one commit and substitute the target branch for `main` if needed.

```sh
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
# Replace ID with the full plan ID and REV with revision from read.
npx planstage read ID stages --json
npx planstage publish-basis ID --revision REV --json
npx planstage next ID --verified --json
npx planstage graph timer --json
```

The next suggested stage is `ST-01`. A suggestion only describes the document. Use `delivery` to verify supporting evidence.

For projects without npm metadata, install the CLI separately with `npm install -g --ignore-scripts "$ARCHIVE"` and run `planstage` from the project root.

## Stage assignments in v4

People and coding agents follow the same eligibility rules. Choose one or multiple contributors, then decide who assigns stages. Set the execution order and parallel stage limit independently.

![In self mode contributors use claim. In coordinator mode the coordinator uses assign. In planned mode only the named owner can claim a stage.](assets/planstage-assignments.svg)

For example, in `coordinator` mode run `planstage assign ID --stage ST-01 --to bob`. Use the full plan ID and specify a recipient with `--to`.

In `coordinator` mode, you can refresh a stale assignment after publishing a new revision without releasing the stage. Repeat `assign` for the same owner with the current `--assignment-version N` from `planstage assignments ID --json`.

## Parallel work

In GitLab, [single-owner](https://github.com/Krivega/planstage/blob/main/docs/migration.md#single-owner) lets one developer run agents across clones for a new enterprise v4 plan. The developer coordinates the agents. Independent reviewers still check the merge requests.

Once the coordinator accepts `ST-01`, a developer can take `ST-02` and an agent can take `ST-03` in separate Git branches and working copies. Here `maxParallel` allows two assignments on this plan. On assignment, the registry checks the declared `stageFiles` against paths reserved across all project plans.

![Two contributors can take ST-02 and ST-03 once ST-01 is accepted. ST-04 waits for both results. The registry blocks conflicting path reservations.](assets/planstage-parallel.svg)

**Handing off a stage.** In v4, the current owner runs `handoff` in `self` mode and the coordinator runs it in `coordinator` mode. The `planned` policy disallows handoffs. Inspect assignments with `assignments` and free a stage with `release`. Sync files through Git when switching working copies.

Linked Git worktrees share the local registry. Independent clones need the same registry to coordinate assignments. The `coordinate` command compares reports without reserving paths.

## Reviewing a revised stage

In v3 and v4 you can require review of the plan, its stages or both. Independent review needs a trusted provider to attest to the reviewer and the authors. Missing evidence yields `UNKNOWN`.

Use `git diff BASE...HEAD` to see the full change and `git diff PRIOR HEAD` to isolate edits since the previous review. For plans with contract links, compare the same three revisions with `planstage contracts ID --from BASE --ref PRIOR --to HEAD --stage ST`. Replace `ID` and `ST` with the plan and stage IDs.

![Compare the current revision with both the base and the last review. A plan can require independent stage reviews and approval of the plan itself.](assets/planstage-review.svg)

## Editing and verification

For local delivery, add a record to `proof.json` for each stage and check pair. The record ties the result to a specific commit and plan revision.

![Local delivery example. Link each stage and check to a plan revision, commit SHA, result and log digest. Refresh evidence when the plan changes.](assets/planstage-evidence.svg)

In v3 and v4 the coordinator publishes a verified revision with `publish-basis`. Acceptance of a result unlocks dependent stages. Refresh stale assignments or release them after the published revision changes.

**Local v2 example without enrollment**

- Use `read timer goal --json` to get the section and the revision of the whole plan. Preview an edit with `write timer goal --file goal.md --revision SHA256 --dry-run`. Review the result and repeat without `--dry-run`. If another contributor changed the document, read it again and reconcile the edits.
- Use `doctor` for catalog checks and `validate` for draft, review, stage and final checks. For final acceptance, both `errors` and `pending` must be empty.
- With local delivery, record a full commit SHA reachable from the target branch and set the stage to `Committed`. Record successful checks as `Passed`. For manual acceptance use `Accepted` with a named witness, author and reason.
- Run `delivery timer --file proof.json` and require `READY` before closing the plan. Evidence includes a plan revision, a stage, a check, the input revision and a log digest. A change to the plan invalidates the previous evidence. See [the evidence example](https://github.com/Krivega/planstage/blob/main/docs/migration.md#local-evidence).
- Transitions include `block`, `resume`, `verify --to verifying`, `complete` and `cancel`. Supply the plan ID, a reason and the current revision. Preview first. Since 0.2.0, closing requires a verified preview and its digest. Older clients must migrate before upgrading. See [recovery and receipts](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md).

## Resume and close

**Self-assignment in v4.** After the coordinator publishes the plan, keep the same executor for `next --verified`, `context` and `claim`. In the API, use `await plans.next(id)` to select a stage and `plans.managed.claim` to reserve it. In `planned` mode, only the named owner can claim a stage. In `coordinator` mode, wait for the coordinator to use `assign`.

![Example for v4 self-assignment. Find a stage with next, read its context and reserve it with claim. In coordinator mode the coordinator assigns the stage.](assets/planstage-resume.svg)

**Resuming an assigned stage.** Check ownership and freshness with `assignments`. Keep the current `localRevision` and `assignmentVersion` for writes. Stop and investigate on `BLOCKED` or `UNKNOWN`.

**Selecting a stage in the local v2 example**

Use the full ID returned by `list`. For a first step without prerequisites, omit both file flags on selection and context. For subsequent steps supply the same evidence, including prerequisite checks. Replace ST, REV and DIGEST with the returned stage, revision and eligibilityDigest. A partial catalog, BLOCKED or UNKNOWN stops selection. Use `why ID ST` with the same evidence to investigate.

```sh
npx planstage next ID --verified --file proof.json --json
npx planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

## Verify an implementation against its plan

Ask your agent to run [planstage-verify-change](https://github.com/Krivega/planstage/blob/main/skills/verify-change/SKILL.md) with a plan ID, for example `/planstage-verify-change ID` in clients with slash commands. The agent checks completeness, correctness and design consistency against code and tests. It reports critical issues, warnings, suggestions and gaps with file and line references. If the ID is omitted and several plans match, the agent asks you to choose.

[Install the skills](#profiles-and-integrations) first. For an existing installation, preview `planstage agent update --agents codex --dry-run --json`, then use its revision in `planstage agent update --agents codex --revision SHA256`. Other adapters are `claude`, `cursor` and `copilot`.

Run the automated part without an agent from the Git project root.

```sh
planstage verify-change ID
planstage verify-change ID --file proof.json --json
```

The command checks the current plan revision, stage completion, checks, local document links and traceability. It lists up to 200 ID matches in HEAD outside Markdown. Matches can belong to other plans. The agent reviews local edits, actual behavior and design decisions. Supply `--file` to also run delivery checks. For GitLab add a trusted `--project HTTPS_URL`. The API equivalent is `await api.verifyChange(id, "proof.json")`.

`PASS` (0) covers only the automated checks performed. `BLOCKED` (1) indicates a blocking issue. `UNKNOWN` or an invocation error (2) requires investigation. Look for `NOT_VERIFIED` and `NOT_APPLICABLE` in the report. Verification is read-only. Use `verify --to verifying` for the status transition and `acceptance` for formal acceptance.

## Acceptance and completion

Run `planstage acceptance ID --file proof.json` and proceed only with `READY` and exit code 0. Acceptance also checks the final epic merge when the plan requires it.

![For v3 and v4, verify the published revision and release all assignments. Check acceptance, preview the files, confirm completion and read the receipt.](assets/planstage-acceptance.svg)

**Connected projects.** Move your assigned row through `In progress` and `Review`, register delivery with evidence, release the assignment, update CHECK and republish the latest revision with fresh evidence. Run `acceptance`, review `complete --dry-run`, then confirm with `--digest` set to `previewDigest`. Inspect `receipt`. After a lost reply use `planstage operations --json` and retry the original inputs with `--operation-id OP --actor ACTOR`. See [completion and recovery](https://github.com/Krivega/planstage/blob/main/skills/complete/SKILL.md).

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
The bundled Codex CLI 0.177.4 listed all seven skills via `skills/list`. Only six were checked on 0.174.0. Discovery alone does not establish model behavior or enable Desktop planning.

GitHub and GitLab checks require trusted provider settings. The repository includes CI examples and read-only prototypes for MCP, schema catalogs and OpenSpec comparisons.

## Performance

In the [200-plan v2 archive test](https://github.com/Krivega/planstage/blob/main/tests/e2e/context.test.mjs), `verifiedNext` and `verifiedContext` each read at most 8 KiB per archived file. This measures bytes read for ordinary documents. Complex formatting or duplicate IDs may require a full read.

![In the 200-plan v2 test, stage selection and context retrieval each read at most 8 KiB per archived file, with zero full archive reads. This is an API measurement.](assets/planstage-performance.svg)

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

### npm release

Choose an unpublished version. Update the package manifests, pinned examples, READMEs and changelog. Build the archive for review.

```sh
npm run release
```

The command reinstalls dependencies, rebuilds `dist`, runs the tests, saves the archive in the checkout and prints its SHA-256. When ready to publish to the public npm registry, run the following command.

```sh
npm run release -- --publish
```

Before publishing, it repeats the checks and compares the SHA-256 with any existing archive of the same version. npm handles authentication.

## License

[MIT](https://github.com/Krivega/planstage/blob/main/LICENSE)
