# GitLab и Core v6 · независимый архитектурный аудит

18 декабря 2026 года · исходный снимок main `2155da49d18f6e5b75adc807d8e6f5923c5e1efd`.

**G1–G4 исправлены и подтверждены локально. Допуск к beta отложен.** Исправления вошли в [коммит 1c59952](https://github.com/Krivega/planstage/commit/1c599521a714ce77c9d6ccaf0aabd53e6d3137c9). Каждое задание прошло независимое ревью. После повторной проверки замечаний итогового ревью открытых замечаний по четырём дефектам нет.

| Дефект | Что подтверждено после исправления |
| --- | --- |
| G1 | Адаптер сохраняет требования всех этапов до первого запроса и проверенные SHA и ID до чтения заданий. В исходной пробе с подменой test на deploy решение для deploy стало BLOCKED, для test осталось READY. |
| G2 | При finish, записи, восстановлении другим участником и проверке следующего этапа Core исключает автора с тем же principal. Для старого события без principal при обязательном внешнем источнике возвращается UNKNOWN. Локальная учётная запись без внешнего источника сохраняет прежнее поведение. |
| G3 | Для заданий и событий проверены продолжение короткой страницы, повтор ID, предел страниц, HTTP 206 и противоречия в номере страницы, количестве страниц и записей. Пользовательский get обязан гарантировать полноту передаваемых страниц. |
| G4 | Несуществующая дата исключает подтверждение для времени CI, голоса и слияния. Проверен переход через полночь 29 февраля с разными смещениями. |

[Тесты GitLab](../../../tests/e2e/gitlab-delivery.test.mjs) прошли 29/29. [Проверки независимости](../../../tests/e2e/core-admission.test.mjs) включают прежние записи журнала. Полный локальный прогон исправленного снимка до повышения версии прошёл 2 324/2 324 без пропусков с 13 закреплёнными архивами. SHA-256 проверенного локального пакета `ea47b7eb771b91a7e19bca8c5031fa276c27ab2727ac6020c3a98a2601cacaf8`.

## Выпуск 0.16.0-alpha.6

18 декабря 2026 года [пакет опубликован в npm](https://www.npmjs.com/package/planstage/v/0.16.0-alpha.6) с меткой `next`. Полный прогон на архиве выпуска прошёл 2 325/2 325 без пропусков с 14 закреплёнными архивами. Отдельно в Chrome прошли 19/19. Архив из `npm pack planstage@next` побайтно совпал с проверенным, SHA-256 `d5aaaa18d56c3aecbe75e27193d88794e2148014a2a2687fbc0150eb3b071484`. Метка `latest` осталась на 0.15.0.

Проверен локальный [переход с alpha.5](../../migration.md#core-v6-from-alpha5) с сохранением пути встроенной схемы. Смена пути может привести к OPENSPEC_CHANGED. Внешняя квалификация в результаты выпуска не входит.

## Исходные результаты до исправлений

В двух локальных сценариях было получено ошибочное `READY`. Первый требует изменения объекта запроса в полёте, второй — противоречивой аттестации клиента. Доказательств, что удалённый участник MR может сам создать эти условия, нет.

## Предмет и метод

Проверен экспорт [gitlabDelivery](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/index.ts#L252), [провайдер](../../../src/providers/gitlab.mjs), [адаптер](../../../src/providers/gitlab-delivery.ts) и потребляющие решения Core. Три независимых рецензента разобрали историю эпика, связь поставки с CI и независимость голосов. Проверка выборочная по рискам интеграции. Результаты прежней приёмки не переносились.

Штатные [семь тестов](../../../tests/e2e/gitlab-delivery.test.mjs) прошли на локально установленном архиве из готового dist, SHA-256 `951f29daef085d4700fda31b6fd3646ae9e13f76470f29ca92eee79b473430d9`. Это снимок main, опубликованная alpha.5 отдельно не проверялась. Для повторения собрать архив командой `npm pack --offline --ignore-scripts` при наличии соответствующего dist, установить в пустой временный каталог, скопировать туда файл тестов и выполнить `node --test gitlab-delivery.test.mjs`. Дополнительные пробы использовали ту же функцию fixture, временные Git-репозитории и подставные ответы API. Проверку finish рецензент провёл через createPlanStageCore из dist.

## G1 · P0 · Проверенное задание подменяется при чтении событий

[reviewedMerge, строки 42–102](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/providers/gitlab-delivery.ts#L42) сохраняет ссылку на jobs. Проверка количества выполняется до чтения notes. Ответ после ожидания строится заново по текущему содержимому массива. Утверждение TypeScript о наличии ID не проверяется во время исполнения.

Воспроизведение на [fixture](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/tests/e2e/gitlab-delivery.test.mjs#L9) с fast-forward, где SHA запуска совпадает с целевой вершиной. Обёртка моделирует момент обновления общего массива вызывающей стороной.

```js
const {api, request, mr} = fixture(t)
mr.squash_commit_sha = null
request.merged = mr.sha
const get = api.get
api.get = async (path, query) => {
  if (path.endsWith('/notes')) request.jobs[0] = 'deploy'
  return get(path, query)
}
const proof = await delivery.reviewedMerge(api, request)
```

Сервер вернул только test. В proof.jobs получено deploy с passed=true и id=undefined. Взять part и row из [штатного теста](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/tests/e2e/gitlab-delivery.test.mjs#L59), указать method=ff и rule.jobs=['deploy'], оставить остальные подтверждения клиента и передать proof.jobs. [verifyParts](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/decision/delivery.mjs#L377) возвращает READY. При возврате имени test — BLOCKED / JOB_REQUIRED. [Проверка Core](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/decision/git.mjs#L60) доверяет имени, SHA и признаку успеха. При неизменном требовании test подмена на deploy его не удовлетворяет. Отдельно удаление второго обязательного задания сразу после вызова снимает отказ адаптера за его отсутствие.

**Условие исправления.** До первого ожидания копировать и проверять список и вложенные параметры всех этапов verifyEpic. Формировать свидетельства из проверенных записей с действительным ID. Обе пробы должны сохранить исходные требования. При изменении политики клиенту нужно заново получить доказательства.

## G2 · P0 · Автор получает независимый голос через другой идентификатор

[Настройки, 254–256](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/superpowers/specs/2026-12-16-core-settings-design.md#L254) требуют исключить автора. В [workIdentity](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/decision/authority.mjs#L196) остаётся только actor.id для сопоставления автора. [reviewedFinish](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/application/core-actions.mjs#L466) добавляет этот ID к авторам, [журнал](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/application/core-access.mjs#L61) также опирается на ID. [resultVotes](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/decision/review.mjs#L696) сравнивает principal и id голоса с полученным списком, в котором может отсутствовать известный Core principal исполнителя.

В локальном проекте с обязательным независимым code review исполнитель alice имеет principal person-1. Передать authors=['alice'], authorsComplete=true, reviewsComplete=true и действительный голос alias с тем же principal person-1, independent=true, authorized=true на тот же результат. Предпросмотр finish дал READY. С id=alice при остальных равных — BLOCKED. Запись результата не проверялась. Это дефект общей проверки Core при ошибке доверенного клиента. [Адаптер](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/providers/gitlab-delivery.ts#L98) исключает только числовой ID автора MR. Отдельный такой голос не подтверждает независимость от всех соавторов.

**Условие исправления.** Учитывать известные principal авторов при finish, повторной проверке и восстановлении. Исключать совпадение даже при independent=true. Если требуемую личность подтвердить нельзя, возвращать UNKNOWN. Проверить другой ID того же человека, соавтора и действительно независимого участника.

## G3 · P1 · Неполную историю можно принять за полную

[Провайдер](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/providers/gitlab.mjs#L40) отдаёт тело ответа без признаков продолжения. [pages](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/providers/gitlab-delivery.ts#L14) завершает чтение при длине меньше 100. В подставном fetch первая страница jobs содержала одно успешное задание и заголовок X-Next-Page со значением 2. На второй подготовлено второе задание того же имени с другим ID и status=failed. Запрошена только страница 1, результат положительный. Это проверка противоречивого ответа. Частота и возможность такого ответа от реального сервера не установлены.

**Условие исправления.** Передавать сведения о продолжении или явно требовать гарантии полноты от поставщика страниц. Для противоречивого ответа дочитать продолжение либо отказать в подтверждении. Проверить оба потока, jobs и notes, включая повтор ID и предел страниц.

## G4 · P2 · Некорректная дата даёт действительный голос

[time и проверка событий](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/providers/gitlab-delivery.ts#L11) используют Date.parse. Время создания CI 2025-03-02T00:00:00Z, слияния 2025-03-02T00:00:05Z, голоса 2025-02-30T00:00:01Z. Получено approval=11 после нормализации даты. Требуется строгая проверка календаря для всех трёх дат, включая високосный день и смещения.

## Границы ответственности клиента

- **Сохранность.** MR 2 меняет файл a с base на stage content, затем MR 3 через fast-forward возвращает base. Обоим заданы согласованные ответы MR, CI и notes. Без промежуточного слияния целевой ветки [verifyEpic](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/providers/gitlab-delivery.ts#L138) вернул оба MR, переданный stageAt вызван ноль раз. Это соответствует [описанной проверке синхронизаций](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/core.ru.md#L87). Выставлять preserved по этому результату нельзя. Клиенту нужно сравнить каждый обязательный результат с актуальной вершиной, включая изменения последующими MR, и повторить проверку перед действием.
- **Ошибки.** Удаление head_pipeline и явный status=failed дали один класс Blocked с одинаковым сообщением без кода причины. Удаление mr.sha дало тот же класс, обрыв связи — Error. Все вызовы остановлены. Адаптер не возвращает решение Core. Для надёжного различения UNKNOWN и BLOCKED нужен машинно читаемый признак неполноты отдельно от подтверждённого нарушения.
- **Привязка.** [Публичный договор](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/core.ru.md#L95) оставляет полномочия и привязку клиенту. В штатном примере proof.head становится row.input, proof.input — row.output. Результат адаптера сам по себе даёт UNKNOWN / DELIVERY_MISSING. В тесте клиент вручную добавляет основание, состав, полномочия, интеграцию и сохранность. Сквозная автоматическая привязка к конкретной редакции OpenSpec этим не доказана.

## Сверка с пятью спецификациями

| Спецификация и применимое требование | Наблюдение и вывод |
| --- | --- |
| [Архитектура Core, 30–57, 120–130](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/superpowers/specs/2026-12-15-planstage-core-design.md#L120) · доверенный источник, разделение решений | Сеть передаёт клиент. Ядро принимает факты отдельно. Граница выдержана, классификация неполных ответов и полнота страниц требуют доработки, G3. |
| [Настройки, 125–163, 254–256](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/superpowers/specs/2026-12-16-core-settings-design.md#L128) · цели, CI и независимость | [Проверка частей](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/decision/delivery.mjs#L310) разделяет части и итоговую интеграцию. Отсутствие второй цели даёт UNKNOWN. CI исходного SHA после squash не засчитывается. G1 и G2 нарушают условия допуска. |
| [Планирование, 444–485, 561](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/superpowers/specs/2026-12-16-core-planning-design.md#L483) · предмет решения, независимые участники | Чужое основание даёт BLOCKED / DELIVERY_MISMATCH. Голос привязан к MR и временному интервалу, связь со всеми авторами и предметом результата требует данных клиента. G2 и G4. |
| [Резервы, 261, 284, 312](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/superpowers/specs/2026-12-16-core-reservations-design.md#L312) · delivered до начала работы | [Зависимые поставки](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/decision/delivery.mjs#L418) проходят через verifyParts. Адаптер не выдаёт резерв. Ошибочные данные G1 могут повлиять на эту проверку. Реальные begin, конкуренция и восстановление общего реестра не проверялись. |
| [Справочник конфигурации, 732–734, 812–816](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/docs/core-configuration-target.ru.md#L732) · сохранность этапов и закрытие | [Проверка вершины](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/decision/git.mjs#L44) при отсутствии preserved даёт UNKNOWN, при false — BLOCKED. Смена вершины без новых подтверждений дала DELIVERY_HEAD и JOB_REQUIRED. [Закрытие](https://github.com/Krivega/planstage/blob/2155da49d18f6e5b75adc807d8e6f5923c5e1efd/src/kernel/closure.mjs#L350) требует отдельной проверки. История эпика не подтверждает попадание архива и спецификаций в цель. |

В контрольном примере с полными синтетическими фактами и CI на SHA результата получено READY. Без подтверждения полномочий или с истёкшим сроком — UNKNOWN, при отзыве — BLOCKED. Эти пробы проверяют решения библиотеки, без записи в реестр.

## Что остаётся открытым

Сквозное сопоставление свидетельств с редакцией плана, сохранность после последующих MR и различение неполных данных и подтверждённых нарушений остаются задачами доверенного клиента. Проверки G1–G4 сами по себе не подтверждают эти свойства.

[Внешняя матрица](core-v6-beta/matrix.md) остаётся открытой. Строка 06.gitlab сохраняет статус NOT_RUN. Реальные GitLab, CI, защищённые ветки, общий реестр, сбои и прочие внешние стенды не проверялись.
