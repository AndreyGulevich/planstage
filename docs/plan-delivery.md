# Choosing delivery per plan

[Русский](plan-delivery.ru.md) · [Runnable examples](../examples/delivery/README.md) · [Upgrading](migration.md)

In a new Git project [init --schema-version 4](coordination.md) connects a format 3 registry. These PlanStage 0.16.0-alpha.6 examples create v4 plans. For older local v2 installations see [catalog migration](migration.md#catalog-migration). Run `node examples/delivery/run.mjs` after building to see three receipts in a temporary Git repository with simulated GitLab responses.

| Choose this when | Deliver each stage through | Closing condition in this example |
| --- | --- | --- |
| [Approve the plan before coding](#review-the-plan-first) and ship each stage independently | One plan MR into main, then one MR per stage into main | Check the plan MR separately and verify all stages. No epic |
| Small changes can go straight to main | One regular commit on main | Stage evidence suffices. No separate epic review |
| Several developers need review and CI per stage | One MR into epic/team | Also verify the final MR into main. Requires GitLab access |
| One series of changes needs a single review | One commit on epic/solo | Git verifies ancestry in main. Select mr for squash |

Select a [schema](schemas.md) and strategy through `--preset` or `--composition`. Set `delivery`, `target`, `epic` and `epicMerge` inside `strategy`. The top-level flags `--delivery`, `--target`, `--epic` and `--epic-merge` are specific to local v2.

 Lightweight covers goal, scope, stages and checks. Standard adds architecture, risks and requirements. Strict also requires traceability, evidence and limits. All three support these delivery options. Inherited rules such as requireStageMerge and requireSuccessfulCI exclude commits. See [enterprise](#enterprise) for mandatory explicit selection.

## Review the plan first

Run [the standalone example](../examples/delivery/reviewed-plan.mjs) with `node examples/delivery/reviewed-plan.mjs` after building. It uses real local Git branches and simulated GitLab approvals and CI. See the [Russian walkthrough](reviewed-plan.ru.md) for all commands.

1. Initialize a new project with `--schema-version 4 --schema standard --provider gitlab --branch main`. Keep `git.base: origin/main`, `git.target: refs/heads/main`, `provider.type: gitlab` and `workflow.delivery: mr`. Add the block below if you need more delivery options.
2. Fetch main, branch from origin/main and run `planstage create --schema-version 4 --name Labels --slug labels --issue DEMO-4 --base origin/main`. This saves the same direct strategy as `composition.strategy: {delivery: mr, target: main}`. Submit only the plan and its index in !10. Agree on scope, dependencies, checks and rollback before merging.
3. Run `planstage change check` on !10 before merging and again with `--merged` afterwards. Verify the source, the approved document and its presence on main in trusted CI. Require READY. Portable schemas do not bind this MR to `next --verified`. Enabling `requirePlanApproval` or `requirePlanMerge` there leaves approval unknown.
4. Branch ST-01 from the updated main. Merge !11 into main after review and CI. Record !11 as Merged and verify CHECK-01 against its integration SHA. Require `next --verified` to allow ST-02. Branch ST-02 from fresh main and merge !12.
5. Before the first write after !12, refresh `base` for both MRs to the current main SHA. Supply evidence for the current revision at each write and also for the resulting revision when registering delivery. After updating CHECK-02 regenerate evidence before republishing. Only !11 and !12 belong in `mergeRequests`. Use [acceptance and complete](#resume-and-close) without `epicRequest`. For protected main, submit the receipt and document move in a separate administrative MR !13.

## Enable the options

To keep GitLab as the default, add the same block below without changing the GitLab settings above. The following alternative uses local commits by default.

Start with an [initialized project](../README.md) using `--schema-version 4 --schema standard --provider local --branch main`. Keep `git.base: main` and `git.target: refs/heads/main`. Add the following top-level block to `.planstage/config.yaml`.

```yaml
planDelivery:
  allowed: [direct-commit, direct-mr, epic-mr, epic-commit]
  epicMerge: [none, git, mr]
```

Both lists are required. Remove `none` to require integration for every epic. Set `epicMerge: [mr]` to require GitLab review. When omitted, `epicMerge` defaults to none if allowed, otherwise the only allowed method. With `[git, mr]` specify one explicitly. New options require `delivery` and only epics take `epicMerge`.

By default, `create --schema-version 4` saves the direct mode from `workflow.delivery` and the short branch from `git.target`. For example, `mr` and `refs/heads/main` produce `strategy: { delivery: mr, target: main }`. The same mode can be selected explicitly. Without `planDelivery` only the default is available. An explicit `planDelivery.allowed` restricts every mode, including the default. List the default there to keep using it. Inherited and trusted limits apply when creating and reading plans. Before tightening them, check all saved strategies.

| Provider for the default | Direct mode | Direct permission | Epic permission |
| --- | --- | --- | --- |
| local | commit | direct-commit | epic-commit |
| gitlab | mr | direct-mr | epic-mr |
| github | pr | direct-pr | — |
| manual | manual | direct-manual | — |

```sh
planstage create --schema-version 4 --name Copy --slug copy --issue DEMO-1 --composition '{"strategy":{"delivery":"commit","target":"main"}}'
planstage create --schema-version 4 --name Search --slug search --issue DEMO-2 --composition '{"strategy":{"delivery":"mr","epic":"epic/team","epicMerge":"mr"}}'
planstage create --schema-version 4 --name Timer --slug timer --issue DEMO-3 --composition '{"strategy":{"delivery":"commit","epic":"epic/solo","epicMerge":"git"}}'
```

Use `--dry-run` to preview. `--base` resolves the starting Git reference during creation. `target` names the final branch and must agree with `git.target`. `epic` selects an intermediate branch for the stages. Use short names. Commit the plans, branch from that commit and manage commits, branches and MRs through Git and GitLab.

Equivalent API calls in a fresh project with the same settings follow. Replace the example URL with the trusted project matching origin. Omit provider for local use.

```js
import { createPlanStage, createGitlabProvider } from "planstage";

const provider = createGitlabProvider({ project: "https://git.example.test/team/project" });
const api = createPlanStage({ root: process.cwd(), provider });
await api.create({ name:"Copy", slug:"copy", issue:"DEMO-1", composition:{ strategy:{ delivery:"commit", target:"main" } } });
await api.create({ name:"Search", slug:"search", issue:"DEMO-2", composition:{ strategy:{ delivery:"mr", epic:"epic/team", epicMerge:"mr" } } });
await api.create({ name:"Timer", slug:"timer", issue:"DEMO-3", composition:{ strategy:{ delivery:"commit", epic:"epic/solo", epicMerge:"git" } } });
```

## Document and evidence

A v4 document stores its strategy in the YAML header. Use one of these rows per plan. Replace SHA1 and SHA2 with full commit IDs and !7 with the actual MR number. After the check passes, add `| CHECK-01 | ST-01 Verify label | Passed |` in checks.

| Plan | Stage row | Arguments after author in proofFor | Progress |
| --- | --- | --- | --- |
| Copy | `\| ST-01 \| Copy \| None \| 1 \| 0 \| 1 \| SHA1 \| Committed \|` | `sha1` | committed = 1 |
| Search | `\| ST-01 \| Search \| None \| 1 \| 0 \| 1 \| !7 \| Merged \|` | `undefined, stageMR, epicRequest` | merged = 1 |
| Timer | `\| ST-01 \| Timer \| None \| 1 \| 0 \| 1 \| SHA2 \| Committed \|` | `sha2` | committed = 1 |

```js
import { revision } from "planstage";
import { readFileSync } from "node:fs";

function proofFor(api, id, log, author, sha, stageMR, epicRequest) {
  const record = {
    plan:id, stage:"ST-01", check:"CHECK-01", revision:api.locate(id).revision,
    source:stageMR ? "gitlab" : "commit", input:stageMR ? stageMR.merged : sha,
    log, digest:revision(readFileSync(log, "utf8")), author, limitations:[], result:"passed"
  };
  return { records:[record], ...(stageMR && { mergeRequests:{ "ST-01":stageMR } }),
    ...(epicRequest && { epicRequest }) };
}
```

Only record a successful run. Include actual limitations and a nonempty UTF-8 log under the project root. Supply one record per stage and check pair and regenerate evidence after edits. Write the resulting object to proof.json. Each stage needs its own single-parent commit or MR number.

Both MR objects use `{ number, target, base, head, merged }`. For Search, stageMR targets epic/team and epicRequest targets main. Use each target branch's current full SHA for base, the source SHA for head and the integration result for merged, including squash. Refresh base for all stage MRs when the epic moves. GitLab must confirm the exact epic head.

Each MR needs approval and a successful MR pipeline on the source SHA. PlanStage checks `source: merge_request_event` and `ref: refs/merge-requests/<iid>/head`, where `<iid>` is the MR number. A successful `push` pipeline on the same SHA does not qualify.

For commits followed by a final MR, choose `epicMerge: mr` and pass `sha2, undefined, epicRequest`. With none, you can close on the epic. With git, update both local branches and use a complete history. Fast-forward and regular merges work. Mixed Git and GitLab checks require matching epic tips. GitLab can verify stage and final MR merges using remote branches. Recording a v4 assignment also requires a local branch. Keep the epic until you have a receipt. Disable automatic source branch deletion.

## Resume and close

The assignment and publication steps below apply to plans without `ownership`. For enterprise v4 with `ownership`, follow [single-owner](migration.md#single-owner) instead. Verify the GitLab owner and stage readiness, write with the current revision and stage, and proceed to acceptance without assignments or a published basis.

Before `claim` or `assign`, set STAGE_TARGET to `strategy.epic` if present (e.g. `epic/team` for Search), otherwise to `strategy.target` (e.g. `main`). Check the local branch even if `next` returned READY.

```sh
git for-each-ref --format='%(refname)%09%(objectname)%09%(symref)' "refs/heads/$STAGE_TARGET"
```

Require the exact name `refs/heads/<STAGE_TARGET>` including case, the expected commit SHA and an empty symbolic target. Only if the branch is missing and you have fetched and verified its origin tip, create it and repeat the check. Preserve any existing local work.

```sh
git branch --no-track "$STAGE_TARGET" "refs/remotes/origin/$STAGE_TARGET"
```

If a previous claim returned `UNKNOWN` (including `WRITE_UNCERTAIN`), first check `planstage operations --json` and `planstage assignments "$ID" --json` in the same worktree. Resolve the outcome before writing again. For a confirmed pending request with no assignment, fix the branch and retry with the same inputs, `--actor` and `--operation-id`.

Fill in the draft and publish the approved revision with `planstage publish-basis "$ID" --revision "$REV" --json`. After claiming, use [write](coordination.md#назначение-результат-и-передача) with the latest assignment version. Move through `In progress` and `Review`, record delivery with evidence for the resulting text, release the assignment, update CHECK and republish the new revision with fresh evidence.

For the first stage without dependencies, omit the evidence file. Use the full plan ID.
Set ST, REV and DIGEST from the `next`, `revision` and `eligibilityDigest` returned by `next`.
For GitLab configure glab and add `--project "$PROJECT"` with the trusted HTTPS URL to all three commands. Require exit code 0 and `READY` from all three before starting.

```sh
planstage next "$ID" --verified --json
planstage context "$ID" "$ST" --revision "$REV" --eligibility-digest "$DIGEST" --json
planstage claim "$ID" --stage "$ST" --revision "$REV" --json
```

For catalog selection use `planstage next --verified --file all.json` with `{"byPlan":{"PLAN-20261213-COPY":{"records":[]}}}`, substituting actual IDs and complete evidence objects. For one ID and context pass just that plan's object. For GitLab supply a trusted HTTPS project URL and configure glab. Omit `--project` and its value for local workflows. The CLI only contacts GitLab on explicit request.

For a stage with prerequisites, pass the same evidence file to all three commands.

```sh
planstage next "$ID" --verified --file proof.json --project "$PROJECT" --json
planstage context "$ID" "$ST" --revision "$REV" --eligibility-digest "$DIGEST" --file proof.json --project "$PROJECT" --json
planstage claim "$ID" --stage "$ST" --revision "$REV" --file proof.json --project "$PROJECT" --json
```

After all stages are complete, refresh REV from `planstage read "$ID" checks --json`.
Regenerate proof.json for that revision. If the plan has `ownership`, skip `publish-basis` and start with `delivery`.

```sh
planstage publish-basis "$ID" --revision "$REV" --file proof.json --project "$PROJECT" --json
planstage delivery "$ID" --file proof.json --project "$PROJECT" --json
planstage acceptance "$ID" --file proof.json --project "$PROJECT" --json
planstage complete "$ID" --file proof.json --reason OK --revision "$REV" --project "$PROJECT" --dry-run --json
planstage complete "$ID" --file proof.json --reason OK --revision "$REV" --project "$PROJECT" --digest "$PREVIEW" --json
planstage receipt "$ID" --json
```

Delivery can reach two of two while integration is pending. Check the epic field in acceptance. Use verifying while waiting, then close in an up-to-date checkout of the final branch. Review the file list and pass previewDigest as PREVIEW. Commit the plan move separately. Repeat the preview if rules or SHAs change.

BLOCKED indicates missing proof or a confirmed mismatch. Check stage statuses, branches and check assignments. UNKNOWN indicates insufficient information. Check history depth, provider access and branch availability. Only READY authorizes progress. A receipt records historical facts.

## Trust boundaries

A plan cannot override mandatory rules. Explicit `trusted.provider.type: local` also forbids remote integration. A project default of local allows a final MR with the permitted strategy and a trusted provider. Protect configuration and compare plan IDs, versions and strategies against approved revisions in trusted CI. Call [checkStrategies(root, approved, trusted)](../examples/delivery/check-strategy.mjs) with `{[id]: {schemaVersion, strategy}}` for all approved feature plans. Use trusted copies of the package, script and approved list. Approve new IDs and strategy changes separately. `planstage ci` checks an individual MR.

## enterprise

In a new Git project run `planstage init --schema-version 4 --non-interactive --schema enterprise --agents none`.
Fetch the configured target so `origin/next` resolves. For an existing installation follow the [catalog migration](migration.md#enterprise) first.

The default policy allows only the first command below. Always supply the short target and delivery mode. An epic also requires its branch and an explicit integration method. The plan MR always targets next. The stage destination is `deliveryPolicy.stageTarget`. Inspect the saved `strategy` and effective `planDelivery` separately in `status`.

To try all four choices in an isolated project, replace the two top-level sections below in the generated configuration. In a working project, expanding permissions needs separate approval. Commit delivery requires removing both stage merge and CI requirements from the policy. Inherited obligations still apply. Keep GitLab and the plan approval, merge and acceptance requirements.

```yaml
workflow:
  requirePlanApproval: true
  requirePlanMerge: true
  requireFinalAcceptance: true
planDelivery:
  allowed: [direct-mr, epic-mr, direct-commit, epic-commit]
  epicMerge: [mr, git]
```

```sh
planstage create --schema-version 4 --name Search --slug search --issue DEMO-1 --composition '{"strategy":{"delivery":"mr","target":"next"}}'
planstage create --schema-version 4 --name Cards --slug cards --issue DEMO-2 --composition '{"strategy":{"delivery":"mr","target":"next","epic":"epic/cards","epicMerge":"mr"}}'
planstage create --schema-version 4 --name Labels --slug labels --issue DEMO-3 --composition '{"strategy":{"delivery":"commit","target":"next"}}'
planstage create --schema-version 4 --name Index --slug index --issue DEMO-4 --composition '{"strategy":{"delivery":"commit","target":"next","epic":"epic/index","epicMerge":"git"}}'
```

Every stage inherits the strategy. For MR delivery record Merged, the MR number and integration SHA. For Committed record a full regular commit SHA. Check approval and dependency order before each stage. The catalog is local. Require READY from a trusted readiness check before work. UNKNOWN stops work. Keep the epic until acceptance confirms its current tip via Git ancestry or the merged integration MR. Use MR for squash. Never use `none`.
