---
publish: true
title: Recommender Systems
created: 2026-12-07
modified: 2026-12-14T16:31:36.468Z
published: 2026-12-14T16:31:36.468Z
tags:
  - recommender-systems
  - personalization
  - cold-start
summary: Content-based и collaborative filtering, сигналы и профиль пользователя, cold start, разбор желаний через LLM, разнообразие и MMR, ежемесячный дайджест и offline/online оценка рекомендаций.
status: done
order: 1
---

> [!summary]
> Рекомендательная система угадывает, что нужно пользователю, без запроса: по его истории и по свойствам товаров.
> Главные решения: из каких сигналов строить профиль, что показать новичку, как не выдать пять одинаковых товаров и как доказать, что новая версия лучше.
> Начинают с простого content-based профиля, честно сравнивают его с baseline «популярное» и держат LLM на языке, а не на ранжировании.

## Recommendation Approaches

Чем рекомендации отличаются от поиска, и какие подходы к ним бывают?

Поиск отвечает на набранный запрос. Рекомендатель (recommender) запроса не получает: он угадывает интерес по тому, что знает о пользователе и о товарах.

| Подход | На чём строится | Сильная сторона | Слабость |
|---|---|---|---|
| Content-based | похожесть товаров на то, что пользователь уже любит | не нужны данные о других людях, находит нишевые товары | признаки задают вручную; не выходит за текущие интересы |
| Collaborative filtering (CF) | поведение похожих людей | знание домена не нужно; открывает новые интересы | не умеет новые товары (cold start) |
| Hybrid | оба подхода | зависит от комбинации | два источника данных и две модели |

Как устроены CF и matrix factorization — в [[Collaborative Filtering]].

Любой рекомендатель сравнивают с двумя baseline: random и popular. Popular неожиданно силён. У Hu, Koren и Volinsky на телепередачах зрители концентрируются на немногих шоу. Но popular всем показывает одно и то же.

Большие системы рекомендуют в три стадии: candidate generation сужает каталог до кандидатов, scoring ранжирует их, re-ranking учитывает разнообразие, свежесть и fairness ([[Recommendation Pipeline]]).

Сквозной пример — учебный проект: каталог экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector), 78 туров и 140 синтетических пользователей. Абсолютные цифры не переносятся на живых людей; сравнивать можно только методы между собой. CF проект отверг: ему нужно реальное поведение многих людей. Всё ниже — content-based.

## User Profile and Feedback Signals

Пользователь посмотрел тур, но не сохранил его. Это сигнал интереса или шум?

- **Explicit feedback** — прямая оценка: звёзды, лайк, «сохранить». Качественный, но редкий.
- **Implicit feedback** — поведение: просмотры, покупки, поиски. Его много, но мнение он отражает косвенно.

Implicit feedback шумный: покупка может оказаться подарком. И в нём нет негативного сигнала: «не кликнул» не значит «не понравилось» — человек мог просто не знать о товаре.

Content-based профиль собирается просто. Профиль — взвешенная сумма тем туров, с которыми пользователь взаимодействовал. Оценка кандидата — сумма весов профиля по его темам. Уже просмотренные туры из кандидатов исключают.

```csharp
// interactions — список (Tour Tour, bool IsSaved) одного пользователя
const double viewSignalWeight = 0.0; // подобран на dev: просмотры здесь шум
var profile = new Dictionary<string, double>();
foreach (var (tour, isSaved) in interactions)
    foreach (var topic in tour.Topics)
        profile[topic] = profile.GetValueOrDefault(topic) + (isSaved ? 1.0 : viewSignalWeight);

double Score(Tour candidate) => candidate.Topics.Sum(t => profile.GetValueOrDefault(t));
```

Вес сигнала подбирают на данных, а не на глаз. В проекте просмотры с весом 1.0 уронили hit-rate@10 (доля пользователей, чей спрятанный тур попал в топ-10) с 0.623 до 0.492: генератор синтетики подмешивает случайные просмотры. На реальных данных вес подбирают заново.

Проект пробовал и профиль по смыслу: центр векторов туров пользователя. Он проиграл профилю по темам: векторы текста кодируют скорее географию, чем вкус. Профиль по темам вдобавок объясним: «вам нравятся замки и побережье».

## Cold Start

Что показывать пользователю, о котором вы ещё ничего не знаете?

`Cold start` — у системы нет истории взаимодействий. Бывает двух видов:

- **New user**: истории нет, профиль пустой.
- **New item**: тур только что добавили, с ним никто не взаимодействовал.

CF не справляется с новым товаром. Content-based справляется: атрибуты товара есть с первого дня. Но ему нужна хоть какая-то история пользователя.

Новому пользователю помогают популярное, вопросы при онбординге, контекст (страна, сезон, страница входа) и желание свободным текстом. Новому товару — его атрибуты или embedding, а для CF — projection in WALS ([[Collaborative Filtering]]) или немного показов, чтобы собрать сигналы.

Цепочка запасных вариантов: сохранённые туры → желания → популярное. Блок никогда не пустой: не хватает персональных туров — добиваем популярными.

```csharp
// Каждый шаг — запасной вариант для предыдущего
List<Tour> result =
    user.Bookmarks.Count > 0 ? await ByProfileAsync(user, ct)
    : user.Wishes.Count > 0 ? await ByWishesAsync(user, ct)
    : new List<Tour>();
// Пустой блок рекомендаций хуже популярного: добиваем популярными
var popular = await PopularAsync(user, ct);
result.AddRange(popular.Except(result).Take(PageSize - result.Count).ToList());
```

В проекте профиль только по желаниям по hit-rate оказался в пределах шума от popular, а по nDCG@10 заметно лучше. Желания там сгенерированы из тех же скрытых вкусов, что и проверочные туры, поэтому у живых людей связь будет слабее.

## Intent Parsing into Preferences

Пользователь пишет «хочу увидеть северное сияние». В каталоге нет такого слова. Как сделать из этого рекомендации?

LLM делает то, что умеет только она: превращает свободный текст в структурированные предпочтения — страны, темы из фиксированного словаря, сезон, темп. Проверку, scoring и ранжирование делает код. В отличие от [[Query Understanding]], где разовый запрос становится жёсткими фильтрами, здесь долгоживущее желание становится мягкими весами в профиле.

Порядок разбора:

1. Модель возвращает структурированный ответ при temperature 0.
2. Код проверяет: темы только из словаря каталога, у места есть страна.
3. Проверка не прошла — один повтор с текстом ошибки.
4. Страны нет в каталоге — честный статус «туров в Перу нет» и близкие по идее туры.
5. Разбор не удался — подбор по тексту желания с предупреждением.

```csharp
public sealed record WishPreferences(string[] Countries, string[] Topics, string? Season);

var response = await chatClient.GetResponseAsync<WishPreferences>(
    [new ChatMessage(ChatRole.System, WishSystemPrompt), new ChatMessage(ChatRole.User, wishText)],
    new ChatOptions { Temperature = 0 }, cancellationToken: ct);
if (!response.TryGetResult(out var parsed))
    return null; // не разобралось: повтор с ошибкой, потом поиск по тексту

// Ответ модели — недоверенные данные; в профиль попадает только то, что есть в словаре каталога
return parsed with { Topics = parsed.Topics.Where(catalog.Topics.Contains).ToArray() };
```

Почему не попросить LLM «порекомендуй туры по профилю»? Это дорого на каждого пользователя, и выбор модели нельзя проверить кодом. LLM — для языка, код — для ранжирования.

В проекте желания в профиле подняли hit-rate@10 с 0.623 до 0.787. Текст желания — недоверенные данные, через него возможна prompt injection ([[LLM Security]]).

## Diversity and MMR

Почему в топ-10 рекомендаций пять почти одинаковых туров по Италии?

Ранжирование только по релевантности ставит рядом почти одинаковые товары. Пять пакетов в одно место, которые отличаются только отелем, полезны меньше, чем пять разных мест.

Есть и проблема уровня системы. Популярное модели предсказывать проще, и показы сосредотачиваются на нескольких товарах. В проекте popular показал всего 33 тура из 78. Пользователь кликает только то, что ему показали, и профиль замыкается на себе — filter bubble (термин Eli Pariser).

Метрики beyond accuracy:

- **Diversity** — насколько товары одного списка непохожи.
- **Novelty** — товары, о которых пользователь не знал.
- **Serendipity** — удачные и неожиданные рекомендации.
- **Catalog coverage** — доля каталога, попавшая в рекомендации.

**MMR** (Maximal Marginal Relevance, Carbonell и Goldstein, 1998) набирает список жадно, по одному элементу. Следующим берётся кандидат с лучшим балансом: высокая релевантность к профилю минус сходство с уже выбранными. Параметр λ задаёт баланс: λ = 1 — обычное ранжирование, λ = 0 — максимальное разнообразие.

```csharp
// Similarity(a, b) — например, доля общих тем двух туров
const double Lambda = 0.7; // 1.0 = чистая релевантность
var picked = new List<ScoredTour>();
var rest = candidates.ToList();
// Релевантность приводим к [0, 1], как и Similarity: иначе λ сравнивает несравнимые шкалы
double maxRel = rest.Count > 0 ? rest.Max(c => c.Relevance) : 0;
double Rel(ScoredTour c) => maxRel > 0 ? c.Relevance / maxRel : 0;
while (picked.Count < k && rest.Count > 0)
{
    var best = rest.MaxBy(c => Lambda * Rel(c)
        - (1 - Lambda) * (picked.Count == 0 ? 0 : picked.Max(p => Similarity(c, p))))!;
    picked.Add(best);
    rest.Remove(best);
}
```

Точные дубликаты — не задача diversity: варианты одного тура убирают дедупликацией до MMR. Подробнее — в [[Diversity]].

## Periodic Digest

Как раз в месяц прислать каждому «что изменилось для вас», не повторяясь и не выдумывая цены?

Дайджест — batch job по расписанию. В .NET его запускают в `BackgroundService` с циклом на `PeriodicTimer`. Hosted service стартует в каждой реплике, поэтому job должен выполнять один инстанс: распределённая блокировка или внешний планировщик (Hangfire, Quartz.NET). Иначе каждая реплика отправит свой дайджест.

Шаги прогона:

1. **Найти изменения** — diff двух snapshot-ов каталога (или CDC) в события: новый тур, снижение цены, новый выезд.
2. **Сопоставить с пользователем** по приоритету: сохранённый тур важнее страны из желания.
3. **Убрать повторы и ограничить** число пунктов.
4. **Написать текст** и отправить.

Повторы между месяцами убирает история `(userId, eventKey)`. Тот же ключ делает повтор после сбоя идемпотентным ([[Idempotency]]). Ключи и постановку письма в очередь пишут одной транзакцией.

```csharp
// ❌ BAD: каждый прогон отправляет всё из diff — повтор после сбоя шлёт письмо дважды
await digestStore.EnqueueAsync(user, BuildItems(user, events), ct);

// ✅ GOOD: sentKeys — история отправок
var newItems = BuildItems(user, events)
    .Where(i => !sentKeys.Contains((user.Id, i.EventKey)))
    .Take(DigestItemLimit)
    .ToList();
await digestStore.EnqueueAsync(user, newItems, ct); // письмо и ключи — одной транзакцией
```

Текст пишет LLM, но факты задаёт код. Модель пишет строку на пункт, код проверяет: названия, числа, месяцы и страны — только из пунктов. При провале — шаблон без LLM ([[RAG]]).

## Offline and Online Evaluation

Как доказать, что новый рекомендатель лучше старого, ещё до выкатки?

Offline-оценка: часть взаимодействий прячут и смотрят, вернёт ли их рекомендатель. Вариант leave-one-out прячет последнее взаимодействие. **Hit-rate@k** — доля пользователей, у которых спрятанный товар попал в топ-k. nDCG и recall — в [[LLM Evaluation]].

Правила:

1. Параметры подбирают на dev-пользователях, итог считают на других.
2. Есть timestamps — делят по времени. Случайный split даёт модели будущее (data leakage).
3. Сравнивают с random и popular, рядом показывают coverage.
4. Знают порог шума: на 61 пользователе один человек — это ≈0.016.

Offline меряет, угадан ли прошлый выбор. Изменение поведения покажет только online: A/B test на доле трафика с бизнес-метриками (CTR, бронирования, отписки).

| | Offline | Online (A/B test) |
|---|---|---|
| Что меряет | возвращает ли уже выбранное | меняет ли поведение |
| Цена | дёшево | трафик, время, инфраструктура |
| Риск | пользователи ничего не видят | слабый вариант видят люди |
| Когда | первым | последним |

## Pitfalls & Trade-offs

1. **Popular «выигрывает» по точности.** В проекте он почти догнал профиль по hit-rate, но показал всем одни и те же 33 тура. Выигрыш: простой код и помощь новому пользователю. Цена: нет персонализации.
2. **Каждый implicit-сигнал как интерес.** Просмотры с весом 1.0 уронили hit-rate. Вес подбирают на dev.
3. **Утечка в offline-оценке.** Спрятанный товар — вариант уже просмотренного, или split перемешал прошлое и будущее. Метрика засчитывает ложные «находки».
4. **LLM ранжирует сама.** Выигрыш: гибкость. Цена: вызов на каждого пользователя и выбор, который нельзя проверить кодом.
5. **Дайджест без истории.** Одно и то же снижение цены приходит два месяца подряд, повтор после сбоя шлёт письмо дважды.
6. **Вера в offline-прирост.** Offline дёшев и безопасен, но изменение поведения покажет только online.

## In Production

Варианты одного тура. У 11 туров каталога по две страницы с общим canonical id. Симптом в продукте: пользователь сохранил одну страницу, а в «рекомендуем вам» получил вторую. Симптом в оценке: 21% спрятанных туров оказались вариантами уже просмотренных, и offline засчитывал такие «находки». Сильнее всего это завышало векторный профиль.

```csharp
// ❌ BAD: сравниваем страницы — вторая страница сохранённого тура остаётся кандидатом
var unseenPages = candidates.Where(t => !viewedIds.Contains(t.Id));

// ✅ GOOD: сравниваем туры — все страницы одного тура считаются виденными
var viewedGroups = viewedTours.Select(t => t.CanonicalId).ToHashSet();
var unseenTours = candidates.Where(t => !viewedGroups.Contains(t.CanonicalId));
```

Исправление одно для продукта и для оценки. Цифры пересчитали: вывод «профиль по темам лучший» устоял, а разрыв по hit-rate между профилем по темам и popular ушёл в пределы шума. Позже то же правило убрало двойные пункты в дайджесте.

## Questions

> [!qard]- Чем content-based отличается от collaborative filtering, и что выбрать для нового продукта с маленьким каталогом?
> Content-based рекомендует товары, похожие на любимые: данные о других не нужны, новый товар не проблема, но интересы не расширяются. CF рекомендует то, что нравится похожим людям: открывает новые интересы, но не умеет новые товары и требует поведения многих пользователей.
> Для маленького каталога — content-based профиль, сравнённый с popular; CF — когда накопится реальное поведение.

> [!qard]- Что такое cold start, и как его решать для нового пользователя и нового товара?
> Нет истории взаимодействий: у нового пользователя пустой профиль, с новым товаром никто не взаимодействовал. Пользователю — популярное, онбординг, контекст, желание текстом; товару — атрибуты или embedding, немного показов.
> Рекомендации строят цепочкой запасных вариантов, блок никогда не пустой. Популярное спасает нового пользователя, но не новый товар.

> [!qard]- Чем implicit feedback отличается от explicit, и почему «не кликнул» не значит «не понравилось»?
> Explicit — прямая оценка: качественная, но редкая. Implicit — поведение: его много, но оно шумное и без негатива, ведь человек мог не знать о товаре.
> Поэтому вес каждого сигнала подбирают на dev, а не ставят 1.0 всему подряд.

> [!qard]- Как бороться с filter bubble и однообразной выдачей? Как работает MMR?
> Сначала дедупликация точных копий, потом re-ranking на разнообразие и метрики coverage, novelty, diversity рядом с точностью. MMR жадно берёт следующим кандидата с лучшим балансом релевантности и непохожести на уже выбранные; λ = 1 — обычное ранжирование, λ = 0 — максимум разнообразия.
> Разнообразие стоит точности, поэтому λ подбирают по метрикам.

> [!qard]- Как оценить рекомендательную систему offline и online, и почему offline недостаточно?
> Offline: прячем часть взаимодействий, считаем hit-rate@k и nDCG на test-пользователях, параметры — на dev, сравниваем с random и popular, при timestamps делим по времени.
> Но offline меряет угаданный прошлый выбор, а не изменение поведения. Это покажет только A/B test с бизнес-метриками, его запускают последним.

> [!qard]- Как спроектировать ежемесячный персональный дайджест?
> Batch job: diff snapshot-ов каталога или CDC в события, сопоставление с пользователем по приоритету, лимит пунктов, текст, отправка. История `(userId, eventKey)` убирает повторы и делает повтор после сбоя идемпотентным; ключи пишутся одной транзакцией с письмом.
> LLM только формулирует строки по фактам от кода; код проверяет числа и названия и при провале переходит на шаблон.

## Related

- [[Collaborative Filtering]] — user-item matrix, matrix factorization (ALS / WALS), confidence для implicit feedback.
- [[Recommendation Pipeline]] — candidate generation, scoring, re-ranking, two-tower models, ANN.
- [[Diversity]] — MMR подробно, calibration, метрики novelty и serendipity.
- [[Vector Search]] — embeddings, cosine similarity, pgvector.
- [[Hybrid Search]] — RRF и слияние списков.
- [[Query Understanding]] — разбор поискового запроса в фильтры.
- [[Prompt Engineering]] — JSON schema, валидация и retry.
- [[RAG]] — проверки текста по фактам.
- [[LLM Evaluation]] — nDCG, MRR, recall, golden sets.
- [[LLM Security]] — prompt injection через пользовательский текст.
- [[LLM Fundamentals]] — temperature и лимит вывода.
- [[Idempotency]] — безопасный повтор операций.

## References

- Google for Developers — Recommendation Systems: candidate generation overview: https://developers.google.com/machine-learning/recommendation/overview/candidate-generation
- Google for Developers — Recommendation Systems: types (candidate generation, scoring, re-ranking): https://developers.google.com/machine-learning/recommendation/overview/types
- Google for Developers — Content-based filtering: advantages and disadvantages: https://developers.google.com/machine-learning/recommendation/content-based/summary
- Google for Developers — Collaborative filtering: advantages and disadvantages: https://developers.google.com/machine-learning/recommendation/collaborative/summary
- Hu, Koren, Volinsky, 2008 — Collaborative Filtering for Implicit Feedback Datasets: http://yifanhu.net/PUB/cf.pdf
- Shani, Gunawardana — Evaluating Recommendation Systems (Recommender Systems Handbook chapter): https://tzin.bgu.ac.il/~shanigu/Publications/EvaluationMetrics.17.pdf
- Carbonell, Goldstein, 1998 — The Use of MMR, Diversity-Based Reranking for Reordering Documents and Producing Summaries: https://www.cs.cmu.edu/~jgc/publication/MMR\_DiversityBased\_Reranking\_SIGIR\_1998.pdf
- Pariser, 2011 — The Filter Bubble (Penguin): https://www.penguinrandomhouse.com/books/309214/the-filter-bubble-by-eli-pariser/
- Ji et al. — A Critical Study on Data Leakage in Recommender System Offline Evaluation: https://arxiv.org/abs/2010.11060
- Microsoft Learn — ChatClientStructuredOutputExtensions.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatclientstructuredoutputextensions.getresponseasync
- Microsoft Learn — ChatResponse<T>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1
- Microsoft Learn — Worker services in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/workers
- Microsoft Learn — PeriodicTimer: https://learn.microsoft.com/en-us/dotnet/api/system.threading.periodictimer
- Debezium — Tutorial: https://debezium.io/documentation/reference/stable/kc-tutorial.html
