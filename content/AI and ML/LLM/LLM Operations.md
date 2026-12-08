---
publish: true
title: LLM Operations
created: 2026-12-07
modified: 2026-12-08T14:13:58.359Z
published: 2026-12-08T14:13:58.359Z
tags:
  - llm
  - llm-cost
  - caching
  - observability
summary: "Что работает вокруг вызова LLM в проде: трассы и метрики, разнесение затрат и бюджеты, кэш ответов и prompt caching, 429 и ретраи, timeouts и streaming, деградация при сбое провайдера."
status: done
order: 15
prereqs:
  - "[[LLM Fundamentals]]"
  - "[[LLM Internals]]"
---

> [!summary]
> Вызов LLM в проде медленный, платный и ненадёжный, поэтому вокруг него строят слой: телеметрию, учёт стоимости, кэши, ретраи, timeouts и fallback.
> Этот слой решает, видно ли, куда ушли 8 секунд и \$100, переживает ли фича 429 и падение провайдера и не платим ли мы дважды за один ответ.

Сквозной пример — учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Пользователь ищет «винный тур по Италии до \$4 500», потом просит чат-агента сравнить два тура.

## Observability

AI-поиск отвечает 8 секунд. Где время: в модели, в поиске или в ретраях?

Ответ даёт трасса. `Trace` — путь одного запроса через систему. `Span` — один шаг внутри trace: имя, длительность, атрибуты.

`UseOpenTelemetry()` оборачивает каждый вызов `IChatClient` в span по OpenTelemetry GenAI semantic conventions: операция, провайдер, модель, токены, finish reason. Спецификация experimental, имена меняются, поэтому версию фиксируют.

```csharp
builder.Services.AddChatClient(inner)
    .UseDistributedCache()
    .UseOpenTelemetry(sourceName: "Tours.Llm");

builder.Services.AddOpenTelemetry()
    .WithTracing(t => t.AddSource("Tours.Llm")) // без AddSource spans не создаются
    .WithMetrics(m => m.AddMeter("Tours.Llm"));
```

Порядок `Use…` важен: первый добавленный становится внешним клиентом. Здесь кэш снаружи телеметрии, и число spans модели равно числу реальных вызовов провайдера.

Текст промптов по умолчанию не пишется (`EnableSensitiveData = false`): в нём данные пользователей ([[LLM Security]]).

Сверху добавляют свои теги: feature, версия промпта, попадание в кэш, стоимость. Смотрят p95 latency и time to first token, а не среднее. Атрибуты, трассы агента и алерты — в [[LLM Observability]].

## Cost Attribution and Budgets

Счёт за LLM вырос вдвое за неделю. Какая фича это сделала?

Каждый вызов помечают тегами: feature (`search.parse`, `search.rerank`, `chat.agent`), версия промпта, где есть — tenant. Стоимость уходит метрикой с этими тегами. Дашборд показывает, что вырос именно `search.rerank` после новой версии промпта.

Попадание в кэш стоит \$0 и должно быть помечено, иначе отчёт считает деньги, которых никто не тратил. Счётчик — `Counter<double>`: `decimal` OpenTelemetry .NET не экспортирует, и метрика молча пропадает.

```csharp
var costUsd = new Meter("Tours.Llm").CreateCounter<double>("tours.llm.cost", unit: "USD");

var response = await chat.GetResponseAsync(messages, options, ct);
bool fromCache = response.AdditionalProperties?.ContainsKey("from_cache") == true; // маркер ставит свой caching-клиент; UseDistributedCache его не ставит

if (!fromCache && response.Usage is { } usage)
    costUsd.Add((double)CostUsd(usage, prices), // формула из LLM Fundamentals
        new("feature", "search.rerank"),
        new("prompt_version", "v4"));
```

Бюджет ставят слоями, от внутреннего к внешнему:

1. **На вызов:** `MaxOutputTokens` и лимит шагов агента ([[AI Agents]]).
2. **На пользователя:** rate limiter ASP.NET Core, отказ отдаёт 429. Счётчики живут в памяти экземпляра: на трёх экземплярах лимит фактически втрое больше.
3. **На фичу в день:** счётчик трат проверяют **до** вызова. Бюджет кончился — фича деградирует.
4. **На ключ у провайдера или шлюза:** жёсткий лимит трат, последняя линия.

Работу, которая может подождать, отправляют в Batch API: у Anthropic это скидка 50%.

## Response Caching

Пользователь задал тот же вопрос второй раз. Почему мы платим снова?

Exact cache хранит готовый ответ. Ключ — хэш всего, что меняет ответ: модель, сообщения, tools, опции, версия промпта. Попадание — вызова нет, \$0, миллисекунды. В проекте свежий разбор запроса ≈ 2 s, повтор из кэша 10–60 ms.

Готовый вариант — `UseDistributedCache()` поверх любого `IDistributedCache` (Redis). Публичного флага попадания у него нет, поэтому проект написал свой `DelegatingChatClient`. Модель и версия промпта в ключе плюс TTL дают инвалидацию почти бесплатно.

Не кэшируют обрезанный ответ (`FinishReason == Length`), пустой и ошибки. Личный ответ без user или tenant в ключе получит другой пользователь.

Semantic cache ищет похожий запрос по embedding. Попаданий больше, но бывают ложные: «Италия зимой» ≈ «Италия летом». Проект отложил его из-за этого риска. Подробно — в [[Semantic Caching]].

| | Exact cache | Semantic cache | Prompt caching |
|---|---|---|---|
| Что хранится | готовый ответ | готовый ответ | обработанный префикс промпта |
| Попадание | тот же ключ | похожесть выше порога | тот же префикс |
| Экономия | весь вызов | весь вызов | дешевле input, быстрее первый токен |
| Риск | неверный ключ | ложные попадания | кэш молча не срабатывает |

## Prompt Caching

System prompt и tools — 3000 одинаковых токенов в каждом вызове. Почему мы платим полную цену?

Провайдер хранит обработанный **префикс** промпта. Запрос с тем же префиксом платит за эту часть меньше, первый токен приходит раньше. Ответ генерируется заново. Почему префикс можно переиспользовать (KV cache) — в [[LLM Internals]].

Совпадает только точный префикс. Сначала статичное (tools, system prompt, примеры), в конце динамичное (история, запрос, документы, дата).

```csharp
// ❌ BAD: дата в начале — префикс меняется каждый вызов
ChatMessage[] bad = [new(ChatRole.System, $"Сегодня {DateTime.UtcNow:O}.\n{rules}"), new(ChatRole.User, query)];

// ✅ GOOD: статичные правила первыми, дата в последнем сообщении
ChatMessage[] good = [new(ChatRole.System, rules), new(ChatRole.User, $"Сегодня {DateTime.UtcNow:yyyy-MM-dd}.\n{query}")];
```

Провайдеры различаются. OpenAI кэширует автоматически. Anthropic — явно, через `cache_control`; запись в кэш дороже обычного input, чтение в разы дешевле. Короткий префикс ниже минимума просто идёт без кэша, без ошибки. У Anthropic чтения из кэша не считаются в лимит input-токенов в минуту.

Проверка: `UsageDetails.CachedInputTokenCount` на дашборде. Через шлюз проверьте, что поле вообще доходит.

## Rate Limits and Retries

Провайдер вернул 429. Ретраить, ждать или переключаться?

Rate limit — сколько провайдер принимает за минуту: запросы и токены, на organization или project, а не на пользователя. Превышение — HTTP 429.

Когда повторять, подсказывают заголовки. `retry-after` — минимум секунд до повтора, приходит не с каждым 429. У OpenAI `x-ratelimit-remaining-*` и `x-ratelimit-reset-*` показывают остаток и время до сброса.

Ретраят 429, 5xx, у Anthropic 529 (перегрузка), сетевые ошибки и timeouts. Не ретраят 400 и 401/403: повтор 400 ещё раз платит за ту же ошибку. Не ретраят и 429 от spend cap тарифа Anthropic: повторы падают, пока доступ не вернут.

Как ретраить: экспоненциальная пауза с jitter, `retry-after` как нижняя граница, предел попыток и общий deadline. Jitter — случайная добавка, чтобы сотня клиентов не вернулась в одну секунду. Неуспешные запросы тоже съедают лимит, поэтому ретрай без паузы продлевает 429.

```csharp
// ❌ BAD: ретраит всё, включая 400, без предела
while (true)
    try { return await chat.GetResponseAsync(messages, options, ct); }
    catch (Exception) { await Task.Delay(1000, ct); }

// ✅ GOOD, если это единственный слой ретраев: 429 и 5xx, экспонента + jitter, 3 попытки
for (int attempt = 1; ; attempt++)
    try { return await chat.GetResponseAsync(messages, options, ct); }
    catch (ClientResultException e) when ((e.Status is 429 or >= 500) && attempt < 3)
    {
        var jitter = TimeSpan.FromMilliseconds(Random.Shared.Next(0, 1000));
        await Task.Delay(TimeSpan.FromSeconds(Math.Pow(2, attempt)) + jitter, ct);
    }
```

Ретраи складываются. OpenAI .NET SDK сам повторяет запрос до трёх раз на 429 и 5xx. Цикл выше поверх SDK превращает один вызов под 429 в 12 запросов. `AddStandardResilienceHandler()` на `HttpClient` — третий слой, и его 10 s на попытку обрывают нормальный длинный ответ LLM. Правило: ретраит ровно один слой.

## Timeouts and Streaming

Ответ агента идёт 40 секунд. Какой timeout ставить и что будет, если пользователь закрыл вкладку?

Есть два времени: до первого токена и до конца ответа. Streaming отдаёт текст кусками. Ожидание кажется короче, но полное время и цена те же.

Timeouts ставят слоями: на шаг агента и на весь ход пользователя, через linked `CancellationTokenSource` поверх `HttpContext.RequestAborted`. В проекте 45 s на шаг и 120 s на ход. Закрыл вкладку — вызов отменяется, следующие шаги агента не запускаются.

> [!warning] Unverified
> Останавливает ли отмена stream генерацию и биллинг у провайдера, в документации OpenAI и Anthropic не найдено. Считайте, что отмена экономит ваше время и следующие вызовы, но не обязательно токены текущего.

Ретрай stream возможен, только пока пользователю не ушёл **ни один** chunk. Иначе начало ответа покажется дважды.

Usage в streaming приходит последним chunk. Если stream оборвался, usage нет, и учёт стоимости недосчитывает как раз самые долгие вызовы.

## Graceful Degradation and Fallbacks

Провайдер LLM лёг на час. Что видит пользователь?

Graceful degradation: фича работает хуже, но работает. Пользователь получает простой ответ, а не 500.

Лестница fallback сверху вниз:

1. Другая модель или провайдер: массив `models` в шлюзе ([[LLM Fundamentals]]) или experimental `FailoverChatClient`. Fallback-модель сначала проходит ваш eval ([[LLM Evaluation]]).
2. Ответ из кэша.
3. Путь без LLM: классический поиск или [[Hybrid Search]].
4. Шаблонный ответ.

```mermaid
flowchart TD
    Q[Запрос] --> CB{Circuit breaker открыт после серии сбоев?}
    CB -->|нет| P[Основная модель]
    P -->|ответ| OK[Обычный ответ]
    P -->|сбой после ретраев| F1[Другая модель или провайдер]
    CB -->|да| F1
    F1 -->|не вышло| F2[Ответ из кэша]
    F2 -->|не вышло| F3[Путь без LLM: классический поиск]
    F3 -->|не вышло| F4[Шаблонный ответ]
    F1 -->|ответ| DG[Ответ с флагом Degraded и метрикой]
    F2 -->|ответ| DG
    F3 -->|ответ| DG
    F4 --> DG
```

```csharp
public async Task<SearchResult> SearchAsync(string query, CancellationToken ct)
{
    if (await budget.IsExhaustedAsync("search", ct))
        return await classic.SearchAsync(query, ct) with { Degraded = true };

    try { return await aiSearch.SearchAsync(query, ct); }
    catch (ClientResultException) // провайдер упал и после ретраев
    {
        return await classic.SearchAsync(query, ct) with { Degraded = true };
    }
}
```

Circuit breaker после серии сбоев сразу ведёт запрос в fallback, без ожидания timeout. Деградированные ответы помечают флагом и метрикой. Иначе вы не узнаете, что «AI-поиск» неделю работает без AI.

## Pitfalls & Trade-offs

1. **Ретраи в трёх слоях.** SDK, resilience handler и свой цикл перемножают попытки. Один 429 превращается в десятки запросов, которые сами съедают лимит. Ретраит один слой.
2. **Ретрай после первого chunk.** Пользователь видит начало ответа дважды:
   ```csharp
   bool canRetry = failure is ClientResultException { Status: 429 or >= 500 } && updates.Count == 0;
   ```
3. **Порог semantic cache.** Выигрыш: попадания на перефразах. Цена: ложные попадания, размеченный набор для порога, новый подбор после смены embedding-модели.
4. **Динамический префикс.** Timestamp или документы в начале промпта: cached tokens всегда 0, и без метрики этого никто не замечает.
5. **Непроверенный fallback.** Выигрыш: фича переживает сбой. Цена: модель не гоняли на eval, и качество тихо падает. Fallback на 400 прячет ваш баг.

## In Production

Учебный проект, exact cache агента. Повторный прогон 30 сценариев на тёплом кэше должен быть бесплатным. Первая версия попадала в кэш лишь примерно в трети вызовов.

Причина: в ключ попадали служебные поля сообщения (id, время, `AdditionalProperties` с маркером самого кэша) и случайный id вызова tool. Тот же разговор каждый раз давал новый ключ.

```csharp
// ❌ BAD: в ключе id сообщения, время, AdditionalProperties и случайный CallId
string badKey = Hash(model + JsonSerializer.Serialize(messages, AIJsonUtilities.DefaultOptions));

// ✅ GOOD: только то, что меняет ответ модели
var meaning = messages.Select(m => new
{
    role = m.Role.Value,
    text = m.Text,
    calls = m.Contents.OfType<FunctionCallContent>().Select(c => new { c.CallId, c.Name, c.Arguments }),
    results = m.Contents.OfType<FunctionResultContent>().Select(r => new { r.CallId, r.Result }),
});
var tools = options?.Tools?.OfType<AIFunction>().Select(t => new { t.Name, t.Description, t.JsonSchema });
string goodKey = Hash(JsonSerializer.Serialize(new { model, meaning, tools, options?.Temperature, options?.MaxOutputTokens }));

static string Hash(string s) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(s)));
```

Вторая часть исправления: id вызова tool стал детерминированным. Результат: попадание на каждом вызове, \$0 за агента, ход 0.26 s вместо 3.4 s.

## Questions

> [!qard]- Exact cache, semantic cache и prompt caching провайдера: чем отличаются и когда что использовать?
> Exact и semantic cache хранят готовый ответ и убирают вызов целиком; prompt caching хранит обработанный префикс и делает вызов дешевле.
> Exact попадает только на тот же ключ, ложных попаданий нет. Semantic попадает по похожести embedding и может отдать ответ на другой вопрос, поэтому нужен порог с размеченного набора и user или tenant в ключе.

> [!qard]- Как работает prompt caching и как проверить, что он срабатывает?
> Провайдер хранит обработанный префикс; запрос с тем же префиксом платит за него меньше. OpenAI кэширует автоматически, Anthropic — по `cache_control`. Совпадает только точный префикс, поэтому tools и system prompt первыми, дата и история — в конце.
> Проверка — cached tokens в usage на дашборде. Запись в кэш у Anthropic дороже input, так что неповторяющийся префикс кэшировать невыгодно.

> [!qard]- Что вы пишете в трассы и метрики для LLM-вызовов и чего туда писать нельзя?
> Span на вызов по GenAI semantic conventions: операция, провайдер, модель, токены, finish reason, длительность. Сверху свои теги: feature, версия промпта, попадание в кэш, стоимость.
> Тексты промптов по умолчанию не пишутся: там данные пользователей. Конвенции experimental, поэтому версию имён фиксируют.

> [!qard]- Как разнести затраты на LLM по фичам и не дать одной фиче сжечь бюджет?
> Стоимость из usage каждого вызова уходит метрикой с тегами feature, версия промпта, tenant; попадания в кэш не считаются.
> Бюджет слоями: лимит токенов и шагов на вызов, rate limit на пользователя, дневной бюджет на фичу с проверкой до вызова, жёсткий лимит на ключе. При исчерпании фича деградирует, а не падает.

> [!qard]- Провайдер возвращает 429 под нагрузкой. Ваши действия?
> Ждать, а не долбить: экспонента с jitter, `retry-after` как минимум, предел попыток и deadline. Проверить, сколько слоёв ретраит: SDK уже повторяет сам.
> Дальше снижать нагрузку: prompt caching, exact cache, лимит на пользователя, другая модель.

> [!qard]- Провайдер LLM недоступен час. Как спроектировать graceful degradation?
> Лестница: другая модель, ответ из кэша, путь без LLM, шаблон. Circuit breaker сразу ведёт в fallback, деградированные ответы помечают флагом и метрикой.
> Fallback-модель заранее прогоняют на eval. Переключаются на 429, 5xx и timeouts, но не на 400.

## Related

- [[LLM Fundamentals]] — формула стоимости, `Usage`, шлюз и массив `models`, лимит вывода.
- [[Semantic Caching]] — порог, ложные попадания, инвалидация, pgvector как хранилище.
- [[LLM Observability]] — GenAI semantic conventions по атрибутам, инструменты трассировки, алерты.
- [[AI Agents]] — лимиты шагов и router без LLM.
- [[Prompt Engineering]] — повтор с ошибкой валидации (другой ретрай, не 429).
- [[LLM Security]] — PII в промптах и логах.
- [[LLM Evaluation]] — как доказать, что fallback-модель или порог кэша не портят качество.
- [[Vector Search]] — из чего сделан ключ semantic cache.
- [[LLM Internals]] — KV cache: почему префикс можно переиспользовать.
- [[Hybrid Search]] — путь без LLM для деградации.
- [[RAG]] — проверки ответа на полном тексте.

## References

- Microsoft Learn — IChatClient (pipeline, caching, telemetry, routing): https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
- Microsoft Learn — OpenTelemetryChatClient: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.opentelemetrychatclient
- Microsoft Learn — DistributedCachingChatClient: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.distributedcachingchatclient
- Microsoft Learn — UsageDetails: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.usagedetails
- dotnet/extensions — Microsoft.Extensions.AI source: https://github.com/dotnet/extensions/tree/main/src/Libraries/Microsoft.Extensions.AI
- OpenTelemetry — GenAI semantic conventions repository: https://github.com/open-telemetry/semantic-conventions-genai
- OpenTelemetry .NET — Customizing the SDK (traces): https://github.com/open-telemetry/opentelemetry-dotnet/blob/main/docs/trace/customizing-the-sdk/README.md
- Microsoft Learn — Counter<T>: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.metrics.counter-1
- Microsoft Learn — Rate limiting middleware in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/rate-limit
- Microsoft Learn — Build resilient HTTP apps: https://learn.microsoft.com/en-us/dotnet/core/resilience/http-resilience
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- OpenAI — Rate limits: https://developers.openai.com/api/docs/guides/rate-limits
- openai-dotnet README: https://github.com/openai/openai-dotnet/blob/main/README.md
- Anthropic — Prompt caching: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Anthropic — Pricing: https://platform.claude.com/docs/en/about-claude/pricing
- Anthropic — Rate limits: https://platform.claude.com/docs/en/api/rate-limits
- Anthropic — Errors: https://platform.claude.com/docs/en/api/errors
