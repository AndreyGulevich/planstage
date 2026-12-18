# Поставка через GitLab и GitHub

Внешние проверки входят в [программу периода beta](decision.md). Исправление G2 не закрывает B3 с противоречивыми голосами одного участника.

В полном локальном прогоне для [выпуска 0.16.0-alpha.6](package.md) (`13019d8`) прошли 2325 тестов. Ниже приведены результаты моделирования для этого снимка.

| Моделирование | Результат |
|---|---|
| [P35 локальная публикация без повторного запуска после потери ответа](../../../../tests/e2e/core-closure.test.mjs) | PASS |
| [IV-1 P35 смена доверенной ветки при ожидании MR и во время заключительной проверки](../../../../tests/e2e/core-closure.test.mjs) | PASS |
| [IV-3 P35 потеря ссылки на открытый MR, восстановление только по подтверждённому ключу](../../../../tests/e2e/core-closure.test.mjs) | PASS |
| [Поставка. Один архив и одинаковые случаи GitLab и GitHub через функцию и CLI стенда](../../../../tests/e2e/core-services.test.mjs) | PASS |
| [R30 P37 N15 отклонённый MR, позднее слияние, отзыв преемником и новый просмотр](../../../../tests/e2e/core-withdraw.test.mjs) | PASS |

## GitLab и независимость ревью

[Исправления G1–G4](../2026-12-18-gitlab-core-v6-audit.md) из `1c59952` прошли локальные проверки в составе alpha.6.

- G1. Адаптер фиксирует требования CI, SHA и идентификаторы до чтения зависимых данных. Подмена задания не даёт подтверждения.
- G2. Core исключает голос автора под другим идентификатором с тем же principal. При обязательном внешнем источнике и отсутствии principal прежнего автора результат восстановления — UNKNOWN.
- G3. Адаптер проверяет продолжение страниц заданий и событий, повторы ID и противоречивые заголовки. Полноту страниц пользовательского `get` гарантирует вызывающая сторона.
- G4. Несуществующие даты CI, голоса и слияния исключают подтверждение.

[Сценарии GitLab](../../../../tests/e2e/gitlab-delivery.test.mjs) и [проверки допуска](../../../../tests/e2e/core-admission.test.mjs) используют локальные данные. Поведение реального сервера остаётся открытым.

## Внешние испытания

Для каждого сервера открыты запреты прямой записи и слияния без согласия, замена вершины после CI и повторная проверка конкретного SHA. Требуется независимое чтение автора, согласий, состава поставки, целевой ветки и отмен. При разрыве подготовки между областями и потере ответа после публикации сверяются один архив, обе спецификации, отсутствие активной копии и один протокол. Для отклонённого запроса проверяются запрет отзыва при возможном позднем слиянии и безопасный отзыв отдельного change после окончательного отказа.

Подслучаи соответствуют [эталону квалификации](../../../../tests/qualification/required.mjs). По поручению пользователя внешние модули не запускались.

| Строка | Клиент | Подслучаи | Статус каждого |
|---|---|---|---|
| 06.github | github | plan, delegate, review, stage, group, incremental, manual, direct, epic, squash, rebase, retry, foreign-merge, new-revision, revoked, source-ci, cancelled, review-revoked, review-stale, delegate-revoked, partial, partial-jobs, offline | NOT_RUN |
| 06.github | github-audit | protected-branch, approval, stale-ci, target-change, recovery, late-merge, safe-withdraw | NOT_RUN |
| 06.gitlab | gitlab | plan, delegate, review, stage, group, incremental, manual, direct, epic, squash, rebase, retry, foreign-merge, new-revision, revoked, source-ci, cancelled, review-revoked, review-stale, delegate-revoked, partial, partial-jobs, offline | NOT_RUN |
| 06.gitlab | gitlab-audit | protected-branch, approval, stale-ci, target-change, recovery, late-merge, safe-withdraw | NOT_RUN |

Команда внешней квалификации — `node tests/qualification/run.mjs delivery "$GITLAB_MODULE"` и отдельно `node tests/qualification/run.mjs delivery "$GITHUB_MODULE"`. Серверные события и число фактических записей остаются неподтверждёнными.

## История

Прежняя проверка §6 относилась к локальной alpha.5 с SHA-256 `01e353813815b0216e2d2ceb397f72d19ae267708900b18c9db1ba0da3563a7e`.
