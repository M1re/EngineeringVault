---
publish: true
title: PostgreSQL Full-Text Search
created: 2026-12-07
modified: 2026-12-07T14:44:31.582Z
published: 2026-12-07T14:44:31.582Z
tags:
  - full-text-search
  - postgresql
  - information-retrieval
summary: "Глубже, чем в Hybrid Search: цепочка словарей, синтаксис запросов и пользовательский ввод, цена ранжирования и подсветки, GIN и pending list, опечатки и диакритика через unaccent и pg_trgm, настройка в EF Core."
status: done
---

> [!summary]
> Основы уже в [[Hybrid Search]]: `tsvector`, `tsquery`, `@@`, конфигурации, веса, GIN на generated column, `plainto_tsquery` / `websearch_to_tsquery`, `ts_rank` против BM25.
> Здесь — то, что спрашивают дальше: цепочка словарей, ловушки синтаксиса запроса, цена ранжирования, устройство GIN и его pending list, опечатки и диакритика, подключение в EF Core.

## Dictionary Chain

Почему `the` исчез из запроса, а `cafés` не находит `cafe`?

Конфигурация — это parser плюс dictionaries (подробно в [[Hybrid Search]]). Новое здесь: словари назначаются **по типу токена**. Parser выдаёт типизированные токены: `asciiword`, `word`, `hword` и другие; полный список даёт `ts_token_type('default')`.

Для каждого типа токена конфигурация хранит свой упорядоченный список словарей. Токен идёт по списку так:

1. Словарь узнал токен и вернул lexemes — результат готов, остальные словари не спрашивают.
2. Словарь узнал токен как stop word — токен выбрасывается и не индексируется. Так пропадает `the`.
3. Словарь не узнал токен — токен идёт к следующему словарю.
4. Токен не узнал никто — он тоже выбрасывается.

Отсюда правило порядка: узкие словари в начале, общий в конце. Snowball-словарь узнаёт любое слово, даже если не смог его упростить, поэтому его ставят последним. Словарь после него не получит ни одного токена.

Документация описывает шаблоны словарей: `simple`, `synonym`, `thesaurus` (замена фраз), `ispell` и `snowball`. Отдельный вид — filtering dictionary: он не останавливает цепочку, а заменяет слово и передаёт его дальше. Так работает `unaccent`: снимает диакритику, и следующий словарь видит `cafe` вместо `cafés`. Его добавляют в цепочку сами.

Своя конфигурация — копия встроенной с другим списком словарей. Каталогу туров нужны синонимы: «hike» должен находить «trek». Параметр `SYNONYMS` — базовое имя файла `$SHAREDIR/tsearch_data/<name>.syn`.

```sql
CREATE TEXT SEARCH DICTIONARY tour_synonyms (TEMPLATE = synonym, SYNONYMS = tour_synonyms);
CREATE TEXT SEARCH CONFIGURATION tours_en (COPY = english);
-- синонимы до стеммера: Snowball узнаёт любое слово, после него цепочка не идёт
ALTER TEXT SEARCH CONFIGURATION tours_en
    ALTER MAPPING FOR asciiword WITH tour_synonyms, english_stem;
```

Не гадайте, какой словарь съел слово. `ts_debug` показывает для каждого токена список словарей, выбранный словарь и lexemes. `ts_lexize` проверяет один словарь: массив lexemes, пустой массив для stop word, NULL для незнакомого слова.

## Query Syntax and User Input

Пользователь ввёл `rome colosseum`, а endpoint поиска на `to_tsquery` упал с 500. Почему?

`to_tsquery` не разбирает текст, а ждёт готовый синтаксис `tsquery`. Два слова без оператора между ними — ошибка синтаксиса, и она долетает до пользователя как 500.

Четыре функции строят `tsquery` из строки; две уже разобраны в [[Hybrid Search]]:

| Функция | Что делает с текстом | Ошибка на плохом вводе |
|---|---|---|
| `to_tsquery` | ждёт операторы `&`, `\|`, `!`, `<->` | да, syntax error |
| `plainto_tsquery` | все слова через `&` | нет |
| `phraseto_tsquery` | слова через `<->`, stop words учтены как `<N>` | нет |
| `websearch_to_tsquery` | кавычки → фраза, `or` → OR, `-` → NOT, прочая пунктуация игнорируется | никогда |

Фразовый оператор `<N>` задаёт расстояние N между двумя lexemes; `<->` — это `<1>`. Stop word не выпадает бесследно, а оставляет дырку в позициях: `phraseto_tsquery('english', 'The Cat and Rats')` даёт `'cat' <2> 'rat'`.

`:*` — prefix match: `'archaeol':*` совпадёт с любым словом, которое начинается с `archaeol`. На нём строят search-as-you-type; `to_tsquery` стеммит префикс как обычное слово. Буквы веса ограничивают совпадение: `'rome':A` найдёт Rome только в lexemes с весом A, то есть в названии.

Правило: текст пользователя — только в `websearch_to_tsquery` или `plainto_tsquery` и только параметром; `to_tsquery` — для запросов, которые строит код из lexemes той же конфигурации.

В EF Core провайдер Npgsql переводит `EF.Functions.WebSearchToTsQuery("english", q)` в `websearch_to_tsquery('english'::regconfig, q)`. Осторожно: `Matches(string)` со строкой — это `plainto_tsquery`, а не websearch.

```csharp
// ❌ BAD: to_tsquery ждёт синтаксис tsquery; «rome colosseum» без оператора → syntax error, 500
var bad = await db.TourListings
    .FromSql($"SELECT * FROM tours WHERE search_vector @@ to_tsquery('english', {q})")
    .ToListAsync(ct);
// ✅ GOOD: websearch_to_tsquery не бросает syntax error на любом вводе
var good = await db.TourListings
    .Where(t => t.SearchVector.Matches(EF.Functions.WebSearchToTsQuery("english", q)))
    .ToListAsync(ct);
```

## Ranking and Highlighting Cost

Запрос «archaeology» отвечает быстро, а запрос «tour» — в разы медленнее, хотя оба с `LIMIT 20`. Где время?

`ts_rank` и `ts_rank_cd` смотрят на один документ, без IDF (см. [[Hybrid Search]]; ранжирование с IDF — [[BM25]]). Новое: ранжирование читает `tsvector` каждого совпадения. Это может упираться в I/O, и избежать этого почти нельзя: у реальных запросов много совпадений.

`LIMIT` тут не спасает. Из встроенных индексов отсортированный вывод даёт только B-tree; GIN отдаёт совпадения в неопределённом порядке. Поэтому `ORDER BY rank DESC LIMIT 20` ранжирует и сортирует **все** совпадения, и только потом берёт 20. «Tour» совпадает почти с каждой строкой — ранжируется почти вся таблица.

Нормализация — битовая маска, флаги складываются через `|`, например `2|4`, и применяются в порядке номеров. Чаще всего нужны три флага:

- `1` — делить на 1 + логарифм длины документа.
- `4` — делить на среднее гармоническое расстояние между extents, только в `ts_rank_cd`. Без позиций `ts_rank_cd` не работает: на векторе после `strip()` он вернёт 0.
- `32` — делить rank на rank + 1. Шкала сжимается в 0–1, порядок не меняется. Учебный проект ставит 32.

`ts_headline` подсвечивает совпадения по исходному тексту, а не по `tsvector`, поэтому он медленный, и документация просит пользоваться им осторожно. С 9.6 выражение только из списка SELECT вычисляется после сортировки и `LIMIT`, а выражение из `ORDER BY` (`ts_rank_cd`) — для каждого совпадения.
Подсветка уйдёт на все совпадения, если `ts_headline` стоит в `ORDER BY` / `DISTINCT` / `GROUP BY` или в подзапросе / CTE без `LIMIT`; проверяйте через `EXPLAIN VERBOSE`.

Опции `ts_headline`: `MaxWords` / `MinWords` (по умолчанию 35 и 15), `MaxFragments` (0 — без разбиения на фрагменты), `StartSel` / `StopSel` (по умолчанию `<b>` и `</b>`). Результат не безопасен для HTML: защиты от XSS нет, нужно чистить HTML во входном тексте или пропускать вывод через HTML sanitizer.

## GIN Index for tsvector

Вставки быстрые, но время от времени одна вставка и поиск заметно тормозят. Почему?

GIN — inverted index: пары «ключ → posting list», где posting list — множество id строк с этим ключом. Для `tsvector` ключ — lexeme. Длинный список строк хранится отдельным B-tree (posting tree), короткий — прямо рядом с ключом. Общая теория индексов — в [[Indexes]].
Веса GIN не хранит, поэтому запрос с весом (`'rome':A`) перепроверяет строку таблицы (recheck). Как это видно в плане — [[Query Plans]].

Ответ на вопрос из заголовка — `fastupdate`, он включён по умолчанию:

1. Новые записи кладутся в несортированный pending list, а не в основное дерево.
2. Поиск читает и основной индекс, и pending list; большой список заметно замедляет поиск.
3. Список переносится в дерево при VACUUM или autoanalyze таблицы, при вызове `gin_clean_pending_list()` или когда он превышает `gin_pending_list_limit`.
4. Вставка, которая переполнила список, сама платит за перенос и идёт намного медленнее остальных.

`gin_pending_list_limit` по умолчанию 4MB, для отдельного индекса задаётся в килобайтах. Больший порог реже вызывает перенос на вставке, но сам перенос тогда дольше. Если ровное время ответа важнее скорости записи, `fastupdate` выключают. Уже накопленный список это не переносит: нужен VACUUM или `gin_clean_pending_list`.

```sql
ALTER INDEX tours_search_idx SET (gin_pending_list_limit = 1024); -- 1 MB, в килобайтах
ALTER INDEX tours_search_idx SET (fastupdate = off);  -- то, что уже в списке, не переносит
SELECT gin_clean_pending_list('tours_search_idx');    -- поэтому переносим сами
```

В EF Core провайдер Npgsql маппит `tsvector` на `NpgsqlTsVector`: у сущности `TourListing` есть `Title`, `Description` и `public NpgsqlTsVector SearchVector { get; set; }`. `HasGeneratedTsVectorColumn` создаёт generated column — это обёртка над `HasComputedColumnSql`. Ниже пример из документации Npgsql, адаптированный под каталог.

```csharp
protected override void OnModelCreating(ModelBuilder modelBuilder)
{
    modelBuilder.Entity<TourListing>()
        .HasGeneratedTsVectorColumn(
            t => t.SearchVector,
            "english",                              // конфигурация явно: to_tsvector с regconfig — IMMUTABLE
            t => new { t.Title, t.Description })
        .HasIndex(t => t.SearchVector)
        .HasMethod("GIN");
}
```

## Typos and Accents: unaccent and pg\_trgm

Пользователь пишет «Zurich» и «Barcelna». Full-text не находит ни «Zürich», ни «Barcelona». Что делать?

Full-text сравнивает целые нормализованные lexemes. Одна лишняя или пропущенная буква — другая lexeme, совпадения нет.

Диакритику снимает `unaccent` — contrib-расширение и filtering dictionary. Его ставят в цепочку перед стеммером. Документ и запрос нормализуются одинаково, только если оба строятся с одной конфигурацией: generated column и `websearch_to_tsquery` должны получить `tours_en`, а не `english`. В документации пример для французской конфигурации; ниже та же схема для английской.

```sql
CREATE EXTENSION IF NOT EXISTS unaccent;
ALTER TEXT SEARCH CONFIGURATION tours_en
    ALTER MAPPING FOR hword, hword_part, word WITH unaccent, english_stem;
```

Функция `unaccent()` объявлена в скрипте расширения как STABLE, а не IMMUTABLE, поэтому напрямую в индекс или generated column её не поставить. Словарь `unaccent` внутри конфигурации этой проблемы не создаёт: `to_tsvector('tours_en', ...)` с явным `regconfig` остаётся IMMUTABLE (см. [[Hybrid Search]]). Для `unaccent()` вне full-text распространённый приём (не из документации) — IMMUTABLE-обёртка с явным словарём; цена — вы обещаете, что файл правил не изменится.

Опечатки ловит `pg_trgm`. Trigram — три подряд идущих символа строки. `similarity()` возвращает от 0 (ничего общего) до 1 (строки одинаковы). Оператор `%` истинен, когда сходство выше `pg_trgm.similarity_threshold`, по умолчанию 0.3. У операторов word similarity `<%` / `%>` свой порог, `pg_trgm.word_similarity_threshold`, по умолчанию 0.6.
Индекс `gin_trgm_ops` или `gist_trgm_ops` ускоряет и операторы сходства, и `LIKE`, `ILIKE`, `~`, `~*`. Top-N через сортировку по расстоянию `<->` с `LIMIT` эффективно умеет GiST, но не GIN.

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX catalog_cities_name_trgm_idx ON catalog_cities USING GIN (name gin_trgm_ops);
-- «Barcelna» не совпадёт как lexeme, но делит с «Barcelona» большинство trigrams
SELECT name, similarity(name, 'Barcelna') AS sml
FROM catalog_cities
WHERE name % 'Barcelna'          -- сходство выше pg_trgm.similarity_threshold
ORDER BY sml DESC, name
LIMIT 5;
```

Рабочая схема: full-text — по словам в описаниях, trigram — по коротким полям (города, коды, названия) для опечаток и автодополнения.

## Pitfalls & Trade-offs

1. **Выражение в запросе не совпадает с индексом.** Индекс на `to_tsvector('english', description)`, а запрос пишет `to_tsvector(description)` — индекс не используется. Expression index проще и меньше на диске; generated column стоит места и времени записи, зато запрос не промахнётся мимо индекса.
2. **Сменили конфигурацию, а векторы старые.** Добавили синоним или `unaccent` — старые строки хранят старые lexemes, пока их не перепишут (рассуждение, не цитата). Для thesaurus документация требует переиндексации.
3. **Pending list при `fastupdate`.** Вставки быстрые, но случайная вставка платит за перенос всего списка, а поиск замедляется, пока список растёт. Выигрываете скорость записи, платите неровной задержкой поиска.
4. **Trigram на длинном тексте.** `%` по описанию в несколько килобайт: индекс большой, а сходство короткого запроса с длинным текстом низкое. Trigram — на короткие поля, full-text — на длинный текст.

## In Production

Типичная ошибка, не код проекта. Поиск по большому каталогу туров строит запрос как OR всех слов пользователя, чтобы не получить ноль. В запросе почти всегда есть «tour», а оно совпадает почти с каждой строкой. Симптом: задержка растёт вместе с числом совпадений, медленнее всего запросы с частыми словами. Причина: `ORDER BY ts_rank_cd ... LIMIT 20` ранжирует и сортирует все совпадения.
Исправление в два шага. `websearch_to_tsquery` соединяет слова через AND и сужает множество совпадений; цена — риск нуля на длинном запросе, поэтому OR остаётся запасным вариантом. `LIMIT` стоит внутри CTE, а `ts_headline` снаружи: подсветка гарантированно идёт только по 20 строкам страницы.

```csharp
public sealed record TourSearchHit(int Id, string Title, string Snippet);
public sealed class TourSearchRepository(NpgsqlDataSource dataSource)
{
    // ❌ BAD (было): слова через OR — «tour» совпадает почти везде, ранжируется весь каталог; ✅ GOOD: AND + ts_headline только для 20 строк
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
            // snippet содержит <b> и текст из каталога: в UI — только через HTML sanitizer
            hits.Add(new(reader.GetInt32(0), reader.GetString(1),
                reader.IsDBNull(2) ? "" : reader.GetString(2)));
        return hits;
    }
}
```

## Questions

> [!qard]- Как текст превращается в `tsvector`: что делает цепочка словарей, и почему Snowball ставят последним?
> Parser режет текст на типизированные токены, для каждого типа конфигурация хранит упорядоченный список словарей.
> Первый словарь, который узнал токен, возвращает lexemes или помечает stop word; незнакомый токен идёт дальше, не узнанный никем выбрасывается. Filtering dictionary (`unaccent`) меняет слово и передаёт его дальше.
> Snowball узнаёт любое слово, поэтому синонимы и узкие словари ставят до него. Отлаживают через `ts_debug` и `ts_lexize`; после смены словаря старые векторы нужно переписать.

> [!qard]- Почему нельзя передавать пользовательский ввод в `to_tsquery`, и чем отличаются `plainto`, `phraseto` и `websearch_to_tsquery`?
> `to_tsquery` ждёт готовый синтаксис `tsquery`: два слова без оператора — syntax error и 500.
> `plainto_tsquery` соединяет слова через AND, `phraseto_tsquery` — через `<->` / `<N>` с учётом stop words, `websearch_to_tsquery` понимает кавычки, `or` и минус и никогда не бросает синтаксических ошибок.
> `to_tsquery` остаётся для запросов, которые строит код (`:*`, `:A`). В Npgsql EF Core `Matches(string)` — это `plainto_tsquery`; для websearch нужен `EF.Functions.WebSearchToTsQuery`.

> [!qard]- Почему поиск по частому слову медленный даже с `LIMIT 20`?
> GIN отдаёт совпадения без порядка, отсортированный вывод даёт только B-tree. `ORDER BY ts_rank_cd(...) LIMIT 20` ранжирует и сортирует все совпадения, читая `tsvector` каждого.
> `ts_headline` только в SELECT с 9.6 считается после `LIMIT`; в `ORDER BY` или в CTE без `LIMIT` он уйдёт на все строки.
> Лечат сужением совпадений (AND вместо OR) и подсветкой только страницы. Нужно качественное ранжирование на большом корпусе — см. [[BM25]].

> [!qard]- Как устроен GIN-индекс для `tsvector`, что такое recheck и pending list?
> GIN — inverted index: lexeme → список строк. Веса он не хранит, поэтому запрос с `:A` перепроверяет строку таблицы.
> С `fastupdate` (по умолчанию включён) новые записи идут в несортированный pending list, и поиск читает его тоже. В дерево его переносят VACUUM, autoanalyze, `gin_clean_pending_list()` или переполнение `gin_pending_list_limit` (4MB); вставка, переполнившая список, платит за перенос.
> Компромисс: быстрые вставки против ровной задержки. Можно выключить `fastupdate` или уменьшить лимит для индекса.

> [!qard]- Как сделать в PostgreSQL поиск, терпимый к опечаткам и диакритике?
> Диакритику снимает `unaccent` как filtering dictionary перед стеммером: документ и запрос нормализуются одинаково. Функция `unaccent()` STABLE, напрямую в индекс или generated column её не поставить.
> Опечатки — `pg_trgm`: `similarity()`, `%` с порогом 0.3, индекс `gin_trgm_ops` / `gist_trgm_ops`, который заодно ускоряет `LIKE` и `ILIKE`.
> Trigram — на короткие поля, full-text — на длинный текст. Для top-N по расстоянию `<->` нужен GiST, а не GIN.

## Related

- [[Hybrid Search]]
- [[AI and ML/Retrieval/index|Retrieval]]
- [[BM25]]
- [[Rank Fusion]]
- [[Query Understanding]]
- [[Indexes]]
- [[Query Plans]]

## References

- PostgreSQL — Dictionaries: https://www.postgresql.org/docs/current/textsearch-dictionaries.html
- PostgreSQL — Configuration Example: https://www.postgresql.org/docs/current/textsearch-configuration.html
- PostgreSQL — Text Search Functions and Operators: https://www.postgresql.org/docs/current/functions-textsearch.html
- PostgreSQL — Testing and Debugging Text Search: https://www.postgresql.org/docs/current/textsearch-debugging.html
- PostgreSQL — Text Search Types: https://www.postgresql.org/docs/current/datatype-textsearch.html
- PostgreSQL — Controlling Text Search (parsing queries, ranking, highlighting): https://www.postgresql.org/docs/current/textsearch-controls.html
- PostgreSQL — Additional Text Search Features (`strip`): https://www.postgresql.org/docs/current/textsearch-features.html
- PostgreSQL — Tables and Indexes (text search): https://www.postgresql.org/docs/current/textsearch-tables.html
- PostgreSQL — Preferred Index Types for Text Search: https://www.postgresql.org/docs/current/textsearch-indexes.html
- PostgreSQL — GIN Indexes: https://www.postgresql.org/docs/current/gin.html
- PostgreSQL — Indexes and ORDER BY: https://www.postgresql.org/docs/current/indexes-ordering.html
- PostgreSQL — SELECT (evaluation of output expressions): https://www.postgresql.org/docs/current/sql-select.html
- PostgreSQL — CREATE INDEX: https://www.postgresql.org/docs/current/sql-createindex.html
- PostgreSQL — Client Connection Defaults (`gin_pending_list_limit`): https://www.postgresql.org/docs/current/runtime-config-client.html
- PostgreSQL 9.6 release notes: https://www.postgresql.org/docs/release/9.6.0/
- PostgreSQL — unaccent: https://www.postgresql.org/docs/current/unaccent.html
- PostgreSQL source — unaccent extension script: https://github.com/postgres/postgres/blob/master/contrib/unaccent/unaccent--1.1.sql
- PostgreSQL — pg\_trgm: https://www.postgresql.org/docs/current/pgtrgm.html
- Npgsql EF Core — Full-Text Search: https://www.npgsql.org/efcore/mapping/full-text-search.html
