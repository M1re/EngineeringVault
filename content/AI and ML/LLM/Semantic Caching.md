---
publish: true
title: Semantic Caching
created: 2026-12-07
modified: 2026-12-08T14:13:58.360Z
published: 2026-12-08T14:13:58.360Z
tags:
  - llm
  - caching
  - llm-cost
  - vector-search
summary: "Semantic cache изнутри: как работает lookup по embedding, как выбрать и доказать порог похожести, как изолировать и инвалидировать записи, на чём строить в .NET и как безопасно включить."
status: done
order: 16
prereqs:
  - "[[LLM Operations]]"
  - "[[Vector Search]]"
---

> [!summary]
> Semantic cache отдаёт сохранённый ответ LLM на похожий, а не только на тот же запрос. Он ловит перефразы, но может отдать чужой ответ («Италия зимой» ≈ «Италия летом»).
> Вся работа — в пороге, изоляции записей и инвалидации. Exact cache и сравнение трёх кэшей — в [[LLM Operations]].

Сквозной пример — учебный проект: AI-поиск по каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Пользователь пишет «винный тур по Италии до \$4 500». Вопрос: поможет ли semantic cache и что он сломает.

## Lookup and Store

Exact cache почти не попадает: пользователи пишут один запрос разными словами. Как поймать перефраз?

Semantic cache ищет ответ по близости embedding запроса, а не по равенству ключа. `<=>` в pgvector возвращает cosine **distance**: меньше — ближе ([[Vector Search]]).

Один lookup:

1. Нормализовать текст: trim, lower case.
2. Получить embedding через `IEmbeddingGenerator`.
3. Найти ближайшую запись, **top-1**, только внутри partition.
4. Distance не выше порога — попадание, вернуть ответ с пометкой hit.
5. Промах — вызвать LLM и сохранить запрос, embedding, ответ, partition, `expires_at` и id источников.

В .NET это свой `DelegatingChatClient`:

```csharp
public sealed class SemanticCachingChatClient(
    IChatClient inner, IEmbeddingGenerator<string, Embedding<float>> embedder,
    ISemanticCacheStore store, Func<CachePartition> currentPartition, double maxCosineDistance)
    : DelegatingChatClient(inner)
{
    public override async Task<ChatResponse> GetResponseAsync(
        IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default)
    {
        string query = messages.Last(m => m.Role == ChatRole.User).Text.Trim().ToLowerInvariant();
        var vector = await embedder.GenerateVectorAsync(query, cancellationToken: cancellationToken);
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

Промах теперь **дороже и медленнее**, чем без кэша: каждый запрос платит за embedding и vector search. Кэш с 5% попаданий делает систему медленнее, а экономия почти нулевая.

Подходят самостоятельные, повторяющиеся, не личные вопросы: FAQ, разбор строки поиска. Ходы диалога не подходят: «а подешевле?» без истории ничего не значит. Кэшируют только переписанный самостоятельный запрос ([[Query Rewriting]]).

## Similarity Threshold

«Тур по Италии до \$4 500» и «до \$1 500» — почти одинаковые векторы. Где провести черту?

Исходов три. **True hit:** тот же вопрос, верный ответ. **False hit:** другой вопрос, чужой ответ. **Missed hit:** тот же вопрос, лишний вызов LLM.

Ошибки несимметричны. Missed hit стоит центы. False hit показывает неверный ответ с полной уверенностью. Поэтому порог выбирают по **бюджету ложных попаданий**, а не по hit rate.

Embedding слабы на деталях: отрицание, числа, месяцы. Проверяйте их на hard negatives своего набора.

Порог подбирают офлайн:

1. Собрать пары запросов из логов и разметить: перефраз или нет.
2. Добавить hard negatives — те же слова, другой бюджет или месяц.
3. Для каждого порога посчитать hit rate и false-hit rate.
4. Взять самый мягкий порог в бюджете ложных попаданий.

Единицы порога у инструментов разные. pgvector `<=>` — distance, меньше = строже. Azure APIM `score-threshold` — от 0 до 1, меньше = строже. Redis LangCache — similarity, больше = строже.

```csharp
// ❌ BAD: 0.85 взяли из статьи как similarity, а <=> вернул distance
if (match.Distance > 0.85) return match.ToResponse(); // перефразы промахиваются, чужие вопросы попадают

// ✅ GOOD: порог в единицах distance, подобран на своём наборе
if (match.Distance <= maxCosineDistance) return match.ToResponse();
```

Порог принадлежит embedding-модели. Новая модель — новые distance, новый порог и пустой кэш.

## Scope and Isolation

Semantic cache отдал пользователю B ответ, сгенерированный для A. Как?

Похожесть видит только текст в embedding. Tenant, пользователь, язык, версия промпта, модель в нём не участвуют. Эти поля идут в **partition**: точный фильтр до поиска ближайшего.

```sql
SELECT answer, embedding <=> $1 AS distance FROM llm_semantic_cache
WHERE tenant_id = $2 AND prompt_version = $3 AND expires_at > now()
ORDER BY embedding <=> $1 LIMIT 1;
```

Порог в SQL не пишут: top-1 берут всегда, решение принимает код.

С HNSW в pgvector фильтр `WHERE` применяется **после** сканирования индекса. Маленький tenant может не найти свою запись среди чужих кандидатов, и кэш промахнётся. Помогают iterative index scans (pgvector 0.8.0+) или отдельный индекс ([[Vector Indexes]]).

В общий кэш не кладут личные ответы, ответы на живых данных (цены, места) без инвалидации и ответы, не прошедшие проверки.

## Invalidation

Утром цены обновились, а кэш до вечера отдаёт старые. Как удалить запись, которую находят по похожести?

По ключу нельзя: неизвестно, какие запросы в неё попадут. Инвалидируют по зависимостям:

1. **TTL** — колонка `expires_at`. Он же ограничивает размер хранилища.
2. **Версии в partition** — модель, промпт, embedding-модель, каталог. Релиз делает старые записи недостижимыми.
3. **По источнику** — запись хранит id туров, на которых построен ответ.

```sql
DELETE FROM llm_semantic_cache WHERE source_tour_ids && ARRAY[$1]; -- GIN-индекс делает это дешёвым
```

В RedisVL каждое попадание по умолчанию продлевает TTL. Горячая устаревшая запись живёт вечно.

Cache poisoning: плохой ответ получает каждый похожий запрос весь TTL. Сохраняют только полные, непустые, проверенные ответы ([[Prompt Injection]]).

## Tools and Rollout

Строить самим или брать готовое? И как включить, не сломав поиск?

В Microsoft.Extensions.AI есть только exact cache. Semantic-клиента нет, поэтому пишут свой `DelegatingChatClient`. Готовые варианты: RedisVL `SemanticCache` (Python), managed Redis LangCache, политики Azure APIM `llm-semantic-cache-lookup` и `-store`. В APIM сбой lookup не даёт ошибки, поэтому за ним ставят `rate-limit`: упавший кэш отправит весь трафик в модель.

Выкатка в shadow mode:

1. Кэш делает lookup и логирует несостоявшееся попадание с distance.
2. LLM всё равно отвечает.
3. Ответ кэша сравнивают со свежим ответом LLM: выборочно вручную или через [[LLM-as-a-Judge]].
4. Отдачу включают, когда false-hit rate в бюджете.

Метрики: hit rate, false-hit rate, p95 добавленной latency на промахе, сэкономленные \$. Kill switch выключает отдачу, но оставляет логи.

## Pitfalls & Trade-offs

1. **Порог в чужих единицах.** Similarity вместо distance: настоящие перефразы промахиваются, несвязанные запросы получают чужой ответ.
2. **Нет partition.** Выигрыш общего кэша: больше попаданий. Цена: чужие и устаревшие ответы.
3. **Попадания на деталях.** «До \$4 500» получает результат для «до \$1 500». Лечится точными фильтрами в partition, а не строгим порогом.
4. **Кэш без повторов.** Каждый запрос платит за embedding и поиск. Измерьте долю повторов по логам до постройки.
5. **Сменили embedding-модель, кэш оставили.** Если размерность совпала, ошибки нет, а distance — мусор.

## In Production

Условный сценарий (в проекте semantic cache отложен): кэш стоит перед финальным ответом поиска, ключ — embedding сырого текста, partition — только locale. Симптом: на «винный тур по Италии до \$1 500» пользователи видят туры дороже бюджета, а distance этих попаданий под порогом.

Причина: embedding предложения почти не двигается, когда меняется только число.

Исправление: сначала разобрать запрос, потом искать. Фильтры (страна, месяц, бюджет) идут в partition как точный hash, embedding считают только от остатка («винный»).

```sql
-- ❌ BAD: бюджет и месяц живут только в embedding полного текста
SELECT answer, embedding <=> $1 AS distance FROM llm_semantic_cache
WHERE locale = $2 ORDER BY embedding <=> $1 LIMIT 1;
-- ✅ GOOD: $3 — hash разобранных фильтров; $1 — embedding только остатка
SELECT answer, embedding <=> $1 AS distance FROM llm_semantic_cache
WHERE locale = $2 AND filters_hash = $3 ORDER BY embedding <=> $1 LIMIT 1;
```

Результат: ложные попадания по бюджету исчезают, hit rate падает. Это та сделка, от которой проект пока отказался.

## Questions

> [!qard]- Спроектируйте semantic cache для AI-поиска: что эмбеддите, что кладёте в запись, что происходит на промахе?
> Эмбеддят нормализованный самостоятельный запрос; в диалоге — переписанный. Lookup — top-1 внутри partition, попадание — distance не выше порога.
> Запись: запрос, embedding, ответ, partition, `expires_at`, id источников. На промахе вызывают LLM и сохраняют только полный проверенный ответ. Промах дороже, чем без кэша, поэтому кэш окупается только при заметной доле повторов.

> [!qard]- Как выбрать порог похожести и доказать, что он не отдаёт чужие ответы?
> Офлайн: размеченные пары из логов с hard negatives. Для каждого порога считают hit rate и false-hit rate и берут самый мягкий в бюджете ложных попаданий.
> На живом трафике — shadow mode. Порог привязан к embedding-модели и к единицам инструмента: distance и similarity — разные шкалы.

> [!qard]- Почему semantic cache может отдать чужой ответ, и как изолировать записи?
> Похожесть видит только текст; tenant, пользователь, язык и версия промпта в embedding не участвуют. Их выносят в partition — точный фильтр до поиска.
> С HNSW фильтр применяется после индекса, и маленький tenant может промахнуться; помогают iterative scans. Цена partition: меньше попаданий.

> [!qard]- Цены в каталоге изменились. Как инвалидировать semantic cache?
> По ключу нельзя, удаляют по зависимостям: TTL, версии в partition и id источников в записи.
> Смена embedding-модели — новый кэш и новый порог. Ловушка: продление TTL на попадании держит горячую устаревшую запись вечно.

> [!qard]- Когда semantic cache не стоит включать?
> Когда запросы редко повторяются: система становится медленнее, а экономии почти нет. Когда ответы личные, зависят от живых данных или от истории диалога.
> Когда ответ зависит от чисел или отрицания, а их нельзя вынести в точные фильтры. Сначала измерьте долю повторов.

## Related

- [[LLM Operations]] — exact cache, сравнение трёх кэшей, учёт \$ и флаг попадания.
- [[Vector Search]] — distance и similarity, несравнимость векторов разных моделей.
- [[Vector Indexes]] — HNSW, post-filtering, iterative scans.
- [[Embedding Models]] — выбор и версионирование embedding-модели.
- [[Query Rewriting]] — самостоятельный запрос из диалога.
- [[Query Understanding]] — разбор запроса в структурированные фильтры.
- [[LLM-as-a-Judge]] и [[LLM Evaluation]] — сравнение ответов в shadow mode.
- [[LLM Security]], [[Prompt Injection]] — отравление кэша.
- [[PII Redaction]] — тексты запросов в хранилище кэша.

## References

- Microsoft Learn — IChatClient (pipeline, caching, routing): https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
- Microsoft Learn — DelegatingChatClient.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.delegatingchatclient.getresponseasync
- Microsoft Learn — GenerateVectorAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embeddinggeneratorextensions.generatevectorasync
- Microsoft Learn — Azure APIM llm-semantic-cache-lookup policy: https://learn.microsoft.com/en-us/azure/api-management/llm-semantic-cache-lookup-policy
- Microsoft Learn — Azure APIM llm-semantic-cache-store policy: https://learn.microsoft.com/en-us/azure/api-management/llm-semantic-cache-store-policy
- pgvector README: https://github.com/pgvector/pgvector
- PostgreSQL — Array functions and operators: https://www.postgresql.org/docs/current/functions-array.html
- PostgreSQL — GIN indexes: https://www.postgresql.org/docs/current/gin.html
- Redis — RedisVL LLM cache API: https://redis.io/docs/latest/develop/ai/redisvl/api/cache/
- Redis — LangCache: https://redis.io/docs/latest/develop/ai/langcache/
- NevIR, EACL 2024 (arXiv 2305.07614): https://arxiv.org/abs/2305.07614
- Revealing the Numeracy Gap: An Empirical Investigation of Text Embedding Models (arXiv 2509.05691): https://arxiv.org/abs/2509.05691
- MongoDB / Voyage AI — Migrate to a new embedding model: https://www.mongodb.com/docs/voyageai/tutorials/migrate-embedding-model/
