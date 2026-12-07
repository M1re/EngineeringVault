---
publish: true
title: Embedding Models
created: 2026-12-07
modified: 2026-12-07T14:44:31.488Z
published: 2026-12-07T14:44:31.488Z
tags:
  - embeddings
  - vector-search
  - ai-engineering
summary: Как обучают embedding-модели, чем dense, sparse и multi-vector выходы отличаются в хранении, как работает Matryoshka-укорачивание, откуда берётся multilingual-выравнивание и как выбрать и версионировать модель в проде.
status: done
---

> [!summary]
> Хаб [[Embeddings and Vector Search]] уже объясняет, что такое embedding, даёт таблицу моделей, параметр `dimensions`, MTEB как точку старта и миграцию на новую модель в три шага.
> Эта заметка идёт глубже: как модель учится понимать «похоже», чем dense, sparse и multi-vector отличаются в хранении, почему вектор можно укоротить только у MRL-модели, откуда берётся multilingual-выравнивание и что входит в «версию» embedding-а.
> Senior выбирает модель по своему eval, а не по лидерборду, и знает, какие изменения молча ломают поиск без единой ошибки в логах.

## Training: Contrastive Learning

Почему модель кладёт «пляжный отдых для семьи» рядом с «морем с детьми»? Кто решил, что это похоже?

Решили данные обучения (что такое embedding — в хабе [[Embeddings and Vector Search]]). Модель учат на парах (запрос, релевантный текст). Это `contrastive learning`: loss притягивает вектор запроса к его паре и отталкивает от нерелевантных текстов, которые называют `negatives`.

Устройство модели короткое. Transformer-encoder читает текст и выдаёт по вектору на каждый токен. `Pooling` сворачивает их в один вектор: берёт среднее по токенам (mean) или вектор специального токена `[CLS]`. Sentence-BERT сравнивал CLS, MEAN и MAX и взял MEAN по умолчанию.

Стандартный loss — InfoNCE. Это categorical cross-entropy: модель должна угадать один позитив среди N текстов, где остальные N−1 — негативы.

```text
loss = −log( score(q, p⁺) / Σ_j score(q, p_j) )   j = 1..N: один позитив p⁺ и N−1 негативов
score(q, p) = exp(sim(q, p))                        sim — сходство векторов запроса и текста
```

- Числитель — score правильного текста, знаменатель — сумма по позитиву и всем негативам. Loss мал, только когда позитив выигрывает у всех.
- В статье 2018 года score — log-bilinear модель, и авторы пишут, что подойдёт любой положительный score; температуры там нет. В современных реализациях similarity обычно делят на температуру τ.

Откуда брать негативы. `In-batch negatives`: тексты других пар из того же батча служат негативами бесплатно. В DPR точность стабильно росла с размером батча.

`Hard negatives` — тексты, которые похожи на ответ, но ответом не являются. В DPR один hard negative из BM25 заметно улучшил результат, а второй уже не помог. Пример (иллюстрация): запрос «винный тур по Тоскане осенью», негатив — летний тур по Тоскане без дегустаций. Та же страна и те же города, поэтому такой негатив учит различать месяц и тему.

Современные модели учат в несколько стадий:

1. **Pre-training на добытых парах.** E5 учится на CCPairs — парах текстов, собранных из полуструктурированных источников.
2. **Fine-tuning на размеченных данных.** У E5 это необязательная вторая стадия на небольших качественных датасетах.
3. **Self-knowledge distillation** (bge-m3). Сумма трёх scores модели (dense, sparse, multi-vector) служит учителем, и loss каждого способа поиска учится у этой суммы.

Главное следствие: «похоже» для модели значит «стояло в паре при обучении». Слова, которых в данных не было (коды продуктов, внутренний жаргон), модель режет на subword-токены и плохо различает. Здесь помогает не модель побольше, а [[Hybrid Search]] или [[Fine-Tuning]].

Обучение бывает асимметричным. E5 использует один encoder для всех текстов и различает стороны префиксами `query:` и `passage:`. Model card E5 требует те же префиксы при inference, иначе качество падает. Что бывает, если забыть один, — в In Production.

## Dense, Sparse and Multi-Vector

bge-m3 умеет dense, sparse и multi-vector retrieval. Чем они отличаются и что из этого вы реально храните?

| Выход | Что выдаёт модель | Что сравнивают | Сильная сторона | Хранение в Postgres |
|---|---|---|---|---|
| Dense | один вектор фиксированной длины | направление векторов | смысл без общих слов | `vector` = `4 * dims + 8` байт, `halfvec` = `2 * dims + 8` |
| Learned sparse | вес для токенов текста, остальное нули | веса общих токенов запроса и текста | точные термины, названия | `sparsevec` = `8 * non-zero + 16` байт, HNSW до 1,000 ненулевых |
| Multi-vector | вектор на каждый токен | late interaction (MaxSim, см. [[Reranking]]) | самое тонкое совпадение | README pgvector (0.8.7) не описывает multi-vector / MaxSim; обычно отдельный движок или стадия reranking |

`Learned sparse` похож на [[BM25]]: оба сравнивают слова. Разница в источнике весов. BM25 считает вес из статистики термина в корпусе, learned sparse берёт вес у модели. Model card bge-m3 описывает этот выход как вектор размером со словарь, где почти все позиции нулевые; веса токенов там сравнивают с BM25 и отмечают, что они достаются без дополнительной цены.

bge-m3 считает вес каждого токена из его hidden state обученной проекцией `W_lex` с ReLU (повторы — максимум); score пары — совместная важность общих терминов запроса и текста.

SPLADE идёт дальше и делает document expansion. Он строится на SparTerm, который предсказывает важность по всему словарю BERT WordPiece. Поэтому вес может получить токен, которого в тексте нет.

Trade-off. Одна модель даёт все три выхода, но вы платите тремя форматами хранения и шагом fusion ([[Rank Fusion]]). Частый выбор — хранить только dense, а точные слова брать из full-text в [[Hybrid Search]]. Механика multi-vector — в [[ColBERT and Late Interaction]].

## Dimensions and Matryoshka

3072 числа `text-embedding-3-large` не влезают в HNSW-индекс pgvector. Можно просто отрезать половину?

Индекс по `vector` ограничен 2,000 измерениями. OpenAI пишет, что `text-embedding-3` обучены техникой, позволяющей укорачивать вектор, и ссылается на MRL. Базовые правила — в хабе.

Аналогия — матрёшка: в большом векторе вложены вектора поменьше. Механизм MRL такой:

1. Берут набор вложенных размеров, например 8, 16, …, 2048.
2. На каждом шаге обучения loss считают для каждого префикса: первые 8 чисел, первые 16 и так далее до полного вектора.
3. Все loss складывают; в статье веса всех размеров равны 1.

Так первые числа вынуждены нести больше всего информации, и префикс сам по себе работает как вектор. В статье это классификация и retrieval на ResNet, ViT и BERT-Base, а не contrastive text-embedding модель.

Почему нельзя резать модель без MRL. Её обучение никогда не проверяло префикс как вектор, информация размазана по всем координатам. Model card bge-m3 про укорачивание ничего не говорит: замеряйте, не предполагайте.

После обрезки длина вектора уже не 1. OpenAI требует нормализовать вектор заново после ручного укорачивания. Иначе cosine ещё работает, а dot product и `<#>` начинают ранжировать по длине.

```csharp
// ❌ BAD: срез руками; у модели без MRL префикс — не вектор, и длина уже не 1
float[] shortVector = fullVector.Span[..1024].ToArray();

// ✅ GOOD: размер просит API, модель text-embedding-3 сама отдаёт 1024 числа
ReadOnlyMemory<float> vector = await generator.GenerateVectorAsync(
    description, new EmbeddingGenerationOptions { Dimensions = 1024 }, ct);
```

Хранение на 1M строк (только векторы, `4·dims+8` и `2·dims+8` байт, наша арифметика): `vector(3072)` ≈ 12.3 GB, `vector(1024)` ≈ 4.1 GB, `halfvec(1024)` ≈ 2.1 GB.

Ручки две, и они независимы. MRL уменьшает число измерений. `halfvec` и binary quantization уменьшают байты на измерение ([[pgvector Indexes]]).

## Multilingual Models

Модель в топе MTEB, а русские запросы к английскому каталогу находят случайные туры. Почему?

Хаб говорит, что multilingual-модель кладёт рядом запрос и документ на разных языках. Это выравнивание появляется из данных обучения. Contrastive loss притягивает только то, что стояло в паре. Если в данных нет пар «русский текст — английский текст», модели не на чем учиться их сближать.

- **bge-m3:** неразмеченные пары из многоязычных корпусов (Wikipedia, S2ORC, xP3, mC4, CC-News) плюс параллельные предложения из NLLB и CCMatrix. Итого 1.2 млрд пар на 194 языках и 2655 межъязыковых соответствий. Fine-tuning для языков кроме английского и китайского — на Mr. TyDi и MIRACL.
- **multilingual-E5:** рецепт английского E5, contrastive pre-training на 1 млрд многоязычных пар, затем fine-tuning. Модель инициализирована из xlm-roberta-large. Model card пишет про 100 языков и предупреждает, что на low-resource языках качество может падать.

Ловушка лидерборда. Средний балл MTEB смешивает задачи и языки. MMTEB расширил бенчмарк до 500+ задач на 250+ языках. Смотрите на лидерборде результаты по задачам нужного типа (retrieval) и на вашем языке. Насколько хорошо модель ищет через языки, проверяйте eval-ом на запросах на языке пользователей.

| Дизайн | Что выигрываете | Чем платите |
|---|---|---|
| Multilingual-модель | один индекс, нет шага перевода, запрос кодируется сразу | выбор моделей уже; качество на вашей паре языков нужно мерить |
| Перевод запроса на язык каталога | можно взять модель только для одного языка | лишний вызов LLM или MT: латентность, цена, ошибки перевода |

## Choosing and Versioning a Model

Какую embedding-модель брать в новый проект, и как через год сменить её на миллионе документов без простоя?

Правила выбора, по порядку важности:

1. **Качество на своём golden set.** nDCG@10 и MRR на ваших запросах ([[Retrieval Metrics]], [[LLM Evaluation]]).
2. **Языки** пользователей и корпуса.
3. **Лимит входа** против длины ваших документов.
4. **Размерность** против хранения и лимитов индекса.
5. **Цена** за 1M токенов и латентность.
6. **Хостинг.** API отправляет данные наружу и даёт rate limits. Self-hosted требует GPU, а у open weights есть лицензия.

MTEB читают критически. Сопровождающие MTEB пишут, что модели в самом верху рейтинга получают баллы за счёт обучения на задачах бенчмарка, а модели ниже могут лучше обобщаться на новые данные. Для оценки они ввели `zero-shot score`: грубую меру того, насколько модель видела данные бенчмарка. Малая разница в баллах — шум: в учебном проекте четыре модели легли в 0.535–0.576 nDCG@10 на 40 запросах.

`Embedding version` — всё, что меняет вектор при том же тексте: model id, `dimensions`, префиксы или instruction, шаблон текста (какие поля и в каком порядке склеиваются) и нормализация. Изменили любое — получили новое векторное пространство. Храните версию рядом с вектором: проверка из хаба сравнивает только имя модели.

Пересчёт на миллионе документов, сверх трёх шагов из хаба:

1. **Оцените цену заранее:** токены корпуса × цена за токен.
2. **Сначала включите dual-write.** Новые и изменённые туры пишутся в обе колонки до старта backfill-а, иначе строка, изменённая после прохода backfill-а, останется со старым вектором.
3. **Пишите в новую колонку батчами.** `GenerateAsync` кодирует коллекцию за один вызов; `Chunk(64)` режет поток на массивы по 64, последний может быть меньше.
4. **Rate limits и retries** на стороне backfill-а, с продолжением с места падения.
5. **Переключайте чтение** только после того, как новая колонка прошла golden set.

```csharp
// Backfill: поиск читает embedding, новая версия пишется рядом в embedding_next.
// TourDocument(long Id, string Text): Text уже собран по шаблону этой версии.
var options = new EmbeddingGenerationOptions { Dimensions = profile.Dimensions };
foreach (TourDocument[] batch in tours.Chunk(64))
{
    GeneratedEmbeddings<Embedding<float>> embeddings = await generator.GenerateAsync(
        batch.Select(t => profile.FormatDocument(t.Text)), options, ct);

    foreach (var (tour, embedding) in batch.Zip(embeddings))
    {
        await using NpgsqlCommand cmd = dataSource.CreateCommand(
            "UPDATE tours SET embedding_next = $1, embedding_next_version = $2 WHERE id = $3");
        cmd.Parameters.AddWithValue(new Vector(embedding.Vector));
        cmd.Parameters.AddWithValue(profile.Version);
        cmd.Parameters.AddWithValue(tour.Id);
        await cmd.ExecuteNonQueryAsync(ct);
    }
}
```

Кэш embeddings. `UseDistributedCache` ставит кэширующий генератор перед моделью. Его ключ — версия формата кэша, входной текст, весь объект `options` и необязательный `CacheKeyAdditionalValues`. Модель генератора он сам не читает: модель попадает в ключ, только если она есть в options или в `CacheKeyAdditionalValues`. Иначе после смены модели кэш отдаёт векторы старой. Ключ к тому же не гарантированно стабилен между релизами библиотеки.

## Pitfalls & Trade-offs

1. **Префиксы при индексации и поиске разные.** Документы закодированы с `passage: `, запрос без `query: `. Ошибки нет, качество падает. Разбор — в In Production.
2. **Срез вектора модели без MRL или срез без нормализации.** `Span[..1024].ToArray()` компилируется и молча копирует числа, SQL работает, ранжирование портится. Укорачивайте через `Dimensions`, если модель это поддерживает.
3. **«Версия» = только model id.** Поменяли шаблон текста или `dimensions`, а версию не тронули. В одной колонке живут два векторных пространства, и проверка при старте их не видит.
4. **Выбор по среднему баллу MTEB.** Выигрываете быстрый shortlist. Платите тем, что лидер может проиграть на вашей задаче и языке, а модели в топе могли учиться на данных бенчмарка.
5. **Модель побольше, вектор подлиннее.** Выигрываете несколько пунктов nDCG, а иногда ничего. Платите хранением, лимитом индекса, латентностью и ценой.
6. **Self-hosted против API.** Выигрываете: данные не уходят наружу, нет цены за токен, вендор не выведет модель из эксплуатации. Платите GPU, эксплуатацией, своим батчингом и масштабированием ([[Model Adaptation and Self-Hosting]]).

## In Production

Типичная ошибка, не код проекта. Команда переходит с API-модели на открытую модель семейства E5. Model card требует префиксы `query: ` и `passage: `, иначе качество падает.

Индексатор `TourIndexer` получил `DocumentPrefix = "passage: "`. Запрос собирает другой класс, `CatalogSearchService`, и про префикс он не знает. Размерности совпадают, SQL работает, в логах ноль ошибок. Симптом: после релиза nDCG@10 на golden set проседает.

```csharp
// ❌ BAD: CatalogSearchService кодирует запрос как есть, а документы закодированы с "passage: "
ReadOnlyMemory<float> queryVector = await generator.GenerateVectorAsync(userQuery, cancellationToken: ct);
```

Исправление: одна запись `EmbeddingProfile` владеет моделью, размерностью, префиксами и версией. Индексатор и поиск форматируют текст и собирают options только через неё, а `Version` пишется рядом с каждым вектором.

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

Для bge-m3 профиль проще: model card пишет, что эта модель, в отличие от прежних BGE, не требует instruction для запросов.

## Questions

> [!qard]- Как обучают embedding-модель и почему важны размер батча и hard negatives?
> Contrastive learning на парах (запрос, релевантный текст): loss InfoNCE заставляет модель выбрать позитив среди N текстов, остальные — негативы.
> In-batch negatives дают негативы бесплатно, поэтому больший батч — больше негативов; в DPR точность росла с размером батча. Hard negatives учат тонким различиям; в DPR один BM25-негатив заметно помог, второй — нет.
> Следствие: модель знает «похожее» только из пар обучения, поэтому доменный жаргон лечат hybrid search или fine-tuning.

> [!qard]- Dense, sparse и multi-vector embeddings: в чём разница и что из этого вы бы хранили в проде?
> Dense — один вектор на текст, ловит смысл. Learned sparse — веса токенов от модели, ловит точные термины. Multi-vector — вектор на токен, сравнение через MaxSim.
> В Postgres dense лежит в `vector` / `halfvec`, sparse — в `sparsevec` (HNSW до 1,000 ненулевых), multi-vector README pgvector не описывает.
> Обычно храню только dense, а точные слова беру из full-text в hybrid search: три выхода — это три формата хранения и шаг fusion.

> [!qard]- Можно ли укоротить вектор с 3072 до 1024, просто отрезав хвост? Что такое Matryoshka?
> Только у модели, обученной с MRL: там loss считают на каждом вложенном префиксе и складывают, поэтому первые числа несут больше всего информации.
> У модели без MRL префикс — не вектор. После ручного среза вектор надо нормализовать заново, иначе dot product ранжирует по длине; лучше просить размер через `dimensions`.
> Хранение: 1M строк `vector(3072)` ≈ 12.3 GB, `vector(1024)` ≈ 4.1 GB, `halfvec(1024)` ≈ 2.1 GB — меньше измерений и меньше байт на измерение независимы.

> [!qard]- Как выбрать embedding-модель для продукта? Почему MTEB недостаточно?
> MTEB даёт shortlist, решает свой golden set: nDCG@10 и MRR на ваших запросах и языках, плюс лимит входа, размерность, цена, хостинг и лицензия.
> Средний балл смешивает задачи и языки, а сопровождающие MTEB пишут, что модели в топе часто учились на задачах бенчмарка.
> Малые разницы — шум: на 40 запросах четыре модели легли в 0.535–0.576.

> [!qard]- Зачем некоторым моделям префиксы `query:` / `passage:` и что будет, если забыть один из них?
> E5 обучали с этими префиксами, чтобы один encoder различал запрос и документ; model card пишет, что без них качество падает.
> Если индексатор добавляет `passage: `, а поиск забыл `query: `, ошибок нет: размерность та же, SQL работает. Падает только nDCG на golden set.
> Защита — один `EmbeddingProfile` для обоих путей. У bge-m3 instruction для запросов не нужен.

> [!qard]- Что входит в «версию» embedding-а и как пересчитать миллион документов без простоя?
> Версия — model id, `dimensions`, префиксы, шаблон текста и нормализация; смена любого даёт новое векторное пространство.
> Пересчёт: оценить цену, включить dual-write, затем писать батчами в новую колонку, retries под rate limits, переключить чтение после golden set.
> Кэш embeddings должен знать версию: модель попадает в ключ кэша M.E.AI только через options или `CacheKeyAdditionalValues`.

## Related

- [[Embeddings and Vector Search]] — хаб: что такое embedding, метрики, pgvector, миграция модели.
- [[pgvector Indexes]] — HNSW, IVFFlat, `halfvec` и binary quantization.
- [[Reranking]] и [[ColBERT and Late Interaction]] — MaxSim и multi-vector.
- [[Hybrid Search]], [[BM25]], [[Rank Fusion]] — точные слова и слияние scores.
- [[Tokenization]] — токены русского текста и лимит входа.
- [[Fine-Tuning]] — дообучение модели на своих парах.
- [[Model Adaptation and Self-Hosting]] — self-hosted модели.
- [[Retrieval Metrics]], [[LLM Evaluation]] — nDCG, MRR, golden set.
- [[Chunking Strategies]] — как резать документы перед embedding.
- [[LLM in Production]] — кэш и эксплуатация.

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
- Enevoldsen et al., 2025 — MMTEB: https://arxiv.org/abs/2502.13595
- Chung et al., 2025 — Maintaining MTEB: https://arxiv.org/abs/2506.21182
- MTEB repository: https://github.com/embeddings-benchmark/mteb
- pgvector README: https://github.com/pgvector/pgvector
- Microsoft Learn — IEmbeddingGenerator: https://learn.microsoft.com/en-us/dotnet/ai/iembeddinggenerator
- Microsoft Learn — EmbeddingGenerationOptions.Dimensions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embeddinggenerationoptions.dimensions
- Microsoft Learn — AsIEmbeddingGenerator: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.openaiclientextensions.asiembeddinggenerator
- Microsoft Learn — Enumerable.Chunk: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.chunk
- dotnet/extensions — DistributedCachingEmbeddingGenerator source: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/Embeddings/DistributedCachingEmbeddingGenerator.cs
