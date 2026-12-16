# Экспорт навыка PlanStage для планов формата 5

Экспорт сохраняет [навык из пакета](../skills/planstage/SKILL.md) в выбранном проекте. Можно работать без Git и Superpowers. Если Superpowers подключён, применяйте его навыки обсуждения, проектирования, тестирования и ревью согласно правилам клиента.

## Установка в проект

Если проект настроен только для v5, используйте `core clients`. Команды `agent list`, `agent install` и `agent update` в таком проекте подскажут команду просмотра и ничего не запишут. В смешанном проекте с прежней конфигурацией `config.yaml` команды `agent` по-прежнему управляют отдельными навыками для планов v2–v4. Выбирайте навык по формату конкретного плана.

Для установки или обновления прежних навыков сначала выполните соответствующую команду с `--dry-run`. Передавайте полученную `--revision` только в той же рабочей копии. При замене каталога назначения повторите просмотр.

Перейдите в корень проекта. Запросите список назначений и просмотр для нужных клиентов.

```sh
planstage core clients list --json
echo '{"clients":["codex","claude"]}' | planstage core clients preview --json
```

Просмотр ничего не записывает. Проверьте каталоги `dirs`, пути `files[].path`, действия и отпечатки SHA-256. При `READY` и согласии на весь список подставьте `operationId` и `digest` из ответа. Проверьте `expiresAt`.

```sh
echo '{"clients":["codex","claude"],"operationId":"OPERATION_ID","digest":"DIGEST"}' | planstage core clients apply --json
```

Из приложения вызывайте `await core.tools({tool:"clients",mode:"preview",clients})` и затем `await core.tools({tool:"clients",mode:"apply",clients,operationId,digest})`. Синхронные `coreClients.preview(root,{clients})` и `coreClients.apply(root,{clients,digest})` остаются низкоуровневым файловым интерфейсом для доверенного кода. У него отдельное подтверждение и нет проверки полномочий проекта.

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
- После прерывания проверьте `core recover` по исходному ID и сверьте каждый путь. При неизвестном результате необходима сверка исполнителя. Для защищённого проекта передайте права `installClient` и `manageExtension` раздельно.

## Совместимость и границы проверки

`READY` для применения подтверждает запись или совпадение файлов. Значения `discovery` и `execution` остаются `UNKNOWN`. В выбранной версии клиента отдельно проверьте обнаружение навыка в списке, затем его выполнение на временном проекте. При отсутствии клиента можно прочитать файл вручную. Модель, сеансы, стоимость, делегирование и отправки остаются под управлением клиента.

Семь прежних навыков остаются на своих местах. Для v5 сценариям `planstage-plan` соответствуют `explore`, `propose` и `create`, сценарию `planstage-implement` — `next`, `context`, `begin` и `finish`. Для `planstage-review`, `planstage-revise` и `planstage-complete` смотрите соответственно `review`, `revise` и `complete`. Для проверки плана v5 есть `checks` и `verify`. Прежние `planstage-verify-change` и `verify --to verifying` сохраняют свой смысл.

Привязанное планирование через `planstage-planning` требует отдельной проверки полномочий, подтверждения дизайна и точного текста. Для [системного адаптера ChatGPT Desktop 26.1209.41427 с CLI 0.177.4](codex-desktop.ru.md) сохраняется `canPlan: false`. Открытие, обсуждение и выполнение проверяются раздельно. Состояние `notLoaded` не подтверждает `idle`. Результаты прежних испытаний семи навыков не подтверждают обнаружение нового навыка или поддержку других версий.

## Desktop и повтор операции

`planstage ui --core --codex` подключает системный адаптер к формату 5. Отдельный сервер может передать доверенный `desktop` в `createPlanStageCore`. Проверьте возможности через `await core.tools({tool:"desktop",mode:"inspect"})`. Для отправки доверенный адаптер должен подтвердить режим конкретного чата через `confirmIntent(thread,"discuss"|"implement")` и поддерживать `lookup(thread,operationId)`. Системный адаптер умеет читать очередь и историю, но у него нет подтверждения режима. В формате 5 отправка через него недоступна (`DESKTOP_INTENT_REQUIRED`), открытие проверяется отдельно. Системное планирование остаётся выключенным. Для подготовки с отдельным подтверждением используйте `planstage-planning`.

В диалоге «Контекст» до ввода ID видны причины недоступности действий. Например, `CODEX_VERSION` означает, что пара версий отсутствует в проверенной матрице. Для ручной работы нажмите «Показать». Контекст содержит границы шага, условия остановки и `authority.confirmed:false`.

### Резерв перед выполнением

В Core v5 даже владелец `single-owner` пропускает `claim` только при `coordination.claimRequired === false` или при действующем подходящем резерве. С локальным реестром и `exclusivity` равным `none` или `advisory` резерв владельцу не обязателен. При `stage`, `task` или `files` без него получится `BLOCKED / CLAIM_REQUIRED`. В [enterprise v4](migration.md#single-owner) при наличии `ownership` подтвердите владельца в GitLab и проверьте `readiness` этапа. Затем используйте `write` с текущей редакцией без `claim` и версии назначения.

Для решения `coreDecision.decide` по действию `implement` выбирайте следующий просмотр с учётом всех причин. Если результат неизвестен или есть другие препятствия, остановитесь. После подтверждения `claim` получите новое решение. Для начала работы отдельно просмотрите и подтвердите `begin`.

```js
export function nextPreview(decision) {
  if (decision.status === 'READY') return 'begin'
  if (decision.status === 'BLOCKED' && decision.coordination?.claimRequired &&
      decision.reasons.length === 1 && decision.reasons[0].code === 'CLAIM_REQUIRED') return 'claim'
  return null
}
```

### Подтверждения доверенного адаптера

Выберите один запрос и вызовите `const view = await core.tools(request)`. При `READY` до `expiresAt` сверьте рабочую копию, чат, предмет, текст и права. Каждому действию соответствует свой просмотр и своё подтверждение.

- `open` открывает чат без отправки. Отдельного согласия на текущие права не требуется.
- `discuss` отправляет контекст для обсуждения. При `permissions: "desktop-current"` сначала получите явное согласие на текущие права Desktop.
- `execute` отправляет задание для конкретной единицы `unit`. При `permissions: "desktop-current"` получите отдельное согласие на текущие права. Подтверждение доставки не означает начала работы.
- Для `bind-planning` и `plan` адаптер должен подтвердить `confirmIntent(thread, "implement")`. Сначала просмотрите и подтвердите `bind-planning` для того же чата с согласием на текущие права. Затем в том же процессе передайте `candidate` и новый ID плана. Нужна независимая проверка архитектуры для этой редакции. Проверьте `independentReview`, получите согласие на права и два отдельных подтверждения — замысла (`designDigest`) и точного текста `text` (`textDigest`). Операция сохраняет черновик через `propose` без отправки сообщения.

```js
export function desktopRequests(thread) {
  const base = { tool: 'desktop', mode: 'preview', thread }
  const candidate = { goal: 'Предупредить через 60 секунд',
    units: [{ id: 'A', kind: 'stage', title: 'Сигнал' }] }
  return {
    open: { ...base, intent: 'open', id: 'timer' },
    discuss: { ...base, intent: 'discuss', id: 'timer' },
    execute: { ...base, intent: 'execute', id: 'timer', unit: 'A' },
    bind: { ...base, intent: 'bind-planning' },
    plan: { ...base, intent: 'plan', id: 'alarm', candidate }
  }
}
```

В примере `consent` — запись согласий пользователя в приложении. Поле `preview` хранит подтверждённый `digest`, `permissions` — явное согласие на права, `design` и `text` — отдельно одобренные отпечатки. Не заполняйте запись автоматически из просмотра. Передайте результат `confirmedDesktop(request, view, consent)` в `await core.tools(apply)` только если он не равен `null`. При смене просмотра получите согласия заново.

```js
export function confirmedDesktop(request, view, consent) {
  const { operationId, digest, permissions, designDigest, textDigest } = view
  if (view.status !== 'READY' || !digest || consent?.preview !== digest) return null
  const apply = { ...request, mode: 'apply', operationId, digest }
  if (request.intent !== 'open' && permissions === 'desktop-current') {
    if (consent.permissions !== true) return null
    apply.acceptDesktopPermissions = true
  }
  if (request.intent === 'plan') {
    if (!designDigest || consent.design !== designDigest || !textDigest || consent.text !== textDigest) return null
    apply.acceptDesign = designDigest
    apply.acceptText = textDigest
  }
  return apply
}
```

### Восстановление

При потере ответа запросите `core recover` с исходным ID операции и подтвердите просмотр восстановления. Ядро повторно проверяет права, профиль и рабочую копию. Единственное совпадение в очереди возвращает `outcome.queueId`, в истории — `outcome.turnId`. Это подтверждает доставку. Выполнение проверяйте отдельно. Неполные данные, отсутствие совпадений, дубликаты или одновременное совпадение в очереди и истории оставляют `UNKNOWN`. Повторяйте сверку с тем же ID без новой отправки. При `RECOVERY_REQUIRED` откройте «Диагностику» или посмотрите доступные вам ID в `pending` команды `planstage core list --json`.

При потере ответа на открытие окна подтвердите просмотр восстановления по ID открытия. Операция закроется с `UNKNOWN` и причиной `DESKTOP_OPEN_UNCONFIRMED`. Новое открытие не запускается. Неизвестный исход открытия не блокирует дальнейшую работу. Для обсуждения и исполнения по-прежнему требуется подтверждение доставки.

Поле `mappings` показывает соответствие семи прежних навыков, `conflicts` перечисляет изменённые инструкции, которые следует сохранить. [Результаты для конкретных клиентов](core-external-qualification.ru.md). Локальная проверка `PLANSTAGE_ARCHIVE="$ARCHIVE" node tests/bench/core-desktop.mjs "$PACKAGE_ROOT"` сначала устанавливает локальный архив без сети в одноразовом каталоге и сверяет опись и байты с `PACKAGE_ROOT`. При расхождении отчёт не создаётся. Проба запускает свежую установку с имитатором и сверяет файлы всех восьми назначений с пакетом. Обнаружение и чтение реальными клиентами, выполнение моделью и отправка в настоящий чат в этой проверке не проводятся.

## Настройки проекта и граф в Web UI

В разделе «Настройки» выберите язык проекта и раскладку новых планов. Источник у каждого значения указан отдельно. В API это поле `source` со значением `default`, `local` или `policy`. Переключатель RU/EN в шапке изменяет язык только для текущего сеанса. Подтверждение смены языка проекта сбрасывает этот выбор в текущей вкладке.

```sh
planstage core settings inspect --json
echo '{"change":{"language":"en","layout":"directory"}}' | planstage core settings preview --json
echo '{"change":{"language":"en","layout":"directory"},"operationId":"OPERATION_ID","digest":"DIGEST"}' | planstage core settings apply --json
```

Метод `core.tools({tool:"settings",mode:"inspect"})` возвращает значение, варианты, допуск и причины по каждому полю в `settings`. Для `preview` передайте одно или оба поля `change`. Допустимы `language` со значениями `ru` и `en`, а также `layout` со значениями `file` и `directory`. Для `apply` повторите тот же запрос с полученными `operationId` и `digest` до `expiresAt`. Ядро сверяет байты `.planstage/core.yaml` и записывает исход операции в журнал. При конфликте запросите новый просмотр. Ранее созданные планы сохраняют свою раскладку. Смена языка и начальной раскладки сохраняет назначения и одобрения. Эти параметры исключены из отпечатка правил допуска. Подтверждение уже открытого просмотра по-прежнему требует совпадения исходных байтов конфигурации.

В локальном проекте без ограничений запись доступна по умолчанию. При ограничении действий исполнителя или прав проекта явно разрешите `manageSettings`. Подключённый адаптер наблюдений должен подтвердить `permissions.manageSettings` при записи. Право чтения позволяет увидеть запрет и его причину. Параметры `language` и `storage`, заданные политикой интегратора, закрепляют соответствующие поля. Этот запрос не меняет источники, личность и ограничения доступа.

В «Моей работе» выбор назначения и поиск применяются ко всем девяти представлениям. Сравнение при активном фильтре показывает только изменения выбранных шагов. В графе стрелка идёт от предшественника к зависимому шагу. Нажмите Enter на ID, чтобы перейти к предшественнику. Условия и причины ожидания доступны и в списке «Связи текстом». Поле `dependencies[ID]` ответа `core.read({action:"status",id})` описывает локальные связи шага. При отсутствии подтверждения условие остаётся `UNKNOWN`. Для недоступного проекта выводится причина без названия проекта.
