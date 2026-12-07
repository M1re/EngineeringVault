---
publish: true
title: Query Understanding
created: 2026-12-07
modified: 2026-12-07T14:44:31.656Z
published: 2026-12-07T14:44:31.656Z
tags:
  - query-understanding
  - ai-engineering
  - structured-output
summary: Как превратить свободный текст поискового запроса в фильтры, смысловую часть и intent с помощью LLM, не отдав модели SQL, не пережав фильтры и не уронив поиск, когда парсер падает.
status: done
---

> [!summary]
> Query understanding — шаг перед поиском: LLM разбирает запрос на жёсткие условия, смысловую часть и тип запроса, а код проверяет результат и строит из него фильтры.
> Вектор хорошо ловит тему, но плохо держит бюджет, даты и отрицание, поэтому без разбора «Japan under \$2000» вполне может найти дорогой тур по Китаю.
> Senior должен знать, когда парсер окупается, как не дать модели писать SQL и как поиск живёт, когда LLM недоступна.

## Query Understanding in the Search Pipeline

Почему векторный поиск по запросу «Japan under $2000 in April» может вернуть тур по Китаю за $5000?

`Query understanding` — шаг до поиска, который превращает свободный текст в структуру: жёсткие условия (filters), смысловую часть для поиска и тип запроса (intent). Классическая альтернатива — faceted search, где пользователь сам ставит галочки «страна», «бюджет», «месяц»; парсер получает те же facets из одной строки ввода.

`Embedding` — вектор, который описывает смысл текста: тексты на близкую тему получают близкие векторы ([[Embeddings and Vector Search]]). Число в запросе почти не влияет на эту близость, поэтому бюджет и даты надёжнее проверять фильтром. Тур по Китаю близок к туру по Японии по теме, и цена этого не меняет.

С отрицанием то же самое: на бенчмарке NevIR большинство retrieval-моделей не учитывают отрицание и ранжируют не лучше случайного порядка. Для вектора «no cruises» остаётся запросом про круизы.

Учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector), 67 уникальных туров. Ветки, по которым идёт запрос, — в таблице раздела Intent Classification.

Senior-ход: до того как строить парсер, измерьте его потолок. Запустите поиск с «идеальными» фильтрами из эталонной разметки (golden set). В проекте на наборе из 40 запросов для оценки парсера гибрид без фильтров дал nDCG@10 0.589, с идеальными фильтрами 0.766. Разница — максимум, который принесёт даже безошибочный парсер. `nDCG@10` — качество top-10 с учётом порядка, 1.0 = идеальная выдача ([[LLM Evaluation]]).

## Intent Extraction into Filters

Как превратить фразу пользователя в WHERE-условие и не дать модели написать SQL?

`Structured output` — модель отвечает JSON по заданной JSON-схеме, а не свободным текстом. Strict mode, повторы и версии промпта — в [[Prompt Engineering and Structured Output]]; здесь только то, что должно быть в схеме намерения.

Правила схемы: каждое поле nullable (`null` = «не упомянуто», а не 0); закрытые множества вроде уровня активности — enum; диапазоны (`MinDays`, `MaxDays`) вместо одного числа; отдельное поле для мест, которых может не быть в каталоге.

Провайдеры по-разному ограничивают схему:

- OpenAI strict mode: все поля `required`, необязательное поле — union с `null`, в объектах `additionalProperties: false`.
- Anthropic: необязательные поля разрешены, но на запрос не больше 24 optional и 16 параметров с union-типами вроде `["string", "null"]`; `additionalProperties: false` обязателен.
- Anthropic не поддерживает `minimum`, `maximum`, `multipleOf` (схема с ними получает 400), поэтому диапазоны бюджета и длительности проверяет код. Регистр значений enum не гарантирован: сравнивайте без учёта регистра.

В Microsoft.Extensions.AI:

- `GetResponseAsync<T>` просит ответ в форме типа `T` и по умолчанию передаёт провайдеру JSON-схему.
- Если модель не поддерживает схему, вызов может упасть; тогда передают `useJsonSchemaResponseFormat: false`.
- Схема не гарантирует ответ: `TryGetResult` вернёт `false`, если JSON не разобрался в `T`, а `.Result` в этом случае бросает исключение.
- `Temperature = 0` нужна, чтобы сравнивать версии промпта по eval ([[LLM Fundamentals]]).

```csharp
using Microsoft.Extensions.AI;

public enum PhysicalDemand { Low, Medium, High }

public sealed record TripSearchIntent(
    string[]? WantedCountries = null,    // null = пользователь не упомянул, а не 0
    string[]? MaybeCountries = null,     // «maybe Spain»: в ранжирование, не в WHERE
    decimal? BudgetPerPerson = null, int? MinDays = null, int? MaxDays = null, int? TravelMonth = null,
    PhysicalDemand? MaxDemand = null, string[]? Interests = null, string[]? AvoidInterests = null,
    string[]? OtherPlaces = null)        // места, которые код сверит с каталогом
{
    public static TripSearchIntent Empty { get; } = new();
}

public sealed class QueryParser(IChatClient chat)
{
    public async Task<TripSearchIntent?> ParseAsync(string text, CancellationToken ct)
    {
        List<ChatMessage> messages =
            [new(ChatRole.System, "Extract tour search conditions. Use null if not mentioned."), new(ChatRole.User, text)];
        // Схема по типу TripSearchIntent уходит провайдеру как JSON schema
        ChatResponse<TripSearchIntent> response = await chat.GetResponseAsync<TripSearchIntent>(
            messages, new ChatOptions { Temperature = 0 }, cancellationToken: ct);
        // Модель может нарушить схему: false вместо исключения из .Result
        return response.TryGetResult(out var intent) ? intent : null;
    }
}
```

Главное правило: модель извлекает, код решает. Код сверяет страны с каталогом, проверяет диапазоны и строит запрос с параметрами. Решение «ответа нет» (страна не из каталога) тоже принимает код, а не модель.

```csharp
// Фрагмент метода поиска: chat, db, catalog, intent, userText, ct уже есть
// ❌ BAD: модель пишет SQL, код вклеивает его в запрос
var where = (await chat.GetResponseAsync($"Write a SQL WHERE clause for: {userText}", cancellationToken: ct)).Text;
var bad = await db.Trips.FromSqlRaw("SELECT * FROM tours WHERE " + where).ToListAsync(ct);
// ✅ GOOD: модель извлекает, код решает
IQueryable<Trip> query = db.Trips;
if (intent.WantedCountries is { Length: > 0 } wanted)
{
    var known = wanted.Intersect(catalog.Countries, StringComparer.OrdinalIgnoreCase).ToArray();
    if (known.Length == 0)
        return SearchResult.NotInCatalog(wanted); // ни одного места из каталога: честное «нет туров»
    query = query.Where(t => known.Contains(t.Country));
}
if (intent.BudgetPerPerson is decimal max and > 0)  // диапазон проверяет код, не схема
    query = query.Where(t => t.StartingPrice <= max); // EF Core передаёт max параметром
```

### Self-Query Pattern

Интервьюер скорее назовёт это self-query retrieval. В LangChain есть `SelfQueryRetriever` (сейчас в пакете `langchain_classic`): retriever, где LLM сама строит запросы к vector store. Идея та же, что у своего парсера, но схему, валидацию и тесты свой парсер держит у себя. Порядок:

1. `from_llm` получает описание содержимого документов (`document_contents`) и полей метаданных (`AttributeInfo`: `name`, `description`, `type`).
2. Query constructor превращает запрос в `StructuredQuery`: строку для поиска и выражение фильтра.
3. Translator переводит фильтр в синтаксис конкретного vector store, и тот выполняет поиск.

## Intent Classification and Routing

Пользователь пишет «need some adrenaline rush tours»: это поиск, вопрос или просто разговор?

`Intent classification` — определить тип запроса, чтобы выбрать обработчик: поиск с фильтрами, вопрос по конкретному туру, расплывчатое желание или запрос не по теме. Три способа, от дешёвого к дорогому:

- Правила (regex, ключевые слова): бесплатно и мгновенно, но ломаются на новой формулировке.
- Сигналы из того же вызова парсера: поле `intent` или выводы из пустых полей. Лишнего вызова нет.
- Отдельный классификатор (маленькая модель или ещё один вызов LLM): добавляет задержку и цену.

В проекте router — regex-код без модели: первое сообщение без «агентских» слов (compare, recommend, save) идёт в обычный поиск, всё с историей — агенту. Спорные случаи уходят агенту: ошибка в его сторону стоит денег, в сторону поиска — качества. Расплывчатые желания закрывает сигнал парсера: раньше «need some adrenaline rush tours» шёл обычным поиском и находил тихую сельскую глубинку, теперь первое сообщение без места и условий после поиска уходит агенту, и тот сам подбирает активные варианты. Устройство router и агента — в [[AI Agents and Tool Calling]].

Векторный поиск всегда что-то возвращает: на «how are you» он отдаст 10 ближайших туров. Поэтому «ответа нет» — явное решение кода. Ветки в проекте:

| Intent | Сигнал | Действие |
|---|---|---|
| Поиск с условиями | место или условия из каталога | гибридный поиск с фильтрами |
| Неизвестное место | страна или континент вне каталога (Peru, Antarctica) | «нет туров в X» |
| Условия без туров | фильтры не оставили ни одного тура | подсказки, какое условие ослабить |
| Расплывчатое желание | ни места, ни условий | поиск, затем агент |
| Пустой запрос или PII | проверка до вызова LLM | 400 |

## Ambiguity and Over-Filtering

Почему «2 weeks in Italy» нашёл один тур, и в нём нет ни Рима, ни Флоренции?

Условия бывают двух видов. Hard constraint — пользователь отбросит результат, который его нарушает: «under \$2000», «no trains». Это фильтр. Soft constraint — предпочтение: «relaxed», «maybe Spain». Оно поднимает туры в ранжировании, а не выкидывает остальные.

Первая версия парсера ошибалась почти только в активности: «relaxed tour» и «active tour» она превращала в фильтр по уровню, а в эталоне ограничения не было. Разбор ошибок дал общие правила:

| Фраза | Тип | Правило |
|---|---|---|
| «relaxed tour» | soft | в темы, не в фильтр активности |
| «easy pace only», «bad knee» | hard | предел нагрузки; при проблемах с подвижностью — не выше среднего уровня |
| «a week», «2 weeks», «about 10 days» | диапазон | 6–9 дней, 7N±2, N±2 |
| «maybe Spain or Portugal» | soft | `MaybeCountries`, не фильтрует |
| «Italy or Peru» (Peru нет в каталоге) | hard + предупреждение | поиск по известному месту; «места нет» — только если ни одно не из каталога |

Спросить или угадать? Уточняющий вопрос стоит пользователю лишнего хода. В строке поиска лучше угадать и показать, что поняли. В проекте над карточками стоит блок «как мы поняли запрос»: страна, интересы, месяц, длительность, бюджет, темп, исключения. Пользователь видит ошибку разбора и правит запрос.

## Query Rewriting, Multi-Query and HyDE

Когда пользователь пишет коротко или в диалоге «а подешевле?», что именно отправлять в поиск?

- `Rewriting` — переписать запрос в самостоятельный: «а подешевле?» → «Japan tours in April under \$1500». В Rewrite-Retrieve-Read это делает маленькая обучаемая модель до поиска.
- `Expansion` — дописать к запросу связанный текст. Query2doc генерирует LLM псевдодокументы и расширяет ими запрос.
- `Multi-query` — LLM пишет несколько переформулировок, поиск идёт по каждой. `MultiQueryRetriever` в LangChain по умолчанию просит 3 версии и возвращает уникальное объединение найденного, без слияния рангов. RAG-Fusion сливает списки через RRF (reciprocal rank fusion).

Цена: каждая техника — ещё один вызов LLM на критическом пути, а multi-query вдобавок умножает число поисков на N. Step-back prompting, Query2doc и RAG-Fusion подробно — в [[Query Rewriting and Expansion]].

### HyDE

`HyDE` (Hypothetical Document Embeddings) — искать не по вектору запроса, а по вектору выдуманного ответа. Статья «Precise Zero-Shot Dense Retrieval without Relevance Labels» (Gao, Ma, Lin, Callan, декабрь 2022) решает dense retrieval без размеченных пар «запрос — релевантный документ». Идея: сравнивать документ с документом, а не короткий запрос с длинным текстом. Механизм по шагам:

1. LLM по инструкции пишет гипотетический документ для запроса (в статье — InstructGPT). Документ выдуман и может содержать ложные детали.
2. Encoder (в статье — Contriever) превращает этот документ в вектор и этим отсекает ложные детали: в векторе остаётся общий смысл.
3. Вектор указывает на район в пространстве векторов корпуса, и поиск возвращает близкие реальные документы; пользователь видит только их.

Где HyDE вредит: выдуманный документ дописывает то, о чём пользователь не просил или что исключил. В проекте вектор «идеального тура» добавили отдельным списком в RRF. nDCG@10 на dev упал с 0.836 до 0.787, на test почти не изменился (0.815 → 0.810), а на «no cruises… coastal towns» пришли круизы. HyDE оставили в коде выключенным. Правило: включать по eval, а не по статье.

## Latency, Cost and Fallbacks

Что делает поиск, если LLM-парсер упал, вернул мусор или думает три секунды?

Парсер — лишний вызов LLM на пути каждого поиска. Замеры проекта на Claude Haiku 5.5: свежий запрос около 2 с (1.4–3.4 с, в основном вызов LLM), повтор из кэша 10–60 мс, около 2300 input и 230 output токенов. Разбор стоит ≈$0.0003–0.0004: $0.0004 — живой замер API, $0.0003 — среднее по прогонам eval. По прайсу Haiku 5.5 выходит около $0.00035.

Лестница отказов в проекте:

1. Таймаут вызова — 60 с.
2. HTTP 429 или 5xx — подождать и повторить. 429 приходил от LLM-шлюза: у нового аккаунта лимит 20 запросов в минуту на Sonnet.
3. Ответ не прошёл схему или валидацию кода — один повтор с текстом ошибки в промпте.
4. Снова неудача — поиск без фильтров с предупреждением пользователю. Это редкость, но бывает: в eval 0–1 сбой на 74 запроса.

Таймаут `HttpClient` приходит как `OperationCanceledException`, внутри которого на .NET 5+ лежит `TimeoutException`. По умолчанию `HttpClient.Timeout` — 100 с; при своём `CancellationTokenSource` срабатывает меньший из двух таймаутов. Фильтр `catch` поэтому отличает таймаут от отмены самим пользователем:

```csharp
// Фрагмент сервиса поиска: parser, text, warnings, logger, ct уже есть
TripSearchIntent? intent = null;
try
{
    intent = await parser.ParseAsync(text, ct); // null: ответ не прошёл схему и после повтора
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

Кэшируйте только удачные разборы: закэшированный сбой будет повторяться вечно. В проекте кэш хранит только удачные ответы и разделён по версиям промпта. Ключ кэша стоит строить из нормализованного запроса, версии промпта и модели ([[LLM in Production]]).

Модель выбирают по eval. Четыре модели на 40 запросах и 10 ловушках дали nDCG@10 0.74–0.76, почти потолок 0.766; прогон на Sonnet стоил $0.242 против $0.014 на Haiku, примерно в 17 раз дороже без выигрыша. Лимит вывода в первой версии был 400 токенов; почему такой лимит ломает JSON — в [[LLM Fundamentals]].

Защиты до вызова: PII-проверка (персональные данные вроде телефона или email; 400, запрос не уходит во внешнюю LLM), длина запроса до 500 символов, 30 запросов в минуту с одного адреса, потому что каждый запрос платный. Prompt injection через строку поиска — в [[LLM Security]].

## Evaluating the Parser

Как понять, что новая версия промпта парсера лучше старой, а не просто другая?

Парсер оценивают на двух уровнях против golden set — набора запросов с эталонной разметкой ([[LLM Evaluation]]):

- Точность по полям: совпали ли страны, бюджет, длительность с эталоном. У v1 из 40: countries 40, month 40, budget 40, duration 40, activity 37, exclude 39. Слабое поле видно сразу.
- Качество поиска: nDCG@10 с фильтрами парсера против потолка с идеальными фильтрами.

Отдельно нужны ловушки: запросы, правильный ответ на которые «у нас такого нет» (Antarctica, Peru, «three month tour»). Ловушка распознана, если названо место не из каталога или условия не оставили туров; сбой разбора — провал. V1 пропустил Antarctica, потому что это континент, а промпт требовал страны. Считайте и обратную ошибку, ложное «ответа нет» на нормальных запросах: у всех четырёх моделей 0 из 40.

Промпт нельзя подгонять под набор, на котором его меряют, иначе правки проходят 40 знакомых запросов и ломаются на живых. В проекте после разбора ошибок вручную написали проверочный набор (18 запросов и 6 ловушек) и не использовали его для правок v2. Отчёты хранятся по версиям промпта.

| Версия (Haiku) | Поля | nDCG@10 | Ловушки | Проверочный | Его ловушки |
|---|---|---|---|---|---|
| v1, первый прогон | 36/40 | 0.764 | 8/10, 1 сбой | — | — |
| v1, повтор с полем континентов | 36/40 | 0.764 | 9/10 | 16/18 | 6/6 |
| v2 | 38/40 | 0.765 | 10/10 | 18/18 | 6/6 |

Потолок с идеальными фильтрами на этом наборе 0.766, так что nDCG уже упёрся в него. Дальше выигрыш даст ранжирование ([[Reranking]]), а не разбор.

Senior-оговорки: 40 запросов и 10 ловушек сгенерировала та же модель по тем же условиям, поэтому разбор там легче, чем у живых пользователей. Проверочный набор маленький: разница в 1–2 запроса — шум.

## Pitfalls & Trade-offs

1. **LLM пишет фильтр или SQL.** Запрос «Japan'; DROP TABLE tours; --» или поле, которого нет в схеме, — и запрос к базе ломается или отдаёт лишнее. Типизированный intent и запрос, собранный кодом с параметрами, убирают оба риска.
2. **Предпочтения превращены в жёсткие фильтры.** «relaxed tour» становится фильтром по активности, «maybe Spain» — только Испанией, и выдача пустеет. Выигрыш: точность на явных пределах. Цена: потеря полноты на всём расплывчатом.
3. **Сбой парсера = сбой поиска.** Нет таймаута и fallback: шлюз лёг, и поиск лёг вместе с ним. Тот же класс ошибок — закэшированный сбой, который повторяется на каждом запросе.
4. **HyDE или expansion включены по умолчанию.** Выигрыш: полнота на коротких расплывчатых запросах. Цена: ещё один вызов и дрейф к выдуманному (круизы на «no cruises»).
5. **Лишний вызов LLM на каждом запросе.** Выигрыш: фильтры из свободного текста, потолок +0.177 nDCG@10 в проекте. Цена: около 2 с и деньги на свежий запрос плюс зависимость от провайдера. Смягчают кэшем, дешёвой моделью и пропуском вызова, где хватает правил.

## In Production

Учебный проект, поиск туров. Здесь общий набор запросов поделён на dev (на нём подбирают правила) и test (на нём проверяют итог), он больше набора из 40 запросов выше. После запуска парсера AI-поиск обгонял классический на test только на +12% при цели +15%, а на запросах «место + интерес» и «два желания» проигрывал простому гибриду.

Разбор худших запросов только на dev нашёл четыре причины, все про слишком жёсткие фильтры. «2 weeks in Italy» стал ровно 14 днями, и остался один тур без Рима и Флоренции. «maybe Spain or Portugal» стал жёстким фильтром. «bad knee, not much walking» оставил только самый лёгкий уровень активности. Смесь страны из каталога и страны вне каталога давала ответ «нет в каталоге».

Исправление — общие правила в промпте v3, а не правки под конкретные запросы:

```csharp
// ❌ BAD (промпт v2) на «about 2 weeks, maybe Spain or Portugal»: точный срок и жёсткий фильтр
var v2 = new TripSearchIntent(WantedCountries: ["Spain", "Portugal"], MinDays: 14, MaxDays: 14);

// ✅ GOOD (промпт v3): срок диапазоном 7N±2, нерешительные места не фильтруют
var v3 = new TripSearchIntent(MaybeCountries: ["Spain", "Portugal"], MinDays: 12, MaxDays: 16);
// MaybeCountries не попадает в Where: такие туры только поднимаются в ранжировании
```

Результат, честно (MRR — средний обратный ранг первого релевантного результата):

| Промпт | nDCG@10 dev | test | все | «ответа нет» на ловушках | MRR |
|---|---|---|---|---|---|
| v2 | 0.770 | 0.754 | 0.761 | 0.75 | 0.872 |
| v3 | 0.777 | 0.745 | 0.760 | 0.875 | 0.888 |

Старые наборы не просели: 38/40 по полям, ловушки 10/10, проверочный 18/18. nDCG почти не сдвинулся, потому что у большинства запросов фильтров нет. На test AI-поиск стал +11% к классике, цель так и не достигнута; разрыв dev/test в основном шум выборки из 45 запросов.

Урок: выигрыш был в честном «ответа нет» и в меньшем числе пустых выдач, а не в главной метрике. Правила подбирали на dev, итог смотрели на test, иначе +0.007 на dev выглядело бы победой.

## Questions

> [!qard]- Зачем LLM-разбор запроса, если есть векторный поиск?
> Вектор ловит тему, но плохо держит жёсткие условия: бюджет, даты, длительность и отрицание («no cruises»). Парсер вынимает условия в фильтры, а смысловую часть оставляет поиску.
> Сначала меряют потолок: поиск с идеальными фильтрами из эталона. В учебном проекте 0.589 → 0.766 nDCG@10; если разрыв маленький, лишний вызов LLM не окупится.

> [!qard]- Как безопасно превратить запрос пользователя в фильтры БД? Что такое self-query retrieval?
> Модель извлекает, код решает. LLM возвращает типизированный intent по JSON-схеме (nullable-поля, enum, диапазоны), код сверяет значения с каталогом, проверяет диапазоны и строит запрос с параметрами. SQL модель не пишет.
> Self-query retrieval — тот же приём в LangChain: LLM по описанию полей метаданных строит строку запроса и фильтр, translator переводит фильтр в синтаксис vector store. Свой парсер дороже написать, но схема, валидация и тесты под вашим контролем.

> [!qard]- Что такое HyDE, когда он помогает и когда вредит?
> HyDE (Gao et al., 2022): LLM пишет гипотетический документ-ответ, и поиск идёт по его вектору. Сравнивается документ с документом, разметка не нужна; ложные детали отсекает encoder, пользователь видит только реальные документы.
> Вредит, когда выдумка добавляет то, что пользователь исключил: в учебном проекте HyDE притянул круизы на «no cruises» и снизил nDCG@10 на dev с 0.836 до 0.787. Плюс лишний вызов LLM, поэтому включают только по eval.

> [!qard]- Чем query rewriting, expansion и multi-query отличаются и сколько они стоят?
> Rewriting делает запрос самостоятельным («а подешевле?» → полный запрос с контекстом диалога). Expansion дописывает связанный текст или псевдодокумент (Query2doc). Multi-query генерирует несколько переформулировок и ищет по каждой; `MultiQueryRetriever` в LangChain объединяет результаты без учёта рангов, RAG-Fusion сливает их через RRF.
> Каждая техника — лишний вызов LLM на критическом пути, multi-query ещё и умножает число поисков на N. Окупаются на коротких и диалоговых запросах, если это видно в eval.

> [!qard]- Что делать, если парсер упал, тормозит или запрос неоднозначный?
> Поиск деградирует, а не падает: таймаут, повтор при 429/5xx, один повтор с текстом ошибки валидации, затем поиск без фильтров с предупреждением. Кэшируют только удачные разборы.
> Неоднозначность решают правилами: приблизительный срок — диапазон, «maybe X» — мягкое предпочтение, описательные слова — темы. Уточняющий вопрос стоит хода, поэтому в строке поиска обычно угадывают и показывают разбор, чтобы пользователь его поправил.

> [!qard]- Как оценить качество парсера запросов и не переобучить промпт?
> Два уровня: точность по полям против эталона и nDCG@10 поиска с фильтрами парсера против потолка с идеальными фильтрами. Плюс ловушки, где правильный ответ «такого нет», и подсчёт ложных «ответа нет».
> Промпт правят на одном наборе, а проверяют на отдельном, написанном после разбора ошибок и не участвующем в правках. Оговорки: запросы, сгенерированные той же моделью, легче живых, а на маленьком наборе разница в 1–2 запроса — шум.

## Related

- [[Query Rewriting and Expansion]] — conversational rewrite, step-back, Query2doc, RAG-Fusion, варианты HyDE.
- [[Prompt Engineering and Structured Output]] — JSON schema, strict mode, валидация и retry, версии промпта.
- [[Hybrid Search]] — фильтры в SQL, RRF, пустая выдача и ослабление условий.
- [[Embeddings and Vector Search]] — что такое embedding, pgvector, фильтры в ANN.
- [[Reranking]] — следующий шаг после поиска.
- [[AI Agents and Tool Calling]] — router без LLM и агент для расплывчатых желаний.
- [[LLM in Production]] — кэши, бюджеты, деградация.
- [[LLM Evaluation]] — nDCG, MRR, golden sets.
- [[LLM Security]] — PII до внешнего вызова, prompt injection в запросе.
- [[Recommender Systems]] — тот же разбор, применённый к «мечтам».
- [[LLM Fundamentals]] — temperature, лимит вывода, формула стоимости.

## References

- Microsoft Learn — ChatClientStructuredOutputExtensions.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatclientstructuredoutputextensions.getresponseasync
- Microsoft Learn — ChatResponse<T>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1
- Microsoft Learn — ChatResponse<T>.Result: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1.result
- Microsoft Learn — Structured output quickstart: https://learn.microsoft.com/en-us/dotnet/ai/quickstarts/structured-output
- Microsoft Learn — HttpClient.SendAsync: https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.sendasync
- Microsoft Learn — HttpClient.Timeout: https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.timeout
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
