# Single-owner implementation plan

**Goal** — One authenticated GitLab owner for each new enterprise v4 plan.
**Architecture** — The accepted YAML binds the ID. Local operations consult the provider.
CI verifies MR authorship independently. The local journal remains responsible for recovery.
**Tech stack** — TypeScript, Node.js, Git, GitLab.
**Spec** — [Single owner](../specs/2026-12-15-single-owner-design.md).
Use superpowers:executing-plans for each task. Keep credentials out of Git and test fixtures.
Preserve existing assignments and v2 behavior. No release before local validation.

## Review focus

- Missing or malformed user ID never grants access.
- An actor flag cannot change ownership.
- A stale target or an unsynchronized epic cannot grant access.
- Draft imports cannot silently authorize ordinary v4 plans.
- A new owner cannot use an implementation MR to take over a plan.

## 1. Schema and selection

- [x] Reproduce failures using new v4 and historical fixtures in tests/e2e.
- [x] Validate coordination.mode and composition.ownership in src/config and src/core.
- [x] Expose ownership in inspectPlan, status and parsed documents. Reject invalid IDs and migrations.
- [x] Test parsing, rendering, old formats and configuration defaults.

## 2. Verified work

- [x] Add owner, wrong user and missing identity scenarios in tests/e2e.
- [x] Implement provider.currentUser() returning {id}, compare with the accepted plan at readiness.
- [x] Reuse existing proof, dependency, review and delivery checks in src/application.
- [x] Verify available, next, context and Codex without a claim and recheck identity after awaits.

## 3. Mutations

- [x] Reproduce the local draft restriction in two temporary clones.
- [x] Derive owner in builder and managed creation. Permit only proven stage edits without assignmentVersion.
- [x] Check recovery, publication, lifecycle and import with and without ownership.
- [x] Run npm test and npm pack --dry-run, check the installed tarball and commit the release.

## 4. Consumer

- [x] Check plan creation, MR author, transfer and tampering in isolated GitLab fixtures.
- [x] Wire CLI and Dashboard to the GitLab account and remove assignment prompts for single-owner plans.
- [ ] Check the actual package pin, clean installation, docs, CI and a new clone.
- [ ] Publish only the validated artifact, verify its digest and push the consumer after successful tests.

## Release checks

The full 0.14.0 test run recorded 722 passes, 17 skips and one missed startup
marker in the Codex UI process test. Three isolated reruns and the complete
23-test Codex UI file passed on the same build. Both installed README links
and the archive contents were checked again. The consumer tracks deployment
and GitLab acceptance in its migration plan.
