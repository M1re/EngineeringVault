---
publish: true
title: Retrieval Metrics
created: 2026-12-07
modified: 2026-12-08T14:13:58.361Z
published: 2026-12-08T14:13:58.361Z
tags:
  - evaluation
  - search-quality
  - information-retrieval
summary: "Метрики поиска глубже таблицы: порог релевантности, Success@k против recall, AP и MAP, варианты gain и IDCG в nDCG, ничьи, trec_eval и проверка значимости на маленьком golden set."
status: done
order: 2
prereqs:
  - "[[LLM Evaluation]]"
---

> [!summary]
> Определения recall@k, precision@k, MRR и nDCG@k, пример `italy` и шум на 40 запросах разобраны в [[LLM Evaluation]].
> Здесь то, на чём ошибаются при подсчёте: порог релевантности, AP и MAP, варианты gain и IDCG, ничьи и проверка значимости разницы.
> Два числа nDCG@10 из разных отчётов сравнимы, только если совпадают gain, порог, IDCG и tie-break.

## Binary Metrics

Hybrid-поиск на 40 запросах дал Recall@10 = 0.67 и MRR@10 = 0.96. Поиск хороший или плохой?

`qrels` — файл разметки: запрос → документ → оценка. Binary-метрики (recall, precision, AP, MRR) видят только «релевантен или нет», поэтому оценки 0–3 режут порогом. В trec\_eval порог по умолчанию 1, в проекте 2. Тот же прогон даст другой recall, поэтому порог — часть имени метрики в отчёте.

Теперь пара из вопроса. MRR 0.96: первый подходящий тур почти всегда стоит первым. Recall@10 0.67: треть релевантных туров осталась за top 10. У запроса бывает до 34 релевантных, так что Recall@10 здесь не дойдёт до 1.0. Метрики отвечают на разные вопросы.

Ловушка с именами. В части статей «Recall@k» значит «в top k есть хотя бы один релевантный». По конвенции TREC это `Success@k`, а `recall_k` в trec\_eval (`R@k` в ir-measures) — доля всех релевантных, найденных к позиции k. В рекомендательных системах «хотя бы один в top k» зовут hit rate ([[Recommender Systems]]).

`R-precision` — precision на первых R позициях, где R — число релевантных у запроса. У запроса с тремя релевантными турами P@10 не выше 0.3 даже при идеальном поиске. R-precision смотрит ровно на первые 3 позиции, и идеальный поиск получает 1.0.

Неразмеченные документы trec\_eval считает нерелевантными. Новый retriever поднимает хорошие туры, которые никто не размечал, и проигрывает старому. Правило: перед сравнением доразметить новый top-k.

## Average Precision and MAP

Чем MAP отличается от MRR, и почему MAP наказывает за тур, который поиск не нашёл?

`Average Precision` (AP) идёт по выдаче сверху вниз. На каждой позиции с релевантным документом берётся precision до этой позиции. Сумма делится на R — число всех релевантных в разметке, а не на число найденных. Ненайденный тур добавляет 0 к сумме, но сидит в знаменателе. Поэтому AP смешивает precision и recall.

Пример: у запроса три релевантных тура, поиск нашёл два, на позициях 1 и 3. AP = (1 + 2/3) / 3 ≈ 0.56. Если делить на число найденных, выйдет 0.83 — классическая ошибка, которая прячет пропуск.

`MAP` — среднее AP по запросам. MRR смотрит только на первый релевантный документ, MAP — на все. MRR подходит задачам с одним правильным ответом, MAP — задачам «найти всё и поставить повыше».

```csharp
// в SearchMetrics из LLM Evaluation; порог релевантности ≥ 2
public static double AveragePrecision(int k, IReadOnlyList<int> rankedTourIds, RatedQuery q)
{
    int relevantTotal = q.Grades.Values.Count(g => g >= 2); // R: все релевантные в разметке
    int relevantSoFar = 0;
    double sum = 0;
    for (int i = 0; i < Math.Min(k, rankedTourIds.Count); i++)
    {
        if (q.Grades.GetValueOrDefault(rankedTourIds[i]) < 2) continue; // нет оценки → 0
        relevantSoFar++;
        sum += (double)relevantSoFar / (i + 1); // precision на позиции i + 1
    }
    return relevantTotal == 0 ? 0 : sum / relevantTotal; // делим на все релевантные, а не на найденные
}
```

## nDCG Variants

Две команды посчитали nDCG@10 на одном прогоне и получили разные числа. Кто ошибся?

Возможно, никто. Число меняют три вещи: gain, способ построить IDCG и tie-break. Discount одинаков: gain делится на логарифм позиции.

| | Linear gain | Exponential gain |
|---|---|---|
| Gain | оценка g | 2^g − 1 |
| Оценка 3 против 1 | в 3 раза больше | в 7 раз больше |
| Где так считают | trec\_eval, scikit-learn | gdeval, ir-measures `exp-log2` |
| Когда брать | шаги шкалы равноценны | точное попадание намного ценнее частичного |

Пример `italy` получил 0.80 с linear gain и 0.71 с exponential. Exponential сильнее штрафует за то, что тур с оценкой 3 стоит не первым. С метками 0/1 обе формы совпадают.

**Идеальный порядок.** trec\_eval строит IDCG из всех оценок запроса в разметке и обрезает на k. Идеал не зависит от выдачи. scikit-learn `ndcg_score` строит идеал из того `y_true`, который вы передали. Передали оценки только выданных туров — идеал собран из выданного списка. Это самая частая ошибка в nDCG.

## Ties and Tooling

Прогон без единой правки кода дал другой nDCG@10. Откуда?

Частая причина — ничьи. Два тура с одинаковым score могут встать в любом порядке. Тур с оценкой 3 на позиции 2 вместо 3 меняет DCG.

trec\_eval игнорирует колонку rank в файле прогона: сам сортирует по score, а ничьи решает по id документа. scikit-learn по умолчанию усредняет gain по турам с одинаковым score.

LINQ `OrderByDescending` — стабильная сортировка: при равных ключах сохраняется входной порядок. Но этот порядок приходит из БД или слияния списков и меняется между прогонами. Нужен второй ключ.

```csharp
// ❌ BAD: при равном Score порядок такой, в каком туры пришли из БД
IEnumerable<ScoredTour> unstable = candidates.OrderByDescending(r => r.Score);
// ✅ GOOD: ничья решается по id — порядок одинаков в каждом прогоне
IEnumerable<ScoredTour> stable = candidates.OrderByDescending(r => r.Score).ThenBy(r => r.TourId);
```

В BCL нет IR-метрик, и в проекте они свои. Свой код закрепляют fixture-тестом: один раз выгружают разметку и прогон, считают trec\_eval, и xUnit-тест сверяет числа C# с точностью 1e-4.

## Significance on Small Golden Sets

На 37 запросах dev новая версия дала +0.02 nDCG@10. Можно выкатывать?

Единица анализа — разница по запросу: метрика новой версии минус метрика старой. Обе версии считаются на одних запросах, поэтому тест парный.

- **Paired t-test.** Считается мгновенно, предполагает, что среднее разниц распределено примерно нормально.
- **Randomization (permutation) test.** Если версии равны, метки «старая / новая» у запроса можно поменять — это смена знака разницы. Тест много раз случайно меняет знаки и смотрит, как часто случайное среднее по модулю не меньше наблюдаемого (двусторонний тест). Нормальность не нужна.
- **Bootstrap.** Запросы пересобирают выборкой с повторами и смотрят разброс средней разницы. Интервал строят для разницы, а не для каждой версии отдельно.

```csharp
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
        if (Math.Abs(sum / d.Count) >= observedMean) extreme++;
    }
    return (double)(extreme + 1) / (iterations + 1); // +1: p никогда не 0
}
```

Urbano, Lima и Hanjalic (SIGIR 2019) проверили тесты симуляцией на данных TREC. t-test и permutation test держали ошибку первого рода, а Wilcoxon и sign test авторы советуют бросить.

Что может маленький набор:

1. На 37 запросах значимой станет только крупная разница.
2. «Не значимо» не значит «разницы нет». Это значит, что набор её не различает.
3. Рядом с p пишут, на скольких запросах новая версия выиграла, сыграла вничью и проиграла.
4. Двадцать конфигураций при α = 0.05 дают в среднем один ложный «значимый» результат. Обычные поправки — Holm и Bonferroni.

## Pitfalls & Trade-offs

1. **Gain и порог не указаны.** Одна команда считает linear gain и порог 1, другая exponential и порог 2. Сравнение отчётов бессмысленно. Имя метрики включает gain, k и порог.
2. **Неразмеченные туры считаются нерелевантными.** Выигрыш: оценка без людей и бесплатно. Цена: перекос в пользу старой системы, пока новый top-k не доразмечен.
3. **Много конфигураций на 37 запросах.** Выигрыш: быстрый перебор. Цена: ложный победитель. Перебор идёт на dev, test открывают один раз, к p применяют поправку.

## In Production

Команда считает nDCG@10 и строит идеальный порядок из оценок выданного top-10. Так же работает scikit-learn, если в `y_true` переданы только выданные туры.

Правка retriever выталкивает из top-10 два тура с оценкой 3. Recall@10 падает. nDCG@10 почти не меняется: идеал теперь собран из худшего списка. Дашборд ровный, а пользователи жалуются, что лучших туров нет.

```csharp
static double DiscountedGain(IEnumerable<int> grades) =>
    grades.Select((g, i) => (Math.Pow(2, g) - 1) / Math.Log2(i + 2)).Sum();

// ❌ BAD: идеал из оценок выданного top-k; потерянные туры исчезли и из идеала
int[] retrievedGrades = rankedTourIds.Take(k).Select(id => q.Grades.GetValueOrDefault(id)).ToArray();
double idcgFromRetrieved = DiscountedGain(retrievedGrades.OrderByDescending(g => g));
// ✅ GOOD: идеал из всех оценок запроса в разметке, обрезанный до k
double idcg = DiscountedGain(q.Grades.Values.OrderByDescending(g => g).Take(k));
```

Защита — fixture-сверка с trec\_eval или gdeval: они строят идеал из разметки и ловят ошибку на первом же запросе, где из выдачи выпал тур из идеального top-k.

## Questions

> [!qard]- Как считается Average Precision и чем MAP отличается от MRR?
> AP идёт по выдаче, на каждом релевантном документе берёт precision до этой позиции и делит сумму на число всех релевантных в разметке. Ненайденный тур даёт 0, поэтому AP учитывает и recall.
> MAP — среднее AP по запросам; MRR смотрит только на первый релевантный. Частая ошибка: делить на число найденных, тогда пропуски не видны.

> [!qard]- Linear или exponential gain в nDCG — в чём разница и когда что брать?
> Linear: gain = оценка. Exponential: 2^g − 1, оценка 3 весит в 7 раз больше оценки 1. На одном списке числа разные: в примере `italy` 0.80 против 0.71.
> Exponential берут, когда точное попадание намного ценнее частичного. Gain всегда пишут в отчёте.

> [!qard]- Как строится IDCG и какая ошибка в нём самая частая?
> IDCG — DCG идеального порядка: все оценки запроса из разметки по убыванию, обрезанные на k. От выдачи он не зависит.
> Частая ошибка — строить идеал из выданного списка. Тогда потеря лучших документов не снижает nDCG. Защита — сверка с trec\_eval на fixture.

> [!qard]- Recall@k, Success@k, hit rate, R-precision — чем отличаются?
> Recall@k — доля всех релевантных в top k. Success@k (hit rate в recsys) — 1, если в top k есть хотя бы один релевантный.
> R-precision — precision на первых R позициях, где R — число релевантных. Все они binary: порог релевантности — часть определения.

> [!qard]- На 37 запросах новая версия дала +0.02 nDCG@10. Как проверить, что это не шум?
> Считают разницу по каждому запросу и тестируют её среднее: paired t-test или randomization test. Bootstrap даёт интервал для разницы. Wilcoxon и sign test по Urbano et al. ненадёжны.
> На 37 запросах значима только крупная разница, «не значимо» не значит «нет разницы». Пишут win/tie/loss и делают поправку на множество конфигураций.

## Related

- [[LLM Evaluation]] — golden set, определения метрик, шум и регрессионный gate.
- [[LLM-as-a-Judge]] — кто ставит оценки и как проверить судью.
- [[Rank Fusion]] — как строится общий список из нескольких retriever.
- [[Reranking]] — как переставляют кандидатов.
- [[Hybrid Search]] — откуда числа Recall@10 и MRR@10 в примере.
- [[Recommender Systems]] — hit rate и метрики рекомендаций.
- [[Diversity]] — coverage и novelty.
- [[LLM Operations]] — онлайн-метрики и A/B.

## References

- trec\_eval — main and options: https://github.com/usnistgov/trec\_eval/blob/main/trec\_eval.c
- trec\_eval — relevance and tie-break: https://github.com/usnistgov/trec\_eval/blob/main/form\_res\_rels.c
- trec\_eval — MAP: https://github.com/usnistgov/trec\_eval/blob/main/m\_map.c
- trec\_eval — R-precision: https://github.com/usnistgov/trec\_eval/blob/main/m\_Rprec.c
- trec\_eval — nDCG at cutoff: https://github.com/usnistgov/trec\_eval/blob/main/m\_ndcg\_cut.c
- TREC 2010 Web track — gdeval.pl: https://trec.nist.gov/data/web/10/gdeval.pl
- ir-measures — Measures: https://ir-measur.es/en/latest/measures.html
- scikit-learn — ndcg\_score: https://scikit-learn.org/stable/modules/generated/sklearn.metrics.ndcg\_score.html
- Urbano, Lima, Hanjalic, SIGIR 2019 — Statistical Significance Testing in Information Retrieval: An Empirical Analysis of Type I, Type II and Type III Errors: https://arxiv.org/abs/1905.11096
- Phipson, Smyth — Permutation p-values should never be zero: https://arxiv.org/abs/1603.05766
- Microsoft Learn — Enumerable.OrderByDescending: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.orderbydescending
