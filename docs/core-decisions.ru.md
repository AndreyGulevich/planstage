# Решения PlanStage 5

`coreDecision.decide` отвечает на вопрос, разрешено ли действие на заданном снимке. Вызывающая сторона передаёт уже проверенные модель, политику, личность, наблюдения и время. Изменения хранилища проводит приложение через просмотр и применение. Сама оценка не читает файлы, не проверяет токены и не вызывает сеть.

```js
import { coreDecision } from 'planstage'

const policy = { coordination: { mode: 'single-owner', identity: 'local' } }
const result = coreDecision.decide({
  plan, policy, action: 'implement', unit: 'ST-01',
  actor: { id: 'alice', source: 'local' },
  facts: { owner: acceptedOwner },
  now: '2026-03-10T12:00:00Z'
})
if (result.status !== 'READY') console.log(result.reasons)
```

В этом примере `acceptedOwner` приходит из доверенного журнала первоначального принятия. В нём сохранены `id`, `generation` плана и `revision`, вычисленная через `coreDecision.decisionRevision(plan)` **при принятии**. Не пересчитывайте свидетельство из текущего файла при проверке. Редакция замысла стабильна при изменении прогресса и раскладки. Полный отпечаток допуска `fingerprint` учитывает модель, личность, политику, наблюдения и результат. Время влияет на проверку сроков. Перед эффектом соберите новый снимок и повторите решение.

Результат содержит версию 1, предмет, действие, `revision`, `policyDigest`, `coordination`, `reasons`, `warnings` и `status`. Только `READY` разрешает действие. Подтверждённый отказ даёт `BLOCKED`, недоступность обязательных данных даёт `UNKNOWN`. При сочетании видны обе причины и действует запрет. Для обязательного наблюдения отсутствие поля означает недоступность, `null` означает подтверждённое отсутствие. Пустой полный список не даёт обязательного согласования. Неполные списки отметьте через `reviewsComplete: false`, `approvalsComplete: false` или `deliveriesComplete: false`.

## Кто может действовать

- `policy.coordination.mode` принимает `none`, `single-owner`, `self`, `planned`, `coordinator` или `custom`. У последнего укажите базовое правило `assignment`. Для планового назначения используйте `planned: { A: 'alice' }`, для координаторов — `coordinators: ['alice']`. Поле `permissions` ограничивает каждое действие списком ID. В удостоверении список `actions` дополнительно сужает права.
- Локальная личность пригодна в доверенном каталоге. При необходимости задайте `workspace` у привязки и исполнителя. Для `github`, `gitlab` и `external` проверяются совпадение `server` и `project`, полномочия `authorized`, срок и отзыв. У внешнего владельца в принятой записи также нужны `source`, `server` и `project`. Внешнему адаптеру `external` нужны `expiresAt` и `revoked: false`.
- Поле `kind` различает человека и агента. Когда внешний канал подтверждает только аккаунт владельца, передайте выданное независимым каналом `facts.ownerConfirmation` с полями `id, authorized, operationId, preview, used: false` и совпадающие `facts.operationId`, `facts.preview` (SHA-256). Одноразовость обеспечивает доверенный журнал. Локальное имя не обеспечивает изоляции человека от агента.
- Делегирование выключено по умолчанию. При `agents`, `team` или `explicit` нужен элемент `facts.delegations` с полями `from, to, generation, ownershipGeneration, unit, actions, expiresAt`. Для команды задайте список `coordination.team`. Агент не передаёт владение. `transferOwnership({plan,policy,actor,facts,successor,reason,now})` проверяет согласование `facts.transfer` с текущей редакцией, политикой, `from`, `to` и поколением владения. При успехе сохраните возвращённый `owner` условной записью, поколение владения увеличено.
- Для `implement`, `resume`, `claim` действуют условия предков и зависимости, `execution.order` равен `parallel` или `sequential`. Ограничения размера задаются отдельно, например `execution.size.task = {mode:'hard', limit:100}`. Доверенный снимок `facts.sizes.A` содержит `added` и `deleted`, а при режиме `custom` — `allowed`. Режим `warn` выдаёт предупреждение.

## Резервы и гонки

`registry` равен `none`, `local`, `shared` или `external`. При обязательном захвате нужен реестр. Для `exclusivity` доступны `none`, `advisory`, `stage`, `task`, `files`. Последний проверяет нормализованные относительные пути и вложенные каталоги в пределах реестра. За подтверждение реальных границ путей и привязку рабочей копии отвечает адаптер проекта. Число одновременных резервов ограничивает `limit`.

`registerAssignment` получает вход решения, `operationId`, `expectedVersion` и для `assign` проверенный объект `assignee`. Используйте `claim` для захвата и `release` для освобождения. Начальный снимок `facts.registry = {version:0, entries:[]}`. При первом успехе возвращается новый `registry` со следующей версией. Применяйте его атомарно только при совпадении ожидаемой версии. При точном повторе после проверки права чтения возвращается исходный результат с `replayed: true`, без записи. Другой субъект, действие или предмет с тем же ID получает `OPERATION_CONFLICT`.

`createSharedRegistryClient({address,auth,scope,transport})` предоставляет асинхронные `read()`, `apply(input)` и `lookup(input)`. Транспорт получает `{address,auth,request}` и возвращает разобранный ответ. Запрос изменения содержит `project, plan, generation, unit, action, operationId, expectedVersion, preview`, для назначения ещё ID `assignee`. При потере ответа запросите исход по исходным аргументам. Не освобождайте резерв из-за недоступности сервиса.

На стороне сервиса после аутентификации вызовите `registryRequest({registry,request,scope,context})` под общей блокировкой. Сервис сам формирует `context`, включая исполнителя, получателя назначения, план, политику и наблюдения. При наличии `result.registry` надёжно сохраните его вместе с журналом. Клиенту отправьте только `result.response`. Транспорт и сервер предоставляет интегратор. В тестах два клиента обращаются по HTTP к отдельному локальному процессу с файловым хранением. Проверяются пропажа ответа после записи, перезапуск, повтор, недоступность и гонка за последнюю позицию.

## Ревью, доставка и приёмка

`review.plan` и `review.rules` задают обязательность, `sources`, `subject`, `type`, `quorum`, `independent`, `requireMerge` и применимые `actions`. Для подтверждений используйте данные текущего доверенного источника. Пример записи в `facts.reviews` или `facts.acceptances` приведён ниже.

```js
const approval = {
  source: 'user', id: 'alice', subject: 'plan',
  revision: coreDecision.decisionRevision(acceptedPlan),
  policyDigest: coreDecision.decisionPolicyDigest(acceptedPolicy),
  decision: 'approved', authorized: true
}
```

При отдельной области передайте её отпечаток в `facts.subjectRevisions[subject]`. Для независимости нужны полный список `facts.authors` и `independent: true`, для агента — `reportVerified: true`. Псевдонимы сопоставляются по `principal`. Связывайте приёмку конкретного результата через `facts.result` и одноимённое поле решения. Предыдущие решения сохраняйте отдельно либо явно отмечайте `superseded`. Функция `reviewImpact` принимает `mode`, `changed`, старый и новый графы `before, after` с массивами пар `edges` и признаками `complete`. При неполном графе пересматривается план целиком.

`deliveryDecision` проверяет снимок поставки. По умолчанию внешняя поставка не требуется. Задайте `policy.delivery` с `strategy, provider, target`. Стратегия `plan` требует одного общего результата, `stage` — раздельных, `group` — явного разбиения `groups`, `incremental` — упорядоченных `parts`, `manual` — разрешённых свидетелей. У внешнего источника задайте `server`. Список `facts.deliveries` содержит объекты с полями `id, source, project, plan, units, revision, policyDigest, target, author, authorized, input, output, observedAt, complete, revoked`. Для автоматической поставки нужны `integrated` и `preserved`. После squash или rebase проверяется `contentVerified`. Для внешней системы нужны проверенный автор, полный результат чтения и подтверждения требуемых заданий на итоговой редакции. При неоднозначности используйте `facts.links` со стабильным ID выбора. Для действия `deliver` внешнее разрешение `facts.deliveryPermission` передаётся отдельно.

`registerDecisionClients({github: {project,server,identity,deliveries}}).observe(input)` вызывает только явно переданные функции, возвращает нормализованные `actor` и `facts`. Проверку подписи, подлинности сервера, токена, состава страниц и привязки результата к проекту выполняет соответствующий клиент. Допускаются другие настроенные источники. Для прямого коммита `localGitEvidence({git,link,now})` получает доверенную ссылку с полным хешем в `id`, веткой `target` и списком файлов `paths`. Адаптер `git(...args)` работает в проверенном корне без оболочки, возвращает текст, сохраняет нулевые разделители и сообщает об ошибках. Проверяются достижимость, включение путей в изменение и равенство объектов дерева на цели. Изменённое содержимое требует повторной проверки. Пользователь Git не удостоверяет личность.

`assessmentDecision` разделяет готовность `accept` и решение `complete`. Режимы `none` и `automatic` не требуют отдельного предварительного акта, `manual`, `agent`, `independent` и `external` проверяют подтверждения соответствующего источника. В `combined` обязательны все группы `acceptance.approvals`. Закрытие требует выполнения обязательных листьев, проверок и применимых условий. Для `checks`, `verification`, `release`, `deployment`, `planning` и `sync` используйте отдельные доверенные итоги с `status`. Для свидетельства с контрольной суммой передайте содержимое журнала в `facts.logs[id]`. Исключения применяются к разрешённым условиям через `acceptance.exceptions`, с действующим решением и основанием в `facts.exceptions`.

`verifyClosure({plan,policy,receipt,checksum,proof,now,requireIndependent})` проверяет протокол формата 1 и его SHA-256. При независимом закрытии проверяющий вне изменяемой ветки должен воспроизвести результат и сверить изменение. Передайте действующее подтверждение `{checksum,id,authorized:true,independent:true,reproduced:true,revoked:false}` из доверенного источника. Недоступность и отзыв запрещают зависимое действие, история сохраняется. Самостоятельно пересчитанная сумма не доказывает независимость.

## Воспроизведение

```sh
npm run build
node --test tests/e2e/core-decision.test.mjs
```

Локальные Git и HTTP проверяются во временных каталогах. GitLab, GitHub и внешний провайдер представлены проверяемыми снимками и переданными функциями. Доступ к реальным серверам и реальная независимая приёмка требуют отдельных испытаний.
