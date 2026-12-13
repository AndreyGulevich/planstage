# Configure plan schemas

[Русский](schemas.ru.md) · [Installation](../README.md#quick-start) · [Delivery options](plan-delivery.md)

A schema defines section headings and which sections a plan must contain. Choose one schema for
the whole project. Create a local schema to customize sections. To change only how stages ship,
for portable profiles configure `provider`, `workflow.delivery` and, if needed, `planDelivery` in the project configuration.

## Choose a base

| Schema | Use case | Required sections |
| --- | --- | --- |
| [lightweight](../schemas/lightweight/schema.yaml) | Small task | `goal`, `scope`, `stages`, `checks` |
| [standard](../schemas/standard/schema.yaml) | Everyday development, the `init` default | All of `lightweight` plus `architecture`, `risks`, `requirements` |
| [strict](../schemas/strict/schema.yaml) | Linking requirements to checks | All of `standard` plus `traceability`, `evidence`, `limits` |
| [enterprise](../schemas/enterprise/schema.yaml) | GitLab with mandatory plan approval | 24 numbered sections. Initialization requires Russian and GitLab |

The first three schemas are portable. In `strict`, add links such as `FR-01 → ST-01 → CHECK-01`
to `traceability` using real IDs from the plan.

All profiles use `version: 2` for project configuration and `schemaVersion: 2` with `strategy` for plans. Keep the schema definition at version 1. [Migrate older configurations and plans](migration.md#catalog-migration) before changing schemas.

For [enterprise and its descendants](plan-delivery.md#enterprise), inherit the fixed sections with `sections: {}`. A child can add required workflow flags and narrow `planDelivery`. Project, inherited and trusted permissions intersect. Omit `workflow.delivery` and the configuration key `schemaVersion`.

Run these commands from the Git project root. For a local installation, replace `planstage`
with `./node_modules/.bin/planstage`.

```sh
planstage schema list
planstage schema validate standard --json
planstage config --json
```

The first command lists available names. The second shows sections and rules after inheritance.
The third shows the effective project settings.

## Add team sections

For a built-in schema, skip this step and substitute its name for `team` during initialization.
The sample plan below uses `team`, which requires a rollback procedure and allows optional notes.

```sh
planstage schema create team --extends lightweight --dry-run
planstage schema create team --extends lightweight
```

The command creates only `.planstage/schemas/team/schema.yaml`. The default parent is `standard`
if you omit `--extends`. The command refuses to overwrite an existing file.
Replace the entire contents of the new file with the following YAML.

```yaml
version: 1
extends: lightweight
sections:
  scope:
    ru: Границы изменения
    en: Change scope
  rollback:
    ru: Откат
    en: Rollback
    required: true
  notes:
    ru: Заметки
    en: Notes
    required: false
```

```sh
planstage schema validate team --json
planstage config --schema team --language en --json
```

Expect six entries in `sections`. The renamed `scope` retains its position and stays required.
The two new sections appear last. Both commands are read-only. The `config` overrides apply
only to that invocation.

## Enable the schema in a new project

Start on a `main` branch with at least one commit. Preview the changes first.

```sh
planstage init --non-interactive --schema team --language en --provider local --branch main --agents none --dry-run --json
```

Review `files` and `dirs`, and make sure `conflicts` is empty. Replace `REV` with the preview's `revision`.

```sh
planstage init --non-interactive --schema team --language en --provider local --branch main --agents none --revision REV
planstage config --json
planstage create --name "Pause timer" --slug timer --issue DEMO-1 --base main
```

Look for `schema: team` in `.planstage/config.yaml` and at the top of the new plan.
Open the file identified by `path`. Keep its metadata and title, then fill in the sections.

```md
## 1. Goal {#goal}

Players can pause the clock.

## 2. Change scope {#scope}

One offline round.

## 3. Stages {#stages}

| ST-01 | Add pause | None | 10 | 0 | 10 | - | Pending |

## 4. Checks {#checks}

| CHECK-01 | ST-01 Time stays constant while paused | Pending |

## 5. Rollback {#rollback}

Disable the pause button and restore the continuous countdown.

## 6. Notes {#notes}
```

```sh
planstage read timer rollback --json
planstage validate timer --mode review --json
planstage doctor
planstage check --all
```

The `read` result should include the rollback instructions. Review allows empty notes.
Leaving `rollback` empty as well produces `MISSING_SECTION` for that section.

## Change schemas in an existing project

These steps cover portable schemas in projects with a manifest. Switching from `enterprise`
requires a separate migration because its directories and document format differ.

1. Back up the settings, manifest and plans. Test the change in a separate checkout.
   For legacy installations using `.planflow`, use that directory in place of `.planstage` throughout.
2. Run `planstage schema validate team`. In `.planstage/config.yaml`, change the top-level
   `schema` value to `team`. The `project.language` setting controls new headings.
   If you are customizing the selected local schema, just edit its `schema.yaml`.
3. Run `planstage update --dry-run --json`. Resolve conflicts manually and preview again.
   Once `conflicts` is empty, run `planstage update --revision REV` with the latest `revision`.
   This updates the template and managed files. Existing plans remain unchanged.
4. Check all portable plans, including archived ones, against the new schema. A previous schema
   name in the plan header causes `UNSUPPORTED_SCHEMA`. Preserve the contents, IDs and links,
   align the `schema` field and fill in new required sections. Editing a plan changes its revision.
   Previous evidence and receipts refer to the old revision.
5. Run `planstage validate ID --mode review` for each changed plan, followed by `planstage doctor`
   and `planstage check --all`. Track the local schema in Git alongside the project configuration.

## Rules for schema.yaml

- Supply `version: 1`, one parent in `extends` and a `sections` map. Use `sections: {}` to inherit
  all sections unchanged. Inheritance chains must be acyclic and contain at most 24 schemas including built-ins.
- Schema and section IDs must match `^[a-z][a-z0-9-]{0,62}$`. Properties of `Object.prototype`,
  such as `constructor`, are invalid IDs. Built-in schema names are reserved.
- Each new section needs nonempty single-line `ru` and `en` titles without `{ } < >` and a boolean
  `required`. For inherited sections, specify only the changes. You cannot remove a required section
  or make it optional. Extend `lightweight` if you only need the four core sections.
  Keep the `{#id}` anchor on each level-two Markdown heading so PlanStage can find the section.
- The only optional top-level field is `workflow`. Rules accept only `true`.
  Initialization already enables `requireFinalAcceptance`. Both `requireStageMerge` and
  `requireSuccessfulCI` require MR or PR delivery. On portable schemas, `requirePlanApproval` or
  `requirePlanMerge` leave stage eligibility `UNKNOWN`. See [plan review](plan-delivery.md#review-the-plan-first).
- Keep each local YAML file within 64 KiB. Avoid duplicate keys, YAML aliases and `<<` merges.
  If validation fails, inspect `file` and `field` in the output of `planstage schema validate ID --json`.
- The schema file's `version` and the plan header's `schemaVersion` serve different purposes.
  For every [delivery mode](plan-delivery.md), the CLI writes `schemaVersion: 2` and
  `strategy` to the plan. The local schema file keeps `version: 1`.
