# Готовые конфигурации PlanStage Core v5

Выберите строку по тому, что должно остановить работу. В каждом каталоге есть `core.yaml` для проекта и `plan.json` с телом запроса на один план. Файлы рассчитаны на разные временные проекты. Пакет npm содержит [руководство](../../guide/configuration.md), сами примеры находятся в исходниках.

Условия в таблице относятся к указанным парам файлов. Схему, тип и процесс по умолчанию можно переопределить в новом плане. В примере `strict` выбор закреплён через [списки разрешённых значений](../../docs/core-configuration.ru.md#как-выбрать-значения-и-закрепить-ограничения).

| Задача | Настройки и входные данные | Как проверить выбор |
|---|---|---|
| Одна небольшая правка | [quick](quick/core.yaml) · [план](quick/plan.json) | Достаточно цели и задачи с критерием. Фактический результат сверяет человек |
| Исправление ошибки | [bugfix](bugfix/core.yaml) · [план](bugfix/plan.json) | Без `reproduction` активация невозможна даже при `quick` |
| Исследование задержки | [research](research/core.yaml) · [план](research/plan.json) | `guided` запрашивает исследование и вопросы до разбивки на задачи |
| Функция с изменением API | [feature](feature/core.yaml) · [план](feature/plan.json) | После предложения можно готовить требования и проект параллельно. T-02 ждёт выполнения T-01 |
| Выбор варианта с согласованием | [superpowers](superpowers/core.yaml) · [план](superpowers/plan.json) | До активации нужен ответ по конкретной редакции `design`. [Интерактивный пример](../../docs/core-superpowers.ru.md) |
| Один ответственный | [owner](owner/core.yaml) · [план](owner/plan.json) | План хранится в каталоге. Чужой `begin` запрещён. Перед `complete` нужно ручное `accept` |
| Самостоятельный выбор задач | [parallel](parallel/core.yaml) · [план](parallel/plan.json) | Два исполнителя могут занять API и интерфейс. Занятый `src/api` закрывает и `src/api/metrics` |
| Распределение координатором | [coordinator](coordinator/core.yaml) · [план](coordinator/plan.json) | `lead` назначает T-01 исполнителю `bob`. Самоназначение через `claim` запрещено |
| Рефакторинг с заранее назначенным исполнителем | [refactoring](refactoring/core.yaml) · [план](refactoring/plan.json) | Нужны `invariants`. Право взять T-01 есть у `alice` |
| Миграция параметра поиска | [migration](migration/core.yaml) · [план](migration/plan.json) | Нужен `rollback`. Задачи выполняют по очереди. Без измерения размера начало работы остановится |
| Ревью и обязательный тест | [strict](strict/core.yaml) · [план](strict/plan.json) | Требуется решение по архитектуре. При изменении `copy.json` проверку C-01 повторяют |
| Поставка через GitLab | [enterprise](enterprise/core.yaml) · [план](enterprise/plan.json) | Нужны структурированная проверка, слияние в `main`, успешное задание `test` и ручная приёмка |
| Собственный процесс команды | [custom](custom/core.yaml) · [план](custom/plan.json) | Набор `web` выбирает схему `brief` и процесс `editorial`. Правило делает C-01 обязательной |

## Быстрый запуск через CLI

Нужны Git, Node.js от 22.20.0 и npm. В корне исходников один раз выполните `npm ci --ignore-scripts` и `npm run build`. Загрузите в текущую оболочку функции `planstage_preview` и `planstage_confirm` из [практикума](../../README.ru.md#проверьте-и-подтвердите-изменение). Начните с чистого каталога.

```sh
SOURCE="$PWD"
PF="$SOURCE/bin/planstage.mjs"
RECIPE="$SOURCE/examples/core/quick"
DEMO=$(mktemp -d)
git init -q -b main "$DEMO"
cd "$DEMO"
mkdir .planstage
cp "$RECIPE/core.yaml" .planstage/
planstage_preview create "$(cat "$RECIPE/plan.json")"
```

Сверьте ID `empty-label`, задачу T-01, статус `active` и список изменений. Если согласны, запишите план и запросите следующую задачу.

```sh
planstage_confirm
echo '{"id":"empty-label"}' | "$PF" core next --json
planstage_preview begin '{"id":"empty-label","unit":"T-01"}'
```

Ожидайте `next.id` со значением `T-01`. Подтвердите начало отдельно командой `planstage_confirm`. Скопируйте учебный результат и проверьте подпись.

```sh
cp "$SOURCE/examples/core/copy.json" .
cat copy.json
planstage_preview finish '{"id":"empty-label","unit":"T-01"}'
```

После подтверждения `finish` запросите `planstage_preview complete '{"id":"empty-label"}'`. Если результат принят, подтвердите закрытие. Прочитайте протокол и вернитесь к исходникам.

```sh
echo '{"id":"empty-label","generation":1}' | "$PF" core receipt --json
cd "$SOURCE"
```

Для другого примера возьмите новый временный каталог, выбранный `core.yaml` и ID из его `plan.json`. В `custom` скопируйте в `.planstage/` ещё и шесть подкаталогов, указанных в `declarations`. Файл `plan.json` не требуется сохранять в проекте. Если документы ещё не готовы или нужно согласование, начните с `propose`, уточните план через `revise` и запросите `activate`. Обычная команда `planstage create` тоже создаёт черновик. Вызов `core create` выше сразу создаёт активный план.

## Строгий процесс с реальной проверкой

В корне собранного проекта подготовьте **новую** временную копию. Запустите интерактивный Node.js из корня исходников, чтобы он нашёл пакет и [обработчик](checks.mjs).

```sh
export DEMO=$(mktemp -d)
git init -q -b main "$DEMO"
mkdir "$DEMO/.planstage"
cp examples/core/strict/core.yaml "$DEMO/.planstage/"
node
```

Вставьте определения. `show` только запрашивает просмотр. `save` применяет последний просмотр один раз. После каждой команды `show` изучите ответ. Выполняйте следующее `save` отдельно и только при согласии с изменением и статусе `READY`.

```js
const { createPlanStageCore } = await import('planstage')
const { catalogChecks } = await import('./examples/core/checks.mjs')
const { readFileSync, copyFileSync } = await import('node:fs')
const { join } = await import('node:path')
const root = process.env.DEMO
const plan = JSON.parse(readFileSync('examples/core/strict/plan.json', 'utf8'))
const api = createPlanStageCore({ root, actor: { id: 'alice', source: 'local' }, ...catalogChecks(root) })
let pending
async function show(action, data = {}) {
  pending = undefined
  const input = { id: plan.id, ...data, action }
  const view = await api.preview(input)
  if (view.status === 'READY') pending = { ...input, operationId: view.operationId, digest: view.digest }
  return view
}
async function save() {
  if (!pending) throw Error('Нет готового просмотра')
  const input = pending
  pending = undefined
  return api.apply(input)
}
await show('propose', plan)
```

Запишите согласованный черновик и убедитесь, что активация пока возвращает `UNKNOWN / APPROVAL_REQUIRED`.

```js
await save()
await show('activate')
```

Прочитайте `plan.documents.architecture` и критерий задачи. В учебной конфигурации допускается ревью тем же человеком. Только если одобряете решение, запросите запись ревью.

```js
await show('review', { type: 'architecture', decision: 'approved' })
```

Теперь по очереди подтвердите ревью, активацию и начало. Вводите команды по одной.

```js
await save()
await show('activate')
await save()
await show('begin', { unit: 'T-01' })
await save()
```

Сохраните [подготовленный текст](copy.json) в учебном проекте. Завершите задачу и посмотрите, чего ещё не хватает для закрытия.

```js
copyFileSync('examples/core/copy.json', join(root, 'copy.json'))
await show('finish', { unit: 'T-01' })
await save()
await show('complete')
```

Ожидается `UNKNOWN / CHECK_REQUIRED`. Подтвердите запуск и проверьте `outcome.results`. У C-01 должно быть одно успешное выполнение. После просмотра `complete` отдельно подтвердите закрытие и прочитайте протокол.

```js
await show('verify', { mode: 'final' })
console.log((await save()).outcome.results)
await show('complete')
await save()
const { receipt } = await api.read({ action: 'receipt', id: plan.id, generation: 1 })
console.log(receipt.decision)
```

Ожидается `accepted`. Выйдите через `.exit`. Для проверки отказа в новом проекте замените значение `empty` перед `verify`. При неуспехе C-01 остановитесь до `complete`. Исправьте текст и повторите первые две строки блока с `verify` в том же сеансе.

## Что подключает команда

- Для `parallel` передайте двух локальных исполнителей через `actor`. Сначала `claim`, затем `begin` и `finish`, затем `release`. Для `coordinator` координатор применяет `assign` с `assignee: { id: 'bob' }`, исполнитель завершает работу и освобождает резерв. В `refactoring` заранее назначенный исполнитель тоже делает `claim`. Локальный реестр подходит для общего каталога Git. Для отдельных клонов нужен [общий реестр](../../docs/core-decisions.ru.md#резервы-и-гонки).
- Для `migration` доверенный клиент возвращает из `observe` поле `sizes` с измерениями по ID задач. Сумма 65 добавленных и 40 удалённых строк превышает лимит 100. В тесте измерения заданы явно. В проекте получите их из изменений каждой задачи.
- Для `strict`, `custom` и `enterprise` используйте `catalogChecks(root)` с первой записи. Анализ примера ограничен одним файлом. Для рабочего репозитория подключите анализ фактически изменённых путей и обработчики проекта. Для `custom` проверьте каталог через `api.tools({ tool: 'extensions', mode: 'validate' })`.
- Для `enterprise` укажите свой сервер и подключите с первой записи доверенный `observe` для [сведений о поставке](../../docs/core-decisions.ru.md#ревью-доставка-и-приёмка). После выполнения задач и успешного C-01 ответ `{}` от наблюдателя даёт при просмотре `accept` результат `UNKNOWN / DELIVERY_REQUIRED`. Подтверждённый пустой список `{ deliveries: [] }` даёт `BLOCKED / DELIVERY_MISSING`. Адрес `git.example.invalid` демонстрационный. В тестах GitLab и CI имитируются, сеть не используется.
- Для `superpowers` запустите `node examples/core/superpowers/demo.mjs`. Перенос в рабочий проект разобран в [главе о согласовании](../../docs/core-superpowers.ru.md).

При переносе сохраните собственный `project` и другие действующие ограничения. Изучите [приоритеты настроек](../../docs/core-configuration.ru.md). Не копируйте локальный журнал или решения из учебного проекта.

## Автопроверка

Из корня исходников после сборки выполните

```sh
node --test tests/e2e/core-recipes.test.mjs tests/e2e/core-superpowers-example.test.mjs
```

[Проверки конфигураций](../../tests/e2e/core-recipes.test.mjs) и [проверки согласования](../../tests/e2e/core-superpowers-example.test.mjs) создают отдельные Git-проекты. Проверка 80 сочетаний схемы, типа и процесса охватывает подготовку документов. До протокола приёмки проходят отдельные примеры из таблицы.
