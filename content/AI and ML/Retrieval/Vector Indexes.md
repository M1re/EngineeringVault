---
publish: true
title: Vector Indexes
created: 2026-12-07
modified: 2026-12-08T14:13:58.362Z
published: 2026-12-08T14:13:58.362Z
tags:
  - pgvector
  - vector-search
  - postgresql
  - ann-index
summary: Как устроены HNSW и IVFFlat в pgvector, как строить индекс в проде без блокировки записи, как сжать индекс через halfvec и binary quantization и как измерить и настроить recall.
status: done
order: 6
prereqs:
  - "[[Vector Search]]"
---

> [!summary]
> Что такое HNSW и IVFFlat, их параметры, связка оператора с opclass и фильтры с ANN — в хабе [[Vector Search]].
> Здесь глубже (pgvector 0.8.7): как устроены граф и списки, как строить индекс в проде, как уменьшить его через `halfvec` и binary quantization и как подобрать recall замером.
> ANN-индекс молча меняет результаты, поэтому его параметры подбирают замером, а не на глаз.

## HNSW Internals

Почему HNSW находит ближайший тур среди миллиона векторов, посмотрев лишь малую их часть?

- `Layer` — слой графа. В слое 0 лежат все векторы, в каждом следующем — всё меньшая их часть.
- `Neighbour list` — связи узла внутри слоя: до `m` на верхних слоях, до `2·m` на слое 0.
- `Entry point` — узел на верхнем слое. С него начинается любой поиск и вставка.

Слой нового вектора выбирается случайно, и до каждого следующего слоя доходит примерно 1/m векторов. При `m = 16` до слоя 1 доходит каждый 16-й. Верхние слои редкие, и по ним поиск за несколько шагов попадает в нужную область.

Вставка: от entry point жадно спуститься до слоя нового узла, дальше искать соседей со списком кандидатов размера `ef_construction` и связать узел с лучшими. Поиск идёт тем же путём, а на слое 0 держит список размера `hnsw.ef_search`. Поэтому `LIMIT 100` при `ef_search = 40` может вернуть меньше 100 строк.

| Параметр | Где задаётся | Default | Что меняет | Чем платите |
|---|---|---|---|---|
| `m` | `CREATE INDEX ... WITH` | 16 | связи на узел | размер индекса и время построения |
| `ef_construction` | `CREATE INDEX ... WITH` | 64 | кандидаты при вставке | время построения и вставки |
| `hnsw.ef_search` | `SET LOCAL` в сессии | 40 | кандидаты при поиске | латентность запроса |

`m` и `ef_construction` фиксируются при построении: для других значений индекс перестраивают. `hnsw.ef_search` меняется на лету. `ef_construction` должен быть не меньше `2·m`, иначе pgvector не построит индекс.

Удалённые строки HNSW чистит при `VACUUM`, и на большом индексе это долго. README советует сначала `REINDEX INDEX CONCURRENTLY`, потом `VACUUM`.

## IVFFlat Internals

IVFFlat построили в день запуска на 5,000 туров, каталог вырос до 2 млн, и recall упал, хотя `probes` не меняли. Почему?

`Centroid` — центр кластера, средняя точка группы похожих векторов. `List` — строки, ближайшие к одному центру.

Построение:

1. Взять выборку строк таблицы.
2. Прогнать k-means и получить `lists` центров.
3. Каждую строку положить в список с ближайшим центром.

Запрос смотрит `probes` списков с ближайшими центрами. `probes = lists` даёт exact search.

Почему recall падает. Центры считаются один раз, при построении. Новая строка идёт в список с ближайшим старым центром, и центры не двигаются. Каталог вырос в 400 раз, а центры остались от первых 5,000 туров. Списки разбалансировались, и те же `probes` покрывают меньше настоящих соседей. Лекарство — перестроить индекс после сильного роста.

| | HNSW | IVFFlat |
|---|---|---|
| Построение | медленнее, больше памяти | быстрее, меньше памяти |
| Пустая таблица | можно | бесполезно: центры не из чего считать |
| Вставка | узел встраивается в граф | строка идёт в старый список |
| Ручка запроса | `hnsw.ef_search` | `ivfflat.probes` |

## Building Indexes in Production

`CREATE INDEX ... USING hnsw` на 5 млн векторов идёт третий час, а вставки висят. Что делать?

Память. HNSW строится намного быстрее, когда граф помещается в `maintenance_work_mem`. Если не помещается, pgvector пишет NOTICE `hnsw graph no longer fits into maintenance_work_mem`. Не поднимайте её до исчерпания памяти сервера. С 0.6.0 HNSW строится параллельно (`max_parallel_maintenance_workers`).

Блокировки — главное в проде:

- Обычный `CREATE INDEX` берёт lock `SHARE`: чтение идёт, а `INSERT`, `UPDATE`, `DELETE` ждут конца построения.
- `CREATE INDEX CONCURRENTLY` не мешает записи. Цена: два прохода по таблице, построение дольше.
- `CONCURRENTLY` нельзя запустить внутри транзакции.
- Если concurrent build упал, остаётся invalid-индекс. Его удаляют и строят заново.

```sql
SET maintenance_work_mem = '8GB';  -- пример: подбирайте под RAM сервера
CREATE INDEX CONCURRENTLY route_chunks_embedding_hnsw
    ON route_chunks USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
```

При массовой загрузке: сначала данные, потом индекс. Для HNSW это быстрее, для IVFFlat обязательно.

## Quantization: halfvec and Binary

Векторы на 3072 измерения не индексируются, а индекс на 1024 не влезает в RAM. Как уменьшить индекс без пересчёта embeddings?

Здесь quantization — сжатие векторов в индексе, а не весов модели (то — [[Model Adaptation#Quantization]]).

`halfvec` хранит числа в 16 битах: вдвое меньше байт и лимит индекса 4,000 измерений вместо 2,000. Колонка остаётся `vector`, а индекс строится по выражению. Запрос обязан повторить то же выражение, иначе индекс не используется.

```sql
CREATE INDEX ON route_chunks
    USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);

-- ❌ BAD: ORDER BY по исходной колонке — индекс по выражению не подходит, seq scan
SELECT id FROM route_chunks ORDER BY embedding <=> $1 LIMIT 10;
-- ✅ GOOD: то же выражение, что в индексе
SELECT id FROM route_chunks ORDER BY embedding::halfvec(3072) <=> $1::halfvec(3072) LIMIT 10;
```

Binary quantization оставляет 1 бит на число: значения в индексе почти в 32 раза меньше (32 бита → 1). Hamming distance по битам грубый, поэтому делают re-rank: взять кандидатов по битам, потом переупорядочить по полным векторам.

```sql
CREATE INDEX ON route_chunks
    USING hnsw ((binary_quantize(embedding)::bit(3072)) bit_hamming_ops);

SELECT id, title FROM (
    -- 1. Дёшево: 20 кандидатов по Hamming из индекса на битах
    SELECT id, title, embedding FROM route_chunks
    ORDER BY binary_quantize(embedding)::bit(3072) <~> binary_quantize($1)
    LIMIT 20
) AS candidates
ORDER BY embedding <=> $1 -- 2. re-rank полными векторами
LIMIT 5;
```

Сколько recall потеряно, показывает только замер.

## Measuring and Tuning Recall

Индекс включили, латентность упала в 20 раз. Как доказать, что он находит 95% соседей, а не 70%?

Recall индекса считают против exact search: доля общих id в ANN top-k и exact top-k. Это recall ANN, а не качество поиска ([[LLM Evaluation]]). Exact search получают в той же базе через `SET LOCAL enable_indexscan = off`. `SET LOCAL` действует только внутри транзакции.

```csharp
// sampleVector — embedding реального запроса из логов; k = 10;
// knnSql = "SELECT id FROM route_chunks ORDER BY embedding <=> $1 LIMIT 10";
// ExecuteAsync и ReadIdsAsync — наши helpers поверх NpgsqlCommand.
await using NpgsqlTransaction tx = await conn.BeginTransactionAsync(ct); // без неё SET LOCAL не действует
await ExecuteAsync(conn, tx, "SET LOCAL hnsw.ef_search = 80", ct);
List<long> annIds = await ReadIdsAsync(conn, tx, knnSql, sampleVector, ct);   // через HNSW
await ExecuteAsync(conn, tx, "SET LOCAL enable_indexscan = off", ct);
List<long> exactIds = await ReadIdsAsync(conn, tx, knnSql, sampleVector, ct); // exact search
await tx.CommitAsync(ct);
double recall = annIds.Intersect(exactIds).Count() / (double)k; // 0.9 = 9 из 10 соседей
```

Подбор `ef_search`:

1. На выборке реальных запросов для 40, 80, 160… измерить средний recall и p95 латентности.
2. Взять наименьшее значение с целевым recall.
3. Ставить его через `SET LOCAL` и перемерять после роста данных. Для IVFFlat так же подбирают `probes`.

Убедитесь, что индекс вообще работает: в `EXPLAIN (ANALYZE, BUFFERS)` должен быть `Index Scan using route_chunks_embedding_hnsw`, а не `Seq Scan` и `Sort`.

## Pitfalls & Trade-offs

1. **Индекс по выражению без того же выражения в запросе.** Индекс молча не используется, латентность растёт с таблицей. Проверяйте `EXPLAIN`.
2. **IVFFlat построен рано и не перестраивается.** Recall падает при тех же `probes`. Выигрываете быстрое построение и мало памяти, платите периодической перестройкой.
3. **Настройка без замера recall.** После снижения `ef_search` латентность отличная, а recall тихо падает.
4. **Массовые удаления на HNSW.** Vacuum большого индекса идёт долго. Лечат `REINDEX INDEX CONCURRENTLY` перед `VACUUM`: выигрываете быстрый vacuum, платите вторым построением индекса.

## In Production

Типичная ошибка. Каталог вырос до миллионов chunks, и команда добавляет HNSW обычной EF Core миграцией при деплое. EF Core обычно оборачивает миграцию в транзакцию. `CREATE INDEX` берёт lock `SHARE`, и запись chunks ждёт всё построение. Симптом: деплой висит десятки минут, запись падает по таймауту.

Если просто дописать `CONCURRENTLY`, миграция падает: `CREATE INDEX CONCURRENTLY cannot run inside a transaction block`. Исправление — `suppressTransaction: true`.

```csharp
public partial class AddRouteChunkHnswIndex : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        // ❌ BAD: Sql("CREATE INDEX ...") в транзакции миграции — INSERT ждут весь build
        // ✅ GOOD: CONCURRENTLY вне транзакции — запись идёт, пока строится индекс
        migrationBuilder.Sql(
            "CREATE INDEX CONCURRENTLY route_chunks_embedding_hnsw " +
            "ON route_chunks USING hnsw (embedding vector_cosine_ops)",
            suppressTransaction: true);
    }
}
```

Ещё одна ловушка: у Npgsql command timeout по умолчанию 30 секунд. Многочасовой build упадёт и оставит invalid-индекс. Поднимите timeout для миграций или стройте индекс отдельным шагом вне деплоя.

## Questions

> [!qard]- Как устроен HNSW и какой параметр можно менять без перестройки?
> Многослойный граф: в слое 0 все векторы, выше примерно 1/m от предыдущего. Поиск спускается сверху к соседям запроса.
> `m` (связи узла) и `ef_construction` (кандидаты при вставке) задаются при `CREATE INDEX`; для других значений индекс перестраивают.
> `hnsw.ef_search` меняется через `SET LOCAL`: выше — лучше recall, медленнее запрос.

> [!qard]- HNSW или IVFFlat, и почему recall IVFFlat со временем падает?
> IVFFlat строится быстрее и легче, подходит для данных, загруженных пачкой. HNSW лучше по speed-recall, строится на пустой таблице и терпит вставки.
> IVFFlat считает центры k-means один раз. Вставки идут в старые списки, и при росте данных те же `probes` находят меньше соседей. Лечится перестройкой.

> [!qard]- Как построить HNSW на большой таблице в проде без простоя?
> `CREATE INDEX CONCURRENTLY` не блокирует запись. Цена: два прохода, дольше, нельзя в транзакции, при падении остаётся invalid-индекс.
> Медленно, когда граф не влез в `maintenance_work_mem`; помогают память и параллельные воркеры.
> В EF Core — `suppressTransaction: true` и достаточный command timeout.

> [!qard]- Что дают `halfvec` и binary quantization, и чем вы платите?
> `halfvec` — вдвое меньше байт и лимит 4,000 измерений. Индекс по выражению, запрос обязан его повторить.
> Binary — бит на число, индекс почти в 32 раза меньше (32 бита → 1), но Hamming грубый. Берут кандидатов по битам и делают re-rank полными векторами.
> Потерю recall показывает только замер.

> [!qard]- Как измерить recall ANN-индекса и подобрать `ef_search`?
> Сравнить ANN top-k с exact top-k (`SET LOCAL enable_indexscan = off` в транзакции) на реальных запросах.
> Перебрать `ef_search`, мерить recall и p95, взять наименьшее значение с целевым recall.
> Повторять после роста данных и проверять `EXPLAIN`, что индекс используется.

## Related

- [[Vector Search]] — хаб: ANN, recall, defaults, opclass, фильтры с ANN.
- [[Embedding Models]] — размерность и Matryoshka.
- [[Chunking]] — сколько строк попадёт в индекс.
- [[Hybrid Search]] — стратегия фильтров и пустой выдачи.
- [[LLM Evaluation]] — recall@k и nDCG как качество поиска.
- [[Retrieval Metrics]] — метрики выдачи.
- [[Model Adaptation#Quantization]] — quantization весов модели, другая тема.

## References

- pgvector README (v0.8.7): https://github.com/pgvector/pgvector/blob/v0.8.7/README.md
- pgvector source (v0.8.7): `src/hnsw.h`, `src/hnsw.c`, `src/hnswbuild.c`, `src/hnswutils.c`, `src/ivfbuild.c`, `src/ivfinsert.c`, `src/ivfutils.c` — https://github.com/pgvector/pgvector/tree/v0.8.7/src
- pgvector CHANGELOG: https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md
- Malkov & Yashunin, 2016 — Efficient and robust approximate nearest neighbor search using HNSW graphs: https://arxiv.org/abs/1603.09320
- PostgreSQL — CREATE INDEX: https://www.postgresql.org/docs/current/sql-createindex.html
- PostgreSQL — Explicit Locking: https://www.postgresql.org/docs/current/explicit-locking.html
- PostgreSQL — SET: https://www.postgresql.org/docs/current/sql-set.html
- PostgreSQL — Using EXPLAIN: https://www.postgresql.org/docs/current/using-explain.html
- Microsoft Learn — MigrationBuilder.Sql: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.migrations.migrationbuilder.sql
- Microsoft Learn — Managing migrations: https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/managing
- Npgsql EF Core — Indexes: https://www.npgsql.org/efcore/modeling/indexes.html
