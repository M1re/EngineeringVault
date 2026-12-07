---
publish: true
title: Collaborative Filtering
created: 2026-12-07
modified: 2026-12-07T14:44:31.303Z
published: 2026-12-07T14:44:31.303Z
tags:
  - recommender-systems
  - collaborative-filtering
  - matrix-factorization
summary: User-item matrix, item-based соседи, matrix factorization (SGD, ALS, WALS), confidence для implicit feedback по Hu et al., ML.NET MatrixFactorization и cold start для факторной модели.
status: done
---

> [!summary]
> Обзор CF против content-based, implicit-сигналы и cold start в целом разобраны в [[Recommender Systems]].
> Здесь — как CF устроен внутри: user-item matrix, item-based соседи, matrix factorization через SGD, ALS и WALS, confidence для implicit feedback и CF в .NET.
> Senior строит на этом блок «с этим туром также бронируют» и отвечает на классический вопрос интервью «объясните matrix factorization».

## User-Item Matrix

Миллион пользователей, десять тысяч туров. Как выглядят данные для CF, и почему это не обычная таблица в памяти?

CF смотрит только на поведение и не знает атрибутов туров ([[Recommender Systems]]). Его данные — **user-item matrix** R: строка — пользователь, столбец — тур, ячейка — оценка (explicit) или число событий (implicit). Пример всей заметки — типичный крупный сервис бронирования туров, не учебный проект.

```text
          Rome  Oslo  Bali  Cusco  Lima
user-1     5     ·     ·     4      ·
user-2     ·     3     ·     ·      ·
user-3     4     ·     5     ·      ·
```

Почти все ячейки пустые. Наша арифметика: 10⁶ × 10⁴ = 10¹⁰ ячеек; если пользователь касается ~20 туров, непустых 2·10⁷, то есть 0.2%. Sarwar et al. пишут, что даже активные пользователи e-commerce покупают меньше 1% товаров. Поэтому R хранят как тройки `(travelerId, tripId, value)` — sparse matrix, по сути таблицу взаимодействий.

Пустая ячейка значит «неизвестно», а не «не понравилось». На этом держится вся заметка. Explicit-алгоритмы работают с немногими известными оценками и игнорируют пропуски; для implicit Hu et al. задают значение всем ячейкам, и нет события — r\_ui = 0.

Koren, Bell и Volinsky делят CF на две семьи: neighbourhood methods (похожесть туров или пользователей; просто и объяснимо) и latent factor models (вектор скрытых факторов на пользователя и тур; на данных вроде Netflix Prize точнее классических соседей, модель компактна).

## Neighbourhood Methods

«С этим туром также бронируют» — как это посчитать, и почему Amazon считает похожесть товаров, а не людей?

**User-based** находит пользователей с похожим вкусом и по их оценкам предсказывает оценки целевого пользователя. Linden et al.: такой «traditional» CF почти не считает offline, а онлайн-работа растёт с числом клиентов и товаров — O(MN) в худшем случае, около O(M + N) на практике.

**Item-based** оценивает интерес к туру по оценкам того же пользователя за «соседние» туры. Соседи — туры, которые один человек оценивает похоже. Amazon строит таблицу похожих товаров из того, что покупают вместе.

Почему item-based выигрывает:

1. Набор товаров статичен по сравнению с пользователями, поэтому соседей товаров можно предвычислить.
2. Дорогую таблицу строят offline: O(N²M) в худшем случае, около O(NM) на практике.
3. Онлайн-часть зависит только от числа товаров пользователя, не от каталога и числа клиентов.
4. Выигрыш в качестве у Sarwar «not significantly large»; главный выигрыш — онлайн-скорость.

Похожесть туров — cosine между их векторами по пользователям. Для бинарных данных (бронировал или нет) это |A ∩ B| / sqrt(|A|·|B|), где A и B — пользователи, забронировавшие каждый тур (наша арифметика). Для звёзд есть adjusted cosine: из каждой пары оценок вычитают среднюю оценку пользователя, чтобы строгий и щедрый были сравнимы.

Прогноз: берут k самых похожих туров среди оценённых пользователем и считают взвешенное среднее его оценок: P(u,i) = Σ\_N s\_iN · R\_uN / Σ\_N |s\_iN|, где N — похожие туры, которые u оценил. Делитель — сумма |sim|, он держит прогноз в шкале оценок. Хранить все пары — O(n²) памяти, поэтому для тура держат только k похожих; Sarwar называет k model size: больше k — выше качество, но медленнее.

```csharp
public static class CoBookingSimilarity
{
    // a, b — пользователи, забронировавшие тур A и тур B
    public static double BinaryCosine(HashSet<Guid> a, HashSet<Guid> b)
    {
        if (a.Count == 0 || b.Count == 0) return 0;
        var common = a.Count(b.Contains); // сколько людей бронировали оба тура
        return common / Math.Sqrt(a.Count * (double)b.Count);
    }
}
// Offline batch: для каждого тура сохраняем top-20 похожих. Онлайн — lookup по броням пользователя.
```

Item-based сразу реагирует на новое действие и работает уже с двумя-тремя товарами. Его легко объяснить: пользователь знает свои прошлые туры, а «похожих людей» не знает. Слабость на implicit-данных: он не отличает предпочтение от уверенности в нём.

## Matrix Factorization

Объясните matrix factorization на доске. Почему не SVD из учебника, и чем ALS отличается от SGD?

Пользователь u и тур i получают по вектору из f скрытых факторов, прогноз — их dot product: r̂\_ui = q\_iᵀp\_u. Типичное f — «say, 20 to 100» у Koren, 20–200 у Hu. Факторы учатся сами: иногда они читаются (комедия или драма), иногда не толкуются совсем. Оси «serious vs escapist» в статье — гипотетическая иллюстрация, а не выученный фактор.

Почему не классический SVD. Он не определён на матрице с пропусками, а заполнять их дорого: данных становится намного больше, и неточное заполнение искажает их. Поэтому учатся только на известных ячейках с L2-регуляризацией. λ штрафует большие векторы, чтобы модель не переобучилась на немногих оценках; её подбирают cross-validation:

```text
min  Σ_(u,i) ∈ κ  (r_ui − q_iᵀp_u)²  +  λ(‖q_i‖² + ‖p_u‖²)        κ — известные оценки
```

**Biases.** Часть оценки не зависит от пары: r̂\_ui = μ + b\_i + b\_u + q\_iᵀp\_u — общее среднее, смещение тура, смещение пользователя и взаимодействие. Пример из статьи: μ = 3.7, Titanic +0.5, строгий Joe −0.3, прогноз 3.9. Biases «capture much of the observed signal», поэтому их моделируют аккуратно.

**SGD** идёт по всем известным оценкам, считает ошибку e\_ui = r\_ui − q\_iᵀp\_u и сдвигает оба вектора против градиента. Метод прост и довольно быстр; цена — подбор learning rate и много проходов.

```csharp
public static class FactorUpdate
{
    // Один шаг SGD по одной известной оценке: звёзды пользователя за тур
    public static void SgdStep(float[] user, float[] tour, float rating, float learningRate, float lambda)
    {
        float err = rating - user.Zip(tour, (x, y) => x * y).Sum();
        for (int f = 0; f < user.Length; f++)
        {
            float p = user[f]; // старое значение: шаг для тура берёт вектор пользователя до обновления
            user[f] += learningRate * (err * tour[f] - lambda * p);
            tour[f] += learningRate * (err * p - lambda * tour[f]);
        }
    }
}
```

**ALS** (alternating least squares). Целевая функция не выпуклая, но с зафиксированными векторами туров становится квадратичной и решается точно. Каждый p\_u — ridge regression (least squares с L2-штрафом) с закрытой формой (наша запись): p\_u = (QᵀQ + λn\_u I)⁻¹ Qᵀ r\_u, где Q — векторы n\_u туров, которые u оценил; n\_u появляется, потому что в формуле выше штраф стоит в каждом слагаемом. Потом фиксируют пользователей и решают туры; каждый шаг уменьшает loss.

Koren: в целом SGD проще и быстрее, но ALS выгоднее в двух случаях. Первый — нужен параллелизм: каждый p\_u считается независимо. Второй — implicit-данные: выборка не разрежена, и проход по каждой ячейке, как в SGD, непрактичен.

**WALS** (weighted ALS, Google): loss — сумма по наблюдённым ячейкам плюс w₀ × сумма по ненаблюдённым, которые считаются нулями. Гиперпараметр w₀ не даёт одному слагаемому задавить другое. Каждая стадия решается точно через линейную систему и распределяется по машинам.

Прогноз — dot product, поэтому top-N на большом каталоге — ANN-поиск (approximate nearest neighbour) по векторам туров: [[Recommendation Pipeline at Scale]], [[Embeddings and Vector Search]].

## Implicit Feedback and Confidence

Один пользователь открыл тур 20 раз, другой — один раз. Это оценки 20 и 1? И что делать с турами, которые он не видел?

В implicit feedback нет негативного сигнала ([[Recommender Systems]]). Hu, Koren и Volinsky (ICDM 2008): пропуски нельзя игнорировать, как в explicit, ведь именно в них лежит большая часть негатива. Число в explicit — предпочтение, число в implicit — уверенность. 20 просмотров значат не «нравится в 20 раз сильнее», а «мы увереннее, что нравится».

Поэтому счётчик r\_ui делят на две величины:

- **preference** p\_ui = 1, если r\_ui > 0, иначе 0;
- **confidence** c\_ui = 1 + α·r\_ui: даже у пустой ячейки минимальная уверенность 1, и она растёт с числом событий.

В экспериментах авторов α = 40 дало хорошие результаты. Есть лог-вариант c\_ui = 1 + α·log(1 + r\_ui/ε); для ТВ-данных со счётчиками до сотен авторы применяли его, с ε = 10⁻⁸. По линейной формуле с α = 40 (наша арифметика): нет просмотров — p = 0, c = 1; один — p = 1, c = 41; двадцать — p = 1, c = 801.

Непросмотренный тур входит в loss как слабый «0», просмотренный — как сильная «1». Loss считается по **всем** парам u, i:

```text
min  Σ_(u,i)  c_ui (p_ui − x_uᵀy_i)²  +  λ( Σ_u ‖x_u‖² + Σ_i ‖y_i‖² )
```

Слагаемых m·n, легко миллиарды, и это делает SGD непрактичным; авторы используют ALS. С фиксированными Y вектор пользователя — x\_u = (YᵀCᵘY + λI)⁻¹ YᵀCᵘ p(u), где Cᵘ — диагональ из c\_ui, а p(u) — вектор preferences пользователя.

Наивно YᵀCᵘY стоит O(f²n) (наша арифметика) на каждого из m пользователей. Трюк из статьи:

1. До цикла по пользователям один раз считают YᵀY размером f×f, за O(f²n).
2. Для пользователя YᵀCᵘY = YᵀY + Yᵀ(Cᵘ − I)Y, а в Cᵘ − I ненулевые только n\_u его туров.
3. Значит, x\_u стоит O(f²n\_u + f³), а все m пользователей — O(f²N + f³m), где N — число ненулевых наблюдений. Время линейно по размеру входа.
4. Затем так же пересчитывают туры. Типичное число проходов (sweeps) — 10. Трюк работает, потому что всем пустым ячейкам дана одна и та же confidence.

Confidence важна: факторизация сырых счётчиков или бинарных p без confidence у Hu заметно хуже полной модели.

## Collaborative Filtering in .NET

Нужно «с этим туром также бронируют» в ASP.NET Core-сервисе. Что есть в .NET, и что делать с новым пользователем?

В ML.NET есть `MatrixFactorizationTrainer`: NuGet `Microsoft.ML.Recommender`, namespace `Microsoft.ML.Trainers`, внутри — библиотека LIBMF. Вход — три колонки в формате COO (тройки строка, столбец, значение — как на схеме выше): индекс строки и столбца **key**-типа и значение `Single`; выход — колонка `Score`. Строковые id превращают в ключи через `MapValueToKey`.

```csharp
public sealed class TourInteraction
{
    public string TravelerId { get; set; } = "";
    public string TripId { get; set; } = "";
    public float Label { get; set; } // звёзды после поездки, 1–5
}

// trainData — IDataView из TourInteraction
var pipeline = mlContext.Transforms.Conversion.MapValueToKey("userKey", nameof(TourInteraction.TravelerId))
    .Append(mlContext.Transforms.Conversion.MapValueToKey("tourKey", nameof(TourInteraction.TripId)))
    .Append(mlContext.Recommendation().Trainers.MatrixFactorization(new MatrixFactorizationTrainer.Options
    {
        MatrixRowIndexColumnName = "userKey",    // id типа string тренер не принимает, только key
        MatrixColumnIndexColumnName = "tourKey",
        LabelColumnName = nameof(TourInteraction.Label),
        ApproximationRank = 32, NumberOfIterations = 20,
    }));
var model = pipeline.Fit(trainData);
```

Режим задаёт `LossFunction`. Defaults Learn не печатает; по исходникам `ApproximationRank` = 8, `LearningRate` = 0.1, `NumberOfIterations` = 20, `Lambda` = 0.1, `LossFunction` = `SquareLossRegression`.

- `SquareLossRegression` — default, explicit-оценки, решается стохастическим градиентом.
- `SquareLossOneClass` — implicit, все наблюдённые значения равны 1, решается coordinate descent. Свой solver ML.NET не называет ALS.

В one-class режиме `C` — значение, которое получают ненаблюдённые ячейки. `Alpha` — вес их loss, обычно маленький: Alpha = (#observed) / (#unobserved) уравнивает обе части, но лучшее значение зависит от данных. Идея та же, что в WALS и у Hu: пустые ячейки — слабые нули с малым весом. Один ли это алгоритм, источники не говорят.

В документации top-N получают так: скорят кандидатов и сортирует LINQ, `OrderByDescending(...).Take(n)`, исключая уже купленное. На практике top-N считают batch job и кладут в хранилище. Скорите в запросе — берите `PredictionEnginePool`: `PredictionEngine` не thread-safe.

В ONNX модель не экспортируется, но факторы достать можно: по исходникам `MatrixFactorizationModelParameters` отдаёт `LeftFactorMatrix` и `RightFactorMatrix` плоскими списками. Другой путь — учить вне .NET. Spark MLlib ALS с `implicitPrefs = true` берёт подход статьи «Collaborative Filtering for Implicit Feedback Datasets», а его `alpha` по умолчанию 1.0, не 40. Python-библиотека `implicit` реализует ALS по той же статье.

**Cold start.** У нового пользователя нет вектора. По исходникам ML.NET ключ 0 или ключ вне обученного диапазона даёт `NaN`; Spark по умолчанию тоже отдаёт NaN. Проверяйте `float.IsNaN(score)` и уходите в fallback.

Если взаимодействий уже несколько, переобучать модель не нужно. Google называет это projection in WALS: векторы другой стороны фиксируют и решают одну ridge regression; описан новый тур, и «the same can be done for a new user». Это тот же шаг ALS. Тур совсем без взаимодействий CF не умеет: нужны атрибуты или цепочка запасных вариантов из [[Recommender Systems]].

## Pitfalls & Trade-offs

1. **Пропуск = 0 или только позитивы.** Заполните пустые ячейки explicit-модели нулями — она выучит «не видел = не понравилось». Подайте регрессии одни строки `Label = 1` — выучит «всё = 1» (In Production).
2. **Похожесть на малом пересечении.** Два редких тура забронировал один человек: cosine = 1 / sqrt(1·1) = 1.0, и пара встаёт в верх «также бронируют». Наше правило, не из источника: порог минимума общих пользователей или сжатие похожести к 0 при малом пересечении.
3. **Концентрация на популярном.** Популярное предсказать проще, и модель «prefers to stay with the safe recommendations». Сравнивайте с popular ([[Recommender Systems]]) и следите за coverage → [[Diversity and Re-ranking]].
4. **Факторы разных версий.** Факторы не уникальны: UVᵀ = (UR)(VR)ᵀ для любой ортогональной R. Вектор пользователя из v1 бессмыслен против векторов туров из v2. Экспортируйте обе стороны вместе и версионируйте.
5. **ALS против SGD.** ALS даёт параллельный расчёт и справляется с плотным implicit-loss; платите только squared loss и системой f×f на каждого пользователя. SGD даёт любой loss и лёгкие biases; платите подбором learning rate и непрактичностью на loss по всем парам.
6. **Соседи против факторов.** Item-based объясним, сразу видит новое действие, считается простым batch; платите шумом на редких турах и отсутствием скрытой структуры. MF компактна и обычно точнее; платите переобучением, cold start и слабыми объяснениями.

## In Production

Типичная ошибка, не код проекта. Сервис бронирования выгружает брони и сохранения как строки с `Label = 1` и обучает ML.NET MF с настройками по умолчанию.

Симптом: offline почти все кандидаты получают score около 1. Порядок задаёт шум, модель не обгоняет popular, блок «для вас» выглядит случайным.

Причина: default loss — регрессия по наблюдённым ячейкам. Если наблюдены одни единицы, прогноз «1 везде» идеально подходит под данные: негатива нет, пропуски модель не видит. Исправление — one-class loss или confidence-weighted ALS вне .NET.

```csharp
// ❌ BAD: в данных только Label = 1, LossFunction по умолчанию — SquareLossRegression
var options = new MatrixFactorizationTrainer.Options
{
    MatrixRowIndexColumnName = "userKey", MatrixColumnIndexColumnName = "tourKey",
    LabelColumnName = nameof(TourInteraction.Label),
};

// ✅ GOOD (то же options, плюс): one-class — пустые ячейки входят в loss со значением C и весом Alpha
options.LossFunction = MatrixFactorizationTrainer.LossFunctionType.SquareLossOneClass;
options.Alpha = 0.002; // иллюстрация, подбирать на dev: #observed / #unobserved при заполнении 0.2%
```

## Questions

> [!qard]- Чем user-based CF отличается от item-based, и почему в e-commerce обычно item-based?
> User-based ищет похожих людей, item-based — похожие товары по совместному поведению. Item-based масштабируется: набор товаров статичен относительно пользователей, таблицу похожих строят offline, а онлайн-работа зависит только от числа товаров пользователя.
> Выигрыш в качестве у Sarwar небольшой, главное — скорость и объяснимость. Цена: шумная похожесть у редких товаров, нужен порог пересечения.

> [!qard]- Объясните matrix factorization: что такое latent factors, почему не классический SVD, и чем ALS отличается от SGD?
> Пользователь и товар получают векторы из f факторов (десятки–сотни), прогноз — dot product, часто плюс μ и biases. SVD не определён на матрице с пропусками, а заполнение дорого и искажает данные, поэтому учатся только на известных ячейках с L2-регуляризацией.
> SGD идёт по каждой оценке и двигает оба вектора: просто, любой loss, но нужен learning rate. ALS фиксирует одну сторону и точно решает ridge regression для другой: параллелится и годится для implicit-loss по всем парам, но только squared loss.

> [!qard]- Как обучать CF на implicit feedback? Что такое confidence у Hu, Koren, Volinsky, и почему там ALS?
> Счётчик r делят на preference p = \[r > 0] и confidence c = 1 + α·r: число событий говорит об уверенности, а не о силе симпатии. Loss считается по всем парам, пустые ячейки — слабые нули с c = 1.
> Пар m·n, поэтому SGD непрактичен. ALS с трюком YᵀCᵘY = YᵀY + Yᵀ(Cᵘ − I)Y стоит O(f²N + f³m), линейно по числу ненулей. α подбирают на dev.

> [!qard]- Модель MF обучена. Как рекомендовать новому пользователю и новому туру без переобучения?
> Есть несколько взаимодействий — projection in WALS: фиксируем векторы другой стороны и решаем одну ridge regression, это один шаг ALS. Нет взаимодействий — CF бессилен.
> Тогда fallback: популярное для нового пользователя, атрибуты для нового тура. В ML.NET ключ вне обученного диапазона даёт NaN, его проверяют явно.

> [!qard]- Как сделать CF в .NET, и что сломается на implicit-данных с настройками по умолчанию?
> ML.NET `MatrixFactorization` из `Microsoft.ML.Recommender`: id через `MapValueToKey`, выход `Score`, top-N — скорить кандидатов и сортировать. Default loss — регрессия по наблюдённым ячейкам: на одних единицах модель выучит «1 везде».
> Для implicit нужен `SquareLossOneClass` с `Alpha` (вес пустых ячеек) и `C` (их значение). Альтернатива — ALS в Spark или `implicit`, а .NET отдаёт dot product по экспортированным факторам.

## Related

- [[Recommender Systems]] — хаб: content-based против CF, сигналы, cold start, оценка.
- [[Recommendation Pipeline at Scale]] — candidate generation, two-tower models, ANN serving.
- [[Diversity and Re-ranking]] — MMR, coverage, novelty.
- [[Embeddings and Vector Search]] — векторы, inner product, pgvector.
- [[pgvector Indexes]] — HNSW и IVFFlat для поиска по векторам туров.
- [[Retrieval Metrics]] — метрики ранжирования.

## References

- Hu, Koren, Volinsky, 2008 — Collaborative Filtering for Implicit Feedback Datasets: http://yifanhu.net/PUB/cf.pdf
- Koren, Bell, Volinsky, 2009 — Matrix Factorization Techniques for Recommender Systems: https://datajobs.com/data-science-repo/Recommender-Systems-\[Netflix].pdf
- Sarwar, Karypis, Konstan, Riedl, 2001 — Item-Based Collaborative Filtering Recommendation Algorithms: https://archives.iw3c2.org/www10/cdrom/papers/519/
- Linden, Smith, York, 2003 — Amazon.com Recommendations: Item-to-Item Collaborative Filtering: https://www.cs.umd.edu/~samir/498/Amazon-Recommendations.pdf
- Google for Developers — Matrix factorization: https://developers.google.com/machine-learning/recommendation/collaborative/matrix
- Google for Developers — Collaborative filtering: advantages and disadvantages: https://developers.google.com/machine-learning/recommendation/collaborative/summary
- Microsoft Learn — MatrixFactorizationTrainer: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.trainers.matrixfactorizationtrainer
- Microsoft Learn — RecommendationTrainers.MatrixFactorization: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.recommendationcatalog.recommendationtrainers.matrixfactorization
- Microsoft Learn — Tutorial: Build a movie recommender: https://learn.microsoft.com/en-us/dotnet/machine-learning/tutorials/movie-recommendation
- dotnet/machinelearning — MatrixFactorizationTrainer.cs (defaults): https://github.com/dotnet/machinelearning/blob/main/src/Microsoft.ML.Recommender/MatrixFactorizationTrainer.cs
- dotnet/machinelearning — MatrixFactorizationPredictor.cs (factors, NaN): https://github.com/dotnet/machinelearning/blob/main/src/Microsoft.ML.Recommender/MatrixFactorizationPredictor.cs
- Apache Spark — Collaborative Filtering (ALS): https://spark.apache.org/docs/latest/ml-collaborative-filtering.html
- implicit — Fast Python Collaborative Filtering for Implicit Datasets: https://benfred.github.io/implicit/
- pgvector — README: https://github.com/pgvector/pgvector
