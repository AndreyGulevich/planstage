# PlanStage

**Один план для разработчика и ИИ-агента.**

Передаёте задачу агенту или возвращаетесь к ней через неделю? Не придётся искать договорённости в старых чатах.
PlanStage хранит этапы, зависимости и критерии приёмки в Markdown рядом с кодом.
Команда `next --verified` проверит зависимости и подскажет, за что взяться дальше.

![Таймер готов. PlanStage предлагает добавить кнопку паузы. После этого можно проверить паузу в игре.](assets/planstage.ru.svg)

CLI и библиотека ESM работают с одними файлами.
Для отдельного проекта достаточно Git, Node.js от 22.12 и npm. Сервер не нужен.
При обновлении с 0.1.0 учтите, что для завершения плана нужны доказательства и отпечаток просмотра.
[Порядок перехода](https://github.com/Krivega/planstage/blob/main/docs/migration.md) ·
[Проверенные сочетания и ограничения](https://github.com/Krivega/planstage/blob/main/docs/compatibility.md) · Лицензия MIT.

Здесь описан **кандидат 0.6.0**. [Установите его из локального архива](#сборка-и-установка).
Ссылки на руководства и примеры ведут в ветку main. Для точного совпадения со сборкой
открывайте файлы из той же копии исходников.

[Перейти к первому плану](#первый-план) · [Настройка схем планов](https://github.com/Krivega/planstage/blob/main/docs/schemas.ru.md) · [English](README.md)

## Способ поставки для каждого плана

Для всех профилей нужны конфигурация с `version: 2` и планы с `schemaVersion: 2` и `strategy`. Если конфигурация или планы старого формата, сначала проверьте [перенос через migrate-delivery](https://github.com/Krivega/planstage/blob/main/docs/migration.md#catalog-migration) на копии. Сохраните прежний пакет и историю для возврата.

**[Для enterprise и его наследников](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.ru.md#enterprise)** укажите `--delivery` и `--target` при каждом создании. В стандартной установке GitLab используйте `--delivery mr --target next`.

### Переносимые схемы

**[Сначала MR с планом, затем отдельный MR на каждый этап в main](https://github.com/Krivega/planstage/blob/main/docs/reviewed-plan.ru.md)**.
Если каждую часть можно выпускать отдельно, выберите GitLab и main при настройке проекта.
Создайте план без флагов стратегии. После ревью и слияния плана начинайте этапы
от актуальной main. [Запустить пример](https://github.com/Krivega/planstage/blob/main/examples/delivery/README.md#сначала-план-затем-этапы-в-main).

В одном проекте можно одновременно отправлять небольшие изменения коммитами в main,
принимать отдельные MR в ветку эпика и собирать в другом эпике серию коммитов.
По умолчанию `create` записывает в план способ из `workflow.delivery` (commit, mr, pr или manual) и ветку из `git.target`.
Для выбора через `--delivery` перечислите в `planDelivery.allowed` все разрешённые варианты, включая способ по умолчанию.
Флаг `--epic-merge none|git|mr` задаёт условие закрытия эпика.

[Настройка способов поставки](https://github.com/Krivega/planstage/blob/main/docs/plan-delivery.ru.md) · [Три запускаемых примера](https://github.com/Krivega/planstage/blob/main/examples/delivery/README.md)

## Сборка и установка

В корне исходников выполните следующие команды в оболочке sh, bash или zsh.
Если получили готовый архив, задайте ARCHIVE абсолютным путём к нему и переходите к установке.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm pack
ARCHIVE="$PWD/planstage-0.6.0.tgz"
```

Если архив получен от поставщика, сверьте SHA-256 с его контрольной суммой. Установите инструмент в отдельный
каталог. Для первого запуска npm нужен доступ к зависимостям или заполненный кеш.
При заполненном кеше добавьте `--offline`. Проекту с обычным измерителем Git TypeScript не нужен.

```sh
TOOLS=$(mktemp -d)
npm install --prefix "$TOOLS" --ignore-scripts --omit=peer --no-audit --no-fund "$ARCHIVE"
PF="$TOOLS/node_modules/.bin/planstage"
"$PF" --version
```

Для постоянной установки в Node-проекте скопируйте проверенный архив в
`vendor/planstage-0.6.0.tgz`. Из корня проекта установите его по относительному пути,
чтобы зависимость работала и в другой копии проекта.

```sh
npm install --save-dev --save-exact --ignore-scripts ./vendor/planstage-0.6.0.tgz
PF="$PWD/node_modules/.bin/planstage"
"$PF" --version
```

Храните архив вместе с `package.json` и `package-lock.json`.
Анализатор TypeScript требует совместимую версию TypeScript 6 (от 6.0.3).

## Первый план

В той же оболочке перейдите в корень отдельной копии Git-проекта на именованной ветке с хотя бы одним
коммитом. Здесь целевая ветка называется main. Для другого имени замените его в параметрах.
Выберите свободное короткое имя плана. В примере это timer.

```sh
init_planstage() { "$PF" init --schema lightweight --provider local --branch main --agents none --non-interactive "$@"; }
preview=$(init_planstage --dry-run --json)
printf '%s\n' "$preview"
```

Проверьте список файлов и отсутствие конфликтов. Параметр `--agents none` оставляет
AGENTS.md без изменений. Для установки навыков предусмотрена отдельная команда `agent install`.

```sh
revision_of() { node -pe 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).revision'; }
init_planstage --revision "$(printf '%s' "$preview" | revision_of)"
"$PF" doctor
"$PF" list --search timer
create_timer() { "$PF" create --name "Пауза таймера" --slug timer --issue DEMO-1 --base main "$@"; }
create_timer --dry-run
create_timer
"$PF" status timer
```

Появятся конфигурация и манифест в .planstage, файл плана и его строка в docs/plans/active/README.md.
Сохраните выданный ID для однозначного выбора. Поля базы и задачи относятся к созданию,
в переносимой схеме ссылку на задачу укажите в тексте. Для редактирования можно открыть
Markdown или передать тело раздела через stdin. Сначала прочитайте раздел и проверьте его редакцию.

```sh
goal=$("$PF" read timer goal --json)
printf '%s\n' "$goal"
rev=$(printf '%s' "$goal" | revision_of)
printf '%s\n' 'Игрок может остановить часы.' | "$PF" write timer goal --file - --revision "$rev" --dry-run
printf '%s\n' 'Игрок может остановить часы.' | "$PF" write timer goal --file - --revision "$rev"
```

Редакция относится ко всему документу. После конфликта заново прочитайте его и совместите
правки. Вставьте в оставшиеся разделы такие строки, сохранив заголовки с якорями.

В scope укажите «Только локальный раунд.». В stages добавьте строку этапа.

```md
| ST-01 | Пауза | Нет | 10 | 0 | 10 | - | Pending |
```

В checks добавьте проверку.

```md
| CHECK-01 | ST-01 Часы стоят во время паузы | Pending |
```

В строке этапа после названия идут зависимости, число добавленных и удалённых строк,
их сумма, свидетельство поставки и статус. Для нескольких зависимостей используйте
запятую. В стандартной схеме standard дополнительно заполните architecture, risks и requirements.

```sh
"$PF" validate timer --mode review
"$PF" check --all
"$PF" roadmap timer
"$PF" stage timer ST-01
"$PF" next timer --json
"$PF" --help
```

## Реализация и приёмка

- `next` для переносимых схем предлагает первый незавершённый шаг без зависимостей
  в активном плане без ошибок. Значение null само по себе ничего не подтверждает.
- `validate` проверяет документ в режиме draft, review, stage с `--stage ST-01` или final.
  Для final проверьте оба списка ответа API, `errors` и `pending`. Открытые CHECK попадают в pending,
  в том числе старые записи без статуса. CLI в обоих случаях возвращает код 1.
  `doctor` и `check --all` проверяют каталог, указатели и ссылки.
- Когда изменение вошло в main обычным коммитом с одним родителем, укажите его полный SHA
  вместо дефиса и статус Committed. После успешной проверки замените статус CHECK на Passed.
  Для перехода на проверку используйте `verify timer --to verifying --reason "Реализовано" --revision SHA256`.
  Каждый переход меняет редакцию. Возьмите её из нового `read timer checks --json`.
- Проверьте `validate timer --mode final` и отдельно `delivery timer --file proof.json`.
  С версии 0.2.0 для завершения нужны доказательства и отпечаток просмотра.
  После любого изменения плана прежнее подтверждение теряет актуальность.

Для продолжения после перерыва подставьте полный ID из list. Без ID проверенный выбор
сравнивает все активные планы. Вторая команда принимает этап, revision и eligibilityDigest
из первого ответа. Для первого этапа без зависимостей можно убрать оба флага `--file`.

```sh
"$PF" next ID --verified --file proof.json --json
"$PF" context ID ST --revision REV --eligibility-digest DIGEST --file proof.json --json
```

Только код 0 и READY разрешают старт. Код 1 означает запрет, код 2 — ошибку,
неполный каталог или UNKNOWN. При изменении входов заново выполните выбор.
Причины показывает `why ID ST --file proof.json --json`. Методы API называются
`verifiedNext`, `verifiedContext` и `eligibility`. Используйте один доверенный провайдер.

После выполнения всех CHECK подготовьте свежие доказательства для текущей редакции REV.
Проверьте список файлов и перенесите previewDigest из просмотра в PREVIEW.
При обычных записях `records` отдельно проверьте изменения исходников в рабочем дереве
и индексе Git. Они могут не повлиять на отпечаток.

```sh
"$PF" complete ID --file proof.json --reason "Проверено" --revision REV --dry-run --json
"$PF" complete ID --file proof.json --reason "Проверено" --revision REV --preview-digest PREVIEW --json
"$PF" receipt ID --json
```

Если после закрытия изменились ссылки, укажите редакцию результата из `complete`
в команде `receipt ID --revision SHA256`. При `matchesCurrent: false` протокол
относится только к выбранной исторической редакции.

Запись разделов и переходы работают также в составном формате. Для восстановления
после прерывания следуйте [порядку проверки блокировки и журнала](https://github.com/Krivega/planstage/blob/main/docs/acceptance.md).

Пример структуры proof.json для local. Замените условные значения данными реального запуска.
Для каждой пары этапа и проверки нужна одна запись. Журнал должен быть читаемым непустым
текстовым файлом внутри проекта. Укажите ограничения фактического прогона.

```json
{"records":[{"plan":"PLAN-20261213-TIMER","stage":"ST-01","check":"CHECK-01","source":"commit",
"revision":"SHA256 документа","input":"SHA коммита","author":"Исполнитель","limitations":["Только локальный запуск"],
"log":"logs/timer.txt","digest":"SHA256 журнала","result":"passed"}]}
```

Для manual укажите статус этапа Accepted и источник manual. В поле input повторите
редакцию документа, добавьте непустые name и reason. Запись учитывается в progress.manual.
Ручное свидетельство не увеличивает счётчик слияний. Для GitLab и GitHub переносимые схемы используют статус Merged и номер !7 или #7
в седьмом столбце этапа. Передайте доверенный провайдер в createPlanStage и вызовите
api.delivery. В объект доказательств добавьте mergeRequests для GitLab или pullRequests
для GitHub. Ключом служит ID этапа, значением служит объект с полями number, target,
base, head и merged. В input укажите SHA слияния. Для GitLab можно также передать CLI доверенный адрес через
`--project HTTPS_URL` и настроить glab. Строгий профиль enterprise сохраняет отдельную проверку слияния
плана и этапа через GitLab.

В переносимых схемах история смены статусов хранится в отдельном разделе PlanStage.
Если старый план содержит такие строки в редактируемом разделе, вынесите их под
отдельный заголовок `## PlanStage · История` в конце файла и повторите чтение.

Код 0 означает успех команды. Код 1 указывает на ошибки проверки, конфликт настройки или BLOCKED,
код 2 на неверные параметры, отказ в доступе, устаревшую редакцию или UNKNOWN.
Для автоматизации передавайте `--json` и проверяйте код завершения.

## Библиотека и совместимость

Если пакет установлен в проекте, запустите из его корня в Node.js ESM следующий пример.

```js
import { createPlanStage } from "planstage";
const api = createPlanStage({ root: process.cwd() });
for (const { id } of api.list({ type: "feature" })) {
  console.log(id, api.status(id), api.next(id));
}
```

Схемы lightweight, standard и strict используют именованные разделы. В профиле
enterprise с 24 разделами доступны также impact, readiness,
mr, diff, review и запись карточек. Команда mr формирует описание локально. Для чтения GitLab
в readiness задайте доверенный адрес проекта через `--project` и настройте glab.
Проверка удалений контрактов через `--gitlab` остаётся в проектном адаптере.
В переносимом проекте используйте graph и delivery для анализа связей и подтверждений.

## Обновление и возврат

Сохраните копию исходных планов, конфигурации, манифестов, инструкций и предыдущего архива.
Установите новую версию отдельно. Перед `update` перенесите старые настройки и планы
через `migrate-delivery`. Для переносимой схемы с манифестом проверьте пути и конфликты
в `update --dry-run --json`. Разрешите конфликты и выполните `update --revision SHA256`
с редакцией последнего просмотра. Для каждого установленного набора навыков с файлом
`.planstage.json` отдельно выполните просмотр и обновление через `agent update --agents ID`.
Проверьте изменения в копии проекта, запустите doctor и проверки проекта.
Для возврата восстановите сохранённые файлы и прежний инструмент вместе.
Более старый инструмент может отклонить новый манифест. В репозитории есть подробный
[протокол перехода](https://github.com/Krivega/planstage/blob/main/docs/migration.md), [описание графа](https://github.com/Krivega/planstage/blob/main/docs/roadmap.md) и [правила совместной работы](https://github.com/Krivega/planstage/blob/main/docs/coordination.md). Примеры интеграций расположены в examples и поставляются отдельно.
