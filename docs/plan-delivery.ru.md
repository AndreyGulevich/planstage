# Как вести несколько планов с разными способами поставки

[English](plan-delivery.md) · [Примеры с двумя этапами](../examples/delivery/README.md) · [Приёмка и восстановление](acceptance.md)

До [подключения реестра](coordination.md) каждый план в PlanStage 0.11.0 содержит `schemaVersion: 2` и `strategy`. В новом проекте выполните `init`. Если остались настройки или планы старого формата, сначала [перенесите каталог](migration.md#catalog-migration). Ниже показано, как сочетать четыре процесса в одном проекте.

После сборки запустите из корня репозитория один из двух примеров. Каждый создаёт временный Git-проект и имитирует ответы GitLab.

- `node examples/delivery/reviewed-plan.mjs` — согласование плана и два MR этапов в main.
- `node examples/delivery/run.mjs` — три плана с явным выбором поставки в общем каталоге.

## Выберите способ работы

| Когда использовать | Как поставлять этапы | Условие закрытия в примере |
| --- | --- | --- |
| [Нужно согласовать план до кода, каждый этап готов к выпуску](reviewed-plan.ru.md) | MR с планом в main, после ревью и слияния каждый этап отдельным MR в main | Проверяют MR плана отдельно и подтверждают каждый этап. Эпика нет |
| Небольшие правки, разрешена запись в main | По коммиту прямо в main | Достаточно подтверждений этапов. Нет отдельного ревью эпика |
| Несколько исполнителей, нужен CI и ревью каждой части | Отдельный MR в epic/team на каждый этап | Ещё один одобренный MR из epic/team в main. Требуется доступ к GitLab |
| Одна серия правок с общей проверкой | По коммиту в epic/solo | Git подтверждает включение всей истории в main. Для squash выбирайте mr |

[Схема плана](schemas.ru.md) определяет разделы документа. Примеры ниже используют v2 и общую схему проекта. В [управляемых планах v3](schemas.ru.md#два-плана-в-одном-проекте) выбирайте схему и стратегию отдельно для каждого плана. При создании задайте стратегию через `--preset` или `--composition '{"strategy":{"delivery":"mr","target":"main"}}'`. Флаги `--delivery`, `--target`, `--epic` и `--epic-merge` относятся к команде создания v2. В v3 им соответствуют поля `delivery`, `target`, `epic` и `epicMerge` внутри `strategy`.

| Схема | Рекомендация |
| --- | --- |
| lightweight | Локальная задача. Достаточно цели, границ, этапов и CHECK |
| standard | Обычная разработка. Добавьте архитектуру, риски и требования |
| strict | Формальная приёмка. Обязательны трассировка, подтверждения и лимиты. Допускаются все четыре сценария |
| Наследник переносимой схемы | Проверьте обязательные правила команды. requireStageMerge или requireSuccessfulCI исключают коммиты |
| enterprise и его наследники | [Явный выбор при создании](#enterprise) и обязательный MR плана в GitLab |

## Включите выбор в проекте

Для [плана и этапов отдельными MR в main](reviewed-plan.ru.md) начните с `--provider gitlab`. Добавьте блок ниже, сохранив `git.base: origin/main`. Обычный `create` запишет ту же стратегию, что и `--delivery mr --target main`.

Для локальных коммитов по умолчанию используйте следующую настройку.

В [инициализированном проекте](../README.ru.md) с `--schema standard --provider local --branch main` добавьте на верхнем уровне `.planstage/config.yaml` следующий блок. Базовые настройки примера — `git.base: main` и `git.target: refs/heads/main`.

```yaml
planDelivery:
  allowed: [direct-commit, direct-mr, epic-mr, epic-commit]
  epicMerge: [none, git, mr]
```

Оба списка обязательны. Для всех эпиков с обязательным слиянием уберите `none`. Оставьте `[mr]`, если нужно обязательное ревью в GitLab. Без флага `--epic-merge` выбирается `none`, когда он разрешён, иначе единственный допустимый способ. При `[git, mr]` назовите один явно. Параметры без `--delivery` и условие слияния без эпика отклоняются.

По умолчанию `create` записывает прямой способ из `workflow.delivery` и короткое имя ветки из `git.target`. Например, для `mr` и `refs/heads/main` получится `strategy: { delivery: mr, target: main }`. Этот же способ можно выбрать явно. Без `planDelivery` доступен только способ по умолчанию. Явный список `planDelivery.allowed` ограничивает все варианты. Включите в него и способ по умолчанию, чтобы сохранить доступ к нему. При создании и чтении действуют унаследованные и доверенные ограничения. Перед их ужесточением проверьте все сохранённые стратегии.

| Провайдер по умолчанию | Прямая поставка | Разрешение для прямой поставки | Разрешение для эпика |
| --- | --- | --- | --- |
| local | commit | direct-commit | epic-commit |
| gitlab | mr | direct-mr | epic-mr |
| github | pr | direct-pr | — |
| manual | manual | direct-manual | — |

```sh
planstage create --name Copy --slug copy --issue DEMO-1 --delivery commit --target main
planstage create --name Search --slug search --issue DEMO-2 --delivery mr --epic epic/team --epic-merge mr
planstage create --name Timer --slug timer --issue DEMO-3 --delivery commit --epic epic/solo --epic-merge git
```

Для просмотра добавьте `--dry-run`. `--base` разрешает исходную ссылку при создании. `--target` задаёт конечную ветку, она должна совпадать с `git.target`. `--epic` выбирает промежуточную цель этапов. Передавайте короткие имена. PlanStage не создаёт ветки и MR. Сохраните планы коммитом, создайте от него ветки эпиков и организуйте поставку средствами Git и GitLab.

Те же три плана через библиотеку в новом проекте с такой же конфигурацией. Замените адрес на доверенный адрес проекта из origin. Для локальной работы опустите provider.

```js
import { createPlanStage, createGitlabProvider } from "planstage";

const provider = createGitlabProvider({ project: "https://git.example.test/team/project" });
const api = createPlanStage({ root: process.cwd(), provider });
api.create({ name:"Copy", slug:"copy", issue:"DEMO-1", delivery:"commit", target:"main" });
api.create({ name:"Search", slug:"search", issue:"DEMO-2", delivery:"mr", epic:"epic/team", epicMerge:"mr" });
api.create({ name:"Timer", slug:"timer", issue:"DEMO-3", delivery:"commit", epic:"epic/solo", epicMerge:"git" });
```

## Что записать в план и доказательства

Документ v2 хранит `strategy` в заголовке. Для каждой строки ниже нужен собственный план. Вставьте полный SHA вместо SHA1 и SHA2, фактический номер MR вместо !7. В checks каждого плана добавьте `| CHECK-01 | ST-01 Подпись верна | Passed |` после успешного прогона.

| План | Строка stages | Аргументы после author для proofFor | Прогресс |
| --- | --- | --- | --- |
| Copy | `\| ST-01 \| Текст \| Нет \| 1 \| 0 \| 1 \| SHA1 \| Committed \|` | `sha1` | committed = 1 |
| Search | `\| ST-01 \| Поиск \| Нет \| 1 \| 0 \| 1 \| !7 \| Merged \|` | `undefined, stageMR, epicRequest` | merged = 1 |
| Timer | `\| ST-01 \| Таймер \| Нет \| 1 \| 0 \| 1 \| SHA2 \| Committed \|` | `sha2` | committed = 1 |

```js
import { revision } from "planstage";
import { readFileSync } from "node:fs";

function proofFor(api, id, log, author, sha, stageMR, epicRequest) {
  const record = {
    plan:id, stage:"ST-01", check:"CHECK-01", revision:api.locate(id).revision,
    source:stageMR ? "gitlab" : "commit", input:stageMR ? stageMR.merged : sha,
    log, digest:revision(readFileSync(log, "utf8")), author, limitations:[], result:"passed"
  };
  return { records:[record], ...(stageMR && { mergeRequests:{ "ST-01":stageMR } }),
    ...(epicRequest && { epicRequest }) };
}
```

Заполняйте по фактическому успешному запуску. Укажите ограничения в limitations, у каждого CHECK должен быть читаемый непустой журнал UTF-8 внутри проекта. Соберите по одной записи на каждую пару этапа и CHECK в `records`. Повторите после изменения документа. Сохраните результат как proof.json. Отдельным этапам требуются разные SHA обычных коммитов либо разные номера MR.

Оба запроса MR имеют поля `{ number, target, base, head, merged }`. Для Search у stageMR цель epic/team, у epicRequest цель main. В base передайте текущий полный SHA целевой ветки соответствующего MR, в head — SHA исходной вершины, в merged — результат слияния, включая squash. Обновляйте base для всех MR этапов при продвижении эпика. Итоговый MR должен отправлять именно последнюю проверенную вершину эпика.

Для каждого MR нужны одобрение и успешный конвейер самого MR на исходном SHA. PlanStage проверяет `source: merge_request_event` и `ref: refs/merge-requests/<iid>/head`, где `<iid>` — номер MR. Успешный запуск `push` на том же SHA не подходит.

Для коммитов с итоговым ревью выберите `--epic-merge mr` и передайте `sha2, undefined, epicRequest`. При `none` можно завершить работу в эпике без его интеграции. При `git` нужны обе локальные ветки и полная история. Обновите их самостоятельно. Подходят fast-forward и обычное слияние. При сочетании Git и GitLab вершины эпика должны совпасть. Для этапов и финала через MR достаточно удалённых веток. Сохраните ветку эпика до закрытия, отключите автоматическое удаление после слияния.

## Продолжение и завершение

Для первого этапа без зависимостей файл доказательств не нужен. Подставьте полный ID плана.
После `next` перенесите поля `stage`, `revision` и `eligibilityDigest` в ST, REV и DIGEST.
Для GitLab настройте glab и добавьте `--project "$PROJECT"` с доверенным HTTPS-адресом
к обеим командам. Начинайте работу только при коде 0 и `READY` в обоих ответах.

```sh
planstage next "$ID" --verified --json
planstage context "$ID" "$ST" --revision "$REV" --eligibility-digest "$DIGEST" --json
```

Для всего каталога используйте `planstage next --verified --file all.json` с `{"byPlan":{"PLAN-20261213-COPY":{"records":[]}}}`, подставив реальные ID и наборы. Для одного ID и context передавайте только его объект доказательств. При обращении к GitLab укажите `--project` и доверенный HTTPS-адрес, настройте glab. Без этого флага CLI не запрашивает GitLab. Для локального сценария уберите флаг вместе со значением.

Для этапа с зависимостями передайте один и тот же файл доказательств в обе команды.

```sh
planstage next "$ID" --verified --file proof.json --project "$PROJECT" --json
planstage context "$ID" "$ST" --revision "$REV" --eligibility-digest "$DIGEST" --file proof.json --project "$PROJECT" --json
```

После завершения всех этапов получите свежую REV из `planstage read "$ID" checks --json`.
Обновите proof.json для этой редакции.

```sh
planstage delivery "$ID" --file proof.json --project "$PROJECT" --json
planstage acceptance "$ID" --file proof.json --project "$PROJECT" --json
planstage complete "$ID" --file proof.json --reason OK --revision "$REV" --project "$PROJECT" --dry-run --json
planstage complete "$ID" --file proof.json --reason OK --revision "$REV" --project "$PROJECT" --preview-digest "$PREVIEW" --json
planstage receipt "$ID" --json
```

Два поставленных этапа из двух ещё не подтверждают слияние. Проверяйте `acceptance.epic` при обязательном финале. До слияния можно перейти в verifying. После слияния выполните закрытие в актуальной копии конечной ветки и отдельно сохраните перенос плана. Изучите просмотр и передайте previewDigest как PREVIEW. При изменении SHA или правил нужен новый просмотр.

BLOCKED означает подтверждённое препятствие или недостающие доказательства. Проверьте ветки, статусы и привязку CHECK. UNKNOWN означает недостаток надёжных данных. Проверьте историю, провайдера и доступность ветки. Продолжайте только при READY. Протокол описывает состояние на момент закрытия.

## Доверенные ограничения

План не может отменять обязательные правила. Явное `trusted.provider.type: local` запрещает и финальный MR. Обычный проектный local допускает сочетание коммитов и проверки MR, если оно разрешено и передан клиент. Защитите настройки и проверяйте изменение версии и стратегии относительно согласованной редакции по ID. В доверенном CI вызовите [checkStrategies(root, approved, trusted)](../examples/delivery/check-strategy.mjs), где approved — словарь `{[id]: {schemaVersion, strategy}}` для всех согласованных планов функций. Используйте доверенные копии скрипта, пакета и списка. Новые ID и смена стратегии требуют повторного согласования. `planstage ci` проверяет отдельный MR.

## enterprise

В новом Git-проекте выполните `planstage init --non-interactive --schema enterprise --agents none`.
Получите ветку цели для разрешения `origin/next`. Для существующего проекта сначала проведите [перенос каталога](migration.md#enterprise).

По умолчанию доступна только первая команда ниже. Всегда указывайте короткое имя цели и способ поставки. Для эпика задайте ветку и способ интеграции явно. MR плана в этом примере всегда идёт в next. Цель этапа указана в `deliveryPolicy.stageTarget`. В `status` сверяйте выбор автора `strategy` и действующие разрешения `planDelivery` по отдельности.

Чтобы опробовать четыре варианта во временном проекте, замените два раздела верхнего уровня в созданной конфигурации. В рабочем проекте расширение прав требует отдельного согласования. Коммиты доступны только при отсутствии обоих требований к слиянию этапов и CI. Наследуемые ограничения сохраняются. Оставьте GitLab, одобрение и слияние MR плана и итоговую приёмку обязательными.

```yaml
workflow:
  requirePlanApproval: true
  requirePlanMerge: true
  requireFinalAcceptance: true
planDelivery:
  allowed: [direct-mr, epic-mr, direct-commit, epic-commit]
  epicMerge: [mr, git]
```

```sh
planstage create --name Search --slug search --issue DEMO-1 --delivery mr --target next
planstage create --name Cards --slug cards --issue DEMO-2 --delivery mr --target next --epic epic/cards --epic-merge mr
planstage create --name Labels --slug labels --issue DEMO-3 --delivery commit --target next
planstage create --name Index --slug index --issue DEMO-4 --delivery commit --target next --epic epic/index --epic-merge git
```

Каждый этап наследует стратегию. Для Merged укажите номер MR и SHA слияния, для Committed — полный SHA обычного коммита. Проверьте согласование и порядок зависимостей до начала этапа. Каталог читается локально. Начинайте только после READY от доверенной проверки readiness. UNKNOWN останавливает работу. Сохраните эпик до подтверждения его текущей вершины по истории Git или слитому итоговому MR. При squash используйте MR. Значение `none` запрещено.
