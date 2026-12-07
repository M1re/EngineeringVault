---
publish: true
title: Semantic Caching
created: 2026-12-07
modified: 2026-12-07T14:44:31.228Z
published: 2026-12-07T14:44:31.228Z
tags:
  - llm
  - caching
  - llm-cost
  - vector-search
summary: "Semantic cache изнутри: как работает lookup по embedding, как выбрать и доказать порог похожести, как изолировать и инвалидировать записи, на чём строить в .NET и как безопасно включить."
status: done
---

> [!summary]
> Exact cache, сравнение трёх кэшей и главный риск («Италия зимой» ≈ «Италия летом») уже разобраны в [[LLM in Production]].
> Здесь механика semantic cache: как идёт lookup, как выбрать порог и доказать, что он не отдаёт чужие ответы, как изолировать и инвалидировать записи, чем его строить и как выкатить.

Сквозной пример — учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Пользователь пишет «винный тур по Италии до \$4 500», LLM разбирает запрос в структурированные фильтры: свежий разбор ≈ 2 s, повтор из exact cache 10–60 ms. Вопрос заметки: поможет ли semantic cache перед этим шагом или перед финальным ответом и что при этом сломается.

## Lookup and Store

Exact cache почти не попадает: пользователи пишут один и тот же запрос разными словами. Как поймать перефраз?

Semantic cache ищет ответ по близости embedding запроса, а не по равенству ключа (exact cache — в [[LLM in Production]]). `<=>` в pgvector возвращает cosine **distance**, similarity = 1 − distance. Меньше distance — ближе запросы; подробно — в [[Embeddings and Vector Search]].

Один lookup по шагам:

1. Нормализовать текст: trim, lower case.
2. Получить embedding через `IEmbeddingGenerator`.
3. Найти ближайшую запись, **top-1**, только внутри partition (раздел Scope and Isolation).
4. Сравнить distance с порогом.
5. Попадание: вернуть сохранённый ответ с пометкой hit (зачем — в [[LLM in Production]]). Промах: вызвать LLM и сохранить текст запроса, embedding, ответ, поля partition, `created_at`, `expires_at` и id источников ответа.

В .NET это `DelegatingChatClient`: его `GetResponseAsync` — `virtual`. `GenerateVectorAsync` возвращает `ReadOnlyMemory<float>`; хранилище оборачивает его в `Pgvector.Vector` и передаёт параметром Npgsql. Попадание — это ровно `nearest.Distance <= maxCosineDistance`, больше ничего.

```csharp
// ISemanticCacheStore и CachePartition — иллюстративные типы заметки поверх pgvector (SQL — ниже)
public sealed record CacheMatch(string Answer, double Distance) { public ChatResponse ToResponse() => new(new ChatMessage(ChatRole.Assistant, Answer)) { AdditionalProperties = new() { ["semantic_cache_hit"] = true } }; }

public sealed class SemanticCachingChatClient(
    IChatClient inner, IEmbeddingGenerator<string, Embedding<float>> embedder,
    ISemanticCacheStore store, Func<CachePartition> currentPartition, double maxCosineDistance)
    : DelegatingChatClient(inner)
{
    public override async Task<ChatResponse> GetResponseAsync(
        IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default)
    {
        string query = messages.Last(m => m.Role == ChatRole.User).Text.Trim().ToLowerInvariant();
        ReadOnlyMemory<float> vector = await embedder.GenerateVectorAsync(query, cancellationToken: cancellationToken);
        CachePartition partition = currentPartition(); // tenant, locale, версия промпта
        CacheMatch? nearest = await store.FindNearestAsync(partition, vector, cancellationToken);
        if (nearest is not null && nearest.Distance <= maxCosineDistance)
            return nearest.ToResponse(); // hit: модель не вызывается

        // Промах: уже заплатили за embedding и поиск, теперь платим за модель
        ChatResponse response = await base.GetResponseAsync(messages, options, cancellationToken);
        string answer = response.Messages.LastOrDefault()?.Text ?? "";
        if (response.FinishReason == ChatFinishReason.Stop && answer.Length > 0) // обрезанное и пустое не кэшируем
            await store.SaveAsync(partition, query, vector, answer, cancellationToken);
        return response;
    }
}
```

Промах теперь **дороже**, чем без кэша: каждый запрос платит за embedding и vector search. Наша арифметика (не из источника): экономия на запрос ≈ hit rate × цена вызова LLM − (цена embedding + lookup) − hit rate × false-hit rate × цена неверного ответа (false-hit rate — доля ложных среди попаданий, как в подборе порога ниже). Кэш с 5% попаданий легко делает систему медленнее и не дешевле.

Подходят самостоятельные, повторяющиеся, не личные вопросы: FAQ, разбор строки поиска. Не подходят ходы диалога: «а подешевле?» без истории ничего не значит. Кэшируют только переписанный самостоятельный запрос ([[Query Rewriting and Expansion]]). В Azure APIM для этого есть `max-message-count`: после заданного числа сообщений диалога кэш пропускается.

## Similarity Threshold and False Hits

«Тур по Италии до $4 500» и «тур по Италии до $1 500» — почти одинаковые векторы. Где провести черту?

У каждого запроса три исхода. **True hit:** тот же вопрос — верный ответ. **False hit:** другой вопрос — чужой ответ. **Missed hit:** тот же вопрос — лишний вызов LLM.

Мягче порог — больше попаданий и больше ложных; строже — больше missed hits. Ошибки несимметричны: missed hit стоит центы и секунды, а false hit показывает неверный ответ с полной уверенностью. Microsoft прямо предупреждает, что semantic cache может вернуть неверный, устаревший или небезопасный ответ. Поэтому порог выбирают по **бюджету ложных попаданий**, а не по hit rate.

Где embedding слабы. Большинство retrieval-моделей не учитывают отрицание. 13 популярных embedding-моделей плохо передают числа, по крайней мере на финансовых данных. Месяцы и сезоны — опасение самого проекта («Италия зимой» ≈ «Италия летом»); общего источника про даты нет, так что проверяйте на hard negatives своего набора.

Порог подбирают офлайн:

1. Собрать пары запросов из реальных логов и разметить: перефраз или нет.
2. Добавить hard negatives — те же слова, другой бюджет или месяц.
3. Для каждого кандидата порога посчитать hit rate и false-hit rate.
4. Взять самый мягкий порог, который укладывается в бюджет.

```csharp
// Distance — от запроса до ближайшей записи кэша; IsSameQuestion — разметка человеком
public sealed record LabeledPair(double Distance, bool IsSameQuestion);

var best = Enumerable.Range(1, 30).Select(i => i * 0.01) // кандидаты 0.01..0.30
    .Select(t => (MaxDistance: t, Hits: pairs.Where(p => p.Distance <= t).ToList()))
    .Select(c => (c.MaxDistance,
        HitRate: c.Hits.Count / (double)pairs.Count,
        FalseHitRate: c.Hits.Count == 0 ? 0 : c.Hits.Count(p => !p.IsSameQuestion) / (double)c.Hits.Count))
    .Where(t => t.FalseHitRate <= 0.01) // бюджет 1% — иллюстрация, свой бюджет задаёт продукт
    .MaxBy(t => t.HitRate);
```

Единицы порога у каждого инструмента свои:

- pgvector `<=>` — cosine distance. По исходному коду pgvector similarity ограничивается \[-1, 1], а `<=>` = 1 − similarity, то есть 0..2 для типа `vector`.
- Azure APIM `score-threshold` — от 0.0 до 1.0, меньше = строже; Microsoft советует начать с 0.05, выше 0.2 возможны несовпадения.
- RedisVL `distance_threshold` — Redis cosine distance 0–2, меньше = строже, по умолчанию 0.1.
- Redis LangCache принимает similarity, в примерах 0.9; по описанию RedisVL это шкала 0–1, где больше = строже.

```csharp
// ❌ BAD: 0.85 взяли из статьи как similarity, а <=> вернул distance
if (match.Distance > 0.85) return match.ToResponse(); // hit только когда ближайшая запись далеко: перефразы промахиваются, чужие вопросы получают её ответ

// ✅ GOOD: порог в единицах distance, из подбора на своём наборе; единица — в имени
if (match.Distance <= maxCosineDistance) return match.ToResponse();
```

Порог принадлежит embedding-модели: новая модель — другие distance, порог подбирают заново, кэш очищают. Один глобальный порог — известная слабость: vCache учит отдельный порог для каждой записи кэша под заданную границу ошибки.

## Scope and Isolation

Semantic cache отдал пользователю B ответ, сгенерированный для пользователя A. Как это случилось?

Попадание видит только текст, превращённый в embedding. Tenant, пользователь, язык, модель, версия промпта, набор tools, дата для vector search невидимы. Поэтому эти поля идут в **partition**: точный фильтр, который применяется до поиска ближайшего, а не в текст.

Поля partition: tenant (для личных ответов ещё и пользователь), locale, модель и версия промпта, embedding-модель, структурные фильтры из запроса — бюджет, месяц, страна (см. In Production).

```sql
-- partition — точный фильтр; порог проверяет код на distance
SELECT answer, embedding <=> $1 AS distance FROM llm_semantic_cache
WHERE tenant_id = $2 AND prompt_version = $3 AND expires_at > now()
ORDER BY embedding <=> $1 LIMIT 1;
```

Индекс используется только при `ORDER BY` по оператору расстояния по возрастанию и `LIMIT`. Порог в SQL не пишут: top-1 берут всегда, решение принимает код.

Senior-деталь про pgvector. С HNSW фильтр `WHERE` применяется **после** сканирования индекса: при условии на 10% строк и `hnsw.ef_search` = 40 остаётся в среднем 4 строки. Маленький tenant может не найти свою ближайшую запись среди 40 чужих кандидатов, и кэш промахнётся там, где должен попасть. Варианты: iterative index scans (pgvector 0.8.0+), частичный индекс или отдельная таблица для крупного tenant, точный перебор для маленькой таблицы. Детали — в [[pgvector Indexes]].

В общий semantic cache не кладут личные ответы, ответы на живых данных (цены, наличие мест) без инвалидации по источнику, ответы агентов, чьи tools что-то меняют, и ответы, не прошедшие проверки.

## Invalidation and Freshness

Утром цены туров обновились, а кэш до вечера отдаёт старые. Как удалить запись, которую находят по похожести?

Удалить «по ключу» нельзя: никто не знает, какие будущие запросы попадут в эту запись. Инвалидируют по тому, от чего зависит ответ:

1. **TTL.** Колонка `expires_at`; в APIM store-политика принимает `duration` — TTL в секундах. TTL же ограничивает размер: хранилище растёт с каждым промахом, и в Postgres истёкшие записи удаляют периодическим `DELETE`.
2. **Версии в partition.** Модель, версия промпта, embedding-модель, версия каталога. Релиз делает старые записи недостижимыми, TTL потом их удаляет.
3. **По источнику.** Запись хранит id туров, на которых построен ответ. Тур изменился — удаляем записи с ним.

```sql
DELETE FROM llm_semantic_cache WHERE source_tour_ids && ARRAY[$1];
```

`&&` в Postgres проверяет, есть ли у массивов общие элементы, и встроенный GIN operator class `array_ops` его поддерживает. GIN-индекс на `source_tour_ids` делает такой DELETE дешёвым.

У готовых инструментов свои механизмы. LangCache удаляет записи по `attributes`, а вызов без `attributes` удаляет весь кэш без возможности отката. В RedisVL `ttl` по умолчанию `None`, а `refresh_ttl_on_hit` = `True`. Даже с TTL горячая запись живёт вечно: каждое попадание продлевает её срок. Для цен это ровно та запись, которую нужно убить.

Cache poisoning: один плохой или внедрённый ответ получает каждый похожий запрос весь TTL. Сохраняйте только ответы, прошедшие проверки: `FinishReason` = `Stop`, не пустые, валидные. Атаки — в [[LLM Security]] и [[Prompt Injection]].

## Tools and Rollout

Строить semantic cache на pgvector самим или брать готовый? И как включить его, не сломав поиск?

В Microsoft.Extensions.AI есть только exact cache: абстрактный `CachingChatClient` и `DistributedCachingChatClient`. Semantic-клиента нет (на 2026-12-07). `SemanticRoutingChatClient` — не кэш, а experimental router: он выбирает клиента по похожести на примеры фраз. Поэтому в .NET пишут свой `DelegatingChatClient` поверх `IEmbeddingGenerator` и vector store и регистрируют его через extension-метод `Use*`.

| (на 2026-12-07) | Где работает | Кто считает embedding | Порог | Изоляция |
|---|---|---|---|---|
| Свой на pgvector | ваше приложение | ваш `IEmbeddingGenerator` | ваш код на `<=>`, distance 0..2 | колонки в `WHERE` |
| RedisVL `SemanticCache` (Python) | библиотека над Redis | vectorizer, по умолчанию `HFTextVectorizer` | `distance_threshold`, 0–2, по умолчанию 0.1 | `filterable_fields` |
| Redis LangCache (preview) | managed-сервис, REST API и SDK | сам сервис | similarity, в примерах 0.9 | `attributes` |
| Azure APIM `llm-semantic-cache-lookup` + `-store` | шлюз | backend из `embeddings-backend-id` | `score-threshold` 0.0–1.0, меньше = строже | `vary-by` |

APIM хранит записи в «a configured external cache», и lookup обязательно идёт в паре со store-политикой. Сбой lookup не даёт ошибки, поэтому Microsoft советует ставить `rate-limit` сразу после lookup: упал кэш — весь трафик идёт в модель. GPTCache (Python, open source) активно не развивают: новые API и модели не добавляют, последний релиз 0.1.44 вышел 2024-08-01.

Выкатка в shadow mode:

1. Кэш делает lookup и логирует несостоявшееся попадание с его distance.
2. LLM всё равно вызывается, пользователь получает свежий ответ.
3. Ответ из кэша сравнивают со свежим: выборка для человека или [[LLM-as-a-Judge]].
4. Попадания начинают отдавать, только когда false-hit rate на живом трафике укладывается в бюджет.

Метрики после запуска: hit rate, false-hit rate по выборке, добавленная latency пути промаха (p95), сэкономленные \$ (попадания помечены — см. [[LLM in Production]]), гистограмма distance у попаданий рядом с порогом. Kill switch — флаг, который выключает отдачу попаданий, но оставляет логирование.

## Pitfalls & Trade-offs

1. **Порог из статьи в чужих единицах.** Similarity вместо distance или `score-threshold` APIM вместо cosine distance pgvector. `distance > 0.85` засчитывает hit, только когда ближайшая запись далеко: настоящие перефразы промахиваются, а несвязанные запросы получают чужой ответ.
2. **Нет partition по tenant, пользователю и версии промпта.** Выигрыш общего кэша: больше попаданий. Цена: чужие и устаревшие ответы.
3. **Попадания на деталях.** Числа, месяцы, отрицание: «до $4 500» получает результат для «до $1 500». Лечится точными фильтрами в partition, а не более строгим порогом.
4. **Кэш на нагрузке без повторов.** Каждый запрос платит за embedding и поиск, и при малом hit rate latency и стоимость растут. Измерьте долю повторов по логам до постройки.
5. **Сменили embedding-модель, кэш оставили.** Та же размерность, ошибки нет, distance — мусор. Новая модель = новый кэш и новый подбор порога.
6. **Сохранили отравленный или непроверенный ответ.** Его получает каждый похожий запрос весь TTL, а в RedisVL горячая запись ещё и продлевает себе жизнь.

## In Production

Типичная ошибка, не код проекта: учебный проект semantic cache отложил из-за риска ложных попаданий, поэтому случай условный. Semantic cache стоит перед финальным ответом поиска туров. Ключ — embedding сырого текста запроса, partition — только locale. Симптом: на «винный тур по Италии до \$1 500» пользователи видят туры дороже бюджета, а лог distance показывает, что эти попадания лежат под порогом.

Причина: embedding целого предложения почти не двигается, когда меняется только число. Бюджет в partition не входит, и запрос с другим бюджетом находит чужую запись.

Исправление: сначала разобрать запрос, потом искать. Проект уже разбирает запрос в структурированные фильтры. Извлечённые фильтры (страна, месяц, диапазон бюджета) идут в partition как точный hash, а embedding считают только от свободного остатка («винный»).

```sql
-- ❌ BAD: бюджет и месяц живут только в embedding полного текста
SELECT answer, embedding <=> $1 AS distance FROM llm_semantic_cache
WHERE locale = $2 ORDER BY embedding <=> $1 LIMIT 1;
-- ✅ GOOD: $3 — hash разобранных фильтров; $1 — embedding только остатка («винный»)
SELECT answer, embedding <=> $1 AS distance FROM llm_semantic_cache
WHERE locale = $2 AND filters_hash = $3 ORDER BY embedding <=> $1 LIMIT 1;
```

Результат: ложные попадания по бюджету и месяцу исчезают, hit rate падает. Это та же сделка, от которой проект пока отказался, отложив semantic cache.

## Questions

> [!qard]- Спроектируйте semantic cache для AI-поиска: что эмбеддите, что кладёте в запись, что происходит на промахе?
> Эмбеддят нормализованный самостоятельный запрос; в диалоге — переписанный, а не последнюю реплику. Lookup — top-1 внутри partition, попадание — distance не выше порога.
> Запись: текст запроса, embedding, ответ, поля partition, `expires_at`, id источников. На промахе вызывают LLM и сохраняют только полный проверенный ответ. Промах дороже, чем без кэша, на embedding и поиск, поэтому кэш окупается только при заметной доле повторов.

> [!qard]- Как выбрать порог похожести и как доказать, что он не отдаёт чужие ответы?
> Офлайн: размеченные пары из логов с hard negatives (другой бюджет, месяц, отрицание). Для каждого порога считают hit rate и false-hit rate и берут самый мягкий порог в бюджете ложных попаданий.
> Доказательство на живом трафике — shadow mode: lookup логирует, LLM всё равно отвечает, ответы сравнивают выборкой или judge-моделью.
> Порог привязан к embedding-модели и единицам инструмента: distance pgvector, `score-threshold` APIM и similarity LangCache — разные шкалы.

> [!qard]- Почему semantic cache может отдать пользователю чужой или устаревший ответ, и как изолировать записи?
> Похожесть видит только текст в embedding; tenant, пользователь, язык, версия промпта и дата в нём не участвуют. Их выносят в partition — точный фильтр до поиска ближайшего (`vary-by` в APIM, `attributes` в LangCache).
> С HNSW в pgvector фильтр применяется после индекса, и маленький tenant может не найти свою запись; помогают iterative scans или отдельный индекс. Цена partition: меньше попаданий.

> [!qard]- Цены в каталоге изменились (или сменили embedding-модель). Как инвалидировать semantic cache?
> По ключу удалить нельзя, удаляют по зависимостям: TTL, версии в partition (промпт, модель, каталог) и id источников в записи — `DELETE ... WHERE source_tour_ids && ARRAY[...]`.
> Смена embedding-модели — новый кэш и новый порог: старые векторы несравнимы с новыми, а при той же размерности ошибки не будет.
> Ловушка: продление TTL на каждом попадании (по умолчанию в RedisVL) держит горячую устаревшую запись вечно.

> [!qard]- Когда semantic cache не стоит включать вообще?
> Когда запросы редко повторяются: каждый запрос платит за embedding и поиск, и система становится медленнее и не дешевле. Когда ответы личные или зависят от живых данных без инвалидации или от истории диалога.
> Когда ответ зависит от деталей, которые embedding плохо различает (числа, отрицание), и их нельзя вынести в точные фильтры. Сначала измерьте долю повторов по логам.

> [!qard]- Как безопасно выкатить semantic cache в прод и какие метрики смотреть?
> Shadow mode: lookup и лог distance, но ответ всегда от LLM; ответы сравнивают выборкой; отдачу включают, когда false-hit rate в бюджете. Kill switch выключает отдачу и оставляет логи.
> Метрики: hit rate, false-hit rate по выборке, p95 добавленной latency на промахе, сэкономленные \$ с помеченными попаданиями, гистограмма distance у порога.
> В APIM сбой lookup не даёт ошибки, поэтому за lookup ставят rate limit: упавший кэш отправит весь трафик в модель.

## Related

- [[LLM in Production]] — exact cache, сравнение трёх кэшей, учёт \$ и флаг попадания.
- [[Embeddings and Vector Search]] — distance и similarity, несравнимость векторов разных моделей.
- [[pgvector Indexes]] — HNSW, post-filtering, iterative scans.
- [[Embedding Models]] — выбор и версионирование embedding-модели.
- [[Query Rewriting and Expansion]] — самостоятельный запрос из диалога.
- [[Query Understanding]] — разбор запроса в структурированные фильтры.
- [[LLM-as-a-Judge]] и [[LLM Evaluation]] — сравнение ответов в shadow mode.
- [[LLM Security]], [[Prompt Injection]] — отравление кэша.
- [[PII Redaction]] — тексты запросов в хранилище кэша.

## References

- Microsoft Learn — IChatClient (pipeline, caching, routing): https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
- Microsoft Learn — Microsoft.Extensions.AI namespace: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai
- Microsoft Learn — DelegatingChatClient.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.delegatingchatclient.getresponseasync
- Microsoft Learn — GenerateVectorAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embeddinggeneratorextensions.generatevectorasync
- Microsoft Learn — Azure APIM llm-semantic-cache-lookup policy: https://learn.microsoft.com/en-us/azure/api-management/llm-semantic-cache-lookup-policy
- Microsoft Learn — Azure APIM llm-semantic-cache-store policy: https://learn.microsoft.com/en-us/azure/api-management/llm-semantic-cache-store-policy
- pgvector README: https://github.com/pgvector/pgvector
- pgvector source, cosine\_distance: https://github.com/pgvector/pgvector/blob/master/src/vector.c
- pgvector-dotnet, Vector: https://github.com/pgvector/pgvector-dotnet/blob/master/src/Pgvector/Vector.cs
- PostgreSQL — Array functions and operators: https://www.postgresql.org/docs/current/functions-array.html
- PostgreSQL — GIN indexes: https://www.postgresql.org/docs/current/gin.html
- Redis — RedisVL LLM cache API: https://redis.io/docs/latest/develop/ai/redisvl/api/cache/
- Redis — LangCache: https://redis.io/docs/latest/develop/ai/langcache/
- Redis — LangCache API examples: https://redis.io/docs/latest/develop/ai/langcache/api-examples/
- GPTCache: https://github.com/zilliztech/GPTCache
- GPTCache on PyPI: https://pypi.org/project/gptcache/
- Schroeder et al. — vCache: Verified Semantic Prompt Caching (arXiv 2502.03771): https://arxiv.org/abs/2502.03771
- NevIR, EACL 2024 (arXiv 2305.07614): https://arxiv.org/abs/2305.07614
- Revealing the Numeracy Gap: An Empirical Investigation of Text Embedding Models (arXiv 2509.05691): https://arxiv.org/abs/2509.05691
- MongoDB / Voyage AI — Migrate to a new embedding model: https://www.mongodb.com/docs/voyageai/tutorials/migrate-embedding-model/
