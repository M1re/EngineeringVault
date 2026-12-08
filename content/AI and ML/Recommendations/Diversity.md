---
publish: true
title: Diversity
created: 2026-12-07
modified: 2026-12-08T14:13:58.365Z
published: 2026-12-08T14:13:58.365Z
tags:
  - recommender-systems
  - diversity
  - re-ranking
summary: "Финальная стадия рекомендаций как оптимизация списка: метрики ILD, novelty, serendipity и coverage, MMR в деталях, calibrated recommendations (Steck), DPP и порядок бизнес-правил."
status: done
order: 4
prereqs:
  - "[[Recommender Systems]]"
  - "[[Recommendation Pipeline]]"
---

> [!summary]
> Определения diversity, novelty, coverage и базовый MMR уже есть в [[Recommender Systems]]. Здесь — как эти метрики считают, как настроить MMR, calibration по Steck, DPP и порядок правил на последней стадии.
> В отличие от [[Reranking]], где cross-encoder оценивает каждый кандидат отдельно, здесь ценность тура зависит от того, что уже стоит в списке.

Сквозной пример: блок «Рекомендуем вам» в каталоге экскурсионных туров. Scoring отдал top-50 кандидатов, на экран идут 10. Пользователь сохранил 7 туров с замками и 3 тура на побережье. По чистой релевантности топ-10 — десять замков.

## Beyond-Accuracy Metrics

Offline nDCG вырос, а пользователи жалуются, что лента одинаковая. Чем это измерить до A/B?

- **Intra-list diversity (ILD)** — средняя попарная непохожесть туров одного списка. Зависит от выбранной функции похожести.
- **Novelty** — насколько тур малоизвестен: тур, который сохранили все, даёт 0, редкий тур — много. Меряют только вместе с точностью: нерелевантный тур тоже «новый».
- **Serendipity** — доля полезных среди неожиданных туров, то есть тех, которых нет у «очевидного» рекомендателя (например, popular). Без baseline метрика бессмысленна: случайный список очень неожиданный.
- **Coverage и Gini.** Coverage — доля каталога, которая попала в показы. Gini показывает неравенство показов: 0 — все туры показаны поровну, 1 — всегда один тур.

Одной ILD мало. Каждый список может быть разнообразным, но всем пользователям показываются одни и те же 30 туров. Это видно только по coverage и Gini.

## MMR in Depth

Вы добавили MMR с λ = 0.7, а выдача не изменилась. Почему?

MMR жадно набирает список: следующий тур максимизирует λ·релевантность − (1−λ)·максимальную похожесть на уже выбранные. Релевантность — score модели. Похожесть двух туров выбирают по тому, что пользователь воспримет как «то же самое»: страна, темы, embeddings. В примере это Jaccard тем — доля общих тем среди всех тем двух туров.

```csharp
public sealed record ScoredTour(Guid Id, string DestinationCountry, string[] TopicTags, double ModelScore, bool IsBookable);

// Jaccard: |общие темы| / |все темы|; 1 — темы совпадают, 0 — общих нет
static double Similarity(ScoredTour a, ScoredTour b)
{
    var union = a.TopicTags.Union(b.TopicTags).Count();
    return union == 0 ? 0 : (double)a.TopicTags.Intersect(b.TopicTags).Count() / union; // без тем: не NaN
}
```

**Шкалы.** λ смешивает два числа и работает, только если они на сравнимых шкалах. Пусть score лежит в 0–12, а Jaccard в 0–1. Тогда разница score в несколько единиц перекрывает любой штраф, и MMR почти возвращает обычный рейтинг. Это ответ на вопрос выше. Score нормализуют в \[0, 1] в каждом запросе.

**Подбор λ.** Его подбирают на dev по двум метрикам сразу: точности (nDCG) и ILD или coverage. Строят кривую «точность против разнообразия» и выбирают на ней точку.

```csharp
// Тело метода Mmr(List<ScoredTour> pool, int k); ModelScore уже в [0, 1]
const double Lambda = 0.7;
var picked = new List<ScoredTour>();
var rest = new List<ScoredTour>(pool);
// maxSimToPicked[c] — максимальная похожесть c на выбранные; пока выбранных нет, 0
var maxSimToPicked = rest.ToDictionary(c => c, _ => 0.0);
while (picked.Count < k && rest.Count > 0)
{
    var best = rest.MaxBy(c => Lambda * c.ModelScore - (1 - Lambda) * maxSimToPicked[c])!;
    picked.Add(best);
    rest.Remove(best);
    // Набор вырос на один тур: достаточно сравнить остальных только с best
    foreach (var c in rest)
        maxSimToPicked[c] = Math.Max(maxSimToPicked[c], Similarity(c, best));
}
return picked;
```

Пределы MMR:

- **Жадность.** Первым всегда берётся самый релевантный тур, ранний выбор не пересматривается.
- **Только пары.** MMR видит самый похожий выбранный тур, но не видит, что три тура вместе покрывают одну тему.

## Calibrated Recommendations

Пользователь любит замки и немного побережье. Почему в топ-10 одни замки, и почему MMR это не чинит?

Пример Steck (RecSys 2018): пользователь посмотрел 70 мелодрам и 30 боевиков. Разумно ждать в списке около 70% мелодрам и 30% боевиков. Это свойство называется calibration. Список, оптимизированный на точность, вытесняет второстепенные интересы основным.

Calibration сравнивает два распределения по темам: доли тем в истории пользователя (p) и в рекомендованном списке (q). Расхождение меряют через KL divergence. Если тема из истории совсем пропала из списка, KL уходит в бесконечность, поэтому q слегка сглаживают в сторону p. KL особенно чувствителен к малым темам, поэтому малый интерес не пропадёт без заметного штрафа.

Список набирают жадно, как в MMR: на каждом шаге добавляют тур, который лучше всего поднимает «релевантность минус штраф за miscalibration». Малый вес штрафа сильно улучшает calibration почти без потери точности; большой резко роняет точность.

**Calibration против diversity.** Diversity разбавит список из одних замков, но не гарантирует около 30% побережья. Calibration подстраивается под пропорции самого пользователя: кто сохранял только замки, получит замки. Зато diversity может добавить тему вне истории, а calibration — нет.

## Determinantal Point Processes

MMR штрафует только за самого похожего соседа. Можно ли оценить разнообразие всего набора сразу?

**DPP** (determinantal point process) оценивает набор через определитель матрицы «качество × похожесть» выбранных туров. Наглядно: определитель — квадрат объёма, натянутого на векторы туров. Похожие туры смотрят почти в одну сторону, объём мал. Поэтому пара «релевантный и непохожий» выигрывает у двух релевантных замков.

Самый вероятный набор найти точно — NP-hard. Жадный вариант устроен как MMR: добавляют тур, с которым объём растёт сильнее всего. Chen, Zhang, Zhou (NeurIPS 2018) сделали этот жадный шаг быстрым. YouTube (Wilhelm et al., CIKM 2018) построил re-ranking на DPP и получил рост краткосрочного и долгосрочного engagement на главной странице.

| | MMR | DPP |
|---|---|---|
| Что штрафует | похожесть на один ближайший выбранный тур | избыточность всего набора |
| Настройка | λ | баланс качества и ядро похожести |
| Объяснимость | «штраф за самый похожий тур» | определитель, объяснить труднее |

## Business Rules in the Final Stage

В блоке оказался распроданный тур, а после его удаления осталось семь карточек. Где ошиблись?

Финальная стадия учитывает ограничения. Google называет среди задач re-ranking разнообразие, свежесть и fairness. Правила бывают трёх видов:

- **Жёсткие правила** обязаны выполняться: тур распродан, уже забронирован, недоступен в регионе. Их применяют к кандидатам до diversity-шага.
- **Квоты** — «не больше 2 туров одной страны в топ-10». Квоту проверяют внутри жадного цикла, а не после `Take(k)`.
- **Слоты.** Спонсорский или закреплённый тур ставят на фиксированную позицию последним шагом.

```csharp
// Фрагмент цикла Mmr: квота как условие допустимости, MaxPerCountry = 2
var allowed = rest.Where(c => countByCountry.GetValueOrDefault(c.DestinationCountry) < MaxPerCountry);
var best = allowed.MaxBy(c => Lambda * c.ModelScore - (1 - Lambda) * maxSimToPicked[c]);
if (best is null) break; // допустимых нет: места заполнит backfill
countByCountry[best.DestinationCountry] = countByCountry.GetValueOrDefault(best.DestinationCountry) + 1;
```

Порядок шагов:

1. Жёсткие фильтры над кандидатами.
2. Дедупликация по canonical id.
3. Diversity или calibration re-rank над пулом больше k, квоты — внутри цикла. Ziegler переранжировал top-50 в top-10.
4. Закреплённые слоты. Re-rank заранее набирает k минус число слотов.
5. Backfill популярными допустимыми турами, чтобы блок не был короче 10.

## Pitfalls & Trade-offs

1. **Шкалы не совпадают.** Score в 0–12 и Jaccard в 0–1: λ = 0.7 ничего не меняет. Нормализуйте score и проверяйте, что ILD после MMR выросла.
2. **Метрика меряет сама себя.** ILD с той же похожестью, которую оптимизирует MMR, почти всегда растёт. Выигрыш: дешёвый offline-сигнал. Цена: цифры подтверждают сами себя, поэтому рядом нужны coverage, novelty и точность.
3. **λ подобран только по nDCG.** Разнообразие стоит точности, поэтому подбор по одной nDCG тянет λ к 1. У Ziegler diversification снизила precision, но подняла удовлетворённость пользователей; слишком сильная вредила. Подтверждайте точку online.
4. **Calibration на короткой истории.** Два сохранения дают 50/50, и список скачет от сессии к сессии. Выигрыш: малые интересы не пропадают. Цена: на шумной истории калибруется шум.
5. **Слишком много квот.** Квоты конфликтуют, и жадный цикл не находит допустимого кандидата. Без порядка ослабления и backfill блок остаётся коротким.

## In Production

Симптом: после синхронизации «распродано» блок «Рекомендуем вам» у части пользователей показывает 6–7 карточек вместо 10. Одновременно падает ILD показанных списков. Причина: распроданные туры были выборами MMR, их убрали после re-rank, а замену никто не переранжировал.

```csharp
// ❌ BAD: MMR по всем 50, фильтр после — выпадают разнообразные выборы, блок короче 10
var shownBad = Mmr(top50, ForYouSize).Where(t => t.IsBookable).ToList();

// ✅ GOOD: жёсткие правила до MMR, квота внутри Mmr, добивка популярными в конце
var pool = top50.Where(t => t.IsBookable).ToList();        // + dedup по canonical id
var shown = Mmr(pool, ForYouSize);                         // квота MaxPerCountry — в цикле
shown.AddRange(popularTours.Where(t => t.IsBookable)
    .ExceptBy(shown.Select(s => s.Id), t => t.Id)          // по Id: record сравнивает string[] по ссылке
    .Take(ForYouSize - shown.Count).ToList());             // блок не короче 10
```

На дашборде смотрят долю блоков короче 10 и ILD показанных, а не посчитанных списков.

## Questions

> [!qard]- Как работает MMR, и как выбрать λ и функцию похожести?
> MMR жадно набирает список: следующий тур максимизирует λ·релевантность − (1−λ)·максимальную похожесть на выбранные. Похожесть — то, что пользователь воспримет как «то же самое»; обе шкалы приводят к \[0, 1], иначе λ ничего не значит.
> λ подбирают по двум метрикам сразу, точности и ILD или coverage, и подтверждают online. Пределы: жадность и только парные штрафы.

> [!qard]- Чем calibration (Steck) отличается от diversity? Когда нужна именно она?
> Calibration добивается, чтобы доли тем в списке совпадали с долями в истории; штраф — KL divergence со сглаживанием. Diversity просто разводит туры и не гарантирует 30% побережья у пользователя с 30% интереса.
> Calibration нужна, когда основной интерес вытесняет второстепенные. Цена: на короткой истории она калибрует шум и не добавит тем вне истории.

> [!qard]- Что такое DPP, и чем он лучше MMR?
> DPP оценивает набор через определитель матрицы «качество × похожесть» — объём, натянутый на векторы туров. Штрафуется избыточность всего набора, а не только ближайшая пара.
> Точный MAP — NP-hard, на практике жадный. YouTube сообщал о росте engagement. Цена: сложнее настроить и объяснить.

> [!qard]- Как измерить novelty, serendipity и coverage, и почему одной ILD мало?
> Novelty — насколько тур редок среди пользователей. Serendipity — доля полезных среди туров, которых нет у очевидного baseline. Coverage — доля каталога в показах, Gini — неравенство показов.
> ILD видит один список: все списки могут быть разнообразными и состоять из одних и тех же 30 туров.

> [!qard]- В каком порядке идут шаги финальной стадии?
> Жёсткие фильтры → дедупликация → diversity или calibration re-rank над пулом больше k с квотами внутри цикла → закреплённые слоты → backfill.
> Фильтр после re-rank выкидывает уже выбранные разнообразные туры и укорачивает блок. Квота после `Take(k)` тоже.

## Related

- [[Recommender Systems]] — хаб: определения метрик, базовый MMR, cold start, canonical id.
- [[Recommendation Pipeline]] — candidate generation, scoring, serving.
- [[Collaborative Filtering]] — item-based и user-based CF.
- [[Reranking]] — relevance re-ranking одного запроса через cross-encoder или LLM.
- [[Hybrid Search]] — слияние списков и схлопывание почти-дубликатов в поиске.
- [[Vector Search]] — cosine similarity как функция похожести в MMR.
- [[Retrieval Metrics]] — nDCG и другие метрики точности.
- [[LLM Evaluation]] — offline-оценка и golden sets.

## References

- Carbonell, Goldstein, 1998 — The Use of MMR, Diversity-Based Reranking for Reordering Documents and Producing Summaries: https://www.cs.cmu.edu/~jgc/publication/MMR\_DiversityBased\_Reranking\_SIGIR\_1998.pdf
- Ziegler, McNee, Konstan, Lausen, 2005 — Improving Recommendation Lists Through Topic Diversification (WWW 2005): https://archives.iw3c2.org/www2005/proceedings/docs/p22.pdf
- Shani, Gunawardana — Evaluating Recommendation Systems (Recommender Systems Handbook chapter): https://tzin.bgu.ac.il/~shanigu/Publications/EvaluationMetrics.17.pdf
- Zhou et al. — Solving the apparent diversity-accuracy dilemma of recommender systems (arXiv 0808.2670): https://arxiv.org/abs/0808.2670
- Ge, Delgado-Battenfeld, Jannach, 2010 — Beyond accuracy: evaluating recommender systems by coverage and serendipity (RecSys 2010): https://web-ainf.aau.at/pub/jannach/files/Conference\_RecSys2010.pdf
- Kaminskas, Bridge, 2016 — Diversity, Serendipity, Novelty, and Coverage: A Survey and Empirical Analysis (ACM TiiS): https://research.ucc.ie/en/publications/diversity-serendipity-novelty-and-coverage-a-survey-and-empirical/
- Steck, 2018 — Calibrated Recommendations (RecSys 2018), DOI 10.1145/3240323.3240372: https://dl.acm.org/doi/10.1145/3240323.3240372
- Kulesza, Taskar, 2012 — Determinantal Point Processes for Machine Learning (arXiv 1207.6083): https://arxiv.org/abs/1207.6083
- Chen, Zhang, Zhou, 2018 — Fast Greedy MAP Inference for Determinantal Point Process to Improve Recommendation Diversity (NeurIPS 2018, arXiv 1709.05135): https://arxiv.org/abs/1709.05135
- Wilhelm et al., 2018 — Practical Diversified Recommendations on YouTube with Determinantal Point Processes (CIKM 2018), DOI 10.1145/3269206.3272018: https://dl.acm.org/doi/10.1145/3269206.3272018
- Google for Developers — Recommendation Systems: types (re-ranking constraints): https://developers.google.com/machine-learning/recommendation/overview/types
- Google for Developers — Re-ranking: https://developers.google.com/machine-learning/recommendation/dnn/re-ranking
- Microsoft Learn — Enumerable.MaxBy: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.maxby
- Microsoft Learn — CollectionExtensions.GetValueOrDefault: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.collectionextensions.getvalueordefault
