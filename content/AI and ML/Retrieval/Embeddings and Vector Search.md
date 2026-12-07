---
publish: true
title: Embeddings and Vector Search
created: 2026-12-07
modified: 2026-12-07T14:44:31.517Z
published: 2026-12-07T14:44:31.517Z
tags:
  - embeddings
  - vector-search
  - pgvector
  - ai-engineering
summary: "Embeddings, метрики сходства, модели, pgvector, индексы HNSW и IVFFlat, фильтры с ANN и chunking: как устроен поиск по смыслу и где он молча теряет результаты."
status: done
---

> [!summary]
> Embedding-модель превращает текст в вектор чисел, и тексты с близким смыслом получают близкие векторы. Поиск по смыслу — это поиск ближайших векторов: точный перебор или приблизительный индекс (HNSW, IVFFlat) в pgvector.
> Senior должен понимать, где такой поиск ломается молча: векторы от разных моделей, индекс не под тот оператор, фильтр после индекса, неудачный chunking.

## Embeddings

Почему запрос «тур к морю с детьми» находит тур, в описании которого нет слова «море»?

`Embedding` — вектор, то есть список чисел с плавающей точкой. Его строит embedding-модель из текста. Тексты с близким смыслом получают близкие векторы, поэтому «пляжный отдых для семьи» оказывается рядом с «морем с детьми», хотя общих слов нет. Поиск ближайших векторов к вектору запроса называют `semantic search`.

Embedding-модель — отдельный тип модели: на вход текст, на выход вектор фиксированной длины. Эту длину называют `dimension`, у bge-m3 это 1024 числа. Лимит входа модели считается в токенах (см. [[LLM Fundamentals]], [[Tokenization]]). По отдельности числа вектора ничего не значат, смысл есть только в расстояниях между векторами.

Главное правило: векторы сравнимы только внутри одной модели. Вендор embedding-моделей Voyage AI пишет, что embeddings разных моделей несравнимы даже при одинаковой размерности, и смена модели требует пересчитать векторы всего корпуса.

Embedding-поиск — это `bi-encoder`: запрос и документ кодируются отдельно. Векторы документов считают заранее, при поиске кодируется только запрос, поэтому поиск быстрый. Точнее, но дороже работает cross-encoder, который читает запрос и документ вместе (см. [[Reranking]]).

Учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). В нём один вектор на тур из названия, подзаголовка, стран, городов, highlights и описания. Запрос пользователя кодируется той же моделью в момент поиска.

В Microsoft.Extensions.AI модель скрыта за `IEmbeddingGenerator<TInput, TEmbedding>`. Расширение `GenerateVectorAsync` из Microsoft.Extensions.AI.Abstractions кодирует один текст и возвращает `ReadOnlyMemory<float>`. Если генератор вернул не ровно один embedding, оно бросает `InvalidOperationException`.

```csharp
// Тело метода индексации: generator — IEmbeddingGenerator<string, Embedding<float>> из DI.
string text = string.Join("\n",
    tour.Name, tour.Tagline, string.Join(", ", tour.Countries),
    string.Join(", ", tour.Cities), string.Join("; ", tour.Highlights), tour.Description);

// 1024 числа от bge-m3; запрос пользователя кодируется этой же моделью
ReadOnlyMemory<float> vector = await generator.GenerateVectorAsync(text, cancellationToken: ct);
```

## Similarity Metrics

Cosine, dot product или L2 — что выбрать, и почему на одних и тех же векторах они часто дают один порядок?

- `Cosine similarity` — косинус угла между векторами. Учитывает только направление, длина не важна.
- `Dot product` (inner product) — сумма попарных произведений чисел. Зависит и от угла, и от длины.
- `L2` (Euclidean distance) — расстояние по прямой между двумя точками.

`Normalization` — привести вектор к длине 1. Для таких векторов dot product равен cosine similarity. А квадрат L2-расстояния равен 2 − 2·cos, то есть L2 растёт ровно тогда, когда cosine падает. Поэтому на нормализованных векторах все три метрики дают один порядок результатов.

OpenAI пишет, что выбор функции расстояния обычно мало что меняет. Их embeddings нормализованы к длине 1, поэтому cosine similarity можно посчитать чуть быстрее через dot product, а cosine и Euclidean distance дают одинаковый порядок. Рекомендует OpenAI cosine similarity.

Для другой модели смотрите model card: нормализует ли она векторы и какую метрику советует. Если не уверены, берите cosine: он не зависит от длины. Метрика в запросе и в индексе должна быть одной и той же; в pgvector это пара «оператор — opclass» (operator class: какой метрикой индекс упорядочивает векторы):

| Метрика | Что меряет | Оператор | Opclass индекса | Когда |
|---|---|---|---|---|
| L2 distance | расстояние между точками | `<->` | `vector_l2_ops` | model card советует L2 |
| Inner product | угол и длину | `<#>` | `vector_ip_ops` | векторы нормализованы |
| Cosine distance | только угол | `<=>` | `vector_cosine_ops` | нормализация не гарантирована |

Senior-деталь: `<#>` возвращает **отрицательный** inner product, потому что Postgres умеет индексные сканы по операторам только по возрастанию. А `<=>` — cosine **distance**, не similarity. Similarity для ответа API считают как `1 - (embedding <=> $1)`.

## Embedding Models

Каталог на английском, а пользователь пишет по-русски. Найдёт ли поиск нужный тур, и какую модель брать?

| Модель | Dims по умолчанию | Max input | Что важно |
|---|---|---|---|
| `text-embedding-3-small` | 1536 | 8192 tokens | параметр `dimensions` |
| `text-embedding-3-large` | 3072 | 8192 tokens | параметр `dimensions` |
| `bge-m3` | 1024 | 8192 tokens | 100+ языков; dense, sparse и multi-vector retrieval |

Лимит 8192 у моделей OpenAI — по документации OpenAI; Azure для своего deployment `text-embedding-3-small` пишет 8,191. Данные на 2026-12.

Multilingual-модель кладёт запрос на одном языке рядом с документом на другом (`cross-lingual retrieval`). Насколько хорошо, проверяйте eval-ом на запросах на языке ваших пользователей. Не каждая embedding-модель multilingual, это смотрят в model card.

`Matryoshka Representation Learning` (MRL) — обучение, при котором вектор хранит информацию на разной «детализации», и его короткий префикс остаётся рабочим вектором. OpenAI пишет, что модели `text-embedding-3` обучены техникой, позволяющей укорачивать вектор (отрезать числа с конца), и ссылается на MRL. По словам самой OpenAI, `text-embedding-3-large`, укороченный до 256, на MTEB обходит полный 1536-мерный `text-embedding-ada-002`.

Правила укорачивания:

1. Параметр `dimensions` поддерживают `text-embedding-3` и более новые модели. OpenAI советует его, а не ручную обрезку; после ручной обрезки вектор нужно нормализовать заново.
2. Для других моделей проверяйте model card. У bge-m3 там про укорачивание и нормализацию ничего не сказано. OpenRouter описывает `dimensions` как размер выходного вектора «там, где модель это поддерживает».

В Microsoft.Extensions.AI размер задаёт `EmbeddingGenerationOptions.Dimensions` (`int?`). Меньшая размерность экономит память и ускоряет индекс, а платите вы частью качества. Сколько именно, покажет только eval.

Как выбирать модель. MTEB (Massive Text Embedding Benchmark) покрывает 8 типов задач, 58 датасетов и 112 языков, и ни один метод не лидирует во всех задачах. Поэтому leaderboard — точка старта, а решает свой eval на своих запросах (см. [[LLM Evaluation]]). Учебный проект сравнил модели на 40 запросах по nDCG@10 (от 0 до 1: насколько высоко нужные туры стоят в топ-10): bge-m3 0.573, `text-embedding-3-small` 0.535, `text-embedding-3-large` 0.576, разброс в пределах шума. Выбрали bge-m3: самая дешёвая, чаще других ставит первый нужный тур выше всех (MRR), позже её можно запускать локально.

## Storing Vectors in PostgreSQL

У вас уже есть PostgreSQL. Нужна ли отдельная vector database, чтобы искать по embeddings?

`pgvector` — расширение PostgreSQL: тип `vector(n)`, операторы расстояния и индексы. Векторы лежат рядом с данными тура, в той же транзакции и с теми же `WHERE` и `JOIN`. Здесь и дальше факты проверены по pgvector 0.8.7 (2026-10-01).

Типы: `vector` и `halfvec` (half precision) хранят до 16,000 измерений, `sparsevec` — до 16,000 ненулевых элементов. Индекс ограничен строже: `vector` до 2,000 измерений, `halfvec` до 4,000, `sparsevec` до 1,000 ненулевых (только HNSW), `bit` до 64,000. Поэтому 3072-мерный вектор `text-embedding-3-large` в типе `vector` не проиндексировать; варианты — `halfvec` или меньший `dimensions`.

Без индекса pgvector делает `exact search`: сравнивает запрос со всеми строками и даёт идеальный recall: находит все настоящие ближайшие векторы. Время растёт линейно с числом строк, ускорить перебор можно параллельными воркерами (`max_parallel_workers_per_gather`). Для 67 туров индекс не нужен: в учебном проекте основной поиск по одному вектору на тур — точный перебор в памяти сервиса, а pgvector без индекса сделал бы то же самое.

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE tours (
    id        bigint PRIMARY KEY,
    title     text NOT NULL,
    country   text NOT NULL,
    embedding vector(1024) NOT NULL,  -- размерность bge-m3
    embedding_model text NOT NULL       -- какая модель посчитала вектор
);
-- без индекса: exact search, recall 100%
SELECT id, title, 1 - (embedding <=> $1) AS similarity
FROM tours ORDER BY embedding <=> $1 LIMIT 10;
```

В .NET нужен NuGet-пакет `Pgvector` для Npgsql: `UseVector()` регистрирует тип, класс `Pgvector.Vector` передаётся параметром. Конструктор `Vector` принимает `ReadOnlyMemory<float>`, поэтому результат `GenerateVectorAsync` передаётся напрямую. Для EF Core есть `Pgvector.EntityFrameworkCore`, где в LINQ транслируется `CosineDistance`.

```csharp
// Один раз при старте (singleton в DI): data source держит пул соединений.
var dataSourceBuilder = new NpgsqlDataSourceBuilder(connectionString);
dataSourceBuilder.UseVector(); // без этого Npgsql не знает тип vector
NpgsqlDataSource dataSource = dataSourceBuilder.Build();

// В методе поиска: queryVector и ct приходят снаружи.
await using NpgsqlCommand cmd = dataSource.CreateCommand(
    "SELECT id, title FROM tours ORDER BY embedding <=> $1 LIMIT 10");
cmd.Parameters.AddWithValue(new Vector(queryVector));
await using NpgsqlDataReader reader = await cmd.ExecuteReaderAsync(ct);
```

pgvector против отдельной vector database. pgvector — одна база, транзакции, фильтры и JOIN на SQL. Отдельная vector DB даёт масштаб за пределами одной машины, но это вторая система, и данные между базами нужно синхронизировать. Учебный проект выбрал Postgres: каталог маленький, одна база проще, фильтры, full-text и векторный поиск живут вместе.

## ANN Indexes: HNSW and IVFFlat

Каталог вырос до миллиона строк, поиск стал медленным. Добавили индекс — стало быстро, но иногда пропадает лучший результат. Почему?

`ANN` (approximate nearest neighbor) — индекс, который находит **почти** ближайших соседей и жертвует точностью ради скорости. `Recall` здесь — доля настоящих top-k из exact search, которые вернул индекс. Recall как метрику качества поиска разбирает [[LLM Evaluation]].

`HNSW` (Hierarchical Navigable Small World) — многослойный граф близости. Аналогия: карта с трассами наверху и улицами внизу. Поиск начинается с верхнего слоя и спускается слой за слоем, двигаясь к ближайшим соседям запроса.

Параметры HNSW в pgvector:

- `m` — максимум связей на узел в слое, по умолчанию 16.
- `ef_construction` — размер списка кандидатов при построении графа, по умолчанию 64.
- `hnsw.ef_search` — размер списка кандидатов при поиске, по умолчанию 40.

Больше значения — выше recall, но медленнее поиск или построение. Результаты HNSW ограничены размером списка `hnsw.ef_search`.

`IVFFlat` делит векторы на `lists` кластеров, и запрос смотрит только `ivfflat.probes` ближайших из них, по умолчанию 1 в 0.8.x. Стартовые значения из README: `lists` = rows / 1000 до 1M строк и sqrt(rows) выше, `probes` = sqrt(lists). В готовящейся pgvector 1.0 `probes` по умолчанию станет sqrt(lists).

HNSW против IVFFlat, по README: у HNSW лучше speed-recall trade-off, но он строится медленнее и ест больше памяти. HNSW можно строить на пустой таблице. IVFFlat строят после загрузки данных: центры кластеров считаются по уже лежащим векторам, и на пустой таблице они бесполезны. Устройство графа, память при построении и quantization — в [[pgvector Indexes]].

Индекс работает только для запроса с `ORDER BY` и `LIMIT`, где `ORDER BY` — сам оператор расстояния по возрастанию, а не выражение. `ORDER BY 1 - (embedding <=> $1) DESC` индекс не использует. Оператор должен совпадать с opclass: на каждую метрику нужен свой индекс.

```sql
-- ❌ BAD: индекс под L2, а запросы идут с <=> — индекс не используется, seq scan
CREATE INDEX ON tours USING hnsw (embedding vector_l2_ops);

-- ✅ GOOD: opclass = оператор в ORDER BY
CREATE INDEX ON tours USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
```

В учебном проекте HNSW-индекс (`vector_cosine_ops`, параметры по умолчанию) есть только у chunks маршрутов. На 999 строках Postgres выбрал точный перебор, потому что так быстрее; индекс использовался, только когда перебор запретили. Planner прав: на тысяче строк индекс не нужен.

## Filtering with ANN

Запрос с `WHERE country = 'Portugal'` и `LIMIT 10` вернул три тура, хотя португальских туров двадцать. Что сломалось?

С приблизительным индексом фильтр применяется **после** скана индекса. По шагам:

1. HNSW-индекс отдаёт кандидатов из списка размером `hnsw.ef_search` (40 по умолчанию), ближайших по всему каталогу.
2. `WHERE country = 'Portugal'` отбрасывает кандидатов не из Португалии.
3. Если португальских среди 40 мало, строк меньше `LIMIT`. Пример из README: при условии на 10% строк остаётся в среднем 4 строки.

С pgvector 0.8.0 (2024-10-30) есть `iterative index scans`: индекс сканирует дальше, пока не наберёт достаточно строк или не упрётся в `hnsw.max_scan_tuples` (20,000 по умолчанию) или `ivfflat.max_probes`.

- `hnsw.iterative_scan`: `off`, `strict_order`, `relaxed_order`. В 0.8.x по умолчанию `off`, в готовящейся 1.0 для HNSW станет `strict_order`. `ivfflat.iterative_scan` знает только `off` и `relaxed_order`.
- `strict_order` держит точный порядок по расстоянию. `relaxed_order` допускает лёгкое нарушение порядка, зато даёт лучший recall.

`SET LOCAL` внутри транзакции включает настройку для одного запроса.

```sql
BEGIN;
-- индекс сканирует дальше, пока после WHERE не наберётся 10 строк (pgvector 0.8+)
SET LOCAL hnsw.iterative_scan = relaxed_order;
SELECT id, title FROM tours
WHERE country = 'Portugal'
ORDER BY embedding <=> $1 LIMIT 10;
COMMIT;
```

Другие способы из README: обычный индекс (например, B-tree) на колонку фильтра, partial index при немногих значениях фильтра, partitioning при многих. Какие фильтры делать жёсткими и что показывать при нуле результатов — стратегия, она в [[Hybrid Search]].

Trade-off iterative scan: вы получаете полный результат, но платите непредсказуемой латентностью на редких фильтрах, пока скан не упрётся в `max_scan_tuples`.

Учебный проект в поиске по chunks поднимает `hnsw.ef_search` до числа нужных кандидатов: иначе HNSW отдал бы не больше 40 строк и часть туров потерялась бы. Это решение проекта; README его как способ фильтрации не называет.

## Chunking

Описание тура — десять дней маршрута. Один вектор на тур или по вектору на каждый день?

`Chunk` — кусок документа, который кодируется в свой вектор и хранит ссылку на родительский документ. Гайд Azure AI Search называет две причины резать:

1. Документ не влезает в лимит входа модели. Только в этом случае chunking обязателен.
2. Один вектор плохо представляет текст на много тем, например вики-страницу с разными подтемами.

Способы резать, по тому же гайду (semantic и late chunking — в [[Chunking Strategies]]):

- `fixed-size` — куски одинаковой длины в токенах, с небольшим overlap;
- по содержимому — по концам предложений, абзацам, заголовкам Markdown или HTML (для тура — по дням маршрута);
- комбинации, например добавить название документа к chunks из его середины, чтобы они не теряли контекст.

`Overlap` — соседние chunks делят общий текст на границе, чтобы мысль не разрезалась пополам. Стартовые значения у вендоров разные. Azure даёт 10–15% в таблице техник и 512 токенов с overlap 25% (128 токенов) в разделе про overlap. OpenAI file search по умолчанию режет на 800 токенов с overlap 400.

Overlap стоит лишних chunks: в примере Azure одна книга при 1000 символах на кусок дала 172 chunks без overlap и 216 с overlap 200.

После поиска один тур может прийти несколькими chunks. Их группируют по родителю, и тур получает расстояние своего лучшего chunk; так делает и учебный проект. Политика дедупликации выдачи — в [[Hybrid Search]].

Trade-off размера: маленькие chunks точнее попадают в деталь, но несут меньше контекста. Большие несут больше контекста, но их вектор «размыт» между темами. Учебный проект проверил это на 82 запросах: chunks (обзор, highlights, каждый день) дали nDCG@10 0.603 против 0.712 у одного вектора на тур. На размытых запросах разрыв больше (0.503 против 0.690): один «похожий» день вытягивал не тот тур. На запросах про детали маршрута все методы уже давали 0.92–0.98. Решение: один вектор на тур, chunks выключены по умолчанию.

## Pitfalls & Trade-offs

1. **Сравнивать векторы разных моделей.** Сменили модель для запросов, а документы остались со старыми векторами. При одинаковой размерности SQL не падает, а качество выдачи заметно падает. Храните имя модели рядом с вектором; смена модели означает пересчёт всего корпуса.
2. **Opclass не совпадает с оператором.** HNSW построен на `vector_l2_ops`, а запросы идут с `<=>` или с `ORDER BY 1 - (embedding <=> $1) DESC`. Индекс молча не используется, латентность растёт вместе с таблицей. Проверяйте план через `EXPLAIN`.
3. **Фильтр после ANN.** `WHERE` вместе с HNSW возвращает меньше строк, чем `LIMIT`. Включайте iterative scan или делайте partial index.
4. **Текст режут по символам перед embedding.** Хвост описания тихо не попадает в вектор или вход превышает лимит модели. Считайте и режьте в токенах (см. [[Tokenization]]).
5. **Exact против ANN.** Exact search даёт recall 100%, но время растёт линейно с числом строк. ANN быстр на миллионах строк, но recall ниже 100%, и `ef_search` или `probes` подбирают замером recall против exact search.
6. **Размерность и размер chunks.** Меньше dims дешевле, мельче chunks точнее попадают в деталь, но вы платите качеством или дублями. Решает eval, а не интуиция: в учебном проекте chunks по дням ухудшили поиск.

## In Production

Типичный сценарий: команда меняет embedding-модель в конфиге, а векторы в базе оставляет старые. Учебный проект от этого защищён: рядом с каждым chunk-вектором лежит имя модели, и поиск берёт только векторы текущей модели.

Если размерности разные (1536 против 1024), каждый запрос падает с ошибкой pgvector вида `different vector dimensions 1024 and 1536`. Это громкий и безопасный вариант.

Если размерности совпадают, ошибок нет. Запрос кодирует новая модель, документы закодированы старой, и качество выдачи падает. Симптом: recall@k и nDCG на golden set (golden set — фиксированный набор запросов с известными правильными ответами) проседают при нуле ошибок в логах (см. [[LLM Evaluation]]). Защита: колонка с именем модели рядом с вектором и проверка при старте сервиса.

```csharp
// ❌ BAD: запрос кодирует модель из конфига, а векторы в таблице от старой — ошибок нет, выдача шум
// ✅ GOOD: при старте сверяем модель из конфига с моделью векторов в базе
await using NpgsqlCommand check = dataSource.CreateCommand(
    "SELECT count(*) FROM tours WHERE embedding_model <> $1");
check.Parameters.AddWithValue(embeddingOptions.ModelId);
long stale = (long)(await check.ExecuteScalarAsync(ct))!;
if (stale > 0)
    throw new InvalidOperationException(
        $"{stale} tours were embedded by another model; re-embed before using {embeddingOptions.ModelId}.");
```

Сама миграция, в порядке из гайда Voyage AI:

1. Пересчитать векторы всего корпуса новой моделью в новое поле.
2. Построить на этом поле новый индекс под новую размерность и дождаться, пока он готов.
3. Переключить модель во всех вызовах, включая кодирование запросов, проверить выдачу, потом удалить старые поле и индекс.

В pgvector новое поле нужно ещё и потому, что индекс строится только по строкам одной размерности. В учебном проекте пересборка chunks — полная замена под выбранную модель.

## Questions

> [!qard]- Что такое embedding и почему поиск по embeddings находит тексты без общих слов с запросом?
> Embedding — вектор чисел фиксированной длины, который embedding-модель строит из текста; тексты с близким смыслом получают близкие векторы.
> Поиск — это ближайшие векторы к вектору запроса. Запрос и документы кодирует одна и та же модель: векторы разных моделей несравнимы.
> Цена: bi-encoder грубее cross-encoder, а жёсткие условия (бюджет, даты) вектор не применяет, для них нужны фильтры.

> [!qard]- Cosine, dot product и L2: в чём разница и когда они дают одинаковый порядок?
> Cosine меряет только угол, dot product — угол и длину, L2 — расстояние между точками.
> Для векторов длины 1 dot product равен cosine, а L2² = 2 − 2·cos, поэтому порядок одинаковый. OpenAI нормализует свои embeddings и рекомендует cosine.
> В pgvector `<=>` — cosine distance (similarity = 1 − distance), `<#>` — отрицательный inner product. Оператор в запросе обязан совпадать с opclass индекса.

> [!qard]- Как работает HNSW и какими параметрами вы управляете балансом recall и скорости? Чем он отличается от IVFFlat?
> HNSW — многослойный граф: поиск начинается с верхнего слоя и спускается вниз, двигаясь к соседям запроса. Параметры: `m` (16), `ef_construction` (64), `hnsw.ef_search` (40); больше — выше recall, медленнее.
> IVFFlat делит векторы на `lists` кластеров и смотрит `probes` из них: строится быстрее и легче по памяти, но хуже по speed-recall, и строить его нужно после загрузки данных: кластеры считаются по уже лежащим векторам.
> На тысячах строк индекс не нужен: exact search даёт recall 100%, и Postgres сам выбирает перебор.

> [!qard]- Почему vector search с `WHERE`-фильтром может вернуть меньше результатов, чем `LIMIT`, и как это исправить в pgvector?
> С ANN-индексом фильтр применяется после скана: HNSW отдаёт кандидатов из списка `ef_search` (40), и `WHERE` выкидывает лишних. При условии на 10% строк остаётся в среднем 4.
> С pgvector 0.8.0 есть iterative index scans (`strict_order` / `relaxed_order`), в 0.8.x по умолчанию выключены; ещё варианты — индекс на колонку фильтра, partial index, partitioning.
> Цена iterative scan — непредсказуемая латентность на редких фильтрах, скан ограничен `hnsw.max_scan_tuples` (20,000).

> [!qard]- Как резать длинные документы на chunks и зачем overlap? Когда chunking вредит?
> Chunking обязателен, когда документ длиннее лимита модели, и полезен, когда документ про много тем. Режут фиксированными кусками в токенах или по структуре: абзацы, заголовки, дни маршрута.
> Overlap не даёт разрезать мысль на границе, но добавляет chunks и дубли; после поиска chunks группируют по документу.
> Вредит, когда один похожий кусок вытягивает не тот документ: в учебном проекте chunks по дням дали nDCG@10 0.603 против 0.712 у одного вектора на тур.

> [!qard]- Вы меняете embedding-модель в проде. Что нужно сделать и что сломается, если просто поменять конфиг?
> При другой размерности запросы упадут с `different vector dimensions`. При той же размерности ошибок не будет, но качество выдачи заметно упадёт.
> Правильно: пересчитать весь корпус в новое поле, построить новый индекс, переключить модель для запросов, проверить на golden set, удалить старое.
> Страховка: хранить имя модели рядом с векторами и сверять его при старте.

## Related

- [[Embedding Models]] — выбор модели, dense/sparse/multi-vector, Matryoshka подробно.
- [[pgvector Indexes]] — HNSW и IVFFlat вглубь, quantization, `EXPLAIN`.
- [[Chunking Strategies]] — semantic и late chunking, parent-child retrieval.
- [[LLM Fundamentals]] — токены и лимиты.
- [[Tokenization]] — как считать и резать текст в токенах.
- [[Hybrid Search]] — full-text, RRF, жёсткие фильтры, ноль результатов.
- [[Query Understanding]] — как превратить запрос в фильтры.
- [[Reranking]] — cross-encoder поверх найденных кандидатов.
- [[RAG and Grounding]] — что делать с найденными chunks.
- [[LLM Evaluation]] — recall@k, nDCG, golden sets.
- [[Recommender Systems]] — content-based похожесть на тех же векторах.
- [[LLM in Production]] — кэш embeddings.

## References

- OpenAI — Vector embeddings guide: https://developers.openai.com/api/docs/guides/embeddings
- OpenAI — Embeddings API reference: https://developers.openai.com/api/reference/resources/embeddings/methods/create
- OpenAI — New embedding models and API updates (Jan 2024): https://openai.com/index/new-embedding-models-and-api-updates/
- OpenAI — File search / retrieval guide: https://developers.openai.com/api/docs/guides/retrieval
- Kusupati et al., 2022 — Matryoshka Representation Learning: https://arxiv.org/abs/2205.13147
- Muennighoff et al., 2022 — MTEB: Massive Text Embedding Benchmark: https://arxiv.org/abs/2210.07316
- Malkov & Yashunin, 2016 — Efficient and robust approximate nearest neighbor search using HNSW graphs: https://arxiv.org/abs/1603.09320
- BAAI — bge-m3 model card: https://huggingface.co/BAAI/bge-m3
- OpenRouter — bge-m3: https://openrouter.ai/baai/bge-m3
- OpenRouter — Embeddings API: https://openrouter.ai/docs/api-reference/embeddings
- pgvector README: https://github.com/pgvector/pgvector
- pgvector CHANGELOG: https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md
- pgvector-dotnet README: https://github.com/pgvector/pgvector-dotnet/blob/master/README.md
- Microsoft Learn — IEmbeddingGenerator: https://learn.microsoft.com/en-us/dotnet/ai/iembeddinggenerator
- Microsoft Learn — GenerateVectorAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embeddinggeneratorextensions.generatevectorasync
- Microsoft Learn — EmbeddingGenerationOptions.Dimensions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embeddinggenerationoptions.dimensions
- Microsoft Learn — Chunk large documents for vector search (Azure AI Search): https://learn.microsoft.com/en-us/azure/search/vector-search-how-to-chunk-documents
- MongoDB / Voyage AI — Migrate to a new embedding model: https://www.mongodb.com/docs/voyageai/tutorials/migrate-embedding-model/
