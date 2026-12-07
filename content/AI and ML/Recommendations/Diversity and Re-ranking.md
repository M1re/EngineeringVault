---
publish: true
title: Diversity and Re-ranking
created: 2026-12-07
modified: 2026-12-07T14:44:31.336Z
published: 2026-12-07T14:44:31.336Z
tags:
  - recommender-systems
  - diversity
  - re-ranking
summary: "Финальная стадия рекомендаций как оптимизация списка: метрики ILD, novelty, serendipity и coverage, MMR в деталях, calibrated recommendations (Steck), DPP и порядок бизнес-правил."
status: done
---

> [!summary]
> Определения diversity, novelty и coverage, базовая формула MMR и её код уже есть в [[Recommender Systems]]. Здесь — как эти метрики считают, как настроить MMR, calibration по Steck, DPP и порядок правил на последней стадии.
> В отличие от [[Reranking]], где cross-encoder оценивает каждый кандидат отдельно, здесь ценность тура зависит от того, что уже стоит в списке.
> Senior должен уметь объяснить, почему «добавили MMR» ещё не значит «выдача стала разнообразной», и в каком порядке фильтры, квоты и добивка собирают блок.

Сквозной пример: блок «Рекомендуем вам» в каталоге экскурсионных туров. Scoring отдал top-50 кандидатов, на экран идут 10. Пользователь (иллюстрация, не данные проекта) сохранил 7 туров с замками и 3 тура на побережье. По чистой релевантности топ-10 — десять замков, шесть из них в одной стране.

## Beyond-Accuracy Metrics

Offline nDCG вырос, а пользователи жалуются, что лента одинаковая. Чем это измерить до A/B?

**Intra-list diversity (ILD)** — средняя попарная непохожесть туров одного списка. Это один из стандартных вариантов: diversity списка считают как сумму, среднее, минимум или максимум расстояний между парами.

Ziegler et al. ввели родственную метрику intra-list similarity (ILS) — сумму попарных похожестей; чем она выше, тем список однообразнее. Обе зависят от выбранной функции похожести. ILS не меняется, если переставить туры внутри списка, поэтому она ничего не говорит о том, где стоят разные туры.

**Novelty** у Zhou et al. — self-information тура. Если тур сохранили k из u пользователей, его novelty = log2(u / k), то есть −log2 доли пользователей. Метрика списка — средняя novelty топ-L туров, усреднённая по пользователям. Тур, который сохранили все, даёт 0. Тур, который сохранил один из 1024, даёт 10 бит. Novelty меряют только вместе с точностью: нерелевантный тур тоже «новый», но бесполезный.

**Serendipity** меряют относительно «очевидного» рекомендателя. Ge et al. берут примитивную модель PM, например popular. Неожиданные — туры из списка RS, которых нет в PM. Serendipity — доля полезных среди неожиданных, полезность оценивает пользователь. Без baseline метрика бессмысленна: случайный список очень неожиданный.

**Coverage и концентрация.** Catalog coverage — доля каталога, которая реально попала в рекомендации за эксперимент. Gini index показывает, насколько неравномерно распределены показы: 0 — все туры показаны одинаково часто, 1 — всегда показывается один тур. Entropy даёт 0 для одного тура и log n для n туров поровну.

Почему одной ILD мало: каждый список может быть разнообразным, но всем пользователям показываются одни и те же 30 туров. Это видно только по coverage и Gini. Работы вроде Adomavicius & Kwon прямо оптимизируют разнообразие «across all users».

## MMR in Depth

Вы добавили MMR с λ = 0.7, а выдача не изменилась. Почему?

**Sim1 и Sim2 — разные функции.** Sim2 может совпадать с Sim1 или быть другой метрикой. В рекомендере Sim1 — score модели. Sim2 — похожесть двух туров. Её выбирают по тому, что пользователь воспримет как «то же самое»: та же страна, те же темы, близкие embeddings. В примере Sim2 — Jaccard тем: доля общих тем среди всех тем двух туров.

```csharp
public sealed record ScoredTour(Guid Id, string DestinationCountry, string[] TopicTags, double ModelScore, bool IsBookable);

// Jaccard: |общие темы| / |все темы|; 1 — темы совпадают, 0 — общих нет
static double Similarity(ScoredTour a, ScoredTour b)
{
    var union = a.TopicTags.Union(b.TopicTags).Count();
    return union == 0 ? 0 : (double)a.TopicTags.Intersect(b.TopicTags).Count() / union; // без тем: не NaN
}
```

**Шкалы.** λ смешивает два числа и имеет смысл, только если они живут на сравнимых шкалах. Пусть score модели лежит в 0–12, а Jaccard — в 0–1. Тогда разница score в несколько единиц перекрывает максимальный штраф (1 − λ)·1 = 0.3, и MMR почти возвращает обычный рейтинг. Это ответ на вопрос в начале раздела. Score нормализуют в \[0, 1] в каждом запросе, как в коде хаба.

**Подбор λ.** Авторы MMR описывают поисковую стратегию: сначала малое λ (0.3), чтобы осмотреть пространство вокруг запроса, потом уточнённый запрос и λ = 0.7. Это совет для интерактивного поиска, а не правило для рекомендера. В рекомендере λ фиксирован. Его подбирают на dev по двум метрикам сразу: по точности (nDCG) и по ILD или coverage. Строят кривую «точность против разнообразия» и выбирают на ней точку.

**Стоимость.** Наивный цикл на каждом шаге сравнивает каждого кандидата со всеми выбранными. Хватает одного словаря: максимальная похожесть кандидата на выбранный набор меняется только из-за последнего выбора. По нашей оценке, это ≈ k·n вызовов похожести для k выборов из n кандидатов; сама статья стоимость не приводит.

```csharp
// Тело метода Mmr(List<ScoredTour> pool, int k); ModelScore уже в [0, 1]; MaxBy — .NET 6+
const double Lambda = 0.7;
var picked = new List<ScoredTour>();
var rest = new List<ScoredTour>(pool);
// maxSimToPicked[c] — максимум Similarity(c, p) по выбранным p; пока выбранных нет, он 0
var maxSimToPicked = rest.ToDictionary(c => c, _ => 0.0);
while (picked.Count < k && rest.Count > 0)
{
    var best = rest.MaxBy(c => Lambda * c.ModelScore - (1 - Lambda) * maxSimToPicked[c])!;
    picked.Add(best);
    rest.Remove(best);
    // Набор вырос на один тур: max по старому набору уже посчитан, сравниваем только с best
    foreach (var c in rest)
        maxSimToPicked[c] = Math.Max(maxSimToPicked[c], Similarity(c, best));
}
return picked;
```

**Пределы MMR.**

- Жадность. При пустом наборе штраф по соглашению реализаций равен нулю, поэтому при λ > 0 первым всегда берётся самый релевантный тур. Ранний выбор потом не пересматривается.
- Только пары. MMR видит самый похожий выбранный тур, но не видит, что три тура вместе покрывают одну тему.
- MMR в vector stores. LangChain `max_marginal_relevance_search(query, k=4, fetch_k=20, lambda_mult=0.5)`: берёт `fetch_k` документов, возвращает `k`, `lambda_mult` = 0 — максимум разнообразия, 1 — минимум (значения по умолчанию на 2026-12-07).

## Calibrated Recommendations

Пользователь любит замки и немного побережье. Почему в топ-10 одни замки, и почему MMR это не чинит?

Пример Steck (RecSys 2018): пользователь посмотрел 70 мелодрам и 30 боевиков. Разумно ждать в списке около 70% мелодрам и 30% боевиков. Это свойство называется calibration. Список, оптимизированный на точность, вытесняет второстепенные интересы основным. В мысленном эксперименте Steck самый точный список — 100% мелодрамы.

Calibration сравнивает два распределения по темам:

- **p(g|u)** — доли тем в истории пользователя. Это среднее распределений p(g|i) по турам истории, можно с весами, например по давности.
- **q(g|u)** — доли тем в рекомендованном списке, можно с весами позиций, как в nDCG.

В примере p = {замки 0.7, побережье 0.3}. Для топ-10 из одних замков q = {замки 1.0, побережье 0}.

**Miscalibration** — KL divergence: C\_KL(p, q) = Σ\_g p(g|u) · log( p(g|u) / q̃(g|u) ). Если q = 0 для темы с p > 0, KL уходит в бесконечность. Поэтому q сглаживают: q̃ = (1 − α)·q + α·p с малым α > 0. В экспериментах Steck использовал α = 0.01.

```csharp
// p — доли тем в истории, q — доли тем в списке; ключ — тема
static double Miscalibration(IReadOnlyDictionary<string, double> p, IReadOnlyDictionary<string, double> q)
{
    const double Alpha = 0.01;
    double kl = 0;
    foreach (var (topic, pg) in p)
    {
        if (pg == 0) continue; // слагаемое с p = 0 равно нулю
        // Без сглаживания «побережье» с q = 0 дало бы log(0.3 / 0) = бесконечность
        var qSmoothed = (1 - Alpha) * q.GetValueOrDefault(topic) + Alpha * pg;
        kl += pg * Math.Log(pg / qSmoothed);
    }
    return kl;
}
```

KL особенно чувствителен к малым темам. Тема с 2% в истории, показанная на 1%, даёт больший штраф, чем тема с 50%, показанная на 49%. Поэтому малая тема не пропадёт из списка без заметного штрафа.

**Целевая функция.** Список I из N туров выбирают так: I\* = argmax (1 − λ)·Σ s(i) − λ·C\_KL(p, q(I)). Здесь λ = 0 — чистая релевантность, наоборот по сравнению с λ в MMR. Steck сам называет это maximum marginal relevance. Точная оптимизация NP-hard, поэтому список набирают жадно, по одному туру. На каждом шаге добавляют тур, с которым целевая функция выросла сильнее всего. Жадный шаг совпадает с жадной оптимизацией суррогатной субмодулярной функции, и гарантия (1 − 1/e) относится к ней, а не к KL-цели.

**λ.** На MovieLens 20M малое λ сильно улучшает calibration почти без потери точности. Большое резко роняет точность: recall@10 0.209 при λ = 0 против 0.090 при λ = 0.99. Шкала λ зависит от шкал s(i) и C\_KL, поэтому эти числа не переносятся на другой рекомендатор (наше рассуждение, не из статьи). Steck предлагает повышать λ по ходу жадного прохода, чтобы верх списка остался близок к исходному рейтингу.

**Calibration против diversity.** Diversity уберёт 100% замков, но не гарантирует, что побережья станет около 30%. Calibration подстраивается под пропорции самого пользователя: кто сохранял только замки, получит замки. Обратное тоже верно: diversity может добавить тему, которой нет в истории, а calibration — нет. Для этого Steck подмешивает к p prior p0 с весом β.

## Determinantal Point Processes

MMR штрафует только за самого похожего соседа. Можно ли оценить разнообразие всего набора сразу?

**DPP** (determinantal point process) задаёт вероятность набора через матрицу L размером «кандидаты × кандидаты»: P(S) ∝ det(L\_S). L\_S — подматрица выбранных туров. Подходит любая положительно полуопределённая L: у матрицы, собранной вручную (пороговый cosine, бизнес-правила похожести), это свойство может нарушиться, и тогда det бывает отрицательным. Наглядно: det(L\_S) — квадрат объёма параллелепипеда, натянутого на векторы туров. Похожие туры смотрят почти в одну сторону, параллелепипед сплющен, объём мал.

L раскладывают на качество и похожесть: L\_ij = q\_i · S\_ij · q\_j. Здесь q\_i ≥ 0 — качество тура, S\_ij — похожесть нормированных признаков, S\_ii = 1. Для двух туров:

```text
L = | q1²          q1·q2·S12 |
    | q1·q2·S12    q2²       |
det(L) = q1²·q2² − (q1·q2·S12)² = q1²·q2²·(1 − S12²)

два замка:         q1 = q2 = 0.9, S12 = 0.9       ->  0.81·0.81·0.19 ≈ 0.12
замок + побережье: q1 = 0.9, q2 = 0.7, S12 = 0.1  ->  0.81·0.49·0.99 ≈ 0.39
```

Пара «релевантный и непохожий» выигрывает, хотя второй тур менее релевантен.

Жадный MAP устроен как MMR: на каждом шаге добавляют тур, с которым det(L\_S) растёт сильнее всего. Прирост равен q\_i², умноженному на долю вектора тура, которую не покрывают уже выбранные. MMR смотрит на одного ближайшего соседа, DPP — на весь выбранный набор сразу.

Самый вероятный набор (MAP) найти точно — NP-hard. Chen, Zhang, Zhou (NeurIPS 2018) ускорили жадный MAP: известные точные реализации стоили O(M⁴), их алгоритм хранит разложение Холецкого (Cholesky) и на каждом шаге досчитывает в нём одну строку и выбирает N из M кандидатов за O(N²·M). Баланс релевантности и разнообразия задаёт θ ∈ \[0, 1]: в ядре L′ качество r заменяется на exp(α·r), где α = θ / (2(1 − θ)). Для длинной ленты есть вариант со скользящим окном: разнообразие нужно только внутри окна w, стоимость O(w·N·M).

YouTube (Wilhelm et al., CIKM 2018) построил модель разнообразия на DPP и обслуживает её приближённым выводом. На живом трафике главной страницы YouTube re-ranking дал рост краткосрочного и долгосрочного engagement.

| | MMR | DPP |
|---|---|---|
| Что штрафует | максимальную похожесть на один выбранный тур | «объём» всего набора |
| Стоимость (k из n) | по нашей оценке ≈ k·n вызовов похожести | O(k²·n) жадным MAP |
| Настройка | λ | θ и ядро L |
| Объяснимость | «штраф за самый похожий тур» | определитель, объяснить пользователю труднее |

## Business Rules in the Final Stage

В блоке рекомендаций оказался распроданный тур, а после его удаления в блоке осталось семь карточек. Где ошиблись?

Финальная стадия учитывает дополнительные ограничения. Google называет среди задач re-ranking разнообразие, свежесть и fairness. Его примеры: отдельный классификатор click-bait, отмеченные им видео убирают; поправка score по возрасту видео (свежее выше) и по его длине.

Правила бывают трёх видов.

- **Жёсткие правила** обязаны выполняться: тур распродан, нет выездов в ближайшие 12 месяцев, тур уже забронирован, тур недоступен в регионе. Их применяют к кандидатам до diversity-шага. Это наши правила домена, не список Google.
- **Квоты** — «не больше 2 туров одной страны в топ-10». Квоту проверяют внутри жадного цикла как условие допустимости, а не после `Take(k)`.
- **Слоты.** Спонсорский или закреплённый тур ставят на фиксированную позицию последним шагом и помечают. Слот свежести дают новому туру без истории (см. Cold Start в хабе).

```csharp
// Фрагмент цикла Mmr: countByCountry — Dictionary<string, int>, MaxPerCountry = 2
var allowed = rest.Where(c => countByCountry.GetValueOrDefault(c.DestinationCountry) < MaxPerCountry);
var best = allowed.MaxBy(c => Lambda * c.ModelScore - (1 - Lambda) * maxSimToPicked[c]);
if (best is null) break; // MaxBy на пустом наборе вернул null: места заполнит backfill
countByCountry[best.DestinationCountry] = countByCountry.GetValueOrDefault(best.DestinationCountry) + 1;
```

Порядок шагов финальной стадии:

1. Жёсткие фильтры над кандидатами.
2. Дедупликация по canonical id (разобрана в хабе).
3. Diversity или calibration re-rank над пулом больше k, квоты — внутри того же цикла. Ziegler переранжировал top-50 в top-10 и подчёркивал, что вход должен быть заметно больше выхода.
4. Закреплённые и спонсорские слоты. Re-rank заранее набирает k минус число слотов, иначе слот вытеснит последний выбор.
5. Backfill популярными допустимыми турами, чтобы блок никогда не был короче 10.

## Pitfalls & Trade-offs

1. **Шкалы не совпадают.** Score в 0–12 и Jaccard в 0–1: λ = 0.7 ничего не меняет, MMR тихо возвращает обычный рейтинг. Нормализуйте score в каждом запросе и проверяйте, что ILD после MMR действительно выросла.
2. **Метрика меряет сама себя.** ILD с той же Sim2, которую оптимизирует MMR, почти всегда растёт. Похожесть для оценки может отличаться от той, что использует алгоритм. Выигрыш: дешёвый offline-сигнал. Цена: цифры могут подтверждать сами себя, поэтому рядом нужны coverage, novelty и точность.
3. **λ подобран только по nDCG.** Разнообразие может стоить точности, поэтому подбор по одной nDCG тянет λ к 1. У Ziegler diversification снизила precision и recall, но для item-based CF подняла удовлетворённость пользователей при факторе около 0.4; слишком сильная diversification вредила. Выбирайте точку на кривой «точность против разнообразия» и подтверждайте её online.
4. **Calibration на короткой истории.** Два сохранения — p = 50/50, и список скачет от сессии к сессии. Выигрыш calibration: малые интересы не пропадают. Цена: на шумной истории она калибрует шум. Требуйте минимум истории или смешивайте p с общим распределением тем (наше рассуждение, не из статьи).
5. **Слишком много квот.** «Не больше 2 на страну», «минимум 3 темы», «1 новый тур» конфликтуют, и жадный цикл не находит допустимого кандидата. Без порядка ослабления квот и backfill блок остаётся коротким.

## In Production

Типичная ошибка, не код проекта. Учебный проект MMR отложил: охват каталога на момент решения уже был 75 из 78 (см. хаб).

Симптом: после синхронизации «распродано» блок «Рекомендуем вам» у части пользователей показывает 6–7 карточек вместо 10. Одновременно падает ILD показанных списков. Причина: распроданные туры были выборами MMR, их убрали после re-rank, а замену никто не переранжировал.

```csharp
// ❌ BAD: MMR по всем 50, фильтр после — выпадают разнообразные выборы, блок короче 10
var shownBad = Mmr(top50, ForYouSize).Where(t => t.IsBookable).ToList();

// ✅ GOOD: жёсткие правила до MMR, квота внутри Mmr, добивка популярными в конце
var pool = top50.Where(t => t.IsBookable).ToList();        // + dedup по canonical id
var shown = Mmr(pool, ForYouSize);                         // квота MaxPerCountry — в цикле
shown.AddRange(popularTours.Where(t => t.IsBookable)       // те же жёсткие правила и dedup, что и для pool
    .ExceptBy(shown.Select(s => s.Id), t => t.Id)          // по Id: record сравнивает string[] по ссылке (.NET 6+)
    .Take(ForYouSize - shown.Count).ToList());             // квоту тут сознательно ослабили: блок не короче 10
```

Что смотреть на дашборде: долю блоков короче 10 и ILD показанных, а не посчитанных списков. Первая метрика ловит пропавшие слоты, вторая — потерю разнообразия после фильтров.

## Questions

> [!qard]- Как работает MMR, и как выбрать λ и функцию похожести?
> MMR жадно набирает список: следующий тур максимизирует λ·релевантность − (1−λ)·максимальную похожесть на уже выбранные. Sim1 — score модели, Sim2 — то, что пользователь воспримет как «то же самое» (страна, темы, embeddings); обе шкалы надо привести к \[0, 1], иначе λ ничего не значит.
> λ подбирают на dev по двум метрикам сразу, точности и ILD или coverage, и подтверждают online. Пределы: жадность и только парные штрафы.

> [!qard]- Чем calibration (Steck) отличается от diversity? Когда нужна именно она?
> Calibration добивается, чтобы доли тем в списке q совпадали с долями в истории p; штраф — KL(p‖q̃) со сглаживанием q̃ = (1 − α)q + αp. Diversity просто разводит туры и не гарантирует 30% побережья у пользователя с 30% интереса к нему.
> Calibration нужна, когда второстепенные интересы вытесняются основным. Цена: на короткой истории она калибрует шум, и тем вне истории она не добавит.

> [!qard]- Что такое DPP, и чем он лучше MMR?
> DPP задаёт вероятность набора через det(L\_S); определитель — квадрат объёма, натянутого на векторы туров, поэтому штрафуется избыточность всего набора, а не только ближайшая пара. С L\_ij = q\_i·S\_ij·q\_j он сам балансирует качество и похожесть.
> Точный MAP — NP-hard, жадный MAP с инкрементальным Cholesky стоит O(N²·M). YouTube сообщал о росте engagement на главной странице. Цена: сложнее настроить и объяснить.

> [!qard]- Как измерить novelty, serendipity и coverage, и почему одной ILD мало?
> Novelty — self-information: log2(u / k), где k — число пользователей с этим туром. Serendipity — доля полезных среди туров, которых нет у очевидного baseline. Coverage — доля каталога в показах, Gini — неравенство показов.
> ILD видит один список: все списки могут быть разнообразными и состоять из одних и тех же 30 туров. Novelty и serendipity без точности поощряют мусор.

> [!qard]- Где в пайплайне бизнес-правила, и в каком порядке идут шаги финальной стадии?
> Жёсткие фильтры → дедупликация → diversity или calibration re-rank над пулом больше k → квоты внутри жадного цикла → закреплённые слоты → backfill.
> Фильтр после re-rank выкидывает уже выбранные разнообразные туры и укорачивает блок. Квота после `Take(k)` тоже укорачивает его. Внутри цикла она просто пропускает недопустимых кандидатов.

## Related

- [[Recommender Systems]] — хаб: определения метрик, базовый MMR, cold start, canonical id.
- [[Recommendation Pipeline at Scale]] — candidate generation, scoring, serving.
- [[Collaborative Filtering]] — item-based и user-based CF.
- [[Reranking]] — relevance re-ranking одного запроса через cross-encoder или LLM.
- [[Hybrid Search]] — слияние списков и схлопывание почти-дубликатов в поиске.
- [[Embeddings and Vector Search]] — cosine similarity как Sim2.
- [[Retrieval Metrics]] — nDCG и другие метрики точности.
- [[LLM Evaluation]] — offline-оценка и golden sets.

## References

- Carbonell, Goldstein, 1998 — The Use of MMR, Diversity-Based Reranking for Reordering Documents and Producing Summaries: https://www.cs.cmu.edu/~jgc/publication/MMR\_DiversityBased\_Reranking\_SIGIR\_1998.pdf
- Ziegler, McNee, Konstan, Lausen, 2005 — Improving Recommendation Lists Through Topic Diversification (WWW 2005): https://archives.iw3c2.org/www2005/proceedings/docs/p22.pdf
- Shani, Gunawardana — Evaluating Recommendation Systems (Recommender Systems Handbook chapter): https://tzin.bgu.ac.il/~shanigu/Publications/EvaluationMetrics.17.pdf
- Zhou et al. — Solving the apparent diversity-accuracy dilemma of recommender systems (arXiv 0808.2670): https://arxiv.org/abs/0808.2670
- Ge, Delgado-Battenfeld, Jannach, 2010 — Beyond accuracy: evaluating recommender systems by coverage and serendipity (RecSys 2010): https://web-ainf.aau.at/pub/jannach/files/Conference\_RecSys2010.pdf
- Kaminskas, Bridge, 2016 — Diversity, Serendipity, Novelty, and Coverage: A Survey and Empirical Analysis (ACM TiiS): https://research.ucc.ie/en/publications/diversity-serendipity-novelty-and-coverage-a-survey-and-empirical/
- Adomavicius, Kwon, 2012 — Improving Aggregate Recommendation Diversity Using Ranking-Based Techniques (IEEE TKDE): https://experts.umn.edu/en/publications/improving-aggregate-recommendation-diversity-using-ranking-based-/
- Steck, 2018 — Calibrated Recommendations (RecSys 2018), DOI 10.1145/3240323.3240372: https://dl.acm.org/doi/10.1145/3240323.3240372
- Kulesza, Taskar, 2012 — Determinantal Point Processes for Machine Learning (arXiv 1207.6083): https://arxiv.org/abs/1207.6083
- Chen, Zhang, Zhou, 2018 — Fast Greedy MAP Inference for Determinantal Point Process to Improve Recommendation Diversity (NeurIPS 2018, arXiv 1709.05135): https://arxiv.org/abs/1709.05135
- Wilhelm et al., 2018 — Practical Diversified Recommendations on YouTube with Determinantal Point Processes (CIKM 2018), DOI 10.1145/3269206.3272018: https://dl.acm.org/doi/10.1145/3269206.3272018
- Singh, Joachims, 2018 — Fairness of Exposure in Rankings (arXiv 1802.07281): https://arxiv.org/abs/1802.07281
- Google for Developers — Recommendation Systems: types (re-ranking constraints): https://developers.google.com/machine-learning/recommendation/overview/types
- Google for Developers — Re-ranking: https://developers.google.com/machine-learning/recommendation/dnn/re-ranking
- LangChain — VectorStore.max\_marginal\_relevance\_search: https://reference.langchain.com/python/langchain\_core/vectorstores/base/VectorStore/max\_marginal\_relevance\_search
- Microsoft Learn — Enumerable.MaxBy: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.maxby
- Microsoft Learn — CollectionExtensions.GetValueOrDefault: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.collectionextensions.getvalueordefault
