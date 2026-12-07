---
publish: true
title: LLM in Production
created: 2026-12-07
modified: 2026-12-07T14:44:30.920Z
published: 2026-12-07T14:44:30.920Z
tags:
  - llm
  - llm-cost
  - caching
  - observability
summary: "Что работает вокруг вызова LLM в проде: трассы и метрики, разнесение затрат и бюджеты, кэш ответов и prompt caching, 429 и ретраи, timeouts и streaming, деградация при сбое провайдера."
status: done
---

> [!summary]
> Вызов LLM в проде медленный, платный и ненадёжный, поэтому вокруг него строят слой: телеметрию, учёт стоимости, кэши, ретраи, timeouts и fallback.
> Этот слой решает, видно ли, куда ушли 8 секунд и \$100, переживает ли фича 429 и падение провайдера и не платим ли мы дважды за один ответ.

Сквозной пример — учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Пользователь ищет «винный тур по Италии до \$4 500», потом просит чат-агента сравнить два тура.

## Observability

Пользователь пишет: AI-поиск отвечает 8 секунд. Где время: в модели, в поиске или в ретраях?

Ответ даёт трасса. `Trace` — путь одного запроса через систему. `Span` — один шаг внутри trace: имя, длительность и атрибуты.

`UseOpenTelemetry()` на `ChatClientBuilder` оборачивает каждый вызов `IChatClient` в span и пишет метрики. Имена берутся из OpenTelemetry GenAI semantic conventions. Microsoft.Extensions.AI реализует их версию v1.41, а спецификация пока experimental, так что имена могут поменяться.

Span вызова модели несёт операцию и провайдера (`gen_ai.operation.name`, `gen_ai.provider.name` — обязательные), модель (`gen_ai.request.model` — conditionally required, `gen_ai.response.model`), токены (`gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`) и `gen_ai.response.finish_reasons` (актуальная спецификация на 2026-12-07).

Метрики Microsoft.Extensions.AI (v1.41): `gen_ai.client.token.usage`, `gen_ai.client.operation.duration` и `gen_ai.client.operation.time_to_first_chunk`. Новейшая спецификация переименовала клиентские метрики в `gen_ai.client.inference.*`. Поэтому дашборд строят под конкретную версию и записывают её.

OpenTelemetry .NET по умолчанию не слушает ни один `ActivitySource`: каждый добавляют через `AddSource`. Без `sourceName` клиент называет свои `ActivitySource` и `Meter` `Experimental.Microsoft.Extensions.AI`.

```csharp
// Program.cs; inner — IChatClient поверх OpenAI SDK, как в LLM Fundamentals
builder.Services.AddChatClient(inner)
    .UseDistributedCache()
    .UseOpenTelemetry(sourceName: "Tours.Llm");

builder.Services.AddOpenTelemetry()
    .WithTracing(t => t.AddSource("Tours.Llm")) // без AddSource у source нет слушателя: StartActivity вернёт null, spans не создаются
    .WithMetrics(m => m.AddMeter("Tours.Llm"));
```

Порядок `Use…` важен. Первый добавленный `Use…` становится внешним клиентом; это сказано в комментарии в исходниках `ChatClientBuilder.Build`, а не в документации. Здесь кэш снаружи телеметрии: попадание в кэш не создаёт span модели, и число spans модели равно числу реальных вызовов провайдера.

Текст промптов и ответов в телеметрию по умолчанию не попадает. `EnableSensitiveData` равен `false`, если не задана переменная `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`. В этом тексте данные пользователей, поэтому включать его — решение из [[LLM Security]].

Сверх стандарта senior добавляет к каждому вызову feature, версию промпта, флаг попадания в кэш и стоимость. Смотрят p50 и p95 latency (p95 — время, в которое укладываются 95% запросов) и time to first token, а не среднее. В учебном проекте debug-панель показывает реальные шаги запроса из трассы: router, модель и промпт, tools со временем и токенами, стоимость сессии. Каталог атрибутов, инструменты трассировки LLM и алерты — в [[LLM Observability]].

## Cost Attribution and Budgets

Счёт за LLM вырос вдвое за неделю. Какая фича и какой клиент это сделали?

Каждый вызов помечают тегами: feature (`search.parse`, `search.rerank`, `chat.agent`), версия промпта и, где есть, tenant или тариф пользователя. Стоимость уходит метрикой с этими тегами. Тогда дашборд показывает, что вырос именно `search.rerank` после выкладки новой версии промпта.

Попадание в кэш стоит $0 и должно быть помечено. Иначе отчёт считает деньги, которых никто не тратил. В учебном проекте попадания помечаются и в $ не входят. Счётчик — `Counter<double>`: `System.Diagnostics.Metrics` принимает и `decimal`, но OpenTelemetry .NET SDK такие instruments не экспортирует (в OTLP нет decimal), и метрика молча пропадает.

```csharp
// CostUsd(usage, prices) — формула из LLM Fundamentals
var costUsd = new Meter("Tours.Llm").CreateCounter<double>("tours.llm.cost", unit: "USD");

var response = await chat.GetResponseAsync(messages, options, ct);
// свой кэш-клиент кладёт маркер попадания в AdditionalProperties
bool fromCache = response.AdditionalProperties?.ContainsKey("from_cache") == true;

if (!fromCache && response.Usage is { } usage)
    costUsd.Add((double)CostUsd(usage, prices), // OTel не экспортирует decimal
        new("feature", "search.rerank"), // по этому тегу счёт делится на фичи
        new("prompt_version", "v4"));
```

Бюджет ставят слоями, от внутреннего к внешнему:

1. **На вызов:** `MaxOutputTokens` и лимит шагов агента ([[AI Agents and Tool Calling]]).
2. **На пользователя или IP:** rate limiter ASP.NET Core. В проекте fixed window, 30 запросов в минуту на endpoints поиска, отказ отдаёт 429. Без `RejectionStatusCode` отказ был бы 503. Счётчики живут в памяти каждого экземпляра, так что на трёх экземплярах лимит фактически втрое больше.
3. **На фичу в день:** счётчик трат проверяют **до** вызова. Бюджет кончился, и фича деградирует (раздел Graceful Degradation). В проекте это в списке «сделать для прода».
4. **На ключ у провайдера или шлюза:** жёсткий лимит трат как последняя линия. Исчерпанный лимит ключа OpenRouter даёт 402. В проекте на ключе $10, за всю разработку потрачено ≈ $4.4.

Лимит в токенах на потребителя делает шлюз, например политика Azure APIM `llm-token-limit`: превышение rate даёт 429, превышение квоты 403. Работу, которая может подождать, отправляют в Batch API: у Anthropic это скидка 50% на input и output.

## Response Caching

Пользователь задал тот же вопрос второй раз. Почему мы платим за него снова?

Exact cache хранит готовый ответ. Ключ — хэш всего, что меняет ответ: модель, сообщения (роль, текст, вызовы tools и их результаты), описания tools, опции (temperature, max output tokens), версия промпта. Попадание = вызова нет, \$0, миллисекунды. В проекте свежий разбор запроса занимает ≈ 2 s (1.4–3.4 s), повтор из кэша 10–60 ms.

Готовый вариант — `UseDistributedCache()`, то есть `DistributedCachingChatClient` поверх любого `IDistributedCache`, например Redis. Новую историю он отправляет модели и сохраняет ответ, ту же историю потом отдаёт из кэша без вызова. Что знать про него (на 2026-12-07):

- ключ — хэш версии кэша, сообщений, опций и `CacheKeyAdditionalValues`; стабильность ключа между релизами библиотеки не гарантируется;
- при заданном `ChatOptions.ConversationId` он не кэширует вообще;
- публичного флага попадания в его API нет.

Из-за последнего пункта учебный проект написал свой `DelegatingChatClient`: флаг попадания нужен для подсчёта \$. Хранилище — Redis, TTL 7 дней. Модель и версия промпта в ключе плюс TTL дают инвалидацию почти бесплатно: после смены промпта старые записи перестают совпадать и истекают.

Не кэшируют ответ, обрезанный лимитом (`FinishReason == Length`), пустой ответ и ошибки. Личный ответ без user или tenant в ключе получит другой пользователь.

Semantic cache ищет не тот же ключ, а похожий запрос. Ключ — embedding запроса ([[Embeddings and Vector Search]]), попадание — сохранённый запрос с похожестью выше порога. Попаданий больше, но бывают ложные: «Италия зимой» ≈ «Италия летом», и пользователь получает чужие туры. Порог подбирают на размеченном наборе по доле ложных попаданий. Проект отложил semantic cache именно из-за этого риска. Подробно — в [[Semantic Caching]].

| | Exact cache | Semantic cache | Prompt caching провайдера |
|---|---|---|---|
| Что хранится | готовый ответ | готовый ответ | обработанный префикс промпта |
| Когда попадание | тот же ключ | похожесть выше порога | тот же префикс |
| Экономия | весь вызов: \$0, миллисекунды | весь вызов | дешевле input, быстрее первый токен |
| Риск | только при неверном ключе | ложные попадания | кэш молча не срабатывает |

## Prompt Caching

System prompt и описания tools — 3000 одинаковых токенов в каждом вызове. Почему мы платим за них полную цену?

Prompt caching: провайдер хранит обработанный **префикс** промпта. Следующий запрос с тем же префиксом читает его из кэша: input дешевле, первый токен может прийти раньше. Сам ответ всё равно генерируется заново. Почему префикс можно переиспользовать (KV cache), разобрано в [[How LLMs Work]].

Совпадает только точный префикс. Поэтому сначала идёт статичное (tools, system prompt, примеры), а в конце динамичное (история, запрос, найденные документы, текущая дата). OpenAI советует то же: стабильные инструкции и общий справочный материал первыми.

```csharp
// ❌ BAD: префикс меняется каждый вызов, кэш провайдера не срабатывает
ChatMessage[] badPrompt = [new(ChatRole.System, $"Сегодня {DateTime.UtcNow:O}.\n{rules}"), new(ChatRole.User, query)];

// ✅ GOOD: статичные правила первыми, дата уходит в последнее сообщение
ChatMessage[] goodPrompt = [new(ChatRole.System, rules), new(ChatRole.User, $"Сегодня {DateTime.UtcNow:yyyy-MM-dd}.\n{query}")];
```

OpenAI (на 2026-12-07):

- кэш включён по умолчанию для поддерживаемых моделей; минимум 1 024 токена для GPT-5.6 и новее, у более ранних моделей зависит от настроек запроса;
- cached input дешевле, скидка до 95% в зависимости от модели;
- до GPT-5.6: `prompt_cache_retention` = `in_memory` (обычно 5–10 минут без обращений, максимум час) или `24h` (обычно около 30 минут, максимум сутки), запись без доплаты;
- GPT-5.6 и новее: `prompt_cache_options.ttl` = `"30m"` по умолчанию или `"12h"` (только Responses API); запись стоит 1.25× и 2.5× обычного input;

Anthropic (на 2026-12-07):

- кэш включается явно: `cache_control` на блоках (до 4 breakpoints) или один `cache_control` на весь запрос; TTL 5 минут продлевается бесплатно при каждом попадании, 1 час — за доплату через `"ttl": "1h"`;
- запись стоит 1.25× base input (5 минут) или 2× (1 час); чтение 0.1×, у Opus 5.5 и Sonnet 5.5 0.05×, у Fable и Mythos 5.1–5.2 0.025×;
- минимум от 512 до 4 096 токенов в зависимости от модели; короче — запрос идёт без кэша и без ошибки;
- префикс строится в порядке tools → system → messages, и смена описаний tools сбрасывает весь кэш;
- чтения из кэша не считаются в лимит input-токенов в минуту (ITPM), так что кэш даёт ещё и запас по rate limit.

Проверка, что кэш работает: `UsageDetails.CachedInputTokenCount` в Microsoft.Extensions.AI; OpenAI-адаптер заполняет его из cached tokens SDK. В сыром API это `prompt_tokens_details.cached_tokens` (Chat Completions) и `input_tokens_details.cached_tokens` (Responses), у Anthropic `cache_read_input_tokens` и `cache_creation_input_tokens`. Через шлюз проверьте, что эти поля вообще доходят; OpenRouter документирует их в `prompt_tokens_details`.

## Rate Limits and Retries

Провайдер вернул 429. Ретраить сразу, ждать или переключаться на другую модель?

Rate limit — сколько провайдер принимает за минуту. OpenAI считает запросы и токены (RPM, TPM, ещё RPD и TPD) на organization и project, не на пользователя. Anthropic считает RPM, input TPM (ITPM) и output TPM (OTPM) на класс моделей по алгоритму token bucket: короткий всплеск даёт 429 даже под минутным лимитом. Превышение = HTTP 429.

Когда повторять, подсказывают заголовки. `retry-after` — минимум секунд до повтора, приходит не с каждым 429. У OpenAI `x-ratelimit-remaining-*` и `x-ratelimit-reset-*` показывают остаток и время до сброса.

Что ретраить: 429, 5xx, у Anthropic ещё 529 `overloaded_error` (API перегружен), сетевые ошибки и timeouts. Что не ретраить: 400 (неверный запрос, слишком длинный промпт) и 401/403. Повтор 400 ещё раз платит за ту же ошибку. Не ретраят и 429 от spend cap тарифа Anthropic: он приходит без `retry-after`, и повторы падают, пока доступ не вернут.

Как ретраить: экспоненциальная пауза с jitter, `retry-after` как нижняя граница паузы, предел попыток и общий deadline. Jitter — случайная добавка к паузе, чтобы сотня клиентов не вернулась в одну и ту же секунду. Неуспешные запросы тоже съедают минутный лимит OpenAI, поэтому ретрай без паузы только продлевает 429.

```csharp
// ❌ BAD: ретраит всё, включая 400, с фиксированной паузой и без предела
while (true)
    try { return await chat.GetResponseAsync(messages, options, ct); }
    catch (Exception) { await Task.Delay(1000, ct); }

// ✅ GOOD, если это единственный слой ретраев: только 429 и 5xx, экспонента + jitter, не больше 3 попыток
for (int attempt = 1; ; attempt++)
    try { return await chat.GetResponseAsync(messages, options, ct); }
    catch (ClientResultException e) when ((e.Status is 429 or >= 500) && attempt < 3)
    {
        var jitter = TimeSpan.FromMilliseconds(Random.Shared.Next(0, 1000));
        await Task.Delay(TimeSpan.FromSeconds(Math.Pow(2, attempt)) + jitter, ct);
    }
```

Senior-деталь: ретраи складываются. OpenAI .NET SDK сам повторяет запрос до трёх раз на 408, 429, 500, 502, 503 и 504. Цикл выше поверх SDK превращает один вызов под 429 в 3 × 4 = 12 запросов.

Третий слой — `AddStandardResilienceHandler()` на `HttpClient`. Его defaults: 30 s на весь запрос, 10 s на попытку, 3 повтора с экспонентой и jitter на 408, 429 и 5xx, включая POST. 10 s на попытку обрывают нормальный длинный ответ LLM. Microsoft советует один resilience handler, без стопки. Свой `HttpClient` OpenAI SDK получает через `HttpClientPipelineTransport`; если вы его передали, посчитайте, сколько слоёв теперь ретраит. Правило: ретраит ровно один слой.

## Timeouts and Streaming

Ответ агента идёт 40 секунд. Какой timeout ставить и что будет, если пользователь закрыл вкладку?

Есть два времени: до первого токена и до конца ответа. Streaming (`GetStreamingResponseAsync`, дальше SSE в браузер) отдаёт текст кусками по мере генерации. Ожидание кажется короче, но полное время и цена не меняются. Для долгих запросов Anthropic прямо советует streaming.

Timeouts ставят слоями: на один вызов модели или шаг агента и на весь ход пользователя. Оба строят через linked `CancellationTokenSource` поверх `HttpContext.RequestAborted`. В проекте: 45 s на шаг агента и 120 s на ход, токен шага связан с токеном хода; 60 s на вызов разбора запроса. Ниже лежит сетевой timeout: в System.ClientModel, на котором построен OpenAI .NET SDK, одна сетевая операция по умолчанию ждёт 100 s.

Пользователь закрыл вкладку, `RequestAborted` срабатывает, и вызов провайдера отменяется. Отменяя вызов, вы перестаёте ждать и не запускаете следующие шаги агента.

> [!warning] Unverified
> Останавливает ли отмена stream генерацию и биллинг у провайдера, в документации OpenAI и Anthropic не найдено. Считайте, что отмена экономит ваше время и следующие вызовы, но не обязательно токены текущего.

Ретрай stream возможен, только пока пользователю не ушёл **ни один** chunk. После первого chunk повтор покажет начало ответа дважды. В проекте агент повторяет шаг, только если от шага не пришло ни одного update.

Проверки идут по полному тексту. Пользователь видит stream, затем код проверяет готовый ответ и при нарушении заменяет показанный текст исправленным или шаблонным. Какие это проверки, разобрано в [[RAG and Grounding]].

Senior-деталь: usage в streaming приходит в самом конце. OpenAI шлёт отдельный chunk с usage перед `data: [DONE]`, только если задан `stream_options.include_usage`. OpenAI .NET SDK ставит его сам на streaming-вызовах, а адаптер Microsoft.Extensions.AI только читает usage из update, где он есть. Если stream оборвался, последнего chunk с usage может не быть. Учёт стоимости молча недосчитывает как раз самые долгие вызовы.

## Graceful Degradation and Fallbacks

Провайдер LLM лёг на час. Что в это время видит пользователь AI-поиска?

Graceful degradation: фича работает хуже, но работает. Пользователь получает более простой ответ, а не 500.

Лестница fallback сверху вниз:

1. Другая модель или провайдер: массив `models` в шлюзе ([[LLM Fundamentals]]) или `FailoverChatClient` в Microsoft.Extensions.AI. Это абстрактный experimental-класс: он повторяет вызов на другом клиенте, если попытка упала до появления вывода; реализация по списку клиентов — `OrderedFailoverChatClient`. Fallback-модель сначала проходит ваш eval: тот же промпт на другой модели ведёт себя иначе ([[LLM Evaluation]]).
2. Ответ из кэша.
3. Путь без LLM: классический поиск или [[Hybrid Search]].
4. Шаблонный ответ.

В проекте построено: сбой rerank оставляет порядок hybrid search, сбой шага агента даёт шаблонный список туров, найденных к этому моменту, а проваленные проверки ответа — один повтор, потом шаблон. Рекомендовано, но не построено: откат на классический поиск при сбое провайдера или исчерпании дневного бюджета. И раз AI отвечает ≈ 4–5 s, сначала показывать классические результаты.

```csharp
// budget, classic и aiSearch — иллюстративные сервисы заметки; SearchResult — record со свойством Degraded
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

Circuit breaker блокирует вызовы, когда сбоев или timeouts слишком много. Пока провайдер лежит, запрос сразу идёт в fallback и не ждёт timeout. В Azure APIM breaker может брать длительность паузы из `Retry-After` бэкенда.

Помечайте деградированные ответы: `Degraded = true` в ответе и метрика. Без этого вы не узнаете, что половина «AI-поиска» уже неделю работает без AI.

## Pitfalls & Trade-offs

1. **Ретраи в трёх слоях.** SDK повторяет каждый HTTP-запрос до трёх раз, resilience handler под ним ещё до трёх, а свой цикл сверху даёт три попытки на всё это. Один 429 превращается в десятки запросов, а неуспешные запросы сами съедают лимит. Ретраит один слой.
2. **Ретрай после первого chunk.** Пользователь видит первую половину ответа дважды. Условие повтора из проекта:
   ```csharp
   bool canRetry = failure is ClientResultException { Status: 429 or >= 500 } && updates.Count == 0;
   ```
3. **Порог semantic cache.** Выигрыш: попадания на перефразированные запросы. Цена: ложные попадания («Италия зимой» ≈ «Италия летом»), размеченный набор для подбора порога и новый подбор после смены embedding-модели.
4. **Динамический префикс.** Timestamp, имя пользователя или найденные документы в начале промпта: cached tokens всегда 0. Без `CachedInputTokenCount` на дашборде этого никто не замечает.
5. **Непроверенный fallback.** Выигрыш: фича переживает сбой. Цена: fallback-модель не гоняли на eval, и во время сбоя качество тихо падает. Fallback на 400 к тому же прячет ваш баг (см. Pitfalls в [[LLM Fundamentals]]).

## In Production

Учебный проект, exact cache агента. Повторный прогон 30 сценариев агента на тёплом кэше должен быть бесплатным. Первая версия кэша дала только 16 попаданий из 46.

Причина: в ключ попадали служебные поля сообщения и случайный id вызова маршрута поиска. Служебные поля — это id сообщения, время и `AdditionalProperties`, где лежит даже маркер попадания самого кэша. Тот же разговор каждый раз давал новый ключ.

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

Вторая часть исправления: id вызова маршрута поиска теперь детерминированный. `CallId` остался в ключе, но на повторе разговора он тот же.

Результат на тёплом кэше: 47 попаданий из 47, $0.000 за агента, ход агента 0.26 s. Холодный прогон с router стоит $0.020–0.024 и занимает 3.4 s. Обрезанные и пустые ответы в этот кэш не попадают.

## Questions

> [!qard]- Exact cache, semantic cache и prompt caching провайдера: чем отличаются и когда что использовать?
> Exact и semantic cache хранят готовый ответ и убирают вызов целиком; prompt caching хранит обработанный префикс и делает вызов дешевле.
> Exact попадает только на тот же ключ, ложных попаданий нет. Semantic попадает по похожести embedding выше порога и может отдать ответ на другой вопрос, поэтому нужен порог, подобранный на размеченном наборе, и user или tenant в ключе.

> [!qard]- Как работает prompt caching и как проверить, что он реально срабатывает?
> Провайдер хранит обработанный префикс промпта; запрос с тем же префиксом платит за эту часть меньше. OpenAI кэширует автоматически, Anthropic — по `cache_control`. Совпадает только точный префикс, поэтому tools и system prompt идут первыми, а дата, история и документы — в конце.
> Проверка — cached tokens в usage (`CachedInputTokenCount`) на дашборде, через шлюз отдельно. Запись в кэш у Anthropic дороже обычного input, так что префикс, который не повторится, кэшировать невыгодно.

> [!qard]- Что вы пишете в трассы и метрики для LLM-вызовов и чего туда писать нельзя?
> Span на каждый вызов по GenAI semantic conventions: операция, провайдер, модель, токены, finish reason, длительность; метрики токенов, длительности и time to first chunk. Сверху свои теги: feature, версия промпта, попадание в кэш, стоимость. Spans уходят, только если source добавлен через `AddSource`.
> Текст промптов и ответов по умолчанию не пишется (`EnableSensitiveData = false`): там данные пользователей. Конвенции experimental, поэтому версию имён фиксируют.

> [!qard]- Как разнести затраты на LLM по фичам и не дать одной фиче сжечь месячный бюджет?
> Стоимость считается из usage каждого вызова и уходит метрикой с тегами feature, версия промпта и tenant; попадания в кэш не считаются.
> Бюджет слоями: лимит токенов и шагов на вызов, rate limit на пользователя, дневной бюджет на фичу с проверкой до вызова, жёсткий лимит на ключе. При исчерпании фича деградирует, а не падает.

> [!qard]- Провайдер возвращает 429 под нагрузкой. Ваши действия?
> Ждать, а не долбить: экспоненциальная пауза с jitter, `retry-after` как минимум, предел попыток и deadline. Проверить, сколько слоёв ретраит: OpenAI .NET SDK уже повторяет сам, и свой цикл с resilience handler умножают запросы.
> Дальше снижать нагрузку: prompt caching (у Anthropic cache reads не идут в ITPM), exact cache, лимит на пользователя, другая модель. 429 от spend cap не ретраят вовсе.

> [!qard]- Провайдер LLM недоступен час. Как спроектировать graceful degradation AI-фичи?
> Лестница: другая модель или провайдер, ответ из кэша, путь без LLM (классический поиск), шаблонный ответ. Circuit breaker после серии сбоев сразу ведёт в fallback, деградированные ответы помечают флагом и метрикой.
> Fallback-модель заранее прогоняют на eval. Fallback на 400 прячет собственный баг, поэтому переключаются на 429, 5xx и timeouts.

## Related

- [[LLM Fundamentals]] — формула стоимости, `Usage`, шлюз и массив `models`, лимит вывода.
- [[Semantic Caching]] — порог, ложные попадания, инвалидация, pgvector как хранилище.
- [[LLM Observability]] — GenAI semantic conventions по атрибутам, инструменты трассировки, алерты.
- [[AI Agents and Tool Calling]] — лимиты шагов и router без LLM.
- [[Prompt Engineering and Structured Output]] — повтор с ошибкой валидации (другой ретрай, не 429).
- [[LLM Security]] — PII в промптах и логах.
- [[LLM Evaluation]] — как доказать, что fallback-модель или порог кэша не портят качество.
- [[Embeddings and Vector Search]] — из чего сделан ключ semantic cache.
- [[How LLMs Work]] — KV cache: почему префикс можно переиспользовать.
- [[Hybrid Search]] — путь без LLM для деградации.
- [[RAG and Grounding]] — проверки ответа на полном тексте.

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
- Microsoft Learn — RateLimiterOptions.RejectionStatusCode: https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.ratelimiting.ratelimiteroptions.rejectionstatuscode
- Microsoft Learn — Build resilient HTTP apps: https://learn.microsoft.com/en-us/dotnet/core/resilience/http-resilience
- Microsoft Learn — Azure APIM llm-token-limit policy: https://learn.microsoft.com/en-us/azure/api-management/llm-token-limit-policy
- Microsoft Learn — Azure APIM AI gateway capabilities: https://learn.microsoft.com/en-us/azure/api-management/genai-gateway-capabilities
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- OpenAI — Rate limits: https://developers.openai.com/api/docs/guides/rate-limits
- OpenAI — Chat Completions API reference: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
- openai-dotnet README: https://github.com/openai/openai-dotnet/blob/main/README.md
- System.ClientModel ClientPipeline source: https://github.com/Azure/azure-sdk-for-net/blob/main/sdk/core/System.ClientModel/src/Pipeline/ClientPipeline.cs
- Anthropic — Prompt caching: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Anthropic — Pricing: https://platform.claude.com/docs/en/about-claude/pricing
- Anthropic — Rate limits: https://platform.claude.com/docs/en/api/rate-limits
- Anthropic — Errors: https://platform.claude.com/docs/en/api/errors
- OpenRouter — API limits: https://openrouter.ai/docs/api-reference/limits
- OpenRouter — Prompt caching: https://openrouter.ai/docs/guides/features/prompt-caching
