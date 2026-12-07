---
publish: true
title: LLM Observability
created: 2026-12-07
modified: 2026-12-07T14:44:30.797Z
published: 2026-12-07T14:44:30.797Z
tags:
  - llm
  - observability
  - opentelemetry
  - tracing
summary: Как читать GenAI spans, строить трассу агента с tools, ставить метрики и алерты на LLM-фичу, безопасно захватывать тексты промптов и когда подключать LLM-платформу трассировки.
status: done
---

> [!summary]
> [[LLM in Production]] уже показывает, как включить `UseOpenTelemetry`, какие базовые атрибуты пишет span, зачем `AddSource`, почему `EnableSensitiveData = false` и как считать стоимость счётчиком.
> Эта заметка идёт глубже: уровни атрибутов и версии конвенций, дерево трассы агента с tools, метрики и алерты, безопасный захват текстов и платформы трассировки LLM.

Сквозной пример — учебный проект: AI-поиск и чат-агент по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector, Aspire). Пользователь ищет «винный тур по Италии до \$4 500», потом просит агента сравнить два тура.

## GenAI Span Anatomy

В трассе есть span `chat`. Какие атрибуты в нём обязаны быть, и почему модель в запросе и в ответе разная?

Имя span вызова модели — `{gen_ai.operation.name} {gen_ai.request.model}`, например `chat claude-haiku-5.5`. Если модель неизвестна, остаётся только операция. Kind — `CLIENT`: наш код вызывает внешний сервис.

У каждого атрибута в конвенциях есть уровень. Он говорит, на что backend и дашборд могут опираться:

- **Required** — есть всегда: `gen_ai.operation.name`, `gen_ai.provider.name`.
- **Conditionally Required** — есть при условии: `gen_ai.request.model`, если известна; `error.type`, если операция закончилась ошибкой.
- **Recommended** — обычно есть, но инструментация может не писать: `gen_ai.response.model`, токены, finish reasons.
- **Opt-In** — только если вы явно включили: тексты сообщений (раздел Content Capture and Privacy).

Дашборд, который строится на Recommended-атрибуте, на другой библиотеке может оказаться пустым. Это не ошибка инструментации: она имела право атрибут не писать.

`gen_ai.request.model` — то, что вы попросили. `gen_ai.response.model` — то, что ответил провайдер. Вы просите alias, а провайдер отвечает конкретной версией модели. Шлюз с массивом `models` ([[LLM Fundamentals]]) может вообще отправить запрос на другую модель. Поэтому стоимость и качество группируют по **response** model. Microsoft.Extensions.AI пишет её и на span, и в теги метрик.

Ошибка видна через `error.type`. Microsoft.Extensions.AI кладёт в теги метрик полное имя типа исключения и передаёт span своему helper для записи ошибки. OpenAI .NET SDK бросает `ClientResultException` и на 429, и на 500 (см. ретраи в [[LLM in Production]]). Наш вывод: `error.type` эти случаи не разделит, поэтому HTTP-статус пишут своим тегом.

Prompt caching тоже виден на span. Спецификация определяет `gen_ai.usage.cache_read.input_tokens` и `gen_ai.usage.cache_write.input_tokens`. Оба Recommended, когда значение есть и не ноль, и оба уже входят в `gen_ai.usage.input_tokens`. Microsoft.Extensions.AI (main, 2026-12) пишет только cache\_read. Стоимость записи в кэш из его span не посчитать.

Конвенции меняются, а спецификация пока experimental (подробно в [[LLM in Production]]). Пример переименования: в semantic-conventions v1.37.0 `gen_ai.system` стал `gen_ai.provider.name`, старое имя помечено deprecated. Microsoft.Extensions.AI уже пишет новое имя. Инструментация, собранная по старой версии, пишет старое. Правило: версию конвенций записывают прямо на дашборде.

## Agent and Tool Traces

Агент сделал шесть шагов и ответил не про те туры. Как по трассе найти шаг, на котором он свернул?

Трасса — это дерево spans. У каждого span есть родитель, кроме корня. Ход агента — корень, каждый вызов модели и каждый запуск tool — дочерние spans. Ищут первый шаг, на котором вход был правильным, а выход уже нет.

Конвенции задают операции для агента:

- `chat` и `embeddings` — вызовы модели, kind `CLIENT`;
- `execute_tool` — один запуск tool: имя `execute_tool {gen_ai.tool.name}`, kind `INTERNAL`, `gen_ai.tool.name` обязателен, `gen_ai.tool.call.id` — если модель прислала id вызова;
- `invoke_agent` — вызов агента. Удалённый агент-сервис получает span kind `CLIENT`, агент в нашем процессе — `INTERNAL`.

`gen_ai.conversation.id` связывает ходы одного разговора. Инструментация пишет его, только если у библиотеки есть готовый id, и Microsoft.Extensions.AI его ставит.

Что Microsoft.Extensions.AI даёт сам. `FunctionInvokingChatClient` (его добавляет `UseFunctionInvocation`) оборачивает цикл вызова tools в span `orchestrate_tools`; в исходниках это имя помечено как нестандартное. Каждый вызов функции получает стандартный span `execute_tool {имя функции}` с kind `INTERNAL`, `gen_ai.tool.name` и `gen_ai.tool.call.id`. Шаги внутри tool (поиск, rerank) библиотека не видит: для них span создают сами.

Порядок в pipeline влияет на дерево. `FunctionInvokingChatClient` берёт `ActivitySource` у клиента под собой. Значит, `orchestrate_tools` и `execute_tool` появятся, только если OpenTelemetry-клиент стоит внутри, то есть `UseOpenTelemetry` вызван после `UseFunctionInvocation`. Это вывод из исходников, не документация.

Свои шаги (поиск по каталогу, rerank, проверки ответа) добавляют через свой `ActivitySource`. Тогда они встают в то же дерево:

```csharp
// TourFinder: шаг поиска внутри tool lookup_catalog
static readonly ActivitySource Source = new("Tours.Search"); // добавьте в AddSource, иначе spans не будет

public async Task<IReadOnlyList<TourHit>> FindToursAsync(TourQuery query, CancellationToken ct)
{
    // null, если source никто не слушает: поэтому дальше activity?.
    using var activity = Source.StartActivity("catalog_lookup");
    var hits = await catalog.FindAsync(query, ct); // catalog — репозиторий туров (pgvector)
    activity?.SetTag("tours.search.hits", hits.Count); // свой namespace, не gen_ai.*
    return hits;
}
```

`StartActivity` возвращает `null`, когда у source нет слушателей. Новый span становится дочерним для `Activity.Current`. `Activity.Current` переходит через `await` вместе с async-потоком выполнения.

На этом и ломаются деревья. Допустим, tool кладёт работу в `Channel`, а читает её фоновый consumer. Consumer запущен вне запроса и живёт в своём async-потоке. Он не видит `Activity` запроса, и его spans становятся отдельными корневыми трассами. Это наш вывод, не цитата из документации. Лечится явной передачей контекста: кладите `ActivityContext` в сообщение и передавайте его как parent в `StartActivity`.

## Metrics, Dashboards and Alerts

Что должно разбудить дежурного ночью: рост p95, всплеск 429 или счёт за день?

Длительность и токены пишутся в histogram — распределение значений по корзинам (buckets). Из него считают p50, p95 и p99: p95 — время, в которое укладываются 95% запросов. Точность перцентиля зависит от границ корзин. Конвенции рекомендуют для `gen_ai.client.operation.duration` границы в секундах `[0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60]`. Для histogram входных токенов — степени четвёрки от 1 до 67 108 864. В OpenTelemetry .NET границы задают через View: `AddView(instrumentName, new ExplicitBucketHistogramConfiguration { Boundaries = ... })`.

Один дашборд на фичу. На нём:

- число запросов и доля ошибок по `error.type` и HTTP-статусу;
- p95 длительности и p95 time to first chunk (время до первого куска ответа);
- токены input и output, cache hit ratio;
- стоимость в час из счётчика `tours.llm.cost` (хаб);
- доля ответов с `finish_reason = length`, то есть обрезанных лимитом токенов;
- доля деградированных ответов (`Degraded = true` из хаба).

Алерт либо будит человека (page), либо создаёт задачу на утро (ticket). Будят только то, что бьёт по пользователям или деньгам прямо сейчас:

| Сигнал | Условие | Реакция |
|---|---|---|
| Доля ошибок | выше порога 5–10 минут подряд | page |
| 429 от провайдера | всплеск выше обычного уровня | page |
| Траты | burn rate (скорость трат относительно бюджета): при текущем темпе дневной бюджет кончится до конца дня | page, раньше жёсткого лимита на ключе |
| p95 time to first chunk | выше SLO | page |
| Cache hit ratio | падение | ticket |
| Доля `finish_reason = length` | рост | ticket |
| Доля деградированных ответов | рост | ticket |

Теги метрик — только ограниченные наборы значений: модель, feature, версия промпта, тип ошибки. Каждая уникальная комбинация тегов — отдельная серия. User id, tenant id при тысячах tenants и текст запроса отправляют в spans и логи, а не в теги метрик. Что ломается иначе — в In Production.

Качество — тоже сигнал. Оценку пользователя (палец вверх или вниз) сохраняют вместе с trace id ответа. Выборку production-трасс прогоняют через LLM-судью. Как это устроить, разобрано в [[LLM Evaluation]] и [[LLM-as-a-Judge]].

## Content Capture and Privacy

Для разбора жалоб нужны тексты промптов и ответов. Как их видеть и не слить телефоны пользователей?

По умолчанию текстов в телеметрии нет: `EnableSensitiveData = false` ([[LLM in Production]]). Почему PII в трассах опасна, разобрано в Pitfalls [[LLM Security]].

Если захват включён, тексты лежат в атрибутах span. Конвенции определяют четыре Opt-In атрибута: `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions` и `gen_ai.tool.definitions`. Спецификация допускает и событие `gen_ai.client.inference.operation.details`. Microsoft.Extensions.AI пишет именно атрибуты span, событий не создаёт.

Условий у Microsoft.Extensions.AI два: включён `EnableSensitiveData` и у span `IsAllDataRequested = true`. Второе значит, что sampler решил записать этот span целиком. System instructions пишутся, только если `options.Instructions` не пустой.

Варианты, от самого безопасного:

1. **Не захватывать никогда.** Храните id, хэши и версию промпта, а ответ воспроизводите из версионированного промпта. Выигрыш: PII в телеметрии нет. Цена: недетерминированный ответ модели не повторится точь-в-точь.
2. **Захватывать только в Development** (код ниже). Выигрыш: локальная отладка с полными текстами. Цена: прод-жалобу так не разобрать.
3. **Захватывать в проде, но чистить до экспорта.** Collector-процессор `redaction` удаляет атрибуты не из allow list и маскирует значения по block list, `transform` меняет телеметрию правилами OTTL. Выигрыш: тексты есть. Цена: маска ловит только известные шаблоны, поэтому нужны короткое хранение и узкий доступ.
4. **Отдельное хранилище выборки разговоров с согласием пользователя.** Выигрыш: управляемый набор для разбора и eval. Цена: ещё одна система с PII.

```csharp
// Program.cs: полные тексты только на машине разработчика
builder.Services.AddChatClient(inner)
    .UseOpenTelemetry(sourceName: "Tours.Llm",
        configure: c => c.EnableSensitiveData = builder.Environment.IsDevelopment());
```

`configure` получает экземпляр `OpenTelemetryChatClient`. Явно заданное свойство важнее переменной `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`. Поэтому переменная, случайно выставленная на проде, текст уже не включит.

Считайте каждую копию: trace backend, LLM-платформа, логи, eval-наборы. У каждой свои срок хранения и круг доступа. Как находить и маскировать PII — в [[PII Redaction]].

## LLM Tracing Platforms

Команда хочет Langfuse. Зачем, если у нас уже есть OpenTelemetry и Grafana?

Инструменты делятся на три класса:

| Класс | Примеры | Как получает данные |
|---|---|---|
| Generic OTel backend | Aspire dashboard, Jaeger, Grafana Tempo, Azure Monitor | OTLP от вашего SDK или Collector |
| LLM-платформа | Langfuse, LangSmith, Arize Phoenix | OTLP или свой SDK |
| Proxy | Helicone AI Gateway | трафик к провайдеру идёт через него |

Generic backend показывает spans и атрибуты. У Aspire dashboard есть отдельный диалог для GenAI-телеметрии. Лучше всего он работает с записанными текстами, но и без них показывает время и метаданные.

LLM-платформу берут, когда нужно больше, чем дерево spans: читать промпт и ответ каждого шага, видеть сессии и стоимость трассы, ставить оценки и собирать из трасс eval-наборы. Набор функций у продуктов разный, проверяйте его в документации выбранного.

Что подтверждено на 2026-12-07:

- **Langfuse** принимает OTLP на `/api/public/otel`, только HTTP (JSON или protobuf), gRPC нет. Auth — Basic, base64 от `publicKey:secretKey`. Заголовок `x-langfuse-ingestion-version: 4` рекомендован: без него данные могут появиться с задержкой до 10 минут. Репозиторий под MIT, кроме папок `ee`. Self-hosting описан для Docker Compose, Kubernetes (Helm) и Terraform.
- **LangSmith** принимает OpenTelemetry-трассы на `https://api.smith.langchain.com/otel` (у других регионов свои хосты), auth через `x-api-key`, по умолчанию HTTP exporter.
- **Arize Phoenix** — self-hosted, построен на OpenTelemetry (инструментация OpenInference). Лицензия Elastic License 2.0, то есть source-available, а не open source в смысле OSI.
- **Helicone AI Gateway** — proxy: приложение меняет base URL на `https://ai-gateway.helicone.ai`, шлюз пересылает запросы провайдерам и пишет метрики, стоимость и ошибки. Есть и режим асинхронного логирования без proxy.

Если платформа принимает OTLP, .NET-код остаётся обычным OpenTelemetry. Платформа — ещё один exporter:

```csharp
builder.Services.AddOpenTelemetry()
    .WithTracing(t => t
        .AddSource("Tours.Llm", "Tours.Search")
        .AddOtlpExporter(o =>
        {
            // HttpProtobuf: полный URL вместе с путём сигнала v1/traces
            o.Endpoint = new Uri("https://cloud.langfuse.com/api/public/otel/v1/traces");
            o.Protocol = OtlpExportProtocol.HttpProtobuf; // Langfuse не принимает gRPC
            o.Headers = "<auth header>"; // значение для Basic auth — в документации Langfuse
        }));
```

По умолчанию exporter шлёт gRPC на `localhost:4317`. С `HttpProtobuf` URL указывают полностью, включая `v1/{signal}`. Формат строки `Headers` в README .NET-экспортера не описан. Langfuse показывает значение в переменной `OTEL_EXPORTER_OTLP_HEADERS`: `Authorization=Basic ...,x-langfuse-ingestion-version=4`.

Три способа подключения стоят по-разному:

- OTLP: код не меняется, платформу можно сменить конфигурацией.
- SDK вендора: богаче UI сразу, но код привязан к вендору, а рядом живёт вторая инструментация.
- Proxy: ещё один сетевой hop, и третья сторона видит каждый промпт.

Self-hosting платформы оставляет захваченные тексты в вашей инфраструктуре.

Правило выбора. Начните с OpenTelemetry и backend, который уже есть. Платформу добавьте, когда понадобятся разбор текстов, оценки и наборы. Чтобы слать в оба места, настройте два exporter в Collector, а не инструментируйте код дважды.

## Pitfalls & Trade-offs

1. **Разорванный контекст трассы.** Tool или фоновый шаг запущен вне async-потока запроса: его spans уходят отдельными корневыми трассами, в дереве агента дыры. Передавайте `ActivityContext` явно.
2. **Дашборды на незафиксированных именах.** Обновили библиотеку, и имена сменились: метрики ушли в `gen_ai.client.inference.*` (см. хаб), `gen_ai.system` стал `gen_ai.provider.name`. Панели молча пустеют. Фиксируйте версию конвенций и пишите её на дашборде.
3. **Head sampling теряет интересные трассы.** Решение «писать или нет» принимается в начале запроса, например 10% трасс. Выигрыш: хранение в разы дешевле. Цена: редкие ошибки и медленные ходы агента теряются в тех же 90%. `tail_sampling` в Collector решает после завершения трассы и умеет оставлять трассы по status code и длительности.
4. **Захват текстов.** Выигрыш: плохой ответ разбирается за минуты. Цена: PII в backend с долгим хранением и широким доступом ([[LLM Security]]).

## In Production

Типичная ошибка, не код проекта. Команда хочет знать, «кто тратит», и добавляет `user_id` и текст запроса в теги счётчика стоимости.

Каждый пользователь и каждый новый текст запроса создают новую серию метрики. Растут счёт за metrics backend и память процесса. Потом срабатывает лимит OpenTelemetry .NET: 2000 комбинаций тегов на метрику по умолчанию. Начиная с версии 1.10.0 SDK не теряет измерения сверх лимита, а складывает их в одну служебную точку с атрибутом `otel.metric.overflow=true`. Стоимость новых комбинаций, включая новые фичи, уходит в эту точку. Сумма по фичам перестаёт сходиться со счётом провайдера.

```csharp
// ❌ BAD: каждый пользователь и каждый текст запроса — новая серия
costUsd.Add(cost, new("feature", "search.rerank"), new("user_id", userId), new("query", query));

// ✅ GOOD: в метрике только ограниченные наборы значений
costUsd.Add(cost, new("feature", "search.rerank"), new("model", modelId), new("prompt_version", "v4"));
// пользователь — атрибут span: «кто потратил» ищут поиском по трассам
Activity.Current?.SetTag("tours.user.hash", userHash);
```

Лимит можно поменять для одного instrument через View: `new MetricStreamConfiguration { CardinalityLimit = ... }`. Это страховка, а не исправление: лишние теги всё равно надо убрать.

## Questions

> [!qard]- Какие атрибуты несёт span вызова модели по GenAI semantic conventions, и почему `request.model` и `response.model` различаются?
> Required — операция и провайдер; Conditionally Required — запрошенная модель и `error.type` при ошибке; Recommended — модель ответа, токены, finish reasons; тексты — Opt-In. Имя span — `chat {model}`, kind `CLIENT`.
> Вы просите alias, а провайдер отвечает конкретной версией; шлюз может отправить запрос на другую модель. Стоимость и качество группируют по response model.
> Конвенции experimental и меняются (`gen_ai.system` → `gen_ai.provider.name`), поэтому версию фиксируют на дашборде.

> [!qard]- Как выглядит трасса агента с tools, и как по ней найти шаг, где агент ошибся?
> Дерево: ход агента в корне, под ним вызовы модели и запуски tools; спецификация называет их `chat` и `execute_tool`. Microsoft.Extensions.AI пишет `execute_tool` на каждый вызов функции и оборачивает цикл в нестандартный `orchestrate_tools`; шаги внутри tool добавляют через свой `ActivitySource`.
> Идут по дереву и ищут первый шаг, где вход правильный, а выход уже нет. Дыры в дереве обычно означают, что работа ушла в фоновую очередь без `ActivityContext`.

> [!qard]- Какие метрики и алерты вы поставите на LLM-фичу, и что из них будит ночью?
> Дашборд на фичу: запросы, ошибки по типу и статусу, p95 длительности и time to first chunk, токены, cache hit ratio, стоимость в час, доля обрезанных и деградированных ответов.
> Будят ошибки, всплеск 429, burn rate бюджета и нарушение SLO по задержке: они бьют по пользователю или деньгам сейчас. Падение cache hit ratio и рост обрезанных ответов идут в задачу на утро.

> [!qard]- Для отладки нужны тексты промптов. Как их получить и не слить PII?
> По умолчанию текстов нет. Варианты от безопасного: не захватывать и воспроизводить по версии промпта; захватывать только в Development; захватывать в проде с очисткой в Collector (`redaction`), коротким хранением и узким доступом; отдельная выборка с согласием.
> Маска ловит только известные шаблоны, а каждая копия (трассы, платформа, логи, eval-наборы) — ещё одно место утечки.

> [!qard]- Langfuse/LangSmith или обычный OTel backend: когда что, и как не привязаться к вендору?
> Начинают с OpenTelemetry и существующего backend. LLM-платформу добавляют, когда нужны разбор промптов по шагам, оценки и eval-наборы из трасс.
> Langfuse и LangSmith принимают OTLP, так что код остаётся обычным OpenTelemetry, а платформа — ещё один exporter; в два места шлёт Collector. SDK вендора даёт UI быстрее, но привязывает код; proxy добавляет hop и третью сторону с доступом к промптам.

> [!qard]- Почему user id нельзя класть в тег метрики, и где тогда искать «кто потратил»?
> Каждая комбинация тегов — отдельная серия: user id и текст запроса раздувают их число и счёт за backend. OpenTelemetry .NET после 2000 комбинаций складывает новые в точку `otel.metric.overflow=true`, и разбивка по фичам ломается.
> В метрике оставляют ограниченные наборы (feature, модель, версия промпта), а хэш пользователя пишут в span и ищут по трассам.

## Related

- [[LLM in Production]] — хаб: включение телеметрии, базовые атрибуты, счётчик стоимости, порядок pipeline.
- [[Semantic Caching]] — мониторинг попаданий и ложных попаданий semantic cache.
- [[AI Agents and Tool Calling]] — цикл агента и лимиты шагов.
- [[Agent Frameworks in .NET]] — телеметрия агентов на фреймворках.
- [[LLM Security]] — PII в трассах и логах.
- [[PII Redaction]] — как находить и маскировать PII.
- [[LLM Evaluation]] — offline eval и наборы из production-трасс.
- [[LLM-as-a-Judge]] — оценка выборки трасс моделью.
- [[Prompt Engineering and Structured Output]] — версия промпта на span.
- [[LLM Fundamentals]] — шлюз, массив `models`, usage.

## References

- OpenTelemetry — GenAI client inference spans: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md
- OpenTelemetry — GenAI execute\_tool span: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md
- OpenTelemetry — GenAI invoke\_agent client span: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-invoke-agent.md
- OpenTelemetry — GenAI agent spans: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md
- OpenTelemetry — GenAI embeddings span: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-embeddings.md
- OpenTelemetry — GenAI metrics: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-metrics.md
- OpenTelemetry — GenAI token metrics: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-token-metrics.md
- OpenTelemetry — semantic-conventions CHANGELOG: https://github.com/open-telemetry/semantic-conventions/blob/main/CHANGELOG.md
- dotnet/extensions — OpenTelemetryChatClient.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/OpenTelemetryChatClient.cs
- dotnet/extensions — OpenTelemetryConsts.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/OpenTelemetryConsts.cs
- dotnet/extensions — FunctionInvokingChatClient.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/FunctionInvokingChatClient.cs
- dotnet/extensions — FunctionInvocationProcessor.cs (execute\_tool span): https://source.dot.net/Microsoft.Extensions.AI/Common/FunctionInvocationProcessor.cs.html
- Microsoft Learn — UseOpenTelemetry (chat client builder): https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.opentelemetrychatclientbuilderextensions.useopentelemetry
- Microsoft Learn — ActivitySource.StartActivity: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.activitysource.startactivity
- Microsoft Learn — Activity.Current: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.activity.current
- OpenTelemetry .NET — Metrics (cardinality limits): https://github.com/open-telemetry/opentelemetry-dotnet/blob/main/docs/metrics/README.md
- OpenTelemetry .NET — Customizing the metrics SDK: https://github.com/open-telemetry/opentelemetry-dotnet/blob/main/docs/metrics/customizing-the-sdk/README.md
- OpenTelemetry .NET — OTLP exporter: https://github.com/open-telemetry/opentelemetry-dotnet/blob/main/src/OpenTelemetry.Exporter.OpenTelemetryProtocol/README.md
- OpenTelemetry Collector contrib — tail sampling processor: https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md
- OpenTelemetry Collector contrib — redaction processor: https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/redactionprocessor/README.md
- OpenTelemetry Collector contrib — transform processor: https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/transformprocessor/README.md
- Langfuse — OpenTelemetry integration: https://langfuse.com/integrations/native/opentelemetry
- Langfuse — repository: https://github.com/langfuse/langfuse
- LangSmith — Trace with OpenTelemetry: https://docs.langchain.com/langsmith/trace-with-opentelemetry
- Arize Phoenix — README: https://github.com/Arize-ai/phoenix
- Helicone — AI Gateway overview: https://docs.helicone.ai/gateway/overview
- Aspire — Explore the dashboard: https://aspire.dev/dashboard/explore/
