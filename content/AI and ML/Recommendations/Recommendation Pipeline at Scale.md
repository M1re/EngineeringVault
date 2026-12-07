---
publish: true
title: Recommendation Pipeline at Scale
created: 2026-12-07
modified: 2026-12-07T14:44:31.367Z
published: 2026-12-07T14:44:31.367Z
tags:
  - recommender-systems
  - ml-serving
  - feature-store
  - two-tower
summary: "Как устроен рекомендатель на миллионах товаров: воронка candidate generation → ranking → re-ranking, two-tower и ANN, цель ranking-модели, feature store и training-serving skew, бюджет задержки ленты."
status: done
---

> [!summary]
> В [[Recommender Systems]] названы три стадии рекомендаций и разобран маленький content-based рекомендатель.
> Эта заметка открывает каждую стадию на масштабе миллионов товаров: two-tower и ANN, ranking-модель и её цель, feature store и training-serving skew, бюджет задержки всего запроса.
> Это классическая задача system design на интервью: «спроектируйте ленту рекомендаций».

## Multi-Stage Funnel

Почему нельзя просто прогнать лучшую модель по всем 10 млн товаров на каждый запрос?

Сквозной пример — лента «Рекомендуем вам» маркетплейса. В каталоге около 10 млн товаров, пользователей десятки миллионов. Пользователь открывает приложение, сервис должен вернуть 20 карточек.

Дорогая модель считает оценку для каждой пары (пользователь, товар). 10 млн пар на один запрос не помещаются ни в какой бюджет задержки. Поэтому работу делят на стадии: сначала дешёвая модель по широкому набору, потом дорогая модель по узкому.

Так устроены рекомендации YouTube у Covington et al. (2016): отдельная модель candidate generation и отдельная ranking-модель. Candidate generation по истории пользователя выбирает небольшое подмножество (сотни) видео из корпуса в миллионы. Ranking оценивает эти сотни на богатом наборе признаков. На схеме статьи воронка подписана «millions → hundreds → dozens».

Стадии оптимизируют разное:

- **Candidate generation — recall.** Не потерять хорошее. Что не попало в кандидаты, ranking уже не покажет.
- **Ranking — precision наверху списка.** Правильно упорядочить первые позиции.

Instagram Explore (Meta, 2019) сужает так: 500 кандидатов → distillation-модель, которая имитирует две следующие стадии, оставляет 150 → лёгкая нейросеть — 50 → глубокая нейросеть — 25 для первой страницы.

Источников кандидатов обычно несколько, и они работают параллельно: two-tower, «похожие на купленные» (item-to-item), «trending в регионе». Двухстадийная схема прямо позволяет подмешивать кандидатов из других источников. Оценки источников между собой несравнимы: скалярное произведение из two-tower и счётчик совместных покупок живут в разных шкалах. Поэтому кандидатов сливают, убирают дубликаты, а сравнимую оценку даёт ranking.

Re-ranking — последняя стадия. Он работает со списком целиком: убирает товары не в наличии, ограничивает число карточек одного продавца, добавляет разнообразие и свежесть. Подробно — в [[Diversity and Re-ranking]] (числа на схеме ниже — порядок величин для примера).

```mermaid
flowchart LR
    TT["two-tower ANN<br/>~500"] --> M["merge + dedup<br/>~700"]
    CP["похожие на купленные<br/>~200"] --> M
    TR["trending в регионе<br/>~100"] --> M
    M --> F["filter: seen, out-of-stock<br/>~600"]
    F --> R["ranking<br/>top ~100"]
    R --> RR["re-ranking<br/>20 карточек"]
```

Когда воронка не нужна? В учебном проекте из [[Recommender Systems]] 78 туров, и в среднем 43.6 непросмотренных туров пользователя — это и есть все кандидаты. Профиль по темам оценивает их все за один проход. Воронка схлопывается в одну стадию, и это правильное решение для такого каталога.

## Two-Tower Retrieval and ANN

Как за десятки миллисекунд выбрать 500 кандидатов из 10 млн товаров для конкретного пользователя?

`Two-tower` (dual encoder) — две нейросети. User tower берёт историю и контекст пользователя и выдаёт вектор u. Item tower берёт id, категорию и текст товара и выдаёт вектор v. Оценка пары — скалярное произведение u·v.

Это та же форма, что у matrix factorization из [[Collaborative Filtering]]. Разница в том, что MF учит один вектор на каждого пользователя, а DNN учит отображение из признаков запроса и может брать side features. Логарифм вероятности товара в такой модели — с точностью до константы скалярное произведение двух векторов. Если item tower тоже берёт признаки, новый товар получает вектор по своим атрибутам с первого дня.

Почему это масштабируется:

1. Башни не видят входы друг друга. Значит, векторы всех товаров считаются заранее, офлайн, и кладутся в индекс.
2. На запрос user tower запускается один раз.
3. Дальше — поиск ближайших соседей по скалярному произведению. Covington сводит serving candidate generation именно к nearest neighbor search в пространстве dot product, с приближённой схемой, сублинейной по числу классов. У Yi et al. (2019) two-tower тоже даёт inference по большому корпусу за сублинейное время.

Как такую модель учат? Covington ставит рекомендацию как extreme multiclass classification. Полный softmax по миллионам классов слишком дорог. Поэтому сэмплируют несколько тысяч негативов и поправляют выборку через importance weighting: это больше чем в 100 раз быстрее обычного softmax.

Yi et al. используют batch softmax: вероятность товара считается по всем товарам случайного батча. Остальные товары батча служат негативами (in-batch negatives). Проблема: популярные товары чаще попадают в батч и поэтому чрезмерно штрафуются как негативы. Yi корректирует логит каждого in-batch негатива на оценку частоты товара — по мотивам logQ-коррекции из sampled softmax. Частоту оценивают потоково, прямо по данным обучения. Эту систему использовали для large-scale neural retrieval в рекомендациях YouTube.

Точный поиск ближайших соседей по 10 млн векторов на каждый запрос дорог. Google ML course советует approximate nearest neighbors и называет свой open-source ScaNN. ScaNN ищет по maximum inner product. Ещё одна известная библиотека — Faiss от Meta FAIR. Для малого и среднего масштаба подходит pgvector.

ANN — это чёрный ящик с одной ручкой: параметр поиска меняет recall на скорость. Меряйте recall@K индекса против точного поиска на своих данных. Внутренности HNSW и IVFFlat — в [[pgvector Indexes]] и [[Embeddings and Vector Search]].

```sql
-- Индекс по скалярному произведению; item-векторы посчитаны item tower офлайн
CREATE INDEX ON product_embeddings USING hnsw (embedding vector_ip_ops);

-- @userVector посчитан user tower на этом запросе.
-- <#> = ОТРИЦАТЕЛЬНОЕ u·v (Postgres сканирует индекс только ASC): ASC ставит наверх самый большой u·v
SELECT product_id, -(embedding <#> @userVector) AS dot_score
FROM product_embeddings
ORDER BY embedding <#> @userVector
LIMIT 500;
```

Фильтр `WHERE in_stock` рядом с ANN-индексом меняет результат: это filtered ANN, см. [[pgvector Indexes]].

## Ranking Models

Retrieval уже дал оценку каждому кандидату. Зачем вторая модель, и что именно она должна предсказывать?

Ranking видит сотни кандидатов, а не миллионы. Поэтому он может позволить себе тяжёлую модель и много признаков, в том числе пересечения user × item. У Covington в ranking-моделях обычно сотни признаков, примерно поровну категориальных и непрерывных.

| Семейство | Как учится на пересечениях | Где уместно |
|---|---|---|
| Logistic regression | пересечения признаков задают вручную | простой baseline, объяснимые веса |
| GBDT (градиентный бустинг деревьев) | деревья сами находят взаимодействия | табличные признаки, средний масштаб |
| Wide & Deep | wide-часть запоминает пересечения, deep-часть обобщает через embeddings | много sparse-признаков; Google Play, 2016: +3.9% app acquisitions к контролю в live-тесте |

Обычно ranking оценивает каждого кандидата отдельно (pointwise): предсказывает P(click) или P(purchase) и сортирует.

**Цель ranking-модели — это продуктовое решение.** Covington пишет, что ранжирование по click-through rate часто продвигает обманчивые видео, которые пользователь не досматривает. Поэтому YouTube в статье 2016 года предсказывал ожидаемое время просмотра через weighted logistic regression. Положительные (кликнутые) показы взвешиваются наблюдаемым временем просмотра. Выученные odds примерно равны E[T](1+P), где T — время просмотра, P — вероятность клика; при малом P это близко к E\[T].

Целей обычно несколько: клик, добавление в корзину, покупка, возврат. Модель получает несколько голов, а итоговую оценку собирают с бизнес-весами. Zhao et al. (2019, YouTube, «what to watch next») учитывают несколько конкурирующих целей через Multi-gate Mixture-of-Experts (MMoE).

Данные для обучения смещены: модель учится на том, что уже показали.

- **Selection bias.** Zhao et al. называют implicit selection bias в обратной связи пользователей одной из двух главных проблем и снижают его, встроив его моделирование в Wide & Deep-архитектуру. Подробности (отдельная лёгкая «башня» для позиции) — в самой статье.
- **Возраст примера.** Covington подаёт в обучение возраст обучающего примера, а на serving ставит этот признак в ноль (или чуть отрицательным) — чтобы модель могла учитывать свежесть.

Модель, экспортированную в ONNX, в .NET можно считать in-process через ONNX Runtime: создать `InferenceSession` и вызывать `session.Run(...)`. Сессию создавать дорого, её кэшируют. Инженерный совет, не из документации ONNX Runtime: оценивайте кандидатов батчами, а не вызовом на каждый товар. Размер батча — тоже ручка: у Wide & Deep (2016) один батч на всех кандидатов в одном потоке занял 31 мс, а батчи по 50 на 4 потоках — 14 мс при цели около 10 мс.

## Feature Store and Training-Serving Skew

Модель дала +5% offline, а в A/B — ноль или минус. Код модели тот же. Что сломалось?

Covington прямо пишет, что live A/B-результаты не всегда коррелируют с offline-экспериментами. Частая причина — `training-serving skew`: разница в качестве модели между обучением и serving. Rules of ML называют три причины:

1. Данные в training- и serving-пайплайнах обрабатываются по-разному.
2. Данные изменились между обучением и serving.
3. Обратная связь между моделью и алгоритмом.

Feature store — паттерн, который даёт одно определение признака для обоих путей. В Feast два хранилища:

- **Offline store** хранит загруженные batch-данные с историей. Из него собирают обучающие наборы через `get_historical_features`.
- **Online store** хранит только последнее значение признака на каждую сущность. Serving читает его через `get_online_features`.
- `feast materialize` переносит значения из offline store в online store.

**Point-in-time correct join.** Для каждого обучающего примера берётся значение признака на момент события, а не сегодняшнее. Иначе в обучение утекает будущее: клики, которые случились уже после показа. Это та же утечка по времени, что в offline-оценке из [[Recommender Systems]].

В Feast join идёт назад по времени от timestamp строки, не дальше TTL feature view. Тонкость: по умолчанию ограничен только event timestamp признака. Значение, которое дозаписали или исправили позже, всё равно попадёт в пример. Чтобы брать только то, что было доступно в тот момент, нужен `filter_by_created_timestamp=True`.

Rules of ML: сохраняйте признаки, использованные на serving (Rule #29); помните, что джойн-таблица меняется между обучением и serving (#31); переиспользуйте код пайплайнов (#32).

```csharp
// Фрагменты: BAD — сборка обучающего набора, GOOD — обработка запроса ленты (snapshots — признаки кандидатов этого запроса)
// ❌ BAD: training set builder читает признак из текущей таблицы — значение на сегодня
foreach (var impression in impressions)
{
    // В обучение попадает будущее: клики, случившиеся после этого показа
    var clicks7d = await userStats.GetClicksInCategory7dAsync(impression.UserId, impression.ProductCategoryId, ct);
    trainingRows.Add(new TrainingRow(clicks7d, impression.Purchased));
}

// ✅ GOOD (serving): логируем ровно те признаки, по которым модель ранжировала этот запрос
await featureLog.AppendAsync(requestId, snapshots, ct);
// Обучение: метку (купил / не купил) джойним к снимку по (requestId, ProductId)
```

Даже с feature store skew нужно ловить. Сравнивайте распределения признаков из serving-логов с распределениями в обучающем наборе и ставьте alert на расхождение.

## Latency Budget and Serving

У ленты p99 200 мс. Как распределить его по стадиям, и что делать, если один источник кандидатов тормозит?

| Шаг | Бюджет (пример) |
|---|---|
| признаки пользователя + user tower | 15 мс |
| источники кандидатов, параллельно | 40 мс |
| признаки кандидатов, один batch-запрос | 25 мс |
| ranking, один батч | 50 мс |
| фильтры и re-ranking | 10 мс |
| сериализация и сеть | 20 мс |
| запас | 40 мс |

1. **Источники работают параллельно, у каждого свой таймаут.** Медленный источник отбрасывают, а не ждут.
2. **Лента не падает.** Нет персональных кандидатов — добиваем популярными или заранее посчитанными, как в цепочке запасных вариантов из [[Recommender Systems]].
3. **Один batch-запрос вместо N.** Один multi-get признаков в feature store и вызов модели батчами, а не на каждый товар. N+1 запросов на 500 кандидатов убивают p99.
4. **Заранее считайте то, что не зависит от запроса.** Векторы и признаки товаров — офлайн. Если вектор запроса известен заранее, топ-кандидатов можно посчитать офлайн и хранить готовый список. Цена: такой список устаревает после последнего действия пользователя.
5. **Кэш готовой ленты на короткий TTL.** Он снимает нагрузку, но после покупки пользователь какое-то время видит старую ленту.

```csharp
// Тело метода GetCandidatesAsync(Guid userId, CancellationToken ct) в HomeFeedService
// ❌ BAD: источники по очереди и без таймаута — один медленный источник = медленная лента
var candidates = new List<ProductCandidate>();
foreach (var source in sources)
    candidates.AddRange(await source.FetchCandidatesAsync(userId, ct));

// ✅ GOOD: все источники параллельно, у каждого свой таймаут
var perSource = await Task.WhenAll(sources.Select(s => GetWithTimeoutAsync(s, userId, ct)));
var merged = perSource.SelectMany(list => list).DistinctBy(c => c.ProductId).ToList();

async Task<IReadOnlyList<ProductCandidate>> GetWithTimeoutAsync(
    ICandidateSource source, Guid userId, CancellationToken ct)
{
    // Связанный токен отменится и по таймауту источника, и по отмене всего запроса
    using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
    cts.CancelAfter(SourceTimeout);
    try
    {
        return await source.FetchCandidatesAsync(userId, cts.Token);
    }
    catch (OperationCanceledException) when (!ct.IsCancellationRequested)
    {
        // Сработал таймаут источника, а не отмена запроса: лента идёт без этого источника
        return Array.Empty<ProductCandidate>();
    }
}
```

`CreateLinkedTokenSource` + `CancelAfter` отменяют источник и по его таймауту, и по отмене всего запроса; фильтр `when (!ct.IsCancellationRequested)` различает эти случаи. Отмена кооперативная: источник, который игнорирует токен, всё равно задержит ленту — тогда ждут через `WaitAsync(SourceTimeout, ct)` (.NET 6+).

Если хоть одна задача упала, `Task.WhenAll` завершается Faulted со всеми исключениями. Код выше ловит только таймаут; в проде любой сбой источника тоже логируют и превращают в пустой список.

## Pitfalls & Trade-offs

1. **Candidate generation — потолок recall.** Чего нет в кандидатах, ranking не покажет. Команда месяц улучшает ranker, а recall@K retrieval низкий, и прирост упирается в него. Меряйте recall@K каждого источника отдельно.
2. **Ranking только по кликам.** Выигрыш: плотный и быстрый сигнал. Цена: наверх выходят «кликбейтные» товары и растут возвраты. YouTube (Covington, 2016) по этой причине взвешивал показы временем просмотра.
3. **Версии модели.** Переобучили item tower — перестройте индекс, иначе вектор пользователя от новой модели и индекс от старой дадут тихое падение качества без единой ошибки (см. [[Embeddings and Vector Search]]).
4. **Two-tower без пересечений.** Выигрыш: item-векторы считаются заранее, ANN работает на миллионах. Цена: башни не видят входы друг друга, поэтому пересечения user × item в retrieval не выразить; их добавляет ranking.
5. **Precompute или real-time.** Выигрыш ночных списков: дёшево и быстро. Цена: список устарел после последней покупки. Частый компромисс — кандидаты из batch, ranking в real time на свежих признаках.
6. **Обратная связь на залогированных данных.** Модель учится на том, что сама показала, и закрепляет собственный выбор. Rules of ML называют такую обратную связь одной из причин skew, а Zhao et al. — selection bias в обратной связи. Обычно лечат exploration (рассуждение, не из статьи): небольшая доля показов отдаётся новым или случайным кандидатам. Выигрыш: данные о том, что модель иначе не показала бы. Цена: краткосрочно хуже CTR на этой доле трафика.

## In Production

Типичная ошибка, не код учебного проекта (в нём нет ни воронки, ни feature store). Ranking-модель маркетплейса берёт признак `clicks_in_category_7d`. Training-пайплайн считал его ночным SQL за весь день, включая клики после показа. Serving считал его из real-time счётчика в момент запроса. Клики после показа часто идут вместе с покупкой, поэтому в обучении признак уже частично содержал ответ. На serving этих кликов ещё нет.

Симптом: offline AUC и nDCG растут, A/B — ноль или минус. Распределение признака в serving-логах заметно отличается от обучающего набора.

Исправление: point-in-time join по timestamp показа или обучение на признаках, залогированных на serving (Rule #29, BAD/GOOD-пара выше), плюс alert на расхождение распределений признаков.

## Questions

> [!qard]- Почему рекомендательные системы многостадийные? Что оптимизирует каждая стадия?
> Дорогую модель нельзя прогнать по каждой паре (пользователь, товар) на миллионах товаров в бюджете задержки. Поэтому дешёвая candidate generation сужает миллионы до сотен, а тяжёлый ranking упорядочивает эти сотни; у YouTube (2016) на схеме — millions → hundreds → dozens, у Instagram Explore (2019) — 500 → 150 → 50 → 25.
> Candidate generation оптимизирует recall, ranking — precision наверху, re-ranking — ограничения списка целиком. Trade-off: retrieval задаёт потолок качества, поэтому recall@K каждого источника меряют отдельно.

> [!qard]- Как работает two-tower модель и почему её можно обслуживать через ANN? Чего она не умеет?
> Две сети: user tower и item tower выдают векторы, оценка — скалярное произведение. Башни не видят входы друг друга, поэтому item-векторы считаются офлайн и индексируются, а на запрос user tower запускается один раз и делает ANN-поиск по inner product.
> Учат на in-batch negatives; популярные товары штрафуются чаще, это поправляют logQ-коррекцией на частоту товара. Чего не умеет: признаков-пересечений user × item — это работа ranking.

> [!qard]- Что такое training-serving skew и как его предотвратить?
> Разница качества модели между обучением и serving. Причины по Rules of ML: разная обработка данных в двух пайплайнах, изменение данных между обучением и serving, обратная связь модели.
> Защита: одно определение признака в feature store (offline и online store), point-in-time join по timestamp события, логирование признаков на serving и обучение на них, мониторинг распределений. В Feast по умолчанию ограничен только event timestamp, поэтому дозаписанные позже значения могут протечь.

> [!qard]- Что должна предсказывать ranking-модель: CTR или что-то ещё?
> То, что нужно продукту. Ранжирование по CTR у YouTube (2016) продвигало видео, которые не досматривают, поэтому там предсказывают ожидаемое время просмотра через weighted logistic regression с весом показа = время просмотра.
> На маркетплейсе — покупку и ценность, с учётом возвратов: несколько голов (клик, корзина, покупка) и бизнес-веса, как MMoE у Zhao et al. Плюс поправка на selection bias: модель учится на том, что сама показала.

> [!qard]- Спроектируйте ленту рекомендаций с p99 200 мс. Что делать, если источник кандидатов тормозит?
> Бюджет делится по стадиям: user tower, параллельные источники, один batch-запрос признаков, один батч ranking, re-ranking, сеть и запас. Каждый источник получает свой таймаут через linked `CancellationTokenSource` + `CancelAfter`; медленный отбрасывается, и лента идёт без него.
> Что не зависит от запроса, считается заранее; при нехватке кандидатов лента добивается популярными, а не падает. Trade-off: precompute и кэш ленты дают скорость, но платят свежестью после последнего действия пользователя.

## Related

- [[Recommender Systems]] — подходы, cold start, offline и online оценка; родительский hub.
- [[Collaborative Filtering]] — matrix factorization, ALS / WALS.
- [[Diversity and Re-ranking]] — MMR, calibration, бизнес-правила re-ranking.
- [[Embeddings and Vector Search]] — embeddings, версия модели, ANN.
- [[pgvector Indexes]] — HNSW, IVFFlat, filtered ANN.
- [[Embedding Models]] — contrastive обучение и негативы.
- [[Reranking]] — та же идея «дёшево и широко → дорого и узко» в поиске.
- [[Retrieval Metrics]] — recall@K, nDCG.
- [[LLM Evaluation]] — метрики и A/B.

## References

- Covington, Adams, Sargin, 2016 — Deep Neural Networks for YouTube Recommendations: https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/
- Yi et al., 2019 — Sampling-Bias-Corrected Neural Modeling for Large Corpus Item Recommendations: https://research.google/pubs/sampling-bias-corrected-neural-modeling-for-large-corpus-item-recommendations/
- Cheng et al., 2016 — Wide & Deep Learning for Recommender Systems: https://arxiv.org/abs/1606.07792
- Zhao et al., 2019 — Recommending What Video to Watch Next: A Multitask Ranking System: https://research.google/pubs/recommending-what-video-to-watch-next-a-multitask-ranking-system/
- Meta AI, 2019 — Powered by AI: Instagram's Explore recommender system: https://ai.meta.com/blog/powered-by-ai-instagrams-explore-recommender-system/
- Google for Developers — Recommendation Systems: Retrieval: https://developers.google.com/machine-learning/recommendation/dnn/retrieval
- Google for Developers — Recommendation Systems: Softmax DNN: https://developers.google.com/machine-learning/recommendation/dnn/softmax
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
- Microsoft Learn — Task.WhenAll: https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall
- Microsoft Learn — Cancellation in managed threads: https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads
