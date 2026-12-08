---
publish: true
title: Ingestion Pipeline
created: 2026-12-07
modified: 2026-12-08T14:13:58.362Z
published: 2026-12-08T14:13:58.362Z
tags:
  - rag
  - embeddings
  - vector-search
  - data-pipeline
summary: "Путь документа от источника до индекса: parse, clean, chunk, embed, upsert; идемпотентная запись, удаления и свежесть, переиндексация всего pipeline по версии без простоя."
status: done
order: 5
prereqs:
  - "[[Chunking]]"
  - "[[Embedding Models]]"
  - "[[Idempotency]]"
---

> [!summary]
> Ingestion pipeline — offline-путь документа от источника до индекса: load, parse, clean, chunk, embed, upsert. Запись должна быть идемпотентной, видеть удаления и переиндексироваться по версии без простоя.
> Поиск не найдёт то, что ingestion потерял или оставил устаревшим, и эти ошибки молчат: исключений нет, просто выдача хуже.

Сквозной пример: help center туроператора — условия бронирования и отмены, памятки туристу, FAQ. Источники: CMS (Markdown и HTML) и PDF от партнёров. Ночной индексатор пишет в pgvector-таблицу `policy_chunks`.

## Pipeline Stages

Что происходит между «в CMS опубликовали новую памятку» и «ассистент её находит»?

`Ingestion pipeline` — offline-путь документа в индекс. Microsoft Learn описывает его как ETL: извлечь из источника, преобразовать (очистить, разрезать, обогатить, сменить формат), загрузить в базу или vector store. Retrieval в момент запроса видит только то, что записал этот путь.

```mermaid
flowchart LR
    L[Load<br/>байты + метаданные] --> P[Parse<br/>Markdown со структурой]
    P --> C[Clean<br/>текст без шума]
    C --> K[Chunk<br/>куски + путь заголовков]
    K --> E[Embed<br/>векторы батчами]
    E --> U[Upsert<br/>pgvector + tsvector]
```

Chunk описан в [[Chunking]]. Upsert пишет и вектор, и `tsvector` для full-text — его использует [[Hybrid Search]].

Каждая стадия ломается молча. Парсер вернул пустую строку, и документ просто исчез из поиска. Поэтому на каждой стадии считают: документов прочитано, chunks записано, пропущено по hash, ошибок. Документ с нулём chunks виден только в таком счётчике: в логе ошибок его нет.

В .NET эти стадии собирает Microsoft.Extensions.DataIngestion (preview): `IngestionPipeline<T>` связывает readers (load), processors (обогащение), chunkers (split) и writers (запись). Готовый `VectorStoreWriter<T>` сам считает embeddings.

`ProcessAsync` отдаёт результат по каждому документу. Один упавший документ не роняет весь прогон, ошибки разбирает вызывающий код.

Обычно ingestion запускает фоновый индексатор: `BackgroundService` по расписанию или по событию. Альтернатива — индексировать синхронно в запросе на сохранение. Изменение видно сразу, но сохранение документа теперь зависит от embedding API.

## Parsing and Cleaning

PDF с таблицей штрафов превратился в строку цифр без заголовков. На какой стадии его потеряли?

На parse. Это первая точка потерь. Типичная картина при извлечении plain text из PDF: таблица рассыпается в цифры, две колонки склеиваются построчно, заголовки теряют уровень. Исследование RAG над профессиональными документами показало, что низкая точность PDF parsing заметно бьёт по качеству ответов.

Цель parse — текст со структурой, обычно Markdown. Только тогда возможен structural chunking из [[Chunking]]. Инструменты:

- **MarkItDown** (Microsoft) — Python-утилита, конвертирует PDF, Word, Excel, HTML и другие форматы в Markdown.
- **Azure AI Document Intelligence**, layout-модель — извлекает таблицы и умеет отдавать результат в Markdown (`outputContentFormat=markdown`).
- В DataIngestion readers поставляются пакетами для MarkItDown и Markdig; reader для Document Intelligence пока только обещан.

Сканы без текстового слоя требуют ещё и OCR.

Clean убирает boilerplate: меню, футеры, cookie-баннеры, «Поделиться». Шум, повторённый в каждом chunk, делает все векторы похожими друг на друга. Запрос про отмену тура находит футер сайта. Здесь же нормализуют пробелы и Unicode.

Exact-дубли отсекают hash-ем нормализованного текста. Одна памятка на трёх страницах сайта иначе занимает три места в top-k.

Метаданные едут с каждым chunk. Без них нет фильтров, цитат в ответе ([[RAG]]) и удаления документа целиком.

```csharp
public sealed record PolicyChunkRow(
    string ChunkId,                  // $"{DocumentId}:{Ordinal}" — детерминированный ключ
    string DocumentId,               // без этого не удалить документ целиком
    int Ordinal,
    string Text,
    string HeadingPath,              // "Отмена > Групповые туры"
    string Language,
    DateTimeOffset SourceUpdatedAt,  // для лага свежести
    string ContentHash,              // hash документа: не изменился — пропускаем
    string PipelineVersion,          // парсер + chunking: сменился — пересчитать
    string[] AllowedRoles);          // кто может видеть этот chunk
```

PII вычищают до embed: вектор и текст chunk потом уходят в индекс и в промпт ([[PII Redaction]]).

Лучшая проверка parse и clean — глазами. Откройте 20 случайных chunks после прогона. Это быстрее любой метрики и сразу показывает рассыпанные таблицы и футеры.

## Idempotent Upsert

Индексатор упал на середине, его перезапустили — и теперь каждый раздел находится дважды. Почему?

Потому что запись не идемпотентна. `Idempotent` — повторный запуск даёт то же состояние, что и первый ([[Idempotency]]). Append-only `INSERT` с `Guid.NewGuid()` вместо ключа при каждом перезапуске добавляет второй комплект строк.

Первое правило — детерминированный ключ: chunk id = `document_id` + номер chunk. Тот же документ всегда даёт те же ids.

Второе правило — не делать лишнюю работу. Hash документа и версию pipeline сравнивают с сохранёнными до любых вызовов API:

```csharp
string hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(doc.NormalizedText)));
(string? storedHash, string? storedVersion) = await index.GetIndexedStateAsync(doc.Id, ct);
if (storedHash == hash && storedVersion == pipelineVersion)
    return; // ни текст, ни pipeline не менялись — ни одного вызова embedding API
```

На ночном прогоне меняется малая часть документов, и hash убирает почти всю работу.

Третье правило — заменять набор chunks документа целиком. После правки документ может дать меньше chunks. `INSERT ... ON CONFLICT (chunk_id) DO UPDATE` атомарно обновит совпавшие строки. Ему нужен unique index или constraint на `chunk_id`. Но хвостовые старые chunks он не тронет: было 12, стало 9 — три старых остались в поиске.

Поэтому делают `DELETE` по `document_id` и `INSERT` в одной транзакции:

```csharp
// embeddings для всех chunks документа — один batch-вызов
GeneratedEmbeddings<Embedding<float>> embeddings =
    await generator.GenerateAsync(chunks.Select(c => c.Text), cancellationToken: ct);

// ❌ BAD: случайный id, без транзакции
// перезапуск → второй комплект строк; правка документа → старые chunks рядом с новыми
for (int i = 0; i < chunks.Count; i++)
    await InsertChunkAsync(conn, null, Guid.NewGuid().ToString(), doc.Id, chunks[i], embeddings[i].Vector, ct);

// ✅ GOOD: детерминированный id, весь набор документа меняется в одной транзакции
await using NpgsqlTransaction tx = await conn.BeginTransactionAsync(ct);
await using (var delete = new NpgsqlCommand("DELETE FROM policy_chunks WHERE document_id = $1", conn, tx))
{
    delete.Parameters.AddWithValue(doc.Id);
    await delete.ExecuteNonQueryAsync(ct);
}
for (int i = 0; i < chunks.Count; i++)
    await InsertChunkAsync(conn, tx, $"{doc.Id}:{i}", doc.Id, chunks[i], embeddings[i].Vector, ct);
await tx.CommitAsync(ct); // до commit поиск видит старый набор, после — новый
```

`InsertChunkAsync` — обычный параметризованный `INSERT`; вектор передаётся типом из пакета Pgvector ([[Vector Search]]).

Read Committed (уровень транзакции в Npgsql по умолчанию) не показывает чужое незакоммиченное: поиск видит старый набор chunks или новый, пустоты между `DELETE` и `INSERT` нет.

В DataIngestion ту же замену включает `VectorStoreWriterOptions.IncrementalIngestion`: writer удаляет старые chunks документа после вставки новых.

Embed — батчами: `GenerateAsync` принимает список текстов и возвращает `GeneratedEmbeddings<Embedding<float>>`. Размер батча ограничен лимитом провайдера на токены в одном запросе.

Превышение rate limit возвращает 429. Нужны ретраи с backoff и ограничение параллелизма ([[LLM Operations]]). И чекпоинт — последний обработанный документ, чтобы перезапуск продолжал с места падения.

## Deletes and Freshness

Памятку сняли с сайта неделю назад, а ассистент всё ещё её цитирует. Откуда она?

Из индекса. Индексатор узнал об изменениях, но не об удалении. Есть три способа узнавать об изменениях:

| Способ | Удаления видит? | Цена |
|---|---|---|
| Полный re-scan источника | Да: сравнивает все ids | Дорого, растёт с корпусом |
| Watermark `updated_at > последний прогон` | **Нет**: удалённой строки в источнике больше нет | Дёшево |
| События / CDC | Да | Инфраструктура: outbox или logical replication |

CDC (change data capture) читает изменения из журнала базы. Например, Debezium для PostgreSQL построен на logical decoding. Он выдаёт событие на каждый `INSERT`, `UPDATE` и `DELETE`, а за delete-событием шлёт tombstone с тем же ключом. Для своей системы событий — [[Transactional Outbox]].

Удаления с watermark решают двумя способами:

1. **Soft delete в источнике.** CMS ставит `deleted_at` и обновляет `updated_at`. Строка попадает в выборку изменений, индексатор удаляет chunks по `document_id`.
2. **Reconciliation** — страховка. Раз в неделю: ids документов в индексе минус ids в источнике = удалить.

Изменение прав доступа — тоже update. Chunk с устаревшим `AllowedRoles` — это утечка, а не просто устаревший ответ. Смена ACL должна двигать `updated_at` так же, как правка текста.

Свежесть задают как SLA: «изменение видно в поиске через N минут». Меряют лаг — время от `updated_at` в источнике до записи chunk. Лаг растёт молча, когда индексатор отстаёт, поэтому на него ставят alert.

Массовые удаления нагружают HNSW-индекс. Как их обслуживать — в [[Vector Indexes]].

## Re-indexing and Versions

Поменяли PDF-парсер и размер chunks. Как переиндексировать 2 млн документов, чтобы поиск не видел смесь старого и нового?

Сначала понять, что поменялось. `Index version` = версия парсера + стратегия chunking + версия embedding-модели. Поля embedding version разобраны в [[Embedding Models]].

Здесь важно другое: новый парсер или chunking меняют **сами строки**. Другие chunk ids, другое число chunks на документ. Новая колонка в той же таблице тут не поможет, нужна новая таблица. Если вместе с ними меняется модель, то и размерность: а pgvector строит индекс только по строкам одной размерности.

Blue-green переиндексация:

1. Создать `policy_chunks_v2` рядом со старой таблицей.
2. Включить dual-write: новые изменения индексатор пишет в обе версии.
3. Backfill: прогнать весь корпус через новый pipeline в `policy_chunks_v2`.
4. Eval на golden set ([[Chunking#Evaluating Chunking]]). Метки ставят на разделы документа, а не на chunk ids: после перерезки старых ids больше нет.
5. Переключить чтение одним указателем.
6. Старую версию держать для отката, потом удалить.

Указатель — view или конфиг приложения:

```sql
-- поиск всегда читает policy_chunks_active; переключение версии — одна команда
CREATE OR REPLACE VIEW policy_chunks_active AS
SELECT chunk_id, document_id, text, embedding FROM policy_chunks_v2;
-- откат: та же команда с FROM policy_chunks
```

Простой view PostgreSQL разворачивает в запрос к базовой таблице, как будто его написали вручную. `CREATE OR REPLACE VIEW` требует тех же колонок с теми же типами в том же порядке. Если схема v2 другая, переключают конфигом приложения.

> [!warning] Unverified
> Что HNSW-индекс базовой таблицы используется при поиске через view, в документации PostgreSQL прямо не сказано. Проверьте `EXPLAIN` своего запроса через view перед переключением.

Отличие от миграции модели в хабе [[Vector Search]]: там три шага для одной колонки векторов. Здесь пересобирается весь pipeline, меняются строки, и нужен откат.

Backfill стоит денег: токены всего корпуса умножить на цену. Если не срочно, OpenAI Batch API принимает `/v1/embeddings` на 50% дешевле синхронного, но с окном выполнения 24 часа (на 2026-12-07).

Переиндексация бывает частичной. Поменяли только PDF-парсер — пересчитывают только PDF-документы со старым `PipelineVersion`. Поэтому пропуск по hash проверяет и версию: тот же текст, но другой парсер — документ надо пересчитать.

## Pitfalls & Trade-offs

1. **Append-only insert и случайные chunk ids.** Перезапуск после падения даёт дубли, правка документа оставляет «хвост» старых chunks. Детерминированные ids и замена набора документа в одной транзакции.
2. **Watermark по `updated_at` не видит удаления.** Удалённые документы остаются в индексе, пока их не удалят вручную. Soft delete или tombstones плюс reconciliation.
3. **Boilerplate в chunks.** Меню и футер есть в каждом векторе, и выдача «всё похоже на всё». Clean до chunk и 20 chunks глазами после каждого изменения парсера.
4. **Пересчитывать embeddings всего корпуса каждую ночь.** Выигрываете простоту: никакой логики изменений. Платите ценой API и временем прогона, которые растут с корпусом. Content hash убирает почти всю эту работу.
5. **Синхронная индексация при сохранении против фонового индексатора.** Синхронно — изменение видно сразу, но сохранение документа ждёт embedding API, и 429 ломает запись. Очередь или фоновый индексатор надёжнее, платите лагом свежести.

## In Production

Типичная ошибка. Ночной инкрементальный индексатор берёт документы с `updated_at > watermark`. Тур сняли с продажи, памятку удалили из CMS. Неделю ассистент цитирует условия снятого тура. Ошибок в логах нет, метрики индексатора стабильны.

Причина: удалённой строки нет в выборке изменений. Индексатор просто не узнал об удалении.

```csharp
// ❌ BAD: удалённая из CMS памятка не попадает в выборку — её chunks живут вечно
const string BadQuery =
    "SELECT id, body, updated_at FROM source_documents WHERE updated_at > $1";

// ✅ GOOD: CMS ставит deleted_at и двигает updated_at вместо DELETE
const string GoodQuery =
    "SELECT id, body, updated_at, deleted_at FROM source_documents WHERE updated_at > $1";

await foreach (PolicyDocument doc in source.GetChangedAsync(GoodQuery, watermark, ct))
{
    if (doc.DeletedAt is not null)
    {
        await index.DeleteDocumentAsync(doc.Id, ct); // DELETE FROM policy_chunks WHERE document_id = $1
        continue;
    }
    await index.ReplaceDocumentAsync(doc, ct);
}
```

Плюс еженедельная reconciliation на случай, если кто-то удалил строку в обход soft delete. Проверка: счётчик «документов в индексе, которых нет в источнике» равен нулю.

## Questions

> [!qard]- Из каких стадий состоит ingestion pipeline для RAG, и где каждая ломается молча?
> Load → parse → clean → chunk → embed → upsert.
> Parse теряет таблицы и структуру, clean оставляет boilerplate в каждом векторе, chunk режет таблицы, embed упирается в rate limits, upsert даёт дубли и не видит удалений.
> Исключений нет, падает только качество выдачи. Поэтому счётчики на каждой стадии и выборочная проверка chunks глазами.

> [!qard]- Индексатор упал на середине. Как сделать так, чтобы перезапуск не дал дублей и не пересчитал всё заново?
> Детерминированные chunk ids (`document_id` + номер) и замена набора chunks документа: `DELETE` по `document_id` + `INSERT` в одной транзакции.
> Read Committed не показывает незакоммиченное, поэтому поиск видит старый набор или новый.
> Чтобы не пересчитывать: content hash документа (не изменился — пропуск) и чекпоинт последнего обработанного документа.

> [!qard]- Как индексатор узнаёт об удалённых документах?
> Watermark по `updated_at` удалений не видит: строки в источнике больше нет.
> Варианты: soft delete с `deleted_at`, события или CDC с delete-событиями (Debezium), полный re-scan.
> Страховка в любом случае — reconciliation: ids в индексе минус ids в источнике. Смена прав доступа — тоже update, иначе утечка.

> [!qard]- Индексировать синхронно при сохранении документа или асинхронно? Что выигрываете и чем платите?
> Синхронно — изменение видно сразу, но сохранение зависит от embedding API: латентность и 429 ломают запись.
> Асинхронно (очередь, фоновый `BackgroundService`) — сохранение не зависит от API, ретраи спокойные, но есть лаг свежести.
> Обычно выбирают асинхронно и задают свежесть как SLA с alert на лаг.

> [!qard]- Вы меняете парсер и chunking. Как переиндексировать корпус без простоя и с возможностью отката?
> Blue-green: новая таблица `v2`, dual-write изменений, backfill, eval на golden set с метками на разделы, переключение чтения одним указателем (view или конфиг), старая версия для отката.
> Новая колонка не подходит: меняются сами строки — ids и число chunks.
> Backfill дорогой; если не срочно, batch API провайдера дешевле ценой окна в сутки.

## Related

- [[Vector Search]] — хаб: embeddings, pgvector в .NET, миграция модели в три шага.
- [[Chunking]] — методы разрезания и eval стратегии chunking.
- [[Embedding Models]] — версия embedding, dual-write колонки модели.
- [[Vector Indexes]] — HNSW, построение индекса и массовые удаления.
- [[Hybrid Search]] — зачем писать `tsvector` рядом с вектором.
- [[Full-Text Search]] — `tsvector` и BM25.
- [[RAG]] — цитаты и фильтры по метаданным.
- [[Retrieval Metrics]] — recall@k для eval новой версии.
- [[LLM Evaluation]] — golden sets.
- [[PII Redaction]] — очистка персональных данных до embed.
- [[LLM Operations]] — rate limits, ретраи, backoff.
- [[Idempotency]] — идемпотентность в общем виде.
- [[Transactional Outbox]] — надёжные события об изменениях.

## References

- Microsoft Learn — Data ingestion in .NET: https://learn.microsoft.com/en-us/dotnet/ai/conceptual/data-ingestion
- NuGet — Microsoft.Extensions.DataIngestion: https://www.nuget.org/packages/Microsoft.Extensions.DataIngestion
- Microsoft Learn — VectorStoreWriterOptions.IncrementalIngestion: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dataingestion.vectorstorewriteroptions.incrementalingestion
- Microsoft Learn — Worker services in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/workers
- Microsoft — MarkItDown: https://github.com/microsoft/markitdown
- Microsoft Learn — Document Intelligence layout model: https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/prebuilt/layout
- arXiv 2401.12599 — PDF parsing accuracy and RAG question answering: https://arxiv.org/abs/2401.12599
- PostgreSQL — INSERT (ON CONFLICT): https://www.postgresql.org/docs/current/sql-insert.html
- PostgreSQL — Transaction Isolation: https://www.postgresql.org/docs/current/transaction-iso.html
- PostgreSQL — Views and the Rule System: https://www.postgresql.org/docs/current/rules-views.html
- PostgreSQL — CREATE VIEW: https://www.postgresql.org/docs/current/sql-createview.html
- Microsoft Learn — SHA256.HashData: https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.sha256.hashdata
- Microsoft Learn — IEmbeddingGenerator.GenerateAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.iembeddinggenerator-2.generateasync
- Npgsql — NpgsqlConnection API: https://www.npgsql.org/doc/api/Npgsql.NpgsqlConnection.html
- Npgsql — NpgsqlTransaction API: https://www.npgsql.org/doc/api/Npgsql.NpgsqlTransaction.html
- OpenAI — Embeddings API reference: https://developers.openai.com/api/reference/resources/embeddings/methods/create
- OpenAI — Rate limits: https://developers.openai.com/api/docs/guides/rate-limits
- OpenAI — Batch API: https://developers.openai.com/api/docs/guides/batch
- Debezium — PostgreSQL connector: https://debezium.io/documentation/reference/stable/connectors/postgresql.html
- pgvector — README: https://github.com/pgvector/pgvector
