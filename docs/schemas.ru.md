# Настройка схем планов

[English](schemas.md) · [Установка](../README.ru.md#сборка-и-установка) · [Способы поставки](plan-delivery.ru.md)

Схема задаёт разделы плана, их заголовки и обязательность. Планы v2 используют схему проекта. Для [каждого управляемого плана v3 или v4](#два-плана-в-одном-проекте) можно выбрать свою схему.
Если нужны другие разделы, создайте локальную схему. Если меняется только способ поставки
этапов переносимой схемы, настройте `provider`, `workflow.delivery` и при необходимости `planDelivery` в конфигурации проекта.

## Выберите основу

| Схема | Когда подходит | Обязательные разделы |
| --- | --- | --- |
| [lightweight](../schemas/lightweight/schema.yaml) | Небольшая задача | `goal`, `scope`, `stages`, `checks` |
| [standard](../schemas/standard/schema.yaml) | Обычная разработка, выбор по умолчанию при `init` | Всё из `lightweight` плюс `architecture`, `risks`, `requirements` |
| [strict](../schemas/strict/schema.yaml) | Нужно связать требования с проверками | Всё из `standard` плюс `traceability`, `evidence`, `limits` |
| [enterprise](../schemas/enterprise/schema.yaml) | GitLab и обязательное согласование плана | 24 нумерованных раздела. Для `init` нужны русский язык и GitLab |

Первые три схемы переносимы. В `strict` укажите в `traceability` связи вида
`FR-01 → ST-01 → CHECK-01` с существующими записями.

Настройки проекта используют `version: 2`, определения схем — `version: 1`. В заголовке плана поле `schemaVersion` равно 2, 3 или 4. Все три формата сохраняют `strategy`. У управляемых планов v3 и v4 в API также доступно поле `composition`. Для записи v4 нужен [протокол реестра 2](migration.md#registry-protocol-2). Перед сменой схемы [перенесите старые настройки и планы](migration.md#catalog-migration).

Для [enterprise и его наследников](plan-delivery.ru.md#enterprise) наследуйте фиксированную структуру через `sections: {}`. Потомок может добавить обязательные правила workflow и сузить `planDelivery`. Разрешения проекта, родителей и доверенного источника пересекаются. Исключите `workflow.delivery` и `schemaVersion` из конфигурации.

Выполняйте команды из корня Git-проекта. В примерах `planstage` — установленный CLI.
При локальной установке используйте `./node_modules/.bin/planstage` или `"$PF"` из README.

```sh
planstage schema list
planstage schema validate standard --json
planstage config --json
```

Первая команда перечисляет доступные имена, вторая показывает разделы и правила с учётом
наследования, третья выводит действующие настройки проекта.

## Добавьте разделы команды

Для встроенной схемы пропустите этот шаг и подставьте её имя вместо `team` при инициализации.
Пример плана ниже рассчитан на `team`.
В примере команда хочет видеть порядок отката в каждом плане и оставлять заметки по желанию.

```sh
planstage schema create team --extends lightweight --dry-run
planstage schema create team --extends lightweight
```

Команда создаёт только `.planstage/schemas/team/schema.yaml`. Без `--extends` родителем станет
`standard`. Существующий файл команда не перезапишет. Замените содержимое созданного файла целиком.

```yaml
version: 1
extends: lightweight
sections:
  scope:
    ru: Границы изменения
    en: Change scope
  rollback:
    ru: Откат
    en: Rollback
    required: true
  notes:
    ru: Заметки
    en: Notes
    required: false
```

```sh
planstage schema validate team --json
planstage config --schema team --language ru --json
```

В `sections` должно быть шесть разделов. У `scope` изменились заголовки, сохранились позиция
и обязательность. Новые разделы добавились в конец. Обе команды только читают данные.
Параметры `config` действуют на один вызов.

## Подключите схему в новом проекте

Для примера нужна ветка `main` хотя бы с одним коммитом. Сначала просмотрите изменения.

```sh
planstage init --non-interactive --schema team --language ru --provider local --branch main --agents none --dry-run --json
```

Проверьте `files`, `dirs` и пустой список `conflicts`. Замените `REV` значением `revision` из просмотра.

```sh
planstage init --non-interactive --schema team --language ru --provider local --branch main --agents none --revision REV
planstage config --json
planstage create --name "Пауза таймера" --slug timer --issue DEMO-1 --base main
```

Проверьте `schema: team` в `.planstage/config.yaml` и в начале созданного плана.
В файле из поля `path` сохраните заголовок документа и паспорт. Заполните разделы по образцу.

```md
## 1. Цель {#goal}

Игрок может приостановить таймер.

## 2. Границы изменения {#scope}

Только локальный раунд.

## 3. Этапы {#stages}

| ST-01 | Добавить паузу | Нет | 10 | 0 | 10 | - | Pending |

## 4. Проверки {#checks}

| CHECK-01 | ST-01 Время на паузе не меняется | Pending |

## 5. Откат {#rollback}

Отключить кнопку паузы и вернуть непрерывный отсчёт.

## 6. Заметки {#notes}
```

```sh
planstage read timer rollback --json
planstage validate timer --mode review --json
planstage doctor
planstage check --all
```

В ответе `read` должен быть текст отката. Проверка `review` допускает пустые заметки.
Если оставить пустым и `rollback`, появится `MISSING_SECTION` для этого раздела.

## Измените схему в существующем проекте

Этот порядок меняет общую схему для планов v2 в проекте с манифестом. Чтобы выбрать другую схему для отдельного плана v3, используйте [пересмотр через migrate-composition](coordination.md#доверие-и-восстановление).
У `enterprise` другие каталоги и формат документа. Переход с него требует отдельной миграции.

1. Сохраните копию настроек, манифеста и планов. Проверьте переход в отдельной копии проекта.
   В старых установках с `.planflow` используйте этот каталог вместо `.planstage` во всех путях.
2. Проверьте новую схему через `planstage schema validate team`. В `.planstage/config.yaml` задайте
   `schema: team` на верхнем уровне. Язык новых заголовков задаёт `project.language`.
   Если меняете разделы уже выбранной локальной схемы, достаточно отредактировать её `schema.yaml`.
3. Выполните `planstage update --dry-run --json`. Разрешите конфликты вручную и повторите просмотр.
   При пустом `conflicts` выполните `planstage update --revision REV` с последним значением `revision`.
   Команда обновляет шаблон и управляемые файлы. Существующие планы остаются прежними.
4. Сверьте все переносимые планы, включая архивные, с новой схемой. При смене имени прежнее поле
   `schema` в заголовке вызовет `UNSUPPORTED_SCHEMA`. Перенесите содержимое, сохраните ID и ссылки,
   согласуйте поле `schema` и заполните новые обязательные разделы. Изменение текста меняет редакцию
   плана. Прежние доказательства и протоколы относятся к старой редакции.
5. Проверьте каждый изменённый план через `planstage validate ID --mode review`, затем выполните
   `planstage doctor` и `planstage check --all`. Храните локальную схему в Git вместе с конфигурацией.

## Правила schema.yaml

- Укажите `version: 1`, одного родителя `extends` и карту `sections`. Для наследования без новых
  разделов подходит `sections: {}`. Циклы запрещены. В цепочке допускается до 24 схем вместе со встроенными.
- Имена схем и разделов соответствуют `^[a-z][a-z0-9-]{0,62}$`. Имена свойств `Object.prototype`,
  например `constructor`, запрещены. Имена встроенных схем зарезервированы.
- Новый раздел требует непустых однострочных `ru` и `en` без символов `{ } < >` и логического
  `required`. Для унаследованного раздела укажите только изменения. Обязательный раздел нельзя
  удалить или сделать необязательным. Если нужны только четыре основных раздела, наследуйте `lightweight`.
  В Markdown сохраняйте якорь `{#id}` у заголовка второго уровня. По нему PlanStage находит раздел.
- Поле `workflow` необязательно. Его правила принимают только `true`. Наследники enterprise также могут сузить способы поставки через поле верхнего уровня `planDelivery`.
  `requireFinalAcceptance` уже включено при `init`. Для `requireStageMerge` и `requireSuccessfulCI`
  нужна поставка через MR или PR. В переносимых схемах включение `requirePlanApproval` или
  `requirePlanMerge` оставляет проверку допуска в состоянии `UNKNOWN`. См. [проверку MR плана](reviewed-plan.ru.md).
- Размер локального YAML-файла ограничен 64 КиБ. Исключите повторяющиеся ключи, ссылки на якоря
  YAML и слияние через `<<`. При ошибке `schema validate ID --json` проверьте `file` и `field`.
- `version` в файле схемы и `schemaVersion` в заголовке плана имеют разное назначение.
  Для обоих форматов плана локальная схема сохраняет `version: 1`.

## Два плана в одном проекте

В v3 схема задаёт базовые разделы, тип добавляет обязательные разделы, а стратегия определяет способ поставки. Например, в одном каталоге можно вести такие планы.

| План | Схема и тип | Поставка | Выполнение |
| --- | --- | --- | --- |
| Search | `strict` + `feature` | MR в `main` | До двух независимых этапов одновременно, люди и агенты |
| Total | `standard` + `bugfix` | Коммит в `main` | По одному этапу, один активный агент |

Для примера нужен новый Git-проект с первым коммитом в `main` и установленным CLI. Создание черновиков не обращается к GitLab. Для подтверждения MR позже понадобится провайдер GitLab.

```sh
planstage init --non-interactive --schema standard --provider local --branch main --agents none
```

Добавьте оба блока на верхний уровень `.planstage/config.yaml`. Проект разрешает два способа поставки. Набор `team` выбирает один из них.

```yaml
planDelivery:
  allowed: [direct-commit, direct-mr]
  epicMerge: [none]
composition:
  projectId: shop
  actors: {alice: human, bot: agent}
  allowed:
    schemas: [standard, strict]
    types: [feature, bugfix]
  maxParallel: 2
  defaults:
    execution: {mode: sequential}
  presets:
    team:
      schema: strict
      type: feature
      execution: {mode: parallel, maxParallel: 2}
      actors: {mode: mixed}
      strategy: {delivery: mr, target: main}
```

Проверьте результат первой команды и подставьте значение `digest` вместо `<digest>`. Режим `declared` подходит для доверенной локальной среды. Он принимает имя без проверки личности.

```sh
planstage enroll --project shop --mode declared --actor alice --dry-run --json
planstage enroll --project shop --mode declared --actor alice --operation-id join-1 --digest '<digest>' --json

planstage create --name Search --slug search --issue SHOP-1 --base main \
  --actor alice --operation-id search-1 --preset team --json
planstage create --name Total --slug total --issue SHOP-2 --base main \
  --actor alice --operation-id total-1 --schema standard --type bugfix \
  --composition '{"actors":{"mode":"agent"},"strategy":{"delivery":"commit","target":"main"}}' --json
planstage list --json
```

В выводе `list` сравните `schema`, `type`, `strategy` и `composition.execution` у обоих планов. Откройте файлы по полю `path`. У Search есть раздел трассировки, у Total — воспроизведение ошибки, причина и проверка регрессии.

Это черновики. До первого назначения заполните обязательные разделы и укажите пути этапов параллельного плана. При создании их можно передать через `--sections` и `--stage-files '{"ST-01":["src/search.ts"],"ST-02":["tests/search.ts"]}'`. Для уже созданного плана меняйте пути через `migrate-composition` с предварительным просмотром. Затем [опубликуйте общую редакцию и назначьте исполнителя](coordination.md#управляемые-планы-v3).

### Как выбираются настройки

1. PlanStage применяет `composition.defaults`, затем один набор `--preset`, затем явные поля `--schema`, `--type` и `--composition`. Не дублируйте одно поле во флаге и JSON.
2. Схема, проект и доверенный источник ограничивают выбор. `composition.allowed` задаёт допустимые варианты, `composition.required` — обязательные проверки, `composition.maxParallel` — верхнюю границу для каждого плана. В режиме `sequential` лимит всегда равен 1. Способы поставки задаёт `planDelivery.allowed`, конечную ветку — `git.target`.
3. План сохраняет итоговые значения и SHA-256 определений. Правка набора влияет на новые планы. При изменении определений проверьте расхождения и явно обновите затронутые планы через `migrate-composition`. При ужесточении правил проверьте, что сохранённые настройки остаются допустимыми.

В переносимом семействе можно сочетать `lightweight`, `standard`, `strict` и их разрешённых наследников. Встроенные типы — `feature`, `bugfix`, `migration`, `refactoring` и `research`. В v3 проекты enterprise используют только своё семейство, 24 раздела и тип `feature`.

## Смешанный каталог v4

В `planstage ui` и `planstage create --interactive` выберите схему для конкретного плана. В одном каталоге могут находиться все четыре схемы. Схема проекта остаётся значением по умолчанию. Ограничения `composition.allowed` и доверенные настройки сохраняются.

При выборе `enterprise` мастер оставляет тип `feature` и собирает 24 раздела на русском языке. Укажите владельца плана, участников приёмки и дату пересмотра в формате YYYY-MM-DD. В API это поля `passport.owner`, `passport.participants` и `passport.reviewDate`. Их можно дополнить до ревью. В `composition.strategy` укажите разрешённую поставку `commit` или `mr` и целевую ветку. Локальный коммит этапа не подтверждает согласование и слияние самого плана в GitLab.

Если проект требует согласования или слияния плана, переносимую схему v4 можно только просмотреть. Для записи выберите семейство `enterprise`. Причина ограничения в API — `PLAN_APPROVAL_UNKNOWN`. Смена схемы не меняет правила существующих планов.

Для отдельного плана можно потребовать независимое ревью и ручную приёмку через `--composition '{"review":{"stage":"required","independent":true},"acceptance":{"manual":"required"}}'`. Нужны [доверенные свидетельства](coordination.md#доверие-и-восстановление). Без них соответствующая проверка вернёт `UNKNOWN`.

При подключении существующего проекта остановите запись в старых клиентах и [сверьте перечень через `list --status` для всех состояний](coordination.md#до-подключения). Просмотр `enroll` показывает только число планов. Зарегистрированные v2 сохраняют правила допуска до явной миграции. Сразу после подключения для записи нужны полный ID, `--actor` и при применении `--operation-id`. Возврат старого Markdown после миграции не восстанавливает исключение в реестре.
