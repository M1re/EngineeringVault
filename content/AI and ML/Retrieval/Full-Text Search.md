---
publish: true
title: Full-Text Search
created: 2026-12-07
modified: 2026-12-08T14:13:58.363Z
published: 2026-12-08T14:13:58.363Z
tags:
  - full-text-search
  - postgresql
  - information-retrieval
summary: "Full-text в PostgreSQL глубже основ: цепочка словарей, безопасный разбор ввода, цена ранжирования, GIN и pending list, опечатки через pg_trgm и ранжирование BM25."
status: done
order: 7
prereqs:
  - "[[Hybrid Search]]"
---

> [!summary]
> Основы (`tsvector`, `tsquery`, `@@`, веса, GIN) — в [[Hybrid Search]]. Здесь то, что спрашивают дальше: как словари превращают слова в lexemes, почему пользовательский ввод роняет `to_tsquery`, где тратится время ранжирования, как GIN принимает вставки, как ловить опечатки и чем BM25 лучше `ts_rank`.

## Dictionary Chain

Почему `the` исчез из запроса, а `cafés` не находит `cafe`?

Parser режет текст на типизированные токены (`asciiword`, `word`, `hword`). Для каждого типа конфигурация хранит упорядоченный список словарей. Токен идёт по нему:

1. Словарь узнал токен и вернул lexemes — дальше не идём.
2. Словарь узнал stop word — токен выбрасывается. Так пропадает `the`.
3. Словарь не узнал токен — токен идёт к следующему словарю. Не узнал никто — токен выбрасывается.

Правило порядка: узкие словари в начале, общий в конце. Snowball-стеммер узнаёт любое слово, поэтому его ставят последним.

Filtering dictionary не останавливает цепочку, а меняет слово и передаёт дальше. Так работает `unaccent`: снимает диакритику, и стеммер видит `cafe` вместо `cafés`.

```sql
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE TEXT SEARCH DICTIONARY tour_synonyms (TEMPLATE = synonym, SYNONYMS = tour_synonyms);
CREATE TEXT SEARCH CONFIGURATION tours_en (COPY = english);
-- синонимы и unaccent до стеммера: после Snowball цепочка не идёт
ALTER TEXT SEARCH CONFIGURATION tours_en
    ALTER MAPPING FOR asciiword WITH tour_synonyms, english_stem;
ALTER TEXT SEARCH CONFIGURATION tours_en
    ALTER MAPPING FOR hword, hword_part, word WITH unaccent, english_stem;
```

Документ и запрос должны строиться с одной конфигурацией (`tours_en`), иначе lexemes не совпадут. Какой словарь съел слово, показывает `ts_debug`.

## Query Syntax and User Input

Пользователь ввёл `rome colosseum`, а поиск на `to_tsquery` упал с 500. Почему?

`to_tsquery` ждёт готовый синтаксис с операторами. Два слова без оператора — syntax error.

| Функция | Что делает с текстом | Ошибка на плохом вводе |
|---|---|---|
| `to_tsquery` | ждёт `&`, `\|`, `!`, `<->` | да |
| `plainto_tsquery` | все слова через AND | нет |
| `phraseto_tsquery` | слова через `<->` | нет |
| `websearch_to_tsquery` | кавычки → фраза, `or` → OR, `-` → NOT | никогда |

Правило: текст пользователя — только в `websearch_to_tsquery` или `plainto_tsquery` и только параметром. `to_tsquery` — для запросов, которые строит код (prefix `:*`, вес `:A`).

```csharp
// ❌ BAD: «rome colosseum» без оператора → syntax error, 500
var bad = await db.TourListings
    .FromSql($"SELECT * FROM tours WHERE search_vector @@ to_tsquery('english', {q})")
    .ToListAsync(ct);
// ✅ GOOD: websearch_to_tsquery не бросает syntax error на любом вводе
var good = await db.TourListings
    .Where(t => t.SearchVector.Matches(EF.Functions.WebSearchToTsQuery("english", q)))
    .ToListAsync(ct);
```

В Npgsql EF Core `Matches(string)` со строкой — это `plainto_tsquery`, а не websearch.

## Ranking Cost and GIN

Запрос «archaeology» быстрый, а «tour» в разы медленнее, хотя оба с `LIMIT 20`. Где время?

GIN отдаёт совпадения без порядка. Поэтому `ORDER BY ts_rank_cd(...) LIMIT 20` ранжирует **все** совпадения, читая `tsvector` каждого, и только потом берёт 20. «Tour» есть почти в каждой строке — ранжируется почти вся таблица.

`ts_headline` подсвечивает по исходному тексту и стоит дорого. В списке SELECT он считается после `LIMIT`. В `ORDER BY` или в CTE без `LIMIT` он уйдёт на все совпадения. Его вывод не защищён от XSS: в UI — только через HTML sanitizer.

GIN — inverted index: lexeme → список строк. Веса он не хранит, поэтому запрос с `:A` перепроверяет строку таблицы.

Вставки быстрые, но изредка одна вставка и поиск тормозят. Это `fastupdate`, он включён по умолчанию:

1. Новые записи идут в несортированный pending list, а не в дерево.
2. Поиск читает и дерево, и список. Чем список больше, тем медленнее поиск.
3. Список переносится в дерево при VACUUM, autoanalyze или когда он превышает `gin_pending_list_limit` (4MB).
4. Вставка, переполнившая список, сама платит за перенос.

Если ровная задержка важнее скорости записи, лимит уменьшают или `fastupdate` выключают.

## Typos with pg\_trgm

Пользователь пишет «Barcelna». Full-text не находит «Barcelona». Что делать?

Full-text сравнивает целые lexemes: одна пропущенная буква — другая lexeme. Опечатки ловит `pg_trgm`. Trigram — три подряд идущих символа. `similarity()` возвращает от 0 до 1, оператор `%` истинен при сходстве выше порога (0.3 по умолчанию). Индекс `gin_trgm_ops` заодно ускоряет `LIKE` и `ILIKE`.

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX catalog_cities_name_trgm_idx ON catalog_cities USING GIN (name gin_trgm_ops);
SELECT name, similarity(name, 'Barcelna') AS sml
FROM catalog_cities
WHERE name % 'Barcelna'          -- делит с «Barcelona» большинство trigrams
ORDER BY sml DESC LIMIT 5;
```

Рабочая схема: full-text — по длинным описаниям, trigram — по коротким полям (города, коды) для опечаток и автодополнения.

## BM25 Ranking

Почему частое «tour» в `ts_rank` весит столько же, сколько редкое «archaeology», а в BM25 почти ничего?

`ts_rank` смотрит на один документ и не знает статистики корпуса. `BM25` складывает вклад каждого слова запроса из трёх частей:

- **IDF** — редкость слова по всему индексу. Слово из почти каждого документа весит около нуля. Классическая формула даёт отрицательный вес слову из больше чем половины документов; Lucene добавляет единицу под логарифмом, и вес не уходит в минус.
- **Saturation** — вклад частоты слова растёт, но упирается в потолок. 30 повторов «wine» весят примерно вдвое больше одного, а не в тридцать раз. Скорость насыщения задаёт `k1`.
- **Нормализация по длине** — одно совпадение в коротком описании весит больше, чем в длинном. Силу задаёт `b`: 1 — полная, 0 — выключена.

По умолчанию в Lucene и Elasticsearch `k1` = 1.2, `b` = 0.75. Менять их стоит только по размеченному набору запросов: на паре десятков запросов разница тонет в шуме.

Порядок слов и синонимы BM25 не видит: это мешок слов. Смысл добавляет [[Vector Search]].

Несколько полей. Если считать BM25 по каждому полю отдельно и сложить, у каждого поля свой потолок. Документ, где одно слово запроса стоит в title, tags и description, обгонит документ, где есть все слова запроса. `BM25F` сначала складывает взвешенные частоты полей, потом один раз насыщает. В Elasticsearch это `most_fields` против `combined_fields`.

Встроенный full-text PostgreSQL BM25 не считает. Его дают расширения (ParadeDB `pg_search`, `pg_textsearch`, VectorChord-bm25) или отдельный движок. Цена расширения — зрелость, лицензия (у двух из трёх AGPLv3) и allowlist управляемого PostgreSQL.

## Pitfalls & Trade-offs

1. **Выражение в запросе не совпадает с индексом.** Индекс на `to_tsvector('english', description)`, а запрос пишет `to_tsvector(description)` — индекс не используется. Generated column стоит места и времени записи, зато запрос не промахнётся.
2. **Сменили конфигурацию, а векторы старые.** Добавили синоним или `unaccent` — старые строки хранят старые lexemes, пока их не перепишут.
3. **Pending list при `fastupdate`.** Выигрываете скорость вставок, платите неровной задержкой поиска.
4. **Абсолютный порог по BM25 score.** `score > 8` значит разное для запроса из одного слова и из пяти. Берите top-K, ранги ([[Rank Fusion]]) или [[Reranking]].
5. **BM25 в Elasticsearch на нескольких shards.** Каждый shard считает IDF по своим документам. На маленьком индексе порядок прыгает между запросами и окружениями. Лечат одним primary shard или `search_type=dfs_query_then_fetch` ценой лишнего прохода.

## In Production

Типичная ошибка. Поиск по каталогу туров строит запрос как OR всех слов пользователя, чтобы не получить ноль. В запросе почти всегда есть «tour», и оно совпадает почти со всем каталогом. Симптом: медленнее всего запросы с частыми словами. Причина: `ORDER BY ts_rank_cd ... LIMIT 20` ранжирует все совпадения.

Исправление: `websearch_to_tsquery` соединяет слова через AND и сужает совпадения (OR остаётся запасным вариантом при нуле). `LIMIT` внутри CTE, `ts_headline` снаружи — подсветка только для 20 строк.

```csharp
public sealed record TourSearchHit(int Id, string Title, string Snippet);
public sealed class TourSearchRepository(NpgsqlDataSource dataSource)
{
    // ❌ BAD (было): слова через OR — ранжируется весь каталог
    // ✅ GOOD: AND + ts_headline только для 20 строк страницы
    private const string Sql = """
        WITH page AS (
            SELECT id, title, description, q, ts_rank_cd(search_vector, q) AS rank
            FROM tours, websearch_to_tsquery('english', @q) AS q
            WHERE search_vector @@ q
            ORDER BY rank DESC, id
            LIMIT 20
        )
        SELECT id, title, ts_headline('english', description, q) AS snippet
        FROM page
        ORDER BY rank DESC, id
        """;

    public async Task<List<TourSearchHit>> SearchPageAsync(string userQuery, CancellationToken ct)
    {
        await using var cmd = dataSource.CreateCommand(Sql);
        cmd.Parameters.AddWithValue("q", userQuery); // текст пользователя — только параметр
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var hits = new List<TourSearchHit>();
        while (await reader.ReadAsync(ct))
            hits.Add(new(reader.GetInt32(0), reader.GetString(1),
                reader.IsDBNull(2) ? "" : reader.GetString(2))); // snippet — через sanitizer
        return hits;
    }
}
```

## Questions

> [!qard]- Как текст превращается в `tsvector`, и почему Snowball ставят последним?
> Parser режет текст на типизированные токены, и для каждого типа конфигурация хранит список словарей.
> Первый словарь, узнавший токен, возвращает lexemes или помечает stop word; незнакомый токен идёт дальше. `unaccent` как filtering dictionary меняет слово и передаёт его дальше.
> Snowball узнаёт любое слово, поэтому синонимы ставят до него. После смены словарей старые векторы нужно переписать.

> [!qard]- Почему нельзя передавать пользовательский ввод в `to_tsquery`?
> `to_tsquery` ждёт синтаксис `tsquery`: два слова без оператора — syntax error и 500.
> `plainto_tsquery` соединяет слова через AND, `websearch_to_tsquery` понимает кавычки, `or` и минус и никогда не падает.
> `to_tsquery` остаётся для запросов, которые строит код. В Npgsql `Matches(string)` — это `plainto_tsquery`.

> [!qard]- Почему поиск по частому слову медленный даже с `LIMIT 20`?
> GIN отдаёт совпадения без порядка, и `ORDER BY ts_rank_cd(...) LIMIT 20` ранжирует все совпадения.
> `ts_headline` в `ORDER BY` или в CTE без `LIMIT` тоже уйдёт на все строки.
> Лечат сужением совпадений (AND вместо OR) и подсветкой только страницы.

> [!qard]- Что такое pending list в GIN и чем он опасен?
> С `fastupdate` (по умолчанию) новые записи идут в несортированный список, и поиск читает его тоже.
> Список переносится в дерево при VACUUM, autoanalyze или переполнении `gin_pending_list_limit` (4MB); вставка, переполнившая список, платит за перенос.
> Компромисс: быстрые вставки против ровной задержки. Можно уменьшить лимит или выключить `fastupdate`.

> [!qard]- Чем BM25 лучше `ts_rank`, и что делают `k1` и `b`?
> BM25 учитывает IDF по корпусу: частое слово почти ничего не весит. `ts_rank` статистики корпуса не знает.
> `k1` задаёт насыщение по частоте слова: повтор 30 раз почти не помогает. `b` задаёт нормализацию по длине документа. По умолчанию 1.2 и 0.75.
> Менять их стоит только по размеченному набору запросов. В PostgreSQL BM25 дают расширения или отдельный движок.

## Related

- [[Hybrid Search]]
- [[AI and ML/Retrieval/index|Retrieval]]
- [[Vector Search]]
- [[Rank Fusion]]
- [[Reranking]]
- [[Query Understanding]]
- [[Indexes]]
- [[Query Plans]]

## References

- PostgreSQL — Dictionaries: https://www.postgresql.org/docs/current/textsearch-dictionaries.html
- PostgreSQL — Configuration Example: https://www.postgresql.org/docs/current/textsearch-configuration.html
- PostgreSQL — Text Search Functions and Operators: https://www.postgresql.org/docs/current/functions-textsearch.html
- PostgreSQL — Testing and Debugging Text Search: https://www.postgresql.org/docs/current/textsearch-debugging.html
- PostgreSQL — Controlling Text Search (parsing queries, ranking, highlighting): https://www.postgresql.org/docs/current/textsearch-controls.html
- PostgreSQL — Preferred Index Types for Text Search: https://www.postgresql.org/docs/current/textsearch-indexes.html
- PostgreSQL — GIN Indexes: https://www.postgresql.org/docs/current/gin.html
- PostgreSQL — Indexes and ORDER BY: https://www.postgresql.org/docs/current/indexes-ordering.html
- PostgreSQL — SELECT (evaluation of output expressions): https://www.postgresql.org/docs/current/sql-select.html
- PostgreSQL — unaccent: https://www.postgresql.org/docs/current/unaccent.html
- PostgreSQL — pg\_trgm: https://www.postgresql.org/docs/current/pgtrgm.html
- Npgsql EF Core — Full-Text Search: https://www.npgsql.org/efcore/mapping/full-text-search.html
- Robertson, Zaragoza — The Probabilistic Relevance Framework: BM25 and Beyond (2009): https://staff.city.ac.uk/~sbrp622/papers/foundations\_bm25\_review.pdf
- Lucene — BM25Similarity (9.11 javadoc): https://lucene.apache.org/core/9\_11\_0/core/org/apache/lucene/search/similarities/BM25Similarity.html
- Pérez-Iglesias et al. — Integrating the Probabilistic Models BM25/BM25F into Lucene: https://ar5iv.labs.arxiv.org/html/0911.5046
- Elasticsearch — Similarity settings: https://www.elastic.co/docs/reference/elasticsearch/index-settings/similarity
- Elasticsearch — Combined fields query: https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-combined-fields-query
- Elasticsearch — Consistent scoring: https://www.elastic.co/docs/solutions/search/full-text/search-relevance/consistent-scoring
- ParadeDB repository: https://github.com/paradedb/paradedb
- Timescale `pg_textsearch`: https://github.com/timescale/pg\_textsearch
- VectorChord-bm25: https://github.com/tensorchord/VectorChord-bm25
