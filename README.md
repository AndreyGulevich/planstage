# PlanStage

Keep execution plans in Markdown alongside the code they describe. Developers and coding agents can use the same Git history, stage dependencies and acceptance checks through a CLI or a JavaScript API.

[Русская документация](https://github.com/Krivega/planstage/blob/main/README.ru.md) · [Configure plan schemas](https://github.com/Krivega/planstage/blob/main/docs/schemas.md) · [Upgrade guide](https://github.com/Krivega/planstage/blob/main/docs/migration.md) · [Examples](https://github.com/Krivega/planstage/tree/main/examples)

This guide covers the **0.3.2 release candidate**. Install it from the local archive below.
Links to guides and examples follow the main branch. For the exact instructions that match your build, use the same source checkout.

## Per-plan delivery

**[Review the plan first, then merge each stage directly into main](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md#review-the-plan-first).**
Initialize with `--provider gitlab --branch main`. Use plain `create` and start each stage from the updated target after the plan MR has merged. Run `node examples/delivery/reviewed-plan.mjs` after building.

Enable `planDelivery` once. Choose direct commits for small changes, one GitLab MR per stage into an epic for independent reviews, or commits on an epic for a single review. Set `--epic-merge none|git|mr` to decide when the plan can close. The original create command still writes v1.

[Delivery configuration](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.md) · [Runnable delivery examples](https://github.com/Krivega/planstage/tree/main/examples/delivery)

## Quick start

Upgrading from 0.1.0? The `complete` command now requires evidence and a preview digest.
Read the [migration guide](https://github.com/Krivega/planstage/blob/main/docs/migration.md) before upgrading.

Use Node.js 22.12 or later, Git and npm. In the source checkout build the archive.

```sh
npm ci --ignore-scripts
npm test
npm pack
ARCHIVE="$PWD/planstage-0.3.2.tgz"
```

If you received an archive, verify its SHA-256 and set `ARCHIVE` to its absolute path.
In the same shell, switch to the root of a trusted Git project with a package.json and
at least one commit. Substitute your local target branch for `main` if needed.
Copy the verified archive to `vendor/planstage-0.3.2.tgz` in the project.
Install it by relative path so the dependency works in other checkouts.
Keep the archive, package.json and package-lock.json together.

```sh
npm install --save-dev --save-exact --ignore-scripts ./vendor/planstage-0.3.2.tgz
npx --offline planstage@0.3.2 --version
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

## Editing and verification

- Use `read timer goal --json` to get the section and the revision of the whole plan. Preview an edit with `write timer goal --file goal.md --revision SHA256 --dry-run`. Review the result and repeat without `--dry-run`. If another contributor changed the document, read it again and reconcile the edits.
- Use `doctor` for catalog checks and `validate` for draft, review, stage and final checks. For final acceptance, both `errors` and `pending` must be empty.
- With local delivery, record a full commit SHA reachable from the target branch and set the stage to `Committed`. Record successful checks as `Passed`. For manual acceptance use `Accepted` with a named witness, author and reason.
- Run `delivery timer --file proof.json` and require `READY` before closing the plan. Evidence includes a plan revision, a stage, a check, the input revision and a log digest. A change to the plan invalidates the previous evidence. See [the evidence example](https://github.com/Krivega/planstage/blob/main/docs/migration.md#local-evidence).
- Transitions include `block`, `resume`, `verify --to verifying`, `complete` and `cancel`. Supply the plan ID, a reason and the current revision. Preview first. Since 0.2.0, closing requires a verified preview and its digest. Older clients must migrate before upgrading. See [recovery and receipts](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md).

## Resume and close

Use the full ID returned by `list`. For a first step without prerequisites, omit both file flags on selection and context. For subsequent steps supply the same evidence, including prerequisite checks. Replace ST, REV and DIGEST with the returned stage, revision and eligibilityDigest. A partial catalog, BLOCKED or UNKNOWN stops selection. Use `why ID ST` with the same evidence to investigate.

```sh
npx planstage next ID --verified --file proof.json --json
npx planstage context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

After updating the document, collect fresh evidence for every check. Review the file list and use the exact previewDigest as PREVIEW. Keep the reason, revision and evidence unchanged. With ordinary evidence records, review staged and unstaged source edits separately. They can leave the digest unchanged. For GitLab, pass a trusted provider or supply `--project HTTPS_URL` to the CLI and configure glab.

```sh
npx planstage complete ID --reason "Tests passed" --revision REV --file proof.json --dry-run --json
npx planstage complete ID --reason "Tests passed" --revision REV --file proof.json --preview-digest PREVIEW --json
npx planstage receipt ID --json
```

If a later link update changed the closed plan, use `receipt ID --revision SHA256` with the revision returned by `complete`. When `matchesCurrent` is false, the receipt applies only to the selected historical revision.
- Most commands support `--json`. Exit code 1 indicates a failed check, setup conflict or blocked result. Code 2 indicates an invalid invocation, stale revision, access issue or unknown result. See `planstage --help` for command syntax. Diagnostics are primarily in Russian.

## Profiles and integrations

`init` defaults to the standard profile, Russian headings and Codex instructions. Specify `--agents none` to leave agent instructions alone. The lightweight profile above has four sections. Standard adds requirements, architecture and risks. Strict also requires traceability, evidence and limits. The legacy `vinteo-v1` profile supports 24-section documents, GitLab readiness and MR descriptions. Projects without configuration default to the legacy reader.

For a local installation, preview optional agent skills with `npx --offline planstage agent install --agents codex --dry-run --json`.
Review the listed paths and resolve any conflicts. Replace SHA256 with the latest preview’s `revision` and run
`npx --offline planstage agent install --agents codex --revision SHA256 --json`.

GitHub and GitLab checks require trusted provider settings. The repository includes CI examples and read-only prototypes for MCP, schema catalogs and OpenSpec comparisons.

## JavaScript and TypeScript

```js
import { createPlanStage } from "planstage";

const plans = createPlanStage({ root: process.cwd() });
for (const { id } of plans.list({ type: "feature" })) {
  console.log(id, plans.status(id), plans.next(id));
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
