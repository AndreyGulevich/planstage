# Ревью PlanStage Core по 15 разделам спецификации

15 декабря 2026 года · `0.16.0-alpha.1` · локальное дерево `main` поверх `d7eca3d`

**Вердикт. Оставить версию для изолированных испытаний.** До перехода рабочих проектов и выпуска beta нужно исправить ошибки допуска, обеспечить сохранность документов и надёжный возврат реестра. Получены реальные протоколы закрытия при невыполненных обязательных условиях. Успешный перенос ещё не гарантирует, что новое приложение сможет открыть проект.

[Спецификация](../specs/2026-12-15-planstage-core-design.md) · [Первоначальный план](../plans/2026-12-15-planstage-core.md) · [План исправлений](../plans/2026-12-15-planstage-core-remediation.md) · [Прежние испытания](../../core-qualification.ru.md)

> **Архивная справка.** Ссылки на строки закреплены за коммитом `39c9a76`, в котором сохранено это ревью. Состояние после исправлений описано в [повторной проверке](2026-12-16-planstage-core-alpha2.md).

## Как проверялось

На момент снятия копии рабочее дерево содержало 32 изменённых и 69 новых файлов. Разность двух коммитов здесь пуста. Основные объекты проверки — исходники, публичные экспорты, CLI, UI, навыки, тесты, инструкции и условия перехода. Проверялись согласованные свойства, включая 3.1, 5.1 и 11.1. Предложенные в проекте имена полей и номера будущих выпусков сами по себе не являются критериями отказа.

В отдельной временной копии под Git с зависимостями рабочего дерева на Node.js 24.18.0 заново выполнены сборка, `node --test --test-concurrency=2 tests/e2e/core-*.test.mjs` (113/113, с архивом 0.15.0) и `node --test tests/browser/core.test.mjs` (3/3, Chrome 159). Ниже отдельно приведены дополнительные пробы на временных данных. 1029/1029 и штатный OpenSpec 2.4.1 относятся к прежнему отчёту. Полный прогон и внешний OpenSpec в этом ревью не повторялись.

**Обозначения.** «Проба» означает наблюдавшийся результат с указанными входами. «Код» означает вывод по пути вызова. «Нет испытания» означает, что для вывода требуется другая среда. P0 блокирует внедрение из-за неверного допуска, записи или потери данных. P1 — существенное несоответствие функциональности. P2 — измерения и удобство. Внешняя приёмка учитывается отдельно. Номер R совпадает с номером задачи плана. Одна задача может объединять несколько проявлений общей причины.

## Что исправить в первую очередь

| Приоритет | Риск и наблюдаемый эффект | Разбор |
|---|---|---|
| P0 | Рост полномочий, доступ к закрытым данным и обход обязательного обработчика | [R01](#r01), [R08](#r08) |
| P0 | Действующие правила меняются без кворума, подходящей цели или проверки удаления | [R02](#r02), [R03](#r03) |
| P0 | Закрытие при конфликте проверок, старом результате, пропущенном ревью или превышении лимита | [R04](#r04), [R05](#r05), [R06](#r06), [R07](#r07) |
| P0 | Ложная готовность миграции, повтор отменённого переключения, разные эффекты под одним ID | [R09](#r09), [R10](#r10), [R11](#r11) |
| P0 | Утрата ручной правки или владения после записи | [R12](#r12) |
| P1 | Неполные сценарии планирования, управления, доказательств, клиентов и расширений | [R13–R22](#r13) |
| Приёмка | Повтор измерений и испытания в среде потребителя | [R23–R24](#r23) |

## Покрытие решений

| § и требование | Что уже работает | Что мешает считать раздел закрытым | Задачи |
|---|---|---|---|
| [1. Документы](../specs/2026-12-15-planstage-core/model.md#storage) | Две раскладки, роли, маркеры, отказ при дубликатах | Потеря комментария, перенос ссылок и вложений, просмотр без ID | [R12](../plans/2026-12-15-planstage-core-remediation.md#task-12) |
| [2. Состояние](../specs/2026-12-15-planstage-core/model.md#state) | Разделены замысел, прогресс и байты, локальный журнал фиксирует намерение | Разные журналы операции, несовпадение редакции после записи, исторические основания | [R11](../plans/2026-12-15-planstage-core-remediation.md#task-11), [R12](../plans/2026-12-15-planstage-core-remediation.md#task-12), [R16](../plans/2026-12-15-planstage-core-remediation.md#task-16) |
| [3. Правила](../specs/2026-12-15-planstage-core/model.md#requirements) и [3.1](../specs/2026-12-15-planstage-core/model.md#sync) | Четыре источника через адаптеры, пять операций, сравнение трёх версий, OpenSpec | Возможна преждевременная запись, потеря условия удаления, неверная цель, разрыв с закрытием | [R02](../plans/2026-12-15-planstage-core-remediation.md#task-02), [R03](../plans/2026-12-15-planstage-core-remediation.md#task-03) |
| [4. Подготовка](../specs/2026-12-15-planstage-core/model.md#planning) | Встроенные процессы, пользовательский граф, наследование, проверка предков | Текст заменяет CHECK, исследование сводится к поиску, нет сквозной работы с шаблоном и влиянием | [R04](../plans/2026-12-15-planstage-core-remediation.md#task-04), [R06](../plans/2026-12-15-planstage-core-remediation.md#task-06), [R13](../plans/2026-12-15-planstage-core-remediation.md#task-13) |
| [5. Исполнение](../specs/2026-12-15-planstage-core/execution.md#units) и [5.1](../specs/2026-12-15-planstage-core/execution.md#delivery) | Вложенность, порядок, зависимости, пределы размеров, пять стратегий в модуле решений | Жёсткий предел теряется к закрытию, преобразования и состав поставки неполны | [R07](../plans/2026-12-15-planstage-core-remediation.md#task-07), [R15](../plans/2026-12-15-planstage-core-remediation.md#task-15) |
| [6. Полномочия](../specs/2026-12-15-planstage-core/execution.md#authority) | Владелец без обязательного назначения, делегирование, резервы, общий клиент | Отзыв прав действует не везде, разные трактовки custom и черновика | [R01](../plans/2026-12-15-planstage-core-remediation.md#task-01), [R02](../plans/2026-12-15-planstage-core-remediation.md#task-02), [R14](../plans/2026-12-15-planstage-core-remediation.md#task-14), [R18](../plans/2026-12-15-planstage-core-remediation.md#task-18) |
| [7. Ревью](../specs/2026-12-15-planstage-core/assurance.md#review) | Кворум, независимость, проверка редакции, отдельный расчёт влияния | Требование можно пропустить, локальное решение не выражает тип и все предметы | [R06](../plans/2026-12-15-planstage-core-remediation.md#task-06) |
| [8. Доказательства](../specs/2026-12-15-planstage-core/execution.md#evidence) | Проверки Git, отзыв, неоднозначность и условия удалённых заданий | Нужны поиск, подтверждаемая привязка, сохранение наблюдений и история по каждому результату | [R02](../plans/2026-12-15-planstage-core-remediation.md#task-02), [R15](../plans/2026-12-15-planstage-core-remediation.md#task-15), [R16](../plans/2026-12-15-planstage-core-remediation.md#task-16), [R24](../plans/2026-12-15-planstage-core-remediation.md#task-24) |
| [9. CHECK](../specs/2026-12-15-planstage-core/assurance.md#checks) | Анализаторы, правила, параллельный запуск, сверка отчёта, повтор | Выбор с ошибкой допускает закрытие, изменённый код получает прежний успех, область запуска игнорируется | [R04](../plans/2026-12-15-planstage-core-remediation.md#task-04), [R05](../plans/2026-12-15-planstage-core-remediation.md#task-05) |
| [10. Состояния](../specs/2026-12-15-planstage-core/assurance.md#lifecycle) | Удержание этапа, протоколы по поколениям, возврат, архив и проверка независимой приёмки | Не все обязательства входят в решение, неполные проекции и основания приёмки | [R02](../plans/2026-12-15-planstage-core-remediation.md#task-02)–[R08](../plans/2026-12-15-planstage-core-remediation.md#task-08), [R16](../plans/2026-12-15-planstage-core-remediation.md#task-16) |
| [11. Агент](../specs/2026-12-15-planstage-core/interfaces.md#agents) и [11.1](../specs/2026-12-15-planstage-core/interfaces.md#desktop) | Пять режимов контекста, восемь клиентских целей, прежний Desktop доступен отдельно | Отличается допуск, неполный перенос навыков и связь нового ядра с Desktop | [R18](../plans/2026-12-15-planstage-core-remediation.md#task-18), [R19](../plans/2026-12-15-planstage-core-remediation.md#task-19), [R24](../plans/2026-12-15-planstage-core-remediation.md#task-24) |
| [12. Интерфейсы](../specs/2026-12-15-planstage-core/interfaces.md#ui) | Сеанс, Origin, Host, 13 разделов, 9 представлений, клавиатура, два языка | Решения расходятся, настройки и сравнение ограничены, нет общего описания всех операций | [R01](../plans/2026-12-15-planstage-core-remediation.md#task-01), [R18](../plans/2026-12-15-planstage-core-remediation.md#task-18), [R20](../plans/2026-12-15-planstage-core-remediation.md#task-20) |
| [13. Пространство](../specs/2026-12-15-planstage-core/workspace.md#workspace) | Привязка корней, контракты, проверка закрытия, возобновление частичного обновления | Скрытые связи попадают в ответ, неявный цикл, потеря основания потребителя | [R01](../plans/2026-12-15-planstage-core-remediation.md#task-01), [R16](../plans/2026-12-15-planstage-core-remediation.md#task-16), [R17](../plans/2026-12-15-planstage-core-remediation.md#task-17) |
| [14. Расширения](../specs/2026-12-15-planstage-core/workspace.md#extensions) | Реестр 18 видов, 13 событий, сортировка, проверка разрешений | Обязательные события можно пропустить, TypeScript отвергает регистрацию, нет полного подключения видов | [R08](../plans/2026-12-15-planstage-core-remediation.md#task-08), [R21](../plans/2026-12-15-planstage-core-remediation.md#task-21) |
| [15. Совместимость](../specs/2026-12-15-planstage-core/migration.md#compatibility) | Опись v2–v4, резервирование исходников, журнал и возврат, проверки установленного пакета | Ложная успешная сверка, выход из draftsOnly, повтор отменённого переноса, не завершена квалификация | [R09](../plans/2026-12-15-planstage-core-remediation.md#task-09)–[R11](../plans/2026-12-15-planstage-core-remediation.md#task-11), [R22](../plans/2026-12-15-planstage-core-remediation.md#task-22)–[R24](../plans/2026-12-15-planstage-core-remediation.md#task-24) |

## P0. Воспроизведённые препятствия для внедрения

Для проб через публичный API использовался `createPlanStageCore({root, ...options})` из `dist/index.js`. Если ниже не указано другое, создаётся план `sample` с целью `timer` и одной задачей `T-01`. Каждая успешная запись проходит через `preview`, затем `apply` с исходными полями и полученными `digest` и `operationId`. Значение `READY` при просмотре указано отдельно, если запись не запускалась.

<a id="r01"></a>
### R01. После отзыва прав ответы и инструменты ведут себя по-разному

**Проба.** После закрытия через доверенное наблюдение заданы `permissions.read=false` и `readAssignment=false`. Повтор через `recover` получил `PERMISSION_DENIED`. При этом `list` вернул план, `status` и `history` — его содержимое, `receipt` — протокол. Во второй пробе при отозванном удостоверении `status` вернул `IDENTITY_INVALID`, но подтверждённый экспорт `clients` создал `skills/planstage/SKILL.md`. Управление расширениями тоже минует проверку личности. При `project.access=false` зависимость получает `UNKNOWN`, но в `reverse` остался текст исходной связи.

**Код.** В [`src/application/core.mjs:338`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L338) инструменты идут разными путями. В [`src/application/core.mjs:359`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L359) часть ответов строится до идентификации. Для обычного чтения в [`src/kernel/project.mjs:74`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/project.mjs#L74) обрабатывается общий статус, но нет эквивалента проверки прав из [`src/application/core.mjs:411`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L411). Обратная связь копируется целиком в [`src/kernel/planning/workspace.mjs:43`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/workspace.mjs#L43). Проверять и фильтровать на границе приложения, включая ответы клиентам и причины отказа.

<a id="r02"></a>
### R02. Изменение действующего правила не всегда связано с разрешённым событием

**Пробы.** Для `native` использован переход времени ожидания с 30 до 60 по образцу [`tests/e2e/core-app.test.mjs:161`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/tests/e2e/core-app.test.mjs#L161).

| Условия | Наблюдение |
|---|---|
| Alice создаёт черновик в локальном single-owner, ручная синхронизация разрешена проектом. Bob не получал делегации | Bob выполняет `sync`, файл меняется на 60 |
| `combined`, группа user, кворум 2, одно одобрение | `sync` меняет файл. `complete` затем сообщает `QUORUM_MISSING` |
| Обязательная цель дельты release при основной main, есть подтверждение только main | Источник изменён, просмотр закрытия даёт `READY` |
| Режим `complete` | `complete` даёт `SYNC_PENDING`, отдельный `sync` меняет источник до начала закрытия |

Редактирование черновика и публикация правила используют `write` с исключением для черновика в [`src/kernel/decision/authority.mjs:94`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/authority.mjs#L94). В [`src/application/core.mjs:283`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L283) проверяются наличие отдельного решения по плану и возможность принять, тогда как окончательный кворум считается в [`src/kernel/decision/acceptance.mjs:80`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/acceptance.mjs#L80). Цель проверяется по общей политике в [`src/kernel/decision/delivery.mjs:41`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/delivery.mjs#L41). Область, цель, итоговый кворум и право изменить источник должны подтверждаться совместно. Для `complete` нужен один журнал закрытия с последующей сверкой.

<a id="r03"></a>
### R03. Удаление подтверждается без проверки отсутствия поведения

**Проба.** В дельте `REMOVED` указаны переход, `proposed:null`, `absenceCheck:"C-missing"` и единственная необязательная ручная проверка C. Запись удалила правило. Просмотр закрытия готов без результата проверки удаления. В [`src/kernel/planning/preparation.mjs:34`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/preparation.mjs#L34) проверяется заполненность поля. В [`src/kernel/planning/requirements.mjs:72`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/requirements.mjs#L72) оценка реализации включается в представление. В [`src/application/core.mjs:84`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L84) закрытие ориентируется на синхронизацию. Нужна действительная связь с применимой проверкой, в том числе для потребителей, и новое доказательство перед зачётом результата.

<a id="r04"></a>
### R04. Неопределённый или ошибочный выбор проверок превращается в успех

**Проба.** При обязательной проектной C типа `unit` и необязательной C типа `lint` в плане просмотр `verify` вернул `CHECK_CONFLICT`. После `finish` операция `complete` выдала протокол поколения 1. При `adaptive` и `analysis.complete=false` тот же итог получен после `COVERAGE_UNKNOWN`. Для `strict` отсутствие анализа не помешало закрытию. В схеме enterprise заполнил требуемые документы, включая строку `documents.checks`. Пустой массив `checks` позволил завершить план.

При ошибке [`src/kernel/checks.mjs:110`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/checks.mjs#L110) не формирует выборку, [`src/kernel/checks.mjs:188`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/checks.mjs#L188) подставляет пустой массив. В [`src/application/core.mjs:80`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L80) статус учитывается только в строгом режиме. В [`src/kernel/planning/preparation.mjs:126`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/preparation.mjs#L126) обязательство схемы попадает в перечень текстовых документов. Различать отсутствие обязательств и невозможность вычислить их состав.

<a id="r05"></a>
### R05. Старый результат засчитывается для изменённого кода

**Проба.** Задача имеет `paths:["timer.js"]`, у CHECK типа unit и доверенного обработчика версии 1 нет повторного перечня файлов. После первого успешного запуска изменил файл с 60 на 90. Повторный `verify` с `mode:"focused"` и ID задачи вернул `mode:"final"`, `reused:true`, число вызовов осталось 1. Просмотр закрытия вернул `READY`.

В [`src/kernel/project.mjs:101`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/project.mjs#L101) всегда задаётся final, а `inputs` содержит даже одну редакцию и политику. В [`src/kernel/checks.mjs:130`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/checks.mjs#L130) этого достаточно для ключа при пустом списке байтов. Встроенный низкоуровневый расчёт поддерживает режимы. Требуется передавать реальную область и отличать полностью описанные входы от неизвестных.

<a id="r06"></a>
### R06. Обязательное ревью может как пропускаться, так и оставаться невыполнимым

**Пробы.** При `acceptance.require:["review"]` и единственном правиле `required:false` получен протокол без ревью. При обязательном согласовании плана просмотр `activate` черновика без решения готов. Отдельно локальное одобрение с `type:"architecture"` записано успешно, но `begin` по этому же правилу сообщает `QUORUM_MISSING`.

В [`src/kernel/decision/review.mjs:82`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/review.mjs#L82) проверяется длина исходного перечня, затем правила отбрасываются. В [`src/application/core.mjs:93`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L93) локальное решение хранит план или единицу без типа, даты и предметной редакции. В [`src/application/core.mjs:224`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L224) предыдущее решение по субъекту заменяется. Есть отдельный `reviewImpact` в [`src/kernel/decision/review.mjs:7`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/review.mjs#L7), однако при корректировке приложение не вычисляет область повторного ревью из старого и нового графов.

<a id="r07"></a>
### R07. Жёсткий предел размера не действует при итоговой сверке

**Проба.** Лимит задачи 1 строка, доверенное наблюдение сообщает 100 добавленных строк. `finish` заблокирован с `SIZE_LIMIT`. После допустимой ручной отметки `[x]` в Markdown просмотр `complete` возвращает `READY`. Проверка размера в [`src/kernel/decision/execution.mjs:20`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/execution.mjs#L20) вызывается на пути старта. В [`src/kernel/decision/acceptance.mjs:25`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/acceptance.mjs#L25) факт выполнения берётся из прогресса. Итоговый допуск должен заново проверить обязательные ограничения всех применимых результатов и зависимости.

<a id="r08"></a>
### R08. Обязательный обработчик можно пропустить альтернативным переходом

**Пробы.** Обязательный `beforeCreate` отклоняет `create`. С тем же обработчиком `propose → activate` даёт активный план. Обязательный `beforeStage` отклоняет `begin`, прямой `finish` из pending и последующий `complete` успешны. В обоих опытах счётчик обработчика остался равен 1. Таблица в [`src/application/core.mjs:23`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L23) привязана к именам запросов, а [`src/kernel/lifecycle.mjs:111`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/lifecycle.mjs#L111) допускает фиксацию результата без отдельного старта. Событие должно следовать за фактическим переходом. Допустимый быстрый путь следует сохранить.

<a id="r09"></a>
### R09. Перенос может объявить недоступный проект готовым и расширить права черновика

**Пробы.** В копии v2 с `core.yaml` версии 3, корректным ID проекта и неизвестным полем получены `READY` для preview, apply и verify миграции. Первое чтение через новый публичный API дало `CONFIG_INVALID`. В отдельной копии после `initProject({importDrafts:true})`, переноса черновика v4 и положительного ответа тестового `legacyAdmission` переход `activate` сохранил active при `legacy.draftsOnly=true`.

Опись проверяет версию и проект в [`src/kernel/legacy/inventory.mjs:179`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/legacy/inventory.mjs#L179). В [`src/kernel/legacy/journal.mjs:84`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/legacy/journal.mjs#L84) проверяются сериализация и отдельные запреты с подставной политикой. В [`src/kernel/decision/execution.mjs:50`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/execution.mjs#L50) проверяется начальное состояние, а [`src/kernel/lifecycle.mjs:34`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/lifecycle.mjs#L34) сводит активацию к записи. До переключения нужна сверка реального приложения с исходным адаптером. Требования миграции действуют и на результат перехода.

<a id="r10"></a>
### R10. Запоздалый повтор снова запускает отменённый перенос реестра

**Проба.** Взял пару реестров и копий из [`tests/e2e/core-legacy.test.mjs:127`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/tests/e2e/core-legacy.test.mjs#L127). После потери ответа первого drain получены `forward → UNKNOWN`, `rollback → READY, cancelled=true`, источник active. Новый экземпляр с прежними ID при `forward` вернул `READY`, источник стал freeze, привязка изменилась с a на to. Сценарий воспроизводится без сетевого сервиса.

В [`src/kernel/legacy/registry.mjs:42`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/legacy/registry.mjs#L42) снимается остановка, но отмена не становится окончательным исходом исходного ID для всех участников. В [`src/kernel/legacy/registry.mjs:179`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/legacy/registry.mjs#L179) запуск не связан с подтверждённым отпечатком просмотра. До снятия остановки требуется долговечная условная фиксация решения. Особую границу после первого freeze сохраняем.

<a id="r11"></a>
### R11. Один ID допускает два разных эффекта

**Проба.** В одном проекте с одним исполнителем перенос v2 и создание другого плана с тем же `operationId` успешны. Повтор исходного переноса после создания дал `STALE_PREVIEW`. Журнал миграции в [`src/kernel/legacy/journal.mjs:13`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/legacy/journal.mjs#L13) и журнал операций в [`src/kernel/store.mjs:23`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/store.mjs#L23) не резервируют общий ключ. В [`src/kernel/legacy/index.mjs:64`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/legacy/index.mjs#L64) пересчитывается текущее состояние даже для повторного запроса. Для уже завершённой операции нужны сохранённый результат и текущая проверка права его прочитать. Перепроверка сегодняшних данных остаётся отдельной операцией.

**Код.** В [`src/kernel/store.mjs:198`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/store.mjs#L198) подтверждаются суммы и снимок, но у просмотра нет срока действия. В [`src/kernel/planning/requirements.mjs:145`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/requirements.mjs#L145) запись источника оформлена как эффект без общего `access` для повторной проверки из [`src/application/core.mjs:398`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L398). Включить в проверку также отзыв во время ожидания и точную привязку участников к просмотру.

<a id="r12"></a>
### R12. Запись теряет авторский текст и меняет редакцию владельца

**Пробы.** После добавления комментария сразу под ключом YAML `units:` команда `begin` удалила его. При `single-owner/local` и `documents.design="one\r\ntwo"` с реальным переводом строки CRLF успешное создание привело к `STALE_OWNER` уже при первом старте. При общей ссылке на один массив сценариев в base и proposed YAML с псевдонимом не читается собственным загрузчиком. В опыте с переносом файла в каталог относительная ссылка на вложение разрешилась по новому пути без перемещения вложения.

В [`src/kernel/document.mjs:113`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/document.mjs#L113) изменённый узел заменяется целиком. В [`src/kernel/document.mjs:126`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/document.mjs#L126) переводятся окончания строк и переносятся фрагменты, в [`src/kernel/document.mjs:194`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/document.mjs#L194) запрещены псевдонимы. В [`src/application/core.mjs:186`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L186) владелец получает редакцию объекта до повторного разбора. Нет безопасного маршрута импорта неразмеченного Markdown с предложением ID. Нужна проверка обратного чтения и полная карта перемещений до записи.

## P1. Полнота согласованной модели

<a id="r13"></a>
### R13. Подготовка решения теряет шаги исследования и влияние изменения

**Код.** В [`src/application/core.mjs:362`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L362) исследование использует поиск по существующим планам. В [`src/application/core.mjs:393`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L393) продолжение возвращает общий статус, включая готовые узлы. В [`src/kernel/planning/preparation.mjs:84`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/preparation.mjs#L84) есть граф и правила готовности. В пользовательском маршруте не прослеживаются выбор шаблона, сбор прежних решений по предмету, управляемый пропуск по условию проекта, проверка результата пользовательского узла и просмотр последствий правки для прежних одобрений. Возможность передать готовый текст через API сохраняет ценность, но оставляет эти действия автору.

<a id="r14"></a>
### R14. Настраиваемый режим не совпадает с соответствующим готовым режимом

**Проба.** `coordination:{mode:"custom",assignment:"single-owner",identity:"local"}` позволяет создание, затем старт автора даёт `UNKNOWN OWNER_REQUIRED`. Стандартный вариант с теми же условиями работает. Настройки разворачиваются в [`src/kernel/decision/authority.mjs:71`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/authority.mjs#L71), а локальное сохранение в [`src/kernel/project.mjs:48`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/project.mjs#L48) проверяет сырое имя режима. Нужны одинаковые эффективные правила при выдаче владения, передаче, делегировании и резервировании. Для переезда между клонами требуется новая привязка. Одноимённый пользователь другого сервера не становится владельцем.

<a id="r15"></a>
### R15. Граф работ и подтверждение поставки не доведены до операций пользователя

**Код.** [`src/kernel/lifecycle.mjs:78`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/lifecycle.mjs#L78) меняет массив единиц и требует сохранять старые ID, но не хранит явные соответствия разбиения и объединения, псевдонимы и утрату применимости результатов. [`src/kernel/decision/delivery.mjs:79`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/delivery.mjs#L79) различает неоднозначность и выбор через готовые `facts.links`. В [`src/application/core.mjs:203`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L203) записывается ручная поставка либо повторно проверяется уже полученное свидетельство. Для выбора из найденных MR/PR нет пользовательской операции, хранящей подтверждённую связь и историю замены. В [`src/kernel/decision/git.mjs:8`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/git.mjs#L8) локальный путь требует уже известные ID и список путей.

Рабочую проверку сохранности дерева и независимую проверку задания по требуемому входу следует сохранить. Для squash, rebase и последующего несвязанного слияния нужны автоматический поиск и сверка итогового результата. Перенос обязанности обновлять SHA на автора плана противоречит цели проекта.

<a id="r16"></a>
### R16. Исторический протокол не восстанавливает все основания решения

**Проба.** Закрытие потребителя по поколению 1 и `build/5`, затем наблюдение поколения 2 и `build/6`. Текущий статус показывает новое основание, а исходная `workspace.basis` отсутствует в протоколе. В [`src/application/core.mjs:99`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L99) хранятся хеш фактов и сокращённые списки, все представленные согласования и исключения проецируются без указания, какие из них зачтены. При приёмке с оговоркой нужны условие, ответственное лицо, обоснование, срок и связь с продолжением. Нужна разделённая история решения и нынешней применимости.

**Код.** [`src/kernel/decision/acceptance.mjs:8`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/decision/acceptance.mjs#L8) обрабатывает часть исключений из наблюдений. В [`src/application/core.mjs:303`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L303) нет полной проекции независимых состояний со временем и источником. В [`src/kernel/lifecycle.mjs:65`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/lifecycle.mjs#L65) откат записывает ссылку. Предыдущий протокол должен оставаться доступен, а текущая поставка и зависимые действия должны явно отражать подтверждённую отмену.

<a id="r17"></a>
### R17. Цикл зависимости через закрытие своего плана не распознаётся

**Проба.** Задача T плана A зависит от `closed` того же A. Получен `UNKNOWN DEPENDENCY_UNKNOWN`. Дополнительный опрос не разрешит эту зависимость. В [`src/kernel/planning/workspace.mjs:33`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/workspace.mjs#L33) анализируются явные рёбра, отсутствует неявное ожидание обязательной задачи при закрытии. Требуется отдельное моделирование условий. Зависимость от уже опубликованного контракта открытого поставщика остаётся допустимой. Управляемое частичное обновление в [`src/kernel/planning/updates.mjs:10`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/planning/updates.mjs#L10) следует подключить к общему каталогу операций и истории.

<a id="r18"></a>
### R18. Оценка, выбор и применение дают разные решения

**Пробы.** Этап P имеет незавершённую дочернюю задачу C. `read({action:"evaluate",operation:"finish",unit:"P"})` вернул `READY`, просмотр записи — `BLOCKED CHILDREN_PENDING`. Для уже активного плана аналогичны расхождения по activate, restore, reopen и resume. При наблюдателе, запрещающем исполнение на запросе begin, `next` и `context` готовы, просмотр begin запрещён. В варианте с `legacyAdmission` проверялся только status.

В [`src/application/core.mjs:380`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L380) контекст запрашивается для status. В [`src/application/core.mjs:390`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L390) вызывается только проверка прав, а в [`src/application/core.mjs:146`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L146) дополнительно проверяется сам переход. В [`ui/core.js:454`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/ui/core.js#L454) решение о старте используется для кнопки завершения. Нужна единая оценка конкретного действия с фактической областью. В ответе сохранять причины явного отказа и неполноты, доступные дальнейшие действия и безопасный способ устранения препятствия.

<a id="r19"></a>
### R19. Навык и Desktop имеют разный доступ к новому ядру

**Код.** В [`src/kernel/clients.mjs:7`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/clients.mjs#L7) описаны восемь клиентских целей, две используют один путь. Экспорт устанавливает один текст и защищает существующий файл. В [`skills/planstage/SKILL.md:1`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/skills/planstage/SKILL.md#L1) есть маршрут работы с v5. Отсутствует полный переход от семи прежних навыков с показом соответствий. Сокращения контекста в [`src/kernel/context.mjs:24`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/context.mjs#L24) требуют сверки с фактически пропущенными данными, особенно результатами прежних попыток и доказательствами.

В [`bin/planstage.mjs:82`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/bin/planstage.mjs#L82) режимы UI выбираются раздельно. В [`src/application/core.mjs:361`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/core.mjs#L361) объявлено `desktop:false`, а [`src/cli/ui.mjs:85`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/cli/ui.mjs#L85) в режиме ядра принимает только маршрут core. Старые возможности сохранены отдельно. Нет общего решения ST-01 в доступных командах Desktop и новом ядре. Системное `canPlan:false` и управление агентами на стороне клиента соответствуют спецификации. Для исправления не требуется включать автоматические отправки.

<a id="r20"></a>
### R20. Наличие раздела UI не гарантирует завершённый пользовательский сценарий

**Код.** [`ui/core.js:564`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/ui/core.js#L564) фильтрует «Мою работу» по наличию решения для любой незавершённой единицы. Владелец, назначенный исполнитель, свободная и чужая работа не разделяются. Сравнение в [`ui/core.js:512`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/ui/core.js#L512) опирается на предыдущий просмотр и текущие узлы, поэтому исчезнувший элемент не попадает в перечень. В [`ui/core.js:660`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/ui/core.js#L660) каталог перечисляет операции, настройки в значительной части доступны для чтения. Не хватает подготовки схемы и шаблона, управления допустимыми настройками, предметных замечаний и ответов, просмотра кандидатов поставки и применённых исключений. Текстовый граф допустим по спецификации. Само отсутствие диаграммы дефектом не считается.

<a id="r21"></a>
### R21. Регистрация расширения не доказывает его работоспособность

**Проба.** Компиляция строгого потребителя `createExtensions({modules:[report],required:["report"],hooks:[hook]})` дала три `TS2322` из-за `never[]` в декларации, выведенной из [`src/kernel/extensions.mjs:26`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/extensions.mjs#L26). В [`tests/e2e/core-installed.test.mjs:32`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/tests/e2e/core-installed.test.mjs#L32) этот вызов отсутствует. В [`tests/e2e/core-checks.test.mjs:48`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/tests/e2e/core-checks.test.mjs#L48) для 18 видов проверяется общий `invoke("inspect")`. Отдельно проверены события. Не подтверждено подключение каждого вида по его предметному интерфейсу. Обновление версии независимого report в опыте заблокировало даже список с `TRUSTED_POLICY_REQUIRED` из-за общей привязки в [`src/kernel/project.mjs:29`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/project.mjs#L29). Для значимых изменений нужен явный пересмотр доверенной политики с сохранением прежних гарантий.

<a id="r22"></a>
### R22. Совместимость с ручными разделами и диагностика перехода неполны

**Проба.** При наличии авторского заголовка в AGENTS.md до установки strict с клиентом codex прежний проект работает, опись возвращает `INSTALLATION_CHANGED`. В [`src/application/update.ts:122`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/application/update.ts#L122) манифест учитывает управляемый блок. В [`src/kernel/legacy/inventory.mjs:161`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/kernel/legacy/inventory.mjs#L161) сравниваются байты всего файла. Эти области должны различаться при проверке владения и резервировании.

**Код.** В [`src/cli/core.mjs:14`](https://github.com/Krivega/planstage/blob/39c9a76885fc76f50e9d492661d550847feac51b/src/cli/core.mjs#L14) доступны операции миграции, но нет общей проверки doctor с оговорённой в спецификации диагностикой, включая участников реестра, совместимость и незавершённые действия. Приложение 0.15.0 не знает о новом журнале. Его внешняя изоляция при переходе остаётся обязательной.

<a id="r23"></a>
<a id="r24"></a>
## R23–R24. Что ещё требует испытаний

- **P2, измерения.** По [отчёту](../../core-qualification.ru.md) медиана открытия малого каталога увеличилась с 9 до 23 мс, запуска CLI со 133 до 146 мс. На 1000 архивных планов повторное чтение ускорилось с 10 219 до 111 мс. Различаются API, нагрузка машины и холодный запуск. Это сигнал к повторному измерению, а не утверждённый предел.
- **Локальный выпуск.** После изменений повторить матрицу на установленном архиве и изолированной копии Vinteo с доверенным адаптером. Обычный шаблон v2–v4 не заменяет проверку потребителя. Хранить отдельно доказательства испытаний и содержимое пакета.
- **Внешняя приёмка.** Отдельные строки для GitLab, GitHub, CI, внешнего источника требований, хранилища и общего реестра, фактического обнаружения инструкций клиентами и реального Desktop. В этом ревью внешние действия не проводились. Публикация и реальные отправки требуют отдельного поручения. До испытаний такие возможности остаются неподтверждёнными.
- **Границы.** Собственный диспетчер агентов, хранение учётных данных, универсальный сервер и реализации каждого стороннего трекера не входят в согласованный объём. Сохраняются подключаемые доверенные клиенты. Отчёт не является доказательством отсутствия иных дефектов.

## Контрольная проба через публичный вход

После сборки из корня репозитория запустить в оболочке. Изменения создаются только во временном проекте. На проверенной alpha последнее утверждение падает, показывая R04. После исправления допустим более ранний явный отказ при конфликте, который следует проверять вместо попытки продолжить работу.

```sh
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createPlanStageCore} from "./dist/index.js";
const root = mkdtempSync(join(tmpdir(), "planstage-review-"));
const api = createPlanStageCore({root, policy:{checks:{rules:[
  {id:"C",type:"unit",required:true}
]}}});
const id = "timer";
for (const change of [
  {action:"create",goal:"Таймер",tasks:["Сигнал"],checks:[{id:"C",type:"lint",required:false}]},
  {action:"finish",unit:"T-01"}
]) {
  const request = {id,...change};
  const {status,digest,operationId} = await api.preview(request);
  assert.equal(status,"READY");
  assert.equal((await api.apply({...request,digest,operationId})).status,"READY");
}
assert.equal((await api.preview({id,action:"verify"})).reasons[0].code,"CHECK_CONFLICT");
assert.notEqual((await api.preview({id,action:"complete"})).status,"READY");
JS
```
