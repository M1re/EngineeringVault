---
publish: true
title: Collaborative Filtering
created: 2026-12-07
modified: 2026-12-08T14:13:58.364Z
published: 2026-12-08T14:13:58.364Z
tags:
  - recommender-systems
  - collaborative-filtering
  - matrix-factorization
summary: User-item matrix, item-based соседи, matrix factorization (SGD, ALS, WALS), confidence для implicit feedback по Hu et al., ML.NET MatrixFactorization и cold start для факторной модели.
status: done
order: 2
prereqs:
  - "[[Recommender Systems]]"
---

> [!summary]
> Обзор CF против content-based, implicit-сигналы и cold start в целом разобраны в [[Recommender Systems]].
> Здесь — как CF устроен внутри: user-item matrix, item-based соседи, matrix factorization через SGD и ALS, confidence для implicit feedback и CF в .NET.
> На этом строят блок «с этим туром также бронируют» и отвечают на классический вопрос «объясните matrix factorization».

## User-Item Matrix

Миллион пользователей, десять тысяч туров. Как выглядят данные для CF, и почему это не обычная таблица в памяти?

CF смотрит только на поведение и не знает атрибутов туров. Его данные — **user-item matrix**: строка — пользователь, столбец — тур, ячейка — оценка (explicit) или число событий (implicit). Пример заметки — типичный крупный сервис бронирования туров, не учебный проект.

```text
          Rome  Oslo  Bali  Cusco  Lima
user-1     5     ·     ·     4      ·
user-2     ·     3     ·     ·      ·
user-3     4     ·     5     ·      ·
```

Почти все ячейки пустые. Даже активные покупатели e-commerce берут меньше 1% товаров (Sarwar et al.). Поэтому матрицу хранят как тройки `(travelerId, tripId, value)` — по сути таблицу взаимодействий.

Пустая ячейка значит «неизвестно», а не «не понравилось». На этом держится вся заметка.

CF делят на две семьи (Koren, Bell, Volinsky):

- **Neighbourhood methods** — похожесть туров или пользователей. Просто и объяснимо.
- **Latent factor models** — вектор скрытых факторов на пользователя и тур. На данных вроде Netflix Prize точнее соседей, модель компактна.

## Neighbourhood Methods

«С этим туром также бронируют» — как это посчитать, и почему Amazon считает похожесть товаров, а не людей?

**User-based** находит людей с похожим вкусом и по их оценкам предсказывает оценки пользователя. Онлайн-работа растёт с числом клиентов и товаров.

**Item-based** оценивает интерес к туру по оценкам того же пользователя за «соседние» туры — те, которые люди оценивают похоже. Amazon строит таблицу похожих товаров из того, что покупают вместе.

Почему item-based выигрывает:

1. Набор товаров стабильнее набора пользователей, поэтому соседей товаров можно предвычислить.
2. Дорогую таблицу похожести строят offline.
3. Онлайн-часть зависит только от числа товаров пользователя. Выигрыш в качестве при этом небольшой.

Похожесть туров — cosine между их векторами по пользователям. Для бинарных данных (бронировал или нет) это число общих пользователей, делённое на корень из произведения размеров двух групп. Прогноз — взвешенное среднее оценок пользователя за k самых похожих туров. Для каждого тура хранят только top-k похожих: больше k — точнее, но медленнее.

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

Item-based сразу реагирует на новое действие и работает уже с двумя-тремя товарами. Его легко объяснить: пользователь знает свои прошлые туры, а «похожих людей» не знает.

## Matrix Factorization

Объясните matrix factorization на доске. Почему не SVD из учебника, и чем ALS отличается от SGD?

Пользователь и тур получают по вектору из десятков–сотен скрытых факторов. Прогноз — их dot product. Факторы учатся сами: иногда они читаются (комедия или драма), иногда не толкуются совсем.

Классический SVD не определён на матрице с пропусками, а заполнять их дорого и искажает данные. Поэтому учатся только на известных ячейках: минимизируют квадрат ошибки прогноза плюс L2-регуляризацию. Регуляризация штрафует большие векторы, чтобы модель не переобучилась на немногих оценках.

**Biases.** Часть оценки не зависит от пары: общее среднее, смещение тура (его все любят) и смещение пользователя (он строгий). Прогноз = среднее + смещения + dot product. Biases объясняют большую часть сигнала.

**SGD** идёт по известным оценкам, считает ошибку и сдвигает оба вектора против градиента. Прост и быстр; цена — подбор learning rate и много проходов.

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

**ALS** (alternating least squares) фиксирует векторы туров. Задача для каждого пользователя становится обычной ridge regression и решается точно. Потом фиксируют пользователей и решают туры. Каждый шаг уменьшает ошибку.

SGD обычно проще и быстрее. ALS выгоднее в двух случаях: нужен параллелизм (каждый пользователь считается независимо) и implicit-данные, где ошибку считают по всем ячейкам.

**WALS** (weighted ALS, Google) добавляет в loss ненаблюдённые ячейки как нули с малым весом w₀. Вес не даёт им задавить наблюдённые.

Прогноз — dot product, поэтому top-N на большом каталоге — ANN-поиск по векторам туров ([[Recommendation Pipeline]], [[Vector Search]]).

## Implicit Feedback and Confidence

Один пользователь открыл тур 20 раз, другой — один раз. Это оценки 20 и 1?

Нет. Hu, Koren и Volinsky (2008): число в explicit — предпочтение, число в implicit — уверенность. 20 просмотров значат не «нравится в 20 раз сильнее», а «мы увереннее, что нравится». Пропуски нельзя игнорировать: в них лежит большая часть негатива.

Поэтому счётчик делят на две величины:

- **preference** = 1, если событие было, иначе 0;
- **confidence** растёт с числом событий; у пустой ячейки — минимальная уверенность 1.

Непросмотренный тур входит в loss как слабый «0», просмотренный — как сильная «1». Loss считается по **всем** парам пользователь-тур, а их легко миллиарды. SGD здесь непрактичен, поэтому авторы используют ALS. Их трюк: у всех пустых ячеек одинаковая confidence, поэтому общую часть считают один раз, а на пользователя остаётся работа только по его турам. Время растёт линейно по числу событий.

Confidence важна: факторизация сырых счётчиков или бинарных preference без неё у Hu заметно хуже.

## Collaborative Filtering in .NET

Нужно «с этим туром также бронируют» в ASP.NET Core-сервисе. Что есть в .NET, и что делать с новым пользователем?

В ML.NET есть `MatrixFactorizationTrainer` (NuGet `Microsoft.ML.Recommender`, внутри — LIBMF). Вход — индекс строки и столбца **key**-типа и значение `Single`; выход — колонка `Score`. Строковые id превращают в ключи через `MapValueToKey`.

```csharp
public sealed class TourInteraction
{
    public string TravelerId { get; set; } = "";
    public string TripId { get; set; } = "";
    public float Label { get; set; } // звёзды после поездки, 1–5
}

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

Режим задаёт `LossFunction`:

- `SquareLossRegression` — default, для explicit-оценок.
- `SquareLossOneClass` — для implicit: наблюдённые значения равны 1, пустые ячейки получают значение `C` с малым весом `Alpha`. Идея та же, что в WALS.

Top-N получают так: скорят кандидатов и сортируют, исключая уже купленное. На практике top-N считает batch job. Скорите в запросе — берите `PredictionEnginePool`: `PredictionEngine` не thread-safe.

Другой путь — учить вне .NET: Spark MLlib ALS с `implicitPrefs = true` или Python-библиотека `implicit` реализуют подход Hu et al.

**Cold start.** У нового пользователя нет вектора: ML.NET и Spark по умолчанию отдают `NaN`. Проверяйте `float.IsNaN(score)` и уходите в fallback. Если взаимодействий уже несколько, переобучать не нужно: projection in WALS фиксирует векторы туров и решает одну ridge regression — тот же шаг ALS. Тур совсем без взаимодействий CF не умеет: нужны атрибуты ([[Recommender Systems]]).

## Pitfalls & Trade-offs

1. **Пропуск = 0 или только позитивы.** Заполните пустые ячейки explicit-модели нулями — она выучит «не видел = не понравилось». Подайте регрессии одни строки `Label = 1` — выучит «всё = 1».
2. **Похожесть на малом пересечении.** Два редких тура забронировал один человек: cosine = 1.0, и пара встаёт в верх «также бронируют». Правило: порог минимума общих пользователей.
3. **Концентрация на популярном.** Популярное предсказать проще. Сравнивайте с popular и следите за coverage ([[Diversity]]).
4. **Факторы разных версий.** Факторы не уникальны: их можно «повернуть» без изменения прогнозов. Вектор пользователя из v1 бессмыслен против векторов туров из v2. Экспортируйте обе стороны вместе и версионируйте.
5. **ALS против SGD.** ALS даёт параллельный расчёт и справляется с loss по всем парам; платите только squared loss. SGD даёт любой loss и лёгкие biases; платите подбором learning rate.
6. **Соседи против факторов.** Item-based объясним и сразу видит новое действие; платите шумом на редких турах. MF компактна и обычно точнее; платите cold start и слабыми объяснениями.

## In Production

Типичная ошибка. Сервис бронирования выгружает брони и сохранения как строки с `Label = 1` и обучает ML.NET MF с настройками по умолчанию.

Симптом: почти все кандидаты получают score около 1. Порядок задаёт шум, модель не обгоняет popular, блок «для вас» выглядит случайным.

Причина: default loss — регрессия по наблюдённым ячейкам. Если наблюдены одни единицы, прогноз «1 везде» идеально подходит под данные. Исправление — one-class loss или confidence-weighted ALS вне .NET.

```csharp
// ❌ BAD: в данных только Label = 1, LossFunction по умолчанию — SquareLossRegression
var options = new MatrixFactorizationTrainer.Options
{
    MatrixRowIndexColumnName = "userKey", MatrixColumnIndexColumnName = "tourKey",
    LabelColumnName = nameof(TourInteraction.Label),
};

// поверх тех же options:
// ✅ GOOD: one-class — пустые ячейки входят в loss со значением C и весом Alpha
options.LossFunction = MatrixFactorizationTrainer.LossFunctionType.SquareLossOneClass;
options.Alpha = 0.002; // иллюстрация, подбирать на dev
```

## Questions

> [!qard]- Чем user-based CF отличается от item-based, и почему в e-commerce обычно item-based?
> User-based ищет похожих людей, item-based — похожие товары по совместному поведению. Item-based масштабируется: таблицу похожих строят offline, а онлайн-работа зависит только от числа товаров пользователя.
> Выигрыш в качестве небольшой, главное — скорость и объяснимость. Цена: шумная похожесть у редких товаров, нужен порог пересечения.

> [!qard]- Объясните matrix factorization: что такое latent factors, почему не SVD, и чем ALS отличается от SGD?
> Пользователь и товар получают векторы скрытых факторов, прогноз — dot product плюс biases. SVD не определён на матрице с пропусками, поэтому учатся только на известных ячейках с L2-регуляризацией.
> SGD идёт по каждой оценке и двигает оба вектора: просто, любой loss. ALS фиксирует одну сторону и точно решает ridge regression для другой: параллелится и годится для implicit-loss по всем парам.

> [!qard]- Как обучать CF на implicit feedback, и что такое confidence?
> Счётчик делят на preference (было событие или нет) и confidence (растёт с числом событий): счётчик говорит об уверенности, а не о силе симпатии. Loss считается по всем парам, пустые ячейки — слабые нули.
> Пар миллиарды, поэтому SGD непрактичен; ALS с общей частью для пустых ячеек работает линейно по числу событий.

> [!qard]- Модель MF обучена. Как рекомендовать новому пользователю и новому туру?
> Есть несколько взаимодействий — projection in WALS: фиксируем векторы другой стороны и решаем одну ridge regression. Нет взаимодействий — CF бессилен.
> Тогда fallback: популярное для пользователя, атрибуты для тура. В ML.NET неизвестный ключ даёт NaN, его проверяют явно.

> [!qard]- Как сделать CF в .NET, и что сломается на implicit-данных с настройками по умолчанию?
> ML.NET `MatrixFactorization`: id через `MapValueToKey`, выход `Score`, top-N — скорить кандидатов и сортировать. Default loss — регрессия по наблюдённым ячейкам: на одних единицах модель выучит «1 везде».
> Для implicit нужен `SquareLossOneClass` с `Alpha` и `C`. Альтернатива — ALS в Spark или `implicit`, а .NET отдаёт dot product по экспортированным факторам.

## Related

- [[Recommender Systems]] — хаб: content-based против CF, сигналы, cold start, оценка.
- [[Recommendation Pipeline]] — candidate generation, two-tower models, ANN serving.
- [[Diversity]] — MMR, coverage, novelty.
- [[Vector Search]] — векторы, inner product, pgvector.
- [[Vector Indexes]] — HNSW и IVFFlat для поиска по векторам туров.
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
- dotnet/machinelearning — MatrixFactorizationPredictor.cs (NaN for unknown keys): https://github.com/dotnet/machinelearning/blob/main/src/Microsoft.ML.Recommender/MatrixFactorizationPredictor.cs
- Apache Spark — Collaborative Filtering (ALS): https://spark.apache.org/docs/latest/ml-collaborative-filtering.html
- implicit — Fast Python Collaborative Filtering for Implicit Datasets: https://benfred.github.io/implicit/
