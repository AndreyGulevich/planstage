# Как вести несколько планов с разными способами поставки

[English](plan-delivery.md) · [Примеры с двумя этапами](../examples/delivery/README.md) · [Приёмка и восстановление](acceptance.md)

В новом Git-проекте PlanStage 0.16.0-alpha.5 команда [init --schema-version 4](coordination.md) подключает реестр формата 3. Все примеры ниже создают v4. Для прежней локальной установки v2 сохранён [отдельный порядок](migration.md#catalog-migration).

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

[Схему](schemas.ru.md) и стратегию выбирайте через `--preset` или `--composition`. В v4 укажите `delivery`, `target`, `epic` и `epicMerge` внутри `strategy`. Отдельные флаги `--delivery`, `--target`, `--epic`, `--epic-merge` доступны только в локальном v2.

| Схема | Рекомендация |
| --- | --- |
| lightweight | Локальная задача. Достаточно цели, границ, этапов и CHECK |
| standard | Обычная разработка. Добавьте архитектуру, риски и требования |
| strict | Формальная приёмка. Обязательны трассировка, подтверждения и лимиты. Допускаются все четыре сценария |
| Наследник переносимой схемы | Проверьте обязательные правила команды. requireStageMerge или requireSuccessfulCI исключают коммиты |
| enterprise и его наследники | [Явный выбор при создании](#enterprise) и обязательный MR плана в GitLab |

## Включите выбор в проекте

Для [плана и этапов отдельными MR в main](reviewed-plan.ru.md) начните с `init --schema-version 4 --provider gitlab`. Добавьте блок ниже, сохранив `git.base: origin/main`. Команда `create --schema-version 4` запишет ту же стратегию, что и `composition.strategy: {delivery: mr, target: main}`.

Для локальных коммитов по умолчанию используйте следующую настройку.

В [инициализированном проекте](../README.ru.md) с `--schema-version 4 --schema standard --provider local --branch main` добавьте на верхнем уровне `.planstage/config.yaml` следующий блок. Базовые настройки примера — `git.base: main` и `git.target: refs/heads/main`.

```yaml
planDelivery:
  allowed: [direct-commit, direct-mr, epic-mr, epic-commit]
  epicMerge: [none, git, mr]
```

Оба списка обязательны. Для всех эпиков с обязательным слиянием уберите `none`. Оставьте `[mr]`, если нужно обязательное ревью в GitLab. Без `epicMerge` выбирается `none`, когда он разрешён, иначе единственный допустимый способ. При `[git, mr]` назовите один явно. Параметры без `delivery` и условие слияния без эпика отклоняются.

По умолчанию `create --schema-version 4` записывает прямой способ из `workflow.delivery` и короткое имя ветки из `git.target`. Например, для `mr` и `refs/heads/main` получится `strategy: { delivery: mr, target: main }`. Этот же способ можно выбрать явно. Без `planDelivery` доступен только способ по умолчанию. Явный список `planDelivery.allowed` ограничивает все варианты. Включите в него и способ по умолчанию, чтобы сохранить доступ к нему. При создании и чтении действуют унаследованные и доверенные ограничения. Перед их ужесточением проверьте все сохранённые стратегии.

| Провайдер по умолчанию | Прямая поставка | Разрешение для прямой поставки | Разрешение для эпика |
| --- | --- | --- | --- |
| local | commit | direct-commit | epic-commit |
| gitlab | mr | direct-mr | epic-mr |
| github | pr | direct-pr | — |
| manual | manual | direct-manual | — |

```sh
planstage create --schema-version 4 --name Copy --slug copy --issue DEMO-1 --composition '{"strategy":{"delivery":"commit","target":"main"}}'
planstage create --schema-version 4 --name Search --slug search --issue DEMO-2 --composition '{"strategy":{"delivery":"mr","epic":"epic/team","epicMerge":"mr"}}'
planstage create --schema-version 4 --name Timer --slug timer --issue DEMO-3 --composition '{"strategy":{"delivery":"commit","epic":"epic/solo","epicMerge":"git"}}'
```

Для просмотра добавьте `--dry-run`. `--base` разрешает исходную ссылку при создании. `target` задаёт конечную ветку, она должна совпадать с `git.target`. `epic` выбирает промежуточную цель этапов. Передавайте короткие имена. PlanStage не создаёт ветки и MR. Сохраните планы коммитом, создайте от него ветки эпиков и организуйте поставку средствами Git и GitLab.

Те же три плана через библиотеку в новом проекте с такой же конфигурацией. Замените адрес на доверенный адрес проекта из origin. Для локальной работы опустите provider.

```js
import { createPlanStage, createGitlabProvider } from "planstage";

const provider = createGitlabProvider({ project: "https://git.example.test/team/project" });
const api = createPlanStage({ root: process.cwd(), provider });
await api.create({ name:"Copy", slug:"copy", issue:"DEMO-1", composition:{ strategy:{ delivery:"commit", target:"main" } } });
await api.create({ name:"Search", slug:"search", issue:"DEMO-2", composition:{ strategy:{ delivery:"mr", epic:"epic/team", epicMerge:"mr" } } });
await api.create({ name:"Timer", slug:"timer", issue:"DEMO-3", composition:{ strategy:{ delivery:"commit", epic:"epic/solo", epicMerge:"git" } } });
```

## Что записать в план и доказательства

Документ v4 хранит `strategy` в заголовке. Для каждой строки ниже нужен собственный план. Вставьте полный SHA вместо SHA1 и SHA2, фактический номер MR вместо !7. В checks каждого плана добавьте `| CHECK-01 | ST-01 Подпись верна | Passed |` после успешного прогона.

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

Для коммитов с итоговым ревью выберите `epicMerge: mr` и передайте `sha2, undefined, epicRequest`. При `none` можно завершить работу в эпике без его интеграции. При `git` нужны обе локальные ветки и полная история. Обновите их самостоятельно. Подходят fast-forward и обычное слияние. При сочетании Git и GitLab вершины эпика должны совпасть. Для проверки слияний этапов и финала через GitLab достаточно удалённых веток. Для записи назначения в v4 нужна ещё и локальная ветка. Сохраните ветку эпика до закрытия, отключите автоматическое удаление после слияния.

## Продолжение и завершение

Назначение и публикация ниже относятся к планам без `ownership`. Для enterprise v4 с `ownership` следуйте [порядку single-owner](migration.md#single-owner). Подтвердите владельца в GitLab и готовность этапа, записывайте с текущей редакцией и ID этапа. Переходите к приёмке без назначений и опубликованной основы.

Перед `claim` или `assign` задайте STAGE_TARGET по `strategy.epic` (у Search это `epic/team`), а при отсутствии эпика — по `strategy.target` (например, `main`). Проверьте локальную ветку, даже если `next` вернул READY.

```sh
git for-each-ref --format='%(refname)%09%(objectname)%09%(symref)' "refs/heads/$STAGE_TARGET"
```

Сверьте точное имя `refs/heads/<STAGE_TARGET>` с учётом регистра, ожидаемый SHA коммита и пустое поле символической ссылки. Только если ветки нет, а вершина в origin уже получена и проверена, создайте ветку и повторите проверку. Сохраните имеющиеся локальные изменения.

```sh
git branch --no-track "$STAGE_TARGET" "refs/remotes/origin/$STAGE_TARGET"
```

Если предыдущий `claim` вернул `UNKNOWN` (включая `WRITE_UNCERTAIN`), сначала проверьте `planstage operations --json` и `planstage assignments "$ID" --json` в той же рабочей копии. До выяснения исхода исключите повторную запись. Если подтверждены `pending` и отсутствие назначения, исправьте ветку и повторите запрос с исходными входами, `--actor` и `--operation-id`.

Заполните черновик, согласуйте план и опубликуйте редакцию через `planstage publish-basis "$ID" --revision "$REV" --json`. После назначения меняйте только свою строку через [write](coordination.md#назначение-результат-и-передача). Пройдите `In progress` и `Review`, зарегистрируйте результат с доказательствами для будущего текста, затем освободите назначение, обновите CHECK и опубликуйте новую редакцию со свежими доказательствами.

Для первого этапа без зависимостей файл доказательств не нужен. Подставьте полный ID плана.
После `next` перенесите поля `next`, `revision` и `eligibilityDigest` в ST, REV и DIGEST.
Для GitLab настройте glab и добавьте `--project "$PROJECT"` с доверенным HTTPS-адресом
к трём командам. Начинайте работу только при коде 0 и `READY` во всех трёх ответах.

```sh
planstage next "$ID" --verified --json
planstage context "$ID" "$ST" --revision "$REV" --eligibility-digest "$DIGEST" --json
planstage claim "$ID" --stage "$ST" --revision "$REV" --json
```

Для всего каталога используйте `planstage next --verified --file all.json` с `{"byPlan":{"PLAN-20261213-COPY":{"records":[]}}}`, подставив реальные ID и наборы. Для одного ID и context передавайте только его объект доказательств. При обращении к GitLab укажите `--project` и доверенный HTTPS-адрес, настройте glab. Без этого флага CLI не запрашивает GitLab. Для локального сценария уберите флаг вместе со значением.

Для этапа с зависимостями передайте один и тот же файл доказательств во все три команды.

```sh
planstage next "$ID" --verified --file proof.json --project "$PROJECT" --json
planstage context "$ID" "$ST" --revision "$REV" --eligibility-digest "$DIGEST" --file proof.json --project "$PROJECT" --json
planstage claim "$ID" --stage "$ST" --revision "$REV" --file proof.json --project "$PROJECT" --json
```

После завершения всех этапов получите свежую REV из `planstage read "$ID" checks --json`.
Обновите proof.json для этой редакции. Для плана с `ownership` пропустите `publish-basis` и начните с `delivery`.

```sh
planstage publish-basis "$ID" --revision "$REV" --file proof.json --project "$PROJECT" --json
planstage delivery "$ID" --file proof.json --project "$PROJECT" --json
planstage acceptance "$ID" --file proof.json --project "$PROJECT" --json
planstage complete "$ID" --file proof.json --reason OK --revision "$REV" --project "$PROJECT" --dry-run --json
planstage complete "$ID" --file proof.json --reason OK --revision "$REV" --project "$PROJECT" --digest "$PREVIEW" --json
planstage receipt "$ID" --json
```

Два поставленных этапа из двух ещё не подтверждают слияние. Проверяйте `acceptance.epic` при обязательном финале. До слияния можно перейти в verifying. После слияния выполните закрытие в актуальной копии конечной ветки и отдельно сохраните перенос плана. Изучите просмотр и передайте previewDigest как PREVIEW. При изменении SHA или правил нужен новый просмотр.

BLOCKED означает подтверждённое препятствие или недостающие доказательства. Проверьте ветки, статусы и привязку CHECK. UNKNOWN означает недостаток надёжных данных. Проверьте историю, провайдера и доступность ветки. Продолжайте только при READY. Протокол описывает состояние на момент закрытия.

## Доверенные ограничения

План не может отменять обязательные правила. Явное `trusted.provider.type: local` запрещает и финальный MR. Обычный проектный local допускает сочетание коммитов и проверки MR, если оно разрешено и передан клиент. Защитите настройки и проверяйте изменение версии и стратегии относительно согласованной редакции по ID. В доверенном CI вызовите [checkStrategies(root, approved, trusted)](../examples/delivery/check-strategy.mjs), где approved — словарь `{[id]: {schemaVersion, strategy}}` для всех согласованных планов функций. Используйте доверенные копии скрипта, пакета и списка. Новые ID и смена стратегии требуют повторного согласования. `planstage ci` проверяет отдельный MR.

## enterprise

В новом Git-проекте выполните `planstage init --schema-version 4 --non-interactive --schema enterprise --agents none`.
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
planstage create --schema-version 4 --name Search --slug search --issue DEMO-1 --composition '{"strategy":{"delivery":"mr","target":"next"}}'
planstage create --schema-version 4 --name Cards --slug cards --issue DEMO-2 --composition '{"strategy":{"delivery":"mr","target":"next","epic":"epic/cards","epicMerge":"mr"}}'
planstage create --schema-version 4 --name Labels --slug labels --issue DEMO-3 --composition '{"strategy":{"delivery":"commit","target":"next"}}'
planstage create --schema-version 4 --name Index --slug index --issue DEMO-4 --composition '{"strategy":{"delivery":"commit","target":"next","epic":"epic/index","epicMerge":"git"}}'
```

Каждый этап наследует стратегию. Для Merged укажите номер MR и SHA слияния, для Committed — полный SHA обычного коммита. Проверьте согласование и порядок зависимостей до начала этапа. Каталог читается локально. Начинайте только после READY от доверенной проверки readiness. UNKNOWN останавливает работу. Сохраните эпик до подтверждения его текущей вершины по истории Git или слитому итоговому MR. При squash используйте MR. Значение `none` запрещено.

## Слитые MR в GitLab

Проект явно выбирает `gitlabDelivery` для слитых MR с независимым ревью.
Обычная проверка через approvals остаётся прежней. Передавайте доверенный адрес проекта,
ветки, SHA слияния и обязательные задания из политики проекта. Нужны локальные объекты Git
и доступ к MR, системным событиям и заданиям CI. При неполных данных вызов завершится ошибкой.

```js
import { createGitlabProvider, gitlabDelivery } from "planstage";

const api = createGitlabProvider({ project, jobToken });
const merge = { root, projectId, iid, source, target, merged, jobs: ["unit", "lint"] };
const evidence = await gitlabDelivery.stageEvidence(api, {
  ...merge, plan, stage, revision, checks: ["CHECK-1"]
});
```

- `reviewedMerge(api, merge)` проверяет успешный CI, совпадение деревьев и одобрение
  другого пользователя после запуска CI последней редакции и до слияния. Отзыв учитывается.
  Пользовательский комментарий одобрением не считается.
- `stageEvidence` применяйте только к CHECK, которые политика разрешает подтверждать такими
  заданиями и ревью. Сохраните каждый `text` без изменений и передайте путь как `log` в записи
  для readiness. Финальная приёмка остаётся отдельной.
- `verifyEpic(api, { root, projectId, branch, base, head, targetHead, stages })` проверяет
  историю от доверенной базы до вершины эпика. В stages передайте MR в порядке слияния
  с полями iid, source, merged и jobs. Допустима чистая синхронизация с целевой веткой
  после этапа. Ручное разрешение конфликтов требует отдельной проверки.
- `updatePlanning(api, merge, { iid, merged }, { path, plan, passport })` получает MR
  согласованной корректировки, прежнюю ссылку, путь и тексты v4. Возвращает тексты с новой
  ссылкой в строках «Планирование» и «MR плана». Проверьте результат штатной проверкой
  плана перед записью. История этапов и правила согласования сохраняются.
