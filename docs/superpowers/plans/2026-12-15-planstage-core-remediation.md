# PlanStage Core Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Устранить ложные разрешения, обеспечить сохранность данных и довести реализацию до проверяемого соответствия всем 15 решениям.

**Architecture:** Один расчёт по проверенному снимку обслуживает оценку, просмотр, применение, восстановление и клиентские представления. Ввод, внешние действия и хранилища отделены от расчёта. Проверка эквивалентности прежней и новой систем предшествует переключению источников.

**Tech Stack:** Node.js >=22.12.0, ESM, TypeScript в строгом режиме, YAML, Markdown, node:test, Git, HTTP, Playwright и Chrome.

**Spec:** [Согласованный проект](../specs/2026-12-15-planstage-core-design.md) и приложения о [модели](../specs/2026-12-15-planstage-core/model.md), [исполнении](../specs/2026-12-15-planstage-core/execution.md), [проверках](../specs/2026-12-15-planstage-core/assurance.md), [клиентах](../specs/2026-12-15-planstage-core/interfaces.md), [пространстве](../specs/2026-12-15-planstage-core/workspace.md) и [переходе](../specs/2026-12-15-planstage-core/migration.md). Исходная точка — [ревью R01–R24](../reviews/2026-12-15-planstage-core.md), локальная `0.16.0-alpha.1` поверх `d7eca3d`. Это отдельная работа после [первого плана](2026-12-15-planstage-core.md).

## Global Constraints

- Сохранить план 5, конфигурацию 3, контракт решения 1, прежние форматы 2–4 и команды 0.15.0. Изменения публичных форматов и несовместимые изменения требуют отдельного решения. Имена новых внутренних функций ниже — предложения реализации.
- Публичные входы — `src/index.ts`, `bin/planstage.mjs`. Обновлять типы в `src/kernel/types.ts`, документацию в `docs/core*.ru.md` и перечень файлов пакета вместе с соответствующей функцией. Не править dist вручную. Работу начать с проверки рабочей копии, включая новые файлы. На момент ревью изменения ядра не были зафиксированы в Git.
- Результаты `READY`, `BLOCKED`, `UNKNOWN` имеют коды 0, 1, 2. Отказ имеет приоритет при сохранении всех причин. Недоступный обязательный источник не заменяется ручным доверием. Не считать успех чтения разрешением на запись.
- Сохранить границы корней, SHA-256 исходных байтов, устойчивые ID, ручной текст, неизменяемые протоколы и проверку конкурирующих правок. Без Git работает обычная локальная задача. Режим координации не зависит от схемы. Сетевые клиенты, ключи и исполнители передаются доверенной стороной.
- Каждая проверка выполняется в новом временном каталоге или Git-проекте. Исторические архивы только читаются. Не менять проекты потребителей. Не добавлять в пакет частные файлы и журналы. Коммиты, передача исходников, реальные отправки и публикация только по отдельному поручению. Изменения индекса в план не входят.
- Примеры утверждений ниже используют `node:assert/strict` и значения из описанных сценариев. Для публичных проб расширять существующие `fixture`, `execute` в `tests/e2e/core-app.test.mjs` или профильные фикстуры. Использовать текущие методы `api.read(input)`, `api.preview(input)`, `api.apply({...input,operationId,digest})`, `api.recover(input)`, `api.tools(input)`. Каждый шаг с ожидаемой ошибкой считается выполненным после наблюдения именно указанного расхождения. Если соседняя задача уже исправила его, сохранить проверку и отметить причину.
- После каждого исправления прогнать целевую группу и `git diff --check`. Для новой проверки сначала убедиться, что её действительно запустили. Не ослаблять ожидания ради совместимости с ошибочным поведением alpha. Изменения поведения описывать в профильном руководстве и CHANGELOG по мере реализации.

## Review Focus

- Отзыв между просмотром и записью, включая список, протокол и инструменты, не даёт прочитать закрытые сведения и не оставляет второй эффект. Проверяется в задачах 1 и 11.
- Принятие одной области не разрешает запись другой и не закрывает отсутствующий голос. Проверяется в задачах 2 и 6.
- Неизвестный состав CHECK, изменение транзитивного входа и неполный запуск не дают итогового зачёта. Проверяется в задачах 4 и 5.
- Отмена до freeze переживает запоздалый вызов старого клиента, а после freeze исходный адрес остаётся закрытым. Проверяется в задаче 10.
- Смена раскладки, перенос и восстановление после сбоя сохраняют авторские фрагменты, ссылки, историю и ограничения черновика. Проверяется в задачах 9, 12 и 22.

---

## Порядок и границы работы

| Очередь | Задачи | Условие выхода |
|---|---|---|
| I. Неверные решения и риск потери данных | 1–12, приоритет P0 | Все пробы R01–R12 воспроизведены и закреплены тестами. Нет ложных разрешений, утраты текста и второго эффекта |
| II. Сквозные операции | 13–22, приоритет P1 | На одних входах работают прикладной API, CLI и UI. Исключения по доступности явны. Сохранены ограничения миграции |
| III. Приёмка | 23–24 | Отдельный результат каждого испытания по [матрице](../specs/2026-12-15-planstage-core/migration.md#qualification) с версией, доказательствами и ограничениями |

Базовый порядок последовательный. Первыми остановить неверное чтение и запись источников. В задачах 2–3 использовать текущие проверки решения как зависимость и повторить их после 4–6. В 10 сначала закрепить окончательность отмены в самом реестре, в 11 подключить к общей регистрации. Не вести параллельные изменения `src/application/core.mjs` без разделения точек подключения. До завершения I не переключать рабочие проекты.

## Карта изменений

| Область | Новые файлы и ответственность | Существующие границы |
|---|---|---|
| Решения | `src/application/core-access.mjs` — полномочия, `src/application/core-actions.mjs` — каталог и оценка, `src/kernel/decision/obligations.mjs` — обязательные условия, `src/kernel/decision/basis.mjs` — основания решения | `src/application/core.mjs`, `src/kernel/project.mjs`, `src/kernel/decision/` |
| Состояние | `src/kernel/operations.mjs` — общий ключ и подтверждение, `src/kernel/layout.mjs` — перемещения и ссылки, `src/kernel/legacy/parity.mjs` — сверка адаптеров | `src/kernel/store.mjs`, `src/kernel/document.mjs`, `src/kernel/legacy/` |
| Прикладные возможности | `src/kernel/planning/authoring.mjs` — подготовка, `src/kernel/decision/links.mjs` — связи поставки, `src/kernel/extension-types.ts` — типы, `src/application/core-desktop.mjs` — адаптер | `src/kernel/planning/`, `src/kernel/extensions.mjs`, `src/cli/`, `ui/core.js` |
| Проверка | Расширять `tests/e2e/core-*.test.mjs`, `tests/browser/core.test.mjs`, `tests/bench/core.mjs`. В задаче 24 создать отчёт отдельно от локального | После добавления модулей вне шаблонов `files` сразу включать JS и декларации в `package.json` |

## I. Исправление неверных решений и записи

<a id="task-01"></a>
### Task 1: Проверить право доступа до построения ответа и до действия

**Files:** `src/application/core-access.mjs`, `src/application/core.mjs`, `src/kernel/project.mjs`, `src/kernel/planning/workspace.mjs`, `src/kernel/clients.mjs`. Тесты в `tests/e2e/core-app.test.mjs`, `tests/e2e/core-clients.test.mjs`, `tests/e2e/core-ui.test.mjs`, `tests/e2e/core-planning.test.mjs`.

**Interfaces:** Добавить `authorizeCore(options, {project,actor,action,subject,phase}) → Promise<CoreResult>` и `visibleWorkspace(snapshot, access) → object`. Для данных читать `permissions.read`, для назначения также `readAssignment`, для записи инструментов проверять отдельные `installClient` и `manageExtension`. Сохранить разрешённый локальный режим без провайдера.

- [ ] **Проверка [R01](../reviews/2026-12-15-planstage-core.md#r01) · §6, 11, 12, 13, 14.** Тест «Отзыв и скрытая связь». Отозвать read после закрытия и повторить list, explore, status, history, context, receipt и recover. Для закрытого проекта проверить `assert.ok(!JSON.stringify(result).includes(privateTitle))`. Между просмотром и подтверждением экспорта сменить исполнителя. Проверить `assert.equal(existsSync(skill),false)` и отсутствие отключения модуля.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-clients.test.mjs tests/e2e/core-ui.test.mjs tests/e2e/core-planning.test.mjs`. До исправления прямое чтение выдаёт данные, а инструмент записывает файл.
- [ ] Пропустить запросы API и tools через общую проверку. Повторно проверять личность исполнителя перед эффектом. Сформировать допустимые поля до выдачи каталогов, путей, обратных связей, диагностик и вложенных результатов. Различать запрет, недоступность и пустой доступный список.
- [ ] Повторить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-clients.test.mjs tests/e2e/core-ui.test.mjs tests/e2e/core-planning.test.mjs`. Все тесты проходят. Права не восстанавливаются новым сеансом, разрешённый экспорт создаёт только подтверждённые файлы.

<a id="task-02"></a>
### Task 2: Связать синхронизацию с действительным событием

**Files:** `src/application/core.mjs`, `src/kernel/project.mjs`, `src/kernel/planning/preparation.mjs`, `src/kernel/planning/requirements.mjs`, `src/kernel/decision/acceptance.mjs`, `src/kernel/decision/delivery.mjs`. Тесты в `tests/e2e/core-app.test.mjs`, `tests/e2e/core-planning.test.mjs`.

**Interfaces:** Выделить `syncEligibility(ctx, delta, event) → CoreResult` и `acceptanceOutcome(ctx, subject) → CoreResult`. В событии передавать `mode, subject, revision, generation, target, proof`. Право `sync` проверять отдельно от `write` и права проголосовать.

- [ ] **Проверка [R02](../reviews/2026-12-15-planstage-core.md#r02) · §3.1, 6, 10.** Тест «Событие дельты». Расширить пробу 30→60 для пяти режимов. Для Bob без делегации, одного из двух голосов и main вместо release проверять `assert.notEqual(view.status,'READY')` и `assert.equal(readFileSync(path,'utf8'),before)`. Для принятой задачи проверить положительную ветвь. При complete потерять ответ после записи и до протокола.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. До исправления первые три примера изменяют правило, а complete требует отдельной преждевременной записи.
- [ ] Подтвердить полномочие, достижимость, предмет, цель и кворум на свежих фактах. Исключить льготу черновика для действующего правила. При complete подготовить все дельты в том же просмотре. Под единым намерением зафиксировать шаги с устойчивыми ID, сверить результат каждого, затем выпустить протокол. Не открывать вложенную блокировку того же журнала. После частичного успеха возобновлять по состоянию источника.
- [ ] Повторить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. Все тесты проходят. При конфликте 30/90/60 сохранено 90, после потери ответа ровно одна правка и один протокол. До сверки протокола нет.

<a id="task-03"></a>
### Task 3: Подтвердить поведение при изменении требований

**Files:** `src/kernel/planning/preparation.mjs`, `src/kernel/planning/requirements.mjs`, `src/kernel/planning/sources.mjs`, `src/application/core.mjs`. Тесты в `tests/e2e/core-app.test.mjs`, `tests/e2e/core-planning.test.mjs`, `tests/e2e/core-planning-openspec.test.mjs`.

**Interfaces:** Добавить `deltaCoverage(delta, plan, observations) → CoreResult` с привязкой к ID правила, дельте, действующей редакции и проверкам каждого сценария. Возвращать причины по ID сценария.

- [ ] **Проверка [R03](../reviews/2026-12-15-planstage-core.md#r03) · §3, 9.** Тест «Удаление без проверки отсутствия». Для `REMOVED` передать `absenceCheck:'C-missing'` при `checks:['C']`. Проверить `assert.equal(structure.status,'BLOCKED')`. Повторить с отсутствующим результатом, устаревшей проверкой и подтверждённым отсутствием. Добавить сохранение сценариев при MOVED и RENAMED.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs tests/e2e/core-planning-openspec.test.mjs`. До исправления проверяется только заполненность ссылки, а удаление и закрытие доступны без результата.
- [ ] Разрешать ссылки в модели, учитывать переход потребителей, включать обязательную проверку удаления в итоговый набор. До признания удаления действующим требовать доказательство. Разделить подготовку изменений этапа и подтверждение результата в источнике. Для внешнего источника без ID сохранять явную карту. Проверить ADDED и MODIFIED на трёх редакциях во всех четырёх источниках.
- [ ] Повторить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs tests/e2e/core-planning-openspec.test.mjs`. Все тесты проходят. Штатный OpenSpec проверяет копию по `docs/core-planning.ru.md`. При неизвестном результате закрытие не разрешается.

<a id="task-04"></a>
### Task 4: Сделать обязательства независимыми от ошибок выбора CHECK

**Files:** `src/kernel/decision/obligations.mjs`, `src/kernel/checks.mjs`, `src/kernel/project.mjs`, `src/kernel/planning/preparation.mjs`, `src/application/core.mjs`, `src/kernel/decision/acceptance.mjs`. Тесты в `tests/e2e/core-checks.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-planning.test.mjs`.

**Interfaces:** Ввести `checkObligations({policy,plan,selection,coverage}) → CoreResult & {required:string[]}`. Ошибка выбора сохраняет исходный статус, причины и известные обязательства. Обязательные типизированные условия схемы хранить отдельно от документов.

- [ ] **Проверка [R04](../reviews/2026-12-15-planstage-core.md#r04) · §4, 9, 10.** Тест «Ошибка выбора не закрывает план». Использовать пример R04, `adaptive` с неполным анализом, `strict` без анализа и enterprise с `documents.checks:'text'`. Для каждого проверить `assert.notEqual(close.status,'READY')`, отсутствие протокола и неизменность статуса. Включить обычный explicit без обязательств.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. До исправления verify сообщает CHECK_CONFLICT или COVERAGE_UNKNOWN, но закрытие успешно.
- [ ] Объединить явные, проектные, схемные и выявленные требования. Проверять структуру до активации. При ошибке выбора запретить зачёт независимо от длины `keys`. Для strict требовать достаточную полноту анализа и подтверждённую применимость его входов. Для adaptive при неполноте допускать только доказанно полную безопасную выборку. Учитывать лишь разрешённые исключения для конкретного известного условия.
- [ ] Повторить `npm run build && node --test tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. Все тесты проходят. Итог одинаков в оценке, приёмке, просмотре и применении закрытия. Режим простого локального списка сохранён.

<a id="task-05"></a>
### Task 5: Связать результат с кодом и областью проверки

**Files:** `src/kernel/checks.mjs`, `src/kernel/project.mjs`, `src/kernel/types.ts`, `src/application/core.mjs`. Тесты в `tests/e2e/core-checks.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-installed.test.mjs`.

**Interfaces:** Расширить запрос проверки полями `mode` и `focus`. `checkInputs(ctx, check) → {complete:boolean, files:string[], digest?:string, missing:string[]}`. В публичной записи поддержать focused, affected, stage, full, final. Режим plan и предварительный просмотр всегда без запуска.

- [ ] **Проверка [R05](../reviews/2026-12-15-planstage-core.md#r05) · §9.** Тест «Изменённый timer.js». После успешной проверки изменить связанный файл и транзитивный импорт. Проверить `assert.equal(calls,2)` после одного изменения и повтора, `assert.equal(outcome.mode,'focused')` и отсутствие зачёта неполной выборки как final. В отдельной пробе изменить только прогресс.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-installed.test.mjs`. До исправления возвращаются reused=true и final, счётчик остаётся равен 1.
- [ ] Объединить область единицы и предков, файлы и версию обработчика, данные восьми анализаторов, зависимости, параметры среды, платформу, политику, критерии, версии инструментов и выборку. Для неизвестных существенных входов не выдавать переносимый ключ. Доверенный исполнитель может явно обосновать отсутствие файловых входов. Проверять TTL, точную сборку, свежесть, отзыв, журнал и полноту исполнения до повторного зачёта. Включить семь направлений `verifyImplementation` в решение, если это требует политика.
- [ ] Повторить `npm run build && node --test tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-installed.test.mjs`. Все тесты проходят. Изменение лишь флажка сохраняет применимый результат, изменение входа требует запуска. Отдельно проверены все 16 типов из `checkTypes`, режимы, отсутствие зависимостей анализатора и конфликт ресурсов.

<a id="task-06"></a>
### Task 6: Вычислять обязательное ревью по типу и предмету

**Files:** `src/kernel/decision/review.mjs`, `src/kernel/decision/acceptance.mjs`, `src/application/core.mjs`, `src/kernel/lifecycle.mjs`, `src/kernel/types.ts`. Тесты в `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Определить `requiredReviews(ctx, action) → {groups, subjects, reasons}` и `reviewChange(before, after, policy, facts) → CoreResult`. Для записи решения добавить `subject:{kind,id}, type, remarks, supersedes`. Сохранить совместимость старых полей `unit` и `decision`.

- [ ] **Проверка [R06](../reviews/2026-12-15-planstage-core.md#r06) · §7, 10.** Тест «Обязательный голос». Единственное необязательное правило не удовлетворяет обязательному ревью. Для правила активации без решения проверить `assert.equal(activate.status,'BLOCKED')` либо UNKNOWN при недоступном источнике. После локального одобрения архитектуры проверить `assert.equal(begin.status,'READY')`. При изменении FR-02 сохранить независимое FR-01, пересмотреть ST-02 и CHECK-03.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. До исправления фиктивный набор правил позволяет закрытие, а реальный локальный голос теряет тип.
- [ ] Вычислять группы после фильтрации и проверять их выполнимость для действия. На create и activate учитывать именно согласования активации. Записывать историю, время, автора, ревизии, источники и ответы рецензента для семи предметов и шести типов. Подключить `reviewImpact` к revise. В impact объединять старые и новые связи, в manual сохранять основание и минимум. Не закрывать замечание за автора.
- [ ] Повторить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. Покрыты порядок голосов, альтернативные группы, самоодобрение, псевдонимы, замещение, отзыв и неполный внешний граф.

<a id="task-07"></a>
### Task 7: Повторно проверить обязательные результаты при приёмке

**Files:** `src/kernel/decision/execution.mjs`, `src/kernel/decision/obligations.mjs`, `src/kernel/decision/acceptance.mjs`, `src/kernel/decision/common.mjs`. Тесты в `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Добавить `resultObligations(ctx, unit?) → CoreResult & {results:object[]}`. Переиспользовать проверку размера и условий зависимости без требований к ещё не начатой работе или повторному резервированию.

- [ ] **Проверка [R07](../reviews/2026-12-15-planstage-core.md#r07) · §5, 10.** Тест «Флажок при жёстком пределе». С лимитом 1 и 100 добавленными строками отметить задачу в Markdown. Ожидать `assert.equal(close.status,'BLOCKED')` с SIZE_LIMIT. При неизвестной разбивке общего файла ожидать UNKNOWN. Проверить задачу внутри этапа и отменённую поставку предшественника.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. До исправления после ручной отметки просмотр закрытия готов.
- [ ] Вычислять обязательные результаты по листьям и применимым ограничениям предков. Независимо проверять hard, warn, off и custom для задачи и этапа. Сохранить объяснение измерения с парой снимков и исключёнными путями. Развести завершённость работы и подтверждённую долю без двойного подсчёта.
- [ ] Повторить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. Пустая группа не подтверждает результат, предупреждение не становится отказом, допустимая ручная отметка работает.

<a id="task-08"></a>
### Task 8: Применять обязательные события ко всем путям перехода

**Files:** `src/application/core.mjs`, `src/kernel/lifecycle.mjs`, `src/kernel/extensions.mjs`, `src/kernel/store.mjs`. Тесты в `tests/e2e/core-checks.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-storage.test.mjs`.

**Interfaces:** Добавить `transitionEvents(before, after, request, history) → {before:string[],after:string[]}` и ключ события из проекта, операции, предмета, поколения, события и модуля. Использовать текущий `dispatch(event, context, preview)`.

- [ ] **Проверка [R08](../reviews/2026-12-15-planstage-core.md#r08) · §10, 14.** Тест «Равные пути создания и исполнения». Поочерёдно отказать в beforeCreate и beforeStage. Проверить create и propose→activate, begin и прямой finish, follow-up, повторный запуск и групповой переход. Для всех путей `assert.notEqual(result.status,'READY')` при отказе обязательного предшественника.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-storage.test.mjs`. До исправления после отказа альтернативный путь фиксирует результат без повторного вызова правила.
- [ ] Определять события по переходу. Запускать beforeCreate до первой записи плана, включая черновик. Проверять наличие подтверждённого предшественника при активации ранее созданного черновика. До первого защищаемого эффекта проверять обязательные предшественники. Для фактически состоявшегося старта не вызывать обработчик второй раз. Отдельно учитывать ошибки после операции, порядок зависимостей и частичный исход. Применить правила к каждому из 13 событий.
- [ ] Повторить `npm run build && node --test tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-storage.test.mjs`. Все тесты проходят. Просмотр не вызывает обработчик, перезапуск не дублирует эффект, ошибка обязательного последующего действия остаётся в журнале до сверки.

<a id="task-09"></a>
### Task 9: Проверить работоспособность кандидата до переключения

**Files:** `src/kernel/legacy/parity.mjs`, `src/kernel/legacy/inventory.mjs`, `src/kernel/legacy/index.mjs`, `src/kernel/legacy/journal.mjs`, `src/kernel/project.mjs`, `src/kernel/lifecycle.mjs`. Тесты в `tests/e2e/core-legacy.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Ввести `compareAdmissions({inventory, candidate, subjects, legacy, core}) → Promise<CoreResult & {differences:object[]}>`. Передать из прикладного слоя две функции чтения и допуска для изолированного корня. Не импортировать прикладной слой из ядра совместимости.

- [ ] **Проверка [R09](../reviews/2026-12-15-planstage-core.md#r09) · §15.** Тест «Перенос доступен новому клиенту». На v2 с неизвестным ключом core.yaml проверить `assert.equal(preview.status,'BLOCKED')` и доступность исходного клиента. Расширить тест draftsOnly публичными preview/apply для activate, revise, claim и finish даже при положительном `legacyAdmission`.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-legacy.test.mjs tests/e2e/core-app.test.mjs`. До исправления получаются READY при сверке недоступного проекта и active у перенесённого черновика.
- [ ] Переиспользовать разбор конфигурации приложения при описи. До изменения привязок прочитать кандидата новым клиентом с действительной политикой. Проверить известные разрешения и отказы прежнего клиента по владельцу, другому субъекту и действию. Сохранять draftsOnly, verifying и Blocked как постусловия перехода. Разделить успешную конвертацию и право начать работу. Недоказанную эквивалентность показывать отдельно без разрешения переключения.
- [ ] Повторить `npm run build && node --test tests/e2e/core-legacy.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. После успешного переключения повторное чтение и эффективные решения совпадают с проверенным кандидатом, при отказе прежний источник остаётся доступен.

<a id="task-10"></a>
### Task 10: Сохранить отмену переноса реестра при запоздалом повторе

**Files:** `src/kernel/legacy/registry.mjs`, `src/application/transfer.ts`, `src/core/registry.ts`, `tests/helpers/registry.mjs`. Тесты в `tests/e2e/core-legacy-registry.test.mjs`, `tests/e2e/core-legacy.test.mjs`, `tests/e2e/composition-17.test.mjs`.

**Interfaces:** Расширить `createRegistryReturn(options).preview()` отпечатком участников, версий, привязок и направления. Для начала требовать `forward({digest})` или `rollback({digest})`, при повторе искать зафиксированный исход по первоначальному ID. Сохранить совместимость команд 0.15.0 через адаптер.

- [ ] **Проверка [R10](../reviews/2026-12-15-planstage-core.md#r10) · §15.** Тест «Отмена до freeze окончательна». В сценарии `pair()` потерять первый ответ drain, выполнить rollback и создать новый клиент с тем же ID. Проверить `assert.equal(source.state.phase,'active')`, неизменность обеих привязок и отсутствие новой записи на цели. Повторить с конкурирующим forward и прерыванием отмены.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-legacy-registry.test.mjs tests/e2e/core-legacy.test.mjs tests/e2e/composition-17.test.mjs`. До исправления повтор снова замораживает источник и активирует цель.
- [ ] До снятия drain условно зафиксировать терминальное решение по исходному ID и составу участников у общего доверенного источника. Проверять решение при каждом продолжении, запретить старт при невозможности подтвердить состояние. Обрабатывать частичную отмену идемпотентно. После первого freeze разрешать только продолжение прямого переноса и отдельный обратный перенос в пустой совместимый реестр. Сохранить защиту от новой работы.
- [ ] Повторить `npm run build && node --test tests/e2e/core-legacy-registry.test.mjs tests/e2e/core-legacy.test.mjs tests/e2e/composition-17.test.mjs`. Все тесты проходят. Два клона и прежний клиент видят общий исход. Потеря ответа после drain, freeze, import, activate и первой привязки не удваивает запись.

<a id="task-11"></a>
### Task 11: Объединить подтверждения и повтор операций

**Files:** `src/kernel/operations.mjs`, `src/kernel/store.mjs`, `src/kernel/legacy/journal.mjs`, `src/kernel/legacy/index.mjs`, `src/kernel/planning/requirements.mjs`, `src/kernel/planning/updates.mjs`, `src/application/core.mjs`, `src/kernel/types.ts`. Тесты в `tests/e2e/core-storage.test.mjs`, `tests/e2e/core-legacy.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-planning.test.mjs`.

**Interfaces:** Добавить `reserveOperation({project,operationId,fingerprint,kind,scope}) → Promise<CoreResult>` и `lookupOperation(project,operationId)`. Единственный ключ — пара проекта и ID. Отпечаток включает субъекта и доверителя, действие, предмет, поколение, цель, аргументы и основание подтверждения. Подтверждение передаёт `operationId,digest,expiresAt`. Время назначает доверенная сторона.

- [ ] **Проверка [R11](../reviews/2026-12-15-planstage-core.md#r11) · §2, 3.1, 12, 13, 15.** Тест «Один ID на проект». Занять ID миграцией и использовать его для create. Проверить `assert.equal(second.reasons[0].code,'OPERATION_CONFLICT')`. Проверить точный повтор после новой работы, истечение срока до первой записи, отзыв во время ожидания sync, перезапуск после неизвестного исхода и конкуренцию двух копий.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-storage.test.mjs tests/e2e/core-legacy.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. До исправления два разных действия с тем же ID успешны, у просмотра нет срока.
- [ ] Под общей блокировкой регистрировать намерение до эффекта, включить в протокол миграцию, действия инструментов и внешние шаги. Для общего действия требовать условного резервирования на сервере либо эквивалентного поиска у исполнителя. Отделить read-only lookup от повторного исполнения. Проверять время только при новой записи, сохранённый результат отдавать после проверки доступа. Хранить совместимые старые записи и план восстановления без повторного запуска эффекта.
- [ ] Повторить `npm run build && node --test tests/e2e/core-storage.test.mjs tests/e2e/core-legacy.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. Все тесты проходят. Смена содержимого или субъекта исключает второй эффект. Потеря ответа и истечение срока не мешают прочитать уже подтверждённый результат. Повторить группы задач 1–3 и 10.

<a id="task-12"></a>
### Task 12: Сохранить текст и смысл при записи и смене раскладки

**Files:** `src/kernel/document.mjs`, `src/kernel/layout.mjs`, `src/kernel/hash.mjs`, `src/application/core.mjs`, `src/kernel/store.mjs`. Тесты в `tests/e2e/core-storage.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Добавить `previewLayout(plan, source, target) → {moves,links,anchors,assets,conflicts}` и `parseRendered(files, id) → {plan,revisions}` поверх общего разбора. Для ручного импорта добавить `inspectImport({path})` с предлагаемыми ID и подтверждаемым соответствием.

- [ ] **Проверка [R12](../reviews/2026-12-15-planstage-core.md#r12) · §1, 2.** Тест «Полный круг документа». Проверить `assert.equal(reread.intent,original.intent)` на CRLF, BOM каждой части, общем массиве сценариев, комментариях под units и history. Пройти file→directory→file с изображением, якорем и ручным текстом. Владелец начинает сразу после записи. Отдельно проверить импорт без ID, неоднозначное соответствие и двойной владелец пути.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-storage.test.mjs tests/e2e/core-app.test.mjs`. До исправления теряется комментарий, возможны STALE_OWNER и файл, который собственный загрузчик не читает.
- [ ] Сохранять диапазоны и менять только затронутые значения YAML. Устранить генерацию неразрешённых псевдонимов. Разделить канонизацию текста, множеств и упорядоченных списков от байтовой защиты. Строить карту файлов, связей, якорей и вложений до записи с проверкой принадлежности и старых и новых путей. Перечитать результат в памяти, сравнить ID и редакции, только потом связывать владельца. Неоднозначный импорт остаётся доступен для просмотра.
- [ ] Повторить `npm run build && node --test tests/e2e/core-storage.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. При вынужденном прерывании после каждой записи повтор или возврат сохраняет обе версии конкурирующей правки. После исправлений повторить все пробы P0.

## II. Сквозные операции

<a id="task-13"></a>
### Task 13: Довести подготовку решения до сквозного процесса

**Files:** `src/kernel/planning/authoring.mjs`, `src/kernel/planning/preparation.mjs`, `src/kernel/planning/index.mjs`, `src/application/core.mjs`, `src/kernel/types.ts`. Тесты в `tests/e2e/core-planning.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Расширить `read({action:'explore',query})` полями `rules,decisions,alternatives,questions`; `continue` возвращает `nextNodes`. `preview({action:'revise',id,change,reason})` возвращает `impact` для документов, зависимостей, CHECK и решений из задачи 6.

- [ ] **Проверка [R13](../reviews/2026-12-15-planstage-core.md#r13) · §4.** Тест «Исследование до инициализации». Найти существующее правило при отсутствии планов. Проверить `assert.equal(nextNodes[0].id,'design')` на spec-driven с готовыми proposal и requirements. Проверить отсутствие записи, обязательного предка, условный пропуск, шаблон и подтверждение дизайна для superpowers.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-planning.test.mjs tests/e2e/core-app.test.mjs`. До исправления исследование возвращает только каталог планов, последствия корректировки не перечислены.
- [ ] Собрать существующие правила и решения через зарегистрированные источники. Для quick, guided, spec-driven, superpowers и custom разрешить шаблоны, роли, зависимости и критерии узлов. Привязать согласование к входам узла, обосновывать пропуск и показывать следующий доступный узел. При другой цели предложить новый связанный план. Покрыть четыре схемы, пять встроенных типов и наследование.
- [ ] Повторить `npm run build && node --test tests/e2e/core-planning.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. Предложения и корректировки показывают альтернативы, границы и дельты. Исследование не создаёт файлы.

<a id="task-14"></a>
### Task 14: Нормализовать режимы владения и назначения

**Files:** `src/kernel/decision/authority.mjs`, `src/kernel/decision/reservation.mjs`, `src/kernel/decision/registry.mjs`, `src/kernel/project.mjs`, `src/application/core.mjs`. Тесты в `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Добавить `resolveCoordination(policy) → {mode,assignment,identity,registry,exclusivity,delegation,limit,permissions}`. Использовать один результат при начальном владении, передаче и выдаче прав. Сохранять исходные настройки для отображения и отпечатка.

- [ ] **Проверка [R14](../reviews/2026-12-15-planstage-core.md#r14) · §6.** Тест «Готовый и настраиваемый режимы эквивалентны». Для custom с assignment single-owner и штатного single-owner на каждой схеме проверить `assert.equal(next.next.id,'ST-01')` без claim. Проверить другого пользователя, одноимённого субъекта другого сервера и делегацию прошлого поколения.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. До исправления автор custom получает OWNER_REQUIRED.
- [ ] Применять эффективные настройки во всех ветвях, включая закрепление локальной личности и проверку полномочий после ожидания. Покрыть none, single-owner, self, planned, coordinator, custom, пять источников личности, none/advisory/stage/task/files, четыре варианта реестра и делегирование none/agents/team/explicit. Для каждого значения добавить разрешённый и запрещённый случай, исключить противоречивые сочетания. Подтверждение человека привязать к точному просмотру.
- [ ] Повторить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. В двух worktree и двух клонах для последнего слота или пересечения путей ровно один победитель при обязательной исключительности.

<a id="task-15"></a>
### Task 15: Сохранить происхождение работ и привязок поставки

**Files:** `src/kernel/lifecycle.mjs`, `src/kernel/decision/links.mjs`, `src/kernel/decision/delivery.mjs`, `src/kernel/decision/clients.mjs`, `src/kernel/decision/git.mjs`, `src/application/core.mjs`, `src/kernel/types.ts`. Тесты в `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Расширить `revise.change` полем `transform:{kind,from,to,mapping}` для convert, split, merge. Добавить `read({action:'candidates',id,unit})` и `preview({action:'link',id,unit,source,externalId,target})`. Результат связывать с устойчивым ключом, областью и историей замены.

- [ ] **Проверка [R15](../reviews/2026-12-15-planstage-core.md#r15) · §5, 5.1, 8.** Тест «Разделение и выбор поставки». После split сохранить старый ключ и явно перечислить новые. При двух совпадениях ожидать `assert.equal(result.status,'UNKNOWN')` и `assert.equal(result.candidates.length,2)`. Выбор из кандидатов сам по себе не подтверждает поставку. Проверить отдельные результаты общего MR, порядок серии и отмену части.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. До исправления отсутствуют преобразование с явной картой и пользовательское сохранение связи.
- [ ] Показывать влияние на проверки, решения и зависимости до записи. Сохранять историю источников и правила покрытия для plan, stage, group, incremental, manual. Связать обнаружение по ID, сообщению, ветке, MR/PR, трекеру и CI с адаптерами девяти источников. Вести поиск и подтверждение раздельно. После squash, rebase и слияния в эпик проверять конечный состав, полноту ответов, отмену и требуемые задания. Запрашивать точный новый SHA только по явной политике, получать его автоматически.
- [ ] Повторить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. Пустая группа и цикл с общей поставкой отклоняются. Несвязанный коммит не требует изменения документа. Отмена результата, неустановленная сохранность или пропавший источник закрывают допуск.

<a id="task-16"></a>
### Task 16: Хранить основания приёмки и независимые состояния

**Files:** `src/kernel/decision/basis.mjs`, `src/kernel/decision/acceptance.mjs`, `src/kernel/lifecycle.mjs`, `src/application/core.mjs`, `src/kernel/types.ts`. Тесты в `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-planning.test.mjs`.

**Interfaces:** `buildBasis(ctx, decision) → {conditions,approvals,exceptions,deliveries,workspace}` с неизменяемыми ссылками на выбранные доказательства. `status.axes` возвращает по каждому направлению `state,applicable,known,source,observedAt`. `read({action:'receipt',id,generation})` возвращает историческое основание отдельно от текущей оценки.

- [ ] **Проверка [R16](../reviews/2026-12-15-planstage-core.md#r16) · §8, 10, 13.** Тест «Прежняя приёмка и новый поставщик». Закрыть по build/5, сменить поколение на build/6. Проверить `assert.equal(receipt.basis.workspace[0].generation,1)`. Повторить с истёкшим исключением, отзывом доказательства, открытием следующего поколения, отменой, архивом и конфликтом восстановления.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. До исправления историческое основание потребителя не извлекается из протокола.
- [ ] Фиксировать только зачтённые решения, область, срок, полномочия, ответственного, последующие действия и связь с проверенным изменением. Вынести детали в версионированное дополнение с контрольной суммой, не менять прежние протоколы. Поддержать раздельные состояния из §10 и признаки implemented, verified, reviewed, delivered, accepted, released, deployed. Учитывать частичную приёмку, семь режимов, пять видов исключений, возврат, восстановление и актуальную отмену. Подключать выбранное хранилище через доверенный интерфейс.
- [ ] Повторить `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`. Все тесты проходят. Проверка истории, целостности и разрешения зависимости различается. Отзыв блокирует, недоступность даёт UNKNOWN, старые байты не изменены.

<a id="task-17"></a>
### Task 17: Проверить межпроектные циклы и управляемое обновление

**Files:** `src/kernel/planning/workspace.mjs`, `src/kernel/planning/updates.mjs`, `src/application/core.mjs`, `src/kernel/types.ts`. Тесты в `tests/e2e/core-planning.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** Расширить `evaluateWorkspace({projects,links,subject,evidence,...})` обязательными связями закрытия из состава плана. `api.tools({tool:'workspace',mode,...})` предоставляет inspect, preview, apply, recover поверх `createWorkspaceUpdates` и задачи 11.

- [ ] **Проверка [R17](../reviews/2026-12-15-planstage-core.md#r17) · §13.** Тест «Цикл через собственное закрытие». При T→closed(A), где A содержит обязательную T, ожидать `assert.ok(reasons.some(r=>r.code==='WORKSPACE_CYCLE'))`. Проверить цикл через второй проект и разрешённую опубликованную версию контракта при открытом плане поставщика.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-planning.test.mjs tests/e2e/core-app.test.mjs`. До исправления собственный цикл выглядит как недоступность данных.
- [ ] Различать ожидание закрытия и контрактного результата. Добавить неявные рёбра только для обязательных результатов, пересечь ограничения всех участников и возвращать разрешённый путь цикла. Провести централизованную, распределённую и смешанную раскладки через manual, observe и managed. Записывать ID шагов, проверять прямое продвижение и сверять уже выполненные изменения при восстановлении.
- [ ] Повторить `npm run build && node --test tests/e2e/core-planning.test.mjs tests/e2e/core-app.test.mjs`. Все тесты проходят. Отказ одного проекта не меняет другой задним числом. Повтор продолжает только незавершённое, закрытые поля не возвращаются.

<a id="task-18"></a>
### Task 18: Дать клиентам одно решение по конкретному действию

**Files:** `src/application/core-actions.mjs`, `src/application/core.mjs`, `src/kernel/project.mjs`, `src/kernel/types.ts`, `src/cli/core.mjs`, `bin/planstage.mjs`. Тесты в `tests/e2e/core-app.test.mjs`, `tests/e2e/core-ui.test.mjs`, `tests/e2e/core-installed.test.mjs`.

**Interfaces:** Определить `evaluateAction(ctx, request) → Promise<CoreResult>` и `catalog.operations[]` с `id,kind,inputs,capabilities,available,reasons,nextActions`. Каталог перечисляет чтение, переходы, диагностику, инструменты и восстановление. Поддержать `read({action:'evaluate',operation,unit,id,params})`.

- [ ] **Проверка [R18](../reviews/2026-12-15-planstage-core.md#r18) · §11, 12, 15.** Тест «Оценка равна просмотру». Для одинаковых аргументов finish родителя P с дочерней C проверить `assert.equal(evaluation.status,preview.status)` и CHILDREN_PENDING. Повторить для activate, restore, reopen, resume, retire. Запретить begin при разрешённом status в observe и legacyAdmission. Убедиться, что next и context не предлагают начало.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs tests/e2e/core-installed.test.mjs`. До исправления оценка и контекст дают READY для недоступного перехода.
- [ ] Вызывать наблюдение и проверку прежних ограничений для фактического действия и предмета. Объединить чистую проверку перехода, приоритета причин, прав и доступности инструмента. Публиковать решения отдельно для начала, продолжения и завершения. Вернуть редакции, возможности, срок, объяснение и безопасное следующее действие. Применение повторяет проверку с актуальными данными. Не запускать обработчики при чтении.
- [ ] Повторить `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs tests/e2e/core-installed.test.mjs`. Все тесты проходят. Сопоставить каталог с типами и командами, включая добавляемые в задачах 19–22. CLI выдаёт один JSON и корректные коды 0/1/2.

<a id="task-19"></a>
### Task 19: Связать агентский контекст, навыки и Desktop с ядром

**Files:** `src/kernel/context.mjs`, `src/kernel/clients.mjs`, `skills/planstage/SKILL.md`, `src/agents/install.ts`, `src/application/core-desktop.mjs`, `src/cli/ui.mjs`, `bin/planstage.mjs`. Тесты в `tests/e2e/core-clients.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-ui.test.mjs`, `tests/e2e/codex-access.test.mjs`, `tests/e2e/planning-access.test.mjs`.

**Interfaces:** Добавить `desktopCapabilities(ctx, adapter) → {open,discuss,execute,plan}` с причиной и способом продолжения для каждой возможности. Экспорт навыков возвращает `mappings,conflicts,files`. Указывать фактические пропуски в `context.omitted`.

- [ ] **Проверка [R19](../reviews/2026-12-15-planstage-core.md#r19) · §11, 11.1.** Тест «Владелец ST-01 во всех клиентах». Доверенный имитатор сравнивает права API, CLI, навыка и Desktop. Для владельца `assert.equal(decision.coordination.claimRequired,false)`, для другого исполнителя отказ. Отдельно проверить notLoaded, canPlan=false, повтор после перезапуска, отозванный просмотр и изменённый прежний навык.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-clients.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs tests/e2e/codex-access.test.mjs tests/e2e/planning-access.test.mjs`. До исправления у v5 только общий desktop=false, отсутствует полная карта перехода.
- [ ] Сопоставить прежние plan, planning, implement, review, revise, complete, verify-change с единым навыком. Сохранить отдельную привязанную подготовку. Проверить восемь клиентских целей и пять режимов контекста с границами, ссылками и доступными попытками. Для Desktop переиспользовать добровольное подключение и текущую проверку прав. Разрешённые действия сверять через задачу 18. Сохранить раздельные одобрения дизайна и текста, независимую проверку, сверку неизвестного исхода и ручной путь. Не включать системное планирование.
- [ ] Повторить `npm run build && node --test tests/e2e/core-clients.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs tests/e2e/codex-access.test.mjs tests/e2e/planning-access.test.mjs`. Все тесты проходят без отправок. Старые проекты и конструктор продолжают работать, доступность не симулируется успешной установкой файла.

<a id="task-20"></a>
### Task 20: Довести 13 разделов и 9 представлений до пользовательских сценариев

**Files:** `ui/core.js`, `ui/core.html`, `ui/core.css`, `src/cli/ui.mjs`, `src/application/core-actions.mjs`. Тесты в `tests/e2e/core-ui.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** Использовать `catalog.operations`, `status.axes`, решения по каждому действию, `receipt.basis` и `revise.impact`. Добавить чтение `compare` с полями `id,baseRevision,targetRevision` и ответом `added,changed,removed`. Клиент отображает решение ядра.

- [ ] **Проверка [R20](../reviews/2026-12-15-planstage-core.md#r20) · §12.** Тест «Права и сравнение после перезапуска». На экранах 1360×910 и 375×754 отличить свои, чужие, свободные и заблокированные единицы. Для P с дочерней C проверить `assert.equal(await finish.isDisabled(),true)` и видимую причину. После нового сеанса проверить снятый узел относительно согласованной версии и комментарий рецензента.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-ui.test.mjs tests/browser/core.test.mjs`. До исправления кнопка finish использует допуск begin, сравнение забывает базу после перезапуска.
- [ ] Использовать общие ID, фильтры, снимки, источники и историю. Добавить выбор базовой редакции, настройку допустимых схем, процессов и шаблонов, связи результатов, замечания и ответы, приёмку с исключениями, рабочее пространство, диагностику и восстановление. Показывать отсутствие полномочий с альтернативой. Развести пустое состояние, неполное чтение и ошибку. Для всех недоступных действий исключить запись. Не переносить настройку внешних прав в браузер.
- [ ] Повторить `npm run build && node --test tests/e2e/core-ui.test.mjs tests/browser/core.test.mjs`. Все тесты проходят при доступном Playwright и Chrome. Проверить клавиатурный эквивалент переноса карточки, русский и английский языки, отказ источника и просроченный сеанс. Сверить операции UI с каталогом.

<a id="task-21"></a>
### Task 21: Подключить типизированные расширения к реальным операциям

**Files:** `src/kernel/extension-types.ts`, `src/kernel/extensions.mjs`, `src/kernel/project.mjs`, `src/kernel/types.ts`, `src/application/core.mjs`, `src/index.ts`, `package.json`. Тесты в `tests/e2e/core-installed.test.mjs`, `tests/e2e/core-checks.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-ui.test.mjs`.

**Interfaces:** Экспортировать `ExtensionByKind`, `ExtensionOptions` и `createExtensions(options?:ExtensionOptions)`. В связке `kind` с интерфейсом каждого вида потребовать явные версии, зависимости, настройки, возможности и разрешения. Добавить типы в файлы поставки.

- [ ] **Проверка [R21](../reviews/2026-12-15-planstage-core.md#r21) · §14.** Тест «Строгий потребитель расширений». Компилировать непустые modules, hooks, required без skipLibCheck и с отрицательной проверкой неверного вида. Для каждого из 18 видов провести действие через предметный API и проверить `assert.equal(invocations,1)`. Обновить версию независимого report в новом экземпляре.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-installed.test.mjs tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs`. До исправления валидный потребитель получает TS2322, а обновление независимого модуля делает список недоступным.
- [ ] Связать декларативную настройку с переданным реестром доверенного кода. Разрешать модули для конкретного действия по зависимостям. Выделить обязательные связи политики и явную процедуру изменения доверенной конфигурации без автоматического ослабления. Для list, inspect, validate, enable, disable показывать затронутые правила, перепроверять зависимости и журналировать изменение. Оставить недоверенный модуль неисполняемым.
- [ ] Повторить `npm run build && node --test tests/e2e/core-installed.test.mjs tests/e2e/core-checks.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs`. Все тесты проходят из установленного архива. Для каждого вида отдельно проверен отказ при несовместимой версии. Без обязательного модуля затронутое действие запрещено, независимое чтение работает.

<a id="task-22"></a>
### Task 22: Завершить диагностику совместимости и проверку исходных ограничений

**Files:** `src/kernel/legacy/inventory.mjs`, `src/kernel/legacy/model.mjs`, `src/kernel/legacy/parity.mjs`, `src/application/update.ts`, `src/cli/core.mjs`, `src/application/core-actions.mjs`, `docs/core-migration.ru.md`. Тесты в `tests/e2e/core-legacy.test.mjs`, `tests/e2e/core-legacy-registry.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-ui.test.mjs`.

**Interfaces:** Добавить `read({action:'doctor'}) → CoreResult & {inventory,issues,pending,nextActions}` и `planstage core doctor --json`. Переиспользовать `managedBlock(text) → {from,to,bytes}` при проверке управляемого фрагмента и обновлении.

- [ ] **Проверка [R22](../reviews/2026-12-15-planstage-core.md#r22) · §15.** Тест «Авторский заголовок перед блоком». Установить strict поверх AGENTS.md с заголовком команды. Для исходного блока ожидать `assert.equal(inspect.status,'READY')`, для изменённого отказ. Сравнить пользователей, разрешения, проверенное слияние, поставку и протоколы до и после v2–v4, включая режим владельца v4.
- [ ] Выполнить `npm run build && node --test tests/e2e/core-legacy.test.mjs tests/e2e/core-legacy-registry.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs`. До исправления неизменённый блок вызывает INSTALLATION_CHANGED, doctor отсутствует в каталоге.
- [ ] Сравнивать именно байты блока, но резервировать весь файл. Описать совместимость смешанного каталога, зарегистрированного и локального v2, неизвестной схемы, форматов реестра и старых протоколов 1/2. Связать исходные commit, mr, pr, manual и исключение серии enterprise с эквивалентными правилами. Закрыть переход при недоказанном соответствии. Показать безопасные способы восстановления. Не генерировать новые положительные протоколы за старые планы.
- [ ] Повторить `npm run build && node --test tests/e2e/core-legacy.test.mjs tests/e2e/core-legacy-registry.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-ui.test.mjs`. Все тесты проходят. На двух клонах прервать запись и возврат на каждой границе, повторить прежним клиентом. Новая работа блокирует автоматический возврат без потери данных.

## III. Приёмка

<a id="task-23"></a>
### Task 23: Проверить переход и измерить стоимость работы на установленной сборке

**Files:** `package.json`, `package-lock.json`, `README.md`, `README.ru.md`, `CHANGELOG.md`, `examples/`, `integrations/`, `tests/bench/core.mjs`, `tests/e2e/core-installed.test.mjs`, `tests/e2e/public-upgrade.test.mjs`, `tests/e2e/standalone.test.mjs`, `docs/core-qualification.ru.md`.

**Interfaces:** Для каждого сценария фиксировать версию архива, SHA-256, ОС, Node.js, политику, клиента, ожидаемое и фактическое решение, число действий до старта, обязательные ручные переносы и ошибки допуска. Измеритель принимает корень установленного пакета и число повторов.

- [ ] **Проверка [R23](../reviews/2026-12-15-planstage-core.md#r23) · §1–15.** В отдельном каталоге установить сохранённые пакеты 0.15.0 и 0.16.0-alpha.1. До оптимизаций повторить `node tests/bench/core.mjs "$PACKAGE_ROOT" 20` для каждого. Зафиксировать первый запуск, медиану и p95 запуска CLI, каталога, выбора и контекста при 0/2 и 1000/50, объём чтения и внешние вызовы. Сопоставить результаты с исходными 9/23 мс малого каталога. До оптимизации отдельно согласовать числовые пределы, если они нужны для допуска выпуска.
- [ ] Проверить состав установленного архива из задачи 21 с непустыми расширениями, новыми модулями и типами. Убедиться, что проверка выявляет намеренно отсутствующий файл в одноразовой копии. Воспроизвести оба локальных сценария из [отчёта](../../core-qualification.ru.md). Проверить `assert.equal(falseAllows+falseDenials,0)` на известных входах и отсутствие ручного обновления SHA.
- [ ] По измерениям устранить подтверждённые повторные чтения и лишнюю инициализацию на малом каталоге. Проверить холодный и повторный запрос. Кеш представлений не заменяет повторную сверку прав и доказательств. При отсутствии воспроизводимого замедления записать разброс и условия.
- [ ] Для следующей локальной предварительной сборки синхронизировать версию, закрепления и CHANGELOG по правилам проекта. Не перезаписывать alpha.1 и исторические архивы. В чистой копии выполнить `npm ci --ignore-scripts`. Подключить 12 проверенных архивов по [регламенту](../../migration.md) и выполнить `PLANSTAGE_ACCEPT_UPGRADE=1 npm test`, затем `npm pack --dry-run --json`. Требуются успешная сборка, ноль ошибок и отсутствие пропущенных обязательных переходов.
- [ ] Создать архив через `npm pack --json --pack-destination "$ARTIFACT_DIR"` в новом каталоге и сверить `files`, `integrity`, SHA-256 и установку вне исходного дерева. Запустить `node --test tests/browser/core.test.mjs` с Playwright и Chrome. Выполнить `PLANSTAGE_OPENSPEC_CLI="$OPENSPEC_CLI" node --test tests/e2e/core-planning*.test.mjs` с проверенной изолированной версией 2.4.1. Проверить в выводе фактический запуск внешнего CLI. Зафиксировать ограничения и различия результатов.
- [ ] На изолированной копии Vinteo с доступным доверенным адаптером сравнить прежний и новый допуск владельца и другого участника, слияние, отмену, недоступность CI, постороннее продвижение ветки и повтор после сбоя. До записи опись и просмотр обязательны. Возврат проверить прежним клиентом в обеих копиях. Не менять рабочую копию потребителя. При отсутствии адаптера или подтверждения изоляции оставить испытание открытым с указанием конкретного препятствия.

<a id="task-24"></a>
### Task 24: Подтвердить возможности внешних клиентов и принять решение о выпуске

**Files:** Создать `docs/core-external-qualification.ru.md`, обновить `docs/core-qualification.ru.md`, `docs/core-decisions.ru.md`, `docs/core-clients.ru.md`, `docs/core-migration.ru.md`. Повторно использовать сценарии `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-legacy.test.mjs`, `tests/e2e/core-planning.test.mjs` и `tests/browser/core.test.mjs`.

**Interfaces:** Таблица результатов содержит систему, версию клиента и пакета, способ идентификации, профиль, сценарий, контрольный отказ, полученное решение, ссылку на очищенные доказательства и ограничение. Для каждой строки различать «локально», «имитация», «проверено на сервисе» и «не проведено».

- [ ] **Проверка [R24](../reviews/2026-12-15-planstage-core.md#r24) · §5–15.** Сверить таблицу с [матрицей](../specs/2026-12-15-planstage-core/migration.md#qualification). Сначала отметить неподтверждённые строки. У каждой должен быть назван владелец источника или способ предоставить клиент. Независимые локальные проверки выполнять даже при недоступности сервиса.
- [ ] На разрешённых тестовых проектах GitLab и GitHub проверить по отдельности владельца, делегата, согласование, общую и раздельную поставки, серию, squash, rebase, эпик и CI на требуемом входе. Добавить отказ при неполном списке заданий, отмене, новой редакции и потере связи. Зафиксировать отсутствие ручной замены SHA. Для действий с внешними последствиями использовать только отдельно согласованный объём.
- [ ] С реальным общим реестром, источником требований и хранилищем проверить конкуренцию двух копий, потерю ответа между условной записью и чтением, отзыв и повтор, версии артефактов и многошаговый возврат. Для одной операции проверить ровно один внешний эффект и одинаковый исход в обоих клиентах. Имитацию и реальные результаты записать раздельно.
- [ ] Для каждого доступного ИИ-клиента отдельно проверить обнаружение инструкции и исполнение безопасного чтения. В Desktop сверить возможности, привязку, просмотр ST-01, отзыв и восстановление. Не посылать реальные поручения без отдельного поручения на этот сценарий. Сохранить `canPlan:false` у неподтверждённой системной функции. Уточнить границы поддержки недоступных клиентов.
- [ ] Сопоставить с результатами задачи 23. Повторить `git diff --check` и сверку состава архива. Рекомендовать очередной рубеж только при отсутствии необъяснимых различий полномочий, потерь данных и ложных решений во всех заявляемых сценариях. Условие, для которого требуется реальный запуск, остаётся открытым до такого запуска. Перечислить непроверенные возможности и конкретные препятствия. Сам выпуск, публикация и перенос потребителей в эту задачу не входят.

## Самопроверка перед завершением

Для каждой строки [матрицы ревью](../reviews/2026-12-15-planstage-core.md) указать проверку, изменённый участок, исход и ограничение. Отдельно повторить все отказы R01–R12 на установленном пакете. Проверить положительные варианты на тех же входах после восстановления полномочий или выполнения условия. Успех низкоуровневого теста не закрывает сквозную проверку. Сохранить исходные материалы ревью и результаты alpha.1 для сравнения.
