# Подготовка плана и синхронизация требований

Модуль доступен через `import {corePlanning} from 'planstage'`. Он работает с планом версии 5 и возвращает решение версии 1. Для записи требуется `READY`. Недоступный обязательный источник даёт `UNKNOWN`. При подтверждённом конфликте итогом остаётся `BLOCKED`, даже если часть сведений неизвестна.

## Подготовка

`corePlanning.planningStatus({plan,policy,facts})` ничего не записывает. Проверяйте `structure.status` при сохранении черновика и общий `status` при активации. В `next` перечислены готовые к заполнению узлы. В `nodes` есть редакции, доступность предшественников и результат проверки. Флажки исполнения сами по себе не подтверждают подготовку.

| Процесс | Порядок |
| --- | --- |
| quick | Цель и исполняемые единицы с названием и критерием |
| guided | research, questions, tasks |
| spec-driven | proposal, затем параллельно requirements и design, после обоих tasks |
| superpowers | research, options, design с согласованием, implementation, tasks |
| Именованный процесс | Узлы из `policy.workflows[имя].nodes` |

`plan.documents` содержит по ID строку либо объект с `text` и именованными `sections`. У задач используется `plan.units`. Узел задают поля `id`, `role`, `dependsOn`, `sections`, `approval`, `skipIf`. Неизвестная ссылка, повтор и цикл считаются ошибками структуры. Для пропуска требуется одновременно `facts.conditions[skipIf] === true` и `facts.skips[id] = {revision, reason}`. Согласование задаётся через `facts.approvals[id] = {revision, approved:true}`. Отзыв и изменение входов делают согласование неприменимым. Эти факты поставляет доверенный интегратор.

Без настроек действуют lightweight, feature и quick. Схема standard дополнительно требует scope, architecture, risks, requirements. Схема strict добавляет traceability, evidence и limits. У enterprise свой набор разделов. Типы bugfix, migration, refactoring и research добавляют соответственно reproduction, rollback, invariants и questions. Можно расширять определения в `policy.schemas` и `policy.types`.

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
      - {id: fix, role: design, dependsOn: [study], approval: true}
      - {id: tasks, dependsOn: [fix]}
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

Для реализации проверяются `facts.implementations[delta.id] = {revision, scenarios:[{id,verified,proof}]}`. Без применимых подтверждений `implementation.status` остаётся `UNKNOWN`. Удаление подтверждается проверкой отсутствия прежнего поведения. Для проекта без изменений поведения с обязательными требованиями предусмотрено `plan.noDeltaReason`.

## Момент синхронизации

Приоритет выбора идёт от `delta.sync` через `plan.sync` к `policy.requirements.sync`. По умолчанию применяется complete. Список `policy.requirements.allowed` ограничивает выбор. Для manual требуется `policy.requirements.manual: true`, для stage нужна связь с исполняемым этапом `delta.stage`, для delivery нужна обязательная цель, для acceptance требуется положительная приёмка, для complete нужна проверяемая операция завершения. В `policy.requirements.events` можно описать зависимости событий через `require`. Недостижимое событие или цикл дают `SYNC_UNREACHABLE`.

В `planningStatus(...).sync` есть `{id,mode,revision,state}`. Достижимое событие ожидается в состоянии pending. После подтверждения интегратор передаёт `facts.events[id] = {mode,revision,confirmed:true}`, что переводит дельту в due. Значение synchronized следует передавать только после успешной сверки с источником. При изменении правила повторяйте сверку. Применённую приёмку и незавершённую синхронизацию учитывайте раздельно.

## Подключение источников

- `{type:'markdown',path:'docs/rules.md',anchors:{timer:'Timeout'}}` поддерживает MODIFIED по единственному непустому разделу. В base и proposed передают текст тела без заголовка. Покрытие сценариями остаётся неизвестным.
- `{type:'openspec',path:'openspec',version:'2.4.1',names:{timer:'Session timeout'}}` использует проверенную интегратором версию и карту имён. Снимки содержат полный блок с `### Requirement:`. MODIFIED сохраняет все прежние имена сценариев даже при разрешении удаления в PlanStage. Экспорт создаёт активную дельту в `changes/<id>/specs/<area>/spec.md`. MOVED даёт согласованные REMOVED и ADDED. Пользовательский текст существующей отличающейся дельты защищён от перезаписи. Архивацию запускают отдельно. После неё `reconcile` повторно читает действующее правило.
- `{type:'external',write:true}` требует доверенного объекта `clients[идентификатор]`. Метод `read` возвращает `{current,version}`, `apply` получает `{project,actor,operationId,fingerprint,delta,expectedVersion}`, `lookup` сверяет исход операции по тому же ключу. Успешный исход имеет `status:'applied'`. При потере ответа клиент проверяет журнал и читает правило повторно. При неизвестном исходе запись не повторяется. Для поиска предоставляют `search`.
- Настройка `write:false` оставляет доступными просмотр и сверку. Экспорт не подтверждает синхронизацию.

## Межпроектные зависимости

`corePlanning.evaluateWorkspace({projects,bindings,links,subject,evidence,policy,now})` принимает локальные регистрации и доверенные снимки отдельно от общих описаний проектов. Предмет связи имеет поля `{project,plan,kind,id}`. Связь задают `{from,to,type,condition}`. Для depends-on и обратной blocks условие может требовать published, accepted, closed, implemented, delivered или verified. Поддерживаются прослеживаемость, иерархия, замены, конфликты и справочные связи. Циклы возвращаются с путём. Для проверяемого предмета недоступность несвязанного проекта видна в обзоре без блокировки работы.

Для published приложите к снимку предмета `{generation,revision,published:true,verified:true,source,proof}`. Необязательное закрытие открытого плана не проверяется. Можно закрепить поколение или редакцию, запросить `current:true`, указать цель, контракт и проверенные входы. Применимое основание возвращается в `basis`. Отзыв, откат, несовместимость или расхождение блокируют зависимое действие. Для закрытия нужен снимок `closed:true` с `closure:{plan,receipt,checksum,proof}`. Проверка использует политику владельца и обязательную независимость обеих сторон. Один флаг независимости не заменяет проверку протокола.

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
