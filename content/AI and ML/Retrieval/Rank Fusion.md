---
publish: true
title: Rank Fusion
created: 2026-12-07
modified: 2026-12-08T14:13:58.363Z
published: 2026-12-08T14:13:58.363Z
tags:
  - hybrid-search
  - information-retrieval
  - rank-fusion
summary: "Как сливать результаты нескольких retriever'ов: нормализация scores, CombSUM и convex combination, параметры RRF k и глубина окна, weighted RRF и подбор весов без подгонки под eval."
status: done
order: 9
prereqs:
  - "[[Hybrid Search]]"
---

> [!summary]
> [[Hybrid Search]] даёт базу: RRF сливает списки по рангам, а сырые scores складывать нельзя.
> Здесь — нормализация и взвешенная сумма scores, рычаги RRF (`k`, окно, веса) и подбор весов без подгонки.

## Score Normalization

BM25 дал 14.2, cosine 0.81. Как привести их к одной шкале?

Нормализация переводит scores каждого списка в общий диапазон, **для каждого запроса отдельно**.

Сначала направление. `<=>` в pgvector возвращает cosine **distance** (меньше — ближе), а BM25 растёт с релевантностью. Distance сразу переводят в similarity: `1 − distance`.

**Min-max** растягивает scores списка на \[0, 1]: лучший документ получает 1.0. Отсюда три проблемы:

- слабый лучший результат тоже становится 1.0;
- шкала зависит от глубины окна: 10 результатов вместо 100 — и `min` другой;
- один результат или равные scores дают деление на ноль.

**Z-score** вычитает среднее и делит на разброс. Он сохраняет, насколько документ выше остальных, но не ограничен сверху и шумит на коротком списке.

```csharp
public static Dictionary<int, double> MinMax(IReadOnlyDictionary<int, double> scores)
{
    if (scores.Count == 0) return new();
    double min = scores.Values.Min(), max = scores.Values.Max();
    // ❌ BAD: без этой строки один результат даёт 0.0 / 0.0 = NaN без исключения — и NaN портит итоговый score
    // ✅ GOOD: вырожденный список обрабатываем явно
    if (max - min < 1e-9) return scores.ToDictionary(x => x.Key, _ => 1.0);
    return scores.ToDictionary(x => x.Key, x => (x.Value - min) / (max - min));
}
```

## Score-Based Fusion

Тур A средний в обоих списках, тур B лучший, но только в векторном. Кто выше?

После нормализации scores можно складывать. `CombSUM` (Fox и Shaw, 1994) просто суммирует их. `CombMNZ` ещё поднимает документы, которые нашли несколько списков.

**Convex combination**: `α · lex + (1 − α) · sem`, α от 0 до 1. Она явно задаёт долю каждого retriever'а. Bruch, Gai, Ingber нашли, что она обгоняет RRF и настраивается на маленьком размеченном наборе. В статье про RRF, наоборот, RRF обогнал CombMNZ. Победитель зависит от данных.

Документ вне списка обычно получает от него 0 — это политика. Иллюстрация: у A lex 0.6 и sem 0.7, у B только sem 1.0. При α = 0.5 выше A, при α = 0.3 — уже B.

## RRF Knobs: k and Window

Почему после уменьшения окна RRF с 50 до 10 качество упало?

`k` задаёт, насколько важен верх списка. При k = 1 первое место весит в 1.5 раза больше второго. При k = 60 — почти одинаково. Маленький `k` отдаёт решение верху списка, большой — числу списков, где документ найден. Авторы RRF нашли выбор k некритичным, Bruch и соавторы — наоборот. На своих данных это меряют.

Окно — сколько результатов берут из каждого списка. Документ вне окна получает от списка 0. Глубже окно — лучше качество, но дороже запрос.

RRF выбрасывает разрыв между scores: rank 1 с cosine 0.95 и rank 2 с cosine 0.40 получают почти одинаковый вклад.

## Weighted RRF and Many Lists

На запросах «страна + тема» гибрид хуже голого вектора. Как дать вектору больший голос, не уходя от RRF?

Weighted RRF умножает вклад каждого списка на его вес. Вес переносит доверие между retriever'ами, `k` — между верхом и хвостом внутри списка.

Та же сумма сливает N списков, например переформулировки запроса (RAG-Fusion, [[Query Rewriting]]). Но коррелированные списки голосуют вместе. Пять перефразировок дают пять похожих vector-списков и перекрикивают один keyword-список. Вес ставят на источник, а не на каждую перефразировку.

## Tuning and Choosing a Fusion

Как выбрать α или веса и доказать, что выигрыш не шум?

Нужен golden set с оценками релевантности и метрика, например nDCG@10 ([[Retrieval Metrics]]):

1. Разделить запросы на dev и test.
2. Перебрать α, веса или k на dev.
3. Один раз замерить test.
4. Перенастроить после смены embedding-модели: scores сдвигаются.

На 40 запросах один запрос может сдвинуть среднее до 0.025, поэтому разница меньше 0.03–0.04 — шум.

| Ситуация | Выбор |
|---|---|
| Нет разметки, много списков, движок даёт RRF | RRF |
| Есть разметка, два списка | Convex combination с нормализацией |
| Нужна точность верха | [[Reranking]] на top-N |

## Pitfalls & Trade-offs

1. **Distance слит как similarity.** Сложите distance с BM25 — и худшие векторные совпадения поднимутся наверх.
2. **Веса подобраны на eval-наборе.** Выигрыш — подгонка.
3. **Мелкое окно.** Релевантный тур вне окна одного списка получает от него 0.

## In Production

На 12 запросах «страна + тема» гибрид на RRF дал 0.771 nDCG@10, а один вектор — 0.894. Причина: «tour» совпадает почти везде, и список слов с равным весом тянет хорошие векторные результаты вниз.

Поднять вес вектора, подобрав его на тех же 40 запросах, — это подгонка, поэтому проект отложил weighted RRF. Типичное решение (в проекте не внедрено):

```csharp
// ❌ BAD: var weight = CandidateWeights.MaxBy(w => EvaluateAt10(all, w)); — выбор и проверка на одном наборе
// ✅ GOOD: выбор на dev, один замер на test, принимаем только выигрыш больше шума
var weight = CandidateWeights.MaxBy(w => EvaluateAt10(dev, w));
var gain = EvaluateAt10(test, weight) - EvaluateAt10(test, 1.0);
return gain > NoiseBand ? weight : 1.0; // NoiseBand — шум для размера test-набора, не всего eval
```

## Questions

> [!qard]- Min-max или z-score: как нормализовать scores перед слиянием?
> Каждый список отдельно, для каждого запроса, после перевода distance в similarity. Min-max даёт слабому лучшему документу 1.0 и делит на ноль при одном результате.
> Z-score сохраняет отрыв документа от остальных, но не ограничен и шумит на коротких списках.

> [!qard]- RRF или convex combination для нового hybrid search?
> Без разметки — RRF: только ранги, подбирать нечего, но разрыв между scores теряется. С разметкой — convex combination: использует этот разрыв и настраивается одним α, но требует перенастройки после смены модели.

> [!qard]- Что делают `k` и окно в RRF, и зачем weighted RRF?
> Маленький `k` отдаёт решение верху списка, большой — согласию списков. Документ вне окна получает 0.
> Weighted RRF умножает голос списка на вес: так сильному retriever'у дают больше влияния.

> [!qard]- Как подобрать веса fusion и доказать, что выигрыш не шум?
> Dev/test split, перебор на dev, один замер на test. Принимают только выигрыш больше шума: на 40 запросах это 0.03–0.04 nDCG.
> При малом eval проще остаться на RRF.

## Related

- [[Hybrid Search]]
- [[AI and ML/Retrieval/index|Retrieval]]
- [[Reranking]]
- [[Query Understanding]]
- [[Query Rewriting]]
- [[Recommender Systems]]
- [[LLM Evaluation]]
- [[Retrieval Metrics]]
- [[Full-Text Search#BM25 Ranking]]
- [[Full-Text Search]]
- [[Vector Search]]

## References

- Cormack, Clarke, Büttcher — Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods (SIGIR 2009): https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf
- Fox, Shaw — Combination of Multiple Searches (TREC-2, NIST SP 500-215, 1994): https://www-nlpir.nist.gov/projects/irlib/pubs/sp500215/sp500215\_text/23\_243.txt
- Bruch, Gai, Ingber — An Analysis of Fusion Functions for Hybrid Retrieval (arXiv 2210.11934): https://arxiv.org/abs/2210.11934
- OpenSearch — Normalization processor: https://docs.opensearch.org/latest/search-plugins/search-pipelines/normalization-processor/
- Elasticsearch — RRF retriever: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/rrf-retriever
- Elasticsearch — Linear retriever: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/retrievers/linear-retriever
- Azure AI Search — Hybrid search scoring (RRF): https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking
- pgvector README: https://github.com/pgvector/pgvector
- Microsoft Learn — C# arithmetic operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/arithmetic-operators
