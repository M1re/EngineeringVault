---
publish: true
title: Query Understanding
created: 2026-12-07
modified: 2026-12-08T14:13:58.363Z
published: 2026-12-08T14:13:58.363Z
tags:
  - query-understanding
  - ai-engineering
  - structured-output
summary: Как превратить свободный текст поискового запроса в фильтры, смысловую часть и intent с помощью LLM, не отдав модели SQL, не пережав фильтры и не уронив поиск, когда парсер падает.
status: done
order: 11
prereqs:
  - "[[Vector Search]]"
  - "[[Prompt Engineering]]"
---

> [!summary]
> Query understanding — шаг перед поиском: LLM разбирает запрос на жёсткие условия, смысловую часть и тип запроса, а код проверяет результат и строит из него фильтры.
> Вектор хорошо ловит тему, но плохо держит бюджет, даты и отрицание, поэтому без разбора «Japan under \$2000» может найти дорогой тур по Китаю.
> Главное: когда парсер окупается, как не дать модели писать SQL и как поиск живёт, когда LLM недоступна.

## Query Understanding in the Search Pipeline

Почему векторный поиск по запросу «Japan under \$2000 in April» может вернуть тур по Китаю за \$5000?

`Query understanding` превращает свободный текст в структуру: жёсткие условия (filters), смысловую часть для поиска и тип запроса (intent). Это как faceted search с галочками «страна», «бюджет», «месяц», только facets парсер достаёт из одной строки.

`Embedding` — вектор смысла текста: тексты на близкую тему получают близкие векторы ([[Vector Search]]). Число в запросе почти не влияет на эту близость. Тур по Китаю близок к туру по Японии по теме, и цена этого не меняет. Поэтому бюджет и даты проверяют фильтром.

С отрицанием то же самое. На бенчмарке NevIR большинство retrieval-моделей ранжируют запросы с отрицанием не лучше случайного порядка. Для вектора «no cruises» — это запрос про круизы.

Сквозной пример — учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector).

До того как строить парсер, измерьте его потолок: прогоните поиск с идеальными фильтрами из эталонной разметки (golden set). В проекте nDCG@10 вырос с 0.589 без фильтров до 0.766 с идеальными. Эта разница — максимум, который даст даже безошибочный парсер. `nDCG@10` — качество top-10 с учётом порядка, 1.0 = идеал ([[LLM Evaluation]]).

## Intent Extraction into Filters

Как превратить фразу пользователя в WHERE-условие и не дать модели написать SQL?

`Structured output` — модель отвечает JSON по заданной схеме, а не свободным текстом ([[Prompt Engineering]]). Правила схемы намерения:

1. Каждое поле nullable: `null` = «не упомянуто», а не 0.
2. Закрытые множества (уровень активности) — enum.
3. Диапазоны (`MinDays`, `MaxDays`) вместо одного числа.
4. Отдельное поле для мест, которых может не быть в каталоге.

Провайдеры ограничивают схему по-разному. OpenAI strict mode требует все поля `required`. Anthropic не поддерживает `minimum` и `maximum`, поэтому диапазоны бюджета проверяет код.

В Microsoft.Extensions.AI `GetResponseAsync<T>` передаёт провайдеру JSON-схему типа `T`. Схема не гарантирует ответ: `TryGetResult` вернёт `false`, если JSON не разобрался, а `.Result` бросит исключение.

```csharp
public enum PhysicalDemand { Low, Medium, High }

public sealed record TripSearchIntent(
    string[]? WantedCountries = null,    // null = пользователь не упомянул, а не 0
    string[]? MaybeCountries = null,     // «maybe Spain»: в ранжирование, не в WHERE
    decimal? BudgetPerPerson = null, int? MinDays = null, int? MaxDays = null,
    PhysicalDemand? MaxDemand = null, string[]? AvoidInterests = null)
{
    public static TripSearchIntent Empty { get; } = new();
}

public sealed class QueryParser(IChatClient chat)
{
    public async Task<TripSearchIntent?> ParseAsync(string text, CancellationToken ct)
    {
        List<ChatMessage> messages =
            [new(ChatRole.System, "Extract tour search conditions. Use null if not mentioned."), new(ChatRole.User, text)];
        ChatResponse<TripSearchIntent> response = await chat.GetResponseAsync<TripSearchIntent>(
            messages, new ChatOptions { Temperature = 0 }, cancellationToken: ct);
        // Повтор с текстом ошибки валидации — снаружи, в вызывающем коде
        // Модель может нарушить схему: false вместо исключения из .Result
        return response.TryGetResult(out var intent) ? intent : null;
    }
}
```

Главное правило: модель извлекает, код решает. Код сверяет страны с каталогом, проверяет диапазоны и строит запрос с параметрами. Решение «туров нет» тоже принимает код.

```csharp
// ❌ BAD: модель пишет SQL, код вклеивает его в запрос
var where = (await chat.GetResponseAsync($"Write a SQL WHERE clause for: {userText}", cancellationToken: ct)).Text;
var bad = await db.Trips.FromSqlRaw("SELECT * FROM tours WHERE " + where).ToListAsync(ct);
// ✅ GOOD: модель извлекает, код решает
IQueryable<Trip> query = db.Trips;
if (intent.WantedCountries is { Length: > 0 } wanted)
{
    var known = wanted.Intersect(catalog.Countries, StringComparer.OrdinalIgnoreCase).ToArray();
    if (known.Length == 0)
        return SearchResult.NotInCatalog(wanted); // честное «нет туров»
    query = query.Where(t => known.Contains(t.Country));
}
if (intent.BudgetPerPerson is decimal max and > 0)  // диапазон проверяет код, не схема
    query = query.Where(t => t.StartingPrice <= max); // EF Core передаёт max параметром
```

Готовый вариант этого приёма — self-query retrieval: `SelfQueryRetriever` в LangChain. LLM по описанию полей метаданных строит строку поиска и фильтр, а translator переводит фильтр в синтаксис конкретного vector store. Свой парсер дороже написать, но схема, валидация и тесты под вашим контролем.

## Intent Classification and Routing

Пользователь пишет «need some adrenaline rush tours»: это поиск, вопрос или просто разговор?

`Intent classification` определяет тип запроса, чтобы выбрать обработчик. Три способа, от дешёвого к дорогому:

- Правила (regex, ключевые слова): бесплатно, но ломаются на новой формулировке.
- Сигналы из того же вызова парсера: поле `intent` или пустые поля. Лишнего вызова нет.
- Отдельный классификатор: ещё задержка и цена.

В проекте router — regex без модели: первое сообщение без «агентских» слов (compare, recommend) идёт в поиск, продолжение диалога — агенту ([[AI Agents]]). Запрос без места и условий («adrenaline rush») после поиска тоже уходит агенту.

Векторный поиск всегда что-то возвращает: на «how are you» он отдаст 10 ближайших туров. Поэтому «ответа нет» — явное решение кода:

| Intent | Сигнал | Действие |
|---|---|---|
| Поиск с условиями | место или условия из каталога | гибридный поиск с фильтрами |
| Неизвестное место | страна вне каталога (Peru) | «нет туров в X» |
| Условия без туров | фильтры не оставили туров | подсказать, что ослабить |
| Расплывчатое желание | ни места, ни условий | поиск, затем агент |
| Пустой запрос или PII | проверка до вызова LLM | 400 |

## Ambiguity and Over-Filtering

Почему «2 weeks in Italy» нашёл один тур, и в нём нет ни Рима, ни Флоренции?

Hard constraint — пользователь отбросит результат, который его нарушает: «under \$2000», «no trains». Это фильтр. Soft constraint — предпочтение: «relaxed», «maybe Spain». Оно поднимает туры в ранжировании, а не выкидывает остальные.

| Фраза | Тип | Правило |
|---|---|---|
| «relaxed tour» | soft | в темы, не в фильтр активности |
| «bad knee» | hard | предел нагрузки: не выше среднего уровня |
| «about 2 weeks» | диапазон | 7N±2 дней, не ровно 14 |
| «maybe Spain or Portugal» | soft | `MaybeCountries`, не фильтрует |
| «Italy or Peru» (Peru нет) | hard + предупреждение | ищем по Италии; «места нет» — только если ни одно не из каталога |

Спросить или угадать? Уточняющий вопрос стоит пользователю лишнего хода. В строке поиска лучше угадать и показать разбор. В проекте над карточками стоит блок «как мы поняли запрос»: пользователь видит ошибку разбора и правит запрос.

## Query Rewriting and HyDE

Пользователь пишет коротко или в диалоге «а подешевле?». Что отправлять в поиск?

- `Rewriting` — переписать запрос в самостоятельный: «а подешевле?» → «Japan tours in April under \$1500».
- `Expansion` — дописать к запросу связанный текст, например псевдодокумент от LLM (Query2doc).
- `Multi-query` — несколько переформулировок, поиск по каждой, слияние списков (RAG-Fusion — через RRF).

`HyDE` (Hypothetical Document Embeddings) ищет не по вектору запроса, а по вектору выдуманного ответа:

1. LLM пишет гипотетический документ. Он может содержать ложные детали.
2. Encoder превращает его в вектор; в векторе остаётся общий смысл, детали размываются.
3. Поиск возвращает близкие реальные документы, пользователь видит только их.

Идея: сравнивать документ с документом, а не короткий запрос с длинным текстом. Риск: выдумка дописывает то, что пользователь исключил. В проекте HyDE на «no cruises… coastal towns» притянул круизы, и nDCG@10 на dev упал с 0.836 до 0.787. HyDE оставили выключенным: включают по eval, а не по статье.

Каждая техника — ещё один вызов LLM на критическом пути, multi-query ещё и умножает поиски на N. Подробно — в [[Query Rewriting]].

## Latency, Cost and Fallbacks

Что делает поиск, если LLM-парсер упал, вернул мусор или думает три секунды?

Парсер — лишний вызов LLM в каждом поиске. В проекте свежий запрос — около 2 с, повтор из кэша — десятки миллисекунд.

Лестница отказов:

1. Таймаут вызова.
2. HTTP 429 или 5xx — подождать и повторить.
3. Ответ не прошёл схему или валидацию — один повтор с текстом ошибки в промпте.
4. Снова неудача — поиск без фильтров с предупреждением.

```csharp
TripSearchIntent? intent = null;
try
{
    intent = await parser.ParseAsync(text, ct); // null: ответ не прошёл схему
}
catch (Exception ex) when (!ct.IsCancellationRequested)
{
    // Таймаут или ошибка шлюза; отмену пользователем не ловим
    logger.LogWarning(ex, "Query parsing failed, searching without filters");
}
if (intent is null)
{
    warnings.Add("Showing results without filters"); // поиск деградирует, а не падает
    intent = TripSearchIntent.Empty;
}
```

Кэшируйте только удачные разборы: закэшированный сбой повторяется вечно. Ключ — нормализованный запрос, версия промпта и модель ([[LLM Operations]]).

Модель выбирают по eval. В проекте четыре модели дали почти одинаковый nDCG@10, а прогон на Sonnet стоил примерно в 17 раз дороже, чем на Haiku.

Защиты до вызова: PII-проверка (запрос с телефоном или email не уходит во внешнюю LLM), лимит длины и rate limit, потому что каждый запрос платный. Prompt injection через строку поиска — в [[LLM Security]].

## Evaluating the Parser

Как понять, что новая версия промпта лучше старой, а не просто другая?

Парсер оценивают на двух уровнях против golden set ([[LLM Evaluation]]):

- Точность по полям: совпали ли страны, бюджет, длительность. Слабое поле видно сразу.
- Качество поиска: nDCG@10 с фильтрами парсера против потолка с идеальными фильтрами.

Отдельно нужны ловушки: запросы, где правильный ответ «у нас такого нет» (Antarctica, «three month tour»). Первая версия пропустила Antarctica: это континент, а промпт ждал страну. Считают и обратную ошибку — ложное «ответа нет» на нормальных запросах.

Промпт нельзя подгонять под набор, на котором его меряют. В проекте после разбора ошибок написали отдельный проверочный набор и не правили по нему промпт.

Когда nDCG упёрся в потолок с идеальными фильтрами, дальше выигрыш даст ранжирование ([[Reranking]]), а не разбор. Запросы, сгенерированные той же моделью, легче живых, а на маленьком наборе разница в 1–2 запроса — шум.

## Pitfalls & Trade-offs

1. **LLM пишет фильтр или SQL.** Запрос «Japan'; DROP TABLE tours; --» или поле не из схемы — и запрос к базе ломается или отдаёт лишнее. Типизированный intent и запрос с параметрами убирают оба риска.
2. **Предпочтения превращены в жёсткие фильтры.** «maybe Spain» становится фильтром только по Испании, выдача пустеет. Выигрыш: точность на явных пределах. Цена: потеря полноты на всём расплывчатом.
3. **Сбой парсера = сбой поиска.** Нет таймаута и fallback: шлюз лёг, и поиск лёг вместе с ним. Тот же класс ошибок — закэшированный сбой.
4. **HyDE или expansion включены по умолчанию.** Выигрыш: полнота на коротких расплывчатых запросах. Цена: ещё один вызов и дрейф к выдуманному.
5. **Лишний вызов LLM на каждом запросе.** Выигрыш: фильтры из свободного текста. Цена: секунды задержки, деньги и зависимость от провайдера. Смягчают кэшем, дешёвой моделью и правилами там, где их хватает.

## In Production

Учебный проект, поиск туров. После запуска парсера AI-поиск обгонял классический только на +12% при цели +15%. Разбор худших запросов на dev нашёл четыре причины, все про слишком жёсткие фильтры:

- «2 weeks in Italy» стал ровно 14 днями, остался один тур без Рима.
- «maybe Spain or Portugal» стал жёстким фильтром.
- «bad knee» оставил только самый лёгкий уровень активности.
- Страна из каталога плюс страна вне каталога давали «нет в каталоге».

Исправление — общие правила в промпте v3, а не правки под конкретные запросы:

```csharp
// ❌ BAD (v2) на «about 2 weeks, maybe Spain or Portugal»: точный срок и жёсткий фильтр
var v2 = new TripSearchIntent(WantedCountries: ["Spain", "Portugal"], MinDays: 14, MaxDays: 14);

// ✅ GOOD (v3): срок диапазоном 7N±2, нерешительные места не фильтруют
var v3 = new TripSearchIntent(MaybeCountries: ["Spain", "Portugal"], MinDays: 12, MaxDays: 16);
```

Главная метрика почти не сдвинулась: у большинства запросов фильтров нет. Выигрыш был в честном «ответа нет» на ловушках и в меньшем числе пустых выдач. Правила подбирали на dev, итог смотрели на test, иначе прирост на dev выглядел бы победой.

## Questions

> [!qard]- Зачем LLM-разбор запроса, если есть векторный поиск?
> Вектор ловит тему, но плохо держит бюджет, даты, длительность и отрицание («no cruises»). Парсер вынимает условия в фильтры, а смысловую часть оставляет поиску.
> Сначала меряют потолок: поиск с идеальными фильтрами из эталона. Если разрыв маленький, лишний вызов LLM не окупится.

> [!qard]- Как безопасно превратить запрос пользователя в фильтры БД? Что такое self-query retrieval?
> Модель извлекает, код решает. LLM возвращает типизированный intent по JSON-схеме (nullable-поля, enum, диапазоны), код сверяет значения с каталогом и строит запрос с параметрами. SQL модель не пишет.
> Self-query retrieval — тот же приём в LangChain: LLM строит строку поиска и фильтр по описанию метаданных. Свой парсер дороже, но схема, валидация и тесты под вашим контролем.

> [!qard]- Что такое HyDE, когда он помогает и когда вредит?
> LLM пишет гипотетический документ-ответ, поиск идёт по его вектору: сравнивается документ с документом. Ложные детали размывает encoder, пользователь видит только реальные документы.
> Вредит, когда выдумка добавляет то, что пользователь исключил: в учебном проекте HyDE притянул круизы на «no cruises». Плюс лишний вызов LLM, поэтому включают только по eval.

> [!qard]- Чем query rewriting, expansion и multi-query отличаются и сколько стоят?
> Rewriting делает запрос самостоятельным с учётом диалога. Expansion дописывает связанный текст (Query2doc). Multi-query ищет по нескольким переформулировкам и сливает списки.
> Каждая техника — лишний вызов LLM на критическом пути, multi-query ещё умножает поиски на N. Окупаются на коротких и диалоговых запросах, если это видно в eval.

> [!qard]- Что делать, если парсер упал, тормозит или запрос неоднозначный?
> Поиск деградирует, а не падает: таймаут, повтор при 429/5xx, один повтор с ошибкой валидации, затем поиск без фильтров с предупреждением. Кэшируют только удачные разборы.
> Неоднозначность решают правилами: приблизительный срок — диапазон, «maybe X» — мягкое предпочтение. В строке поиска обычно угадывают и показывают разбор, чтобы пользователь его поправил.

> [!qard]- Как оценить парсер запросов и не переобучить промпт?
> Точность по полям против эталона и nDCG@10 с фильтрами парсера против потолка с идеальными фильтрами. Плюс ловушки «такого нет» и подсчёт ложных «ответа нет».
> Промпт правят на одном наборе, проверяют на отдельном. Запросы, сгенерированные той же моделью, легче живых, а на маленьком наборе разница в 1–2 запроса — шум.

## Related

- [[Query Rewriting]] — conversational rewrite, step-back, Query2doc, RAG-Fusion, варианты HyDE.
- [[Prompt Engineering]] — JSON schema, strict mode, валидация и retry, версии промпта.
- [[Hybrid Search]] — фильтры в SQL, RRF, пустая выдача и ослабление условий.
- [[Vector Search]] — что такое embedding, pgvector, фильтры в ANN.
- [[Reranking]] — следующий шаг после поиска.
- [[AI Agents]] — router без LLM и агент для расплывчатых желаний.
- [[LLM Operations]] — кэши, бюджеты, деградация.
- [[LLM Evaluation]] — nDCG, MRR, golden sets.
- [[LLM Security]] — PII до внешнего вызова, prompt injection в запросе.
- [[Recommender Systems]] — тот же разбор, применённый к долгоживущим желаниям.
- [[LLM Fundamentals]] — temperature, лимит вывода, формула стоимости.

## References

- Microsoft Learn — ChatClientStructuredOutputExtensions.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatclientstructuredoutputextensions.getresponseasync
- Microsoft Learn — ChatResponse<T>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1
- Microsoft Learn — ChatResponse<T>.Result: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1.result
- Microsoft Learn — Structured output quickstart: https://learn.microsoft.com/en-us/dotnet/ai/quickstarts/structured-output
- OpenAI — Structured Outputs: https://developers.openai.com/api/docs/guides/structured-outputs
- Anthropic — Structured outputs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- Anthropic — Pricing: https://platform.claude.com/docs/en/about-claude/pricing
- LangChain — SelfQueryRetriever source: https://github.com/langchain-ai/langchain/blob/master/libs/langchain/langchain\_classic/retrievers/self\_query/base.py
- LangChain — MultiQueryRetriever source: https://github.com/langchain-ai/langchain/blob/master/libs/langchain/langchain\_classic/retrievers/multi\_query.py
- Gao et al., 2022 — Precise Zero-Shot Dense Retrieval without Relevance Labels (HyDE): https://arxiv.org/abs/2212.10496
- Ma et al., 2023 — Query Rewriting for Retrieval-Augmented Large Language Models: https://arxiv.org/abs/2305.14283
- Wang et al., 2023 — Query2doc: Query Expansion with Large Language Models: https://arxiv.org/abs/2303.07678
- Rackauckas, 2024 — RAG-Fusion: https://arxiv.org/abs/2402.03367
- NevIR: Negation in Neural Information Retrieval (EACL 2024): https://arxiv.org/abs/2305.07614
