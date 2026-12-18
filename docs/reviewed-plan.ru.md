# План и этапы отдельными MR прямо в main

[Запустить пример](../examples/delivery/README.md#сначала-план-затем-этапы-в-main) · [Сравнить варианты](plan-delivery.ru.md) · [Приёмка](acceptance.md)

Выберите этот процесс, если команда хочет согласовать объём до начала разработки, а каждую часть можно безопасно выпускать по отдельности. Для незавершённых функций используйте флаг функции или сначала добавьте обратно совместимое изменение. Если промежуточный результат нельзя включать в main, лучше собирать этапы в [ветке эпика](plan-delivery.ru.md).

| MR | Откуда → куда | Что проверяют перед слиянием |
| --- | --- | --- |
| !10 | `plan/labels` → `main` | Только план и индекс. Согласованы границы, зависимости, критерии CHECK и откат |
| !11 | `labels/ST-01` → `main` | Первая самостоятельная часть и CHECK-01 |
| !12 | `labels/ST-02` → `main` | После !11 проверены его результат, вторая часть и CHECK-02 |
| !13 | `close/labels` → `main` | Если main защищена, отдельным MR сохраняют закрытый план, индекс и протокол |

В примере **два этапа реализации**. MR плана и оформления закрытия в их число не входят. Эпик и итоговое слияние эпика здесь не нужны.

## 1. Настройте проект один раз

В новом проекте с настроенным GitLab origin и веткой main выполните из корня следующие команды. В существующем проекте сначала проверьте настройки и не запускайте повторную инициализацию ради одного плана.

```sh
git fetch origin main
planstage init --schema-version 4 --non-interactive --schema standard --provider gitlab --branch main --agents none --dry-run
planstage init --schema-version 4 --non-interactive --schema standard --provider gitlab --branch main --agents none
```

Сохраните настройку в main до работы над планом. Для обычной команды подойдёт `standard`. Выберите `strict`, если обязательны трассировка требований, подтверждения и лимиты. В `lightweight` достаточно цели, границ, этапов и проверок. Во всех трёх схемах нужный фрагмент `.planstage/config.yaml` одинаков.

```yaml
version: 2
git:
  base: origin/main
  target: refs/heads/main
provider:
  type: gitlab
workflow:
  delivery: mr
  requireFinalAcceptance: true
```

В переносимых схемах PlanStage 0.16.0-alpha.5 вызов `create --schema-version 4` запишет в заголовок `schemaVersion: 4` и `strategy: { delivery: mr, target: main }`. Можно указать `--composition '{"strategy":{"delivery":"mr","target":"main"}}'` явно. Флаг `--base` выбирает исходную ссылку независимо от способа поставки.

**Четыре процесса в одном проекте.** Оставьте GitLab и MR базовым вариантом и добавьте [блок planDelivery](plan-delivery.ru.md#включите-выбор-в-проекте) для трёх дополнительных вариантов. Сохранённая стратегия каждого плана должна соответствовать правилам проекта и доверенным ограничениям. Для старого каталога сначала выполните [перенос](migration.md#catalog-migration).

## 2. Согласуйте план до реализации

```sh
git fetch origin main
git switch -c plan/labels origin/main
planstage create --schema-version 4 --name Подписи --slug labels --issue DEMO-4 --base origin/main --json
```

Сохраните из ответа `id` как `ID` и `path` как `PLAN_PATH`. Заполните разделы Markdown. Оба этапа начните с `Pending` и пустой поставкой. У ST-02 укажите зависимость от ST-01. Пример строк таблицы этапов выглядит так.

```md
| ST-01 | Сохранить | Нет | 1 | 0 | 1 | - | Pending |
| ST-02 | Отменить | ST-01 | 1 | 0 | 1 | - | Pending |
```

Добавьте CHECK-01 для ST-01 и CHECK-02 для ST-02. Проверьте проект плана и откройте в GitLab MR !10 из plan/labels в main.

```sh
planstage validate "$ID" --mode draft
git add -- "$PLAN_PATH" docs/plans/active/README.md
git diff --cached --stat
git commit -m "Plan the two labels"
git push -u origin plan/labels
```

Проверьте, что в MR нет реализации. Обсудите критерии, зависимости и риски, внесите правки в ту же ветку.

Для каждого MR нужны одобрение и успешный конвейер самого MR на исходном SHA. PlanStage проверяет `source: merge_request_event` и `ref: refs/merge-requests/<iid>/head`, где `<iid>` — номер MR. Успешный запуск `push` на том же SHA не подходит.

Настройте `glab` и задайте `PROJECT` равным доверенному HTTPS-адресу проекта из origin без суффикса `.git`. В командах ниже замените 10 на номер своего MR.

```sh
git fetch origin main
PLAN_HEAD=$(git rev-parse HEAD)
planstage change check --provider gitlab --project "$PROJECT" --number 10 \
  --target main --head "$PLAN_HEAD" --base "$(git rev-parse origin/main)" --json
```

Продолжайте только при `READY`. Если исходная ветка изменилась, заново проверьте её и получите одобрение. После слияния в GitLab задайте `PLAN_MERGED` по данным MR. Используйте SHA squash, иначе SHA коммита слияния, при fast-forward — SHA исходной вершины. Текущая вершина main уже может быть новее.

```sh
git fetch origin main
planstage change check --provider gitlab --project "$PROJECT" --number 10 \
  --target main --head "$PLAN_HEAD" --base "$(git rev-parse origin/main)" \
  --merged "$PLAN_MERGED" --json
git diff --exit-code "$PLAN_HEAD" origin/main -- "$PLAN_PATH"
```

Проверьте в ответе `status: READY` и исходную ветку `change.source`. При расхождении документа сверьте изменения до начала работы. Сохраните ID плана, путь, номер MR, проверенные SHA и результат согласования в доверенном CI.

**Граница проверки.** Для переносимых схем `change check` проверяет конкретный MR. Связь MR с согласованным документом и запрет начинать работу раньше обеспечивает команда или доверенный CI. `next --verified` проверяет зависимости этапов и не заменяет проверку !10. Параметры `requirePlanApproval` и `requirePlanMerge` в этих схемах дадут `PLAN_APPROVAL_UNKNOWN`. У [семейства enterprise](plan-delivery.ru.md#enterprise) для прямых MR обязателен явный выбор `--composition '{"strategy":{"delivery":"mr","target":"main"}}'`, если проект настроен на main. MR самого плана всегда направляйте в target. Для этапа используйте stageTarget.

## 3. Открывайте один MR на каждый этап

Начните ST-01 только после предыдущих проверок. Для каждого этапа берите свежую main, указывайте в описании MR ID плана, ST, ссылку на !10 и свой CHECK.

```sh
git switch -c labels/ST-01 origin/main
# Возьмите REV из поля revision первой команды.
planstage read "$ID" stages --json
planstage publish-basis "$ID" --revision "$REV" --project "$PROJECT" --json
planstage next "$ID" --verified --project "$PROJECT" --json
```

Ожидайте ST-01 и `READY`. Подтвердите контекст и [закрепите этап](plan-delivery.ru.md#продолжение-и-завершение) через `claim`. Выполните работу и проверки, отправьте ветку и откройте !11 в main. После ревью, успешного CI и слияния обновите origin/main. Проверьте !11 через `change check` с его номером, исходной вершиной и SHA слияния, как для !10. Создайте рабочую ветку для второго этапа и перенесите в неё факты о первом.

```sh
git fetch origin main
git switch -c labels/ST-02 origin/main
```

Пройдите `In progress` и `Review` через [запись с назначением](coordination.md#назначение-результат-и-передача). Через API с провайдером GitLab зарегистрируйте у ST-01 `!11 | Merged` с доказательствами для получившейся редакции. Освободите назначение, обновите CHECK-01 на `Passed` по результату проверки и заново опубликуйте редакцию со свежими доказательствами. Подготовьте `proof.json` по [примеру доказательств](plan-delivery.ru.md#что-записать-в-план-и-доказательства). Для ST-01 передайте `mergeRequests["ST-01"]` с номером 11, целью `main`, текущей вершиной main в `base`, исходной вершиной !11 в `head` и результатом слияния в `merged`. В записи CHECK укажите `source: gitlab` и `input`, равный `merged`. В [исполняемом примере](../examples/delivery/reviewed-plan.mjs) файл формируется автоматически.

```sh
planstage next "$ID" --verified --project "$PROJECT" --file proof.json --json
```

Перед реализацией ST-02 проверьте контекст и получите `READY` от `claim` с тем же файлом доказательств. Включите в !12 сведения о завершении ST-01 и изменения ST-02. При изменении объёма или критериев согласуйте поправку к плану до продолжения. Для независимых этапов допустимы параллельные MR от актуальной main, если зависимости и области изменений это позволяют.

## 4. Закройте план после последнего слияния

После слияния !12 обновите origin/main, проверьте слияние через `change check` и создайте ветку `close/labels` от обновлённой origin/main.

1. **До первой записи после слияния** обновите `base` у !11 и !12 до одного текущего SHA main. В `mergeRequests` оставьте только ST-01 и ST-02. Сохраните собственные `head` и `merged` каждого MR. Поле `epicRequest` не требуется.
2. Перед каждым `write` строки ST-02, включая переходы в `In progress` и `Review`, повторите проверки и соберите доказательства для текущей редакции. Уже здесь проверяется зависимость от ST-01. После каждой записи берите новые `localRevision` и `assignmentVersion`.
3. При регистрации `!12 | Merged` добавьте в тот же список `records` доказательства для будущей редакции с этой строкой. В самом запросе укажите текущую редакцию.
4. Освободите назначение, обновите CHECK-02 на `Passed` по результату проверки. Для полученной редакции заново проверьте оба SHA слияния, обновите журналы и записи и только затем выполните `publish-basis`. [Функция register](../examples/delivery/demo.mjs) показывает порядок вызовов.

Выполните [приёмку, просмотр и применение complete](plan-delivery.ru.md#продолжение-и-завершение) с `--project`. При `BLOCKED` или `UNKNOWN` устраните причину и повторите проверку. Для защищённой main сохраните перенос плана и протокол через !13. Если main продвинулась до принятия результата, проверьте актуальность подтверждений заново.
