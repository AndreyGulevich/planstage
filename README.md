# PlanStage

**One plan for developers and coding agents.**

Hand off a task to an agent or pick it up a week later without digging through old chats.
PlanStage keeps stages, dependencies and acceptance criteria in Markdown alongside your code.
Run `next --verified` to check dependencies and find a stage you can start.

[Quick start](#quick-start) · [Parallel work](#parallel-work) · [Resume work](#resume-and-close) · [Acceptance](#acceptance-and-completion) · [Русский](README.ru.md)

![Developers and coding agents share a Markdown plan that links stages to Git changes, CI checks and reviews.](assets/planstage.svg)

The CLI and JavaScript API work with the same files.

[Configure plan schemas](https://github.com/Krivega/planstage/blob/main/docs/schemas.md) · [Upgrade guide](https://github.com/Krivega/planstage/blob/main/docs/migration.md) · [Examples](https://github.com/Krivega/planstage/tree/main/examples)

This guide covers the **0.7.2 release candidate**. Install it from the local archive below.
Links to guides and examples follow the main branch. For the exact instructions that match your build, use the same source checkout.

![Work locally, trace plan changes in Git and verify each stage against its checks.](assets/planstage-benefits.svg)

The quick start, editing and completion commands below assume a project without enrollment. [Before enrollment](https://github.com/Krivega/planstage/blob/main/docs/migration.md#before-enrollment), update write commands even for existing v2 plans. For v3 use the [assignment workflow](https://github.com/Krivega/planstage/blob/main/docs/coordination.md) and [managed completion](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md#завершение-через-реестр).

## Stages and plan status

Split work into stages and record which ones depend on each other. If an external dependency stalls the plan, use `block` to pause it and `resume` when you can continue.

![Work through the stages of an active plan. Resume after a block, verify the results and close the plan after acceptance.](assets/planstage-lifecycle.svg)

## Project schema

Choose the default schema at `init`. Managed v3 plans can [use different schemas in one project](https://github.com/Krivega/planstage/blob/main/docs/schemas.md#two-plans-in-one-project). For example, a feature can use `strict`, parallel stages and merge requests while a bug fix uses `standard`, sequential stages and commits. Project restrictions apply to both.

![lightweight, standard, strict require 4, 7 and 10 sections respectively. Enterprise has 24. Derive a local schema from a built-in profile.](assets/planstage-schemas.svg)

## Per-plan delivery

Each plan can use a delivery strategy allowed by the project. These four examples target `main`. Your team creates branches and merge requests (MRs). PlanStage checks the result.

![Send commits or merge requests to main or to an epic branch. In these examples the epic then merges into main.](assets/planstage-delivery.svg)

All profiles use project configuration `version: 2`. Plans store their strategy in v2 or in the managed v3 format. After [enrollment](https://github.com/Krivega/planstage/blob/main/docs/coordination.md), use `await plans.next(id, {actor: "alice"})` and `plans.managed.claim` to reserve a stage. For older configurations or plans, use [migrate-delivery](https://github.com/Krivega/planstage/blob/main/docs/migration.md#catalog-migration) on a copy first. Keep the original package and history for rollback.

**[Enterprise and derived profiles](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md#enterprise)** require an explicit strategy. For the default GitLab setup use `--delivery mr --target next` in v2 or `--composition '{"strategy":{"delivery":"mr","target":"next"}}'` in v3.

### Portable schemas

**[Review the plan first, then merge each stage directly into main](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md#review-the-plan-first).**
For portable schemas, initialize with `--provider gitlab --branch main`. Use plain `create` and start each stage from the updated target after the plan MR has merged. Run `node examples/delivery/reviewed-plan.mjs` after building.

By default `create` saves `workflow.delivery` (commit, mr, pr or manual) and the branch from `git.target`. Without `planDelivery` only the default is available. If you set `planDelivery.allowed`, list every permitted mode, including the default. Choose direct commits for small changes, one GitLab MR per stage into an epic for independent reviews, or commits on an epic for a single review. Set `--epic-merge none|git|mr` to decide when the plan can close.

[Delivery configuration](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md) · [Runnable delivery examples](https://github.com/Krivega/planstage/tree/main/examples/delivery)

## Quick start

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

Once `ST-01` is complete, two contributors can start in separate Git branches and working copies. Use `coordinate` to [compare assignments](https://github.com/Krivega/planstage/blob/main/docs/coordination.md). It flags overlaps without reserving files.

![After ST-01, a developer and an agent can take ST-02 and ST-03 on separate branches. ST-04 needs both. The coordinate command flags overlaps.](assets/planstage-parallel.svg)

## Reviewing a revised stage

Use `git diff BASE...HEAD` to see the full change and `git diff PRIOR HEAD` to isolate edits since the previous review. For plans with contract links, compare the same three revisions with `planstage contracts ID --from BASE --ref PRIOR --to HEAD --stage ST`. Replace `ID` and `ST` with the plan and stage IDs.

![Compare the current code with the base and with the previous review. Inspect changes to requirements, code and tests.](assets/planstage-review.svg)

## Editing and verification

For local delivery, add a record to `proof.json` for each stage and check pair. The record ties the result to a specific commit and plan revision.

![For local delivery, link a stage and check to the plan revision, commit SHA, test result and log digest. Refresh evidence when the plan changes.](assets/planstage-evidence.svg)

- Use `read timer goal --json` to get the section and the revision of the whole plan. Preview an edit with `write timer goal --file goal.md --revision SHA256 --dry-run`. Review the result and repeat without `--dry-run`. If another contributor changed the document, read it again and reconcile the edits.
- Use `doctor` for catalog checks and `validate` for draft, review, stage and final checks. For final acceptance, both `errors` and `pending` must be empty.
- With local delivery, record a full commit SHA reachable from the target branch and set the stage to `Committed`. Record successful checks as `Passed`. For manual acceptance use `Accepted` with a named witness, author and reason.
- Run `delivery timer --file proof.json` and require `READY` before closing the plan. Evidence includes a plan revision, a stage, a check, the input revision and a log digest. A change to the plan invalidates the previous evidence. See [the evidence example](https://github.com/Krivega/planstage/blob/main/docs/migration.md#local-evidence).
- Transitions include `block`, `resume`, `verify --to verifying`, `complete` and `cancel`. Supply the plan ID, a reason and the current revision. Preview first. Since 0.2.0, closing requires a verified preview and its digest. Older clients must migrate before upgrading. See [recovery and receipts](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md).

## Resume and close

![Use next --verified to find a ready stage. Pass its revision and eligibility digest to context for the goal, requirements and checks. Stop on BLOCKED or UNKNOWN.](assets/planstage-resume.svg)

Use the full ID returned by `list`. For a first step without prerequisites, omit both file flags on selection and context. For subsequent steps supply the same evidence, including prerequisite checks. Replace ST, REV and DIGEST with the returned stage, revision and eligibilityDigest. A partial catalog, BLOCKED or UNKNOWN stops selection. Use `why ID ST` with the same evidence to investigate.

```sh
npx planstage next ID --verified --file proof.json --json
npx planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

## Acceptance and completion

Run `planstage acceptance ID --file proof.json` and proceed only with `READY` and exit code 0. Acceptance also checks the final epic merge when the plan requires it.

![After READY, preview the changes, pass the preview digest to complete, then read the receipt.](assets/planstage-acceptance.svg)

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

How much of the archive does it take to select a stage and retrieve its context? In the [200-plan test](https://github.com/Krivega/planstage/blob/main/tests/e2e/context.test.mjs), each request reads only the beginning of each archived file. Complex formatting or duplicate IDs may require a full read.

![In the 200-plan archive test, verifiedNext and verifiedContext read no archived file in full. Each request reads at most 8 KiB per archived file.](assets/planstage-performance.svg)

## JavaScript and TypeScript

```js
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
