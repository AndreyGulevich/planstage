# PlanStage Core · повторная сверка с архитектурой после подготовки к beta

16 декабря 2026 года · [15 решений и приложения](../specs/2026-12-15-planstage-core-design.md) · [Следующий план](../plans/2026-12-16-planstage-core-conformance.md)

**Рекомендация — оставить alpha.2.** Даже без внешних систем удалось записать голос при отозванной зависимости, изменить правило после отмены готовности задачи и закрыть план со старым решением о коде. В браузере сохранение заголовка вернуло старую цель поверх параллельной правки. Сначала устранить эти ошибки. Ноль ложных допусков и отказов на известных входах из [критериев готовности](../specs/2026-12-15-planstage-core/migration.md#qualification) пока не достигнут.

> **Архивная справка.** Отдельного коммита проверенной копии нет. Ссылки на строки закреплены за `53fd799`, где сохранены отчёт и часть исправлений. В C06 исходный вызов `preview({action:"revise",id:plan.id,reason:reason.control.value.trim(),change})` из формы не передавал `expectedRevision`. Результаты последующих проверок приведены в [отчёте C01–C21](../../core-qualification.ru.md#conformance).

## Что проверено

- macOS 15.8.2 arm64, Node.js 26.13.1, npm 11.20.0. Ветка `codex/core-remediation`, база `39c9a76` **с изменениями рабочей копии**, включая новые файлы. Проверены исходники, публичные входы, тесты, предыдущие замечания и рабочий пакет. Повторно собран `planstage-0.16.0-alpha.2.tgz`, 460 файлов, 681 756 байт, SHA-256 `f9e4b8e3a1cd1ddd3ecc9377a26e85ce22209f65032e61294f23828c216d9a3a`. Контрольная сумма совпала с [последней квалификацией](../../core-qualification.ru.md#q14-pack). Один номер версии встречается у нескольких разных архивов.
- Свежая копия, `npm ci --ignore-scripts --offline`, сравнение состава и integrity `npm pack --dry-run --json` и фактического архива, отдельная установка `--offline --ignore-scripts --omit=peer`. Контрольные примеры через публичный API в новых временных Git-проектах. Три независимых разбора охватили модель, решения и клиентов. Дополнительно проверены сквозная приёмка, расширения и перенос. Реальные рабочие каталоги потребителей не использовались.
- Прогоны этого ревью приведены ниже. Прежние [1312 тестов, испытания установленной копии и 12 архивов](../../core-qualification.ru.md#q14-tests) остаются отдельным результатом. Воспроизведения C01–C21 расширяют набор ситуаций. Их пока нет в штатном наборе в качестве проверок ожидаемого исправления.
- [B01–B08](2026-12-16-planstage-core-alpha2.md) повторно сопоставлены с [проверками исправлений](../../core-qualification.ru.md#q14-regressions). Например, B01 проверяет выбор версии для **переданной** зависимости. C01 обнаруживает потерю самой зависимости при выборе области. B02 проверяет события и повтор, C03 — применимость голоса после новой сборки. B03 и B06 дают сравнение, импорт и каталог действий, C06–C07 и C14–C16 проверяют сохранность и согласованность содержимого. B04–B05 касаются обязательств и выбора проверок, C08–C09 — изменения состава и входов. B07 проверяет регистрацию, C17 и C21 — смену версии и полноту функций. Результат B08 оставляем базой для сравнения скорости.

## Карта решений

Каждая строка имеет **частичное соответствие**. Средний столбец называет работающую часть, последний — контрпример или границу. «Контракт» означает, что факты или эффект должен предоставить интегратор. «Открыто» означает отсутствие испытания в требуемой среде. Строки 3.1, 5.1 и 11.1 выделены внутри исходных 15 решений. Номера C соответствуют номерам задач нового плана.

| § | Что реализовано и проверено локально | Что остаётся |
|---|---|---|
| [1](../specs/2026-12-15-planstage-core/model.md#storage) | [Один файл, каталог, части, карта импорта, ручные блоки](../../../tests/e2e/core-document.test.mjs) | C07. Ссылка теряет адресата при обычной записи |
| [2](../specs/2026-12-15-planstage-core/model.md#state) | Раздельные редакции, [условная запись, журнал и восстановление](../../../tests/e2e/core-storage.test.mjs) | C02, C03, C06, C07, C14. Смысловые входы, целостность чтения и редактирования. Общая однократность между клонами открыта |
| [3](../specs/2026-12-15-planstage-core/model.md#requirements) | [Четыре адаптера](../../../src/kernel/planning/sources.mjs), пять операций, трёхстороннее сравнение, локальный CLI OpenSpec | C07, C11. Соседние якоря и переименование. Внешний источник проверен на имитации |
| [3.1](../specs/2026-12-15-planstage-core/model.md#sync) | [Пять моментов синхронизации, сверка исхода и отзыв](../../../tests/e2e/core-planning-sync.test.mjs) | C01, C02, C12. Предмет зависимости, устаревший этап, цикл |
| [4](../specs/2026-12-15-planstage-core/model.md#planning) | [Схемы, процессы, исследование, готовые узлы](../../../tests/e2e/core-planning-authoring.test.mjs) | C02, C12. Согласование после правки входа и поиск перед созданием |
| [5](../specs/2026-12-15-planstage-core/execution.md#units) | [Преобразования](../../../src/kernel/lifecycle.mjs), порядок, зависимости и размер | C08, C19. Потеря обязательного этапа и три разных знаменателя |
| [5.1](../specs/2026-12-15-planstage-core/execution.md#delivery) | [Пять стратегий, цели и состав серии](../../../src/kernel/decision/delivery.mjs) | C08, C13. Группа с невозможной очередностью и эпик после переноса |
| [6](../specs/2026-12-15-planstage-core/execution.md#authority) | [Режимы назначения, владение и делегирование](../../../src/kernel/decision/authority.mjs), локальный и подключаемый реестры | C05, C08, C14. Подтверждение человека, область резерва, отображение прав. Общий сервис и реальные личности открыты |
| [7](../specs/2026-12-15-planstage-core/assurance.md#review) | [Области, типы, кворум, независимость, замечания, пересмотр](../../../src/kernel/decision/review.mjs) | C03, C16. Связь с результатом и видимость замечаний |
| [8](../specs/2026-12-15-planstage-core/execution.md#evidence) | [Локальный Git](../../../src/kernel/decision/git.mjs), выбор кандидатов, замена и отзыв | C04, C19. Артефакты, выпуск, развёртывание и даты. GitLab, GitHub и CI по контракту, реальные серверы открыты |
| [9](../specs/2026-12-15-planstage-core/assurance.md#checks) | [Типы, анализаторы, выбор, выполнение, повтор](../../../tests/e2e/core-checks.test.mjs) | C09. Срок, удаление, псевдонимы импортов и сверка поведения |
| [10](../specs/2026-12-15-planstage-core/assurance.md#lifecycle) | [Частичные решения, поколения, приостановка, закрытие](../../../tests/e2e/core-app.test.mjs) | C01–C04, C08–C10, C18–C19. Ошибочные решения, история, исключения, архив, отмена и восстановление продукта |
| [11](../specs/2026-12-15-planstage-core/interfaces.md#agents) | [Пять режимов контекста и экспорт инструкций](../../../tests/e2e/core-clients.test.mjs), агентом управляет клиент | C14, C16. Снимок, замечания и предыдущие попытки. Реальное исполнение открыто |
| [11.1](../specs/2026-12-15-planstage-core/interfaces.md#desktop) | [Возможности, просмотр и сверка Desktop на имитаторе](../../../src/application/core-desktop.mjs) | C14, C16. Права, ручной текст, привязанное планирование. Отправок не было |
| [12](../specs/2026-12-15-planstage-core/interfaces.md#ui) | [Каталог и равенство на контрольных входах](../../../tests/e2e/core-parity.test.mjs), [13 разделов, 9 представлений](../../../tests/browser/core.test.mjs) | C06, C14–C16, C19. Конкуренция, доступность действий, диагностика и сводки |
| [13](../specs/2026-12-15-planstage-core/workspace.md#workspace) | [Привязки, циклы, версии и видимость](../../../src/kernel/planning/workspace.mjs), [управляемое обновление](../../../src/kernel/planning/updates.mjs) | C01, C20. Охват частичных решений и сквозной обзор. Несколько реальных серверов открыты |
| [14](../specs/2026-12-15-planstage-core/workspace.md#extensions) | [Один архив и типы](../../../tests/e2e/core-installed.test.mjs), [регистрация 18 видов и 13 событий](../../../src/kernel/extensions.mjs) | C17, C21. Область доверия версии, декларации и возможности отдельных поставщиков |
| [15](../specs/2026-12-15-planstage-core/migration.md#compatibility) | [Адаптеры v2–v4, изолированный кандидат и возврат](../../../tests/e2e/core-legacy.test.mjs), [смена реестра](../../../tests/e2e/core-legacy-registry.test.mjs) | C13, C15. Цели эпика, неподтверждённая личность и опись v5. Изолированная репетиция Vinteo открыта |

## Расхождения по риску

P0 блокирует следующий кандидат из-за неверного допуска, записи или потери данных. P1 нарушает важный сценарий или оставляет существенную функцию незавершённой. P2 относится к полноте представления и подключаемых возможностей. Внутри одного пункта приоритет задан по наиболее тяжёлому случаю. В итоге 10 групп P0, 8 групп P1 и 3 группы P2. Это число групп связанных проблем, а не количество отдельных неудачных проб. Примеры с ответами поставщиков используют локальные данные. Где вывод основан только на чтении кода, это указано отдельно.

### P0 · решения и запись

<a id="c01"></a>

**C01 · §§3.1, 10, 13. Для группы и требования проверяется чужой набор зависимостей.** [Построение области](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/workspace.mjs#L264) знает план и ID единиц. Для единицы идёт вверх, без единицы собирает все обязательные работы. [Предмет приёмки](../../../src/kernel/decision/obligations.mjs) и [синхронизация](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/sync.mjs#L37) требуют более точного набора.

[Исполняемый пример для D](#replay-c01). В новом проекте `demo/P` с ручной приёмкой и `sdk/deliver` задать `depends-on` с `condition:published, current:true` на контракт `api`, поколение 1, редакция `v1`, `verified:true, published:true, source:ci, proof:job1`. Завершить A и вернуть тот же факт с `revoked:true`. Для каждой строки новый проект. В первых двух строках A внутри G, B отдельно. В остальных D относится только к A, `sync:acceptance`, область `{kind:'requirement',id:'D'}`, положительное подтверждение сценария C, [образец дельты](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/tests/e2e/core-planning-sync.test.mjs#L9).

| Откуда связь | Действие | Факт | Требуется |
|---|---|---|---|
| A | `accept(A)` или `accept(P)` | `BLOCKED DEPENDENCY_REVOKED` | Сохранить отказ |
| A | `accept(G)` | Просмотр и запись `READY`, голос за G | Запретить голос |
| D | `accept(D)` и `sync(D)` | Оба `READY`, `rules.yaml` изменён 30 → 60 | Запретить оба эффекта |
| B | Те же действия для D | `BLOCKED`, 30 | Независимая D доступна |
| A | Те же действия для D | `BLOCKED`, 30 | Сохранить отказ |

<a id="c02"></a>

**C02 · §§2–4. Изменённая задача сохраняет готовность зависимых решений.** В [редакции узла](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/preparation.mjs#L250) вход `tasks` ищется в документах, задачи живут в `units`. Узел `{id:'approval',role:'design',inputs:['tasks'],approval:true}` после одобрения и изменения критерия T с 30 до 90 остаётся `approved:true`, `begin READY`. [Редакция D](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/preparation.mjs#L87) также переживает изменение критерия и путей T. Повторный `finish T` и прежнее свидетельство D дали `complete READY` с записью 60. Независимая проба с `sync:stage` после `finish T`, `finish S` и изменения критерия T оставила [S завершённым](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/lifecycle.mjs#L85) при `T pending`. [Проверка события](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/sync.mjs#L54) пропустила запись 60. Важны и редакция, и текущая готовность всех участников.

<a id="c03"></a>

**C03 · §§2, 7, 10. Успешный повтор CHECK возвращает силу старому голосу.** Для `{id:'C',type:'unit',files:['app.js']}` выполнить `finish → verify → accept` в ручном режиме. Во второй пробе вместо приёмки провести ревью кода. Заменить v1 файла на v2. До проверки допуск неизвестен, после зелёной проверки `complete.apply READY` в обеих пробах без нового решения. [Сравнение](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/review.mjs#L37) и [запись голоса](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/review.mjs#L190) не всегда имеют [идентификатор результата](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/project.mjs#L302). Согласование замысла и согласование реализации требуют разных оснований.

<a id="c04"></a>

**C04 · §§8, 10. Доказательству недостаёт проверяемого результата.** В [поставке](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/delivery.mjs#L42) `strategy:plan, provider:artifact, target:main` с корректными остальными полями сумма из 64 букв `a` не соответствует тексту `facts.logs[id]`. Получен `complete READY` с этой суммой в [протоколе](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/basis.mjs#L11). Вторая проба с обязательными `release` и `deployment` и ответом `{status:'READY'}` для каждого дала [положительные состояния](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/axes.mjs#L47) и закрытие без версии и среды. У [условий](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/acceptance.mjs#L76) и у клиентских адаптеров должны совпадать требования к фактам.

<a id="c05"></a>

**C05 · §6. Подтверждение человека не связано с текущим запросом.** В `single-owner` с имитацией GitHub, `humanOnly`, `delegation:none` и неизвестным видом инициатора наблюдатель возвращал одно прежнее подтверждение и совпадающие с ним прежние `facts.operationId` и `facts.preview`. Два новых ID для `begin` и `finish` получили `READY`. [Сверка](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/authority.mjs#L43) сопоставляет части ответа между собой. Нужна независимая привязка к конкретному просмотру приложения и одноразовой операции. Проба относится только к локальному договору с клиентом.

<a id="c06"></a>

**C06 · §§2, 12. Редактор теряет параллельную правку.** Chrome, «Действия с планом → Изменить план». Открыть форму при цели 60, изменить только название. До просмотра через другой экземпляр API изменить цель на 90. Просмотр в браузере разрешён, после подтверждения в плане новое название и старая цель 60. [Сбор параметров](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L301) и [отправка](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L1016) пропускают `expectedRevision`, уже проверяемую [приложением](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L160). Повторная сверка после просмотра не обнаруживает устаревание **до** просмотра.

<a id="c07"></a>

**C07 · §§1–3. Запись меняет адресуемость Markdown.** В каталоге с `tasks.md` и `design.md` замена `[tasks](tasks.md)` на `[tasks](design.md)` даёт в API одинаковые `[tasks](P.md)` и `intent`. Обычный `begin` записывает `[tasks](plan.md)`. [Преобразование ссылок](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/layout.mjs#L86) теряет роль при [чтении частей](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/document.mjs#L265). Отдельно в источнике с якорями Active и Neighbor заменить тело Active на 60 и незакрытый блок кода. [Просмотр](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/sources.mjs#L98) даёт `READY`, [применение](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/requirements.mjs#L189) возвращает `UNKNOWN` после изменения файла, Neighbor уже недоступен. Целый документ нужно разобрать на копии до записи.

<a id="c08"></a>

**C08 · §§5, 5.1, 6, 10. Потомки учитываются непоследовательно.** Три независимые пробы.

- Снять последнюю A у обязательного S, завершить постороннюю T. [Листья](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/common.mjs#L156) и [обязательства](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/obligations.mjs#L69) теряют S. `complete READY` с `total:1` при `S pending`.
- В [общей поставке A+B](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/delivery.mjs#L26) дочерняя задача B требует предварительного слияния A. Факт `dependencies.A.merged:true` и один общий объект дали `complete READY` при невозможном порядке.
- При `self` и файловом [резерве](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/reservation.mjs#L21) у S путь `a.js`, у его A и соседней B путь `b.js`. После резерва S участником alice участник bob получил B. Локальный реестр не учёл пересечение с дочерней работой.

<a id="c09"></a>

**C09 · §9. Состав и срок CHECK допускают ошибочный зачёт.** [Слияние](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/checks.mjs#L153) одинаковых C с TTL 1 и 3 600 000 мс взяло 3 600 000. Через 80 мс после проверки закрытие разрешено. С TypeScript 6.0.3 и `tsconfig.paths` для `@src/* → ./*` изменение `lib.ts` при импорте `@src/lib` из `consumer.ts` дало [полный анализ](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/checks.mjs#L31), необязательную C потребителя и `complete READY` без запуска в `adaptive`. Без TypeScript получено ожидаемое неизвестное состояние. В [сверке реализации](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/checks.mjs#L269) достаточно семи `VERIFIED` с `reason:checked, source:schema` и общего `verification.status:READY` для закрытия без проверки поведения. Обратная ошибка — [удаление отслеживаемого файла](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/checks.mjs#L194) относительно HEAD даёт `CHECK_INPUT_UNKNOWN` даже когда удаление можно подтвердить.

<a id="c10"></a>

**C10 · §10. Часть протокола не сопоставляется с решением.** Для полученного через `complete` локального протокола раздельно изменить `strategy` с `none` на `stage` и `basis.scope.id` на другой план. После пересчёта сумм [verifyClosure](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/acceptance.mjs#L169) при тех же плане и политике возвращает `READY`, изменение верхней редакции блокируется. Вывод касается внутренней согласованности [основания](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/basis.mjs#L40). Независимое внешнее подтверждение не проверялось. Отдельно [отсрочка](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/acceptance.mjs#L19) с продолжением и сроком, но без ответственного прошла закрытие.

### P1 · соответствие сценариям

<a id="c11"></a>

**C11 · §3. Устойчивый ID OpenSpec теряется после переименования.** Экспорт `RENAMED` из Session timeout в Timer разрешён. [Поиск активных изменений](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/sources.mjs#L231) переименование не возвращает. После имитации переименования со старой картой сверка успешна, `read(R).current:null`, поиск Timer без ID. С новой картой чтение работает, [повторная сверка](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/sources.mjs#L145) даёт `RULE_OCCUPIED`. [Стенд](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/tests/qualification/services.mjs#L126) меняет карту вручную перед переносом. Нужен единый цикл после перезапуска, включая честный отказ CLI для неподдерживаемой формы.

<a id="c12"></a>

**C12 · §§3.1, 4. Подготовка пропускает тупик и предшествующее решение.** Обязательная D, `acceptance:{mode:'manual',require:['sync']}`, `requirements:{sync:'complete'}`. Создание и исполнение доступны. Приёмка и закрытие требуют синхронизации, она заблокирована до закрытия. [Граф](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/preparation.mjs#L157) пропускает [зависимость закрытия от приёмки](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/acceptance.mjs#L114). Проверить также настройки с единственным моментом `acceptance` при приёмке `none`. В отдельной пробе [explore](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L639) находит завершённый P, просмотр создания идентичного Q не показывает P. Совпадение должно быть видно без автоматического отказа.

<a id="c13"></a>

**C13 · §§5.1, 15. Перенос сохраняет параметры, решение меняет их смысл.** [Преобразование](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/legacy/model.mjs#L14) записывает `target:main, stageTarget:topic, epic:topic, epicMerge:none, integrationRequired:false`. Для такой политики `stage/git` и двух отдельных свидетельств из [примера](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/tests/e2e/core-decision.test.mjs#L340) публичный `coreDecision.deliveryDecision` отклонил оба результата на topic с `DELIVERY_MISSING`. Для main с `epicIntegrated:false` получен `EPIC_TARGET`, с `true` — `READY`. [Выбор цели](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/delivery.mjs#L148) и [проверка интеграции](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/delivery.mjs#L73) расходятся с [правилом none](../specs/2026-12-15-planstage-core/migration.md#delivery-map). Это проверка решения на приведённой политике, полный цикл старого клиента входит в следующий план. Дополнительно по коду [сравнение кандидата](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-migration.mjs#L32) для владельца добавляет известного второго участника или синтетическую личность, но не обязательный отдельный случай без подтверждённой личности.

<a id="c14"></a>

**C14 · §§11–12. Сводка и действие опираются на разные входы.** В локальном проекте с `coordination.permissions.begin:[alice]` и таким же ограничением `finish` исполнитель local видит `READY` в `status/next/context` и активное «Начать». [Просмотр](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L791) корректно отказывает с `PERMISSION_DENIED`. [Краткий путь](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L674) расходится с ним. Вторая проба — приостановить одиночный `observe`, изменить цель из другой сессии, продолжить. `status` возвращает старые цель и `revisions.intent` при новой `decisions.begin.revision`. Контекст и [просмотр Desktop](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-desktop.mjs#L68) смешивают редакции. Устаревшая отправка не проверялась.

<a id="c15"></a>

**C15 · §§12, 15. Один повреждённый документ скрывает исправные.** В двух планах v5 удалить маркер `<!-- unit:ST-01 -->` только в одном. [list](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/document.mjs#L288) даёт `BLOCKED INVALID_CHECKLIST`, отдельный статус исправного плана доступен. [doctor](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-migration.mjs#L171) сообщает `READY`, CLI 0, пустые `documents` и `issues`. В [Chrome](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L207) диагностика перекрыта ошибкой списка. Частичная выдача должна сохранять ограничения доступа и запрещать запись повреждённого предмета.

<a id="c16"></a>

**C16 · §§11, 11.1. Клиенту недостаёт условий осознанного действия.**

- В [контексте](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/context.mjs#L39) при `adaptive/stage/focused` теряются видимые замечания с объектным предметом этапа или плана, сохранённые в `full`. После двух `verify` с отказом и успехом `recover` видит оба результата, а `full` показывает только последнюю попытку без её статуса и без отметки о пропуске. [Состояние проверки](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L303) заменяется.
- На имитаторе с `permissions:desktop-current`, `confirmIntent` и `lookup` [просмотр](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-desktop.mjs#L46) обсуждения и исполнения не отражает режим. [Chrome](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L958) предлагает обычное подтверждение без [отдельного согласия](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/codex.mjs#L314). В пробе с `idle`, непустой очередью и незавершённым ходом очередь и ходы не запрошены. Для продолжения в связанном чате действует [прежняя граница](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/docs/superpowers/specs/2026-12-14-codex-plan-creation-design.md#L121).
- Без Desktop «Показать» даёт [JSON](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L525) без готового поручения для копирования. Даже с имитатором `canPlan:true` действие `plan` ведёт к `USE_BOUND_PLANNING` или `DESKTOP_REQUEST`. Прежняя [интеграция для v4](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/docs/codex-desktop.ru.md#L23) остаётся отдельной. Системное `canPlan:false` сохранять.

<a id="c17"></a>

**C17 · §14. Смена одной версии останавливает независимое чтение.** Подключить `report/summary` с возможностью `summarize` только к `archive`. Создать активный P. С версиями 1 → 2 → 1 в отдельных экземплярах `status` и просмотр `begin` дают `READY → UNKNOWN TRUSTED_POLICY_REQUIRED → READY`. [Общая привязка доверия](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/project.mjs#L34) включает [все манифесты](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/extensions.mjs#L102). Нужен явный путь подтверждения смены версии с перечнем зависимых результатов. Убирать проверку доверия нельзя.

<a id="c18"></a>

**C18 · §10. Архив и возврат продукта неполны.** [Жизненный цикл](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/lifecycle.mjs#L4) меняет статус при том же пути. `revert` принял строку `reference:'bogus'` без подтверждения отмены. По [каталогу](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-actions.mjs#L26) и реализации нет отдельного процесса восстановления результата продукта, условий и групповой архивации с переносом и проверкой занятого пути. Восстановление файлов прерванной операции и откат миграции имеют другое назначение.

### P2 · полнота представлений и расширений

<a id="c19"></a>

**C19 · §§5, 8, 10, 12. Сводки расходятся.** После `finish A → complete` в дереве G → ST-01 → A [оси](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/axes.mjs#L18) показывают 1/1, [список](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L40) 1/3, [обзор](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L662) 1/2. До голосования приёмка неизвестна, после голоса видна готовность, а `accepted:false` сохраняется до закрытия. Для поставки дата наблюдения заменяется датой чтения, при недоступности пропадает предыдущее наблюдение. При неполном анализе известный отказ CHECK скрывается за `incomplete`.

<a id="c20"></a>

**C20 · §13. Общая картина проектов неполна.** По [построению обзора](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/workspace.mjs#L227) и [ответу](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/workspace.mjs#L259) доступны проекты, счётчик, обратные связи, шаги и основания. В `manual` поле обновления содержит только имя режима. Нет сводки свежести, совместимости входов сквозного сценария и общего решения по приёмке, для `duplicates` строится обратная связь без явного предупреждения. [Имитация четырёх участников](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/tests/qualification/services.mjs#L141) задаёт все рёбра вручную и проверяет отдельные условия. Требуется проверка целой связки на одном снимке. Вывод по коду, без предположения о неявной транзитивности всех обычных связей.

<a id="c21"></a>

**C21 · §14. Регистрация покрывает часть полного контракта.** По [типам](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/extension-types.ts#L3) и [операциям поставщиков](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/extension-types.ts#L54) у `requirements` основной метод `search`, у `checks` — `select`. Реальную запись источника и запуск проверок дают отдельные клиенты. Нужен проверяемый способ подключения полного цикла через расширение с сохранением этих клиентов. [Настройки v3](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/project.mjs#L17) поддерживают встроенные определения, но не единый цикл разрешения шести каталогов деклараций из §14, включая правила и наборы настроек. Форма новых полей остаётся проектным предложением.

## Проверки и решение о переходе

| Повтор 16 декабря на чистой копии | Результат |
|---|---|
| `node --test --test-concurrency=2 tests/e2e/core-*.test.mjs` | 395 из 395, без пропусков и отмен |
| `node --test tests/browser/core.test.mjs` | 23 из 23, Chrome 159.0.8154.107, без пропусков и отмен |
| Отдельная установка архива и дополнительные локальные пробы | Результаты приведены по пунктам. Пробы с наблюдателями и Desktop используют имитации |

[Предыдущая квалификация](../../core-external-qualification.ru.md#q14-cases) содержит примеры для всех 15 критериев. Наиболее прямо опровергнута полнота критериев 2–10 и 12–14. Для 1, 11 и 15 сохраняются результаты уже пройденных примеров. После изменений повторить в том числе малый проект, потерю ответа и установку. Для скорости сохранить [замеры B08](../../core-qualification.ru.md#q14-cost) и сравнить на тех же входах. При 1000 архивных планов и 50 этапах медиана `next` у двух снимков alpha.2 снизилась с 26,86 до 8,06 мс, `context` с 26,38 до 7,85 мс. На малом проекте старт CLI занимает 127,03 мс против 112,60 мс у 0.15.0. Это прежние замеры. Порог приемлемой регрессии отдельно не утверждён.

**Открыты все [10 внешних строк](../../core-external-qualification.ru.md#q14-open)** — внешний источник требований, общий реестр, GitLab, GitHub с их CI, независимое хранилище, обнаружение и исполнение у ИИ-клиентов, реальная отправка Desktop, несколько Git-серверов, Vinteo и Windows. В [прежнем плане](../plans/2026-12-16-planstage-core-beta-readiness.md) остаются соответствующие части задач 9–12 и 14. Новое локальное ревью их не закрывает. Решение о beta требует устранить локальные расхождения и отдельно получить недостающие доказательства.

<a id="replay-c01"></a>

## Воспроизведение C01 через установленный пакет

Сохранить блок в `reproduce.mjs` рядом с `node_modules` одноразовой установки и выполнить `node reproduce.mjs`. Достаточно Node.js, Git и локального пакета. В поле `changed` проверяются байты исходного файла. Для связей D, B и A правильная последовательность — `false, true, false`.

```js
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createPlanStageCore, corePlanning} from 'planstage'

const rule = n => ({id:'R', area:'session', text:'Wait '+n,
  scenarios:[{id:'open', when:'Open', then:'Wait'}]})
const scope = {kind:'requirement', id:'D'}
const delta = {id:'D', source:'main', area:'session', rule:'R', operation:'MODIFIED',
  base:rule(30), proposed:rule(60), units:['A'], checks:['C'],
  reason:'Slow devices', sync:'acceptance', scope}
const to = {project:'sdk', plan:'deliver', kind:'contract', id:'api'}
const observe = ({plan}) => ({planning:{implementations:Object.fromEntries(
  corePlanning.planningStatus({plan}).sync.map(row => [row.id, {
    revision:row.revision, scenarios:[{id:'open', check:'C', verified:true, proof:'ci/5'}]
  }]))}})

for (const [kind,id] of [['requirement','D'], ['task','B'], ['task','A']]) {
  const root = mkdtempSync(join(tmpdir(),'planstage-c01-'))
  try {
    execFileSync('git',['init','-q'],{cwd:root})
    const path = join(root,'rules.yaml')
    const original = JSON.stringify({rules:[rule(30)]})
    writeFileSync(path,original)
    const from = {project:'demo',plan:'P',kind,id}
    const fact = {...to, generation:1, revision:'v1', verified:true,
      published:true, proof:'job1', source:'ci'}
    const workspace = () => ({projects:[{id:'demo'},{id:'sdk'}], evidence:[fact],
      links:[{type:'depends-on', condition:'published', current:true, from, to}]})
    const api = createPlanStageCore({root, project:'demo', observe, workspace,
      policy:{acceptance:{mode:'manual'}}, sources:{main:{type:'native',path:'rules.yaml'}}})
    async function run(action,fields) {
      const request = {id:'P',action,...fields}
      const view = await api.preview(request)
      if (view.status !== 'READY') return view.status
      return (await api.apply({...request,digest:view.digest,operationId:view.operationId})).status
    }
    const units = ['A','B'].map(id => ({id,kind:'task',title:id}))
    const created = await run('create',{goal:'One',units,requirements:[delta],
      checks:[{id:'C',type:'manual',required:false}]})
    if (created !== 'READY' || await run('finish',{unit:'A'}) !== 'READY') throw Error('setup')
    fact.revoked = true
    const accept = await run('accept',{subject:scope})
    const sync = await run('sync',{delta:'D'})
    console.log({id,accept,sync,changed:readFileSync(path,'utf8') !== original})
  } finally {
    rmSync(root,{recursive:true,force:true})
  }
}
```
