# Повторное ревью PlanStage Core 0.16.0-alpha.2

16 декабря 2026 года · [Архитектура](../specs/2026-12-15-planstage-core-design.md) · [План продолжения](../plans/2026-12-16-planstage-core-beta-readiness.md)

**Переход к beta преждевременен.** Порядок одних и тех же сведений о контракте меняет допуск и позволяет записать начало работы. Обработчики согласования и приёмки получают преждевременные уведомления. Сравнение редакций скрывает изменения, существенные для ревью. Исправить эти три расхождения следует до испытаний на потребителе.

> **Архивная справка.** Проверялась рабочая копия без отдельного коммита. Ссылки на строки ведут к соответствующим участкам в `53fd799`, где вместе с отчётом уже сохранены исправления. Например, в B01 исходный `resolveLink` выбирал максимальное поколение. Подробности исходного поведения приведены в примерах ниже. Результаты исправлений собраны в [отчёте B01–B08](../../core-qualification.ru.md#q14-regressions).

## Что именно проверено

[Восемь задач](../plans/2026-12-15-planstage-core.md) и 1029 тестов относятся к alpha.1. После [первого ревью](2026-12-15-planstage-core.md) появился [план исправлений](../plans/2026-12-15-planstage-core-remediation.md). Повторная проверка охватывает фактическое рабочее дерево ветки `codex/core-remediation` поверх `39c9a76`, включая изменения способа создания планов. SHA-256 вывода `git diff 39c9a76 --binary` на момент копирования — `efd0bad757df5b6c351c0ea1077188188d23d2d124901abb02b346b991ad4384`. Снимок не равен ни HEAD, ни ранее испытанному архиву.

Временная копия отслеживаемых файлов, macOS arm64, Node.js 26.13.1. После `npm ci --ignore-scripts` и `npm run build` прошли `node --test --test-concurrency=2 tests/e2e/core-*.test.mjs` (225/225, с OpenSpec 2.4.1) и `node --test tests/browser/core.test.mjs` (6/6, Chrome 159.0.8154.59). Вне штатных тестов вызваны публичный API, CLI и локальный UI. Для каждого опыта создан отдельный временный Git-проект. Внешние наблюдения и обработчики переданы функциями. Ни один опыт не отправлял поручений или запросов в проекты потребителей.

**Общий прогон текущего снимка.** В `npm test` зарегистрировано 1132 теста. Успешны 1110, ошибок нет, 22 сценария пропущены без подключённых архивов. На той же копии отдельно подключены 12 архивов по [регламенту](../../migration.md) и `PLANSTAGE_ACCEPT_UPGRADE=1`. Прошли `node --test tests/e2e/public-upgrade.test.mjs` (13/13), `node --test tests/e2e/enterprise-boundary.test.mjs` (29/29) и `node --test --test-name-pattern='откат на 0.11.0' tests/e2e/codex-run.test.mjs` (1/1). Все 22 пропущенных случая найдены по именам в отдельных успешных прогонах. Группы пересекаются, поэтому их результаты приведены раздельно. Повторная опись `npm pack --dry-run --json` после тестов побайтово совпала с первой.

[Прежний полный прогон](../../core-qualification.ru.md#alpha2) с 12 версиями дал 1137/1137 для упаковки `70bda834…` из 424 файлов. В текущем снимке `npm pack --dry-run --json` и `npm pack --json` дали одинаковый список из 458 файлов и совпадающее значение integrity. SHA-256 нового архива — `249129a1050d5a4e0ac98851c6c5181a4fd3747963f81320d630d1542e1cbda5`. В описи добавились 37 ресурсов, шесть файлов `guide/` и четыре файла реализации и деклараций `core-create` и `core-setup`. В новой описи отсутствуют 13 прежних ресурсов. Доказательство перехода прежнего архива нельзя переносить на этот состав.

Вне дерева исходников выполнена установка `npm install --offline --omit=peer --ignore-scripts`. [Два контрольных пути](../../../tests/bench/core-qualification.mjs) прошли 36 обращений CLI без ложных разрешений и отказов, по шесть вызовов до старта. [Имитация Desktop](../../../tests/bench/core-desktop.mjs) дала владельцу ST-01 `READY`, другому участнику `BLOCKED`, один вызов и одну сверку исхода. Межпроектный пример B01 в эти 36 обращений не входит. На установленном архиве повторены пробы B01–B08, включая отдельную проверку в браузере для B03 и B06.

## Итог по семи этапам

| Этап | Результат и решение |
|---|---|
| Ревью | Проверены 15 разделов и подпункты 3.1, 5.1 и 11.1. Один P0, четыре P1 и три P2. Это оценка приоритета исправления |
| Интерфейсы | Воспроизведены различия области, сравнения и фильтра. Начать с общих решений ядра, затем проверить пользовательские действия |
| Vinteo | Сохранена локальная проверка механизма на примерах. Нужны две изолированные копии и доверенный адаптер v5 |
| Интеграции | Есть клиентские контракты и проверки на переданных наблюдениях. Понадобятся разрешённые тестовые проекты и устойчивые сервисы |
| Desktop | Подтверждена имитация ST-01. Для системной отправки не хватает методов адаптера и подтверждения совместимости версии |
| Производительность | Ранее ускорено чтение малого каталога. Обнаружен отдельный рост числа обращений при подключении наблюдателя |
| Подготовка выпуска | Установлен и проверен новый состав. B01 и невыполненные строки внешней матрицы исключают рекомендацию beta |

## Приоритетные расхождения

<a id="b01"></a>
### B01 · P0 · Действующая редакция зависимости определяется порядком ответа

[§13](../specs/2026-12-15-planstage-core/workspace.md#workspace) требует проверить актуальную версию по явному запросу. [resolveLink](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/planning/workspace.mjs#L123) выбирает максимальное поколение, затем первую подходящую запись. Внутри поколения порядок редакций не установлен. Отзыв проверяется только у выбранной редакции.

В одном поколении опубликованы редакции `v1` и `v2`. Вторая отозвана. Вариант `[v1,v2]` дал `READY` для `status.eligible` и просмотра `begin`, затем `apply` записал `in_progress`. Перестановка дала `BLOCKED / DEPENDENCY_REVOKED`. Без отзыва меняется зафиксированная редакция. Время наблюдения не доказывает порядок публикации. При неоднозначности нужно запросить авторитетный указатель, до его получения вернуть `UNKNOWN`. При подтверждённом отзыве действующей версии требуется `BLOCKED`. Явно закреплённый прежний результат проверяется отдельно.

После сборки выполните этот пример из корня пакета через `node --input-type=module`. Код меняет только одноразовый проект.

```js
import {createPlanStageCore} from "./dist/index.js"
import {execFileSync} from "node:child_process"
import {mkdtempSync, rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
const root = mkdtempSync(join(tmpdir(), "planstage-current-"))
try {
  execFileSync("git", ["init","-q"], {cwd:root})
  const from = {kind:"task",project:"product",plan:"timeout",id:"task"}
  const to = {kind:"contract",project:"backend",plan:"service",id:"api"}
  const link = {from,to,type:"depends-on",condition:"published",current:true}
  const common = {...to,generation:1,published:true,verified:true,source:"ci"}
  const first = {...common,revision:"v1",proof:"job1",observedAt:"2026-12-01T10:00:00Z"}
  const last = {...common,revision:"v2",proof:"job2",observedAt:"2026-12-02T10:00:00Z",revoked:true}
  let evidence = [first,last]
  const api = createPlanStageCore({root,project:"product",workspace:()=>({
    projects:[{id:"product"},{id:"backend"}],links:[link],evidence
  })})
  const id = "timeout"
  async function apply(input) {
    const view = await api.preview(input)
    if (view.status !== "READY") return view
    return api.apply({...input,operationId:view.operationId,digest:view.digest})
  }
  await apply({id,action:"create",goal:"work",units:[{id:"task",title:"work"}]})
  const begin = {id,action:"begin",unit:"task"}
  for (const order of [[first,last],[last,first]]) {
    evidence = order
    console.log((await api.preview(begin)).status)
  }
  evidence = [first,last]
  console.log((await apply(begin)).status,(await api.read({id,action:"status"})).plan.units[0].progress)
} finally { rmSync(root,{recursive:true,force:true}) }
```

<a id="b02"></a>
### B02 · P1 · Подтверждение события опережает решение

[События](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/events.mjs#L8) выбираются по имени команды и отсутствию явного отказа. [Приложение](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L336) вызывает обработчик даже тогда, когда не сохраняет голос. [§14](../specs/2026-12-15-planstage-core/workspace.md#extensions) связывает событие с состоявшимся решением. Это важно для интеграций, у которых уведомление имеет последствия.

| Проба с обработчиком-счётчиком в режиме `auto` | Что произошло | Контрольное решение |
|---|---|---|
| `review.rules=[{type:"code",subject:"plan",source:"user",quorum:2}]`, одно одобрение кода | `afterApproval` вызван один раз | `axes.review.state=pending`, после завершения задачи остаётся `QUORUM_MISSING` |
| `acceptance.mode=combined`, группа `user` с кворумом 2, одно одобрение | `afterAcceptance` вызван один раз | `complete` возвращает `BLOCKED` |
| Режим `external` или `agent`, завершённая задача, локальный `accept` | `READY`, нет `approval`, вызван `afterAcceptance` | `complete` возвращает `UNKNOWN / APPROVAL_REQUIRED` |

Само закрытие в опытах защищено. Нужно различать регистрацию голоса и переход предмета в согласованное состояние. Проверить и момент достижения кворума, и отсутствие второго эффекта при повторе.

<a id="b03"></a>
### B03 · P1 · Две разные редакции показаны как одинаковые

В плане `timer` с неизменной целью `60` выполнить `revise` с `change:{title:"Title2"}` и причиной. [intentOf](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/hash.mjs#L42) изменился, [reviewChange](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/review.mjs#L328) учитывает поле, [compare](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-actions.mjs#L137) пропускает его. В API и `core compare --json` получены разные `baseRevision` и `targetRevision`, три пустых массива. Chrome в разделе «Ревью» показывает «Различий нет». Смена `quick` на `guided` воспроизводит пустую разницу в API. Контрольная правка цели видна. По коду также пропущены схема, тип, настройки синхронизации, причина отсутствия дельты и перестановка единиц.

История для сравнения собирается [из локального журнала](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/store.mjs#L425). Без доступного основания следует показывать отсутствие снимка. Нужны отдельные основания принятой редакции и последнего ревью, в том числе отклонённого. Сейчас выбор по умолчанию ищет последнее неотклонённое ревью и допускает сравнение текущего состояния с собой.

<a id="b04"></a>
### B04 · P1 · Приёмка не охватывает все предметы

[§10](../specs/2026-12-15-planstage-core/assurance.md#lifecycle) включает группы и требования. В режиме `manual` создана группа G с задачей A. После `finish(A)` принятие A и всего плана проходит. Вызовы с `unit:"G"` и с `subject:{kind:"group",id:"G"}` оба дают `INVALID_SUBJECT`. [localApproval](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/review.mjs#L190) исключает группу и не позволяет выбрать требование независимо от единицы. [acceptanceOutcome](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/decision/acceptance.mjs#L129) сводит предмет к ID единицы либо плану. На установленном архиве использован локальный источник native с изменением правила 30 → 60, дельтой D и завершённой задачей T. Для `subject:{kind:"requirement",id:"D"}` получен `BLOCKED / INVALID_SUBJECT`, для `unit:"T"` — `READY`. Отдельно нужна проверка совпадающих ID разных видов.

<a id="b05"></a>
### B05 · P1 · Режим планирования проверок теряет область и вызывает обработчик

С двумя этапами A, B и явными проверками `lint` CA, CB запрос `preview({id,action:"verify",mode:"plan",focus:"A"})` выбрал обе проверки. Несуществующий фокус также дал `READY`, при `mode:"focused"` он дал `CHECK_FOCUS`. [Отбор](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/checks.mjs#L131) ограничен двумя режимами. Дополнительно подтверждённое применение `verify` в режиме `plan` на плане без проверок вызвало `beforeVerification`. Сам просмотр обработчик не запускал. [§9](../specs/2026-12-15-planstage-core/assurance.md#checks) требует объяснения состава без запуска. Эффекты исполнителей и обработчиков должны быть исключены.

<a id="b06"></a>
### B06 · P2 · Каталог и Web UI покрывают разные действия

[Каталог](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-actions.mjs#L57) и [CLI](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/cli/core.mjs#L10) разделяют имена чтения и инструментов. В отдельной пробе на установленном пакете для всех 49 записей каталога сопоставлены публичный API, CLI и обработчик [локального сервера UI](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/cli/ui.mjs#L85). На одном активном плане с этапом A для каждого ID передан один и тот же пример всеми тремя способами. Проверялись 15 чтений, 28 предварительных просмотров изменений, по одному режиму пяти инструментов и просмотр восстановления отсутствующей операции. Получены 28 `READY`, 17 `BLOCKED`, 4 `UNKNOWN`. Статус и последовательность кодов причин совпали во всех 49 случаях, коды возврата CLI соответствовали статусам. Исходный Markdown остался прежним. Проба проверяет маршруты. Она не устанавливает равенство всех полей, режимов, записей или наличие соответствующего элемента управления на странице.

В ответе CLI для `block`, `revert` и `supersede` указано только `id`, хотя [переходы](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/lifecycle.mjs#L91) требуют основание, а для последних двух ещё и `reference` либо `replacement`. У `follow-up` не указан `previous`. Поле `available` для большинства операций говорит лишь о наличии маршрута. Оно не подтверждает полномочия.

| Возможность | API и CLI | Web UI текущего снимка |
|---|---|---|
| Исследование и продолжение | `explore` ищет также решения и правила, `continue` возвращает узлы | [Поиск](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L572) фильтрует уже загруженные планы. Отдельных вызовов для этих данных и `inspectImport` не найдено |
| Состав проверок | Режим и фокус доступны в `verify` | [Проверки](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L315) передают пустые параметры. В Chrome нет выбора области |
| Сравнение | Принимает обе редакции | [Форма](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L750) даёт выбрать только базу, цель фиксирована. Есть B03 |
| Зависимости | Единица указывает строку или объект `{id,condition}` | [Граф](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L796) выводит карточки со стрелкой, объект отображается как JSON. Нет перехода по узлу и объяснения результата связи. Текстовая форма сама по себе допустима |
| Область и правила | Инициализация, политика интегратора, правка параметров плана | [Настройки](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L1108) показывают политику, клиентов и модули. В каталоге меняются схема и процесс плана. Нет управляемой правки локальных параметров проекта. Внешние полномочия остаются у их владельца |
| Назначения | Решения по ID | [«Моя работа»](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L855) фильтрует единицы, но [сравнение](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/ui/core.js#L750) при пустой строке поиска показывает все строки, включая чужие единицы. Это несогласованность фильтра, не вывод об утечке |

Штатный [браузерный сценарий](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/tests/browser/core.test.mjs#L58) действительно открывает 13 разделов и 9 представлений на двух размерах окна. Проверка ширины и заголовка не доказывает исполнимость каждой операции и одинаковое объяснение отказа.

<a id="b07"></a>
### B07 · P2 · Регистрация расширения не заменяет реализацию функции

Для [18 видов](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/extension-types.ts#L1) есть типы и регистрация. [evaluate](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/extensions.mjs#L93) применяет отказ и отпечаток ответа. Само значение ответа не становится автоматически выбранным набором CHECK, текстом шаблона, результатом чтения или представлением UI. Для `storage` объявлен `snapshot`, для `registry` — `snapshot` и `lookup`. Условная запись предоставляется отдельно через клиент. Работоспособность конкретного клиента не подтверждает те же возможности модуля, подключённого через `bindings`.

Проба с новым экземпляром интегратора после `extensions disable` дала `READY` и `enabled:false` в первом экземпляре, `enabled:true` во втором. Это [документированное ограничение](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/docs/core.ru.md#L202). Указывать область действия и способ сохранения явно. Постоянное изменение политики требует отдельного доверенного владельца.

<a id="b08"></a>
### B08 · P2 · Стоимость чтения с провайдером растёт с числом этапов

Для плана с N независимыми активными этапами зарегистрирован `observe(scope)`, который увеличивает счётчик и возвращает `{}`. Счётчик обнулялся после создания и перед каждым чтением. [detail](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L417) строит отдельные решения для каждой единицы, а [ветка с провайдером](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core.mjs#L682) заново подготавливает просмотр.

| N | Вызовы observe для status | Для next | Для context |
|---|---:|---:|---:|
| 1 | 5 | 3 | 3 |
| 2 | 7 | 4 | 4 |
| 10 | 23 | 12 | 12 |
| 50 | 103 | 52 | 52 |

Счётчик измеряет вызовы функции. Количество обращений к сети зависит от клиента. Полномочия могут различаться по действию и единице, поэтому повторное использование одного ответа для всех действий недопустимо. Проверить групповой запрос с отдельными ответами по предметам. Для обычного малого каталога [прежние замеры](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/docs/core-qualification.ru.md#L165) уже показали медианы 10,47 / 22,12 / 8,55 мс для 0.15.0 / alpha.1 / второй упаковки alpha.2. Замедление запуска CLI и первого чтения большого каталога требует повторения при одинаковой нагрузке.

## Сверка всех согласованных решений

**Подтверждено** означает воспроизводимую способность в названной области. **Частично** означает конкретное расхождение или неполный набор сценариев. **Контракт** указывает на функцию, которую пока должен предоставить интегратор. **Нет испытания** означает отсутствие наблюдения в требуемой среде. Статусы применяются к отдельным возможностям. Полную готовность широкого раздела по одному примеру не присваиваем.

| § | Подтверждено в локальной области | Оставшаяся граница | Задачи плана |
|---|---|---|---|
| [1](../specs/2026-12-15-planstage-core/model.md#storage) | [Обе раскладки, перенос ссылок, BOM и ручные блоки](../../../tests/e2e/core-document.test.mjs) | Частично. [inspectImport](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/layout.mjs#L146) предлагает ID и конфликты. Сохранение подтверждённой карты из UI одним действием отсутствует | 3, 6 |
| [2](../specs/2026-12-15-planstage-core/model.md#state) | [Байты, замысел и прогресс](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/document.mjs#L74), [повтор и восстановление](../../../tests/e2e/core-storage.test.mjs) | Частично. B03, сравнение в новом клоне зависит от доступности исходных снимков. Общая однократность не доказана локальным журналом | 3, 11 |
| [3 и 3.1](../specs/2026-12-15-planstage-core/model.md#requirements) | [Пять моментов синхронизации, отзыв и конфликт](../../../tests/e2e/core-planning-sync.test.mjs), [реальный CLI OpenSpec](../../../tests/e2e/core-planning-openspec.test.mjs) | Для неструктурированного Markdown охват остаётся неизвестным. Внешний источник — контракт и имитация. Нет полного цикла с отдельным сервисом | 4, 11 |
| [4](../specs/2026-12-15-planstage-core/model.md#planning) | [Схемы, процессы, зависимости и продолжение](../../../src/kernel/planning/preparation.mjs), [поиск и влияние](../../../tests/e2e/core-planning-authoring.test.mjs) | Частично. B03, B06, исследование и готовые узлы в UI доступны не в полном объёме | 3, 6 |
| [5 и 5.1](../specs/2026-12-15-planstage-core/execution.md#units) | [Преобразования](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/kernel/lifecycle.mjs#L42), [условия и размер](../../../src/kernel/decision/execution.mjs), [группировка поставки](../../../src/kernel/decision/delivery.mjs) | Частично. B04, B06. Данные оценки размера и внешней интеграции поступают от клиента | 4, 7, 10 |
| [6](../specs/2026-12-15-planstage-core/execution.md#authority) | [Владелец, делегат, назначения](../../../src/kernel/decision/authority.mjs), [клиент общего реестра](../../../src/kernel/decision/registry.mjs) | Нет испытания единого устойчивого сервиса с двумя независимыми клиентами и реальными личностями | 9–11 |
| [7](../specs/2026-12-15-planstage-core/assurance.md#review) | [Предмет, кворум, независимость, замечания и пересмотр](../../../src/kernel/decision/review.mjs) | Частично. B02, B03. Отдельно проверить решения внешнего рецензента и отзыв | 2, 3, 10 |
| [8](../specs/2026-12-15-planstage-core/execution.md#evidence) | [Кандидаты, выбор и замена](../../../src/kernel/decision/links.mjs), [локальный Git](../../../src/kernel/decision/git.mjs) | [Адаптер наблюдений](../../../src/kernel/decision/clients.mjs) потребляет доверенные ответы. Получение полного набора фактов GitLab и GitHub для v5 на сервисах не испытано | 9, 10 |
| [9](../specs/2026-12-15-planstage-core/assurance.md#checks) | [Анализ, выбор, исполнение и повтор](../../../tests/e2e/core-checks.test.mjs), [обязательства](../../../src/kernel/decision/obligations.mjs) | Частично. B05 и B06. Нужна проверка каждого типа с достаточным и недостаточным отчётом и каждого анализатора на границах области | 5, 6, 8 |
| [10](../specs/2026-12-15-planstage-core/assurance.md#lifecycle) | [Независимые состояния](../../../src/kernel/decision/axes.mjs), [поколения, возврат, протокол](../../../tests/e2e/core-app.test.mjs) | Частично. B02, B04. Независимое воспроизведение закрытия проверялось на переданных подтверждениях | 2, 4, 11 |
| [11 и 11.1](../specs/2026-12-15-planstage-core/interfaces.md#agents) | [Контекст](../../../src/kernel/context.mjs), [экспорт инструкций](../../../tests/e2e/core-clients.test.mjs), обнаружение в двух CLI Codex | [Desktop v5](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-desktop.mjs#L9) требует `confirmIntent` и `lookup` для отправки. [Системный адаптер](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/providers/codex-desktop.mjs#L186) даёт очередь, но не эту пару методов. `CODEX_VERSION` у установленной версии, `canPlan:false`. Отправка испытана лишь на имитации | 12 |
| [12](../specs/2026-12-15-planstage-core/interfaces.md#ui) | Общий вход API, CLI и локальный UI. [Ограничения сеанса и команды](../../../tests/e2e/core-ui.test.mjs) | Частично. B03, B05, B06 и B08. Нет доказательства равенства всех параметров и решений | 3, 5–7, 13 |
| [13](../specs/2026-12-15-planstage-core/workspace.md#workspace) | [Циклы, скрытые проекты](../../../tests/e2e/core-planning-authoring.test.mjs), [управляемые шаги и восстановление](../../../src/kernel/planning/updates.mjs) | Частично. B01. Обновление требует клиента с `observe/update/lookup`. Нет прогона смешанного пространства на сервисах | 1, 11 |
| [14](../specs/2026-12-15-planstage-core/workspace.md#extensions) | [Регистрация, порядок, зависимости и запрет](../../../src/kernel/extensions.mjs), [поставка типов](../../../tests/e2e/core-installed.test.mjs) | Частично и контракты. B02, B05, B07. Повтор в памяти не гарантирует однократность после перезапуска | 2, 5, 8, 11 |
| [15](../specs/2026-12-15-planstage-core/migration.md#compatibility) | [Сопоставление допуска](https://github.com/Krivega/planstage/blob/53fd799c1f94128bba9843e1812916e770487d0d/src/application/core-migration.mjs#L32), [два клона, обрывы записи и возврат прежним клиентом](../../../tests/e2e/core-legacy.test.mjs) | Синтетический второй участник не заменяет две подтверждённые личности. Нет изолированного прогона Vinteo с доверенным адаптером. Требуется повтор на точном составе кандидата | 9, 14 |

## Решение о следующем этапе

Сначала устранить B01–B05 и зафиксировать отрицательные сценарии на публичном API. Параллельно можно готовить изолированные стенды. После проверки паритета интерфейсов, внешних клиентов и характеристик повторить [все 15 строк готовности](../specs/2026-12-15-planstage-core/migration.md#qualification) на одном архиве. [Список недостающих внешних свидетельств](../../core-external-qualification.ru.md) сохраняет силу. Для допуска beta пока нет оснований.
