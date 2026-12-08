---
publish: true
title: Recommendation Pipeline
created: 2026-12-07
modified: 2026-12-08T14:13:58.364Z
published: 2026-12-08T14:13:58.364Z
tags:
  - recommender-systems
  - ml-serving
  - feature-store
  - two-tower
summary: "Как устроен рекомендатель на миллионах товаров: воронка candidate generation → ranking → re-ranking, two-tower и ANN, цель ranking-модели, feature store и training-serving skew, бюджет задержки ленты."
status: done
order: 3
prereqs:
  - "[[Recommender Systems]]"
  - "[[Vector Search]]"
---

> [!summary]
> В [[Recommender Systems]] названы три стадии рекомендаций. Здесь каждая стадия на масштабе миллионов товаров: two-tower и ANN, ranking-модель и её цель, feature store и training-serving skew, бюджет задержки.
> Это классическая задача system design: «спроектируйте ленту рекомендаций».

## Multi-Stage Funnel

Почему нельзя прогнать лучшую модель по всем 10 млн товаров на каждый запрос?

Пример — лента «Рекомендуем вам» маркетплейса: около 10 млн товаров, нужно вернуть 20 карточек. Дорогая модель оценивает каждую пару (пользователь, товар). 10 млн пар на запрос не влезают ни в какой бюджет задержки.

Поэтому работу делят на стадии: дешёвая модель по широкому набору, дорогая — по узкому. Так устроены рекомендации YouTube (Covington et al., 2016): на схеме статьи воронка «millions → hundreds → dozens».

Стадии оптимизируют разное:

- **Candidate generation — recall.** Не потерять хорошее. Что не попало в кандидаты, ranking уже не покажет.
- **Ranking — precision наверху списка.** Правильно упорядочить первые позиции.
- **Re-ranking — список целиком.** Убрать товары не в наличии, ограничить карточки одного продавца, добавить разнообразие. Подробно — в [[Diversity]].

Источников кандидатов несколько, они работают параллельно: two-tower, «похожие на купленные», «trending в регионе». Их оценки несравнимы: скалярное произведение и счётчик совместных покупок живут в разных шкалах. Поэтому кандидатов сливают, убирают дубликаты, а сравнимую оценку даёт ranking.

```mermaid
flowchart LR
    TT["two-tower ANN<br/>~500"] --> M["merge + dedup<br/>~700"]
    CP["похожие на купленные<br/>~200"] --> M
    TR["trending в регионе<br/>~100"] --> M
    M --> F["filter: seen, out-of-stock<br/>~600"]
    F --> R["ranking<br/>top ~100"]
    R --> RR["re-ranking<br/>20 карточек"]
```

Числа на схеме — порядок величин для примера. На каталоге из сотни товаров воронка не нужна: все непросмотренные товары и есть кандидаты, их оценивают за один проход.

## Two-Tower Retrieval and ANN

Как за десятки миллисекунд выбрать 500 кандидатов из 10 млн?

`Two-tower` (dual encoder) — две нейросети. User tower превращает историю и контекст пользователя в вектор u. Item tower превращает id, категорию и текст товара в вектор v. Оценка пары — скалярное произведение u·v. Если item tower берёт признаки, новый товар получает вектор с первого дня.

Почему это масштабируется:

1. Башни не видят входы друг друга. Векторы всех товаров считаются офлайн и кладутся в индекс.
2. На запрос user tower запускается один раз.
3. Дальше — поиск ближайших соседей по скалярному произведению, сублинейный по размеру каталога.

Учат на in-batch negatives: остальные товары батча служат негативами. Популярные товары чаще попадают в батч и поэтому чрезмерно штрафуются. Yi et al. (2019) поправляют это logQ-коррекцией на оценку частоты товара.

Точный поиск по 10 млн векторов дорог, поэтому берут approximate nearest neighbors: ScaNN, Faiss, на малом и среднем масштабе — pgvector. Параметр поиска меняет recall на скорость. Меряйте recall@K индекса против точного поиска на своих данных. Внутренности HNSW и IVFFlat — в [[Vector Indexes]].

```sql
-- Индекс по скалярному произведению; item-векторы посчитаны item tower офлайн
CREATE INDEX ON product_embeddings USING hnsw (embedding vector_ip_ops);

-- <#> = ОТРИЦАТЕЛЬНОЕ u·v: ASC ставит наверх самый большой u·v
SELECT product_id, -(embedding <#> @userVector) AS dot_score
FROM product_embeddings
ORDER BY embedding <#> @userVector
LIMIT 500;
```

## Ranking Models

Retrieval уже дал оценку каждому кандидату. Зачем вторая модель?

Ranking видит сотни кандидатов, а не миллионы. Он может позволить себе тяжёлую модель и сотни признаков, в том числе пересечения user × item.

| Семейство | Как учится на пересечениях | Где уместно |
|---|---|---|
| Logistic regression | пересечения задают вручную | baseline, объяснимые веса |
| GBDT | деревья сами находят взаимодействия | табличные признаки, средний масштаб |
| Wide & Deep | wide-часть запоминает пересечения, deep-часть обобщает | много sparse-признаков |

**Цель ranking-модели — продуктовое решение.** Ранжирование по CTR продвигает обманчивые видео, которые не досматривают. Поэтому YouTube (2016) предсказывал ожидаемое время просмотра: клики взвешивались временем просмотра. Целей обычно несколько (клик, корзина, покупка, возврат). Модель получает несколько голов, итог собирают с бизнес-весами, Zhao et al. (2019) делают это через MMoE.

Данные смещены: модель учится на том, что уже показали. Zhao et al. называют этот selection bias одной из двух главных проблем и моделируют его отдельно.

В .NET модель, экспортированную в ONNX, считают in-process через ONNX Runtime (`InferenceSession`). Сессию кэшируют, кандидатов оценивают батчами, а не по одному.

## Feature Store and Training-Serving Skew

Модель дала +5% offline, а в A/B — ноль. Код модели тот же. Что сломалось?

Частая причина — `training-serving skew`: модель на serving работает хуже, чем на обучении. Rules of ML называют три причины:

1. Данные в training- и serving-пайплайнах обрабатываются по-разному.
2. Данные изменились между обучением и serving.
3. Обратная связь между моделью и алгоритмом.

Feature store даёт одно определение признака для обоих путей. В Feast **offline store** хранит историю и собирает обучающие наборы, **online store** хранит последнее значение для serving.

**Point-in-time correct join**: для каждого примера берётся значение признака на момент события, а не сегодняшнее. Иначе в обучение утекает будущее — клики после показа. Feast отсекает значения только по event timestamp. Если значение за прошлую дату исправили задним числом, в обучение попадёт исправленная версия, которой на момент показа ещё не было.

```csharp
// ❌ BAD: training set builder читает признак из текущей таблицы — значение на сегодня
foreach (var impression in impressions)
{
    // В обучение попадает будущее: клики, случившиеся после этого показа
    var clicks7d = await userStats.GetClicksInCategory7dAsync(impression.UserId, impression.ProductCategoryId, ct);
    trainingRows.Add(new TrainingRow(clicks7d, impression.Purchased));
}

// ✅ GOOD (serving): логируем ровно те признаки, по которым модель ранжировала этот запрос
await featureLog.AppendAsync(requestId, rankedFeatures, ct); // признаки каждого кандидата, поданные в модель
// Обучение: метку (купил / не купил) джойним к снимку по (requestId, ProductId)
```

Даже с feature store skew ловят: сравнивают распределения признаков в serving-логах и в обучающем наборе, ставят alert на расхождение.

## Latency Budget and Serving

У ленты p99 200 мс. Что делать, если один источник кандидатов тормозит?

Бюджет делят по стадиям: user tower, параллельные источники, признаки кандидатов, ranking, re-ranking, сеть и запас. Правила:

1. **Источники параллельно, у каждого свой таймаут.** Медленный отбрасывают, а не ждут.
2. **Лента не падает.** Нет персональных кандидатов — добиваем популярными.
3. **Один batch-запрос вместо N.** N+1 запросов признаков на 500 кандидатов убивают p99.
4. **Считайте заранее то, что не зависит от запроса.** Векторы товаров считают офлайн, персональные списки кандидатов тоже можно посчитать заранее. Цена: готовый список не видит последнего действия пользователя.

```csharp
// ❌ BAD: источники по очереди и без таймаута — один медленный источник = медленная лента
foreach (var source in sources)
    candidates.AddRange(await source.FetchCandidatesAsync(userId, ct));

// ✅ GOOD: все источники параллельно, у каждого свой таймаут
var perSource = await Task.WhenAll(sources.Select(s => GetWithTimeoutAsync(s, userId, ct)));
var merged = perSource.SelectMany(list => list).DistinctBy(c => c.ProductId).ToList();

async Task<IReadOnlyList<ProductCandidate>> GetWithTimeoutAsync(
    ICandidateSource source, Guid userId, CancellationToken ct)
{
    // Токен отменится и по таймауту источника, и по отмене всего запроса
    using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
    cts.CancelAfter(SourceTimeout);
    try { return await source.FetchCandidatesAsync(userId, cts.Token); }
    catch (OperationCanceledException) when (!ct.IsCancellationRequested)
    {
        // Таймаут источника, а не отмена запроса: лента идёт без него
        return Array.Empty<ProductCandidate>();
    }
}
```

Отмена кооперативная: источник, который игнорирует токен, всё равно задержит ленту.

## Pitfalls & Trade-offs

1. **Candidate generation — потолок recall.** Команда месяц улучшает ranker, а прирост упирается в низкий recall@K retrieval. Меряйте recall@K каждого источника отдельно.
2. **Ranking только по кликам.** Выигрыш: плотный и быстрый сигнал. Цена: наверх выходят «кликбейтные» товары и растут возвраты.
3. **Версии модели.** Переобучили item tower — перестройте индекс. Иначе вектор пользователя от новой модели и индекс от старой тихо роняют качество без единой ошибки.
4. **Two-tower без пересечений.** Выигрыш: item-векторы считаются заранее, ANN работает на миллионах. Цена: пересечения user × item в retrieval не выразить; их добавляет ranking.
5. **Обратная связь.** Модель учится на том, что сама показала, и закрепляет свой выбор. Обычно лечат exploration: небольшая доля показов уходит новым кандидатам. Цена: краткосрочно хуже CTR на этой доле.

## In Production

Ranking-модель маркетплейса берёт признак `clicks_in_category_7d`. Training-пайплайн считал его ночным SQL за весь день, включая клики после показа. Serving считал его из real-time счётчика в момент запроса. Клики после показа часто идут вместе с покупкой, поэтому в обучении признак уже содержал часть ответа.

Симптом: offline AUC и nDCG растут, A/B — ноль или минус. Распределение признака в serving-логах заметно отличается от обучающего.

Исправление: point-in-time join по timestamp показа или обучение на признаках, залогированных на serving (BAD/GOOD-пара выше), плюс alert на расхождение распределений.

## Questions

> [!qard]- Почему рекомендательные системы многостадийные? Что оптимизирует каждая стадия?
> Дорогую модель нельзя прогнать по каждой паре (пользователь, товар) на миллионах товаров. Дешёвая candidate generation сужает миллионы до сотен, тяжёлый ranking упорядочивает сотни, re-ranking правит список целиком.
> Candidate generation оптимизирует recall, ranking — precision наверху. Retrieval задаёт потолок качества, поэтому recall@K каждого источника меряют отдельно.

> [!qard]- Как работает two-tower модель и почему её можно обслуживать через ANN? Чего она не умеет?
> User tower и item tower выдают векторы, оценка — скалярное произведение. Башни не видят входы друг друга, поэтому item-векторы считаются офлайн и индексируются. На запрос user tower запускается один раз и делает ANN-поиск.
> Учат на in-batch negatives с logQ-коррекцией на популярность. Чего не умеет: пересечений user × item — это работа ranking.

> [!qard]- Что такое training-serving skew и как его предотвратить?
> Модель на serving работает хуже, чем на обучении. Причины: разная обработка данных в двух пайплайнах, изменение данных, обратная связь модели.
> Защита: одно определение признака в feature store, point-in-time join по timestamp события, логирование признаков на serving и обучение на них, мониторинг распределений.

> [!qard]- Что должна предсказывать ranking-модель: CTR или что-то ещё?
> То, что нужно продукту. Ранжирование по CTR у YouTube продвигало видео, которые не досматривают, поэтому там предсказывали время просмотра.
> На маркетплейсе — покупку с учётом возвратов: несколько голов (клик, корзина, покупка) и бизнес-веса. Плюс поправка на selection bias: модель учится на том, что сама показала.

> [!qard]- Спроектируйте ленту рекомендаций с p99 200 мс. Что делать, если источник кандидатов тормозит?
> Бюджет делится по стадиям: user tower, параллельные источники, batch-запрос признаков, батч ranking, re-ranking, сеть и запас. Каждый источник получает свой таймаут через linked `CancellationTokenSource` + `CancelAfter`; медленный отбрасывается.
> Что не зависит от запроса, считается заранее; при нехватке кандидатов лента добивается популярными. Precompute и кэш дают скорость, но платят свежестью.

## Related

- [[Recommender Systems]] — подходы, cold start, offline и online оценка; родительский hub.
- [[Collaborative Filtering]] — matrix factorization, ALS / WALS.
- [[Diversity]] — MMR, calibration, бизнес-правила re-ranking.
- [[Vector Search]] — embeddings, версия модели, ANN.
- [[Vector Indexes]] — HNSW, IVFFlat, filtered ANN.
- [[Embedding Models]] — contrastive обучение и негативы.
- [[Reranking]] — та же идея «дёшево и широко → дорого и узко» в поиске.
- [[Retrieval Metrics]] — recall@K, nDCG.
- [[LLM Evaluation]] — метрики и A/B.

## References

- Covington, Adams, Sargin, 2016 — Deep Neural Networks for YouTube Recommendations: https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/
- Yi et al., 2019 — Sampling-Bias-Corrected Neural Modeling for Large Corpus Item Recommendations: https://research.google/pubs/sampling-bias-corrected-neural-modeling-for-large-corpus-item-recommendations/
- Cheng et al., 2016 — Wide & Deep Learning for Recommender Systems: https://arxiv.org/abs/1606.07792
- Zhao et al., 2019 — Recommending What Video to Watch Next: A Multitask Ranking System: https://research.google/pubs/recommending-what-video-to-watch-next-a-multitask-ranking-system/
- Google for Developers — Recommendation Systems: Retrieval: https://developers.google.com/machine-learning/recommendation/dnn/retrieval
- Google for Developers — Rules of Machine Learning: https://developers.google.com/machine-learning/guides/rules-of-ml
- ScaNN (google-research): https://github.com/google-research/google-research/tree/master/scann
- Faiss: https://github.com/facebookresearch/faiss
- pgvector README: https://github.com/pgvector/pgvector
- Feast — Components overview: https://docs.feast.dev/getting-started/components/overview
- Feast — Concepts overview: https://docs.feast.dev/getting-started/concepts/overview
- Feast — Point-in-time joins: https://docs.feast.dev/getting-started/concepts/point-in-time-joins
- ONNX Runtime — Get started with C#: https://onnxruntime.ai/docs/get-started/with-csharp.html
- Microsoft Learn — CancellationTokenSource.CancelAfter: https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.cancelafter
- Microsoft Learn — CancellationTokenSource.CreateLinkedTokenSource: https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.createlinkedtokensource
- Microsoft Learn — Cancellation in managed threads: https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads
