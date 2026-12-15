# Экспорт навыка PlanStage для планов формата 5

Экспорт сохраняет [навык из пакета](../skills/planstage/SKILL.md) в выбранном проекте. Можно работать без Git и Superpowers. Если Superpowers подключён, применяйте его навыки обсуждения, проектирования, тестирования и ревью согласно правилам клиента.

## Установка в проект

Перейдите в корень проекта. Запросите список назначений и просмотр для нужных клиентов.

```sh
planstage core clients list --json
echo '{"clients":["codex","claude"]}' | planstage core clients preview --json
```

Просмотр ничего не записывает. Проверьте каталоги `dirs`, пути `files[].path`, действия и отпечатки SHA-256. При `READY` и согласии на весь список подставьте полученный `digest` вместо DIGEST.

```sh
echo '{"clients":["codex","claude"],"digest":"DIGEST"}' | planstage core clients apply --json
```

В JavaScript используйте `import {coreClients} from "planstage"`. Вызовы `coreClients.list()`, `coreClients.preview(root, input)` и `coreClients.apply(root, input)` синхронные. В `input` передайте такой же объект, как для CLI.

| Идентификатор | Назначение | Путь относительно проекта |
| --- | --- | --- |
| `codex` | Codex CLI | `.agents/skills/planstage/SKILL.md` |
| `codex-desktop` | Codex Desktop | `.agents/skills/planstage/SKILL.md` |
| `claude` | Claude Code | `.claude/skills/planstage/SKILL.md` |
| `cursor` | Cursor | `.cursor/skills/planstage/SKILL.md` |
| `copilot` | GitHub Copilot | `.github/skills/planstage/SKILL.md` |
| `gemini` | Gemini CLI | `.gemini/skills/planstage/SKILL.md` |
| `opencode` | OpenCode | `.opencode/skills/planstage/SKILL.md` |
| `universal` | Для ручного подключения | `skills/planstage/SKILL.md` |

Оба варианта Codex используют общий файл. При выборе обоих файл создаётся один раз. Любой клиент с доступом к общему каталогу может прочитать файл. Экспорт не меняет настройки приложений.

- `create` создаёт отсутствующий файл. `unchanged` сохраняет совпадающий файл.
- `conflict` останавливает всю установку. Это относится также к копии из прежнего выпуска. Сохраните свою версию, сравните с пакетом и вручную объедините нужные изменения. Автоматической перезаписи отличающихся файлов нет.
- При смене проекта, привязки каталогов, состава клиентов или содержимого нужен новый просмотр. Символические ссылки в целевом пути запрещены.
- После прерывания экспорта снова запросите просмотр и сверьте каждый путь. Команда `core recover` относится к операциям планов.

## Совместимость и границы проверки

`READY` для применения подтверждает запись или совпадение файлов. Значения `discovery` и `execution` остаются `UNKNOWN`. В выбранной версии клиента отдельно проверьте обнаружение навыка в списке, затем его выполнение на временном проекте. При отсутствии клиента можно прочитать файл вручную. Модель, сеансы, стоимость, делегирование и отправки остаются под управлением клиента.

Семь прежних навыков остаются на своих местах. Для v5 сценариям `planstage-plan` соответствуют `explore`, `propose` и `create`, сценарию `planstage-implement` — `next`, `context`, `begin` и `finish`. Для `planstage-review`, `planstage-revise` и `planstage-complete` смотрите соответственно `review`, `revise` и `complete`. Для проверки плана v5 есть `checks` и `verify`. Прежние `planstage-verify-change` и `verify --to verifying` сохраняют свой смысл.

Привязанное планирование через `planstage-planning` требует отдельной проверки полномочий, подтверждения дизайна и точного текста. Для [системного адаптера ChatGPT Desktop 26.1209.41427 с CLI 0.177.4](codex-desktop.ru.md) сохраняется `canPlan: false`. Открытие, обсуждение и выполнение проверяются раздельно. Состояние `notLoaded` не подтверждает `idle`. Результаты прежних испытаний семи навыков не подтверждают обнаружение нового навыка или поддержку других версий.
