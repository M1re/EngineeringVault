---
publish: true
title: Retrieval Metrics
created: 2026-12-07
modified: 2026-12-07T14:44:30.538Z
published: 2026-12-07T14:44:30.538Z
tags:
  - evaluation
  - search-quality
  - information-retrieval
summary: "Метрики поиска глубже таблицы: порог релевантности, Success@k против recall, AP и MAP, варианты gain и IDCG в nDCG, ничьи, trec_eval и проверка значимости на маленьком golden set."
status: done
---

> [!summary]
> Определения recall@k, precision@k, MRR и nDCG@k, пример `italy` и шум на 40 запросах разобраны в [[LLM Evaluation]].
> Здесь то, на чём ошибаются при подсчёте: порог релевантности, AP и MAP, варианты gain и IDCG, ничьи, сверка с trec\_eval и проверка значимости разницы.
> Два числа nDCG@10 из разных отчётов сравнимы, только если совпадают gain, порог, IDCG и tie-break.

## Binary Metrics

Hybrid-поиск с идеальными фильтрами на 40 запросах дал Recall@10 = 0.67 и MRR@10 = 0.96. Поиск хороший или плохой?

`qrels` — файл разметки: запрос → документ → оценка. Binary-метрики (recall, precision, AP, MRR) видят только «релевантен или нет», поэтому оценки 0–3 режут порогом.

В trec\_eval порог задаёт опция `-l`: документ релевантен, если его оценка ≥ порога. По умолчанию порог 1. В ir-measures то же делает параметр `rel`, минимальная оценка включительно. По этому шаблону метрику пишут как `P(rel=2)@10`. В проекте порог 2, а trec\_eval по умолчанию засчитает и оценку 1, и тот же прогон даст другой recall. Поэтому порог — часть имени метрики в отчёте.

Теперь пара из вопроса. MRR 0.96: первый подходящий тур почти всегда стоит первым. Recall@10 0.67: треть релевантных туров осталась за top 10. У запроса бывает до 34 релевантных, так что Recall@10 здесь не дойдёт до 1.0. Метрики отвечают на разные вопросы, и одним числом поиск не описать.

Ловушка с именами. В части статей и библиотек «Recall@k» значит «в top k есть хотя бы один релевантный». ir-measures следует конвенции TREC: это `Success@k`, а `R@k` — доля всех релевантных запроса, найденных к позиции k. В рекомендательных системах «хотя бы один в top k» обычно зовут hit rate ([[Recommender Systems]]).

`R-precision` — precision после R документов, где R — число релевантных у запроса. У запроса с тремя релевантными турами P@10 не выше 0.3 даже при идеальном поиске. R-precision смотрит ровно на первые 3 позиции, и идеальный поиск получает 1.0. В точке R precision равна recall.

Неразмеченные документы. trec\_eval ставит документу, которого нет в qrels, значение -1, а документу из пула без оценки -2 (пул — кандидаты, отобранные на разметку). Оба значения ниже любого порога ≥ 0, поэтому такой документ никогда не считается релевантным. Новый retriever поднимает хорошие туры, которые никто не размечал, и проигрывает старому. Правило: перед сравнением доразметить новый top-k.

## Average Precision and MAP

Чем MAP отличается от MRR, и почему MAP наказывает за релевантный тур, который поиск вообще не нашёл?

`Average Precision` (AP) идёт по выдаче сверху вниз. На каждой позиции с релевантным документом берётся precision до этой позиции. Сумма делится на R — число всех релевантных в qrels, а не на число найденных. Ненайденный релевантный тур добавляет 0 к сумме, но сидит в знаменателе. Поэтому AP смешивает precision и recall.

Пример с порогом ≥ 2. У запроса три релевантных тура. Поиск нашёл два, на позициях 1 и 3, третий не нашёл:

- precision на позиции 1 = 1/1, на позиции 3 = 2/3;
- AP = (1 + 2/3) / 3 = 0.556;
- если делить на число найденных (2), выйдет 0.833. Это классическая ошибка: она прячет пропущенный тур.

`MAP` — среднее AP по запросам. MRR смотрит только на первый релевантный документ, MAP на все. MRR подходит задачам с одним правильным ответом. MAP — задачам «найти всё и поставить найденное повыше». Для кандидатов перед reranker порядок не важен, там берут recall@k.

`AP@k` (в trec\_eval — `map_cut`) тоже делит на все релевантные в qrels, а не на min(R, k). Если выдача короче k, недостающие позиции считаются нерелевантными. Другие библиотеки могут делить иначе, проверяйте документацию своей.

```csharp
// в SearchMetrics из LLM Evaluation; порог релевантности ≥ 2
public static double AveragePrecision(int k, IReadOnlyList<int> rankedTourIds, RatedQuery q)
{
    int relevantTotal = q.Grades.Values.Count(g => g >= 2); // R: все релевантные в разметке
    int relevantSoFar = 0;
    double sum = 0;
    for (int i = 0; i < Math.Min(k, rankedTourIds.Count); i++)
    {
        if (q.Grades.GetValueOrDefault(rankedTourIds[i]) < 2) continue; // нет оценки → 0, ниже порога
        relevantSoFar++;
        sum += (double)relevantSoFar / (i + 1); // precision на позиции i + 1
    }
    return relevantTotal == 0 ? 0 : sum / relevantTotal; // делим на все релевантные, а не на найденные
}
```

## nDCG Variants

Две команды посчитали nDCG@10 на одном наборе и одном прогоне и получили разные числа. Кто ошибся?

Возможно, никто. Формула и пример `italy` — в [[LLM Evaluation]]. Число меняют три вещи: gain, способ построить IDCG и tie-break. Discount при этом одинаков: у trec\_eval и scikit-learn gain делится на log2(позиция + 1). gdeval берёт натуральный логарифм, но основание сокращается в отношении DCG / IDCG.

Gain бывает двух видов. Linear: gain равен оценке, так считает trec\_eval `ndcg_cut`. Exponential: gain = 2^g − 1, так считает gdeval из TREC 2010 Web track и режим `exp-log2` в ir-measures. В ranx есть оба: `ndcg` и `ndcg_burges`.

Пересчёт примера `italy` (тур с оценкой 1 на позиции 1, с оценкой 3 на позиции 2):

- linear: DCG@3 = 1 + 3/1.585 = 2.893, IDCG@3 = 3 + 1/1.585 = 3.631, nDCG@3 = 0.797;
- exponential: DCG@3 = 1 + 7/1.585 = 5.417, IDCG@3 = 7 + 1/1.585 = 7.631, nDCG@3 = 0.710.

Один и тот же список получил 0.80 и 0.71. Exponential gain сильнее штрафует за то, что тур с оценкой 3 стоит не первым. С метками 0/1 обе формы совпадают: 2^0 − 1 = 0, 2^1 − 1 = 1.

| | Linear gain | Exponential gain |
|---|---|---|
| Gain | g | 2^g − 1 |
| Оценка 3 против 1 | в 3 раза больше | в 7 раз больше |
| Где так считают | trec\_eval, scikit-learn, ranx `ndcg` | gdeval, ir-measures `exp-log2`, ranx `ndcg_burges` |
| Когда брать (наш вывод) | шаги шкалы равноценны | точное попадание намного ценнее частичного |

Идеальный порядок. trec\_eval строит IDCG из оценок запроса в qrels, начиная с высшей, и обрезает его на k. Идеал не зависит от того, что вернул поиск. scikit-learn `ndcg_score` строит идеал из того `y_true`, который вы передали. Передали оценки только выданных туров — идеал собран из выданного списка. Это самая частая ошибка в nDCG.

## Ties and Tooling

Прогон без единой правки кода дал другой nDCG@10. Откуда?

Частая причина — ничьи. Два тура с одинаковым score могут встать в любом порядке, если порядок не зафиксирован. Тур с оценкой 3 на позиции 2 вместо 3 меняет DCG.

trec\_eval игнорирует колонку rank в файле прогона. Он сам сортирует документы по score по убыванию, а ничьи решает по docno (id документа в файле прогона): побайтное сравнение строк, больший docno идёт первым. Ваш собственный порядок при ничьих trec\_eval не увидит.

scikit-learn по умолчанию усредняет gain по турам с одинаковым score. Параметр `ignore_ties=True` предполагает, что ничьих нет; при ничьих результат зависит от порядка.

LINQ `OrderBy` и `OrderByDescending` — стабильная сортировка: при равных ключах сохраняется входной порядок. Но входной порядок приходит из БД или из слияния списков и может меняться между прогонами. Нужен второй ключ через `ThenBy` / `ThenByDescending`.

```csharp
public sealed record ScoredTour(int TourId, double Score);

// ❌ BAD: при равном Score порядок такой, в каком туры пришли из БД
IEnumerable<ScoredTour> unstable = candidates.OrderByDescending(r => r.Score);
// ✅ GOOD: ничья решается по id как в trec_eval: строка id, ordinal, как `strcmp` для ASCII-id, по убыванию
IEnumerable<ScoredTour> stable = candidates.OrderByDescending(r => r.Score)
    .ThenByDescending(r => r.TourId.ToString(CultureInfo.InvariantCulture), StringComparer.Ordinal);
```

Форматы trec\_eval. qrels: `qid iter docno rel`, где iter игнорируется. Прогон: `qid iter docno rank sim run_id`, где sim — score; пишите его с round-trip форматированием (`ToString("R", CultureInfo.InvariantCulture)`), иначе округление создаст ничьи, которых нет в C#. Поля разделены пробелами, строковые поля не содержат пробелов. Первая строка ниже — qrels: тур 42 оценён на 3. Вторая — прогон: тур 42 на позиции 2 со score 0.87.

```text
q07 0 42 3
q07 0 42 2 0.87 hybrid
```

В BCL нет IR-метрик, в проекте метрики свои. Свой код закрепляют fixture-тестом: один раз выгрузите qrels и прогон, обрезанный до top-k, и посчитайте trec\_eval с `-l 2` для binary-метрик и явным `-m map_cut.10 -m ndcg_cut.10 -m recip_rank`. По умолчанию trec\_eval печатает набор `official`, где нет `map_cut` и `ndcg_cut`, а `recip_rank` не берёт cutoff. xUnit-тест сверит числа C# с точностью 1e-4. Для exponential gain сверяйте с gdeval или ir-measures `exp-log2`: trec\_eval `ndcg_cut` считает linear gain.

## Significance on Small Golden Sets

На 37 запросах dev новая версия дала +0.02 nDCG@10 (условный пример). Можно выкатывать?

Единица анализа — разница по запросу: d\_i = метрика новой версии на запросе i минус метрика старой. Обе версии считаются на одних и тех же запросах, поэтому тест парный.

**Paired t-test.** t = mean(d) / (sd(d) / √n), распределение t с n − 1 степенями свободы. Тест считается мгновенно и предполагает, что среднее d распределено примерно нормально.

**Randomization (permutation) test.** Если версии равны, метки «старая / новая» у каждого запроса можно поменять местами. Смена меток — это смена знака d\_i. Тест много раз случайно меняет знак каждого d\_i с вероятностью 0.5 и смотрит, как часто случайное среднее не меньше наблюдаемого. Предположения о нормальности нет.

Источник описывает односторонний p. Мы считаем двусторонний: доля повторов с |mean| ≥ |observed|. Это наш выбор, как и +1 в числителе и знаменателе. Поправка нужна, чтобы p никогда не был 0: без неё p занижен примерно на 1/m, где m — число перестановок.

```csharp
public static class PairedRandomizationTest
{
    // d[i] = метрика новой версии минус метрика старой на запросе i
    public static double PValue(IReadOnlyList<double> d, int iterations = 10_000, int seed = 42)
    {
        double observedMean = Math.Abs(d.Average());
        var rng = new Random(seed);
        int extreme = 0;
        for (int it = 0; it < iterations; it++)
        {
            double sum = 0;
            for (int i = 0; i < d.Count; i++)
                sum += rng.Next(2) == 0 ? d[i] : -d[i]; // меняем местами old и new на запросе i
            if (Math.Abs(sum / d.Count) >= observedMean) extreme++; // двусторонний p: наш выбор
        }
        return (double)(extreme + 1) / (iterations + 1); // +1: p никогда не 0
    }
}
```

`rng.Next(2)` возвращает 0 или 1: верхняя граница не входит. Одинаковый seed даёт одинаковую последовательность, но между версиями .NET она может отличаться. Поэтому в отчёт пишут само p-value, а seed не считают гарантией.

**Bootstrap.** Запросы пересобирают случайной выборкой с повторами и смотрят разброс mean(d). Интервал строят для разницы, а не для каждой версии отдельно: два перекрывающихся интервала ещё не значат «разницы нет».

Какой тест выбрать. Urbano, Lima и Hanjalic (SIGIR 2019) прогнали симуляцию на данных TREC при 25, 50 и 100 запросах. t-test и permutation test держали ошибку первого рода на заданном α. Bootstrap-тест в варианте shift давал слишком маленькие p, а Wilcoxon и sign test авторы советуют бросить. По их обзору, Smucker, Allan и Carterette (CIKM 2007) пришли к тому же: bootstrap и t-test почти всегда согласны с permutation test, а Wilcoxon и sign test расходятся. Для гипотез о средней метрике Urbano et al. рекомендуют t-test. В ranx t-test — тест по умолчанию, рядом Fisher's randomization test.

Что маленький набор может и чего не может:

1. 25 запросов в этой симуляции — «маленькая коллекция», а в dev 37. Значимой станет только крупная разница.
2. «Не значимо» не значит «разницы нет». Это значит, что набор её не различает.
3. Рядом с p пишут, на скольких запросах новая версия выиграла, сыграла вничью и проиграла.
4. Двадцать конфигураций при α = 0.05 дают в среднем один ложный «значимый» результат, а хотя бы один — с вероятностью 0.64. Обычные поправки — Holm и Bonferroni.

## Pitfalls & Trade-offs

1. **Gain и порог не указаны.** Одна команда считает linear gain и порог 1, другая exponential и порог 2. На одном прогоне числа разные, сравнение отчётов бессмысленно. Имя метрики включает gain, k и порог.
2. **Неразмеченные туры ниже порога.** Новый retriever находит хорошие неразмеченные туры и проигрывает. Выигрыш: оценка без людей и бесплатно. Цена: перекос в пользу старой системы, пока новый top-k не доразмечен.
3. **Много конфигураций на 37 запросах.** Из 20 вариантов один выглядит «значимо лучше» случайно. Выигрыш: быстрый перебор. Цена: ложный победитель. Перебор идёт на dev, test открывают один раз, к p применяют поправку на множественные сравнения.

## In Production

Типичная ошибка, не код проекта. Команда считает nDCG@10 и строит идеальный порядок из оценок выданного top-10. Так же работает вызов scikit-learn, в `y_true` которого переданы только выданные туры.

Правка retriever выталкивает из top-10 два тура с оценкой 3. Recall@10 падает. nDCG@10 почти не меняется: идеал теперь собран из худшего списка, и если оставшиеся туры стоят по убыванию оценки, nDCG равен 1.0. Дашборд ровный, а пользователи жалуются, что лучших туров нет. В этом домене ошибка бьёт сильно: у запроса бывает до 34 релевантных туров, и большая часть из них в top-10 не попадает.

```csharp
static double DiscountedGain(IEnumerable<int> grades) =>
    grades.Select((g, i) => (Math.Pow(2, g) - 1) / Math.Log2(i + 2)).Sum(); // 2^g − 1, позиция i + 1

// ❌ BAD: идеал из оценок выданного top-k; два потерянных тура с оценкой 3 исчезли и из идеала
int[] retrievedGrades = rankedTourIds.Take(k).Select(id => q.Grades.GetValueOrDefault(id)).ToArray();
double idcgFromRetrieved = DiscountedGain(retrievedGrades.OrderByDescending(g => g));
// ✅ GOOD: идеал из всех оценок запроса в разметке, обрезанный до k
double idcg = DiscountedGain(q.Grades.Values.OrderByDescending(g => g).Take(k));
```

Защита — fixture из раздела Ties and Tooling. trec\_eval и gdeval строят идеал из qrels, и сверка с ними ловит ошибку на первом запросе, где из выдачи выпал тур, входящий в идеальный top-k.

## Questions

> [!qard]- Как считается Average Precision и чем MAP отличается от MRR?
> AP идёт по выдаче, на каждом релевантном документе берёт precision до этой позиции, суммирует и делит на число всех релевантных в разметке. Ненайденный релевантный даёт 0, поэтому AP учитывает и precision, и recall.
> MAP — среднее AP по запросам; MRR смотрит только на первый релевантный документ. MRR — для задач с одним правильным ответом, MAP — для «найти всё».
> Частая ошибка: делить на число найденных, тогда пропуски не видны.

> [!qard]- Linear или exponential gain в nDCG — в чём разница и когда что брать?
> Linear: gain = оценка (trec\_eval, scikit-learn). Exponential: 2^g − 1 (gdeval, ir-measures `exp-log2`). Оценка 3 весит против 1 в 3 и в 7 раз соответственно.
> На одном списке числа разные: в примере `italy` 0.80 против 0.71. С метками 0/1 формы совпадают.
> Exponential берут, когда точное попадание намного ценнее частичного. Gain всегда пишут в отчёте.

> [!qard]- Как строится IDCG и какая ошибка в нём самая частая?
> IDCG — DCG идеального порядка: все оценки запроса из разметки по убыванию, обрезанные на k. От выдачи он не зависит.
> Частая ошибка — строить идеал из оценок выданного списка, например передав в scikit-learn `ndcg_score` только выданные документы. Тогда потеря лучших документов не снижает nDCG.
> Защита — сверка своего кода с trec\_eval или gdeval на fixture.

> [!qard]- Recall@k, Success@k, hit rate, R-precision — чем отличаются?
> Recall@k — доля всех релевантных, найденных в top k. Success@k — 1, если в top k есть хотя бы один релевантный; в recsys это обычно зовут hit rate, а в части статей — «recall@k».
> R-precision — precision на первых R позициях, где R — число релевантных у запроса. Она снимает потолок P@k при R < k и в точке R равна recall.
> Все они binary: порог релевантности — часть определения.

> [!qard]- На 37 запросах новая версия дала +0.02 nDCG@10. Как проверить, что это не шум?
> Считают разницу по каждому запросу и тестируют её среднее: paired t-test или randomization test со сменой знаков. Bootstrap даёт интервал для разницы.
> По Urbano et al. (2019) t-test и permutation test держат ошибку первого рода, а Wilcoxon и sign test ненадёжны.
> На 37 запросах значима только крупная разница, «не значимо» не значит «нет разницы». Пишут win/tie/loss и делают поправку, если сравнивали много конфигураций.

> [!qard]- Почему nDCG меняется между прогонами без правок кода?
> Ничьи по score: стабильная сортировка сохраняет входной порядок, а он меняется. Нужен второй ключ сортировки; trec\_eval сам решает ничьи по docno по убыванию и игнорирует колонку rank.

## Related

- [[LLM Evaluation]] — golden set, определения метрик, шум и регрессионный gate.
- [[LLM-as-a-Judge]] — кто ставит оценки и как проверить судью.
- [[Rank Fusion]] — как строится общий список из нескольких retriever.
- [[Reranking]] — как переставляют кандидатов.
- [[Hybrid Search]] — откуда числа Recall@10 и MRR@10 в примере.
- [[Recommender Systems]] — hit rate и метрики рекомендаций.
- [[Diversity and Re-ranking]] — coverage и novelty.
- [[LLM in Production]] — онлайн-метрики и A/B.

## References

- trec\_eval — main and options: https://github.com/usnistgov/trec\_eval/blob/main/trec\_eval.c
- trec\_eval — relevance and tie-break: https://github.com/usnistgov/trec\_eval/blob/main/form\_res\_rels.c
- trec\_eval — run format: https://github.com/usnistgov/trec\_eval/blob/main/get\_trec\_results.c
- trec\_eval — qrels format: https://github.com/usnistgov/trec\_eval/blob/main/get\_qrels.c
- trec\_eval — MAP: https://github.com/usnistgov/trec\_eval/blob/main/m\_map.c
- trec\_eval — MAP at cutoff: https://github.com/usnistgov/trec\_eval/blob/main/m\_map\_cut.c
- trec\_eval — R-precision: https://github.com/usnistgov/trec\_eval/blob/main/m\_Rprec.c
- trec\_eval — nDCG at cutoff: https://github.com/usnistgov/trec\_eval/blob/main/m\_ndcg\_cut.c
- TREC 2010 Web track — gdeval.pl: https://trec.nist.gov/data/web/10/gdeval.pl
- ir-measures — Measures: https://ir-measur.es/en/latest/measures.html
- ir-measures: https://ir-measur.es/en/latest/
- ranx — Metrics: https://amenra.github.io/ranx/metrics/
- ranx — GitHub: https://github.com/AmenRa/ranx
- scikit-learn — ndcg\_score: https://scikit-learn.org/stable/modules/generated/sklearn.metrics.ndcg\_score.html
- Urbano, Lima, Hanjalic, SIGIR 2019 — Statistical Significance Testing in Information Retrieval: An Empirical Analysis of Type I, Type II and Type III Errors: https://arxiv.org/abs/1905.11096
- Phipson, Smyth — Permutation p-values should never be zero: https://arxiv.org/abs/1603.05766
- Microsoft Learn — Enumerable.OrderByDescending: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.orderbydescending
- Microsoft Learn — Random.Next: https://learn.microsoft.com/en-us/dotnet/api/system.random.next
- Microsoft Learn — System.Random: https://learn.microsoft.com/en-us/dotnet/fundamentals/runtime-libraries/system-random
