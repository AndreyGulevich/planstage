# PlanStage Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ввести ядро с независимым выбором процесса, полномочий, поставки и приёмки от локального списка до составного проекта.

**Architecture:** Чистые решения по снимкам, отдельные адаптеры и один прикладной API для всех клиентов. Версии 2–4 остаются за границей совместимости. Новое хранилище включается явно, автоматической конвертации нет.

**Tech Stack:** Node.js >=22.12, ESM, TypeScript, YAML, Markdown, node:test, встроенные Git и HTTP клиенты по настройке вызывающего.

**Spec:** [Согласованный проект и шесть приложений](../specs/2026-12-15-planstage-core-design.md). Условия перехода в [матрице](../specs/2026-12-15-planstage-core/migration.md#qualification) действуют дополнительно к тестам ниже. Номера задач обозначают компоненты. Сборка и приёмка идут по шести очередям спецификации.

## Global Constraints

- Формат плана 5, конфигурация 3 и версия контракта решений 1. Клиент 0.15.0 используется для проверки старых форматов. Стабильный выпуск и публикация отдельно.
- По умолчанию локальная задача без Git. Секреты и доверенные подтверждения передаются через параметры API. Ни поля плана, ни произвольный YAML не дают права на запуск команды, загрузку модуля или сетевую запись.
- Публичные входы `src/index.ts`, `bin/planstage.mjs`. Ядро размещается в `src/kernel/`, прикладная граница в `src/application/`. Входы и выходы модулей сериализуемы, кроме явно переданных доверенных клиентов. Внутренние импорты относительные. Для реализации и тестов использовать временные каталоги и отдельные Git-проекты. Не менять индекс, архивы, потребителей и внешние системы.
- Общий Plan = `{version:5,project,id,generation,title,goal,status,layout,schema,type,workflow,units,checks,requirements,documents}`. Статус из раздела 10. Единица `{id,kind:'task'|'stage'|'group',title,criterion,parent?,dependsOn?:string[],paths?:string[],progress:'pending'|'in_progress'|'partial'|'done',blocked?:boolean}`. CHECK = `{id,type,unit?,required?,...}`. Настройки верхнего уровня по примеру спецификации. Работа без доверенного внешнего клиента никогда не означает разрешения на внешнее действие.
- Решение = `{status:'READY'|'BLOCKED'|'UNKNOWN',reasons:[{code,message,...}],...}`. Отказ приоритетнее неизвестности. Отпечатки SHA-256. Внешние вызовы только через явно предоставленные зависимости. Чтение и просмотр не выполняют эффектов. Тесты отдельных модулей используют `dist` после `npm run build`.

## Review Focus

- При потере ответа после заморозки хотя бы одного реестра исходный адрес остаётся закрытым.
- Чужой исполнитель с прежним ID не создаёт второе действие и не получает чужой результат.
- Ручная правка, смена цели или подмена привязки между просмотром и записью сохраняет новые данные.
- При отказе внешнего подтверждения локальная копия протокола не открывает зависимую работу.
- Независимая задача не ждёт закрытия собственного плана, заблокированный этап не запускается из клиента.

---

### Task 1: Граница совместимости и обратимость переноса

**Files:** `src/kernel/legacy/`, `tests/e2e/core-legacy.test.mjs`, `docs/core-migration.ru.md`.

**Interfaces:** `src/kernel/legacy/index.mjs` экспортирует `createMigration({root,render, ...trusted})` с методами `inspect(input), preview(input), apply(input), verify(input), rollback(input)`, возвращающими Promise решения. `render(plan)` возвращает объект относительных путей и текстов формата 5. Отдельно экспортировать протокол возврата реестра с переданными адаптерами. Чтение старых данных через существующую библиотеку, без зависимости от нового приложения.

- [x] Воспроизвести на двух клонах потерю ответа в каждой фазе. Проверить `assert.equal(old.state.phase,"freeze")` и одну запись прежним клиентом в восстановленный реестр. Для v2, v3, v4 сравнить положительные и отрицательные решения, ссылки, историю, блокировку этапа и полномочия.
- [x] Запустить `node --test tests/e2e/core-legacy.test.mjs`. До реализации ожидается отсутствие нового API.
- [x] Реализовать [опись и возврат](../specs/2026-12-15-planstage-core/migration.md), включая режим черновиков, протоколы 1 и 2, отдельный контроль эквивалентности владельца, таблицу поставки, неизменность источника при чтении, журнал и защиту правок при восстановлении. Сначала проверить прототип возврата, затем файловый перенос.
- [x] Выполнить `npm run build && node --test tests/e2e/core-legacy.test.mjs tests/e2e/composition-17.test.mjs`. Ожидается ноль ошибок. Зафиксировать отдельно реально испытанные форматы и ограничения.

### Task 2: Полномочия, координация, доказательства и приёмка

**Files:** `src/kernel/decision/`, `tests/e2e/core-decision.test.mjs`, `docs/core-decisions.ru.md`.

**Interfaces:** `src/kernel/decision/index.mjs` экспортирует чистый `decide({plan,policy,action,unit,actor,facts,now})`, где unit — ID, actor — проверенный объект с id, facts — доверенный снимок, now — время ISO. Действия `implement, resume, claim, release, write, review, verify, deliver, accept, complete`. Экспортировать API регистрации назначений и доверенных клиентов. На входах не читать файлов.

- [x] Проверить `assert.equal(decide(owner).status,'READY')`, другой пользователь получает BLOCKED. Пропущенная обязательная информация даёт UNKNOWN. Проверить гонки и смену полномочий, недействительный повтор, отзыв подтверждения и подмену протокола.
- [x] Запустить `node --test tests/e2e/core-decision.test.mjs`. До реализации ожидается отсутствие модуля.
- [x] Разделить проверку полномочий, ограничений, ревью, поставки и приёмки согласно [исполнению](../specs/2026-12-15-planstage-core/execution.md) и [условиям](../specs/2026-12-15-planstage-core/assurance.md). Реализовать резервирование, условную запись и проверку источников. Покрыть матрицу режимов приёмки, делегирования и поставки.
- [x] Выполнить `npm run build && node --test tests/e2e/core-decision.test.mjs`. Ожидается ноль ошибок, включая проверки двух независимых клиентов.

### Task 3: Подготовка плана, требования и межпроектные связи

**Files:** `src/kernel/planning/`, `tests/e2e/core-planning.test.mjs`, `docs/core-planning.ru.md`.

**Interfaces:** `src/kernel/planning/index.mjs` экспортирует чистый `planningStatus({plan,policy,facts})` с полями решения и `next`, `createRequirements({root,...trusted})` с методами `preview(input), apply(input)` и `evaluateWorkspace(input)`. Подготовленные документы из `plan.documents` по ID. Проверять отдельно готовность и ошибки структуры.

- [x] Проверить отказ при недостижимой синхронизации, `assert.equal(result.status,'BLOCKED')` для 30 → 60 против 30 → 90, пропуск обязательного предка, запрет подмены корня, открытый контракт и обязательное независимое закрытие.
- [x] Выполнить `node --test tests/e2e/core-planning.test.mjs`. До реализации ожидается отсутствие модуля.
- [x] Реализовать [граф подготовки и источники](../specs/2026-12-15-planstage-core/model.md), совместимость OpenSpec, условное применение и повтор. Проверять [граф рабочего пространства](../specs/2026-12-15-planstage-core/workspace.md) по конкретному предмету связи, учитывать поколения и отзыв.
- [x] Выполнить `npm run build && node --test tests/e2e/core-planning.test.mjs` и штатную проверку OpenSpec на копии. Ожидаются успешная синхронизация и отказ без записи при потере сценария.

### Task 4: Данные и журнал

**Files:** `src/kernel/document.mjs`, `src/kernel/store.mjs`, `tests/e2e/core-storage.test.mjs`.

**Interfaces:** `render(plan): Record<string,string>`, `load(root,id)`, `revisions(plan)`, `transact(root,request,prepare)`. Документ хранит явные разделы и Markdown задач. Локальный журнал вынесен из публикуемых планов.

- [x] Проверить `assert.equal(before.intent,after.intent)` для флажка, различие прогресса, сохранение BOM, CRLF и ручного текста. Проверить конкуренцию, повтор с чужим субъектом и смену файла при восстановлении.
- [x] Выполнить `node --test tests/e2e/core-storage.test.mjs` и увидеть отсутствие нового модуля.
- [x] Реализовать чтение раскладок file и directory, защиту корня и диапазонов, стабильные отпечатки, намерение, проверку ожидаемой версии и восстановление операций по [контракту](../specs/2026-12-15-planstage-core/interfaces.md#retry).
- [x] Выполнить `npm run build && node --test tests/e2e/core-storage.test.mjs` с нулём ошибок.

### Task 5: Проверки и расширения

**Files:** `src/kernel/checks.mjs`, `src/kernel/extensions.mjs`, `tests/e2e/core-checks.test.mjs`.
**Interfaces:** `planChecks(input)`, `runChecks(input)`, `createExtensions(options)`. Доверенные обработчики передаются вызывающей стороной.

- [x] Проверить `assert.equal(runs,0)` при просмотре и подмене декларации. Повтор при тех же входах не запускает успешный обработчик. Изменение кода, окружения или срока исключает повторное использование.
- [x] Запустить `node --test tests/e2e/core-checks.test.mjs`, до реализации модуль отсутствует.
- [x] Реализовать [выбор и выполнение](../specs/2026-12-15-planstage-core/assurance.md#checks), обработчики и [расширения](../specs/2026-12-15-planstage-core/workspace.md#extensions) с контролем разрешений и версий.
- [x] Выполнить `npm run build && node --test tests/e2e/core-checks.test.mjs`. Ожидается ноль ошибок на допустимых данных и отказ без запуска при неизвестных полномочиях.

### Task 6: Приложение и публичные входы

**Files:** `src/application/core.mjs`, `src/index.ts`, `src/cli/core.mjs`, `bin/planstage.mjs`, `tests/e2e/core-app.test.mjs`.

**Interfaces:** `createPlanStageCore({root,...trusted})` предоставляет `read(input), preview(input), apply(input), recover(input)`. CLI `planstage core <action> --json` читает JSON из stdin. У записи отдельные просмотр и подтверждение.

- [x] Испытать полный локальный сценарий без Git. Проверить неизменность при просмотре, `assert.equal(receipt.generation,1)`, повторное открытие и отказ при недостоверном согласовании.
- [x] Запустить `node --test tests/e2e/core-app.test.mjs`, до реализации вход отсутствует.
- [x] Объединить задачи 1–5. Реализовать [жизненный цикл](../specs/2026-12-15-planstage-core/assurance.md#lifecycle), конфигурацию и интеграцию команд с общими решениями. Защитить старые команды и явный выбор нового формата.
- [x] Выполнить `npm run build && node --test tests/e2e/core-app.test.mjs`. Ожидается равенство решений API и CLI и отсутствие повторного эффекта.

### Task 7: Web UI и клиенты

**Files:** `ui/core.html`, `ui/core.js`, `ui/core.css`, `src/cli/ui.mjs`, `skills/planstage/SKILL.md`, `tests/e2e/core-ui.test.mjs`.
**Interfaces:** локальная страница вызывает тот же API через защищённый сервер. Управление чатами остаётся у клиента.

- [x] Проверить недоверенное происхождение запроса, навигацию и совпадение решений. Для заблокированного этапа `assert.equal(canStart,false)`.
- [x] Запустить `node --test tests/e2e/core-ui.test.mjs`, до реализации новый маршрут отсутствует.
- [x] Реализовать [разделы, представления и контекст](../specs/2026-12-15-planstage-core/interfaces.md), сохранить права Desktop и поддержку прежних проектов, исключить произвольные действия из документа.
- [x] Выполнить `npm run build && node --test tests/e2e/core-ui.test.mjs`, проверить страницу на двух размерах окна. Ожидается отсутствие ошибок и выдачи прав через UI.

### Task 8: Установленный пакет и проверка совместимости

**Files:** `package.json`, `package-lock.json`, `README.md`, `README.ru.md`, `CHANGELOG.md`, `examples/`, `integrations/`, `tests/e2e/standalone.test.mjs`, `docs/core.ru.md`.
**Interfaces:** включить все новые модули, типы, UI и инструкции в пакет, оставить исходные архивы.

- [x] Проверить в установленном архиве `assert.equal(typeof api.createPlanStageCore,"function")` и чтение старого плана. Проверить исходную версию, файлы и отсутствие закрытых данных.
- [x] Подготовить предварительную версию 0.16.0-alpha.1 и сверить закреплённые версии. Не объявлять рабочие возможности без испытаний.
- [x] Выполнить `npm test` и `npm pack --dry-run`. Ожидаются ноль ошибок и все указанные файлы в архиве. Сравнить производительность и совместимость по [матрице](../specs/2026-12-15-planstage-core/migration.md#qualification). Реальные внешние испытания вести отдельно от имитаций.

## Результат проверки

15 декабря 2026 года выполнены восемь задач локальной предварительной версии `0.16.0-alpha.1`. В итоговом запуске `npm test` прошли 1029 тестов без пропусков. Проверены состав архива, установка без сети, обновление и возврат. Отдельно выполнены три сценария Chrome, проверка совместимости с OpenSpec 2.4.1 и замеры на двух размерах каталога.

[Отчёт и ограничения](../../core-qualification.ru.md) разделяют локальные испытания, проверки на имитациях и ещё не пройденные условия выпуска. Для допуска внешних интеграций остаются проверки реальных GitLab, GitHub, внешнего хранилища и реестра, Codex Desktop и адаптера Vinteo на изолированной копии. Переход существующих проектов и публикация не выполнялись.
