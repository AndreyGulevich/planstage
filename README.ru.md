# PlanStage

PlanStage хранит планы в Markdown рядом с кодом. CLI и библиотека ESM работают с одними файлами.
Для отдельного проекта достаточно Git, Node.js от 22.12 и npm. Сервер не нужен.
При обновлении с 0.1.0 учтите, что для завершения плана нужны доказательства и отпечаток просмотра.
[Порядок перехода](docs/migration.md) ·
[Проверенные сочетания и ограничения](docs/compatibility.md) · Лицензия MIT.

Установка версии 0.2.1 из реестра npm

```sh
npm install --save-dev --save-exact --ignore-scripts planstage@0.2.1
npx planstage@0.2.1 --version
PF="$PWD/node_modules/.bin/planstage"
"$PF" --version
```

[Перейти к первому плану](#первый-план) · [English](README.md)

## Сборка и установка

В корне исходников выполните следующие команды в оболочке sh, bash или zsh.
Если получили готовый архив, задайте ARCHIVE абсолютным путём к нему и переходите к установке.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm pack
ARCHIVE="$PWD/planstage-0.2.1.tgz"
```

Сверьте SHA-256 архива с контрольной суммой поставщика. Установите инструмент в отдельный
каталог. Для первого запуска npm нужен доступ к зависимостям или заполненный кеш.
При заполненном кеше добавьте `--offline`. Проекту с обычным измерителем Git TypeScript не нужен.

```sh
TOOLS=$(mktemp -d)
npm install --prefix "$TOOLS" --ignore-scripts --omit=peer --no-audit --no-fund "$ARCHIVE"
PF="$TOOLS/node_modules/.bin/planstage"
"$PF" --version
```

Для постоянной установки в Node-проекте можно вместо этого сохранить архив в vendor,
выполнить `npm install --save-dev --save-exact --ignore-scripts "$ARCHIVE"` с путём к этой копии
и задать `PF="$PWD/node_modules/.bin/planstage"`. Сохраните манифест и lock-файл вместе с архивом.
Анализатор TypeScript требует совместимую версию TypeScript 6 (от 6.0.3).

## Первый план

Начните в отдельной копии Git-проекта, из корня, на именованной ветке с хотя бы одним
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

```sh
"$PF" complete ID --file proof.json --reason "Проверено" --revision REV --dry-run --json
"$PF" complete ID --file proof.json --reason "Проверено" --revision REV --preview-digest PREVIEW --json
"$PF" receipt ID --json
```

Если после закрытия изменились ссылки, укажите редакцию результата из `complete`
в команде `receipt ID --revision SHA256`. При `matchesCurrent: false` протокол
относится только к выбранной исторической редакции.

Запись разделов и переходы работают также в составном формате. Для восстановления
после прерывания следуйте [порядку проверки блокировки и журнала](docs/acceptance.md).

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
В режиме manual прежний статус Merged читается для совместимости. Ручное свидетельство
не увеличивает счётчик слияний. Для GitLab и GitHub переносимые схемы используют статус Merged и номер !7 или #7
в седьмом столбце этапа. Передайте доверенный провайдер в createPlanStage и вызовите
api.delivery. В объект доказательств добавьте mergeRequests для GitLab или pullRequests
для GitHub. Ключом служит ID этапа, значением служит объект с полями number, target,
base, head и merged. В input укажите SHA слияния. CLI delivery сам не подключается
к удалённому сервису. Строгий профиль vinteo-v1 сохраняет отдельную проверку слияния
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

Схемы lightweight, standard и strict используют именованные разделы. Без конфигурации
выбирается профиль vinteo-v1 с 24 разделами. Для него доступны также impact, readiness,
mr, diff, review и запись карточек. Команда mr формирует описание локально. Для чтения GitLab
в readiness задайте доверенный адрес проекта через `--project` и настройте glab.
Проверка удалений контрактов через `--gitlab` остаётся в проектном адаптере.
В переносимом проекте используйте graph и delivery для анализа связей и подтверждений.

## Обновление и возврат

Сохраните копию исходных планов, конфигурации, манифестов, инструкций и предыдущего архива.
Установите новую версию отдельно, проверьте `update --dry-run --json`, согласуйте конфликты,
затем выполните `update --revision SHA256`, doctor и проверки проекта.
Для возврата восстановите сохранённые файлы и прежний инструмент вместе.
Более старый инструмент может отклонить новый манифест. В репозитории есть подробный
протокол в docs/migration.md, описание графа в docs/roadmap.md и правила совместной работы
в docs/coordination.md. Примеры интеграций расположены в examples и поставляются отдельно.
