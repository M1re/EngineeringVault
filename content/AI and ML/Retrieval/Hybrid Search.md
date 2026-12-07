---
publish: true
title: Hybrid Search
created: 2026-12-07
modified: 2026-12-07T14:44:31.549Z
published: 2026-12-07T14:44:31.549Z
tags:
  - hybrid-search
  - full-text-search
  - information-retrieval
  - postgresql
summary: Hybrid search запускает keyword и vector search вместе и сливает их списки через RRF. Как устроен full-text в PostgreSQL, почему нельзя складывать scores, где применять фильтры и что показать при пустой выдаче.
status: done
---

> [!summary]
> Hybrid search запускает два поиска, по словам (full-text) и по смыслу (vector), и сливает два ранжированных списка в один, обычно через Reciprocal Rank Fusion.
> Каждый поиск ловит свои запросы, поэтому гибрид страхует от провала одного из них. Главный рычаг качества — жёсткие фильтры, применённые к обоим спискам до слияния.
> Senior должен уметь слить списки без сравнения несравнимых scores, не потерять результаты из-за фильтра после ANN-индекса и не показывать пустой экран.

## Keyword vs Semantic Search

Пользователь ищет тур по точному названию или коду, а векторный поиск отдаёт «похожие» туры без нужного. Почему?

Есть два вида retrieval. `Lexical` (keyword) search сравнивает слова запроса со словами документа. `Semantic` (vector) search сравнивает embeddings — векторы, которые кодируют смысл текста (подробно в [[Embeddings and Vector Search]]).

Вектор проигрывает на точных токенах: имена собственные, коды вроде `IT-2041`, артикулы, редкие слова, числа. Embedding передаёт смысл, а у кода нет смысла, только точная строка. Keyword-индекс находит её буквально.

Слова проигрывают на перефразировании. «Easy walking» и «low activity» описывают одну потребность, но общих слов у них нет. Vector search их сближает.

`Hybrid search` запускает оба поиска, применяет одни и те же фильтры к обоим спискам и сливает их в один (fusion). Затем верх списка можно переставить более точной моделью ([[Reranking]]).

```mermaid
flowchart LR
    Q[Запрос] --> F[Жёсткие фильтры] --> T["Full-text list"] & V["Vector list"]
    T & V --> R[RRF fusion] --> D[Dedup] --> N[top-N] --> RR["Reranking (опционально)"]
```

Running example — учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Eval на 40 запросах, метрика nDCG@10: насколько высоко нужные туры стоят в первой десятке, от 0 до 1 (определение в [[LLM Evaluation]]). Без фильтров: слова 0.451, вектор 0.573, hybrid 0.589. С идеальными фильтрами из эталона (верхняя граница): 0.733, 0.678 и 0.766.

По типам запросов победители разные:

| Тип запроса | Кто выигрывает | Почему |
|---|---|---|
| «Страна + тема» | вектор: 0.894 против 0.477 у слов | общие слова вроде «tour» совпадают почти везде |
| Только тема | слова: 0.628 против 0.474 у вектора | темы лежат в тексте тура как теги |

Вывод senior'а: выигрыш гибрида над лучшим одиночным методом маленький, +0.016 без фильтров и +0.033 с ними. На 40 запросах это граница шума. Фильтры дали +0.18. Hybrid — страховка по разным типам запросов, а не скачок качества.

## Full-Text Search in PostgreSQL

Зачем Elasticsearch, если в PostgreSQL уже есть full-text search, и как он устроен?

Три термина. `tsvector` — документ как отсортированный список нормализованных слов (lexemes), к которым можно приписать позиции. `tsquery` — запрос: lexemes, соединённые `&` (AND), `|` (OR), `!` (NOT) и `<->` (фраза). Оператор `@@` отвечает на вопрос «подходит ли этот tsvector под этот tsquery».

Как текст превращается в lexemes, решает text search configuration: parser режет текст на токены, dictionaries превращают токены в lexemes. Snowball-словарь сводит формы слова к основе («tours» → «tour»). Встроенный словарь `simple` только переводит в нижний регистр, без стемминга и без stop words.

Для русского каталога нужна конфигурация `'russian'`. Она стеммит кириллицу Snowball-стеммером, а ASCII-слова — английским. С чужой конфигурацией стемминг будет не тот: проверяйте `to_tsvector` / `ts_debug` на своих данных. Без явного аргумента функции берут `default_text_search_config`.

Веса `A`–`D` задаёт `setweight`: слово из заголовка важнее слова из описания. В учебном проекте A — название; B — подзаголовок, страны, города, темы; C — описание; D — дни маршрута.

Индекс для full-text — GIN, это рекомендованный тип; GiST lossy: может вернуть ложные совпадения, их перепроверяют по строке. Официальный рецепт: stored generated column (PostgreSQL 12+) с tsvector и GIN по ней. Конфигурацию в выражении пишут явно, потому что generated column и индекс допускают только immutable-функции. `to_tsvector` с явным `regconfig` — IMMUTABLE, без него — STABLE: результат зависит от настройки сессии.

```sql
-- каталог на английском; конфигурация указана явно, иначе выражение не immutable
ALTER TABLE tours ADD COLUMN search_vector tsvector
    GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(description, '')), 'C')
    ) STORED;

CREATE INDEX tours_search_idx ON tours USING GIN (search_vector);
```

Запрос строят из пользовательского текста. `plainto_tsquery` ставит `&` между всеми словами. На длинном запросе на естественном языке AND почти всегда ничего не находит, поэтому учебный проект соединяет слова через OR. `websearch_to_tsquery` (PostgreSQL 11+) понимает синтаксис поисковиков: `"фраза в кавычках"`, `or`, `-слово`; он подходит для строки поиска, где пользователь сам пишет операторы.

```sql
SELECT id, title, ts_rank_cd(search_vector, query) AS rank
FROM tours, websearch_to_tsquery('english', $1) AS query  -- слова без or идут через AND
WHERE search_vector @@ query      -- совпадение ищется по GIN
ORDER BY rank DESC                -- без ORDER BY совпадения идут в произвольном порядке
LIMIT 50;
```

## Ranking: ts\_rank vs BM25

Чем ранжирование в PostgreSQL отличается от BM25 в Elasticsearch, и важно ли это для гибрида?

`ts_rank` считает, как часто в документе встречаются слова запроса. `ts_rank_cd` (cover density) ещё учитывает, насколько близко эти слова стоят друг к другу. Веса по умолчанию `{0.1, 0.2, 0.4, 1.0}` для D, C, B, A.

Обе функции смотрят на один документ. Глобальной статистики по корпусу у них нет. Значит, нет и IDF — веса, который поднимает редкое слово над частым.

`BM25` — стандартная формула ранжирования в поисковых движках. Вклад слова растёт с его частотой, но упирается в потолок (saturation). Редкое слово весит больше частого (IDF). Длинные документы нормализуются по длине, параметр `b`. BM25 — similarity по умолчанию в Elasticsearch, с `k1` = 1.2 и `b` = 0.75; в Azure AI Search full-text score тоже BM25. Формула — в [[BM25]].

Практическое следствие: в `ts_rank` частое «tour» весит столько же, сколько редкое «archaeology». В учебном проекте слова тянули гибрид вниз на запросах «страна + тема», потому что «tour» совпадает почти везде.

| | ts\_rank | ts\_rank\_cd | BM25 |
|---|---|---|---|
| Частота слова | да | да | да, с потолком |
| IDF (редкость по корпусу) | нет | нет | да |
| Близость слов | нет | да | нет |
| Где | PostgreSQL | PostgreSQL | Elasticsearch, Azure AI Search, расширения PostgreSQL |

Если качество ранжирования слов важно, есть три пути. Первый — настроить stop words и OR-запрос. Второй — BM25-расширение для PostgreSQL: ParadeDB `pg_search`, VectorChord-bm25, Timescale `pg_textsearch`. Третий — отдельный поисковый движок. Расширение оставляет одну базу. Движок даёт зрелое ранжирование, но это вторая система, которую надо синхронизировать с базой.

## Reciprocal Rank Fusion

Как слить два списка, если у full-text score от 0 до чего угодно, а у cosine similarity своя шкала?

Scores разных retriever'ов живут на разных шкалах. В Azure AI Search у BM25 нет верхней границы, а у vector score с cosine диапазон 0.333–1.00. В OpenSearch `match` score «can be any positive number», а `knn` score «typically between 0.0 and 1.0», и в их примере `match` подавляет vector.

Нормализация scores — отдельный подход. При min-max лучший документ каждого запроса получает 1.0. Значит, шкала зависит от разброса scores в конкретном запросе: даже слабый лучший результат становится единицей. Методы нормализации — в [[Rank Fusion]].

`Reciprocal Rank Fusion` (RRF) берёт только ранги и не смотрит на scores. Формула из статьи Cormack, Clarke, Büttcher (SIGIR 2009): `score(d) = Σ 1 / (k + rank_i(d))` по всем спискам, где есть документ d. Ранги идут с единицы: каждый список — перестановка на `1..|D|`.

`k = 60` авторы зафиксировали на пилоте. Выбор оказался некритичным: MAP почти не менялся между k = 10 и k = 100. k гасит разницу между первым и вторым местом, чтобы одна система-выброс не решала всё.

Пример с k = 60. Документ на первом месте только в одном списке: 1/61 ≈ 0.0164. Документ на пятом месте в обоих списках: 2/65 ≈ 0.0308. Согласие двух списков побеждает одно первое место.

Документ, которого нет в списке, получает от этого списка 0. Поэтому глубина каждого списка важна: учебный проект сливает два полных списка по 78 записей. При равных score порядок решает id, тогда один запрос всегда даёт один порядок — это нужно тестам, кэшу и eval.

```csharp
public static class ReciprocalRankFusion
{
    // ❌ BAD: var score = 0.5 * cosine + 0.5 * tsRank;
    //    ts_rank 0.06 против cosine 0.82: слова почти не влияют на порядок
    // ✅ GOOD: RRF, в счёт идут только позиции
    public static List<int> Fuse(params IReadOnlyList<int>[] rankedLists)
    {
        const int K = 60;
        var fused = new Dictionary<int, double>();
        foreach (var list in rankedLists)
            foreach (var (id, rank) in list.Select((id, index) => (id, index + 1))) // ранги с единицы
                fused[id] = fused.GetValueOrDefault(id) + 1.0 / (K + rank);

        return fused.OrderByDescending(x => x.Value)
                    .ThenBy(x => x.Key) // при равенстве — по id, порядок детерминирован
                    .Select(x => x.Key)
                    .ToList();
    }
}
```

RRF встроен в движки. В Elasticsearch есть retriever `rrf`: `rank_constant` по умолчанию 60, `rank_window_size` задаёт глубину каждого списка. Azure AI Search применяет RRF, когда параллельно идут два и больше запросов, например в hybrid query. Для k он рекомендует небольшое значение, например 60. Weighted RRF и слияние больше двух списков — в [[Rank Fusion]].

## Hard Filters: Pre- vs Post-Filtering

Почему при фильтре по стране векторный поиск вернул 2 тура вместо 10, хотя подходящих туров 30?

Жёсткий фильтр (hard filter) — условие, которому результат обязан соответствовать: страна, бюджет, месяц, исключённые темы. Мягкое предпочтение лишь меняет порядок. Откуда фильтры берутся из свободного текста — в [[Query Understanding]].

Есть два порядка действий. `Pre-filtering`: сначала сузить кандидатов фильтром, потом ранжировать внутри. `Post-filtering`: взять top-N по сходству, потом выбросить неподходящие. Post-filtering может вернуть меньше N или ничего.

В pgvector с приближённым (ANN, approximate nearest neighbor) индексом вроде HNSW фильтр применяется после сканирования индекса. Размер списка кандидатов HNSW задаёт `hnsw.ef_search`, по умолчанию 40. Если условию отвечает 10% строк, в среднем останется 4 строки.

README pgvector советует начать с индекса на колонке фильтра (B-tree по умолчанию): это быстрый точный поиск ближайших, и он хорош, когда условию отвечает малая доля строк. Для нескольких колонок — multicolumn index, для нескольких отдельных значений — partial index, для многих значений — partitioning.

Ещё один путь — iterative index scans (pgvector 0.8.0+). Индекс дочитывается, пока не наберётся нужное число строк или не упрётся в `hnsw.max_scan_tuples`, по умолчанию 20,000 (лимит приблизительный). Итеративный скан нужно включить. Режим `strict_order` держит точный порядок по расстоянию. `relaxed_order` может слегка нарушить порядок, зато лучше recall; при `relaxed_order` точный порядок восстанавливают через materialized CTE.

```sql
-- ❌ BAD: top-10 по индексу, фильтр потом в C#
--    .Where(t => t.Country == "Japan") оставляет 2 тура
SELECT id, country FROM tours ORDER BY embedding <=> $1 LIMIT 10;

-- ✅ GOOD: фильтр внутри запроса, индекс дочитывается до 10 строк (pgvector 0.8.0+)
SET hnsw.iterative_scan = relaxed_order;
SELECT id FROM tours WHERE country = 'Japan' ORDER BY embedding <=> $1 LIMIT 10;
```

В гибриде одни и те же фильтры идут в **оба** списка до слияния. Иначе full-text список принесёт в fusion туры не в той стране. В учебном проекте один набор фильтров даёт множество разрешённых id, и оба поиска работают только внутри него.

## Zero Results

«Тур по Японии до \$2000» — подходящих туров нет. Что показать пользователю вместо пустого экрана?

Пустая выдача бывает двух видов. Честное «нет»: места нет в каталоге, это надо сказать прямо и ничего не придумывать. Пересечение условий: каждое условие нормальное, но вместе они исключают всё. Со стороны слов ноль даёт AND-запрос на много слов, со стороны фильтров — комбинации бюджета, длительности и месяца.

Ответ — ослабить ровно одно условие. Для каждого активного условия (бюджет, длительность, месяц, активность, исключённые темы) посчитать, сколько туров найдётся без него, и предложить вариант с наибольшим числом. Место (страна, континент) не ослабляется никогда. По одному условию за раз, иначе подсказка непонятна. Подсказка конкретная: «Japan under $2,000» → без бюджета 1 тур, от $3899.

Цифры учебного проекта на 74 запросах: 13 пустых выдач при известной стране, подсказка нашлась для 12. Промах — конфликт двух условий сразу («Italy на неделю до \$600»): снять только бюджет или только длительность недостаточно.

Ноль может быть правильным ответом, и его надо мерить. Слова без фильтров «нет» сказать не умеют: «tour» совпадает всегда. Cosine тоже не помогает: у запросов-ловушек лучший cosine 0.52, у обычных 0.53. «Нет ответа» ловят проверкой условий, а не порогом.

## Deduplication

Почему в топ-10 три раза один и тот же тур?

Дубли приходят из трёх мест. **Варианты товара**: один тур продаётся несколькими страницами, в учебном проекте 78 записей каталога — это 67 уникальных туров. **Chunks**: документ разбит на куски, и каждый кусок отдельно попадает в vector list. **Оба списка**: один тур найден словами и вектором, но RRF уже складывает его по id в одну строку.

Точные дубли схлопывают по ключу (`TourGroupId`, id документа) и оставляют лучший по рангу вариант. Почти-дубли (разные id, почти одинаковый текст) ловят хэшем нормализованного текста или порогом cosine между embeddings результатов. Вариант про разнообразие — MMR (Carbonell & Goldstein, 1998): он балансирует релевантность и новизну.

Порядок шагов важен. Chunks схлопывают в документ **до** fusion, иначе один документ голосует в RRF несколько раз. Варианты схлопывают **до** `Take(N)`, иначе на странице меньше N карточек.

`DistinctBy` (.NET 6+) удаляет дубли по ключу, но документация называет результат «unordered sequence» и порядок не обещает. Поэтому лучший по рангу вариант выбирают явно.

```csharp
public sealed record RankedTour(int TourId, int TourGroupId, int Rank, string Title);

public static class TourDedup
{
    // ❌ BAD: сначала обрезали, потом убрали варианты — на странице 7 карточек вместо 10
    public static List<RankedTour> Bad(IEnumerable<RankedTour> ranked) =>
        ranked.Take(10).DistinctBy(t => t.TourGroupId).ToList();

    // ✅ GOOD: лучший вариант каждого тура, потом порядок по рангу, потом обрезка
    public static List<RankedTour> Good(IEnumerable<RankedTour> ranked) =>
        ranked.GroupBy(t => t.TourGroupId)
              .Select(g => g.OrderBy(t => t.Rank).First())
              .OrderBy(t => t.Rank)
              .Take(10)
              .ToList();
}
```

Компромисс из учебного проекта: схлопывание вариантов снизило test nDCG@10 с 0.745 до 0.706, потому что эталон считает варианты отдельными релевантными результатами. Пользователю одна карточка на тур удобнее. Поэтому решение приняли явно: в продукте варианты схлопываются, в eval — нет.

## Pitfalls & Trade-offs

1. **Сумма сырых scores.** `ts_rank` даёт 0.0–0.1, cosine 0.7–0.9; взвешенная сумма повторяет порядок вектора. Лечится RRF.
2. **Post-filtering после ANN `LIMIT`.** Фильтр по стране с 5% каталога: из 10 результатов остаётся 2. Фильтр пишут в SQL, с iterative scan или точным поиском по индексу колонки фильтра.
3. **Не та text search configuration.** Русские описания проиндексированы с `'english'` или конфигурацией по умолчанию — стемминг будет не тот, что нужен русскому тексту; `'russian'` стеммит кириллицу Snowball-стеммером. Слова через дефис парсер разбивает на целое слово и части, но код с цифрами может разобраться иначе; проверьте через `ts_debug`.
4. **AND на естественном языке.** `plainto_tsquery` на «guided tour of Peru with llamas in October» требует все слова сразу и даёт ноль. OR поднимает recall, но частые слова совпадают везде и опускают precision.
5. **Тихое ослабление.** «+20% к бюджету» даёт результаты, но пользователь о них не просил и не знает о подмене; учебный проект такой вариант отверг. Явное «closest options without X» сохраняет доверие ценой лишней строки пояснения.

## In Production

Учебный проект: AI-колонка поиска стоит рядом с классическим keyword-поиском, который всегда показывает 10 карточек. На пересекающихся условиях AI-колонка отдавала пустую страницу или 2 тура: «a week in Prague and Vienna», а подходящий тур длится 11 дней. Симптом: AI хуже классики на 7 из 74 eval-запросов, ложных «нет» 2.7%. Причина: жёсткие фильтры соединены через AND, и отступить некуда.

```csharp
public enum Condition { Budget, Duration, Month, Activity, ExcludedTopics }

// Место хранится отдельно от ослабляемых условий: его никогда не снимаем
public sealed record TourFilters(string? Place, IReadOnlyDictionary<Condition, string> Conditions)
{
    public TourFilters Drop(Condition kind) =>
        this with { Conditions = Conditions.Where(c => c.Key != kind).ToDictionary(c => c.Key, c => c.Value) };
}

public sealed record SearchResult(IReadOnlyList<int> Exact, IReadOnlyList<int> Closest, string? Note);

public sealed class CatalogSearch(Func<TourFilters, CancellationToken, Task<IReadOnlyList<int>>> allowedIds)
{
    private const int MinExactResults = 3; // меньше — добавляем ближайшие варианты

    public async Task<SearchResult> SearchAsync(TourFilters filters, CancellationToken ct)
    {
        var exact = await allowedIds(filters, ct);
        // ❌ BAD (было): if (exact.Count == 0) return new(exact, [], null); — пустой экран
        if (exact.Count >= MinExactResults) return new(exact, [], null);

        // ✅ GOOD: снимаем по одному условию и считаем, сколько туров останется
        var options = new List<(Condition Kind, IReadOnlyList<int> Ids)>();
        foreach (var kind in filters.Conditions.Keys)
            options.Add((kind, await allowedIds(filters.Drop(kind), ct)));

        var best = options.OrderByDescending(o => o.Ids.Count).FirstOrDefault();
        if (best.Ids is not { Count: > 0 }) return new(exact, [], null); // честное «нет»: места нет или конфликт двух условий

        // Ближайшие варианты дальше ранжирует тот же гибрид; UI помечает нарушенное условие ✗
        var closest = best.Ids.Except(exact).ToList();
        var note = $"Closest options without the {best.Kind} condition:";
        return new(exact, closest, exact.Count == 0 ? "No exact match. " + note : note);
    }
}
```

Результат: ложных «нет» стало 0, test nDCG@10 вырос с 0.780 до 0.810. Честное «нет» на запросах про места вне каталога не изменилось, 88%.

## Questions

> [!qard]- Почему векторного поиска недостаточно, и когда hybrid search не даёт выигрыша?
> Вектор сравнивает смысл и промахивается на точных строках: коды, имена, редкие слова. Слова промахиваются на перефразировании, hybrid страхует от провала одного из них.
> Выигрыш над лучшим одиночным методом бывает маленьким: в учебном проекте +0.016–0.033 nDCG@10 на 40 запросах, на уровне шума, а жёсткие фильтры дали +0.18. Сначала мерить на своих запросах, потом усложнять.

> [!qard]- Как устроен full-text search в PostgreSQL: tsvector, tsquery, GIN, конфигурации языка?
> `tsvector` — отсортированные lexemes с позициями и весами A–D; `tsquery` — lexemes с `&`, `|`, `!`, `<->`; `@@` проверяет совпадение. Configuration (parser + dictionaries) решает, как слово стеммится: для русского текста `'russian'`.
> В production — stored generated column с явной конфигурацией и GIN-индекс по ней. Конфигурация явная, потому что в индексе и generated column допустимы только immutable-функции.

> [!qard]- Чем ts\_rank отличается от BM25?
> `ts_rank` и `ts_rank_cd` смотрят только на один документ: частота слов, веса, у `ts_rank_cd` ещё близость слов. Глобальной статистики нет, значит, нет IDF.
> BM25 добавляет IDF (редкое слово весит больше), потолок для частоты и нормализацию по длине. Для PostgreSQL есть BM25-расширения (`pg_search`, VectorChord-bm25, `pg_textsearch`) или отдельный движок ценой второй системы.

> [!qard]- Что такое Reciprocal Rank Fusion, откуда k = 60, и почему не складывать scores?
> RRF: `score(d) = Σ 1/(k + rank)` по спискам, ранги с единицы, scores не используются. Scores разных retriever'ов на разных шкалах, и при сумме один подавляет другой.
> k = 60 Cormack и соавторы зафиксировали на пилоте; выбор некритичен. Документ, которого нет в списке, получает от него 0, поэтому глубина списков важна; при равенстве нужен tie-break по id.

> [!qard]- Pre-filtering vs post-filtering в векторном поиске: в чём проблема с HNSW и как её решают в pgvector?
> В pgvector фильтр применяется после сканирования HNSW: при `ef_search` = 40 и условии на 10% строк остаётся около 4 результатов.
> Решения: iterative index scans (0.8.0+, их нужно включить; `relaxed_order` лучше по recall, но порядок может слегка нарушиться), индекс на колонке фильтра для точного поиска, partial indexes, partitioning. В гибриде одни и те же фильтры применяют к обоим спискам до слияния.

> [!qard]- Фильтры не оставили ни одного результата. Что вы покажете пользователю?
> Сначала различу два случая. Места нет в каталоге — честное «нет», без выдумок. Пересеклись условия — снимаю по одному (место никогда), считаю, сколько туров остаётся, и показываю лучший вариант с подписью, какое условие нарушено.
> Диапазоны молча не расширяю: пользователь должен знать о подмене. Конфликт двух условий одно ослабление не решает — это известное ограничение.

## Related

- [[AI and ML/Retrieval/index|Retrieval]]
- [[Embeddings and Vector Search]]
- [[Query Understanding]]
- [[Reranking]]
- [[RAG and Grounding]]
- [[LLM Evaluation]]
- [[LLM Fundamentals]]
- [[PostgreSQL Full-Text Search]]
- [[BM25]]
- [[Rank Fusion]]

## References

- PostgreSQL — Text Search Types: https://www.postgresql.org/docs/current/datatype-textsearch.html
- PostgreSQL — Text Search Functions and Operators: https://www.postgresql.org/docs/current/functions-textsearch.html
- PostgreSQL — Tables and Indexes (text search): https://www.postgresql.org/docs/current/textsearch-tables.html
- PostgreSQL — Controlling Text Search (parsing queries, ranking): https://www.postgresql.org/docs/current/textsearch-controls.html
- PostgreSQL — Preferred Index Types for Text Search: https://www.postgresql.org/docs/current/textsearch-indexes.html
- PostgreSQL — Dictionaries: https://www.postgresql.org/docs/current/textsearch-dictionaries.html
- PostgreSQL — Parsers: https://www.postgresql.org/docs/current/textsearch-parsers.html
- PostgreSQL — Testing and Debugging Text Search: https://www.postgresql.org/docs/current/textsearch-debugging.html
- PostgreSQL — psql Support (text search configurations): https://www.postgresql.org/docs/current/textsearch-psql.html
- PostgreSQL — Generated Columns: https://www.postgresql.org/docs/current/ddl-generated-columns.html
- PostgreSQL — CREATE INDEX: https://www.postgresql.org/docs/current/sql-createindex.html
- PostgreSQL 11 and 12 release notes: https://www.postgresql.org/docs/release/11.0/, https://www.postgresql.org/docs/release/12.0/
- PostgreSQL source — pg\_proc.dat (function volatility): https://github.com/postgres/postgres/blob/master/src/include/catalog/pg\_proc.dat
- pgvector README (Querying, Filtering, Iterative Index Scans): https://github.com/pgvector/pgvector
- Cormack, Clarke, Büttcher — Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods (SIGIR 2009): https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf
- Robertson, Zaragoza — The Probabilistic Relevance Framework: BM25 and Beyond (2009): https://staff.city.ac.uk/~sbrp622/papers/foundations\_bm25\_review.pdf
- Elasticsearch — Similarity settings: https://www.elastic.co/docs/reference/elasticsearch/index-settings/similarity
- Elasticsearch — Reciprocal rank fusion: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion
- Foundry IQ (Azure AI Search) — Hybrid Search Scoring (RRF): https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking
- OpenSearch — hybrid search blog: https://opensearch.org/blog/hybrid-search/
- OpenSearch — Normalization processor: https://docs.opensearch.org/latest/search-plugins/search-pipelines/normalization-processor/
- Microsoft Learn — Enumerable.DistinctBy: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.distinctby
- Carbonell, Goldstein — The Use of MMR, Diversity-Based Reranking (SIGIR 1998): https://people.eng.unimelb.edu.au/ammoffat/sigir98/abstracts/carbonell.html
- ParadeDB (`pg_search`): https://github.com/paradedb/paradedb
- Timescale `pg_textsearch`: https://github.com/timescale/pg\_textsearch
- VectorChord-bm25: https://github.com/tensorchord/VectorChord-bm25
