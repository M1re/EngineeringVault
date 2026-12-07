---
publish: true
title: pgvector Indexes
created: 2026-12-07
modified: 2026-12-07T14:44:31.784Z
published: 2026-12-07T14:44:31.784Z
tags:
  - pgvector
  - vector-search
  - postgresql
  - ann-index
summary: Как устроены HNSW и IVFFlat в pgvector, сколько стоит построение и как строить индекс в проде без блокировки записи, как сжать индекс через halfvec и binary quantization и как измерить и настроить recall.
status: done
---

> [!summary]
> Хаб [[Embeddings and Vector Search]] уже объясняет, что такое HNSW и IVFFlat, их параметры по умолчанию, связку оператора с opclass и фильтрацию с ANN.
> Эта заметка идёт глубже (pgvector 0.8.7, отличия готовящейся 1.0 отмечены): как строятся и обходятся граф и списки, сколько стоит построение и как запускать его в проде, как уменьшить индекс через `halfvec` и binary quantization, как измерить и подобрать recall.
> Senior знает, что ANN-индекс молча меняет результаты, и подбирает его параметры замером, а не на глаз.

## HNSW Internals

Почему HNSW находит ближайший тур среди миллиона векторов, посмотрев лишь малую их часть, и что именно меняют `m` и `ef_construction`?

- `Layer` — слой графа. В слое 0 лежат все векторы, в каждом следующем — всё меньшая их часть.
- `Neighbour list` — связи узла внутри слоя. В pgvector на верхних слоях до `m` связей, на слое 0 до `2·m`.
- `Entry point` — узел на самом верхнем слое. С него начинается любой поиск и любая вставка.

Слой нового вектора выбирается случайно. В исходниках pgvector: `level = floor(-ln(U) · ml)`, где `U` — случайное число от 0 до 1, а `ml = 1/ln(m)` с комментарием "Optimal ML from paper". Отсюда наша арифметика: до слоя 1 доходит доля векторов 1/m, до слоя 2 — 1/m². При `m = 16` это каждый 16-й и каждый 256-й вектор. Поэтому верхние слои редкие, и по ним поиск за несколько шагов попадает в нужную область.

Вставка вектора, по шагам (функции в исходниках подписаны номерами алгоритмов из статьи):

1. Выбрать слой `L` нового узла по формуле выше.
2. От entry point пройти слои выше `L`, на каждом слое со списком кандидатов размера 1. В исходниках это подписано "greedy search": просто идём к ближайшему узлу.
3. На слоях от `L` до 0 искать со списком кандидатов размера `ef_construction`.
4. Из кандидатов выбрать соседей: до `m` связей, на слое 0 до `2·m`. Отбирает их эвристика выбора соседей (Algorithm 4 в исходниках).

Поиск идёт тем же путём сверху вниз: на верхних слоях список кандидатов размера 1, на слое 0 — размера `hnsw.ef_search`, и из него возвращаются лучшие k (исходники 0.8.7, `hnswscan.c`). Поэтому результаты ограничены размером `ef_search`: `LIMIT 100` при `ef_search = 40` может вернуть меньше 100 строк (см. хаб).

| Параметр | Где задаётся | Диапазон, default | Что меняет | Чем платите |
|---|---|---|---|---|
| `m` | `WITH (...)` при `CREATE INDEX` | 2..100, 16 | связи на узел | размер индекса и время построения |
| `ef_construction` | `WITH (...)` при `CREATE INDEX` | 4..1000, 64 | кандидаты при вставке | время построения и скорость вставки |
| `hnsw.ef_search` | `SET` / `SET LOCAL` в сессии | 1..1000, 40 | кандидаты при поиске | латентность каждого запроса |

`m` и `ef_construction` — storage parameters индекса, они фиксируются при `CREATE INDEX`. Чтобы получить граф с другими значениями, индекс перестраивают (наш вывод). `hnsw.ef_search` меняется на лету, без перестройки.

Senior-деталь: pgvector не построит индекс, если `ef_construction` меньше `2·m`. Ошибка: `ef_construction must be greater than or equal to 2 * m`. Это проверка в исходниках, README её не описывает.

Удаления. Как и любой индекс PostgreSQL, HNSW чистит удалённые строки при `VACUUM`. README предупреждает, что vacuum на HNSW может идти долго, и советует сначала перестроить индекс: `REINDEX INDEX CONCURRENTLY`, потом `VACUUM`.

## IVFFlat Internals

IVFFlat-индекс построили в день запуска на 5,000 туров, каталог вырос до 2 млн, и recall упал, хотя `probes` не меняли. Почему?

`Centroid` — центр кластера, средняя точка группы похожих векторов. `k-means` — алгоритм, который раскладывает точки на k кластеров и находит их центры. `List` — inverted list: строки, ближайшие к одному центру.

IVFFlat делит векторы на списки и при запросе смотрит только списки, ближайшие к запросу. Построение, по шагам (исходники 0.8.7):

1. Взять выборку строк: `lists · 50`, но не меньше 10,000 и не больше, чем строк в таблице.
2. Прогнать k-means по выборке и получить `lists` центров.
3. Каждую строку таблицы положить в список с ближайшим центром.

При запросе индекс выбирает `probes` списков с ближайшими центрами и сравнивает запрос с векторами в них. Если строк в выборке меньше, чем `lists`, pgvector выдаёт NOTICE `ivfflat index created with little data` с подсказкой удалить индекс, пока данных не станет больше.

Почему recall падает со временем. Центры считаются один раз, при построении. Новая строка попадает в список с ближайшим существующим центром, и вставка центры не пересчитывает. Каталог вырос в 400 раз, а центры остались от первых 5,000 туров. Новые данные легли в старые кластеры неравномерно, и те же `probes` списков покрывают меньшую долю настоящих соседей. Поэтому после сильного роста данных индекс разумно перестроить (наш вывод, README этого прямо не говорит).

Настройка. Больше `lists` — меньше строк в каждом списке, запрос быстрее, но настоящий сосед чаще лежит в непросмотренном списке. Больше `probes` — выше recall, медленнее запрос; `probes = lists` даёт exact search. Стартовые значения `lists` и `probes` — в хабе.

| | HNSW | IVFFlat |
|---|---|---|
| Построение | медленнее, больше памяти | быстрее, меньше памяти |
| Пустая таблица | можно, нет шага обучения | бесполезно: центры не из чего считать |
| Вставка | узел встраивается в граф, цена растёт с `ef_construction` | строка идёт в ближайший список, центры не двигаются |
| Ручка запроса | `hnsw.ef_search` | `ivfflat.probes` |

## Building Indexes in Production

`CREATE INDEX ... USING hnsw` на 5 млн векторов идёт третий час, а вставки в таблицу висят. Что настроить и как строить без простоя?

Память. HNSW строится намного быстрее, когда граф помещается в `maintenance_work_mem`. Если не помещается, pgvector пишет NOTICE `hnsw graph no longer fits into maintenance_work_mem after 100000 tuples` с подсказкой `Increase maintenance_work_mem to speed up builds`. Но не ставьте `maintenance_work_mem` так высоко, чтобы закончилась память сервера.

Параллельное построение HNSW появилось в pgvector 0.6.0. Число воркеров задаёт `max_parallel_maintenance_workers` (по умолчанию 2); для многих воркеров может понадобиться поднять `max_parallel_workers` (по умолчанию 8). В Docker `--shm-size` должен быть не меньше `maintenance_work_mem`, иначе параллельное построение HNSW падает с ошибкой.

Блокировки — главное в проде:

- Обычный `CREATE INDEX` берёт на таблицу lock `SHARE`. Чтение идёт, а `INSERT`, `UPDATE` и `DELETE` ждут конца построения.
- `CREATE INDEX CONCURRENTLY` берёт `SHARE UPDATE EXCLUSIVE` и не мешает записи. Цена: два прохода по таблице и ожидание текущих транзакций, поэтому построение заметно дольше. Параллельно идёт только первый проход (так советует и README pgvector).
- `CONCURRENTLY` нельзя запустить внутри транзакции.
- Если concurrent build упал, остаётся индекс в состоянии invalid. Его удаляют и запускают построение заново.

```sql
SET maintenance_work_mem = '8GB';         -- пример: подбирайте под RAM сервера
SET max_parallel_maintenance_workers = 7; -- плюс leader
-- Запись в route_chunks не блокируется; внутри BEGIN ... COMMIT не запустится
CREATE INDEX CONCURRENTLY route_chunks_embedding_hnsw
    ON route_chunks USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
```

Порядок при массовой загрузке: сначала данные, потом индекс. Для HNSW это просто быстрее, для IVFFlat обязательно (см. выше).

## Quantization: halfvec and Binary

Векторы на 3072 измерения не индексируются, а индекс на 1024 не влезает в RAM. Как уменьшить индекс, не пересчитывая embeddings?

Посылка из хаба: HNSW-индекс на `vector` принимает до 2,000 измерений, на `halfvec` до 4,000, на `bit` до 64,000. Пусть в этом разделе `route_chunks.embedding` — `vector(3072)` от `text-embedding-3-large`. Quantization здесь — сжатие векторов в индексе, а не весов модели (то — [[LLM Quantization]]).

`halfvec` хранит числа в 16 битах: `2 · dims + 8` байт против `4 · dims + 8` у `vector`. Пересчитывать embeddings не нужно. Колонка остаётся `vector`, а индекс строится по выражению — приведению к `halfvec`. В примере README запрос повторяет то же выражение в `ORDER BY`. Если запрос его не повторяет, `ORDER BY` не совпадает с индексом, и индекс не используется (правило из хаба).

```sql
CREATE INDEX ON route_chunks
    USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);

-- ❌ BAD: ORDER BY по исходной колонке — индекс по выражению не подходит, seq scan
SELECT id FROM route_chunks ORDER BY embedding <=> $1 LIMIT 10;
-- ✅ GOOD: то же выражение, что в индексе
SELECT id FROM route_chunks ORDER BY embedding::halfvec(3072) <=> $1::halfvec(3072) LIMIT 10;
```

Binary quantization оставляет от каждого числа 1 бит: `binary_quantize(embedding)::bit(n)` с opclass `bit_hamming_ops` и оператором Hamming distance `<~>`. Расстояние по битам грубое, поэтому README использует re-rank: взять кандидатов по Hamming, потом переупорядочить их по исходным векторам. В примере README это 20 кандидатов и 5 итоговых строк; это пример, а не правило. `halfvec`, `binary_quantize` и `subvector` появились в pgvector 0.7.0.

```sql
SELECT id, title FROM (
    -- 1. Дёшево: 20 кандидатов по Hamming из индекса на битах
    SELECT id, title, embedding FROM route_chunks
    ORDER BY binary_quantize(embedding)::bit(3072) <~> binary_quantize($1)
    LIMIT 20
) AS candidates
ORDER BY embedding <=> $1 -- 2. re-rank полными векторами
LIMIT 5;
```

| | `vector` | `halfvec` | binary + re-rank |
|---|---|---|---|
| Байт на значение в индексе | `4·dims + 8` | `2·dims + 8` | `dims/8 + 8` |
| 1M × 1024 dims в индексе, без связей графа (наша арифметика) | ~4.1 GB | ~2.1 GB | ~136 MB |
| Recall | базовый | проверяйте замером | без re-rank заметно ниже |

## Measuring and Tuning Recall

Индекс включили, латентность упала в 20 раз. Как доказать, что он находит 95% настоящих соседей, а не 70%, и какой `ef_search` поставить?

После добавления ANN-индекса результаты запросов меняются: индекс жертвует частью recall ради скорости. Recall индекса считают против exact search: `recall@k = |ANN top-k ∩ exact top-k| / k`. Это recall ANN, а не качество поиска; второе — в [[LLM Evaluation]].

README советует мониторить recall сравнением с exact search. Exact search получают через `SET LOCAL enable_indexscan = off` внутри транзакции. `SET LOCAL` действует до конца транзакции; вне транзакции он только пишет warning и ничего не меняет.

```csharp
// sampleVector — embedding реального запроса из логов; ReadIdsAsync — наш helper: SQL с параметром new Vector(sampleVector) → список id.
const int k = 10;
const string knnSql = $"SELECT id FROM route_chunks ORDER BY embedding <=> $1 LIMIT {k}";

await using NpgsqlConnection conn = await dataSource.OpenConnectionAsync(ct);
await using NpgsqlTransaction tx = await conn.BeginTransactionAsync(ct); // без неё SET LOCAL не действует

await using (var setEf = new NpgsqlCommand("SET LOCAL hnsw.ef_search = 80", conn, tx))
    await setEf.ExecuteNonQueryAsync(ct);
List<long> annIds = await ReadIdsAsync(conn, tx, knnSql, sampleVector, ct);   // через HNSW

await using (var noIndex = new NpgsqlCommand("SET LOCAL enable_indexscan = off", conn, tx))
    await noIndex.ExecuteNonQueryAsync(ct);
List<long> exactIds = await ReadIdsAsync(conn, tx, knnSql, sampleVector, ct); // exact search

await tx.CommitAsync(ct);
double recall = annIds.Intersect(exactIds).Count() / (double)k; // 0.9 = 9 из 10 настоящих соседей
```

Подбор `ef_search` при зафиксированных `m` и `ef_construction` (их смена требует перестройки):

1. Взять выборку реальных запросов. Для каждого значения `ef_search` (40, 80, 160, …) измерить средний recall и p95 латентности. Больше `ef_search` — выше recall и медленнее.
2. Выбрать наименьшее значение, которое даёт целевой recall.
3. Ставить его на запрос через `SET LOCAL` и перемерить после роста данных. Для IVFFlat так же подбирают `ivfflat.probes`.

Убедитесь, что индекс вообще работает. README советует `EXPLAIN (ANALYZE, BUFFERS)`. В плане должен быть узел `Index Scan using route_chunks_embedding_hnsw`, а не `Seq Scan` и `Sort`. На маленькой таблице planner честно выбирает перебор: в учебном проекте на 999 строках так и вышло (см. хаб). В готовящейся 1.0 `EXPLAIN (SETTINGS)` покажет и параметры pgvector.

Фильтры с ANN разобраны в хабе и в [[Hybrid Search]]. Если значений фильтра мало, README советует partial index: отдельный граф на одно значение, например `CREATE INDEX ... USING hnsw (embedding vector_cosine_ops) WHERE (country = 'PT')`. Запрос должен содержать тот же фильтр, иначе planner этот индекс не возьмёт (наше объяснение по общим правилам partial index в PostgreSQL).

## Pitfalls & Trade-offs

1. **Индекс по выражению без того же выражения в запросе.** Индекс построен по `embedding::halfvec(3072)`, а запрос сортирует по `embedding <=> $1`. Индекс молча не используется, латентность растёт вместе с таблицей. Проверяйте план через `EXPLAIN (ANALYZE, BUFFERS)`.
2. **IVFFlat построен рано и не перестраивается.** Центры посчитаны по маленькой таблице, новые строки ложатся в старые списки, recall падает при тех же `probes`. Вы получаете быстрое построение и мало памяти, а платите периодической перестройкой.
3. **Настройка без замера recall.** После снижения `ef_search` или `probes` латентность выглядит отлично, а recall тихо падает. Меряйте против exact search на реальных запросах и повторяйте замер после роста данных.
4. **Массовые удаления на HNSW.** После них нужен `VACUUM`, а vacuum большого HNSW-индекса идёт долго; README советует сначала `REINDEX INDEX CONCURRENTLY`. В целом HNSW даёт лучший speed-recall и терпит постоянные вставки, а платите вы временем построения и памятью.

## In Production

Типичная ошибка, не код проекта. Каталог вырос до нескольких миллионов chunks, и команда добавляет HNSW на `route_chunks` обычной EF Core миграцией, которая применяется при деплое.

EF Core в большинстве случаев оборачивает каждую миграцию в свою транзакцию. Обычный `CREATE INDEX` берёт lock `SHARE`, и запись новых chunks ждёт всё построение. Симптом: деплой висит десятки минут, запросы на запись копятся и падают по таймауту.

Если просто дописать `CONCURRENTLY`, миграция сразу падает: `CREATE INDEX CONCURRENTLY cannot run inside a transaction block`. Исправление — вывести этот SQL из транзакции через `suppressTransaction: true`.

```csharp
public partial class AddRouteChunkHnswIndex : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        // ❌ BAD: Sql("CREATE INDEX ...") внутри транзакции миграции — lock SHARE, INSERT в route_chunks ждут весь build
        // ✅ GOOD: CONCURRENTLY вне транзакции миграции — запись идёт, пока строится индекс
        migrationBuilder.Sql(
            "CREATE INDEX CONCURRENTLY route_chunks_embedding_hnsw " +
            "ON route_chunks USING hnsw (embedding vector_cosine_ops)",
            suppressTransaction: true);
    }
}
```

- Команды миграции идут с command timeout провайдера; у Npgsql по умолчанию `Command Timeout` = 30 секунд. Многочасовой build упадёт по таймауту и оставит invalid-индекс. Проверьте command timeout, с которым идут миграции, или стройте индекс отдельным шагом вне деплоя.
- `maintenance_work_mem` выставляют для роли или сессии, которая строит индекс. Отдельный `SET` в соседнем `migrationBuilder.Sql` может не дожить до `CREATE INDEX`: документация EF не говорит, идут ли операции в одной сессии.
- Индекс можно описать и в модели: `HasMethod("hnsw")`, `HasOperators("vector_cosine_ops")`, `HasStorageParameter("m", 16)`. Npgsql добавляет `IsCreatedConcurrently()`. Проверьте, что сгенерированная миграция с ним не выполняется внутри транзакции.

## Questions

> [!qard]- Как устроен HNSW, что делают `m`, `ef_construction` и `ef_search`, и какой из них можно менять без перестройки индекса?
> HNSW — многослойный граф: в слое 0 все векторы, выше всё меньше. В pgvector слой выбирается как `floor(-ln(U) / ln(m))`, поэтому до слоя 1 доходит примерно 1/m векторов.
> `m` — число связей узла (на слое 0 вдвое больше), `ef_construction` — список кандидатов при вставке. Оба задаются при `CREATE INDEX`, и для других значений индекс перестраивают; `ef_construction` должен быть не меньше `2·m`.
> `hnsw.ef_search` — список кандидатов при поиске, меняется через `SET LOCAL` на запрос. Выше значение — выше recall и медленнее запрос.

> [!qard]- HNSW или IVFFlat: когда выбрать IVFFlat и почему его recall со временем падает?
> IVFFlat строится быстрее и легче по памяти. Он подходит для данных, загруженных пачкой и почти неизменных. HNSW лучше по speed-recall, строится на пустой таблице и терпит постоянные вставки.
> IVFFlat считает центры k-means один раз при построении, по выборке `lists · 50` строк (не меньше 10,000). Вставки идут в список с ближайшим старым центром и центры не двигают.
> Когда данные сдвигаются, списки разбалансируются, и те же `probes` находят меньше настоящих соседей. Лечится перестройкой индекса после сильного роста.

> [!qard]- Как построить HNSW-индекс на большой таблице в проде без простоя и почему построение бывает в разы медленнее ожидаемого?
> Через `CREATE INDEX CONCURRENTLY`: он берёт `SHARE UPDATE EXCLUSIVE` и не блокирует запись. Обычный `CREATE INDEX` с lock `SHARE` блокирует `INSERT`/`UPDATE`/`DELETE` на всё построение. Цена `CONCURRENTLY`: два прохода по таблице, дольше, нельзя внутри транзакции, при падении остаётся invalid-индекс.
> Медленно — когда граф не влез в `maintenance_work_mem`: pgvector пишет NOTICE `hnsw graph no longer fits into maintenance_work_mem`. Помогают больше памяти (не до исчерпания памяти сервера) и параллельные воркеры (`max_parallel_maintenance_workers`, с 0.6.0).
> В EF Core такой SQL выполняют с `suppressTransaction: true`, иначе миграция падает.

> [!qard]- Что дают `halfvec` и binary quantization, чем вы платите и как вернуть recall через re-rank?
> `halfvec` хранит 16-битные числа: вдвое меньше байт и лимит индекса 4,000 dims вместо 2,000. Индекс строят по выражению `embedding::halfvec(n)`, и запрос повторяет это выражение, иначе индекс не используется.
> Binary quantization оставляет бит на измерение: значения в индексе занимают примерно в 30 раз меньше (колонка с полными векторами остаётся для re-rank), но Hamming distance грубый.
> Поэтому берут кандидатов по Hamming (в примере README 20) и переупорядочивают по полным векторам (`<=>`, `LIMIT 5`). Сколько recall потеряли, показывает только замер.

> [!qard]- Как измерить recall ANN-индекса и подобрать `ef_search` или `probes`?
> Recall@k — доля пересечения ANN top-k и exact top-k. Exact получают в той же базе через `SET LOCAL enable_indexscan = off` в транзакции, на выборке реальных запросов.
> Перебирают `ef_search` (40, 80, 160…) при фиксированных `m`/`ef_construction`, меряют recall и p95, берут наименьшее значение с целевым recall и ставят его через `SET LOCAL`.
> Замер повторяют после роста данных, а `EXPLAIN (ANALYZE, BUFFERS)` подтверждает, что индекс вообще используется.

## Related

- [[Embeddings and Vector Search]] — хаб: ANN, recall, defaults, opclass, фильтры с ANN.
- [[Embedding Models]] — размерность и Matryoshka, на которой держится `subvector`.
- [[Chunking Strategies]] — сколько строк попадёт в индекс.
- [[Hybrid Search]] — стратегия фильтров и пустой выдачи.
- [[LLM Evaluation]] — recall@k и nDCG как качество поиска.
- [[Retrieval Metrics]] — метрики выдачи.
- [[LLM Quantization]] — quantization весов модели, другая тема.

## References

- pgvector README (v0.8.7): https://github.com/pgvector/pgvector/blob/v0.8.7/README.md
- pgvector source (v0.8.7): `src/hnsw.h`, `src/hnsw.c`, `src/hnswbuild.c`, `src/hnswutils.c`, `src/ivfbuild.c`, `src/ivfinsert.c`, `src/ivfutils.c` — https://github.com/pgvector/pgvector/tree/v0.8.7/src
- pgvector CHANGELOG: https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md
- Malkov & Yashunin, 2016 — Efficient and robust approximate nearest neighbor search using HNSW graphs: https://arxiv.org/abs/1603.09320
- PostgreSQL — CREATE INDEX: https://www.postgresql.org/docs/current/sql-createindex.html
- PostgreSQL — Explicit Locking: https://www.postgresql.org/docs/current/explicit-locking.html
- PostgreSQL — Progress Reporting: https://www.postgresql.org/docs/current/progress-reporting.html
- PostgreSQL — SET: https://www.postgresql.org/docs/current/sql-set.html
- PostgreSQL — Using EXPLAIN: https://www.postgresql.org/docs/current/using-explain.html
- Microsoft Learn — MigrationBuilder.Sql: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.migrations.migrationbuilder.sql
- Microsoft Learn — Managing migrations: https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/managing
- Npgsql EF Core — Indexes: https://www.npgsql.org/efcore/modeling/indexes.html
- pgvector-dotnet README: https://github.com/pgvector/pgvector-dotnet/blob/master/README.md
