---
publish: true
title: Embedding Models
created: 2026-12-07
modified: 2026-12-14T16:30:47.412Z
published: 2026-12-14T16:30:47.412Z
tags:
  - embeddings
  - vector-search
  - ai-engineering
summary: Как обучают embedding-модели, чем dense, sparse и multi-vector выходы отличаются, когда вектор можно укоротить (Matryoshka), откуда берётся multilingual-выравнивание и как выбрать и версионировать модель в проде.
status: done
order: 3
prereqs:
  - "[[Vector Search]]"
---

> [!summary]
> Что такое embedding, таблица моделей и миграция на новую модель — в хабе [[Vector Search]].
> Здесь глубже: как модель учится понимать «похоже», чем dense, sparse и multi-vector отличаются, почему вектор можно укоротить только у MRL-модели, откуда берётся multilingual-выравнивание и что входит в «версию» embedding-а.
> Модель выбирают по своему eval, а не по лидерборду, и следят за изменениями, которые молча ломают поиск.

## Training: Contrastive Learning

Почему модель кладёт «пляжный отдых для семьи» рядом с «морем с детьми»? Кто решил, что это похоже?

Решили данные обучения. Модель учат на парах (запрос, релевантный текст). Это `contrastive learning`: loss притягивает вектор запроса к его паре и отталкивает от нерелевантных текстов — `negatives`. Стандартный loss — InfoNCE: модель должна угадать один позитив среди N текстов.

Transformer-encoder выдаёт по вектору на каждый токен. `Pooling` сворачивает их в один вектор: среднее по токенам (mean) или вектор токена `[CLS]`.

Откуда брать негативы:

- `In-batch negatives` — тексты других пар из того же батча, бесплатно. В DPR точность стабильно росла с размером батча.
- `Hard negatives` — тексты, похожие на ответ, но не ответ. В DPR один hard negative из BM25 заметно помог, второй — уже нет. Пример: запрос «винный тур по Тоскане осенью», негатив — летний тур по Тоскане без дегустаций. Он учит различать месяц и тему.

Главное следствие: «похоже» для модели значит «стояло в паре при обучении». Слова, которых в данных не было (коды продуктов, жаргон), модель различает плохо. Здесь помогает не модель побольше, а [[Hybrid Search]] или [[Fine-Tuning]].

Обучение бывает асимметричным. E5 различает стороны префиксами `query:` и `passage:`, и model card требует те же префиксы при inference, иначе качество падает.

## Dense, Sparse and Multi-Vector

bge-m3 умеет три вида выхода. Чем они отличаются и что из этого вы реально храните?

| Выход | Что выдаёт модель | Сильная сторона | Хранение в Postgres |
|---|---|---|---|
| Dense | один вектор фиксированной длины | смысл без общих слов | `vector` / `halfvec` |
| Learned sparse | вес для токенов текста, остальное нули | точные термины, названия | `sparsevec` |
| Multi-vector | вектор на каждый токен | самое тонкое совпадение (MaxSim) | pgvector не описывает; отдельный движок или [[Reranking]] |

`Learned sparse` похож на [[Full-Text Search#BM25 Ranking|BM25]]: оба сравнивают слова. Разница в источнике весов. BM25 считает вес из статистики корпуса, learned sparse берёт вес у модели. SPLADE идёт дальше: вес может получить токен, которого в тексте нет (document expansion).

Trade-off. Одна модель даёт все три выхода, но вы платите тремя форматами хранения и шагом fusion ([[Rank Fusion]]). Частый выбор — хранить только dense, а точные слова брать из full-text в [[Hybrid Search]]. Механика multi-vector — в [[ColBERT and Late Interaction]].

## Dimensions and Matryoshka

3072 числа `text-embedding-3-large` не влезают в HNSW-индекс pgvector (лимит 2,000). Можно просто отрезать половину?

Только у модели, обученной с Matryoshka Representation Learning (MRL). Аналогия — матрёшка: в большом векторе вложены вектора поменьше. При обучении loss считают для каждого префикса (первые 8 чисел, первые 16 и так далее) и складывают. Поэтому первые числа несут больше всего информации, и префикс сам по себе — рабочий вектор. OpenAI пишет, что `text-embedding-3` обучены такой техникой.

У модели без MRL обучение никогда не проверяло префикс как вектор: информация размазана по всем координатам. Model card bge-m3 про укорачивание ничего не говорит — замеряйте.

После обрезки длина вектора уже не 1. Без повторной нормализации cosine ещё работает, а dot product и `<#>` начинают ранжировать по длине.

```csharp
// ❌ BAD: срез руками; у модели без MRL префикс — не вектор, и длина уже не 1
float[] shortVector = fullVector.Span[..1024].ToArray();

// ✅ GOOD: размер просит API, модель text-embedding-3 сама отдаёт 1024 числа
ReadOnlyMemory<float> vector = await generator.GenerateVectorAsync(
    description, new EmbeddingGenerationOptions { Dimensions = 1024 }, ct);
```

Ручки две, и они независимы. MRL уменьшает число измерений. `halfvec` и binary quantization уменьшают байты на измерение ([[Vector Indexes]]). Миллион векторов `vector(3072)` занимает около 12 GB, `halfvec(1024)` — около 2 GB.

## Multilingual Models

Модель в топе MTEB, а русские запросы к английскому каталогу находят случайные туры. Почему?

Межъязыковое выравнивание появляется из данных обучения. Contrastive loss притягивает только то, что стояло в паре. Нет пар «русский текст — английский текст» — модели не на чем учиться их сближать. bge-m3 учили на многоязычных корпусах и параллельных предложениях (194 языка в данных обучения). multilingual-E5 предупреждает, что на low-resource языках качество может падать.

Средний балл MTEB смешивает задачи и языки. Смотрите результаты по retrieval на вашем языке и проверяйте eval-ом на запросах пользователей.

| Дизайн | Что выигрываете | Чем платите |
|---|---|---|
| Multilingual-модель | один индекс, нет шага перевода | выбор моделей уже; качество на вашей паре языков нужно мерить |
| Перевод запроса на язык каталога | можно взять одноязычную модель | лишний вызов LLM или MT: латентность, цена, ошибки перевода |

## Choosing and Versioning a Model

Какую модель брать в новый проект, и как через год сменить её на миллионе документов без простоя?

Правила выбора, по важности:

1. **Качество на своём golden set** — nDCG@10 и MRR ([[Retrieval Metrics]]).
2. **Языки** пользователей и корпуса.
3. **Лимит входа** против длины документов.
4. **Размерность** против хранения и лимитов индекса.
5. **Цена и латентность.**
6. **Хостинг.** API отправляет данные наружу; self-hosted требует GPU, а у open weights есть лицензия.

MTEB читают критически: модели в самом верху часто учились на задачах бенчмарка. Малая разница в баллах — шум: в учебном проекте модели легли в 0.535–0.576 nDCG@10 на 40 запросах.

`Embedding version` — всё, что меняет вектор при том же тексте: model id, `dimensions`, префиксы, шаблон текста и нормализация. Изменили любое — получили новое векторное пространство. Храните версию рядом с вектором.

Пересчёт миллиона документов, сверх трёх шагов из хаба:

1. **Оцените цену:** токены корпуса × цена за токен.
2. **Сначала dual-write.** Новые и изменённые туры пишутся в обе колонки до старта backfill-а, иначе строка, изменённая после прохода, останется со старым вектором.
3. **Backfill батчами** с retries под rate limits и продолжением с места падения.
4. **Переключайте чтение** только после golden set.

```csharp
// Backfill: поиск читает embedding, новая версия пишется рядом в embedding_next.
var options = new EmbeddingGenerationOptions { Dimensions = profile.Dimensions };
foreach (TourDocument[] batch in tours.Chunk(64))
{
    GeneratedEmbeddings<Embedding<float>> embeddings = await generator.GenerateAsync(
        batch.Select(t => profile.FormatDocument(t.Text)), options, ct);
    foreach (var (tour, embedding) in batch.Zip(embeddings))
        await repository.SaveNextEmbeddingAsync(tour.Id, embedding.Vector, profile.Version, ct);
}
```

Кэш embeddings (`UseDistributedCache`) не знает модель генератора сам. Модель попадает в ключ, только если она есть в options или в `CacheKeyAdditionalValues`. Иначе после смены модели кэш отдаёт старые векторы.

## Pitfalls & Trade-offs

1. **Префиксы при индексации и поиске разные.** Документы с `passage: `, запрос без `query: `. Ошибки нет, качество падает.
2. **Срез вектора без MRL или без нормализации.** Код компилируется, SQL работает, ранжирование портится. Укорачивайте через `Dimensions`.
3. **«Версия» = только model id.** Поменяли шаблон текста, а версию нет. В одной колонке живут два векторных пространства.
4. **Выбор по среднему баллу MTEB.** Выигрываете быстрый shortlist. Платите тем, что лидер может проиграть на вашей задаче и языке.
5. **Self-hosted против API.** Выигрываете: данные не уходят наружу, нет цены за токен, модель не выведут из эксплуатации. Платите GPU, эксплуатацией и масштабированием ([[Model Adaptation]]).

## In Production

Типичная ошибка. Команда переходит с API-модели на открытую модель семейства E5, которой нужны префиксы. Индексатор `TourIndexer` получил `DocumentPrefix = "passage: "`. Запрос собирает `CatalogSearchService`, и про префикс он не знает. Размерности совпадают, в логах ноль ошибок. Симптом: после релиза nDCG@10 на golden set проседает.

```csharp
// ❌ BAD: CatalogSearchService кодирует запрос как есть, а документы — с "passage: "
ReadOnlyMemory<float> queryVector = await generator.GenerateVectorAsync(userQuery, cancellationToken: ct);
```

Исправление: одна запись `EmbeddingProfile` владеет моделью, размерностью, префиксами и версией. Индексатор и поиск форматируют текст только через неё.

```csharp
public sealed record EmbeddingProfile(
    string ModelId, int? Dimensions, string QueryPrefix, string DocumentPrefix, string Version)
{
    public string FormatQuery(string query) => QueryPrefix + query;
    public string FormatDocument(string text) => DocumentPrefix + text;
}

// ✅ GOOD: запрос и документы получают префиксы из одного профиля
ReadOnlyMemory<float> queryVector = await generator.GenerateVectorAsync(
    profile.FormatQuery(userQuery), new EmbeddingGenerationOptions { ModelId = profile.ModelId, Dimensions = profile.Dimensions }, ct);
```

У bge-m3 профиль проще: эта модель не требует instruction для запросов.

## Questions

> [!qard]- Как обучают embedding-модель и почему важны размер батча и hard negatives?
> Contrastive learning на парах (запрос, релевантный текст): InfoNCE заставляет выбрать позитив среди N текстов.
> In-batch negatives бесплатны, поэтому больший батч — больше негативов. Hard negatives учат тонким различиям; в DPR один BM25-негатив заметно помог, второй — нет.
> Следствие: «похожее» модель знает только из пар обучения, поэтому жаргон лечат hybrid search или fine-tuning.

> [!qard]- Dense, sparse и multi-vector embeddings: в чём разница и что хранить в проде?
> Dense — один вектор, ловит смысл. Learned sparse — веса токенов от модели, ловит точные термины. Multi-vector — вектор на токен, сравнение через MaxSim.
> Обычно храню только dense, а точные слова беру из full-text: три выхода — три формата хранения и шаг fusion.

> [!qard]- Можно ли укоротить вектор с 3072 до 1024, просто отрезав хвост?
> Только у модели с MRL: там loss считают на каждом префиксе, и первые числа несут больше всего информации.
> У модели без MRL префикс — не вектор. После ручного среза нужна нормализация; лучше просить размер через `dimensions`.
> Меньше измерений (MRL) и меньше байт на измерение (`halfvec`) — независимые ручки.

> [!qard]- Как выбрать embedding-модель для продукта? Почему MTEB недостаточно?
> MTEB даёт shortlist, решает свой golden set на ваших запросах и языках, плюс лимит входа, размерность, цена и хостинг.
> Средний балл смешивает задачи и языки, а модели в топе часто учились на задачах бенчмарка. Малые разницы — шум.

> [!qard]- Что входит в «версию» embedding-а и как пересчитать миллион документов без простоя?
> Версия — model id, `dimensions`, префиксы, шаблон текста и нормализация; смена любого даёт новое пространство.
> Пересчёт: оценить цену, включить dual-write, писать батчами в новую колонку с retries, переключить чтение после golden set.
> Кэш embeddings должен знать версию, иначе отдаст старые векторы.

## Related

- [[Vector Search]] — хаб: что такое embedding, метрики, pgvector, миграция модели.
- [[Vector Indexes]] — HNSW, IVFFlat, `halfvec` и binary quantization.
- [[Reranking]] и [[ColBERT and Late Interaction]] — MaxSim и multi-vector.
- [[Hybrid Search]], [[Full-Text Search]], [[Rank Fusion]] — точные слова и слияние scores.
- [[Tokenization]] — токены русского текста и лимит входа.
- [[Fine-Tuning]] — дообучение модели на своих парах.
- [[Model Adaptation]] — self-hosted модели.
- [[Retrieval Metrics]], [[LLM Evaluation]] — nDCG, MRR, golden set.
- [[Chunking]] — как резать документы перед embedding.
- [[LLM Operations]] — кэш и эксплуатация.

## References

- van den Oord et al., 2018 — Representation Learning with Contrastive Predictive Coding: https://arxiv.org/abs/1807.03748
- Karpukhin et al., 2020 — Dense Passage Retrieval for Open-Domain Question Answering: https://arxiv.org/abs/2004.04906
- Reimers & Gurevych, 2019 — Sentence-BERT: https://arxiv.org/abs/1908.10084
- Wang et al., 2022 — Text Embeddings by Weakly-Supervised Contrastive Pre-training (E5): https://arxiv.org/abs/2212.03533
- Wang et al., 2024 — Multilingual E5 Text Embeddings: https://arxiv.org/abs/2402.05672
- intfloat — e5-base-v2 model card: https://huggingface.co/intfloat/e5-base-v2
- intfloat — multilingual-e5-large model card: https://huggingface.co/intfloat/multilingual-e5-large
- Chen et al., 2024 — BGE M3-Embedding: https://arxiv.org/abs/2402.03216
- BAAI — bge-m3 model card: https://huggingface.co/BAAI/bge-m3
- Formal et al., 2021 — SPLADE: https://arxiv.org/abs/2107.05720
- Kusupati et al., 2022 — Matryoshka Representation Learning: https://arxiv.org/abs/2205.13147
- OpenAI — New embedding models and API updates: https://openai.com/index/new-embedding-models-and-api-updates/
- OpenAI — Vector embeddings guide: https://developers.openai.com/api/docs/guides/embeddings
- Chung et al., 2025 — Maintaining MTEB: https://arxiv.org/abs/2506.21182
- pgvector README: https://github.com/pgvector/pgvector
- Microsoft Learn — EmbeddingGenerationOptions.Dimensions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embeddinggenerationoptions.dimensions
- dotnet/extensions — DistributedCachingEmbeddingGenerator source: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/Embeddings/DistributedCachingEmbeddingGenerator.cs
