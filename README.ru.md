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
| [5. Продолжение разработки](guide/continuation.md) | Изменение требований, история и форматы | 43–50 |

[Три готовых проекта OpenSpec](https://github.com/Krivega/planstage/blob/main/examples/core/README.md) · [Согласование с Superpowers](https://github.com/Krivega/planstage/blob/main/docs/core-superpowers.ru.md) · [Существующие установки](guide/legacy.md#обновление-и-возврат)

## Сборка и установка

Здесь описана сборка из этой рабочей редакции исходников с сохранившимся номером **0.16.0-alpha.4**. Прежний архив с тем же номером может содержать Core v5. Сверяйте происхождение и SHA-256. Для запуска нужны Node.js 22.20.0 или новее и npm. Для сборки возьмите соответствующую копию исходников. Команды рассчитаны на sh, bash или zsh.

```sh
npm ci --ignore-scripts
npm test
npm pack
ARCHIVE="$PWD/planstage-0.16.0-alpha.4.tgz"
```

### Установка из архива

Если архив уже есть, задайте `ARCHIVE` абсолютным путём к нему и сверьте SHA-256 со значением от поставщика. Для практикума создайте отдельный проект. Это позволит попробовать Core без изменений существующего репозитория.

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


Работайте в отдельном каталоге из предыдущего раздела. Если вы уже выполнили команды из [краткой инструкции](README.md#первый-план), сразу [добавьте материалы](#добавьте-материалы). Повторный `init` вернёт `CONFIG_OCCUPIED`.

Для упражнения подготовим обычное изменение OpenSpec с тестовыми данными. Схема `spec-driven` входит в OpenSpec 2.4.1. В существующем проекте пропустите создание файлов и используйте его реальный ID и схему.

```sh
git init -q
mkdir -p openspec/changes
printf 'schema: spec-driven\n' > openspec/config.yaml
"$PF" init --json
```

### Добавьте материалы

В новом учебном проекте выполните следующие команды из корня проекта.

```sh
PF="$PWD/node_modules/.bin/planstage"
git -c user.name=Demo -c user.email=demo@example.invalid commit --allow-empty -qm Start
DIR=openspec/changes/add-catalog
mkdir -p "$DIR"
printf 'schema: spec-driven\nskip_specs: true\n' > "$DIR/.openspec.yaml"
printf '# Change: Поиск\n\n## Why\nНужны данные каталога.\n\n## What Changes\nДобавим товар для проверки поиска.\n' > "$DIR/proposal.md"
printf '## Context\nКаталог содержит массив названий.\n' > "$DIR/design.md"
printf '## 1. Каталог\n- [ ] 1.1 Добавить товар\n- [ ] 1.2 Проверить поиск\n' > "$DIR/tasks.md"
export PLANSTAGE_SESSION="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
echo '{"id":"add-catalog"}' | "$PF" core status --json
```

В ответе найдите `managed:false`, источник схемы в `binding` и следующее действие `attach`. Ключ сеанса держите в текущей оболочке, не передавайте его другому исполнителю. [Новая работа без существующего изменения](https://github.com/Krivega/planstage/blob/main/docs/core.ru.md) начинается с `create` или `propose`.

### Добавьте задачи

Сохраните запрос в `attach.json`. Тексты задач находятся только в `tasks.md`. В этом учебном проекте поведение продукта сохраняется. Для изменения поведения из [главы 1](guide/specification.md) нужны дельты требований и их проверки.

```json
{
  "id": "add-catalog",
  "graph": {
    "noDeltaReason": "Меняются только тестовые данные",
    "units": [
      {"id":"T-01","kind":"stage","criterion":"В каталоге появилась тестовая запись","paths":["catalog.json"]},
      {"id":"T-02","kind":"stage","criterion":"Поиск возвращает добавленную запись","dependsOn":["T-01"]}
    ]
  }
}
```

### Проверьте и подтвердите изменение

Определите две функции для одного запроса. Для большой команды используйте клиент с защищённым хранением запросов. При потере ответа до повторения проверьте состояние по [инструкции восстановления](guide/agents.md#если-связь-прервалась).

```sh
planstage_preview() {
  PS_ACTION=""
  PS_BODY="$2"
  PS_RESULT=$(printf '%s\n' "$PS_BODY" | "$PF" core "$1" --preview --json) ||
    { printf '%s\n' "$PS_RESULT"; return 1; }
  PS_ACTION="$1"
  printf '%s\n' "$PS_RESULT"
}

planstage_confirm() {
  test -n "$PS_ACTION" || return 1
  PS_INPUT=$(printf '%s' "$PS_RESULT" | node -e '
    const view = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    const {operationId, digest, confirmation} = view
    if (view.status !== "READY" || !operationId || !digest) process.exit(1)
    console.log(JSON.stringify({...JSON.parse(process.argv[1]), operationId, digest, confirmation}))
  ' "$PS_BODY") || return 1
  printf '%s\n' "$PS_INPUT" | "$PF" core "$PS_ACTION" --apply --json
}
planstage_preview attach "$(cat attach.json)"
```

Сверьте `diff` с задачами и правилами проекта. В `tasks.md` после номеров появятся T-01 и T-02, рядом появится `stages.yaml`. После согласия на эти изменения выполните отдельно

```sh
planstage_confirm
echo '{"id":"add-catalog"}' | "$PF" core status --json
```

### Активируйте план

Подключён черновик формата 6. Проверьте `plan.status`, `effective.sources` и `nextActions`. Для каждой последующей записи по плану используйте актуальный `stamp` целиком как `expected`. Обычная команда без доверенного приложения остановится на просмотре активации с `UNKNOWN / ARCHIVE_POLICY`. Передать разрешение через JSON нельзя. [Интерактивный пример](https://github.com/Krivega/planstage/blob/main/docs/core-superpowers.ru.md) показывает активацию через приложение в отдельной копии.

### Выполните работу

В приложении согласуйте `activate`, запросите `next` и [контекст T-01](guide/agents.md#контекст-задачи). При необходимости получите резерв. Перед правкой подтвердите `begin` и дождитесь `canEdit:true`. Добавьте тестовый товар. `finish` проверяет критерий по фактам клиента и меняет отметку. Следующую задачу выбирайте заново. Для ручной приёмки используйте [правила проекта](guide/configuration.md#конфигурация-и-файлы) и [свидетельство решения](guide/verification.md#решение-о-приёмке).

### Закройте план

Сверьте `checks`, `delivery` и результаты `verify`, согласуйте `accept`. Перед `complete` проверьте комплект архива и всех спецификаций и получите разрешение на публикацию. При потере ответа сверьте журнал. После закрытия первого поколения запросите ссылку на протокол и SHA-256.

```sh
echo '{"id":"add-catalog","generation":1}' | "$PF" core receipt --json
```

<details>
<summary>Две исторические иллюстрации для Core v5. В этой сборке порядок изменился</summary>

![Обычный create создаёт черновик плана v5 и настройки Core. Дальше добавьте задачи и активируйте план.](assets/planstage-start.ru.svg)

![Обычный create сохраняет черновик. Через revise добавляют задачи, activate переводит план в работу, complete закрывает его после выполнения условий.](assets/planstage-lifecycle.ru.svg)

</details>
