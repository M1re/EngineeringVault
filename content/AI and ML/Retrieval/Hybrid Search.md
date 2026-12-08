---
publish: true
title: Hybrid Search
created: 2026-12-07
modified: 2026-12-08T14:13:58.363Z
published: 2026-12-08T14:13:58.363Z
tags:
  - hybrid-search
  - full-text-search
  - information-retrieval
  - postgresql
summary: Hybrid search запускает keyword и vector search вместе и сливает их списки через RRF. Почему нельзя складывать scores, где применять фильтры, как убрать дубли и что показать при пустой выдаче.
status: done
order: 8
prereqs:
  - "[[Vector Search]]"
---

> [!summary]
> Hybrid search запускает два поиска, по словам (full-text) и по смыслу (vector), и сливает два списка в один, обычно через Reciprocal Rank Fusion.
> Каждый поиск ловит свои запросы, поэтому гибрид страхует от провала одного из них. Главный рычаг качества — жёсткие фильтры, применённые к обоим спискам до слияния.

## Keyword vs Semantic Search

Пользователь ищет тур по коду, а векторный поиск отдаёт «похожие» туры без нужного. Почему?

`Lexical` (keyword) search сравнивает слова запроса со словами документа. `Semantic` (vector) search сравнивает embeddings — векторы смысла ([[Vector Search]]).

Вектор проигрывает на точных токенах: коды вроде `IT-2041`, имена, редкие слова. Keyword-индекс находит их буквально. Слова проигрывают на перефразировании: «easy walking» и «low activity» без общих слов, а вектор их сближает.

`Hybrid search` запускает оба поиска с одними фильтрами и сливает списки (fusion). Верх списка потом можно переставить точной моделью ([[Reranking]]).

```mermaid
flowchart LR
    Q[Запрос] --> F[Жёсткие фильтры] --> T["Full-text list"] & V["Vector list"]
    T & V --> C["Chunks → документ"] --> R[RRF fusion] --> D["Dedup вариантов"] --> N[top-N] --> RR["Reranking (опционально)"]
```

Running example — AI-поиск по каталогу туров, eval на 40 запросах по nDCG@10 ([[LLM Evaluation]]). Гибрид обогнал лучший одиночный поиск всего на 0.016–0.033 — это шум. Жёсткие фильтры дали +0.18. Hybrid — страховка по типам запросов, а не скачок качества.

## Full-Text Ranking

Зачем Elasticsearch, если в PostgreSQL уже есть full-text search?

PostgreSQL хранит документ как `tsvector` (нормализованные слова), запрос — как `tsquery`, индекс — GIN. Устройство разобрано в [[Full-Text Search]].

Для гибрида важно ранжирование. `ts_rank` смотрит только на один документ: как часто в нём слова запроса. Статистики по корпусу нет, значит, нет IDF — веса, который поднимает редкое слово над частым. В итоге частое «tour» весит столько же, сколько редкое «archaeology».

`BM25` — стандарт поисковых движков (по умолчанию в Elasticsearch). Он добавляет IDF, потолок для частоты слова и нормализацию по длине документа ([[Full-Text Search#BM25 Ranking]]).

Нужен BM25 — ставят расширение для PostgreSQL (ParadeDB `pg_search`) или отдельный движок ценой второй системы.

## Reciprocal Rank Fusion

Как слить два списка, если у full-text score от 0 до чего угодно, а у cosine своя шкала?

Сложите scores с разных шкал — и один список подавит другой. Нормализация возможна, но ломается на коротких списках и выбросах ([[Rank Fusion]]).

`Reciprocal Rank Fusion` (RRF) берёт только ранги: `score(d) = Σ 1 / (k + rank)` по всем спискам, где есть документ. Ранги с единицы, `k = 60` из статьи Cormack и соавторов (2009). k гасит разницу между первым и вторым местом, чтобы один список не решал всё.

Первое место в одном списке даёт 1/61 ≈ 0.016, пятое место в обоих — 2/65 ≈ 0.031. Согласие двух списков побеждает.

Документ вне списка получает от него 0, поэтому глубина списков важна. При равных score порядок решает id — это нужно тестам и кэшу.

```csharp
// ❌ BAD: var score = 0.5 * cosine + 0.5 * tsRank; — ts_rank 0.06 против cosine 0.82
// ✅ GOOD: RRF, в счёт идут только позиции
public static List<int> Fuse(params IReadOnlyList<int>[] rankedLists)
{
    const int K = 60;
    var fused = new Dictionary<int, double>();
    foreach (var list in rankedLists)
        for (var i = 0; i < list.Count; i++)
            fused[list[i]] = fused.GetValueOrDefault(list[i]) + 1.0 / (K + i + 1); // ранги с единицы
    return fused.OrderByDescending(x => x.Value).ThenBy(x => x.Key).Select(x => x.Key).ToList();
}
```

## Hard Filters

Фильтр по стране, подходящих туров 30, а векторный поиск вернул 2. Почему?

Жёсткий фильтр — условие, которому результат обязан соответствовать: страна, бюджет, месяц ([[Query Understanding]]).

`Pre-filtering` сначала сужает кандидатов, потом ранжирует. `Post-filtering` берёт top-N, потом выбрасывает лишние — и может вернуть меньше N.

В pgvector с HNSW-индексом фильтр применяется после сканирования индекса. По умолчанию индекс отдаёт 40 кандидатов (`hnsw.ef_search`). Если условию отвечает 10% строк, останется около 4. Решения: iterative index scans (pgvector 0.8.0+) дочитывают индекс, пока строк не хватит; индекс на колонке фильтра даёт точный поиск по малой доле строк.

```sql
-- ❌ BAD: top-10 по индексу, фильтр потом в C# — остаётся 2 тура
SELECT id, country FROM tours ORDER BY embedding <=> $1 LIMIT 10;

-- ✅ GOOD: фильтр в запросе, индекс дочитывается до 10 строк
SET hnsw.iterative_scan = relaxed_order;
SELECT id FROM tours WHERE country = 'Japan' ORDER BY embedding <=> $1 LIMIT 10;
```

В гибриде одни и те же фильтры идут в **оба** списка до слияния. Иначе full-text принесёт в fusion туры не в той стране.

## Zero Results

«Тур по Японии до \$2000» — подходящих нет. Что показать вместо пустого экрана?

Пустота бывает двух видов. Честное «нет»: места нет в каталоге. Пересечение условий: вместе они исключают всё.

Ответ на второе — ослабить ровно одно условие. Для каждого (бюджет, длительность, месяц) посчитать, сколько туров найдётся без него, и показать лучший вариант с подписью: «без бюджета — 1 тур, от \$3899». Место не ослабляется никогда. Молча расширять бюджет нельзя.

«Нет ответа» ловят проверкой условий, а не порогом similarity: у запросов-ловушек лучший cosine 0.52, у обычных 0.53.

## Pitfalls & Trade-offs

1. **Сумма сырых scores.** `ts_rank` 0.0–0.1, cosine 0.7–0.9: сумма повторяет порядок вектора. Лечится RRF.
2. **Post-filtering после ANN `LIMIT`.** Фильтр на 5% каталога: из 10 результатов остаётся 2. Фильтр пишут в SQL.
3. **AND на естественном языке.** `plainto_tsquery` требует все слова сразу и на длинном запросе даёт ноль. OR поднимает recall, но частые слова опускают precision.
4. **Дубли в топе.** Один тур продаётся несколькими страницами, документ разбит на chunks. Chunks одного документа схлопывают до fusion, иначе документ голосует в RRF несколько раз. Страницы одного тура схлопывают после fusion, но до `Take(N)`, иначе на странице меньше N карточек.

## In Production

На пересекающихся условиях AI-поиск отдавал пустую страницу: «a week in Prague and Vienna», а подходящий тур длится 11 дней. Причина: фильтры соединены через AND, отступить некуда.

```csharp
var exact = await allowedIds(filters, ct);
// ❌ BAD (было): if (exact.Count == 0) return Empty(); — пустой экран
if (exact.Count >= MinExactResults) return new(exact, [], null);

// ✅ GOOD: снимаем по одному условию, берём вариант с наибольшим числом туров
var options = new List<(Condition Kind, IReadOnlyList<int> Ids)>();
foreach (var kind in filters.Conditions.Keys.Where(k => k != Condition.Place)) // место не ослабляем
    options.Add((kind, await allowedIds(filters.Drop(kind), ct)));

if (options.Count == 0) return new(exact, [], null); // ослаблять нечего
var best = options.MaxBy(o => o.Ids.Count);
if (best.Ids is not { Count: > 0 }) return new(exact, [], null); // честное «нет»
return new(exact, best.Ids.Except(exact).ToList(), $"Closest options without the {best.Kind} condition:");
```

Ложных «нет» стало 0 вместо 2.7%, nDCG@10 вырос с 0.780 до 0.810.

## Questions

> [!qard]- Почему векторного поиска недостаточно, и когда hybrid не даёт выигрыша?
> Вектор промахивается на точных строках (коды, имена), слова — на перефразировании. Hybrid страхует от провала одного из них.
> Выигрыш над лучшим одиночным методом бывает на уровне шума, а фильтры дают больше. Сначала мерить на своих запросах.

> [!qard]- Что такое RRF, и почему не складывать scores?
> `score(d) = Σ 1/(k + rank)`, k = 60, scores не используются. У retriever'ов разные шкалы, и в сумме один подавляет другой.
> Документ вне списка получает от него 0, поэтому глубина списков важна. При равенстве нужен tie-break по id.

> [!qard]- Pre-filtering vs post-filtering: в чём проблема с HNSW?
> В pgvector фильтр применяется после сканирования HNSW: из 40 кандидатов при условии на 10% строк остаётся около 4.
> Решения: iterative index scans (0.8.0+) или индекс на колонке фильтра.

> [!qard]- Фильтры не оставили ни одного результата. Что покажете пользователю?
> Места нет в каталоге — честное «нет». Пересеклись условия — снимаю по одному (место никогда) и показываю лучший вариант с подписью, какое условие нарушено.
> Молча не расширяю: пользователь должен знать о подмене.

## Related

- [[AI and ML/Retrieval/index|Retrieval]]
- [[Vector Search]]
- [[Query Understanding]]
- [[Reranking]]
- [[RAG]]
- [[LLM Evaluation]]
- [[LLM Fundamentals]]
- [[Full-Text Search]]
- [[Full-Text Search#BM25 Ranking]]
- [[Rank Fusion]]

## References

- PostgreSQL — Controlling Text Search (parsing queries, ranking): https://www.postgresql.org/docs/current/textsearch-controls.html
- PostgreSQL — Preferred Index Types for Text Search: https://www.postgresql.org/docs/current/textsearch-indexes.html
- pgvector README (Querying, Filtering, Iterative Index Scans): https://github.com/pgvector/pgvector
- Cormack, Clarke, Büttcher — Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods (SIGIR 2009): https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf
- Robertson, Zaragoza — The Probabilistic Relevance Framework: BM25 and Beyond (2009): https://staff.city.ac.uk/~sbrp622/papers/foundations\_bm25\_review.pdf
- Elasticsearch — Similarity settings: https://www.elastic.co/docs/reference/elasticsearch/index-settings/similarity
- Elasticsearch — Reciprocal rank fusion: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion
- Foundry IQ (Azure AI Search) — Hybrid Search Scoring (RRF): https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking
- OpenSearch — hybrid search blog: https://opensearch.org/blog/hybrid-search/
- ParadeDB (`pg_search`): https://github.com/paradedb/paradedb
