# PlanStage · иллюстрированное руководство

[На главную](README.md) · [Сборка и установка](#сборка-и-установка) · [Первый план](#первый-план) · [Старые проекты](guide/legacy.md)

**Как превратить сложную идею в подробное техническое задание, которое ИИ-агенты смогут реализовать автономно, а результат можно будет объективно проверить и принять?**

Пройдём путь от просьбы «добавить поиск» до приёмки конкретной версии. В [обзоре](README.md) находятся иллюстрации 01–08, здесь — первый запуск, в пяти главах — решения, которые нужно принять по ходу разработки.

| Глава | Что получится | Схемы |
|---|---|---|
| [1. От идеи к ТЗ](guide/specification.md) | Сценарии, ограничения, требования и тесты | 11–18 |
| [2. Правила проекта](guide/configuration.md) | Схема, порядок работы, исполнители и лимиты | 19–26 |
| [3. Работа агентов](guide/agents.md) | Поручение, контекст, зависимости и восстановление | 27–34 |
| [4. Проверка и приёмка](guide/verification.md) | Доказательства, согласования и протокол | 35–42 |
| [5. Продолжение разработки](guide/continuation.md) | Изменение требований, история и перенос | 43–50 |

Уже знаете, как работает ваша команда? Возьмите [готовую пару конфигурации и плана](https://github.com/Krivega/planstage/blob/main/examples/core/README.md). Для работы с агентами есть примеры резервирования задач, назначения координатором и [согласования решения с Superpowers](https://github.com/Krivega/planstage/blob/main/docs/core-superpowers.ru.md). Для действующего проекта сначала выберите [вариант обновления](guide/legacy.md#обновление-и-возврат).

## Сборка и установка

Здесь описана локальная предварительная сборка **0.16.0-alpha.4**. Для запуска нужны Node.js 22.20.0 или новее и npm. Для сборки возьмите соответствующую копию исходников. Команды рассчитаны на sh, bash или zsh.

```sh
npm ci --ignore-scripts
npm test
npm pack
ARCHIVE="$PWD/planstage-0.16.0-alpha.4.tgz"
```

### Установка из архива

Если архив уже есть, задайте `ARCHIVE` абсолютным путём к нему и сверьте SHA-256 со значением от поставщика. Для практикума создайте отдельный проект. Это позволит попробовать v5 без изменений существующего репозитория.

```sh
DEMO=$(mktemp -d)
cd "$DEMO"
npm init -y
mkdir -p vendor
cp "$ARCHIVE" vendor/
npm install --save-dev --save-exact --ignore-scripts ./vendor/planstage-0.16.0-alpha.4.tgz
PF="$PWD/node_modules/.bin/planstage"
"$PF" --version
```

Для повторной установки в другой копии сохраните `package.json`, `package-lock.json` и архив в `vendor/`. Для первой установки потребуются доступ к зависимостям или заполненный кеш npm.

## Первый план

Выполняйте команды в одной оболочке. Если вы уже создали `search` по инструкции на главной, задайте `PF="$PWD/node_modules/.bin/planstage"` в корне проекта и начните со второй команды.

```sh
"$PF" create --name "Поиск по каталогу" --slug search --issue CAT-1 --json
echo '{"id":"search"}' | "$PF" core status --json
```

![Обычный create создаёт черновик плана v5 и настройки Core. Дальше добавьте задачи и активируйте план.](assets/planstage-start.ru.svg)

Убедитесь, что `plan.version` равен `5`, а `plan.status` равен `draft`. Короткое имя `search` стало ID. Номер задачи доступен в `plan.documents.issue`. Обычный `create` выполняет предложение плана через `propose`. Для просмотра без записи добавьте `--dry-run`. Если хотите заранее выбрать схему, до создания плана в чистом каталоге выполните `"$PF" init --schema lightweight --language ru`.

![Обычный create сохраняет черновик. Через revise добавляют задачи, activate переводит план в работу, complete закрывает его после выполнения условий.](assets/planstage-lifecycle.ru.svg)

### Добавьте задачи

В новом файле `search.json` сохраните подготовленное изменение. Для краткости здесь приведены четыре задачи. Подробное ТЗ для них разобрано в [главе 1](guide/specification.md).

```json
{
  "id": "search",
  "reason": "Согласовали сценарии поиска",
  "change": {
    "units": [
      {"id":"T-01","title":"Контракт","criterion":"Различимы пустая выдача и тайм-аут","dependsOn":[]},
      {"id":"T-02","title":"Сервер","criterion":"Для запроса без совпадений возвращается пустой список","dependsOn":["T-01"]},
      {"id":"T-03","title":"Интерфейс","criterion":"Повтор сохраняет запрос","dependsOn":["T-01"]},
      {"id":"T-04","title":"Приёмочные тесты","criterion":"Проверены все три сценария","dependsOn":["T-02","T-03"]}
    ]
  }
}
```

### Проверьте и подтвердите изменение

Для команд `core` с записью сначала посмотрите изменения. Если `status` равен `READY`, сверьте `plan` и `changes`. Чтобы подтвердить именно этот просмотр, передайте тот же запрос с полученными `operationId` и `digest`. Ниже две функции для практикума. Они отделяют просмотр от подтверждения и сохраняют исходный запрос в текущей оболочке.

```sh
planstage_preview() {
  PS_ACTION="$1"
  PS_BODY="$2"
  PS_RESULT=$("$PF" core "$PS_ACTION" --preview --json <<EOF
$PS_BODY
EOF
  ) || { printf '%s\n' "$PS_RESULT"; PS_ACTION=""; return 1; }
  printf '%s\n' "$PS_RESULT"
}

planstage_confirm() {
  test -n "$PS_ACTION" || return 1
  PS_INPUT=$(printf '%s' "$PS_RESULT" | node -e '
    const view = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    if (view.status !== "READY" || !view.operationId || !view.digest) process.exit(1)
    console.log(JSON.stringify({...JSON.parse(process.argv[1]), operationId: view.operationId, digest: view.digest}))
  ' "$PS_BODY") || return 1
  printf '%s\n' "$PS_INPUT" | "$PF" core "$PS_ACTION" --apply --json
}
```

Запросите просмотр. Вы должны увидеть четыре задачи с зависимостями из `search.json`.

```sh
planstage_preview revise "$(cat search.json)"
```

После согласования результата выполните отдельно

```sh
planstage_confirm
```

Дальше применяйте `planstage_confirm` только после проверки каждого нового просмотра. Если срок просмотра истёк, получите новый. При потере ответа сохраните исходный ID и [проверьте исход операции](guide/agents.md#если-связь-прервалась).

### Активируйте план

```sh
planstage_preview activate '{"id":"search"}'
```

Подтвердите просмотр. Теперь проверьте, как работает зависимость. Следующая попытка должна вернуть `BLOCKED` с причиной `DEPENDENCY_PENDING`, пока T-01 не завершена. Это ожидаемый отказ с кодом выхода 1.

```sh
echo '{"id":"search","unit":"T-03"}' | "$PF" core begin --preview --json
```

Получите первую доступную задачу и её контекст.

```sh
echo '{"id":"search"}' | "$PF" core next --json
echo '{"id":"search","unit":"T-01","mode":"focused"}' | "$PF" core context --json
```

### Выполните работу

Начните с контракта и подтвердите просмотр начала задачи.

```sh
planstage_preview begin '{"id":"search","unit":"T-01"}'
```

После `planstage_confirm` согласуйте, как сервер обозначает пустую выдачу и как клиент распознаёт тайм-аут. Сохраните решение в проекте. Когда критерий T-01 выполнен, запросите завершение задачи и отдельно подтвердите его.

```sh
planstage_preview finish '{"id":"search","unit":"T-01"}'
```

Повторите цикл `context → begin → работа → finish` для T-02 и T-03 в любом порядке, затем для T-04. В каждом вызове заменяйте ID задачи. В учебной конфигурации вы сами проверяете фактический результат. Команда `finish` записывает прогресс. Для автоматической проверки подключите [обработчики тестов](guide/verification.md).

### Закройте план

Сверьте три сценария с работающей версией. Если всё выполнено, просмотрите закрытие и подтвердите его через `planstage_confirm`.

```sh
planstage_preview complete '{"id":"search"}'
```

После успешного подтверждения прочитайте сохранённый протокол.

```sh
echo '{"id":"search","generation":1}' | "$PF" core receipt --json
```

### Где искать подробности

- [Приоритеты настроек и обязательные документы](https://github.com/Krivega/planstage/blob/main/docs/core-configuration.ru.md) · [Пример с запуском проверки и приёмкой](https://github.com/Krivega/planstage/blob/main/examples/core/README.md#строгий-процесс-с-реальной-проверкой)
- [Справочник Core](https://github.com/Krivega/planstage/blob/main/docs/core.ru.md) · [Планирование](https://github.com/Krivega/planstage/blob/main/docs/core-planning.ru.md) · [Правила принятия решений](https://github.com/Krivega/planstage/blob/main/docs/core-decisions.ru.md)
- [Экспорт навыка](https://github.com/Krivega/planstage/blob/main/docs/core-clients.ru.md) · [Переход с прежних форматов](https://github.com/Krivega/planstage/blob/main/docs/core-migration.ru.md) · [Проверка сборки](https://github.com/Krivega/planstage/blob/main/docs/core-qualification.ru.md)
- [Подготовка выпуска для сопровождающих](https://github.com/Krivega/planstage/blob/main/skills/planstage-release/SKILL.md)

Ссылки на справочные материалы ведут в ветку main. Для точного совпадения с локальной сборкой открывайте соответствующие документы из той же копии исходников.

**Дальше → [От идеи к ТЗ](guide/specification.md)**
