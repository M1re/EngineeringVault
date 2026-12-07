---
publish: true
title: Rank Fusion
created: 2026-12-07
modified: 2026-12-07T14:44:31.722Z
published: 2026-12-07T14:44:31.722Z
tags:
  - hybrid-search
  - information-retrieval
  - rank-fusion
summary: "Как сливать результаты нескольких retriever'ов: нормализация scores (min-max, z-score), CombSUM, CombMNZ и convex combination, параметры RRF k и глубина окна, weighted RRF и подбор весов без подгонки под eval."
status: done
---

> [!summary]
> [[Hybrid Search]] уже объясняет базу: RRF сливает списки по рангам, k = 60, а сырые scores разных retriever'ов складывать нельзя.
> Эта заметка идёт глубже: нормализация scores, score-based fusion (CombSUM, CombMNZ, convex combination), `k` и окно RRF как настоящие рычаги, weighted RRF для N списков, подбор весов и выбор метода.
> Senior должен уметь выбрать fusion под данные и доказать, что выигрыш больше шума.

## Score Normalization

Вы решили сливать не ранги, а scores. BM25 даёт 14.2, cosine 0.81. Как привести их к одной шкале, и что при этом сломается?

Почему складывать сырые scores нельзя, разобрано в [[Hybrid Search]]. Нормализация переводит scores каждого списка в общий диапазон. Делают её **для каждого запроса отдельно** и до слияния.

Сначала направление. Оператор `<=>` в pgvector возвращает cosine **distance**: чем меньше, тем ближе. BM25 и `ts_rank` растут с релевантностью. Distance переводят в similarity (`1 − distance`) до любой нормализации.

**Min-max**: `(s − min) / (max − min)` по scores одного списка. Лучший документ получает 1.0. Из формулы следуют три проблемы (наше рассуждение, не цитата):

- слабый лучший результат тоже становится 1.0;
- `min` зависит от глубины окна: возьмите 10 результатов вместо 100, и шкала сдвинется;
- один результат или равные scores дают `max == min`, деление на ноль.

**Z-score**: `(s − mean) / std` по scores одного списка; OpenSearch описывает его как вычитание среднего по query clause. Z-score сохраняет, насколько документ выше остальных. Из формулы: результат не ограничен и бывает отрицательным, а на коротком списке `std` шумный. **L2** делит каждый score на евклидову норму всех scores списка.

**Theoretical min-max** (Bruch, Gai, Ingber) заменяет наблюдаемый `min` теоретическим минимумом функции: 0 для BM25, −1 для cosine similarity. `max` остаётся наблюдаемым: верхней границы у BM25 нет. Наше рассуждение: нижняя точка шкалы больше не зависит от глубины окна, а один результат не даёт деления на ноль. Лучший документ всё равно получает 1.0.

```csharp
public static class ScoreNormalizer
{
    public static Dictionary<int, double> MinMax(IReadOnlyDictionary<int, double> scores)
    {
        if (scores.Count == 0) return new();
        double min = scores.Values.Min(), max = scores.Values.Max();
        // ❌ BAD: без следующей строки один результат даёт max == min и 0.0 / 0.0 = NaN
        // ✅ GOOD: вырожденный список обрабатываем явно; всем 1.0 — это политика
        if (max - min < 1e-9) return scores.ToDictionary(x => x.Key, _ => 1.0);
        return scores.ToDictionary(x => x.Key, x => (x.Value - min) / (max - min));
    }
}
```

Арифметика `double` в C# не бросает исключений: `0.0 / 0.0` даёт `NaN`, `1.0 / 0.0` даёт `Infinity`. `NaN` молча уходит дальше: любое число плюс `NaN` — `NaN`, и итоговый score тура испорчен.

## Score-Based Fusion: CombSUM, CombMNZ, Convex Combination

Тур A нашли оба списка, на пятом месте в каждом. Тур B есть только в векторном списке, зато на первом месте. Кто должен быть выше?

После нормализации scores можно складывать. Семейство методов назвали Fox и Shaw на TREC-2 (1994):

- `CombSUM` — сумма scores (для порядка то же самое, что среднее);
- `CombMNZ` — поднимает документы, которые нашли несколько методов;
- `CombANZ`, `CombMAX`, `CombMIN`, `CombMED` — среднее ненулевых, максимум, минимум, медиана.

Формулы CombMNZ в их тексте нет. Мы реализуем его как сумму, умноженную на число списков, где документ найден (наша реализация, не определение Fox и Shaw). У Fox и Shaw CombSUM значимо обогнал лучший одиночный прогон. Их scores были сравнимы и без нормализации: веса термов считались без IDF.

**Convex combination**: `α · lex + (1 − α) · sem`, α от 0 до 1. Из score-based методов выше только она явно задаёт долю каждого retriever'а. Bruch, Gai, Ingber (arXiv 2210.11934) нашли, что convex combination обгоняет RRF in-domain и out-of-domain. Её единственный параметр настраивается на маленьком размеченном наборе. В статье TM2C2 — это convex combination scores, нормализованных theoretical min-max. Но в статье про RRF сам RRF обогнал CombMNZ и лучшую одиночную систему на 4–5% в среднем: победитель зависит от данных.

Документа нет в списке — что он получает от этого списка? Обычно 0, иногда минимум списка, и этот выбор меняет порядок. Иллюстрация, не данные проекта: у тура A lex 0.6 и sem 0.7, у тура B только sem 1.0, lex считается 0. При α = 0.5: A = 0.65, B = 0.5, A выше. При α = 0.3: A = 0.67, B = 0.7, B выше. Ответ на вопрос из начала задают α и политика отсутствия.

Движки дают это готовым:

- OpenSearch: normalization processor (с 2.10), `normalization.technique` из `min_max` (по умолчанию), `l2`, `z_score`; `combination.technique` из `arithmetic_mean` (по умолчанию), `geometric_mean`, `harmonic_mean`; `z_score` работает только с `arithmetic_mean`. Веса `weights` — по одному на запрос, в сумме 1.0. В их бенчмарке лучшим было `min_max` + `arithmetic_mean`.
- Elasticsearch: retriever `linear` (8.18 / 9.0) нормализует и линейно складывает scores; `weight` по умолчанию 1.0, normalizer: `none`, `minmax`, `l2_norm` (с 9.1).

```csharp
public static class ConvexFusion
{
    // lexical и semantic уже нормализованы в [0, 1]; alpha — доля lexical
    public static List<int> Fuse(
        IReadOnlyDictionary<int, double> lexical,
        IReadOnlyDictionary<int, double> semantic,
        double alpha) =>
        lexical.Keys.Union(semantic.Keys)
            // нет в списке → 0: это политика, а не математика
            .Select(id => (Id: id, Score: alpha * lexical.GetValueOrDefault(id)
                                        + (1 - alpha) * semantic.GetValueOrDefault(id)))
            .OrderByDescending(x => x.Score)
            .ThenBy(x => x.Id)
            .Select(x => x.Id)
            .ToList();
}
```

## RRF Knobs: k and Window Depth

RRF «не требует настройки». Тогда почему после уменьшения окна с 50 до 10 качество упало?

Формула RRF и история k = 60 — в [[Hybrid Search]]. `k` задаёт, насколько важен верх списка. Наша арифметика по формуле RRF:

| k | rank 1 | rank 2 | rank 10 | rank 1 / rank 2 | rank 10 / rank 1 |
|---|---|---|---|---|---|
| 1 | 0.5 | 0.3333 | 0.0909 | 1.5 | 0.18 |
| 10 | 0.0909 | 0.0833 | 0.05 | 1.09 | 0.55 |
| 60 | 0.016393 | 0.016129 | 0.014286 | 1.0164 | 0.871 |

Маленький `k`: решает верх каждого списка. Большой `k`: решает, в скольких списках документ найден. В Elasticsearch больший `rank_constant` даёт больше влияния документам ниже в списке; значение не меньше 1, по умолчанию 60. В OpenSearch RRF — `score-ranker-processor` (с 2.19), `rank_constant` по умолчанию 60, допустимо от 1 до 10000.

На данных авторов RRF выбор k был некритичен: MAP (средняя точность по запросам) 0.2072 при k = 0, 0.2145 при k = 60, максимум 0.2147 при k = 80. Bruch и соавторы, наоборот, нашли RRF чувствительным к параметрам. На ваших данных это надо мерить.

Глубина окна. Документ за пределами окна списка получает от этого списка 0. Значит, окно решает, кто вообще может собрать голоса двух списков. В Elasticsearch `rank_window_size` задаёт размер каждого списка: больше — лучше релевантность, но дороже. Azure AI Search по умолчанию берёт до 1,000 результатов с текстовой стороны (`maxTextRecallSize`) и возвращает top 50 слияния. Учебный проект сливает два полных списка по 78 туров.

Что RRF выбрасывает: разрыв между scores. Rank 1 с cosine 0.95 и rank 2 с cosine 0.40 получают почти одинаковый вклад. Это цена отсутствия настройки. Convex combination этот разрыв сохраняет.

## Weighted RRF and Many Lists

На запросах «страна + тема» гибрид хуже голого вектора. Как дать вектору больший голос, не уходя от RRF?

Weighted RRF: `score(d) = Σ w_i / (k + rank_i(d))`. Вес умножает вклад всего списка. Вес и `k` крутят разное: вес переносит доверие между retriever'ами, `k` — между верхом и хвостом внутри каждого списка.

- Elasticsearch: `weight` у каждого retriever'а внутри `rrf`, неотрицательный, по умолчанию 1.0, GA с 9.2. Вес задают в wrapped format: `{ "retriever": { ... }, "weight": 2.0 }`. Старая обзорная страница RRF ещё пишет про равные веса; актуальна страница retriever'а `rrf`.
- Azure AI Search: `weight` у vector query, по умолчанию 1.0, то есть без взвешивания. Документация описывает вес только для vector queries.
- OpenSearch: `weights` в `score-ranker-processor`, каждый от 0.0 до 1.0, в сумме 1.0.

Та же сумма работает для N списков: несколько vector fields, несколько embedding-моделей, несколько переформулировок запроса. Azure AI Search сливает через RRF любое число параллельных запросов, и верхняя граница итогового score растёт с числом списков. RAG-Fusion — несколько переформулировок → RRF ([[Query Rewriting and Expansion]], [[Query Understanding]]).

Коррелированные списки голосуют вместе (наше рассуждение). Пять перефразировок одного запроса дают пять похожих vector-списков, и они перекрикивают один keyword-список. Вес ставят на источник, а не на каждую перефразировку.

Слабый список тянет вниз. В рекомендациях учебного проекта hit-rate@10 (доля запросов с релевантным туром в топ-10): по темам 0.623, по векторам 0.393, слияние через RRF 0.508. Здесь слияние легло между списками: fusion сам не выбирает лучший список ([[Recommender Systems]]).

```csharp
public sealed record RetrieverList(IReadOnlyList<int> Ids, double Weight);

public static class WeightedReciprocalFusion
{
    private const int K = 60;

    public static Dictionary<int, double> Fuse(params RetrieverList[] lists)
    {
        var fused = new Dictionary<int, double>();
        foreach (var list in lists)
            for (var i = 0; i < list.Ids.Count; i++) // rank = i + 1, ранги с единицы
                // вес умножает голос всего списка; k один для всех списков
                fused[list.Ids[i]] = fused.GetValueOrDefault(list.Ids[i]) + list.Weight / (K + i + 1);
        return fused; // сортировка и tie-break по id — как в Hybrid Search
    }
}
```

## Tuning and Choosing a Fusion

Как выбрать α или веса, и как доказать, что выигрыш не шум?

Без разметки подбирать нечего. Нужен golden set: запросы с оценками релевантности и метрика, например nDCG@10 ([[LLM Evaluation]], [[Retrieval Metrics]]). Порядок подбора:

1. Разделить запросы на dev и test.
2. Перебрать сетку: α от 0.0 до 1.0 с шагом 0.1, или веса, или k.
3. Выбрать значение по dev.
4. Один раз замерить test и записать в отчёт.
5. Перенастроить после смены embedding-модели, параметров BM25 или токенизатора: распределения scores сдвигаются.

Шум решает всё. На 40 запросах разница меньше 0.03–0.04 nDCG — шум, один запрос двигает среднее на 0.025. Поэтому учебный проект оставил k = 60 без подбора и отложил weighted RRF. Значимость — в [[Retrieval Metrics]].

Сильный список зависит от типа запроса, значит, и лучшее α (наш вывод). В проекте nDCG@10 слова / вектор / гибрид: «страна + тема» 0.477 / 0.894 / 0.771, «только тема» 0.628 / 0.474 / 0.537. Можно взять одно α на всё или α по intent из [[Query Understanding]]. Второй путь даёт больше рычагов и больше риска подгонки.

| Ситуация | Выбор |
|---|---|
| Нет разметки, много разнородных списков, движок даёт RRF из коробки | RRF |
| Есть разметка, два списка, scores осмысленны | Convex combination с нормализацией |
| Нужна точность верха после любого fusion | [[Reranking]] на top-N |

pgvector README для hybrid search советует RRF или cross-encoder. В .NET `IKeywordHybridSearchable<TRecord>.HybridSearchAsync` возвращает «комбинацию» двух списков, но документация не называет алгоритм и не описывает весов. Нужен контроль над fusion — пишите его сами.

## Pitfalls & Trade-offs

1. **Distance слит как similarity.** `<=>` возвращает cosine distance, меньше — лучше. Сложите её с BM25, где больше — лучше, и худшие векторные совпадения поднимутся наверх. Переводите в `1 − distance` до слияния.
2. **Min-max на вырожденном списке.** Один результат или равные scores: `0.0 / 0.0 = NaN`, либо слабый лучший результат получает 1.0.
3. **Веса подобраны на eval-наборе.** Выигрыш — подгонка. На 40 запросах разница меньше 0.03–0.04 — шум.
4. **Мелкое окно.** Релевантный тур, который один список не вернул в окно, получает от него 0. Глубже окно — больше строк из обоих retriever'ов и дороже запрос.
5. **RRF или convex combination.** RRF не требует разметки и не замечает смены шкал scores, но теряет разрыв между scores. Convex combination использует этот разрыв и вес, но требует разметки и перенастройки после каждой смены модели.

## In Production

Симптом из учебного проекта. На 12 запросах «страна + тема» гибрид на RRF с равными весами дал 0.771 nDCG@10, а один вектор — 0.894; слова — 0.477. Причина: общие слова вроде «tour» совпадают почти везде, и список слов с равным весом тянет хорошие векторные результаты вниз.

Очевидный фикс — поднять вес вектора и подобрать его на тех же 40 запросах. Он «выиграет» за счёт подгонки. Проект отложил weighted RRF именно поэтому. Ниже типичное решение, в проекте отложено; цифр для него нет.

```csharp
public sealed record LabeledQuery(string Text, IReadOnlyDictionary<int, int> GradeById);

public sealed class VectorWeightExperiment(Func<IReadOnlyList<LabeledQuery>, double, double> evaluateAt10)
{
    private static readonly double[] CandidateWeights = [1.0, 1.5, 2.0, 3.0];
    private const double NoiseBand = 0.04; // граница шума для 40 запросов; на меньшем test она шире

    // ❌ BAD: вес выбран и проверен на одних и тех же 40 запросах — «выигрыш» = подгонка
    public double ChooseOnAll(IReadOnlyList<LabeledQuery> all) =>
        CandidateWeights.MaxBy(w => evaluateAt10(all, w));

    // ✅ GOOD: выбор на dev, один замер на test, принимаем только выигрыш больше шума
    public double ChooseOnDev(IReadOnlyList<LabeledQuery> dev, IReadOnlyList<LabeledQuery> test)
    {
        var weight = CandidateWeights.MaxBy(w => evaluateAt10(dev, w));
        var gain = evaluateAt10(test, weight) - evaluateAt10(test, 1.0);
        return gain > NoiseBand ? weight : 1.0; // иначе остаёмся на равных весах
    }
}
```

`evaluateAt10(queries, w)` прогоняет запросы через `WeightedReciprocalFusion.Fuse(new(words, 1.0), new(vector, w))` и возвращает средний nDCG@10. Наша арифметика: на test из 20 запросов один запрос двигает среднее примерно вдвое сильнее, чем на 40. Порог 0.04 там — нижняя граница, а не гарантия.

## Questions

> [!qard]- Min-max или z-score: как нормализовать scores перед слиянием, и где каждая ломается?
> Нормализуют каждый список отдельно для каждого запроса, после перевода distance в similarity. Min-max даёт лучшему документу 1.0, даже если он слабый, и делит на ноль при одном результате; в C# `double` это `NaN`, без исключения.
> Z-score сохраняет, насколько документ выше остальных, но не ограничен и шумит на коротких списках. Theoretical min-max фиксирует нижнюю границу (0 для BM25, −1 для cosine) и не зависит от глубины окна.

> [!qard]- Чем отличаются CombSUM, CombMNZ и convex combination, и что получает документ, которого нет в одном из списков?
> CombSUM складывает нормализованные scores. CombMNZ дополнительно поднимает документы, найденные несколькими списками; обычная реализация умножает сумму на число таких списков. Convex combination `α·lex + (1−α)·sem` явно задаёт долю каждого retriever'а.
> Отсутствующий документ обычно получает 0 — это политика. Она и α решают, обгонит ли «первое место в одном списке» «пятое место в обоих».

> [!qard]- RRF или convex combination: что выберете для нового hybrid search с разметкой и без неё?
> Без разметки — RRF: он работает только с рангами и не требует подбора. С разметкой и двумя списками — convex combination: Bruch и соавторы нашли, что она обгоняет RRF и настраивается на небольшом наборе.
> Цена convex combination — разметка, нормализация и перенастройка после смены модели. После любого fusion можно поставить reranking на top-N.

> [!qard]- Что делают `k` и глубина окна в RRF, и зачем weighted RRF?
> Маленький `k` отдаёт решение верху каждого списка: при k = 1 первое место весит в 1.5 раза больше второго, при k = 60 — в 1.0164. Окно решает, кто может собрать голоса: документ вне окна получает 0, глубже окно — дороже запрос.
> Weighted RRF умножает вклад списка на вес: так дают голос сильному retriever'у. Elasticsearch поддерживает `weight` в `rrf` с 9.2, Azure — вес у vector queries. Вес меняет доверие между списками, `k` — между верхом и хвостом.

> [!qard]- Как подобрать веса fusion и доказать, что выигрыш не шум?
> Golden set, разделённый на dev и test. Сетка по α или весам, выбор по dev, один замер на test. Выигрыш принимают, только если он больше шума: на 40 запросах это 0.03–0.04 nDCG, а на половине выборки шум больше.
> Перенастройка нужна после смены embedding-модели или BM25. Отдельный вес на тип запроса добавляет рычаги и риск подгонки; при малом eval проще остаться на RRF с k = 60.

## Related

- [[Hybrid Search]]
- [[AI and ML/Retrieval/index|Retrieval]]
- [[Reranking]]
- [[Query Understanding]]
- [[Query Rewriting and Expansion]]
- [[Recommender Systems]]
- [[LLM Evaluation]]
- [[Retrieval Metrics]]
- [[BM25]]
- [[PostgreSQL Full-Text Search]]
- [[Embeddings and Vector Search]]

## References

- Cormack, Clarke, Büttcher — Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods (SIGIR 2009): https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf
- Fox, Shaw — Combination of Multiple Searches (TREC-2, NIST SP 500-215, 1994): https://www-nlpir.nist.gov/projects/irlib/pubs/sp500215/sp500215\_text/23\_243.txt
- Bruch, Gai, Ingber — An Analysis of Fusion Functions for Hybrid Retrieval (arXiv 2210.11934): https://arxiv.org/abs/2210.11934
- OpenSearch — Normalization processor: https://docs.opensearch.org/latest/search-plugins/search-pipelines/normalization-processor/
- OpenSearch — Score ranker processor: https://raw.githubusercontent.com/opensearch-project/documentation-website/main/\_search-plugins/search-pipelines/score-ranker-processor.md
- OpenSearch — hybrid search blog: https://opensearch.org/blog/hybrid-search/
- Elasticsearch — RRF retriever: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/rrf-retriever
- Elasticsearch — Linear retriever: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/linear-retriever
- Azure AI Search — Hybrid search scoring (RRF): https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking
- pgvector README: https://github.com/pgvector/pgvector
- Microsoft Learn — Vector search (Microsoft.Extensions.VectorData): https://learn.microsoft.com/en-us/dotnet/ai/vector-stores/vector-search
- Microsoft Learn — C# arithmetic operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/arithmetic-operators
- Microsoft Learn — Enumerable.MaxBy: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.maxby
