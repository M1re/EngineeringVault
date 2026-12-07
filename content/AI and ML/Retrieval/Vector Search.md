---
publish: true
title: Vector Search
created: 2026-12-07
modified: 2026-12-07T19:43:23.257Z
published: 2026-12-07T19:43:23.257Z
tags:
  - embeddings
  - vector-search
  - pgvector
  - ai-engineering
summary: "Embeddings, метрики сходства, модели, pgvector и отдельные vector databases, индексы HNSW и IVFFlat, фильтры с ANN и chunking: как устроен поиск по смыслу и где он молча теряет результаты."
status: done
order: 2
---

> [!summary]
> Embedding-модель превращает текст в вектор чисел, и тексты с близким смыслом получают близкие векторы. Поиск по смыслу — это поиск ближайших векторов: точный перебор или приблизительный индекс (HNSW, IVFFlat) в pgvector.
> Важно знать, где такой поиск ломается молча: векторы от разных моделей, индекс не под тот оператор, фильтр после индекса, неудачный chunking.

## Embeddings

Почему запрос «тур к морю с детьми» находит тур, в описании которого нет слова «море»?

`Embedding` — вектор, список чисел с плавающей точкой. Его строит embedding-модель из текста. Тексты с близким смыслом получают близкие векторы, поэтому «пляжный отдых для семьи» оказывается рядом с «морем с детьми». Поиск ближайших векторов к вектору запроса называют `semantic search`.

Длину вектора называют `dimension`, у bge-m3 это 1024 числа. По отдельности числа ничего не значат: смысл есть только в расстояниях между векторами.

Главное правило: векторы сравнимы только внутри одной модели. Даже при одинаковой размерности embeddings разных моделей несравнимы, и смена модели требует пересчитать весь корпус.

Embedding-поиск — это `bi-encoder`: запрос и документ кодируются отдельно. Векторы документов считают заранее, при поиске кодируется только запрос, поэтому поиск быстрый. Точнее, но дороже cross-encoder, который читает запрос и документ вместе ([[Reranking]]).

Учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Один вектор на тур из названия, стран, городов, highlights и описания. В Microsoft.Extensions.AI модель скрыта за `IEmbeddingGenerator`, а `GenerateVectorAsync` кодирует один текст.

```csharp
// generator — IEmbeddingGenerator<string, Embedding<float>> из DI.
string text = string.Join("\n",
    tour.Name, tour.Tagline, string.Join(", ", tour.Countries),
    string.Join(", ", tour.Cities), string.Join("; ", tour.Highlights), tour.Description);

// 1024 числа от bge-m3; запрос пользователя кодируется этой же моделью
ReadOnlyMemory<float> vector = await generator.GenerateVectorAsync(text, cancellationToken: ct);
```

## Similarity Metrics

Cosine, dot product или L2 — что выбрать, и почему они часто дают один порядок?

- `Cosine similarity` — косинус угла между векторами. Длина не важна.
- `Dot product` — сумма попарных произведений. Зависит от угла и длины.
- `L2` — расстояние по прямой между точками.

Если векторы нормализованы к длине 1, dot product равен cosine, а L2 растёт ровно тогда, когда cosine падает. Все три метрики дают один порядок. OpenAI нормализует свои embeddings и рекомендует cosine. Для другой модели смотрите model card; не уверены — берите cosine.

Метрика в запросе и в индексе должна совпадать. В pgvector это пара «оператор — opclass»:

| Метрика | Оператор | Opclass индекса | Когда |
|---|---|---|---|
| L2 distance | `<->` | `vector_l2_ops` | model card советует L2 |
| Inner product | `<#>` | `vector_ip_ops` | векторы нормализованы |
| Cosine distance | `<=>` | `vector_cosine_ops` | нормализация не гарантирована |

`<=>` — cosine **distance**, не similarity: similarity считают как `1 - distance`. `<#>` возвращает **отрицательный** inner product, потому что Postgres сканирует индекс только по возрастанию.

## Embedding Models

Каталог на английском, а пользователь пишет по-русски. Найдёт ли поиск нужный тур?

Найдёт, если модель multilingual: она кладёт запрос на одном языке рядом с документом на другом. Это видно в model card, а качество на вашей паре языков проверяют eval-ом.

| Модель | Dims по умолчанию | Что важно |
|---|---|---|
| `text-embedding-3-small` | 1536 | параметр `dimensions` |
| `text-embedding-3-large` | 3072 | параметр `dimensions` |
| `bge-m3` | 1024 | 100+ языков; dense, sparse и multi-vector |

Лимит входа у всех трёх — 8192 токена ([[Tokenization]]). Текст длиннее лимита нужно резать на chunks.

Модели `text-embedding-3` обучены через Matryoshka (MRL): короткий префикс вектора остаётся рабочим вектором. Размер просят параметром `dimensions`, а не режут руками. Меньше измерений — меньше памяти, но часть качества.

MTEB — точка старта, а не ответ: ни один метод не лидирует во всех задачах. Учебный проект сравнил модели на 40 запросах: разброс nDCG@10 — 0.535–0.576, в пределах шума. Выбрали bge-m3: самая дешёвая и её можно запускать локально. Подробно — в [[Embedding Models]].

## Storing Vectors in PostgreSQL

Как хранить векторы и искать по ним в PostgreSQL?

`pgvector` — расширение: тип `vector(n)`, операторы расстояния и индексы. Векторы лежат рядом с данными тура, в той же транзакции и с теми же `WHERE` и `JOIN`. Сами типы хранят до 16,000 измерений, но индекс строже: `vector` до 2,000, `halfvec` (16 бит на число) до 4,000. Поэтому 3072 числа `text-embedding-3-large` в `vector` не проиндексировать; выход — `halfvec` или меньший `dimensions`.

Без индекса pgvector делает `exact search`: сравнивает запрос со всеми строками и даёт recall 100%. Время растёт линейно с числом строк; ускорить перебор можно параллельными воркерами (`max_parallel_workers_per_gather`). Для каталога из 67 туров индекс не нужен: точный перебор и так быстрый.

```sql
CREATE TABLE tours (
    id        bigint PRIMARY KEY,
    title     text NOT NULL,
    country   text NOT NULL,
    embedding vector(1024) NOT NULL,  -- размерность bge-m3
    embedding_model text NOT NULL     -- какая модель посчитала вектор
);
SELECT id, title, 1 - (embedding <=> $1) AS similarity
FROM tours ORDER BY embedding <=> $1 LIMIT 10;
```

В .NET пакет `Pgvector` для Npgsql: `UseVector()` на `NpgsqlDataSourceBuilder` регистрирует тип, а `new Vector(queryVector)` передаётся параметром. Для EF Core есть `Pgvector.EntityFrameworkCore`, где `CosineDistance` транслируется в LINQ.

## ANN Indexes: HNSW and IVFFlat

Каталог вырос до миллиона строк. Добавили индекс — стало быстро, но иногда пропадает лучший результат. Почему?

`ANN` (approximate nearest neighbor) — индекс, который находит **почти** ближайших соседей ради скорости. `Recall` — доля настоящих top-k из exact search, которые вернул индекс.

`HNSW` — многослойный граф близости. Аналогия: карта с трассами наверху и улицами внизу. Поиск начинается с редкого верхнего слоя и спускается к соседям запроса. Параметры: `m` (связи на узел, 16), `ef_construction` (кандидаты при построении, 64), `hnsw.ef_search` (кандидаты при поиске, 40). Больше — выше recall, медленнее.

`IVFFlat` делит векторы на `lists` кластеров, и запрос смотрит только `ivfflat.probes` ближайших. Стартовые значения из README: `lists` = rows / 1000 до миллиона строк, `probes` = sqrt(lists).

HNSW против IVFFlat: у HNSW лучше speed-recall, но он строится медленнее и ест больше памяти. HNSW можно строить на пустой таблице. IVFFlat строят после загрузки данных: центры кластеров считаются по уже лежащим векторам, и на пустой таблице они бесполезны.

Индекс работает только для `ORDER BY <оператор> LIMIT n` по возрастанию. `ORDER BY 1 - (embedding <=> $1) DESC` индекс не использует. На каждую метрику нужен свой индекс.

```sql
-- ❌ BAD: индекс под L2, а запросы идут с <=> — seq scan
CREATE INDEX ON tours USING hnsw (embedding vector_l2_ops);
-- ✅ GOOD: opclass = оператор в ORDER BY
CREATE INDEX ON tours USING hnsw (embedding vector_cosine_ops);
```

В учебном проекте HNSW есть только у chunks маршрутов. На 999 строках Postgres выбрал точный перебор, и он прав: на тысяче строк индекс не нужен. Устройство графа, построение в проде и quantization — в [[Vector Indexes]].

## Filtering with ANN

Запрос с `WHERE country = 'Portugal'` и `LIMIT 10` вернул три тура, хотя португальских двадцать. Что сломалось?

С ANN-индексом фильтр применяется **после** скана:

1. HNSW отдаёт 40 кандидатов (`ef_search`), ближайших по всему каталогу.
2. `WHERE` отбрасывает не португальские.
3. Остаётся меньше `LIMIT`. При условии на 10% строк — в среднем 4.

С pgvector 0.8.0 есть `iterative index scans`: индекс сканирует дальше, пока не наберёт строк или не упрётся в `hnsw.max_scan_tuples`. Режим `relaxed_order` даёт лучший recall ценой лёгкого нарушения порядка. По умолчанию выключено.

```sql
BEGIN;
SET LOCAL hnsw.iterative_scan = relaxed_order;  -- только для этого запроса
SELECT id, title FROM tours
WHERE country = 'Portugal'
ORDER BY embedding <=> $1 LIMIT 10;
COMMIT;
```

Другие способы: partial index при немногих значениях фильтра, partitioning при многих. Цена iterative scan — непредсказуемая латентность на редких фильтрах.

Учебный проект в поиске по chunks поднимает `hnsw.ef_search` до числа нужных кандидатов на случай, когда планировщик выберет индекс. Иначе HNSW отдал бы не больше 40 строк, и часть туров потерялась бы. Стратегия жёстких фильтров — в [[Hybrid Search]].

## Vector Databases

Каталог вырос, и Postgres перестал справляться с поиском. Что даст отдельная vector database и чем за неё платят?

Vector database — отдельное хранилище, заточенное под vector search. Обычно её ставят рядом с основной базой только ради поиска.

Что она даёт сверх pgvector:

- **Масштаб.** Qdrant раскладывает коллекцию по шардам на разных узлах и умеет их реплицировать. Milvus разделяет storage и compute и масштабируется горизонтально. pgvector масштабируется репликами, а для sharding нужен Citus или похожий подход.
- **Фильтр внутри поиска.** pgvector применяет `WHERE` после ANN-скана, а iterative scan лишь дочитывает индекс дальше. Qdrant фильтрует во время поиска: если под фильтр попадает мало точек, сравнивает их напрямую, если много — идёт по HNSW-графу и пропускает неподходящие. Дополнительные рёбра под фильтры граф получает, только если payload indexes созданы до его построения. Pinecone отбрасывает записи по metadata до ранжирования.
- **Hybrid в одном запросе.** Qdrant, Weaviate и Elasticsearch объединяют vector и keyword/sparse поиск внутри движка ([[Rank Fusion]]).
- **Tenants и эксплуатация.** Pinecone изолирует tenants через namespaces в одном индексе и работает как managed service.

Чем платят:

- Вторая система: деплой, мониторинг, бэкапы.
- Источник правды остаётся в основной базе, и векторы надо синхронизировать оттуда ([[Ingestion Pipeline]]). Пока изменение не дошло, поиск видит старые данные.
- Нет `JOIN` и общей транзакции с бизнес-данными. Цену, наличие мест и права доступа приходится копировать в metadata или проверять вторым запросом.

| Store | Модель | Чем выделяется |
|---|---|---|
| pgvector | расширение Postgres | векторы в одной транзакции с данными; фильтр после индекса |
| Qdrant | open source; self-host или managed cloud | фильтр во время HNSW-поиска; sparse + dense с fusion RRF |
| Pinecone | managed service | namespaces для tenants; hybrid — текстовый или metadata-фильтр сужает кандидатов, vector ранжирует остаток в одном запросе, либо RRF на клиенте |
| Weaviate | open source | hybrid: vector + BM25F, две стратегии fusion |
| Milvus | open source, distributed, K8s-native | storage и compute разделены; HNSW, IVF, DiskANN и другие индексы |
| Elasticsearch / OpenSearch | поисковые движки | full-text и vector в одном запросе, fusion через RRF |

В .NET хранилище прячут за `Microsoft.Extensions.VectorData`: все providers реализуют одни абстрактные классы `VectorStore` и `VectorStoreCollection<TKey,TRecord>`, поэтому PostgreSQL, Qdrant, Milvus, Weaviate, Elasticsearch или Azure AI Search меняют без переписывания логики поиска.

Если вы уже на EF Core с базой, которая умеет vector search, абстракция не обязательна: она нужна прежде всего для dedicated vector databases, которых EF Core не поддерживает.

Правило: начинайте в Postgres. Переезжайте, когда замер показал предел: данные не помещаются на одну машину, латентность не держится, recall с фильтрами проседает или нужна изоляция многих tenants. Каталог туров остался в Postgres: он маленький, а фильтры, full-text и векторы живут в одной базе и одной транзакции.

## Chunking

Описание тура — десять дней маршрута. Один вектор на тур или по вектору на день?

`Chunk` — кусок документа со своим вектором и ссылкой на родителя. Резать обязательно, когда документ не влезает в лимит модели. Полезно, когда документ про много тем: один вектор плохо представляет текст на десять тем.

Способы резать:

- `fixed-size` — куски одинаковой длины в токенах;
- по структуре — по абзацам, заголовкам Markdown, дням маршрута;
- комбинации — например, добавить название документа к chunks из его середины, чтобы они не теряли контекст.

`Overlap` — общий текст соседних chunks, чтобы мысль не разрезалась на границе. Стартовые значения у вендоров разные: Azure начинает с 512 токенов и overlap 25%, OpenAI file search режет на 800 токенов с overlap 400. Overlap стоит лишних chunks и дублей в выдаче.

После поиска chunks группируют по родителю: тур получает расстояние своего лучшего chunk.

Маленькие chunks точнее попадают в деталь, но несут меньше контекста. Учебный проект проверил это на 82 запросах: chunks по дням дали nDCG@10 0.603 против 0.712 у одного вектора на тур. Один «похожий» день вытягивал не тот тур. Решение: один вектор на тур. Подробно — в [[Chunking]].

## Pitfalls & Trade-offs

1. **Векторы разных моделей.** Сменили модель для запросов, документы остались старыми. При одинаковой размерности SQL не падает, а выдача становится шумом. Храните имя модели рядом с вектором.
2. **Opclass не совпадает с оператором.** Индекс молча не используется, латентность растёт с таблицей. Проверяйте `EXPLAIN`.
3. **Фильтр после ANN.** `WHERE` с HNSW возвращает меньше строк, чем `LIMIT`. Включайте iterative scan или делайте partial index.
4. **Текст режут по символам.** Хвост описания тихо не попадает в вектор. Считайте в токенах ([[Tokenization]]).
5. **Exact против ANN.** Exact даёт recall 100%, но время растёт линейно. ANN быстр на миллионах строк, но recall ниже 100%, и `ef_search` подбирают замером.
6. **Размерность и размер chunks.** Меньше dims дешевле, мельче chunks точнее попадают в деталь, но вы платите качеством или дублями. Решает eval: в учебном проекте chunks по дням ухудшили поиск.
7. **Отдельная vector DB.** Вы получаете масштаб за пределами одной машины, фильтр внутри поиска и hybrid в одном запросе. Платите второй системой, синхронизацией из основной базы, отставанием поиска от данных и потерей `JOIN` и общей транзакции.

## In Production

Типичный сценарий: команда меняет embedding-модель в конфиге, а векторы в базе оставляет старые.

Если размерности разные (1536 против 1024), каждый запрос падает с `different vector dimensions`. Это громкий и безопасный вариант. Если совпадают — ошибок нет, а recall@k и nDCG на golden set проседают ([[LLM Evaluation]]). Защита: колонка с именем модели и проверка при старте.

```csharp
// ❌ BAD: запрос кодирует модель из конфига, векторы в таблице от старой — ошибок нет, выдача шум
// ✅ GOOD: при старте сверяем модель из конфига с моделью векторов в базе
await using NpgsqlCommand check = dataSource.CreateCommand(
    "SELECT count(*) FROM tours WHERE embedding_model <> $1");
check.Parameters.AddWithValue(embeddingOptions.ModelId);
long stale = (long)(await check.ExecuteScalarAsync(ct))!;
if (stale > 0)
    throw new InvalidOperationException(
        $"{stale} tours were embedded by another model; re-embed before using {embeddingOptions.ModelId}.");
```

Миграция на новую модель:

1. Пересчитать весь корпус в новое поле.
2. Построить на нём новый индекс и дождаться готовности.
3. Переключить модель для запросов, проверить выдачу, удалить старые поле и индекс.

Новое поле нужно ещё и потому, что индекс pgvector строится только по строкам одной размерности.

## Questions

> [!qard]- Что такое embedding и почему поиск по embeddings находит тексты без общих слов с запросом?
> Embedding — вектор фиксированной длины, который модель строит из текста; близкий смысл даёт близкие векторы.
> Поиск — ближайшие векторы к вектору запроса. Запрос и документы кодирует одна модель: векторы разных моделей несравнимы.
> Цена: bi-encoder грубее cross-encoder, а жёсткие условия (бюджет, даты) нужны фильтрами.

> [!qard]- Cosine, dot product и L2: в чём разница и когда они дают одинаковый порядок?
> Cosine меряет угол, dot product — угол и длину, L2 — расстояние между точками.
> На нормализованных векторах порядок одинаковый. OpenAI нормализует embeddings и рекомендует cosine.
> В pgvector `<=>` — cosine distance, `<#>` — отрицательный inner product. Оператор обязан совпадать с opclass индекса.

> [!qard]- Когда стоит вынести векторы из Postgres в отдельную vector database?
> Когда замер показал предел pgvector: данные не помещаются на одну машину, латентность не держится, recall с фильтрами проседает.
> Отдельная база даёт sharding, фильтр внутри поиска и hybrid в одном запросе.
> Цена — вторая система, синхронизация из источника правды с отставанием, нет `JOIN` и общей транзакции с бизнес-данными.

> [!qard]- Как работает HNSW и чем он отличается от IVFFlat?
> HNSW — многослойный граф: поиск спускается с верхнего слоя к соседям запроса. `m`, `ef_construction` и `ef_search`: больше — выше recall, медленнее.
> IVFFlat делит векторы на `lists` кластеров и смотрит `probes` из них: строится быстрее и легче, но хуже по speed-recall и строится после загрузки данных.
> На тысячах строк индекс не нужен: exact search даёт recall 100%.

> [!qard]- Почему vector search с `WHERE` может вернуть меньше результатов, чем `LIMIT`?
> С ANN фильтр применяется после скана: HNSW отдаёт 40 кандидатов, и `WHERE` выкидывает лишних.
> С pgvector 0.8.0 есть iterative index scans; ещё варианты — partial index и partitioning.
> Цена iterative scan — непредсказуемая латентность на редких фильтрах.

> [!qard]- Когда chunking вредит?
> Резать обязательно, когда документ длиннее лимита модели, и полезно для документа про много тем.
> Вредит, когда один похожий кусок вытягивает не тот документ: в учебном проекте chunks по дням дали nDCG@10 0.603 против 0.712 у одного вектора на тур.
> Решает eval на своих запросах, а не интуиция.

> [!qard]- Вы меняете embedding-модель в проде. Что сломается, если просто поменять конфиг?
> При другой размерности запросы упадут. При той же — ошибок не будет, но качество выдачи заметно упадёт.
> Правильно: пересчитать корпус в новое поле, построить новый индекс, переключить запросы, проверить на golden set, удалить старое.
> Страховка — имя модели рядом с вектором и проверка при старте.

## Related

- [[Embedding Models]] — выбор модели, dense/sparse/multi-vector, Matryoshka подробно.
- [[Vector Indexes]] — HNSW и IVFFlat вглубь, quantization, `EXPLAIN`.
- [[Chunking]] — semantic и late chunking, parent-child retrieval.
- [[LLM Fundamentals]] — токены и лимиты.
- [[Tokenization]] — как считать и резать текст в токенах.
- [[Hybrid Search]] — full-text, RRF, жёсткие фильтры, ноль результатов.
- [[Rank Fusion]] — RRF и нормализация оценок.
- [[Ingestion Pipeline]] — синхронизация векторов из источника правды.
- [[Query Understanding]] — как превратить запрос в фильтры.
- [[Reranking]] — cross-encoder поверх найденных кандидатов.
- [[RAG]] — что делать с найденными chunks.
- [[LLM Evaluation]] — recall@k, nDCG, golden sets.
- [[Recommender Systems]] — content-based похожесть на тех же векторах.
- [[LLM Operations]] — кэш embeddings.

## References

- OpenAI — Vector embeddings guide: https://developers.openai.com/api/docs/guides/embeddings
- OpenAI — New embedding models and API updates (Jan 2024): https://openai.com/index/new-embedding-models-and-api-updates/
- Kusupati et al., 2022 — Matryoshka Representation Learning: https://arxiv.org/abs/2205.13147
- Muennighoff et al., 2022 — MTEB: Massive Text Embedding Benchmark: https://arxiv.org/abs/2210.07316
- Malkov & Yashunin, 2016 — Efficient and robust approximate nearest neighbor search using HNSW graphs: https://arxiv.org/abs/1603.09320
- BAAI — bge-m3 model card: https://huggingface.co/BAAI/bge-m3
- pgvector README: https://github.com/pgvector/pgvector
- pgvector CHANGELOG: https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md
- pgvector-dotnet README: https://github.com/pgvector/pgvector-dotnet/blob/master/README.md
- Microsoft Learn — IEmbeddingGenerator: https://learn.microsoft.com/en-us/dotnet/ai/iembeddinggenerator
- Microsoft Learn — GenerateVectorAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embeddinggeneratorextensions.generatevectorasync
- Microsoft Learn — Chunk large documents for vector search (Azure AI Search): https://learn.microsoft.com/en-us/azure/search/vector-search-how-to-chunk-documents
- MongoDB / Voyage AI — Migrate to a new embedding model: https://www.mongodb.com/docs/voyageai/tutorials/migrate-embedding-model/
- Microsoft Learn — Vector stores overview (.NET): https://learn.microsoft.com/en-us/dotnet/ai/vector-stores/overview
- Microsoft Learn — Microsoft.Extensions.VectorData library: https://learn.microsoft.com/en-us/dotnet/ai/conceptual/mevd-library
- Qdrant — Vector search filtering: https://qdrant.tech/articles/vector-search-filtering/
- Qdrant — Hybrid queries: https://qdrant.tech/documentation/concepts/hybrid-queries/
- Qdrant — Distributed deployment: https://qdrant.tech/documentation/scaling/distributed\_deployment/
- Pinecone — Database architecture: https://docs.pinecone.io/guides/get-started/database-architecture
- Pinecone — Concepts: https://docs.pinecone.io/guides/get-started/concepts
- Pinecone — Hybrid search: https://docs.pinecone.io/guides/search/hybrid-search
- Weaviate — Hybrid search: https://docs.weaviate.io/weaviate/concepts/search/hybrid-search
- Milvus — Architecture overview: https://milvus.io/docs/architecture\_overview.md
- Elastic — Hybrid search: https://www.elastic.co/docs/solutions/search/hybrid-search
- OpenSearch — Hybrid search: https://docs.opensearch.org/latest/vector-search/ai-search/hybrid-search/index/
