# PlanStage Core · план устранения расхождений с архитектурой

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Устранить 21 группу локальных расхождений C01–C21 и повторить квалификацию на одном архиве без внешних действий.

**Architecture:** Ядро выбирает типизированный предмет, его действующие зависимости и основания решения. Приложение получает проверяемый снимок, связывает просмотр с применением и хранит исход операции. Клиенты показывают решение ядра, а старые форматы и подключаемые службы сохраняют свои границы.

**Tech Stack:** Node.js >=22.12.0, ESM, TypeScript, node:test, YAML, Markdown, Git, Playwright и Chrome, локальный OpenSpec 2.4.1.

**Spec:** [Архитектура и шесть приложений](../specs/2026-12-15-planstage-core-design.md) · [Воспроизведения C01–C21](../reviews/2026-12-16-planstage-core-post-readiness.md) · [15 критериев готовности](../specs/2026-12-15-planstage-core/migration.md#qualification).

## Global Constraints

- Начать с `git status --short --branch`, сохранить индекс и чужие изменения. Исходная проверенная сборка `0.16.0-alpha.2` имеет SHA-256 `f9e4b8e3a1cd1ddd3ecc9377a26e85ce22209f65032e61294f23828c216d9a3a`. Контрольные случаи брать из одноимённого пункта ревью. Каждый тест создаёт свой временный проект, при необходимости `git init`. В чистой копии выполнить `npm ci --ignore-scripts --offline`. Не править `dist`.
- Сохранить план 5, конфигурацию 3, контракт ответа 1 и чтение v2–v4. Прежний клиент для возврата — 0.15.0. Предлагаемые ниже внутренние сигнатуры и имена новых полей можно уточнять при реализации с сохранением проверяемой семантики. Публичные изменения проводить через `src/kernel/types.ts`, `src/index.ts`, `src/application/core-actions.mjs`, `src/cli/core.mjs`, `bin/planstage.mjs` и `ui/core.js` с проверкой на установленном пакете.
- `READY/BLOCKED/UNKNOWN` соответствуют кодам допуска CLI 0/1/2. Доказанный запрет преобладает при сохранении неизвестных оснований. Сверять область, реальный корень, права, редакции, SHA-256 байтов и отсутствующие пути до записи. Сохранять ручной текст, историю, ограничение времени просмотра и повтор по `(projectId,operationId)`. Чтение и просмотр не совершают эффектов.
- Сначала P0 (1–10), затем P1 (11–18), P2 (19–21) и общая проверка (22). Для каждой задачи нужны отдельная реализация и независимое ревью до перехода к следующей. Рецензент воспроизводит исходный случай, проверяет соседний допустимый сценарий и отсутствие лишнего эффекта. Записать в задаче проверенные команды, замечания, исправления и вывод повторного ревью. При расхождении повторить цикл.
- В каждой задаче команда после теста запускается дважды. До правки требуется падение указанного утверждения. Для пунктов с несколькими примерами каждый пример проходит отдельный цикл «тест → воспроизведение → исправление → повтор». После правки нужны успешная сборка, ноль ошибок и пропусков в выбранных тестах. Для браузера подключить локальный `PLANSTAGE_PLAYWRIGHT`, для OpenSpec — `PLANSTAGE_OPENSPEC_CLI`. Не засчитывать пропущенный тест.
- Только локальные проекты и имитаторы. Не обращаться к внешним системам, рабочим каталогам потребителей и реальным агентам. Не запускать отправки, не менять версию, не создавать коммиты и не публиковать. Внешние пункты прежнего плана остаются открытыми.

## Review Focus

- Отзыв между просмотром и записью затрагивает G и D, соседняя B сохраняет собственный допуск (1).
- Изменение критерия после `finish` и повторно зелёный тест после правки кода не возвращают старое одобрение (2–3).
- Совпадающие данные старой операции от наблюдателя не разрешают новую. Точный повтор завершённой операции сохраняет исход (5).
- Две сессии изменяют цель до просмотра либо во время наблюдения. Редактор сохраняет ввод, контекст не смешивает две редакции (6, 14).
- Обязательный этап после снятия последнего ребёнка, вложенное слияние и пересечение файлов видны всем потребителям дерева (8, 19).

---

### Task 1. Предмет межпроектного решения · §§3.1, 10, 13 · P0 · C01

**Files:** `src/kernel/planning/workspace.mjs`, `src/kernel/planning/sync.mjs`, `src/kernel/decision/obligations.mjs`, `src/application/core.mjs`, `tests/e2e/core-planning-sync.test.mjs`, `tests/e2e/core-decision-app.test.mjs`.

**Interfaces:** В `workspace.mjs` добавить `workspaceSubjects(plan,request): Array<{project,plan,kind,id}>`. Использовать `resolveAcceptanceSubject(plan,request)`. Для `sync` передавать ID требования из дельты.

- [x] «Отзыв и частичный предмет» — повторить пять строк C01. При отзыве у A проверить `assert.equal(group.status,'BLOCKED')`. Для связи D, B и A соответственно `assert.deepEqual(values,[30,60,30])` после попытки синхронизации.
- [x] «Отзыв после просмотра» — `assert.notEqual(apply.status,'READY')`, `assert.equal(votes.length,0)` и исходные байты. Повторить с недоступным обязательным источником и смешанным отказом.
- [x] Воспроизвести [C01](../reviews/2026-12-16-planstage-core-post-readiness.md#c01) командой `npm run build && node --test tests/e2e/core-planning-sync.test.mjs tests/e2e/core-decision-app.test.mjs`.
- [x] Собрать план, саму D, связанные единицы и предков, для G — действующих потомков. Для целого включить обязательные требования и работы. Сравнивать ключи с видом предмета, объединять основания без дублей.
- [x] В `attachWorkspace` вычислять снимок один раз на чтение. В решении, просмотре и перед записью использовать один отбор, хранить выбранные версии в основании и отпечатке.
- [x] Повторить команду и получить независимое ревью. Проверить одинаковые ID разных видов, отсутствие требования закрыть открытый SDK при достаточной публикации и сохранение B01.

**Проверка и независимое ревью.** Команда выше прошла на 84/84. Рецензент воспроизвёл запись после отзыва во время syncGrant. Добавили сверку непосредственно перед эффектом. Повторная проба подтвердила сохранность файла, отсутствие вызова источника и независимость B. Замечаний не осталось.

### Task 2. Редакция значимых входов и готовность этапа · §§2–4 · P0 · C02

**Files:** `src/kernel/planning/preparation.mjs`, `src/kernel/planning/coverage.mjs`, `src/kernel/planning/sync.mjs`, `src/kernel/lifecycle.mjs`, `tests/e2e/core-planning-authoring.test.mjs`, `tests/e2e/core-planning-sync.test.mjs`.

**Interfaces:** В `preparation.mjs` добавить `planningInputs(plan,role,ids): object`. Его результат используют `deltaRevision(delta,plan,policy)` и `planningStatus({plan,policy,facts})`. В `sync.mjs` сохранить `syncEligibility(ctx,delta,action)`.

- [x] «Правка T меняет узел и D» — для примеров C02 проверить `assert.notEqual(after.revision,before.revision)`, `assert.equal(node.approved,false)`, отказ старого свидетельства и прежние 30. Для флажка и несвязанной B требовать равенство редакций.
- [x] «Этап после исправления ребёнка» — после изменения критерия `assert.notEqual(stage.progress,'done')`, `assert.equal(value,30)`. Повторно завершить T и S, подтвердить новую D, ожидать 60.
- [x] Воспроизвести [C02](../reviews/2026-12-16-planstage-core-post-readiness.md#c02) командой `npm run build && node --test tests/e2e/core-planning-authoring.test.mjs tests/e2e/core-planning-sync.test.mjs`.
- [x] Собрать по ролям смысловые поля задач, дельт, CHECK, документов и транзитивных зависимостей. Канонизировать множества, сохранить значимый порядок, исключить отметки прогресса. Использовать ту же редакцию при проверке покрытия.
- [x] В `advance` пересчитать завершённость затронутых предков. Перед синхронизацией перепроверить актуальную редакцию и завершённость указанных работ, в том числе при старом сохранённом `S done`.
- [x] Повторить команду и получить независимое ревью. Снять и добавить связь после согласования. Проверить сохранность исторического решения.

**Проверка и независимое ревью.** Команда выше прошла на 67/67, смежные проверки 184/184. Ревью выявило изменение T и D во время проверки разрешения. Добавили проверку до первого эффекта и перед шагами. Все четыре повторные пробы прошли. Прежние подтверждения с изменившимися отпечатками требуют обновления. При отсутствии отпечатка файлов в незавершённой старой операции потребуется сверка.

### Task 3. Ревью и приёмка конкретной реализации · §§2, 7, 10 · P0 · C03

**Files:** `src/kernel/project.mjs`, `src/kernel/decision/review.mjs`, `src/kernel/decision/acceptance.mjs`, `src/kernel/decision/basis.mjs`, `tests/e2e/core-decision-app.test.mjs`, `tests/e2e/core-checks.test.mjs`.

**Interfaces:** В `project.mjs` добавить `resultRevision(ctx,subject): string | undefined`. В `review.mjs` использовать результат в `localApproval(ctx,input)` и `verifyRecord(record,rule,input,out,subject)` для голосов об исполнении.

- [x] «Зелёный повтор без нового голоса» — отдельно для ручной приёмки и ревью кода из C03 после v1 → v2 и `verify` проверить `assert.notEqual(complete.status,'READY')`, после нового голоса `assert.equal(complete.status,'READY')`.
- [x] Воспроизвести [C03](../reviews/2026-12-16-planstage-core-post-readiness.md#c03) командой `npm run build && node --test tests/e2e/core-decision-app.test.mjs tests/e2e/core-checks.test.mjs`.
- [x] Считать отпечаток по проверяемому составу результата, значимым файлам и входам выбранной области. Исключить ID запуска, дату, флажки и файлы независимой области. При неизвестном обязательном входе не подтверждать применимость.
- [x] Сохранять основание в новом голосе и протоколе. Сопоставлять при повторном использовании, включая старые записи без обязательной привязки. Применить правила `full/impact/manual` к объединению прежнего и нового влияния.
- [x] Повторить команду и получить независимое ревью. Повторить проверку без изменения байтов. Сохранить применимое согласование замысла.

**Проверка и независимое ревью.** 75/75 по команде выше. Ревью выявило пропуск смешанной цепочки B → X → T и минимальной области всего плана. Расширили обход. Повторное ревью принято, 18 тестов и 8 проб. Независимая работа не отменяет решение.

### Task 4. Артефакты, выпуск и развёртывание · §§8, 10 · P0 · C04

**Files:** `src/kernel/decision/delivery.mjs`, `src/kernel/decision/clients.mjs`, `src/kernel/decision/acceptance.mjs`, `src/kernel/decision/axes.mjs`, `src/kernel/decision/basis.mjs`, `src/application/core-extension-results.mjs`, `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-decision-app.test.mjs`, `tests/e2e/core-extension-results.test.mjs`.

**Interfaces:** В `decision/clients.mjs` выделить `evidenceStatus(ctx,condition,record): CoreResult` для выбранного объекта, выпуска и развёртывания. Вызвать из проверки поставки, условий и осей.

- [x] «Сумма выбранного объекта» — журнал совпал, недоступен, расходится. `assert.deepEqual(statuses,['READY','UNKNOWN','BLOCKED'])` через прямой ввод и адаптер.
- [x] «Версия и среда» — `assert.notEqual(bare.status,'READY')` при двух голых статусах. Для подтверждённых версии и среды проверить `assert.equal(saved.environment,'staging')` и совпадение версии с выбранным выпуском.
- [x] Воспроизвести [C04](../reviews/2026-12-16-planstage-core-post-readiness.md#c04) командой `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-decision-app.test.mjs tests/e2e/core-extension-results.test.mjs`.
- [x] Сверять содержание журнала по SHA-256, происхождение, предмет, срок и отзыв каждого выбранного объекта по цели. Применить те же требования к ответам расширений.
- [x] Для выпуска требовать проверяемую версию, для развёртывания также конкретную среду. Сохранять эти поля и источник в основании. Не выводить один факт из другого.
- [x] Повторить команду и получить независимое ревью. Сменить среду или версию после просмотра, исключить запись протокола.

**Проверка и независимое ревью.** 162/162 по команде выше. После ревью неизвестные часы исключают зачёт, просрочка и недоступность сохраняют обе причины и запрет. Повторно принято после 12 тестов и 40 проверок времени и доступности.

### Task 5. Одноразовое подтверждение владельца · §6 · P0 · C05

**Files:** `src/kernel/decision/authority.mjs`, `src/kernel/decision/decide.mjs`, `src/application/core.mjs`, `src/kernel/operations.mjs`, `src/kernel/types.ts`, `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-decision-app.test.mjs`, `tests/e2e/core-storage.test.mjs`.

**Interfaces:** В `authority.mjs` добавить `ownerChallenge(request): {operationId:string,preview:string}`. Вход формирует приложение по неизменяемому предмету просмотра. Доверенный клиент предоставляет `confirmOwner(challenge): Promise<CoreResult>` и сверку исхода по ID.

- [x] «Подтверждена другая операция» — воспроизвести C05. `assert.notEqual(begin.status,'READY')` и `assert.notEqual(finish.status,'READY')`. Для актуального подтверждения и точного повтора после перезапуска `assert.equal(effects,1)`.
- [x] Воспроизвести [C05](../reviews/2026-12-16-planstage-core-post-readiness.md#c05) командой `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-decision-app.test.mjs tests/e2e/core-storage.test.mjs`.
- [x] Связать ID, инициатора, владельца, действие, предмет, поколение, редакцию, политику, параметры и состав эффекта. Вычислять отпечаток без самого подтверждения. До согласия выдавать лишь данные просмотра без допуска к записи.
- [x] Сопоставить подтверждение с запросом приложения, проверить срок и отзыв. Подтверждать расходование одним условным шагом при применении. После потери ответа сверять исход, при отсутствии достоверного результата возвращать `UNKNOWN`.
- [x] Повторить команду и получить независимое ревью. Проверить другой предмет, повтор после обрыва, отсутствие расходования при просмотре и прежний путь установленного человека.

**Проверка и независимое ревью.** После замечаний о поздней смене субъекта и потере подтверждённого отказа включили сверку непосредственно до записи и сохранили отказ при восстановлении. Команда выше с добавлением core-planning-sync прошла 179/179, на архиве 16/16. Повторное ревью принято после 18 тестов и 10 проб на имитаторах.

### Task 6. Конкурирующие правки редактора · §§2, 12 · P0 · C06

**Files:** `ui/core.js`, `src/application/core.mjs`, `src/application/core-actions.mjs`, `tests/e2e/core-parity.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** В `ui/core.js` добавить `revisionRequest(form,change): {action:'revise',id,expectedRevision,change,reason}`. Использовать `revisions.files` на момент заполнения формы.

- [x] «Меняю только название» — повторить C06. `assert.equal(preview.reasons[0].code,'STALE_REVISION')`, `assert.equal(saved.goal,'90')`, введённое название осталось в форме. Повторить с правкой после просмотра.
- [x] Воспроизвести [C06](../reviews/2026-12-16-planstage-core-post-readiness.md#c06) командой `npm run build && node --test tests/e2e/core-parity.test.mjs tests/browser/core.test.mjs`.
- [x] Зафиксировать исходную редакцию во всех формах `revise`, передавать её до просмотра. Не заменять на редакцию фонового обновления.
- [x] При конфликте показать различие, сохранить несохранённый ввод и предложить явное повторное сравнение с новой основой. Запретить применение старого просмотра.
- [x] Повторить команду и получить независимое ревью. Проверить мышь, клавиатуру и успешный просмотр на свежей основе без возврата старой цели.

**Проверка и независимое ревью.** Команда выше прошла 51/51 после повтора из-за зависания Chrome. Исправили потерю ввода при повреждении, исчезновении или дублировании плана после просмотра. Повторное ревью принято, 14 целевых проверок и 3 независимые пробы в Chrome.

### Task 7. Ссылки между частями и целостность Markdown · §§1–3 · P0 · C07

**Files:** `src/kernel/layout.mjs`, `src/kernel/document.mjs`, `src/kernel/hash.mjs`, `src/kernel/planning/sources.mjs`, `src/kernel/planning/requirements.mjs`, `tests/e2e/core-document.test.mjs`, `tests/e2e/core-planning.test.mjs`.

**Interfaces:** В `layout.mjs` ввести `linkTarget(entries,from,href): {role:string,anchor?:string} | undefined`. В `sources.mjs` добавить `validateMarkdownChange(before,after,delta): void` до формирования записи.

- [x] «Адресат ссылки» — `assert.notEqual(tasks.intent,design.intent)`, после `begin` и перехода каталог → файл → каталог `assert.match(goal,/\(tasks\.md\)/)`. Сохранить равенство замысла при смене раскладки без смены адресата.
- [x] «Якорь соседа исчезает» — для входа C07 `assert.equal(preview.status,'BLOCKED')`, `assert.deepEqual(after,before)` и нет незавершённой операции.
- [x] Воспроизвести [C07](../reviews/2026-12-16-planstage-core-post-readiness.md#c07) командой `npm run build && node --test tests/e2e/core-document.test.mjs tests/e2e/core-planning.test.mjs`.
- [x] В канонической модели сохранять роль и якорь, физический адрес получать из карты раскладки при выводе. Для нестандартных частей и документа без однозначного якоря остановить непредставимый перенос до записи.
- [x] На копии итогового Markdown повторно разрешить изменённый участок и все соседние якоря, сравнить нетронутые байты. Проверить совокупность дельт одного файла до первого эффекта.
- [x] Повторить команду и получить независимое ревью. Пройти BOM, CRLF, ссылки с якорем и без, блоки кода и две дельты в одном файле.

**Проверка и независимое ревью.** 54/54 по команде выше. Два раунда ревью охватили неоднозначные якоря, примеры кода, новые соседние правила, URL, скобки и процент. При невозможности сохранить адресата перенос блокируется. Последняя проверка 6 тестов и 4 пробы, замечаний нет.

### Task 8. Действующее дерево работ · §§5, 5.1, 6, 10 · P0 · C08

**Files:** `src/kernel/decision/common.mjs`, `src/kernel/decision/obligations.mjs`, `src/kernel/decision/delivery.mjs`, `src/kernel/decision/reservation.mjs`, `src/kernel/lifecycle.mjs`, `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-decision-app.test.mjs`.

**Interfaces:** В `common.mjs` согласовать `leaves(plan,unit): CorePlan['units']` и `descendants(plan,unit)` через `activeTree(plan): Map<string,string[]>` без снятых узлов. Историю хранить отдельно.

- [x] «Снят последний потомок» — `assert.deepEqual(required.sort(),['S','T'])` и незавершённый S препятствует закрытию. Пустая группа не становится результатом.
- [x] «Вложенное предварительное слияние» — при A+B из C08 `assert.ok(codes.includes('DELIVERY_CYCLE'))` даже с положительным фактом. «Резерв S» — `assert.equal(claimB.status,'BLOCKED')` для другого исполнителя.
- [x] Воспроизвести [C08](../reviews/2026-12-16-planstage-core-post-readiness.md#c08) командой `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-decision-app.test.mjs`.
- [x] Использовать активное дерево в обязательствах, расчёте завершения и покрытии поставки. Не требовать отдельного флажка родителя с завершёнными обязательными листьями.
- [x] Спроецировать зависимости активных потомков на группы поставок до активации, после изменения и при итоговой оценке. Отвергать внутреннее требование предварительной поставки.
- [x] В `paths(plan,item,out)` объединить пути действующих потомков при файловом резерве. При неизвестной обязательной области запретить старт. Повторно проверить пересечение при условной записи.
- [x] Повторить команду и получить независимое ревью. Разделить A и B на разные поставки, разрешить непересекающийся резерв. Сверить контрольные случаи `sequential/parallel`.

**Проверка и независимое ревью.** 137/137 по команде выше и 14/14 проверок C02. Исправили учёт оставшегося необязательного потомка, последовательный порядок после правки и новые связи со снятыми работами. Повторно принято после 19 тестов и проб на четырёх проектах.

### Task 9. Полнота анализа и надёжность CHECK · §9 · P0 · C09

**Files:** `src/kernel/checks.mjs`, `src/kernel/project.mjs`, `src/application/core.mjs`, `src/kernel/decision/acceptance.mjs`, `tests/e2e/core-checks.test.mjs`, `tests/e2e/core-decision-app.test.mjs`.

**Interfaces:** В `checks.mjs` сохранить `planChecks(input)` и `checkInputs(input,check)`. Расширить `verifyImplementation(findings,expected?): CoreResult` проверяемым предметом, редакцией результата и набором требуемых свидетельств.

- [x] «Строгий срок» — переставить TTL 1 и 3600000, `assert.equal(selected.ttl,1)`. С управляемыми часами исключить повтор при возрасте 1 мс.
- [x] «Потребитель через paths» — с TypeScript 6.0.3 `assert.equal(consumer.required,true)` при однозначном импорте. При неразрешимом входе `assert.equal(analysis.complete,false)`. «Удалённый файл» — подтверждённое Git удаление имеет собственный ключ, ошибка чтения даёт `UNKNOWN`.
- [x] «Семь отметок схемы» — `assert.notEqual(complete.status,'READY')` для C09. Добавить проверку поведения для удаления и сохранения поведения при переименовании.
- [x] Воспроизвести [C09](../reviews/2026-12-16-planstage-core-post-readiness.md#c09) командой `npm run build && node --test tests/e2e/core-checks.test.mjs tests/e2e/core-decision-app.test.mjs`.
- [x] Применять минимум заданных сроков и объединение строгих условий. Проверить TTL при выборе, повторе и перед закрытием.
- [x] В `imports(root,files)` учитывать конфигурацию проекта и разрешение модулей TypeScript. При неполном графе не объявлять полный охват. Включить конфигурацию в ключ. Для удаления хранить путь, базовую редакцию и признак отсутствия.
- [x] Различать структурное и поведенческое свидетельства. Проверять происхождение, предмет, основание, место, серьёзность, пропуски и рекомендацию, объяснение `NOT_APPLICABLE`. Не принимать `NOT_VERIFIED` как подтверждение.
- [x] Повторить команду и получить независимое ревью. Проверить все типы, режимы и анализаторы на достаточном и неполном входе. Убедиться, что `mode:plan` ничего не запускает.

**Проверка и независимое ревью.** 120/120 по команде выше и 189/189 смежных. Два раунда ревью. Исправили динамический импорт, смену состава потребителей и истечение срока CHECK и выводов о поведении во время подготовки. Повторно принято, последнее сравнение 6/6.

### Task 10. Согласованность протокола и исключений · §10 · P0 · C10

**Files:** `src/kernel/decision/acceptance.mjs`, `src/kernel/decision/basis.mjs`, `src/kernel/planning/workspace.mjs`, `src/application/core-actions.mjs`, `tests/e2e/core-decision.test.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-planning.test.mjs`.

**Interfaces:** В `basis.mjs` добавить `basisMatches(receipt,plan,policy): boolean`. Вызывать из `verifyClosure` после проверки формата. В `exception(input,out,condition)` проверять ответственного и применимость к условию.

- [x] «Иная область и стратегия» — для обоих вариантов C10 `assert.equal(result.status,'BLOCKED')`, подлинный локальный пример `READY`. При обязательном независимом свидетельстве проверить отсутствие ответа, отзыв и расхождение файлов.
- [x] «Отсрочка» — без ответственного `assert.notEqual(complete.status,'READY')`, с проверяемым ответственным и продолжением `assert.equal(saved.responsible,'alice')`.
- [x] Воспроизвести [C10](../reviews/2026-12-16-planstage-core-post-readiness.md#c10) командой `npm run build && node --test tests/e2e/core-decision.test.mjs tests/e2e/core-app.test.mjs tests/e2e/core-planning.test.mjs`.
- [x] Проверить внутреннее соответствие области, стратегии, политики, обязательных условий и выбранных объектов. Различать отсутствие поля в историческом формате и неполную новую запись. Не дописывать историю.
- [x] Проверять применимость исключения по предмету, сроку, полномочиям и продолжению. В сверке независимого подтверждения сопоставлять отпечаток просмотра, исход, цели и суммы фактических изменений.
- [x] Повторить команду и получить независимое ревью. Проверить потребителя закрытого плана, повторное открытие и неизменность старых байтов.

**Проверка и независимое ревью.** 185/185 по команде выше. В двух раундах устранили восемь замечаний по полноте голосов, обязательных CHECK, выпуску, поставкам, сроку исключений, привязке результата и редакций. Повторно принято после 27 проверок и 4 независимых проб. На отдельном итоговом снимке группы P0 прошли 478/478 без пропусков.

### Task 11. Устойчивое имя OpenSpec · §3 · P1 · C11

**Files:** `src/kernel/planning/sources.mjs`, `src/kernel/planning/requirements.mjs`, `tests/qualification/services.mjs`, `tests/e2e/core-planning-openspec.test.mjs`, `tests/e2e/core-planning-sync.test.mjs`.

**Interfaces:** В `sources.mjs` добавить `resolveRuleName(source,rule,history): {area:string,name:string,previous:Array<{area:string,name:string}>}`, общий для поиска, чтения и сверки.

- [x] «RENAMED → перезапуск → MOVED» — без ручной правки `source.names` проверить `assert.equal(active.operation,'RENAMED')`, `assert.equal(found.id,'R')`, `assert.equal(read.current.name,'Timer')`, `assert.equal(repeated.synchronized,true)`.
- [x] Воспроизвести [C11](../reviews/2026-12-16-planstage-core-post-readiness.md#c11) командой `npm run build && node --test tests/e2e/core-planning-openspec.test.mjs tests/e2e/core-planning-sync.test.mjs`.
- [x] Разобрать пары исходного и нового имени активных изменений. При подтверждённом внешнем исходе хранить версионированное соответствие ID, имён и областей с привязкой к источнику. Останавливать неоднозначность и занятую цель.
- [x] Убрать ручную подмену карты из контрольного случая. Проверить с локальным OpenSpec 2.4.1 `validate --strict` и `archive --yes` для поддерживаемой формы, при отказе проверять неизменные байты. Имитацию внешнего переименования учитывать отдельно.
- [x] Повторить команду и получить независимое ревью. Проверить повтор после потери ответа и перенос после переименования без создания второго правила.

**Проверка и независимое ревью.** 81/81 по команде выше с OpenSpec 2.4.1. Два раунда ревью. Исправили сохранение карты через sync и complete, неоднозначное имя, связь частей переноса и конфликт двух одновременных переименований. Повторно принято после проверки отказа и двух разных имён.

### Task 12. Достижимость синхронизации и поиск перед созданием · §§3.1, 4 · P1 · C12

**Files:** `src/kernel/planning/preparation.mjs`, `src/application/core.mjs`, `src/application/core-migration.mjs`, `ui/core.js`, `tests/e2e/core-planning-authoring.test.mjs`, `tests/e2e/core-planning-sync.test.mjs`.

**Interfaces:** В `preparation.mjs` выделить `syncCycles(plan,policy): Array<{id:string,path:string[]}>`. В `core.mjs` добавить `relatedPlans(ctx,candidate): Array<{id:string,status:string}>` поверх разрешённого поиска.

- [x] «Замкнутая синхронизация» — `assert.ok(codes.includes('SYNC_UNREACHABLE'))`, в причине D и путь `complete → acceptance → sync → complete`. Проверить проект с единственным недоступным событием в `doctor`.
- [x] «Есть завершённый P» — `assert.deepEqual(preview.related.map(p=>p.id),['P'])` при создании Q с прежней целью. Закрытый для читателя план не виден.
- [x] Воспроизвести [C12](../reviews/2026-12-16-planstage-core-post-readiness.md#c12) командой `npm run build && node --test tests/e2e/core-planning-authoring.test.mjs tests/e2e/core-planning-sync.test.mjs`.
- [x] Учитывать обязательную приёмку и итоговые условия в графе. Диагностировать безусловные противоречия при настройке, зависящие от дельты — до активации и после корректировки.
- [x] Вызывать поиск актуальных и завершённых решений при подготовке предложения и просмотре создания. Показывать совпадения и путь к связанному плану без автоматического изменения цели.
- [x] Повторить команду и получить независимое ревью. Проверить все пять допустимых моментов и возможность осознанно создать независимый Q.

**Проверка и независимое ревью.** 80/80 по команде выше. После замечания о недостижимой обязательной поставке добавили диагностику для обоих моментов. Повторно принято после 11 тестов и пробы ручной поставки. Совпадения не раскрывают закрытые планы.

### Task 13. Сохранение допуска при переходе · §§5.1, 15 · P1 · C13

**Files:** `src/kernel/legacy/model.mjs`, `src/kernel/legacy/parity.mjs`, `src/application/core-migration.mjs`, `src/kernel/decision/delivery.mjs`, `src/kernel/decision/git.mjs`, `tests/e2e/core-legacy.test.mjs`, `tests/e2e/core-legacy-registry.test.mjs`, `tests/e2e/core-decision.test.mjs`.

**Interfaces:** В `delivery.mjs` добавить `deliveryRoute(rule): {stageTarget:string,finalTarget:string,integration:'none'|'git'|'mr'}` по нормализованной политике. В `subjects(plan,actor,inventory,comparisonActor)` выделить контрольный случай неподтверждённой личности.

- [x] «Эпик без финального слияния» — для topic и двух отдельных свидетельств из C13 `assert.equal(result.status,'READY')` без утверждения о финальной интеграции. Для `git/mr` проверить отказ при отсутствии обязательного продвижения и неверном методе.
- [x] «Владелец, другой, без подтверждения» — в просмотре обе стороны сравнения присутствуют для каждого входа, `assert.notEqual(unverified.after,'READY')`. При недоступной проверке `assert.equal(preview.status,'UNKNOWN')`.
- [x] Воспроизвести [C13](../reviews/2026-12-16-planstage-core-post-readiness.md#c13) командой `npm run build && node --test tests/e2e/core-legacy.test.mjs tests/e2e/core-legacy-registry.test.mjs tests/e2e/core-decision.test.mjs`.
- [x] Проверять поставку каждого этапа в его цель, отдельно применять условие финальной интеграции. Сохранить прямую цель, обязательность отдельных объектов, прежние требования CI и обе цели согласования владельца.
- [x] В изолированной копии сравнить прежний и новый клиент на явном отсутствии подтверждения без подстановки текущей личности. Различать установленный запрет и неизвестный ответ. Не считать пару неизвестных равенством.
- [x] Повторить команду и получить независимое ревью. Повторить перенос и возврат 0.15.0 на локальных образцах, включая `verifying`, `Blocked`, `draftsOnly` и разрыв между записями.

**Проверка и независимое ревью.** Команда выше 97/97 после первого возврата. Исправили цель эпика при синхронизации, пустые значения политики, неоднозначность веток и тегов. После уточнения имён 224/224, дополнительно 6 тестов и 2 независимые пробы переноса и возврата. Принято. Полная совместимость последней редакции проверяется вместе с P1.

### Task 14. Согласованный снимок и равенство допуска · §§11–12 · P1 · C14

**Files:** `src/application/core.mjs`, `src/application/core-access.mjs`, `src/kernel/project.mjs`, `src/application/core-desktop.mjs`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-parity.test.mjs`, `tests/e2e/core-clients.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** В `core.mjs` выделить `readDecision(ctx,request,view): Promise<CoreResult>` и `validateReadView(ctx,view): CoreResult` для локального режима, `observe` и `observeMany`.

- [x] «Раздельные права» — запретить только `begin` для local, сопоставить с отдельным `evaluate` для обеих операций. `assert.equal(begin.status,'BLOCKED')` и `assert.equal(button.disabled,true)`. Проверить разрешённый вариант alice.
- [x] «Правка во время observe» — удержать ответ до записи второй сессии. Для `status/context/desktop preview` разрешить только `STALE_REVISION` либо целый новый снимок с `assert.equal(decision.revision,view.revisions.intent)`.
- [x] Воспроизвести [C14](../reviews/2026-12-16-planstage-core-post-readiness.md#c14) командой `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-parity.test.mjs tests/e2e/core-clients.test.mjs tests/browser/core.test.mjs`.
- [x] Пропустить исходное действие через тот же контроль прав, что и при просмотре, включая параметры предмета. Сохранить групповой сбор фактов без общего разрешения на все строки.
- [x] Сверять редакции файлов и настроек после всех ожиданий, перед формированием поручения и перед выдачей ответа. Не объединять результаты разных чтений. При устаревании вернуть `UNKNOWN` с причиной либо перестроить весь снимок.
- [x] Повторить команду и получить независимое ревью. Повторить случай смены настроек и измерить число вызовов провайдера на 50 этапах.

**Проверка и независимое ревью.** 191/191 по команде выше. После замечания о смене входа CHECK чтение возвращает UNKNOWN/STALE_REVISION, свежий снимок объясняет CHECK_NOT_CURRENT. Повторно принято. На 50 этапах число вызовов провайдера сохраняется на уровне B08.

### Task 15. Частичный каталог и диагностика v5 · §§12, 15 · P1 · C15

**Files:** `src/kernel/document.mjs`, `src/application/core.mjs`, `src/application/core-migration.mjs`, `ui/core.js`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-parity.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** В `document.mjs` добавить `inspectCatalog(root,cache,project): {plans:CorePlan[],issues:object[],partial:boolean}`. Для записи оставить строгий `catalog(root,cache,project)`.

- [x] «Исправный и повреждённый» — C15. `assert.equal(list.partial,true)`, исправный план доступен, `assert.ok(issues.some(i=>i.code==='INVALID_CHECKLIST'))`, `assert.notEqual(doctor.status,'READY')`. Проверить кнопку диагностики в Chrome.
- [x] Воспроизвести [C15](../reviews/2026-12-16-planstage-core-post-readiness.md#c15) командой `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-parity.test.mjs tests/browser/core.test.mjs`.
- [x] Разделить опись и строгую проверку набора для изменения. Перед выдачей применить фильтр прав, не включать закрытые имена, текст и пути в причины.
- [x] Подключить опись v5 к `doctor` рядом с прежними форматами. Разрешить вход в диагностику при отказе списка, раздельно показывать пустой список, частичную загрузку и ошибку доступа.
- [x] Повторить команду и получить независимое ревью. Проверить CLI, HTTP и браузер при коллизии ID, закрытом плане и запрете изменять повреждённый документ.

**Проверка и независимое ревью.** 177/177 по команде выше. После замечаний перепроверяются права на каталог и актуальность результатов поиска. Устранён повторный запрос Git. Ревью одобрено, обе исходные пробы и 12 целевых тестов прошли.

### Task 16. Контекст и подтверждение Desktop · §§11, 11.1, 12 · P1 · C16

**Files:** `src/kernel/context.mjs`, `src/kernel/project.mjs`, `src/application/core-desktop.mjs`, `src/application/core.mjs`, `src/application/core-actions.mjs`, `ui/core.js`, `tests/e2e/core-clients.test.mjs`, `tests/e2e/core-parity.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** В `context.mjs` добавить `attemptsFor(ctx,subject): Array<{operationId:string,status:string}>`. В `core-desktop.mjs` определить `desktopConsent(profile,intent,input): CoreResult`, сохранить `desktopCapabilities(profile,adapter)`.

- [x] «Две попытки и предмет» — `assert.deepEqual(attempts.map(x=>x.status),['BLOCKED','READY'])`. Строковый и объектный предметы дают те же замечания. Сокращения перечислены в `omitted`.
- [x] «Текущие права» — для `desktop-current` видны режим и отдельное согласие, `assert.equal(sends,0)` без него, при смене режима, `notLoaded`, занятом связанном чате и неизвестной очереди. Без Desktop доступно копирование точного текста.
- [x] Воспроизвести [C16](../reviews/2026-12-16-planstage-core-post-readiness.md#c16) командой `npm run build && node --test tests/e2e/core-clients.test.mjs tests/e2e/core-parity.test.mjs tests/browser/core.test.mjs`.
- [x] Получать историю разрешённых попыток по ID из журнала, отделять её от действующего результата. Нормализовать предметы по правилам ревью и обозначать пропуски с доступными ссылками.
- [x] Выводить ручной текст без права записи. Включить режим полномочий в просмотр и подтверждение. Сверять профиль, очередь и последний ход при продолжении, редакцию по задаче 14, текст, срок и отзыв.
- [x] Для совместимого имитатора связать `plan` с отдельным подтверждением дизайна и текста, независимым решением и восстановлением по ID. Проверить повтор с одним результатом. При отсутствии возможности показывать точную причину и доступный ручной путь.
- [x] Повторить команду и получить независимое ревью. Оставить системное `canPlan:false`. Любой эффект проверять только на имитаторе. Проверить сохранность семи файлов инструкций для восьми назначений.

**Проверка и независимое ревью.** 121/121 по команде выше. После двух раундов ревью сверяются права, очередь и актуальность согласия в двух процессах. Для незавершённого планирования после перезапуска нужна явная перепривязка `bind-planning`. Просмотр не пишет, завершённое действие повторяется по ID. Принято на имитаторе, 16/16.

### Task 17. Смена версии доверенного расширения · §14 · P1 · C17

**Files:** `src/kernel/extensions.mjs`, `src/kernel/project.mjs`, `src/application/core-extension-results.mjs`, `src/application/core.mjs`, `tests/e2e/core-extension-results.test.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** В `extensions.mjs` добавить `authorityFor(action,subject): {modules:object[],dependencies:string[],digest:string}` на экземпляре реестра. Доверенную политику и обязательные привязки проверять отдельно от версий обработчиков.

- [x] «Отчёт только для archive» — воспроизвести 1 → 2 → 1 из C17. `assert.deepEqual(readStatuses,['READY','READY','READY'])`, непроверенная смена блокирует зависимое действие, подтверждённая — требует пересмотра только его результатов.
- [x] Воспроизвести [C17](../reviews/2026-12-16-planstage-core-post-readiness.md#c17) командой `npm run build && node --test tests/e2e/core-extension-results.test.mjs tests/e2e/core-app.test.mjs`.
- [x] Разделить неизменные ограничения проекта и граф регистраций с версиями. Включить транзитивные зависимости, параметры и разрешения. Проверять обязательность и использование для конкретной операции.
- [x] Предусмотреть явный просмотр и подтверждение перехода старой общей привязки доверенным интегратором с проверкой прежнего значения. Не менять её при чтении, не разрешать изменяемой декларации подменять политику.
- [x] Повторить команду и получить независимое ревью. Отключить обязательный модуль и сменить общую политику. Проверить отказ и отсутствие неявного перехода к локальным правилам.

**Проверка и независимое ревью.** 187/187 по команде выше. После исправления расчёта affected для косвенной зависимости обязательного модуля повторно принято, 3/3 и отдельная проба. Смену подтверждает интегратор с прежним доверенным реестром и новой регистрацией.

**Повторная проверка C09 и C17.** При проверке P1 три теста пытались заменить метод неизменяемого реестра. После воспроизведения каждого отказа тесты сдвигают часы через обёртку и сверяют исходные байты. Команды C09 и C17 прошли 120/120 и 189/189. На повторном независимом ревью 5/5, в том числе отказ на границе срока и допуск за 1 мс до неё.

### Task 18. Подтверждённая отмена, восстановление продукта и архив · §10 · P1 · C18

**Files:** `src/kernel/lifecycle.mjs`, `src/kernel/document.mjs`, `src/kernel/store.mjs`, `src/application/core-actions.mjs`, `src/application/core.mjs`, `src/cli/core.mjs`, `ui/core.js`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-storage.test.mjs`, `tests/e2e/core-parity.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** В `lifecycle.mjs` добавить `reversionDecision(ctx,reference): CoreResult` и `archiveSelection(plans,policy,now): Array<{id:string,from:string,to:string,reasons:object[]}>`. Публичный `rollback` создаёт связанный процесс восстановления продукта с собственными проверками.

- [x] «Ссылка без подтверждения» — `assert.notEqual(revert.status,'READY')` для C18. При проверенной отмене исходная история сохранена. Два повтора согласованного `rollback` дают `assert.equal(recoveryPlans.length,1)`.
- [x] «Архив и конфликт» — для завершённого и отменённого плана проверить фактический перенос, `assert.equal(restored.status,previous.status)`. При занятом пути и изменении дельты в группе `assert.equal(writes,0)` до нового просмотра.
- [x] Воспроизвести [C18](../reviews/2026-12-16-planstage-core-post-readiness.md#c18) командой `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-storage.test.mjs tests/e2e/core-parity.test.mjs tests/browser/core.test.mjs`.
- [x] Отделить регистрацию подтверждённого отзыва от плана восстановления и `recover(mode:rollback)` журнала. Провести новые действия через каталог, клиентов и решения полномочий.
- [x] Вычислять выборку вручную, после завершения, по сроку и выпуску только по явному вызову. Показать по каждому плану пути, общие правила, зависимости и конфликты. Переносить все части с условной записью, сохранять прежний статус и ссылки.
- [x] Восстановить группу после обрыва через журнал. Исключить повторное перемещение и перезапись занятого пути.
- [x] Повторить команду и получить независимое ревью. Проверить восстановление без возобновления работы и отсутствие архивации при чтении.

**Проверка и независимое ревью.** 213/213 по команде выше. После исправления учёта скрытых зависимостей, прав при повторе, привязки к принятой редакции, отката прерванной записи и ссылок группы повторно принято. Рецензент проверил 10/10 тестов и три пробы.

**Взаимодействие после P1.** В новой копии после исправлений C18 и C09 прошли 496/496 без пропусков. Команда после чистой установки и сборки — `node --test --test-concurrency=2 tests/e2e/core-{app,clients,decision-app,document,legacy,legacy-registry,planning-authoring,planning-openspec,planning-sync,storage,parity,ui}.test.mjs`.

### Task 19. Единая сводка состояний · §§5, 8, 10, 12 · P2 · C19

**Files:** `src/kernel/decision/axes.mjs`, `src/kernel/project.mjs`, `src/application/core.mjs`, `ui/core.js`, `tests/e2e/core-app.test.mjs`, `tests/e2e/core-parity.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** В `axes.mjs` выделить `executionCounts(plan): {done:number,total:number}` на основе задачи 8. Сохранить `statusAxes(ctx,delivery)` и отдельную ось исторического статуса плана.

- [x] «Один лист» — для C19 `assert.deepEqual(counts,['1/1','1/1','1/1'])`. Повторить с необязательным и снятым узлами. Долю подтверждённых результатов проверять отдельно.
- [x] «Последнее наблюдение» — `assert.equal(axis.observedAt,sourceTime)` при потере связи, `assert.equal(axis.known,false)`. После ручного голоса проверить `accepted.state` до закрытия, при известном провале и неполноте — `checks.state === 'failed'`.
- [x] Воспроизвести [C19](../reviews/2026-12-16-planstage-core-post-readiness.md#c19) командой `npm run build && node --test tests/e2e/core-app.test.mjs tests/e2e/core-parity.test.mjs tests/browser/core.test.mjs`.
- [x] Передавать счётчики ядра всем представлениям. Разделить возможность проголосовать, действующее решение и факт закрытия.
- [x] Брать время из свидетельства. Показывать доступное прошлое наблюдение с признаком недоступности текущего. Не фиксировать новое наблюдение при простом чтении и не выдавать по старому допуск.
- [x] Повторить команду и получить независимое ревью. Сверить список, карточку, обзор и контекст на одном снимке, включая отзыв после закрытия.

**Проверка и независимое ревью.** 212/212 по команде выше. Исправили актуальность CHECK и ревью, выбор даты кворума и последнее известное состояние поставки. Повторно принято, 10/10 тестов и восемь проб. При отсутствии свидетельства дата неизвестна. Отзыв после закрытия сохраняет исторический протокол.

### Task 20. Сквозной обзор рабочего пространства · §13 · P2 · C20

**Files:** `src/kernel/planning/workspace.mjs`, `src/kernel/planning/updates.mjs`, `src/application/core.mjs`, `ui/core.js`, `tests/qualification/services.mjs`, `tests/e2e/core-planning.test.mjs`, `tests/e2e/core-planning-authoring.test.mjs`, `tests/browser/core.test.mjs`.

**Interfaces:** В `workspace.mjs` добавить `workspaceOverview(snapshot,actor): {projects:object[],scenarios:object[],warnings:object[],total:number}` для `workspace inspect` поверх уже отфильтрованных правами данных.

- [x] «Четыре компонента» — Backend → SDK → Frontend и Desktop. `assert.equal(total,4)` при одном недоступном участнике. Проверить несовместимый вход, отзыв, неизвестное условие и успешный общий CHECK с полной связкой.
- [x] «Ручной режим» — показать дату и источник снимка или явную неизвестность, `assert.equal(clientCalls,0)`. Для `duplicates` требовать предупреждение без блокировки.
- [x] Воспроизвести [C20](../reviews/2026-12-16-planstage-core-post-readiness.md#c20) командой `npm run build && node --test tests/e2e/core-planning.test.mjs tests/e2e/core-planning-authoring.test.mjs tests/browser/core.test.mjs`.
- [x] Для явно заданного сквозного сценария сопоставить проект, цель, поколение, версию, проверенные входы, условия и доказательства всех участников. Включить общий вывод о приёмке, конфликты требований и состояние планов.
- [x] Показать обзор через API, CLI и UI. Изолировать ограниченные сведения до диагностики. В `observe` не менять копию. Сохранить отдельное подтверждение и дочерние ID `managed`.
- [x] Повторить команду и получить независимое ревью. Проверить монорепозиторий, раздельные копии, открытый план поставщика, частичный успех и восстановление без повторного эффекта.

**Проверка и независимое ревью.** 141/141 по команде выше. Исправили повторную проверку прав и привязок рабочих копий, приоритет доказанного запрета при неполных данных. Повторно принято, 20/20 и независимые пробы. Несколько проектов проверены локально и с имитаторами.

### Task 21. Подключаемые источники, проверки и декларации · §14 · P2 · C21

**Files:** `src/kernel/extension-types.ts`, `src/kernel/extensions.mjs`, `src/kernel/project.mjs`, `src/kernel/planning/requirements.mjs`, `src/kernel/checks.mjs`, `src/application/core-extension-results.mjs`, `src/index.ts`, `tests/e2e/core-extension-results.test.mjs`, `tests/e2e/core-installed.test.mjs`, `tests/e2e/core-checks.test.mjs`.

**Interfaces:** В `extension-types.ts` описать типизированные методы источника `read/search/compare/preview/apply/lookup` и проверок `select/run/parse`. В `project.mjs` добавить `resolveDeclarations(root,config): object`. Для эффектов применять существующие контракты клиентов и журнала.

- [x] «Один зарегистрированный поставщик» — на установленном пакете пройти чтение, сравнение, просмотр, запись и сверку потерянного ответа. `assert.equal(writes,1)`. Для проверок `assert.equal(runs,0)` в просмотре и один запуск при исполнении.
- [x] «Шесть каталогов» — загрузить `schemas/workflows/templates/rules/checks/presets` через явные ссылки в `.planstage/`. Для неизвестного ключа, цикла, коллизии, несовместимой версии и выхода из корня `assert.notEqual(validation.status,'READY')` до активации.
- [x] Воспроизвести [C21](../reviews/2026-12-16-planstage-core-post-readiness.md#c21) командой `npm run build && node --test tests/e2e/core-extension-results.test.mjs tests/e2e/core-installed.test.mjs tests/e2e/core-checks.test.mjs`.
- [x] Связать типизированные методы с существующими источниками и доверенными исполнителями, исключить две конкурирующие записи. Проверять вход, ответ, версию, полномочия и применимость результата. Неполную возможность показывать как недоступную.
- [x] Разрешать только декларативные YAML и текстовые шаблоны, проверять зависимости, допустимые ключи и реальные пути. Сохранить встроенные определения. Отразить состав и влияние через управление расширениями.
- [x] Повторить команду и получить независимое ревью. Проверить строгого TypeScript-потребителя, все 18 видов и 13 событий, запрет саморегистрации кода и восстановление обязательного шага.

**Проверка и независимое ревью.** 111/111 по команде выше. Исправили продолжение операции с двумя дельтами после потери ответа и проверку дальнего родителя схемы до активации. Повторно принято, 8/8. Недостоверное подтверждение не даёт выполнить следующую запись.

**Взаимодействие после P2.** В первом прогоне 629/630. Воспроизвели требование фиктивной даты в тесте HTTP. Теперь он сравнивает с API полный ответ с известным и неизвестным временем. Повтор C19 прошёл 213/213. Рецензент подтвердил равенство шести ответов и сохранность файлов. В новой копии после чистой установки и сборки прошли 631/631 без пропусков — `node --test --test-concurrency=2 tests/e2e/core-{app,checks,decision,decision-app,extension-results,installed,planning,planning-authoring,planning-sync,storage,parity,ui}.test.mjs`.

### Сквозное ревью кода перед задачей 22

Три независимых рецензента сверили изменения C01–C21 с 15 разделами архитектуры, отдельно проверили клиентов и хранение. Для 12 замечаний воспроизвели исходные ошибки, проверили исправления и соседние разрешённые случаи. Повторное ревью завершено.

| Приоритет | Что проверили после исправлений |
|---|---|
| P0, 6 замечаний | Срок и полномочия межпроектных свидетельств при `sync`, `complete` и `accept`. Фактические участники записи, включая необязательные элементы. Состав шагов и оснований протокола. Смена среды после обработчика. Истечение CHECK перед изменением файла. Действительность предыдущего ревью в заданном порядке |
| P1, 5 замечаний | Повтор после отзыва доступа к источнику. Изменение и неоднозначность имени OpenSpec при архивировании и продолжении после обрыва. Копирование объявленных входов миграции. Смена профиля, очереди и прав при отправке. Одна личность для чтения и допуска к работе |
| P2, 1 замечание | Доступность открытия чата при отсутствии методов чтения истории |

Для C01, C18 и C16 повторно проверили изменения во время последнего опроса. На имитаторе Desktop в девяти случаях отказа отправок нет, успешное действие с повтором отправлено один раз. Атомарность между независимыми службами не подтверждена. Проверки `ARCH-` находятся в `tests/e2e/core-{app,clients,decision-app,planning-sync}.test.mjs`.

До квалификации на отдельной копии после чистой установки и сборки прошли 823/823 без пропусков. Команда — `node --test --test-concurrency=2 tests/e2e/core-{app,checks,clients,decision,decision-app,extension-results,installed,parity,planning,planning-authoring,planning-openspec,planning-sync,storage,ui}.test.mjs tests/browser/core.test.mjs`. Архивы прежних версий входят в полную проверку задачи 22.

### Task 22. Повторная локальная квалификация · §§1–15

**Files:** `tests/e2e/standalone.test.mjs`, `tests/e2e/core-installed.test.mjs`, `tests/e2e/public-upgrade.test.mjs`, `tests/bench/core-qualification.mjs`, `tests/bench/core-desktop.mjs`, `tests/bench/core.mjs`, `docs/core-qualification.ru.md`, `docs/core-external-qualification.ru.md`.

**Interfaces:** Для каждого из [15 критериев](../specs/2026-12-15-planstage-core/migration.md#qualification) использовать существующий [формат отчёта](../../core-external-qualification.ru.md#q14-cases). Указать SHA-256, ОС, версии инструментов, клиента и политики, вход, ожидаемое и фактическое решение, код причины и число эффектов. Выделить локальные факты и имитации.

- [x] Зафиксировать проверяемую копию, исключить дрейф файлов. В чистом каталоге выполнить `npm ci --ignore-scripts --offline`. Подключить [12 локальных архивов](../../migration.md), локальные Chrome и OpenSpec 2.4.1. Запустить `PLANSTAGE_ACCEPT_UPGRADE=1 npm test`. Получить ноль ошибок, отмен и пропусков обязательных сценариев.
- [x] Сверить `npm pack --dry-run --json` и `npm pack --json --pack-destination "$ARTIFACT_DIR"` в подготовленном пустом каталоге по описи и integrity. Вычислить `shasum -a 256 "$ARCHIVE"`. Сверить `files`, декларации, оба входа, манифесты и закреплённые версии. Проверить отсутствие частных данных и включение новых модулей.
- [x] В отдельном пустом проекте установить `npm install --ignore-scripts --offline --omit=peer "$ARCHIVE"`. Для проверки с анализатором отдельно добавить локальный TypeScript. Использовать [копию установки с тестами](../../core-qualification.ru.md#q14-tests), сверить байты пакета, не пересобирать её. Выполнить `node --test --test-concurrency=2 tests/e2e/core-*.test.mjs` и `node --test tests/browser/core.test.mjs`. Требовать ноль ошибок и пропусков, включая реальные вызовы локального CLI OpenSpec.
- [x] Сверить C01–C21 и B01–B08 с названиями пройденных тестов и проверками отсутствия записи. Для каждой публичной операции сравнить API, CLI и UI на одном снимке, включая режим без источника. Пройти 13 разделов, 9 представлений, оба размера окна и клавиатуру. При недоступной возможности проверить объяснение и разрешённую альтернативу.
- [x] Запустить `node tests/bench/core-qualification.mjs "$PACKAGE_ROOT"` и `PLANSTAGE_ARCHIVE="$ARCHIVE" node tests/bench/core-desktop.mjs "$PACKAGE_ROOT"` на имитаторе. Проверить `assert.equal(falseAllows+falseDenials,0)`, `assert.equal(manualShaEdits,0)`, точный повтор с одним эффектом и конфликт при смене параметров с тем же ID.
- [x] Сопоставить 0.15.0 и новый архив командой `node tests/bench/core.mjs "$PACKAGE_ROOT" 20` для каждой установки. Сверить первый запуск, медиану, p95, прочитанные байты, малый проект, 1000 архивных планов и 50 этапов. Для v5 повторить `node tests/bench/core.mjs "$PACKAGE_ROOT" --observations`, сопоставить вызовы с [B08](../../core-qualification.ru.md#q14-cost). Отдельно описать изменения до согласования новых пределов.
- [x] Провести независимую итоговую сверку изменений и отчёта. Для каждого критерия показать подтверждённую область и оставшиеся ограничения. Сохранить исходные архивы и прежние результаты. При любом ложном допуске, отказе, потере данных или расхождении клиентов открыть соответствующую задачу повторно.

**Проверка и независимое ревью.** Принято без замечаний. На одном архиве прошли 1765/1765 в полном наборе, 848/848 в копии установки и 42/42 в Chrome. Группы пересекаются. Рецензент сверил 464 файла, повторил 10/10 проверок и подтвердил один эффект при повторе. После обновления отчётов повторная упаковка дала побайтово тот же архив. [Результаты и SHA-256](../../core-qualification.ru.md#conformance) · [15 критериев и ограничения](../../core-external-qualification.ru.md#conformance-cases).

### Затраты и повторы

16 декабря 2026 года, примерно 09:03–15:38 МСК. Около 6 ч 35 мин от начала работы. По доступным отметкам на реализацию с промежуточными проверками ушло около 4 ч 47 мин, на независимое ревью — 1 ч 13 мин. Для проверок зафиксировано не менее 2 ч 17 мин, включая локальную квалификацию около 24 мин. Интервалы пересекаются. Отдельного замера простоя нет.

После исходных воспроизведений C01–C21 обязательные команды повторяли на исправленном коде. Было 27 возвратов по итогам ревью задач, ещё два после групповой проверки и три раунда исправлений сквозного ревью. Повторные проверки C07 сохранены. Промежуточные прогоны с зависшим Chrome и изменившимися входами заменены свежими. Ранний незавершённый полный прогон не учитывался. На итоговом снимке полная проверка, установленный комплект и Chrome прошли с первого раза. Повторная упаковка подтвердила совпадение архива.

## Что остаётся открытым

[Внешние проверки](../../core-external-qualification.ru.md#q14-open) остаются в [задачах 9–12 и 14 предыдущего плана](2026-12-16-planstage-core-beta-readiness.md). Текущий план не поручает их запуск. Внешний источник, общий реестр, GitLab, GitHub и CI, независимое хранилище, реальные ИИ-клиенты, отправка Desktop, несколько серверов, Vinteo и Windows требуют отдельных результатов. Успешная задача 22 завершает только локальную проверку. Решение о beta остаётся открытым.
