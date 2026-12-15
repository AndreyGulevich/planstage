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

- [ ] Reproduce failures using new v4 and historical fixtures in tests/e2e.
- [ ] Validate coordination.mode and composition.ownership in src/config and src/core.
- [ ] Expose ownership in inspectPlan, status and parsed documents. Reject invalid IDs and migrations.
- [ ] Test parsing, rendering, old formats and configuration defaults.

## 2. Verified work

- [ ] Add owner, wrong user and missing identity scenarios in tests/e2e.
- [ ] Implement provider.currentUser() returning {id}, compare with the accepted plan at readiness.
- [ ] Reuse existing proof, dependency, review and delivery checks in src/application.
- [ ] Verify available, next, context and Codex without a claim and recheck identity after awaits.

## 3. Mutations

- [ ] Reproduce the local draft restriction in two temporary clones.
- [ ] Derive owner in builder and managed creation. Permit only proven stage edits without assignmentVersion.
- [ ] Check recovery, publication, lifecycle and import with and without ownership.
- [ ] Run npm test and npm pack --dry-run, check the installed tarball and commit the release.

## 4. Consumer

- [ ] Check plan creation, MR author, transfer and tampering in isolated GitLab fixtures.
- [ ] Wire CLI and Dashboard to the GitLab account and remove assignment prompts for single-owner plans.
- [ ] Check the actual package pin, clean installation, docs, CI and a new clone.
- [ ] Publish only the validated artifact, verify its digest and push the consumer after successful tests.
