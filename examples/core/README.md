# Подключение трёх проектов OpenSpec

Примеры поставляются в исходниках отдельно от архива npm. В собранной копии PlanStage выберите одну папку в `examples/core`. Каждая содержит проект с конфигурацией `.planstage/core.yaml` версии 4, настройками OpenSpec и неподключённым изменением `add-catalog`. Две пользовательские схемы включают собственные шаблоны. Их выбор относится только к копии проекта.

| Папка | Где хранится единственный список | Что добавляет attach |
|---|---|---|
| [spec-driven](spec-driven/attach.json) | `tasks.md` встроенной схемы | ID после номера 1.1 и граф рядом |
| [worklist](worklist/openspec/schemas/worklist/schema.yaml) | `work/*.md` материала worklist | ID в исходном файле и граф вне схемы |
| [planstage](planstage/openspec/schemas/planstage/schema.yaml) | `stages/*/tasks.md` | ID первым в описании и граф, объявленный в схеме |

## Подготовьте копию

Из корня исходников после `npm run build` выполните в одной оболочке. Замените значение `SCHEMA` для другого проекта. Не копируйте схемы поверх рабочей конфигурации.

```sh
SCHEMA=spec-driven
DEMO=$(mktemp -d)
mkdir "$DEMO/bin"
ln -s "$PWD/bin/planstage.mjs" "$DEMO/bin/planstage"
export PATH="$DEMO/bin:$PATH"
cp -R "examples/core/$SCHEMA" "$DEMO/project"
cd "$DEMO/project"
git init -q
git -c user.name=Demo -c user.email=demo@example.invalid commit --allow-empty -qm Start
```

## Просмотрите подключение

```sh
planstage core list --json
planstage core status --json < selection.json
planstage core attach --preview --json < attach.json
```

В каталоге изменение имеет `managed:false`. В `binding` проверьте источник схемы. Сравните `diff` с исходными файлами. Граф содержит критерий для T-01. Правила поиска сохраняются, поэтому `skip_specs: true` сопровождается `noDeltaReason`. На этом шаге файлы не меняются.

После проверки используйте [функции подтверждения](../../README.ru.md#проверьте-и-подтвердите-изменение), задав `PF="$DEMO/bin/planstage"`. Запросите `planstage_preview attach "$(cat attach.json)"` и сверьте новый просмотр перед `planstage_confirm`. Получите `status` заново. Черновик ожидает отдельной активации. Если приложению неизвестно, обязателен ли архив, `activate` остановится с `ARCHIVE_POLICY`.

[Автоматический практикум](../../tests/e2e/core-recipes.test.mjs) выполняет все три проекта в одноразовых Git-копиях. Клиент задаёт правила архива и подтверждает `begin`. Перед добавлением товара `finish` отклоняется. После записи он проверяет критерий по `catalog.json`, закрывает план через `complete` с разрешением только на локальную публикацию и сверяет протокол поколения. [Отдельный пример](../../docs/core-superpowers.ru.md) показывает согласование с независимым рецензентом. Локальные результаты не подтверждают внешнее ревью или публикацию.

## Строгий процесс с реальной проверкой

Вариант для отдельной копии `spec-driven`. До подключения добавьте в `graph` запроса `attach.json` поле `checks` со значением ниже.

```json
[{"id":"C-01","unit":"T-01","type":"contract","required":true}]
```

Приложение передаёт [catalogChecks(root)](checks.mjs) в параметры `createPlanStageCore`. Обработчик читает только `catalog.json` и проверяет, есть ли строка «Чай» в массиве названий. После активации и допуска к работе сохраните в файле `["Кофе"]`. Просмотрите `verify` в режиме `final`, подтвердите запуск. В этом случае результат `BLOCKED`. После замены содержимого на `["Чай"]` выполните новый просмотр и запуск.

Передайте полученные `observations` через `evidence` и `finishFacts.observations` доверенного приложения. Даже если критерию соответствует и новый массив `["Чай","Кофе"]`, старый отчёт уже неприменим. Повторите проверку перед `finish`. Полный исполняемый пример находится в [проверке P29](../../tests/e2e/core-recipes.test.mjs).

## Граница форматов

Для Core v5 и более ранних планов нет переноса или исполнения в новом Core. Рецепты назначения владельца и миграции из прежней редакции неприменимы. [Что сохранить перед началом новой работы](../../docs/core-migration.ru.md).
