---
publish: true
title: LLM Observability
created: 2026-12-07
modified: 2026-12-08T14:13:58.360Z
published: 2026-12-08T14:13:58.360Z
tags:
  - llm
  - observability
  - opentelemetry
  - tracing
summary: Как читать GenAI spans, строить трассу агента с tools, ставить метрики и алерты на LLM-фичу, безопасно захватывать тексты промптов и когда подключать LLM-платформу трассировки.
status: done
order: 17
prereqs:
  - "[[LLM Operations]]"
---

> [!summary]
> LLM observability — это трассы, метрики и алерты вокруг вызовов модели: что вошло, что вышло, сколько стоило и где агент свернул не туда.
> Включение `UseOpenTelemetry` и счётчик стоимости — в [[LLM Operations]]. Здесь — атрибуты span, трасса агента, алерты, захват текстов и платформы трассировки.

Сквозной пример — учебный проект: AI-поиск и чат-агент по каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector, Aspire). Пользователь ищет «винный тур по Италии до \$4 500», потом просит агента сравнить два тура.

## GenAI Span Anatomy

В трассе есть span `chat`. Какие атрибуты в нём обязаны быть, и почему модель в запросе и в ответе разная?

Имя span вызова модели — `{operation} {model}`, например `chat claude-haiku-5.5`. Kind — `CLIENT`: наш код вызывает внешний сервис.

У атрибута в конвенциях есть уровень:

- **Required** — всегда: операция и провайдер (`gen_ai.operation.name`, `gen_ai.provider.name`).
- **Conditionally Required** — при условии: запрошенная модель, `error.type` при ошибке.
- **Recommended** — обычно есть: модель ответа, токены, finish reasons.
- **Opt-In** — только если включили: тексты сообщений.

Дашборд на Recommended-атрибуте может оказаться пустым, если сменить библиотеку инструментации: она вправе этот атрибут не писать.

`gen_ai.request.model` — что вы попросили. `gen_ai.response.model` — что ответил провайдер. Вы просите alias, а получаете конкретную версию. Шлюз может отправить запрос на другую модель ([[LLM Fundamentals]]). Поэтому стоимость и качество группируют по **response** model.

OpenAI .NET SDK бросает `ClientResultException` и на 429, и на 500. `error.type` эти случаи не разделит, поэтому HTTP-статус пишут своим тегом.

Конвенции experimental и меняются: `gen_ai.system` стал `gen_ai.provider.name`. Версию конвенций пишут прямо на дашборде.

## Agent and Tool Traces

Агент сделал шесть шагов и ответил не про те туры. Как найти шаг, где он свернул?

Трасса — дерево spans. Ход агента — корень, вызовы модели и запуски tools — дочерние spans. Ищут первый шаг, где вход правильный, а выход уже нет.

Операции из конвенций: `chat` — вызов модели, `execute_tool {имя}` — запуск tool (kind `INTERNAL`), `invoke_agent` — вызов агента. `gen_ai.conversation.id` связывает ходы одного разговора.

`FunctionInvokingChatClient` в Microsoft.Extensions.AI пишет span `execute_tool` на каждый вызов функции. Шаги внутри tool (поиск, rerank) библиотека не видит, их spans создают сами:

```csharp
static readonly ActivitySource Source = new("Tours.Search"); // добавьте в AddSource, иначе spans не будет

public async Task<IReadOnlyList<TourHit>> FindToursAsync(TourQuery query, CancellationToken ct)
{
    // null, если source никто не слушает: поэтому дальше activity?.
    using var activity = Source.StartActivity("catalog_lookup");
    var hits = await catalog.FindAsync(query, ct);
    activity?.SetTag("tours.search.hits", hits.Count); // свой namespace, не gen_ai.*
    return hits;
}
```

Новый span становится дочерним для `Activity.Current`. `Activity.Current` переходит через `await` вместе с async-потоком.

На этом деревья и ломаются. Tool кладёт работу в `Channel`, фоновый consumer её читает. Consumer живёт вне запроса, не видит его `Activity`, и его spans становятся отдельными трассами. Лечится явно: кладут `ActivityContext` в сообщение и передают как parent в `StartActivity`.

## Metrics and Alerts

Что должно разбудить дежурного ночью: рост p95, всплеск 429 или счёт за день?

Длительность и токены пишутся в histogram. Из него считают p95 — время, в которое укладываются 95% запросов.

Один дашборд на фичу:

- запросы и доля ошибок по типу и HTTP-статусу;
- p95 длительности и p95 time to first chunk;
- токены input и output, cache hit ratio;
- стоимость в час;
- доля обрезанных (`finish_reason = length`) и деградированных ответов.

Алерт либо будит человека (page), либо создаёт задачу на утро (ticket). Будят только то, что бьёт по пользователям или деньгам сейчас:

| Сигнал | Реакция |
|---|---|
| Доля ошибок выше порога несколько минут | page |
| Всплеск 429 | page |
| Burn rate: дневной бюджет кончится до конца дня | page |
| p95 time to first chunk выше SLO | page |
| Падение cache hit ratio | ticket |
| Рост обрезанных или деградированных ответов | ticket |

Теги метрик — только ограниченные наборы: модель, feature, версия промпта, тип ошибки. User id и текст запроса идут в spans и логи (см. In Production).

Качество — тоже сигнал. Оценку пользователя сохраняют с trace id ответа, выборку трасс прогоняют через [[LLM-as-a-Judge]].

## Content Capture and Privacy

Для разбора жалоб нужны тексты промптов. Как их видеть и не слить телефоны пользователей?

По умолчанию текстов нет: `EnableSensitiveData = false`. Включённый захват пишет тексты в Opt-In атрибуты span (`gen_ai.input.messages`, `gen_ai.output.messages`).

Варианты, от самого безопасного:

1. **Не захватывать.** Храните id и версию промпта. Выигрыш: нет PII. Цена: ответ модели не повторится точь-в-точь.
2. **Только в Development.** Выигрыш: локальная отладка. Цена: прод-жалобу так не разобрать.
3. **В проде с очисткой в Collector** (процессор `redaction`). Выигрыш: тексты есть. Цена: маска ловит только известные шаблоны, нужны короткое хранение и узкий доступ.
4. **Отдельная выборка с согласием пользователя.** Выигрыш: управляемый набор для eval. Цена: ещё одна система с PII.

```csharp
builder.Services.AddChatClient(inner)
    .UseOpenTelemetry(sourceName: "Tours.Llm",
        configure: c => c.EnableSensitiveData = builder.Environment.IsDevelopment());
```

Переменная окружения `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` тоже включает захват, но явно заданное свойство её перекрывает. Если переменную случайно выставят на проде, тексты в spans всё равно не попадут.

Каждая копия — trace backend, платформа, логи, eval-наборы — ещё одно место утечки ([[PII Redaction]]).

## LLM Tracing Platforms

Команда хочет Langfuse. Зачем, если есть OpenTelemetry и Grafana?

| Класс | Примеры | Как получает данные |
|---|---|---|
| Generic OTel backend | Aspire dashboard, Jaeger, Grafana Tempo | OTLP |
| LLM-платформа | Langfuse, LangSmith, Arize Phoenix | OTLP или свой SDK |
| Proxy | Helicone AI Gateway | трафик к провайдеру идёт через него |

Generic backend показывает spans и атрибуты. У Aspire dashboard есть отдельный диалог для GenAI-телеметрии.

LLM-платформу берут, когда нужно больше дерева spans: читать промпт и ответ каждого шага, видеть сессии и стоимость, ставить оценки, собирать eval-наборы из трасс.

Langfuse и LangSmith принимают OTLP. Тогда код остаётся обычным OpenTelemetry, а платформа — ещё один exporter. Langfuse принимает только HTTP, не gRPC:

```csharp
builder.Services.AddOpenTelemetry()
    .WithTracing(t => t
        .AddSource("Tours.Llm", "Tours.Search")
        .AddOtlpExporter(o =>
        {
            o.Endpoint = new Uri("https://cloud.langfuse.com/api/public/otel/v1/traces"); // полный путь для HTTP
            o.Protocol = OtlpExportProtocol.HttpProtobuf;
            o.Headers = "<auth header>";
        }));
```

Три способа подключения:

- OTLP: код не меняется, платформу меняют конфигурацией.
- SDK вендора: богаче UI сразу, но код привязан к вендору.
- Proxy: лишний сетевой hop, и третья сторона видит каждый промпт.

Правило: начните с OpenTelemetry и существующего backend. Платформу добавьте, когда понадобятся разбор текстов и оценки. Чтобы слать в оба места, настройте два exporter в Collector.

## Pitfalls & Trade-offs

1. **Разорванный контекст.** Фоновый шаг вне async-потока запроса: его spans уходят отдельными трассами. Передавайте `ActivityContext` явно.
2. **Дашборды на незафиксированных именах.** Обновили библиотеку, имена сменились, панели молча пустеют.
3. **Head sampling.** Решение «писать или нет» — в начале запроса, например 10%. Выигрыш: хранение дешевле. Цена: редкие ошибки теряются. `tail_sampling` в Collector решает после трассы и оставляет ошибки и медленные.
4. **Захват текстов.** Выигрыш: плохой ответ разбирается за минуты. Цена: PII в backend с долгим хранением ([[LLM Security]]).

## In Production

Типичная ошибка. Команда хочет знать, «кто тратит», и добавляет `user_id` и текст запроса в теги счётчика стоимости.

Каждая комбинация тегов — отдельная серия. Растут счёт за metrics backend и память процесса. Потом срабатывает лимит OpenTelemetry .NET — 2000 комбинаций на метрику. Новые комбинации, включая новые фичи, складываются в одну точку `otel.metric.overflow=true`. Сумма по фичам перестаёт сходиться со счётом провайдера.

```csharp
// ❌ BAD: каждый пользователь и каждый текст запроса — новая серия
costUsd.Add(cost, new("feature", "search.rerank"), new("user_id", userId), new("query", query));

// ✅ GOOD: в метрике только ограниченные наборы значений
costUsd.Add(cost, new("feature", "search.rerank"), new("model", modelId), new("prompt_version", "v4"));
// пользователь — атрибут span: «кто потратил» ищут по трассам
Activity.Current?.SetTag("tours.user.hash", userHash);
```

Поднять лимит через View можно, но это страховка: лишние теги всё равно надо убрать.

## Questions

> [!qard]- Какие атрибуты несёт span вызова модели, и почему `request.model` и `response.model` различаются?
> Required — операция и провайдер; Conditionally Required — запрошенная модель и `error.type`; Recommended — модель ответа, токены, finish reasons; тексты — Opt-In.
> Вы просите alias, а провайдер отвечает конкретной версией; шлюз может выбрать другую модель. Стоимость группируют по response model. Конвенции experimental, версию фиксируют.

> [!qard]- Как выглядит трасса агента с tools, и как найти шаг, где агент ошибся?
> Дерево: ход агента в корне, под ним `chat` и `execute_tool`. Шаги внутри tool добавляют через свой `ActivitySource`.
> Ищут первый шаг, где вход правильный, а выход нет. Дыры в дереве обычно значат, что работа ушла в фоновую очередь без `ActivityContext`.

> [!qard]- Какие метрики и алерты вы поставите на LLM-фичу, и что будит ночью?
> Дашборд: запросы, ошибки, p95 длительности и time to first chunk, токены, cache hit ratio, стоимость, доля обрезанных и деградированных.
> Будят ошибки, всплеск 429, burn rate бюджета и нарушение SLO. Падение cache hit ratio — задача на утро.

> [!qard]- Для отладки нужны тексты промптов. Как их получить и не слить PII?
> По умолчанию их нет. От безопасного: не захватывать; только в Development; в проде с очисткой в Collector, коротким хранением и узким доступом; отдельная выборка с согласием.
> Маска ловит только известные шаблоны, а каждая копия — ещё одно место утечки.

> [!qard]- Почему user id нельзя класть в тег метрики, и где искать «кто потратил»?
> Каждая комбинация тегов — отдельная серия. После 2000 комбинаций OpenTelemetry .NET складывает новые в overflow-точку, и разбивка по фичам ломается.
> В метрике — feature, модель, версия промпта; хэш пользователя — в span, поиск по трассам.

## Related

- [[LLM Operations]] — хаб: включение телеметрии, базовые атрибуты, счётчик стоимости, порядок pipeline.
- [[Semantic Caching]] — мониторинг попаданий и ложных попаданий semantic cache.
- [[AI Agents]] — цикл агента и лимиты шагов.
- [[Agent Frameworks]] — телеметрия агентов на фреймворках.
- [[LLM Security]] — PII в трассах и логах.
- [[PII Redaction]] — как находить и маскировать PII.
- [[LLM Evaluation]] — offline eval и наборы из production-трасс.
- [[LLM-as-a-Judge]] — оценка выборки трасс моделью.
- [[Prompt Engineering]] — версия промпта на span.
- [[LLM Fundamentals]] — шлюз, массив `models`, usage.

## References

- OpenTelemetry — GenAI client inference spans: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md
- OpenTelemetry — GenAI execute\_tool span: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md
- OpenTelemetry — GenAI agent spans: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md
- OpenTelemetry — GenAI metrics: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-metrics.md
- OpenTelemetry — semantic-conventions CHANGELOG: https://github.com/open-telemetry/semantic-conventions/blob/main/CHANGELOG.md
- dotnet/extensions — OpenTelemetryChatClient.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/OpenTelemetryChatClient.cs
- dotnet/extensions — FunctionInvokingChatClient.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/FunctionInvokingChatClient.cs
- Microsoft Learn — UseOpenTelemetry (chat client builder): https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.opentelemetrychatclientbuilderextensions.useopentelemetry
- Microsoft Learn — ActivitySource.StartActivity: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.activitysource.startactivity
- Microsoft Learn — Activity.Current: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.activity.current
- OpenTelemetry .NET — Metrics (cardinality limits): https://github.com/open-telemetry/opentelemetry-dotnet/blob/main/docs/metrics/README.md
- OpenTelemetry .NET — OTLP exporter: https://github.com/open-telemetry/opentelemetry-dotnet/blob/main/src/OpenTelemetry.Exporter.OpenTelemetryProtocol/README.md
- OpenTelemetry Collector contrib — tail sampling processor: https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md
- OpenTelemetry Collector contrib — redaction processor: https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/redactionprocessor/README.md
- Langfuse — OpenTelemetry integration: https://langfuse.com/integrations/native/opentelemetry
- LangSmith — Trace with OpenTelemetry: https://docs.langchain.com/langsmith/trace-with-opentelemetry
- Arize Phoenix — README: https://github.com/Arize-ai/phoenix
- Helicone — AI Gateway overview: https://docs.helicone.ai/gateway/overview
