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
planstage init --non-interactive --schema standard --provider gitlab --branch main --agents none --dry-run
planstage init --non-interactive --schema standard --provider gitlab --branch main --agents none
```

Сохраните настройку в main до работы над планом. Для обычной команды подойдёт `standard`. Выберите `strict`, если обязательны трассировка требований, подтверждения и лимиты. В `lightweight` достаточно цели, границ, этапов и проверок. Во всех трёх схемах нужный фрагмент `.planstage/config.yaml` одинаков.

```yaml
git:
  base: origin/main
  target: refs/heads/main
provider:
  type: gitlab
workflow:
  delivery: mr
  requireFinalAcceptance: true
```

В переносимых схемах PlanStage 0.4.2 MR прямо в main задаются **правилами проекта для документов v1**. Вызывайте `create` без `--delivery`, `--epic` и `--epic-merge`. Комбинация `--delivery mr --target main` без эпика не поддерживается. `--base` выбирает исходную ссылку, способ поставки от неё не зависит.

**Четыре процесса в одном проекте.** Для нового проекта оставьте GitLab и MR базовым вариантом и добавьте [блок planDelivery](plan-delivery.ru.md#включите-выбор-в-проекте) для трёх явных вариантов v2. Не меняйте эти настройки перед каждым планом. Если действующие v1 используют локальные коммиты, переход на GitLab изменит правила и для них. Завершите такие планы или согласуйте переход отдельно. Доверенные ограничения и обязательные правила схемы остаются в силе.

## 2. Согласуйте план до реализации

```sh
git fetch origin main
git switch -c plan/labels origin/main
planstage create --name Подписи --slug labels --issue DEMO-4 --base origin/main --json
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

**Граница проверки.** Для переносимых схем `change check` проверяет конкретный MR. Связь MR с согласованным документом и запрет начинать работу раньше обеспечивает команда или доверенный CI. `next --verified` проверяет зависимости этапов и не заменяет проверку !10. Параметры `requirePlanApproval` и `requirePlanMerge` в этих схемах дадут `PLAN_APPROVAL_UNKNOWN`. У [семейства vinteo-v1](plan-delivery.ru.md#vinteo-v1) для прямых MR обязателен явный выбор `--delivery mr --target main`, если проект настроен на main. MR самого плана всегда направляйте в target. Для этапа используйте stageTarget.

## 3. Открывайте один MR на каждый этап

Начните ST-01 только после предыдущих проверок. Для каждого этапа берите свежую main, указывайте в описании MR ID плана, ST, ссылку на !10 и свой CHECK.

```sh
git switch -c labels/ST-01 origin/main
planstage next "$ID" --verified --project "$PROJECT" --json
```

Ожидайте ST-01 и `READY`. Выполните работу и проверки, отправьте ветку и откройте !11 в main. После ревью, успешного CI и слияния обновите origin/main. Проверьте !11 через `change check` с его номером, исходной вершиной и SHA слияния, как для !10. Создайте рабочую ветку для второго этапа и перенесите в неё факты о первом.

```sh
git fetch origin main
git switch -c labels/ST-02 origin/main
```

Только теперь укажите у ST-01 `!11 | Merged` и у CHECK-01 `Passed` по результату проверки. Подготовьте `proof.json` по [примеру доказательств](plan-delivery.ru.md#что-записать-в-план-и-доказательства). Для ST-01 передайте `mergeRequests["ST-01"]` с номером 11, целью `main`, текущей вершиной main в `base`, исходной вершиной !11 в `head` и результатом слияния в `merged`. В записи CHECK укажите `source: gitlab` и `input`, равный `merged`. В [исполняемом примере](../examples/delivery/reviewed-plan.mjs) файл формируется автоматически.

```sh
planstage next "$ID" --verified --project "$PROJECT" --file proof.json --json
```

Начинайте реализацию только при `READY` для ST-02. Включите в !12 сведения о завершении ST-01 и изменения ST-02. При изменении объёма или критериев согласуйте поправку к плану до продолжения. Для независимых этапов допустимы параллельные MR от актуальной main, если зависимости и области изменений это позволяют.

## 4. Закройте план после последнего слияния

После слияния !12 создайте ветку `close/labels` от обновлённой origin/main. Запишите `!12 | Merged` и результат CHECK-02. Обновите `base` в обоих MR до одной текущей вершины main. Для новой редакции плана повторите проверки по каждому SHA слияния и обновите записи и журналы. В `mergeRequests` должны быть только ST-01 и ST-02. Поле `epicRequest` не требуется.

Выполните [приёмку, просмотр и применение complete](plan-delivery.ru.md#продолжение-и-завершение) с `--project`. При `BLOCKED` или `UNKNOWN` устраните причину и повторите проверку. Для защищённой main сохраните перенос плана и протокол через !13. Если main продвинулась до принятия результата, проверьте актуальность подтверждений заново.
