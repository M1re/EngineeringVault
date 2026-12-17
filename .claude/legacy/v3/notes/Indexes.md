---
title: "Indexes"
summary: "Как устроены clustered и nonclustered индексы SQL Server: B+ tree, clustered index как сама таблица и nonclustered index со ссылкой на её строки. Отсюда key lookup и covering index, порядок колонок, почему оптимизатор берёт индекс или проходит мимо и чем платим за каждый индекс."
tags: [sql, indexes, performance, sql-server]
format: focused
status: in-progress
publish: true
order: 9
created: 2026-12-10
---

> [!summary]
> Clustered и nonclustered индекс в SQL Server — это B+ tree, отсортированное по ключу: по нему движок за несколько страниц спускается к нужному диапазону вместо чтения всей таблицы. Clustered index — сама таблица, а nonclustered — отдельное дерево со ссылкой на её строки. Если колонок в nonclustered index не хватает, каждая найденная строка стоит лишнего похода в таблицу, поэтому такой индекс выгоден, только когда условие отбирает мало строк. Seek возможен, только если условие ложится на порядок ключей индекса, а платим за индекс на каждой записи.

## B+ Tree

Clustered и nonclustered индекс в SQL Server — это B+ tree: дерево из страниц по 8 KB, отсортированное по ключу индекса. Благодаря ему движок находит нужные строки за несколько прочитанных страниц, а не перебирает всю таблицу.

Наверху одна страница root, внизу leaf level, а между ними промежуточные уровни, intermediate. В root и intermediate каждая строка хранит ключ и ссылку на страницу уровнем ниже. Leaf-страницы идут в порядке ключа и связаны в двусвязный список, поэтому от любой можно перейти к соседней влево или вправо.

```text
Seek по ключу 450 идёт по ═

root:          [ 1 │ 5201 ]
                 ║    └───────────────────┐
intermediate:  [ 1 │ 401 │ 801 … ]      [ 5201 │ 5601 … ]
                      ║
                      ╚═══╗
leaf:          [1…400] ⇄ [401…800] ⇄ [801…1200] ⇄ … ⇄ [9601…10000]
```

По такому дереву движок читает данные двумя способами:

- **Index Seek** — спуск от root к leaf: на каждом уровне сравнение с ключами выбирает одну страницу ниже. Дойдя до leaf, движок читает найденный диапазон по списку и останавливается.
- **Index Scan** — чтение всего leaf level, от первой страницы до последней.

Одна страница ссылается на сотни страниц уровнем ниже, поэтому дерево растёт в глубину очень медленно. Seek даже на большой таблице стоит нескольких страниц на спуск плюс сам диапазон, а цена scan растёт вместе с таблицей. Поэтому в плане запроса первым делом смотрят, что стоит у таблицы: Seek или Scan.

## Clustered Index

Clustered index — это сама таблица. Его leaf level состоит из страниц данных, где лежат строки со всеми колонками, отсортированные по ключу. Упорядочить строки можно только одним способом, поэтому clustered index на таблице один.

Обычно его создаёт constraint, а какой индекс получится, зависит от вида constraint:

- **`PRIMARY KEY`** по умолчанию строит уникальный clustered index.
- **`UNIQUE`** по умолчанию строит уникальный nonclustered index.

```sql
CREATE TABLE dbo.Orders (
    OrderId    bigint IDENTITY NOT NULL,
    CustomerId int            NOT NULL,
    Status     tinyint        NOT NULL,
    CreatedAt  datetime2      NOT NULL,
    Total      decimal(18, 2) NOT NULL,
    CONSTRAINT PK_Orders PRIMARY KEY (OrderId) -- clustered по умолчанию
);
```

Таблица без clustered index называется heap — это строки на страницах без всякого порядка. Microsoft рекомендует давать clustered index почти каждой таблице, а heap оставлять для редких случаев.

## Nonclustered Index

Таблица `Orders` отсортирована по `OrderId`, поэтому заказы одного клиента разбросаны по ней. Чтобы найти их без чтения всей таблицы, нужен nonclustered index — отдельное B+ tree по выбранным колонкам. В его leaf лежат не строки таблицы, а ключ индекса и row locator — адрес, по которому строку можно найти в таблице.

Что служит адресом, зависит от таблицы:

- **Таблица с clustered index.** Row locator — это clustered key строки. За остальными колонками движок идёт seek-ом по clustered index.
- **Heap.** Row locator — это RID: номер файла, страницы и строки на странице.

```text
IX_Orders_CustomerId (leaf)       PK_Orders (leaf = строки таблицы)
CustomerId │ OrderId              стр. │ OrderId │ CustomerId │ Total
    17     │  1042   ──────────▶    3  │  1042   │     17     │ 99.90
    17     │  5310   ──────────▶   14  │  5310   │     17     │ 12.00
    18     │   311   ──────────▶    1  │   311   │     18     │ 45.00
```

Колонки clustered key уже лежат в любом nonclustered index. Запрос `SELECT OrderId FROM dbo.Orders WHERE CustomerId = 17` целиком отвечается из `IX_Orders_CustomerId`, и в таблицу ходить не нужно.

### Clustered Key Choice

Раз clustered key лежит в каждой строке каждого nonclustered index, от его выбора зависят все индексы таблицы. Главные свойства хорошего ключа:

| Свойство | Почему важно |
|---|---|
| Узкий | ключ копируется в каждый nonclustered index |
| Уникальный | иначе SQL Server сам добавит к ключу скрытые 4 байта |
| Растущий | новые строки идут в конец, без вставок в середину |
| Неизменяемый | смена ключа переписывает строку во всех индексах |

Всем четырём свойствам отвечает `int` или `bigint` из `IDENTITY`. GUID из `NEWID()` проигрывает сразу дважды. Он занимает 16 байт вместо 8 у `bigint`, и эти лишние байты повторяются в каждом индексе таблицы. А его значения случайны, поэтому каждая новая строка попадает в середину дерева, на уже заполненную страницу.

Тогда движок делает page split — делит страницу на две, и обе остаются заполненными примерно наполовину:

```text
вставка ключа 7c… в полную страницу

до:     [ 3a… │ 5f… │ 81… │ 9d… │ b2… │ e4… ]   заполнена на 100%

после:  [ 3a… │ 5f… │ 7c… │ 81… ]   [ 9d… │ b2… │ e4… ]
         ~половина                   ~половина, новая страница
```

Таблица занимает больше страниц, чем нужно, а каждая такая вставка пишет больше. Если GUID нужен как primary key, constraint объявляют `NONCLUSTERED`, а clustered index строят по `IDENTITY`.

Против page splits есть fill factor — доля заполнения leaf-страниц при создании и rebuild индекса. Microsoft советует оставлять 100 и уменьшать его только для индексов с частыми page splits, например со случайным GUID в первой колонке.

## Key Lookup and Covering Index

Если nonclustered index нашёл строки, но в нём нет всех колонок запроса, недостающие движок достаёт из таблицы. Для каждой найденной строки он делает отдельный seek по clustered index — это Key Lookup.

Lookups обычно читают страницы вразброс, как стрелки на схеме выше. На десяти строках это незаметно, а на ста тысячах выходит сто тысяч отдельных спусков по дереву.

Убирает lookup covering index — индекс, в котором есть все колонки запроса. Колонки, нужные только в `SELECT`, добавляют через `INCLUDE`: они хранятся только на leaf level и не входят в ключ.

```sql
-- индекс по (CustomerId): Index Seek + Key Lookup за CreatedAt и Total
SELECT OrderId, CreatedAt, Total
FROM dbo.Orders
WHERE CustomerId = @customerId;

CREATE INDEX IX_Orders_CustomerId_Covering
    ON dbo.Orders (CustomerId) INCLUDE (CreatedAt, Total);
-- теперь только Index Seek: OrderId лежит в индексе как clustered key
```

Колонки из `WHERE`, `JOIN` и `ORDER BY` идут в ключ, потому что по ним индекс ищет и сортирует. Колонки, которые запрос только возвращает, идут в `INCLUDE`, ведь на порядок они не влияют. Зато там допустимы типы, которые в ключ не берут, например `nvarchar(max)`.

Covering ломается от лишних колонок. `SELECT *` или загрузка целой сущности в EF Core просит все колонки таблицы, и lookup возвращается. Проекция через `Select` в нужные поля оставляет запрос в пределах индекса.

## Composite Index Key Order

Составной индекс отсортирован по первой колонке, а внутри одинаковых значений первой — по второй. Поэтому seek работает только по началу ключа.

```text
IX_Orders_Customer_Created (CustomerId, CreatedAt)

CustomerId │ CreatedAt  │ OrderId
    17     │ 2026-01-03 │  1042
    17     │ 2026-02-11 │  5310
    18     │ 2025-12-30 │   311
    18     │ 2026-03-01 │  7002
```

Значения `CreatedAt` упорядочены только внутри одного `CustomerId`. Поэтому искать по второй колонке индекс может, только когда первая задана равенством:

| Условие | Что делает индекс |
|---|---|
| `CustomerId = 17` | seek по первой колонке |
| `CustomerId = 17 AND CreatedAt >= '2026-01-01'` | seek по обеим колонкам |
| `CustomerId > 17 AND CreatedAt >= '2026-01-01'` | seek по `CustomerId`, а `CreatedAt` проверяется построчно |
| `CreatedAt >= '2026-01-01'` | seek невозможен: scan или другой индекс |

Отсюда правило: колонки, которые сравнивают через `=`, ставят первыми, а колонку с диапазоном — после них. В свойствах Index Seek это видно сразу: в Seek Predicates попадает то, что сузило поиск, а в Predicate — то, что проверялось на каждой прочитанной строке.

Тот же порядок работает и для сортировки. Запрос `WHERE CustomerId = @id ORDER BY CreatedAt DESC` получает строки из этого индекса уже упорядоченными, и оператор Sort из плана пропадает. Направление не важно: движок умеет читать индекс в обе стороны.

## Sargability

Seek возможен, только если условие превращается в диапазон ключей дерева. Такое условие называют sargable, от search argument. Сравнения `=`, `>`, `<`, `BETWEEN`, `IN` и `LIKE 'abc%'` sargable: движок знает, с какого ключа начать и где остановиться.

Функция или арифметика над колонкой обычно это ломают. Индекс отсортирован по самим значениям `CreatedAt`, а не по `YEAR(CreatedAt)`, поэтому движку приходится вычислять выражение для каждой строки, то есть делать scan. `LIKE` с `%` в начале тоже не даёт seek: индекс упорядочен по первым символам, а они неизвестны.

| ❌ scan | ✅ seek |
|---|---|
| `YEAR(CreatedAt) = 2026` | `CreatedAt >= '2026-01-01' AND CreatedAt < '2027-01-01'` |
| `Total + 10 > 100` | `Total > 90` |
| `LastName LIKE '%son'` | `LastName LIKE 'Smi%'` |

Лечится всё одинаково: условие переписывают так, чтобы колонка осталась голой, а вычисления ушли на сторону константы или параметра. Та же ловушка прячется в LINQ: EF Core переводит `o.CreatedAt.Year == 2026` в `DATEPART(year, [o].[CreatedAt]) = 2026`, и индекс по `CreatedAt` не помогает. Диапазон `o.CreatedAt >= from && o.CreatedAt < to` даёт sargable SQL.

## Selectivity

Даже sargable-условие не гарантирует seek. Оптимизатор оценивает, сколько строк пройдёт фильтр, и выбирает самый дешёвый план. Доля строк, которую оставляет условие, называется selectivity: чем меньше строк остаётся, тем условие селективнее и тем выгоднее индекс.

Сильнее всего это видно, когда индекс не покрывает запрос. Пусть в `Orders` миллион строк, а `WHERE Status = 1` проходят 40% из них:

```text
Index Seek по IX_Orders_Status + Key Lookup:
  400 000 спусков по clustered index, страницы вразброс

Clustered Index Scan:
  все страницы таблицы подряд, один проход
```

Оптимизатор выберет scan, и индекс по `Status` будет стоять без дела, хотя обновляется на каждой записи в таблицу. Поэтому индекс без покрытия по колонке с парой значений обычно бесполезен. Covering index снимает выбор: seek без lookup выгоден и на большой доле строк, потому что читает подряд узкий индекс вместо таблицы.

Число строк оптимизатор оценивает по статистике — распределению значений в колонке. Устаревшая статистика даёт неверную оценку, и тогда индекс пропускается там, где нужен, или берётся там, где lookups убивают запрос. На маленьких таблицах индекс тоже часто не используется: прочитать пару страниц подряд дешевле, чем спускаться по дереву.

## Index Overhead

Каждый индекс — это копия части таблицы, и движок держит её в актуальном состоянии на каждой записи. `INSERT` и `DELETE` меняют все индексы таблицы. `UPDATE` трогает только индексы, в которых есть изменённая колонка, поэтому колонка, попавшая в десяток индексов, на каждом `UPDATE` обходится в десяток лишних записей, и каждая из них идёт ещё и в transaction log.

Платим не только временем записи:

- **Место.** Индекс занимает страницы на диске и в каждом backup.
- **Память.** Страницы индексов кэшируются в той же памяти, что и данные, и вытесняют их.

Поэтому индекс заводят под конкретные частые запросы, а не на всякий случай, и время от времени проверяют, работает ли он. `sys.dm_db_index_usage_stats` считает, сколько раз индекс читали и сколько раз обновляли:

```sql
SELECT OBJECT_NAME(s.object_id) AS table_name, i.name AS index_name,
       s.user_seeks, s.user_scans, s.user_lookups, s.user_updates
FROM sys.dm_db_index_usage_stats AS s
JOIN sys.indexes AS i
    ON i.object_id = s.object_id AND i.index_id = s.index_id
WHERE s.database_id = DB_ID()
ORDER BY s.user_updates DESC;
```

Индекс с нулём seeks, scans и lookups и тысячами updates — кандидат на удаление. Счётчики обнуляются при перезапуске SQL Server, поэтому смотрят их после долгой работы, когда успели пройти и редкие запросы вроде месячных отчётов. Уникальный индекс не удаляют, даже если его не читают: он защищает данные от дубликатов.

### Fragmentation and Rebuild

Перестраивать индексы по расписанию и по фиксированным порогам фрагментации Microsoft не советует. Ускорение после rebuild часто даёт не уплотнение страниц, а свежая статистика: обычный rebuild пересчитывает её по всем строкам, и планы перекомпилируются. Того же обычно добиваются через `UPDATE STATISTICS`, а это минуты вместо часов.

Само состояние индекса показывает `sys.dm_db_index_physical_stats`. Page density говорит, насколько заполнены страницы: после page splits она падает. Fragmentation говорит, насколько порядок страниц расходится с порядком ключей. Чаще вредит низкая page density: те же данные занимают больше страниц, а значит, больше чтений и памяти.

Если обслуживание всё-таки нужно, есть две команды:

| | `REORGANIZE` | `REBUILD` |
|---|---|---|
| Что делает | переупорядочивает и уплотняет leaf level | строит индекс заново, все уровни |
| Прерывание | сделанная работа сохраняется | обычный rebuild откатывается |
| Статистика | не обновляет | обновляет |

## Key Takeaways

- Clustered и nonclustered индекс — B+ tree из страниц по 8 KB: seek спускается за несколько страниц, scan читает весь leaf level.
- Clustered index — сама таблица, поэтому он один. `PRIMARY KEY` по умолчанию создаёт clustered index, `UNIQUE` — nonclustered.
- Nonclustered index хранит ключ и row locator: clustered key или RID у heap. Поэтому clustered key должен быть узким, уникальным, растущим и неизменяемым.
- Не хватает колонок — на каждую строку идёт Key Lookup. Covering index через `INCLUDE` его убирает.
- В составном индексе колонки с равенством идут первыми, колонка с диапазоном — после них.
- Функция над колонкой и `LIKE '%…'` обычно дают scan. Индекс без покрытия на условии, которое отбирает много строк, — тоже.
- Каждый индекс платит на каждой записи, местом и памятью. Неиспользуемые находят через `sys.dm_db_index_usage_stats`.
- Rebuild часто помогает за счёт свежей статистики; сначала пробуют `UPDATE STATISTICS`.

## Questions

> [!qard]- Чем clustered index отличается от nonclustered?
> Clustered index — сама таблица: его leaf хранит строки, отсортированные по ключу. Nonclustered — отдельное дерево с ключом и row locator, по которому движок идёт за строкой в таблицу.

> [!qard]- Почему clustered index на таблице может быть только один?
> Он задаёт порядок самих строк таблицы, а упорядочить строки можно только одним способом.

> [!qard]- Что такое Key Lookup и как от него избавиться?
> Это seek по clustered index за колонками, которых нет в nonclustered index, по разу на каждую найденную строку. Убирают его covering index: недостающие колонки добавляют в `INCLUDE` или перестают их выбирать.

> [!qard]- Почему запрос не использует существующий индекс?
> Условие не sargable, например функция над колонкой или `LIKE '%…'`, или оно отбирает так много строк, что scan дешевле lookups. Ещё оценка числа строк может быть неверной из-за устаревшей статистики.

> [!qard]- Как выбрать порядок колонок в составном индексе?
> Сначала колонки, которые сравнивают через `=`, потом колонка с диапазоном. Seek работает только по началу ключа, а колонка после диапазона проверяется построчно.

> [!qard]- Чем плох GUID из `NEWID()` в роли clustered key?
> Его 16 байт копируются в каждый nonclustered index, а случайные значения вставляют строки в середину дерева и вызывают page splits.

> [!qard]- Почему не создать индекс на каждую колонку?
> `INSERT` и `DELETE` обновляют все индексы, `UPDATE` — все индексы с изменённой колонкой, плюс место и память. А индекс без покрытия на условии, которое отбирает много строк, оптимизатор часто не возьмёт: scan дешевле lookups.

> [!qard]- Чем `REBUILD` отличается от `REORGANIZE`?
> Reorganize легче и уплотняет только leaf level. Rebuild строит индекс заново и обновляет статистику, а эффект часто даёт именно статистика, которую дешевле обновить отдельно.

## References

- [Index architecture and design guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-index-design-guide)
- [Maintain indexes optimally — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/reorganize-and-rebuild-indexes)
- [Showplan logical and physical operators reference — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/showplan-logical-and-physical-operators-reference)
- [sys.dm_db_index_usage_stats — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/system-dynamic-management-views/sys-dm-db-index-usage-stats-transact-sql)
- [Pages and extents architecture guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/pages-and-extents-architecture-guide)
- [Specify fill factor for an index — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/indexes/specify-fill-factor-for-an-index)
- [Function mappings of the SQL Server provider — EF Core](https://learn.microsoft.com/en-us/ef/core/providers/sql-server/functions)
- [Craig Freedman: Bookmark Lookup — Microsoft archive](https://learn.microsoft.com/en-us/archive/blogs/craigfr/bookmark-lookup)
- [Craig Freedman: Seek Predicates — Microsoft archive](https://learn.microsoft.com/en-us/archive/blogs/craigfr/seek-predicates)
