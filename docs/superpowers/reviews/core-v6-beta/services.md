# Источники, реестр, хранилище и отдельные проекты

Локальные результаты взяты из полного профиля §6, SHA-256 `01e353813815b0216e2d2ceb397f72d19ae267708900b18c9db1ba0da3563a7e`. Команда и условия запуска приведены в [протоколе архива](package.md).

| Моделирование | Результат |
|---|---|
| [N10 новая политика и недоступный общий источник запрещают complete в отставшей копии](../../../../tests/e2e/core-closure.test.mjs) | PASS |
| [R02 медленный соседний finish в общем дереве сохраняет обе отметки](../../../../tests/e2e/core-finish.test.mjs) | PASS |
| [R23 истечение после записи намерения останавливает прежний сеанс до правки](../../../../tests/e2e/core-finish.test.mjs) | PASS |
| [Стенд служб через CLI проверяет гонки, версии, закрытие, возврат и связи четырёх проектов](../../../../tests/e2e/core-services.test.mjs) | PASS |
| [Стенд служб различает обрыв до записи и потерю ответа о выданном резерве](../../../../tests/e2e/core-services.test.mjs) | PASS |
| [Стенд служб не подтверждает публикацию по неполному снимку](../../../../tests/e2e/core-services.test.mjs) | PASS |

## Внешние испытания

На настоящих службах открыты смена правила между preview и apply, отзыв доказательства, отсутствие истории и межсерверная зависимость. Требуются UNKNOWN при недоступном факте, отсутствие зависимой записи и сверка прежнего operationId после восстановления. Для реестра остаются две независимые копии, одна выдача при конфликте, две при свободных лимитах, одно событие после потери ответа, истечение по серверным часам, запрет позднего finish и сверка перед begin. Обе отметки и ручной текст tasks.md требуют проверки в общей истории.

Подслучаи соответствуют [эталону квалификации](../../../../tests/qualification/required.mjs). По поручению пользователя внешние модули не запускались.

| Строка | Клиент | Подслучаи | Статус каждого |
|---|---|---|---|
| 03.external-source | publication-v6 | external | NOT_RUN |
| 03.external-source | legacy-native | native | NOT_RUN |
| 03.external-source | legacy-markdown | markdown | NOT_RUN |
| 03.external-source | openspec-2.4.1 | openspec | NOT_RUN |
| 05.shared-registry | registry-v6 | path, slot, lost-reply | NOT_RUN |
| 05.shared-registry | legacy-registry | roundtrip, new-work | NOT_RUN |
| 09.storage | receipt-v6 | closure | NOT_RUN |
| 12.separate | workspace-v6 | mono, separate | NOT_RUN |
| 03.external-source | source-audit | stale-rule, revoked-evidence, recovery | NOT_RUN |
| 05.shared-registry | registry-audit | disjoint, expiry, interrupted-begin, shared-tasks | NOT_RUN |
| 09.storage | storage-audit | missing-history, restore | NOT_RUN |
| 12.separate | workspace-audit | cross-server | NOT_RUN |

Команда внешней квалификации —  `node tests/qualification/run.mjs services "$SERVICES_MODULE"`. Серверные события и число фактических записей остаются неподтверждёнными.
