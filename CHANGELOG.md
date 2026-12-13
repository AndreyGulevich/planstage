# Changelog

## 0.3.1 · 2026-12-13

- Локальная приёмка сверяет точное имя ветки и отклоняет символические ссылки. Цель и эпик не могут иметь вложенные имена вроде `main` и `main/test`.
- `check --all --base` проверяет заголовки базовых планов с настройками и схемами той редакции.
- Для итогового MR протокол и отпечаток просмотра учитывают `start` и `diffBase`. Неполный `epicRequest` даёт BLOCKED до запроса итогового MR. Расхождение двух ответов провайдера в v2 даёт UNKNOWN.
- При повреждении JSON команда `next --verified` возвращает UNKNOWN и признак неполного результата без содержимого файла.

## 0.3.0 · 2026-12-13

- Переносимые схемы поддерживают [выбор поставки по плану](docs/plan-delivery.ru.md). При явном выборе create пишет документ v2. Прежние планы сохраняют формат и правила v1.
- Этапы с коммитами и MR могут поставляться в ветку эпика. Приёмка отдельно проверяет историю Git или итоговый MR в GitLab. В протоколе сохраняются стратегия и проверенные факты.
- Общий выбор next принимает доказательства по ID через `byPlan`. В CLI можно передать доверенный адрес GitLab для проверок через `--project`.
- Добавлены [три запускаемых примера](examples/delivery/README.md). Перед включением v2 обновите клиентов и CI по [инструкции](docs/migration.md).

## 0.2.1 · 2026-12-13

Первый публичный выпуск серии 0.2.x включает изменения кандидата 0.2.0.
При обновлении с 0.1.0 измените вызовы завершения по [инструкции перехода](docs/migration.md).

- Проверенный выбор повторно сверяет каталог. При отсутствии активных планов возвращается `NO_ACTIVE_PLANS`.
- Контекст включает текст карточек требований и проверок. В отчёте приёмки `checkIssues` указывает причины по отдельным CHECK.
- Приёмка проверяет локальные ссылки и материалы. Переходы сохраняют BOM, CRLF и цели ссылок в Markdown внутри assets.
- `receipt ID --revision SHA256` проверяет протокол выбранной редакции закрытия и показывает, совпадает ли она с текущей.
- Поддержано обновление манифестов проекта и навыков с 0.2.0.

## 0.2.0 · локальный кандидат

- Несовместимое изменение. Для завершения нужны доказательства, просмотр и `previewDigest`.
  Старый вызов `transition(id, "complete", ...)` отклоняется. Добавлены приёмка и протокол v1.
- Проверенный выбор этапа, объяснение допуска и компактный контекст используют один снимок.
- Запись и переходы поддерживают составные планы. Назначения показывают пробелы карты файлов.
- Обновление читает манифесты 0.1.0. Исправлены типы чтения, проверки и записи для внешних клиентов.
- Перед сменой версии сохраните установку целиком. Порядок перехода и отката описан в docs/migration.md.

## 0.1.0 · 2026-12-13

First public release of PlanStage, previously developed as PlanFlow.

- Publish the CLI and ESM library together under `planstage`. The library exports `createPlanStage` and TypeScript declarations.
- Create, review and edit Markdown plans with revision checks, dependencies and linked acceptance checks.
- Track delivery through local commits, manual evidence or GitHub and GitLab integrations.
- Preview changes to project configuration, agent instructions and skills.
- Keep existing PlanFlow configuration directories and version 1 document markers readable. See the [migration guide](docs/migration.md).
