---
publish: true
title: Model Routing
created: 2026-12-07
modified: 2026-12-08T14:13:58.360Z
published: 2026-12-08T14:13:58.360Z
tags:
  - llm
  - llm-cost
  - model-routing
summary: "Как выбрать модель под задачу и под запрос: дешёвая против сильной, статический и динамический routing, каскад с проверкой ответа и failover между моделями без поломок после переключения."
status: done
order: 18
prereqs:
  - "[[LLM Operations]]"
  - "[[LLM Evaluation]]"
---

> [!summary]
> Model routing — выбор модели под задачу (static routing) или под конкретный запрос: router решает до вызова, cascade — после ответа дешёвой модели. Failover переключает на другую модель, когда основная недоступна.
> Модель — самый крупный рычаг стоимости LLM-фичи: ошибка в выборе стоит либо денег, либо качества. Лестница деградации — в [[LLM Operations]], regex-router перед агентом — в [[AI Agents]].

Сквозной пример — учебный проект: AI-поиск по каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI). В нём три LLM-задачи: разбор запроса (`parse`), rerank (`rerank`) и чат-агент (`agent`).

## Cheap vs Strong Model

Почему не отправить всё в самую сильную модель — или всё в самую дешёвую?

Цена и качество меняются по-разному. Цены популярных LLM API различаются до двух порядков. Разница в качестве зависит от задачи: на одной её нет, на другой она решает всё.

В учебном проекте разбор запроса прогнали на четырёх моделях. Модель уровнем выше стоила примерно в 17 раз дороже маленькой и не дала прироста качества.

Задачи грубо делятся на два класса:

- **Маленькой модели хватает:** extraction, классификация, короткий rewrite. Ответ короткий, правильность легко проверить.
- **Нужна сильная модель:** многошаговое планирование, длинный синтез из многих источников.

Anthropic предлагает два старта. Efficiency-first: начать с маленькой модели и переходить на большую только при конкретном пробеле в возможностях. Capability-first: начать с сильной и потом спускаться на модели дешевле. В обоих случаях решает eval на ваших промптах и данных.

Рычагов два, а не один. Кроме размера модели есть reasoning effort на той же модели, и Anthropic называет его часто лучшим рычагом, чем смена модели. Как работает effort — в [[LLM Fundamentals#Reasoning Mode]].

Правило: самая маленькая модель, которая проходит _ваш_ eval на _этой_ задаче. Решение принимают для каждой задачи, а не для всего приложения.

## Routing by Task

В сервисе три LLM-фичи. Как дать каждой свою модель и не размазать имена моделей по коду?

Static routing — маршрут известен при проектировании: задача → модель. Это самая дешёвая и самая частая форма routing: во время запроса выбор ничего не стоит.

В .NET каждой задаче дают свой keyed `IChatClient`. `AddKeyedChatClient` регистрирует клиента под ключом и возвращает `ChatClientBuilder` для pipeline вокруг него. Сервис получает клиента через `[FromKeyedServices]` (.NET 8+). Имя модели живёт только в конфиге.

```csharp
// Program.cs: модель для каждой задачи берётся из Llm:Routes:<route>:Model
foreach (string route in new[] { "parse", "rerank", "agent" })
{
    string model = builder.Configuration[$"Llm:Routes:{route}:Model"]!;
    builder.Services.AddKeyedChatClient(route,
        sp => sp.GetRequiredService<ILlmClientFactory>().Create(model)); // наша фабрика клиентов шлюза
}

// QueryParser просит задачу "parse", а не модель
public sealed class QueryParser([FromKeyedServices("parse")] IChatClient chat)
{
    public Task<ChatResponse> AskAsync(string query, CancellationToken ct) =>
        chat.GetResponseAsync(query, cancellationToken: ct);
}
```

У каждой фичи свой eval. Замена модели — это правка конфига и прогон eval этой фичи ([[LLM Evaluation]]).

Телеметрию и стоимость помечают именем маршрута. Тогда dashboard показывает расход по задачам, а не одну общую сумму ([[LLM Observability]]).

## Dynamic Routing

Как для каждого запроса решить, нужна ли сильная модель, ещё до её вызова?

Router — дешёвое решение перед дорогим вызовом. Anthropic описывает routing как классификацию входа и передачу его в специализированную ветку. Пример из той же статьи: простые и частые вопросы идут в маленькую дешёвую модель, сложные и необычные — в более способную. Классифицировать можно LLM или обычным алгоритмом.

Варианты router, от дешёвого к дорогому:

- **Правила:** regex, длина, ключевые слова. Проектный regex-router разобран в [[AI Agents#Routing]].
- **Embedding similarity:** запрос сравнивают с примерами фраз каждого маршрута. В Microsoft.Extensions.AI это `SemanticRoutingChatClient`.

  В Microsoft.Extensions.AI есть абстрактный `RoutingChatClient` (experimental, `MEAI001`): на каждом запросе он вызывает `SelectClientAsync` и передаёт запрос выбранному клиенту.
- **Маленький LLM-классификатор:** понимает размытые запросы, но это ещё один платный вызов.
- **Обученный router:** RouteLLM учит router на данных о человеческих предпочтениях. В их экспериментах стоимость в отдельных случаях падала более чем вдвое без потери качества.

Router бывает и на стороне вендора. В GPT-5 real-time router выбирает между быстрой моделью и reasoning-моделью по типу разговора, сложности и нужным tools. В OpenRouter Auto Router модель выбирает сам шлюз, а вы платите стандартную цену выбранной модели.

Router окупается, только если его цена и его ошибки намного меньше экономии. Цена ошибок несимметрична; как выбрать сторону при сомнении — в [[AI Agents#Routing]].

## Cascades

Дешёвая модель уже ответила. Как понять, что ответ плохой, и стоит ли звать сильную?

Cascade — сначала дешёвая модель, потом проверка ответа, и сильная модель только при провале проверки. Идею LLM cascade описывает FrugalGPT. Routing решает до вызова, cascade — после.

```mermaid
flowchart LR
    subgraph rt ["Routing: решение до вызова"]
        Q1[Запрос] --> R{"Router: правила, embeddings или классификатор"}
        R -->|простой| C1[Дешёвая модель]
        R -->|сложный| S1[Сильная модель]
    end
    subgraph cs ["Cascade: решение после ответа"]
        Q2[Запрос] --> C2[Дешёвая модель]
        C2 --> V{"Проверка кодом: schema, бизнес-правила"}
        V -->|прошла| A2[Ответ: один вызов]
        V -->|провал: эскалация| S2[Сильная модель: второй вызов]
    end
```

Весь дизайн каскада — это сигнал эскалации. Сигналы от сильных к слабым:

1. **Проверяемые:** ответ не проходит JSON schema; нарушено бизнес-правило (направления нет в каталоге); tool вернул пустой результат; ответ обрезан по лимиту токенов. В проекте лимит `MaxOutputTokens = 400` обрезал ответ на полуслове.
2. **Слабее:** logprobs и [[LLM-as-a-Judge]]. Logprobs не переносимы между провайдерами: Anthropic Messages API их не документирует, а новые модели OpenAI просят их не передавать. Judge — ещё один платный вызов.
3. **Плохой:** уверенность, которую модель сообщает о себе сама. LLM склонны её завышать.

Типичная схема:

```csharp
public sealed class QueryParser(
    [FromKeyedServices("parse")] IChatClient cheap,
    [FromKeyedServices("parse-strong")] IChatClient strong) // "parse-strong" — ещё один маршрут в Llm:Routes
{
    private static readonly Meter LlmMeter = new("TourSearch.Llm");
    private static readonly Counter<long> Escalations = LlmMeter.CreateCounter<long>("llm.cascade.escalations");

    public async Task<ParsedRequest> ParseAsync(string query, CancellationToken ct)
    {
        // Первый проход: дешёвая модель
        ParsedRequest? cheapResult = await AskAsync(cheap, query, ct);
        string? error = Validate(cheapResult, query); // schema + бизнес-правила: код, а не LLM
        if (error is null)
            return cheapResult!; // лёгкий запрос заплатил один раз

        // Проверка провалилась: второй вызов, уже сильной модели
        Escalations.Add(1, new KeyValuePair<string, object?>("route", "parse"));
        return await AskAsync(strong, query, ct)
            ?? throw new InvalidOperationException($"Query parsing failed: {error}");
    }
    // AskAsync (вызов + десериализация JSON) и Validate опущены
}
```

Лёгкие запросы платят один раз и дёшево. Трудные платят дважды и ждут дважды. Каскад выгоден, только когда большая часть трафика лёгкая, а проверка дешёвая. В экспериментах FrugalGPT каскад догонял лучшую отдельную модель при снижении стоимости до 98%.

Главная метрика — escalation rate по маршруту. Если она растёт, дешёвая модель перестала справляться с трафиком.

## Failover Between Models

Основная модель отвечает 503. На какую модель переключаться, на каких ошибках — и что сломается после переключения?

Failover реагирует на доступность, а не на качество. Слои retry и лестница деградации — в [[LLM Operations#Graceful Degradation and Fallbacks]].

> [!warning] Unverified
> Правило «переключаться только на 429, 5xx и timeout, никогда на 400» — рекомендация, а не документированная норма. Задокументировано обратное поведение по умолчанию: OpenRouter переключается на любой ошибке (см. ниже).

Failover живёт в одном из двух мест:

- **Шлюз.** Массив `models` в OpenRouter по умолчанию переключается на любой ошибке: context length, moderation, rate limit, downtime. Счёт выставляется по модели, которая в итоге ответила. Для одной модели запасные провайдеры разрешены по умолчанию (`allow_fallbacks`). Та же модель у другого провайдера — самый мягкий fallback: промпт и параметры менять не нужно.
- **Клиент.** `FailoverChatClient` в Microsoft.Extensions.AI выбирает другого клиента, только если попытка упала до того, как вызывающий код получил хоть часть ответа. Если streaming уже начался, сбой окончательный. `OrderedFailoverChatClient` обходит список клиентов по порядку. Оба `[Experimental]`, `MEAI001`.

После переключения ломается то, что настроено под основную модель:

- **Параметры.** Claude 4.7+ отвечает 400 на нестандартный `temperature`, `top_p`, `top_k`. Через OpenRouter те же параметры для Claude 4.7 Opus молча игнорируются.
- **Поведение.** Другое context window, хуже tools и JSON, промпт тюнили не под эту модель.
- **Prompt cache.** Cache hit требует идентичного префикса, а у другой модели может быть другое поведение кэша. Скорее всего, кэш на запасной модели придётся прогревать заново.

Типичная схема. Код показывает обход цепочки явно; `OrderedFailoverChatClient` делает тот же обход внутри.

```csharp
// ❌ BAD: одни ChatOptions на всю цепочку
// var options = new ChatOptions { Temperature = 0 }; // Anthropic напрямую: 400 и failover падает; через шлюз — молча игнорируется

// ✅ GOOD: у каждой модели свои ChatOptions из конфига
foreach (string model in chain) // основная модель, затем запасная
{
    try
    {
        return await chat.GetResponseAsync(messages, optionsByModel[model], ct); // ModelId задан, Temperature только где разрешён
    }
    catch (Exception ex) when (IsTransient(ex) && model != chain[^1]) // 429, 5xx, timeout
    {
        logger.LogWarning(ex, "LLM failover from {Model}", model);
    }
}
throw new UnreachableException();
```

Запасной модели нужен свой прогон eval. Ответы, полученные после переключения, помечают в телеметрии как degraded.

## Pitfalls & Trade-offs

1. **Router дороже экономии.** LLM-классификатор стоит перед каждым коротким сообщением. Выигрыш: точность на размытых запросах. Цена: лишний платный вызов и задержка на всём трафике ради экономии на его части.
2. **Каскад на трудном трафике.** Выигрыш: сильная модель только там, где нужна. Цена: трудные запросы платят дважды и ждут дважды. Если трудных большинство, каскад дороже одной сильной модели.
3. **Fallback на любую ошибку.** Выигрыш: запрос почти всегда получает ответ. Цена: 400 (ваш баг) или переполненный context тихо уходит в другую модель, и баг не виден. Ограничьте триггеры ошибками доступности (429, 5xx, timeout).
4. **Маршруты дрейфуют.** Новая версия модели или правка промпта сдвигают баланс. Без метрик доли маршрута и escalation rate дешёвый маршрут молча отдаёт плохие ответы. Прогоняйте eval по маршруту после каждого изменения.

## In Production

Типичная ошибка. Каскад разбора запроса в поиске туров: дешёвая модель, при сомнении — сильная. Сомнение берут из поля `confidence`, которое дешёвая модель сама пишет в свой JSON.

Симптом: escalation rate лежит около нуля, а жалобы на нерелевантную выдачу растут. В логах видно, что фильтр цены теряется: пользователь написал «до \$1 500», а в `ParsedRequest` поля цены нет. Уверенность при этом модель поставила себе высокую.

```csharp
// ❌ BAD: модель сама решает, нужна ли ей помощь
if (cheapResult.Confidence < 7)
    return await AskAsync(strong, query, ct);

// ✅ GOOD: эскалация по проверкам, которые считает код
bool unknownDestination = cheapResult.Destination is { } d && !catalog.HasDestination(d);
bool lostPriceCap = PriceCapPattern.IsMatch(query) && cheapResult.MaxPrice is null; // цена в тексте есть, в JSON нет
if (unknownDestination || lostPriceCap)
{
    Escalations.Add(1, new KeyValuePair<string, object?>("route", "parse"));
    return await AskAsync(strong, query, ct);
}
```

Результат: каскад эскалирует именно запросы с потерянными фильтрами, а escalation rate показывает, как часто дешёвая модель ошибается.

## Questions

> [!qard]- Как снизить стоимость LLM-фичи в разы, не потеряв качество?
> Для каждой задачи найти самую маленькую модель, которая проходит eval этой задачи. На том же шаге проверить reasoning effort.
> Дальше static routing: задача → модель в конфиге. Если трафик неоднороден — dynamic routing или cascade.
> Каждый шаг доказывают eval. Экономия без eval — это незамеченная потеря качества.

> [!qard]- Routing и cascade: в чём разница и когда что выбрать?
> Routing решает до вызова, cascade — после ответа дешёвой модели.
> Routing нужен дешёвый предсказатель сложности; задержка растёт на время router: у правил и embeddings почти ноль, у LLM-классификатора — лишний вызов. Cascade нужна дешёвая проверка ответа; трудные запросы платят и ждут дважды.
> Cascade хорош, когда лёгких запросов большинство, а ответ проверяется кодом (schema, бизнес-правила).

> [!qard]- Какой сигнал использовать, чтобы каскад передал запрос сильной модели?
> Проверяемый: ответ не прошёл schema, нарушил бизнес-правило, tool вернул пусто, ответ обрезан по лимиту.
> Слабее logprobs (не у всех провайдеров) и LLM-judge (ещё один платный вызов).
> Хуже всего самооценка модели: LLM склонны завышать уверенность, и каскад перестаёт эскалировать.

> [!qard]- Основная модель недоступна. Как устроить failover и что может сломаться после переключения?
> Переключаться на ошибках доступности: 429, 5xx, timeout. Шлюз по умолчанию переключается на любой ошибке, это надо ограничить. В M.E.AI `FailoverChatClient` переключает только до начала ответа; оборванный stream не повторяется.
> После переключения ломаются параметры (новый Claude отвечает 400 на `temperature`), context window, tools и JSON, тюнинг промпта; prompt cache, скорее всего, холодный.
> Поэтому у каждой модели свои options, у запасной модели свой eval, а degraded-ответы помечены в телеметрии.

> [!qard]- Как доказать, что router не ухудшил качество и продолжает экономить?
> Eval по каждому маршруту на своих данных до включения и после каждой смены модели или промпта.
> В проде — доля трафика по маршрутам, escalation rate и стоимость с тегом маршрута.
> Рост escalation rate или сдвиг долей значит, что баланс уехал и маршрут надо перепроверить.

## Related

- [[LLM Operations]] — retry, circuit breaker, лестница деградации.
- [[AI Agents]] — router перед агентом: правила против классификатора.
- [[LLM Fundamentals]] — LLM gateway, reasoning effort, выбор модели.
- [[LLM Observability]] — метрики и стоимость по маршруту.
- [[LLM Evaluation]] и [[LLM-as-a-Judge]] — eval для каждого маршрута.
- [[Sampling]] — logprobs и параметры, которые модели отклоняют.
- [[Prompt Engineering]] — валидация структурированного ответа.
- [[Query Understanding]] — разбор запроса как задача для маленькой модели.
- [[Semantic Caching]] — ещё один способ не вызывать дорогую модель.
- [[Model Adaptation]], [[Fine-Tuning]] — заменить большую модель дообученной маленькой.

## References

- Anthropic — Building effective agents: https://www.anthropic.com/engineering/building-effective-agents
- Anthropic — Choosing the right model: https://platform.claude.com/docs/en/about-claude/models/choosing-a-model
- Anthropic — Working with the Messages API: https://platform.claude.com/docs/en/build-with-claude/working-with-messages
- Anthropic — Messages API reference: https://platform.claude.com/docs/en/api/messages
- Anthropic — Prompt caching: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- OpenAI — Chat Completions API reference: https://developers.openai.com/api/reference/resources/chat
- OpenAI — Latest model guide: https://developers.openai.com/api/docs/guides/latest-model
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- OpenAI — Introducing GPT-5: https://openai.com/index/introducing-gpt-5/
- OpenRouter — Model fallbacks: https://openrouter.ai/docs/guides/routing/model-fallbacks
- OpenRouter — Provider routing: https://openrouter.ai/docs/features/provider-routing
- OpenRouter — Auto Router: https://openrouter.ai/docs/features/model-routing
- OpenRouter — Claude 4.7 migration: https://openrouter.ai/docs/cookbook/evaluate-and-optimize/model-migrations/claude-4-7
- .NET Blog — Routing and failover for Microsoft.Extensions.AI: https://devblogs.microsoft.com/dotnet/routing-and-failover-for-microsoft-extensions-ai/
- Microsoft Learn — AddKeyedChatClient: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.chatclientbuilderservicecollectionextensions.addkeyedchatclient
- Microsoft Learn — Keyed services in DI: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/dependency-injection#keyed-services
- Chen, Zaharia, Zou — FrugalGPT (arXiv 2305.05176): https://arxiv.org/abs/2305.05176
- Ong et al. — RouteLLM (arXiv 2406.18665): https://arxiv.org/abs/2406.18665
- Xiong et al. — Can LLMs Express Their Uncertainty? (arXiv 2306.13063): https://arxiv.org/abs/2306.13063
