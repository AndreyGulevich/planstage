# Подготовка плана и синхронизация требований

Модуль доступен через `import {corePlanning} from 'planstage'`. Он работает с планом версии 5 и возвращает решение версии 1. Для записи требуется `READY`. Недоступный обязательный источник даёт `UNKNOWN`. При подтверждённом конфликте итогом остаётся `BLOCKED`, даже если часть сведений неизвестна.

## Подготовка

[Состав документов по схемам и типам](core-configuration.ru.md#как-собрать-состав-плана) · [Готовый процесс команды](core-configuration.ru.md#как-добавить-правила-команды) · [Примеры планов](../examples/core/README.md)

Прикладной API `createPlanStageCore({root, sources, ...})` позволяет начать до создания плана. Вызов `api.read({action:'explore', query:'таймер'})` ищет разрешённые планы и правила в зарегистрированных источниках. Результат содержит `plans`, `rules`, `decisions`, `alternatives` и `questions`. Для уже принятых решений поиск учитывает и завершённые планы. У правила есть ID источника, у текстов из плана есть ID плана и раздел. Поле `partial` отмечает неполноту ответа, `unavailable` перечисляет недоступные для поиска источники. Поиск ничего не записывает.

В просмотре `propose` и `revise` поле `proposal` собирает цель, границы, варианты, вопросы, риски и дельты. После сохранения черновика запрос `api.read({action:'continue',id})` возвращает в `nextNodes` только незавершённые узлы с готовыми предшественниками. В просмотре `revise` поле `impact` перечисляет затронутые документы, зависимости, проверки и решения вместе с областью повторного ревью. При изменении цели `impact.suggestion` предлагает связанный план через `follow-up`.

`corePlanning.planningStatus({plan,policy,facts})` ничего не записывает. Проверяйте `structure.status` при сохранении черновика и общий `status` при активации. В `next` перечислены готовые к заполнению узлы. В `nodes` есть редакции, доступность предшественников и результат проверки. Флажки исполнения сами по себе не подтверждают подготовку.

| Процесс | Порядок |
| --- | --- |
| quick | Цель и исполняемые единицы с названием и критерием |
| guided | research, questions, tasks |
| spec-driven | proposal, затем параллельно requirements и design, после обоих tasks |
| superpowers | research, options, design с согласованием, implementation, tasks |
| Именованный процесс | Узлы из `policy.workflows[имя].nodes` |

Для `superpowers` используйте [практикум по согласованию решения](core-superpowers.ru.md) и [пример standard + feature](../examples/core/superpowers/core.yaml). Редакцию узла берут из `planning.nodes` ответа `status` или `continue`. В прикладном API доверенный `observe` передаёт решение в `planning.approvals.design`. При прямом вызове `corePlanning.planningStatus` та же запись находится в `facts.approvals.design`. Успешное `review` документа не снимает `PLANNING_APPROVAL`. После изменения входов узла запросите согласие с новой редакцией.

`plan.documents` содержит по ID строку либо объект с `text` и именованными `sections`. У задач используется `plan.units`. Узел задают поля `id`, `role`, `dependsOn`, `sections`, `approval`, `skipIf`. Неизвестная ссылка, повтор и цикл считаются ошибками структуры. Для пропуска требуется одновременно `facts.conditions[skipIf] === true` и `facts.skips[id] = {revision, reason}`. Согласование задаётся через `facts.approvals[id] = {revision, approved:true}`. Отзыв и изменение входов делают согласование неприменимым. Эти факты поставляет доверенный интегратор.

Без настроек действуют lightweight, feature и quick. Схема standard дополнительно требует scope, architecture, risks, requirements. Схема strict добавляет traceability, evidence и limits. У enterprise свой набор разделов. Типы bugfix, migration, refactoring и research добавляют соответственно reproduction, rollback, invariants и questions. Можно расширять определения в `policy.schemas` и `policy.types`.

Шаблон выбирается по `node.template` либо роли из `policy.templates`. Подстановка поддерживает `{{goal}}`, `{{title}}`, `{{id}}`, `{{project}}` и `{{role}}`. Она даёт начальный текст для автора. Узел проверяет фактические данные документа и перечисленные в `inputs` документы. Именованному критерию `criterion` соответствует `facts.criteria[имя] = {revision,passed:true,proof}`. Отзыв и изменение входов аннулируют результат проверки. Схема enterprise требует структурированный список CHECK даже при наличии текстового раздела о проверках.

```yaml
schemas:
  service:
    extends: standard
    documents:
      - id: operations
        sections: [monitoring, rollback]
workflows:
  incident:
    nodes:
      - {id: study, role: research, skipIf: knownCause}
      - {id: fix, role: design, dependsOn: [study], approval: true, template: repair}
      - {id: tasks, dependsOn: [fix]}
templates:
  repair: "Решение для {{goal}}"
```

## Изменение правила

Небольшой источник native представляет собой YAML-документ с массивом `rules`. Для этого примера в нём уже должно быть правило из `delta.base`. В плане должны существовать исполняемая единица T-01 и проверка C-01.

```js
const rule = seconds => ({
  id: 'timer', area: 'session', text: 'Ожидать ' + seconds + ' секунд',
  scenarios: [{id:'active', when:'Есть сигнал активности', then:'Сеанс продолжается'}]
})
const delta = {
  id:'update-timer', source:'main', area:'session', rule:'timer',
  operation:'MODIFIED', base:rule(30), proposed:rule(60),
  reason:'Нестабильное подключение', units:['T-01'], checks:['C-01']
}
const source = corePlanning.createRequirements({
  root, project:plan.project, sources:{main:{type:'native',path:'docs/rules.yaml'}},
  authorize
})
const input = {plan, policy, facts, delta, actor, operationId}
const view = await source.preview(input)
if (view.status === 'READY' && view.digest && confirmedDigest === view.digest) {
  const result = await source.apply({...input, digest:confirmedDigest})
  if (result.status === 'READY') {
    const actual = await source.reconcile(input)
    if (actual.status === 'READY' && actual.synchronized === true) {
      facts.synchronized[delta.id] = {revision:actual.revision, confirmed:true}
    }
  }
}
```

Дельту включают в `plan.requirements` до просмотра. Текущую личность, подтверждённый отпечаток просмотра и основание события получает приложение. `authorize(input)` должно заново проверить полномочия и вернуть строго `true`. Наличие события само по себе прав не даёт. Просмотр без ID операции доступен для предварительной сверки и не даёт отпечатка записи. У повторного запроса сохраняются исходные ID операции, субъект, данные и отпечаток просмотра. Запись проходит через общий журнал проекта. Внешний клиент обеспечивает условную запись и межклоновую защиту от повторов.

Доступные методы источника включают `capabilities(source)`, `search({source,area,query,active})`, `read({source,area,rule})`, `resolve`, `preview`, `apply` и `reconcile`. Сравнение возвращает `base`, `current`, `proposed`, ссылки и точные локальные правки в `patches`. При совпадении текущего и предложенного состояния повторная правка не нужна. При изменении соседнего правила нужен свежий просмотр. Конфликт 30 → 90 против 30 → 60 оставляет исходник без изменений.

| Операция | Обязательные условия |
| --- | --- |
| ADDED | Свободный ключ и `base:null` |
| MODIFIED | Полное правило. В native пропавшие сценарии перечисляют в `removedScenarios` |
| REMOVED | `proposed:null`, причина, `transition`, `absenceCheck`. В native не должно оставаться ссылок потребителей |
| RENAMED | `toName`, прежние ID и поведение |
| MOVED | `toArea`, сохранение поведения. В native меняются и `refs` вида `{area,id}` |

Для реализации проверяются `facts.implementations[delta.id] = {revision, scenarios:[{id,check,verified:true,proof}]}`. Прикладное приложение получает эти данные из `observe(...).planning.implementations`. Используйте `revision` из `planning.sync` для того же правила, дельты, набора CHECK и поколения плана. Для единственной проверки её ID можно опустить. Без применимых подтверждений каждого сценария `implementation.status` остаётся `UNKNOWN`, закрытие недоступно. Функция `corePlanning.deltaCoverage(delta,plan,{policy,type,implementation,checks,now})` возвращает причины с ID правила, дельты и сценария. Для проекта без изменений поведения с обязательными требованиями предусмотрено `plan.noDeltaReason`.

Для REMOVED требуется существующий `absenceCheck` из `delta.checks`. Он обязателен при итоговой проверке, даже когда его исходное описание содержит `required:false`. До изменения источника нужен актуальный успешный результат `verify`. Если запись выполнена извне, сверка тоже требует этого подтверждения. При прямом использовании адаптера доверенный интегратор передаёт проверенный `facts.checks` со статусом READY и ID в `passed`.

## Момент синхронизации

Приоритет выбора идёт от `delta.sync` через `plan.sync` к `policy.requirements.sync`. По умолчанию применяется complete. Список `policy.requirements.allowed` ограничивает выбор. Для manual требуется `policy.requirements.manual: true`, для stage нужна связь с исполняемым этапом `delta.stage`, для delivery нужна обязательная цель, для acceptance требуется положительная приёмка, для complete нужна проверяемая операция завершения. В `policy.requirements.events` можно описать зависимости событий через `require`. Недостижимое событие или цикл дают `SYNC_UNREACHABLE`.

В `planningStatus(...).sync` есть `{id,mode,revision,state}`. Достижимое событие ожидается в состоянии pending. Для прямого адаптера подтверждение имеет вид `facts.events[id] = {mode,subject,revision,generation,target,proof,confirmed:true}`. Укажите предмет `plan` либо ID конкретной единицы, для поставки обязательна цель. Только совпадение всех условий даёт due. Значение synchronized следует передавать после успешной сверки с источником.

Прикладной API вычисляет событие заново. Для `manual`, `stage`, `delivery` и `acceptance` используйте `api.preview({action:'sync',id,delta:'update-timer'})`. Право `sync` проверяется отдельно и для черновиков. Подготовленные правки этапа видны в `planning.sync[].preparation`, запись возможна после его завершения. При поставке требуется доказательство для выбранной цели, при приёмке нужен полный кворум для `delta.scope` (ID задачи, этапа или `plan`). При неудачной записи решение приёмки сохраняется.

В режиме `complete` все недостающие правки просматривают и подтверждают вместе с завершением. Отдельная команда `sync` для такого режима недоступна. В `syncSteps` видны ID шагов и точные локальные правки. Протокол создаётся после повторной сверки источников. При потере ответа повторите исходный `apply` с теми же данными, ID и отпечатком. Внешний клиент проверяет исполнение шага через `lookup`. Неизвестный исход удерживает завершение до сверки. Для источников только для чтения и OpenSpec сначала примените изменение у владельца, затем повторите просмотр завершения.

## Подключение источников

- `{type:'markdown',path:'docs/rules.md',anchors:{timer:'Timeout'}}` поддерживает добавление нового раздела второго уровня в существующий документ и MODIFIED по единственному непустому разделу. В base и proposed передают текст тела без заголовка. Покрытие сценариями остаётся неизвестным. Для обязательного подтверждения поведения одного такого документа недостаточно.
- `{type:'openspec',path:'openspec',version:'2.4.1',names:{timer:'Session timeout'}}` использует проверенную интегратором версию и карту имён. Снимки содержат полный блок с `### Requirement:`. MODIFIED сохраняет все прежние имена сценариев даже при разрешении удаления в PlanStage. Экспорт создаёт активную дельту в `changes/<id>/specs/<area>/spec.md`. MOVED даёт согласованные REMOVED и ADDED. Пользовательский текст существующей отличающейся дельты защищён от перезаписи. Архивацию запускают отдельно. После неё `reconcile` повторно читает действующее правило.
- `{type:'external',write:true}` требует доверенного клиента с тем же ID, что у источника. Метод `read` возвращает `{current,version}`, `apply` получает `{project,actor,operationId,fingerprint,delta,expectedVersion}`, `lookup` сверяет исход операции по тому же ключу. Успешный исход имеет `status:'applied'`. При потере ответа клиент проверяет журнал и читает правило повторно. При неизвестном исходе запись не повторяется. Для поиска предоставляют `search`.
- Настройка `write:false` оставляет доступными просмотр и сверку. Экспорт не подтверждает синхронизацию.

Для источника `main` передайте один и тот же клиент через `clients.main` при прямом вызове и через `requirementClients.main` в прикладном API. При путанице в именах поиск может показать источник как недоступный.

```js
import { corePlanning, createPlanStageCore } from 'planstage'

export function connectRules(root, client) {
  const sources = { main: { type: 'external', write: true } }
  const direct = corePlanning.createRequirements({ root, sources, clients: { main: client } })
  const api = createPlanStageCore({ root, sources, requirementClients: { main: client } })
  return { direct, api }
}
```

Для проверки подключения вызовите `await direct.search({source:'main',query:'timer'})` и `await api.read({action:'explore',query:'timer'})`. Сверьте `matches` первого ответа и `rules` второго, проверьте `unavailable`.

## Межпроектные зависимости

`corePlanning.evaluateWorkspace({projects,bindings,links,subject,evidence,policy,now})` принимает локальные регистрации и доверенные снимки отдельно от общих описаний проектов. Предмет связи имеет поля `{project,plan,kind,id}`. Связь задают `{from,to,type,condition}`. Для depends-on и обратной blocks условие может требовать published, accepted, closed, implemented, delivered или verified. Поддерживаются прослеживаемость, иерархия, замены, конфликты и справочные связи. Циклы возвращаются с путём. Для проверяемого предмета недоступность несвязанного проекта видна в обзоре без блокировки работы.

Передайте `plans:[{project,id,units}]` либо `projects[].plans` для проверки циклов через закрытие. Прикладной API добавляет текущий план сам. Обязательные единицы участвуют в ожидании закрытия, снятые и необязательные исключены. Ожидание опубликованного контракта допускает открытый план владельца. Закрытые для чтения проекты с `access:false` учитываются в общем количестве. Сведения о них, обратные связи и путь через закрытый проект не выдаются. Затронутый потребитель видит неподтверждённое условие.

Инструмент `api.tools({tool:'workspace',mode:'inspect'})` получает доверенный снимок из `options.workspace({project,actor})`. Вариант `manual` использует переданные данные, `observe` и `managed` могут опросить `options.workspaceClients[id]`. Только `managed` допускает `mode:'preview'` со списком `steps`, затем `mode:'apply'` и `mode:'recover'` с тем же списком, `operationId` и `digest`. Право `updateWorkspace`, ограничения проектов и неизменность привязок проверяются перед записью. Настройки и локальные корни выбирает интегратор.

Для `published` приложите к предмету в `evidence` поля `{generation,revision,published:true,verified:true,source,proof}`. На связи можно закрепить поколение или редакцию, указать цель, контракт и проверенные входы. По умолчанию новое поколение черновика не отменяет прежний опубликованный результат. Для обязательного закрытия нужен снимок `closed:true` с `closure:{plan,receipt,checksum,proof}`. Проверка использует политику владельца и обязательную независимость обеих сторон. Для протокола с `basis` передайте [полное независимое подтверждение](core-decisions.ru.md#независимое-подтверждение-закрытия) в `closure.proof`, когда оно обязательно. Одного флага независимости недостаточно.

На связи `current:true` требует действующую редакцию последнего поколения. На записи `evidence` необязательный признак `current:true` указывает, какую редакцию подтверждает доверенный источник. Для одной редакции признак можно опустить. При нескольких редакциях одного поколения без однозначного указателя ответ будет `UNKNOWN / DEPENDENCY_AMBIGUOUS`. Время наблюдения, имя редакции и порядок получения записей не определяют новизну. Противоречивые указатели или разные источники и ссылки на доказательства одной выбранной редакции дают `BLOCKED / DEPENDENCY_CONFLICT`. Повтор того же свидетельства допустим.

Если источник пометил `v2` действующей и отозвал её, запрос действующей версии блокируется даже при наличии опубликованной `v1`. Если доказательство недоступно и других причин отказа нет, результат остаётся неизвестным. Если одновременно подтверждён запрет, итог будет `BLOCKED`, а в ответе сохранятся обе причины. Связь с `revision:'v1'` без требования актуальности проверяет именно `v1`. При совмещении обоих ограничений должны выполняться оба.

В `basis` входят проект, план, вид и ID предмета, условие, поколение, редакция, источник и ссылка на подтверждение. Для разрешённого `begin` эти данные доступны в `status.eligible[].decisions.begin.workspaceBasis`, в `evaluate.workspaceBasis` и в `decision.workspaceBasis` ответов `preview` и `apply`. При успешной активации черновика `evaluate`, `preview` и `apply` возвращают основание в тех же полях. Перед записью основание проверяется заново. При его смене нужен новый просмотр.

Регистрация имеет форму `{project,root,copy,source,scopes}`. Описания проектов используют `{id,copy,source,scope}`. Локальные корни выбирает доверенный интегратор. Передавайте `revisions` предыдущего просмотра как `expected` перед действием. Нельзя брать привязки, факты, клиентов или разрешения из файла чужой ветки.

`corePlanning.createWorkspaceUpdates({root,project,bindings,clients,authorize})` предоставляет отдельные `preview` и `apply` для управляемого обновления. Передают `{actor,operationId,projects,steps:[{id,project,target,expected,revision}]}`, затем добавляют подтверждённый digest. Каждый проект имеет свой клиент с методами `observe`, `update`, `lookup`. Наблюдение сообщает исходную revision, следующую next, источник source, цель target и признаки clean и fastForward. Клиент обязан условно обновлять чистую ветку только при прямом продвижении и сохранять результат по дочернему ID. При частичном успехе ответ содержит completed. Для продолжения используется тот же запрос. Только подтверждённое отсутствие шага у исполнителя (`status:'absent'`) допускает его выполнение. Неизвестный ответ останавливает продолжение.

## Проверка на отдельной копии OpenSpec

Обычную проверку адаптеров выполняют после сборки командой `node --test tests/e2e/core-planning*.test.mjs`. Для штатных команд OpenSpec 2.4.1 нужен соседний репозиторий этой версии и доступные в локальном кэше зависимости.

```sh
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C ../OpenSpec archive HEAD | tar -xf - -C "$tmp"
export OPENSPEC_TELEMETRY=0 OPENSPEC_NO_UPDATE_CHECK=1 DO_NOT_TRACK=1
(cd "$tmp" && npm_config_offline=true pnpm install --frozen-lockfile --ignore-scripts --prefer-offline && node build.js)
npm run build
PLANSTAGE_OPENSPEC_CLI="$tmp/bin/openspec.js" node --test tests/e2e/core-planning*.test.mjs
```

Временные проекты проверяют переход 30 → 60, оба сценария, пользовательский текст и архив. Отдельно проверяются удаление и переименование сценария. В каждом отрицательном примере обе команды должны завершиться ошибкой и сохранить все файлы. Проверка внешнего источника использует отдельное файловое хранилище через клиент API. Управляемое обновление проверяется на локальных клиентах без подключения к серверам.
