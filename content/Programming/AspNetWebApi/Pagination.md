---
publish: true
title: Pagination
created: 2026-12-10
modified: 2026-12-15T14:59:04.322Z
published: 2026-12-15T14:59:04.322Z
tags:
  - api-design
  - performance
  - ef-core
  - postgresql
summary: "Offset pagination (Skip/Take) против keyset (cursor): почему глубокий OFFSET медленный, зачем уникальный tiebreaker, как устроен opaque-курсор и сколько стоит totalCount."
status: done
order: 12
prereqs:
  - "[[Indexes]]"
  - "[[Model Binding]]"
---

> [!summary]
> Pagination отдаёт большой список кусками. Offset (`Skip`/`Take`) простой и умеет «перейти на страницу 37», но база обрабатывает все пропущенные строки, а вставки сдвигают страницы. Keyset (cursor) продолжает с ключа последней строки по индексу, зато номеров страниц у него нет.
> От этого выбора зависит, выдержит ли `GET /orders` ночной экспорт на миллионы строк.

## Offset Pagination

Как сделать `GET /orders?page=3&pageSize=20`?

Самый простой способ — offset: пропустить `(page - 1) * pageSize` строк и взять следующие `pageSize`. В EF Core это `Skip` и `Take`, в SQL — `OFFSET` и `LIMIT`. На SQL Server тот же запрос пишется как `OFFSET … ROWS FETCH NEXT … ROWS ONLY`.

Без `ORDER BY` страницы случайные. Реляционная база по умолчанию не сортирует, даже по primary key. `LIMIT` без `ORDER BY` возвращает непредсказуемый набор строк. Для `Skip`/`Take` без `OrderBy` в EF Core есть warning-событие `RowLimitingOperationWithoutOrderByWarning`.

Endpoint для админки магазина. Параметры собирает `[AsParameters]` (.NET 7+), валидация `pageSize` — в [[Model Binding]]:

```csharp
public record OrderPageQuery(int Page = 1, int PageSize = 20);

app.MapGet("/orders", async ([AsParameters] OrderPageQuery q, OrdersDbContext db, CancellationToken ct) =>
{
    var page = Math.Max(q.Page, 1);
    var pageSize = Math.Clamp(q.PageSize, 1, 100);

    var items = await db.Orders
        .AsNoTracking()
        .OrderByDescending(o => o.CreatedAt)
        .ThenByDescending(o => o.Id)
        .Skip((page - 1) * pageSize) // сколько строк пропустить
        .Take(pageSize)              // ≈ ORDER BY ... LIMIT ... OFFSET ...
        .ToListAsync(ct);

    return new { items, page, pageSize };
});
```

Клиент получает `{ items, page, pageSize }` и может перейти на любую страницу. Ради этого offset и выбирают.

## Why OFFSET Is Slow

Почему первая страница грузится за миллисекунды, а страница 5000 — за секунды?

База не умеет прыгнуть сразу на строку 100 000. Строки, пропущенные `OFFSET`, всё равно вычисляются на сервере. Нагрузка растёт с числом пропущенных строк.

Это как искать страницу 5000 в книге, перелистывая каждую страницу, вместо того чтобы открыть закладку. Для `OFFSET 100000 LIMIT 20` база проходит строки в порядке сортировки, отбрасывает первые 100 000 и отдаёт следующие 20.

Индекс по колонке сортировки избавляет от сортировки всей таблицы. Но пропущенные строки база обрабатывает и с ним.

Человек редко уходит дальше десятой страницы. Глубокие страницы запрашивают экспорт, синхронизация и скрейперы. Как читать план такого запроса — в [[Query Plans]].

## Stable Ordering

Почему один заказ показался на двух страницах, а другой — ни на одной?

Первая причина — ties. `ORDER BY CreatedAt` не уникален: у двух заказов бывает одна и та же дата. Порядок среди равных значений может отличаться между двумя запросами, и строки теряются на границе страниц. Лечится unique tiebreaker: в конец сортировки добавляют `Id`.

Разница — одна строка:

```csharp
// ❌ BAD: заказы с одинаковым CreatedAt приходят в разном порядке от запроса к запросу
var unstable = db.Orders.OrderByDescending(o => o.CreatedAt);

// ✅ GOOD: Id уникален, порядок полный
var stable = db.Orders.OrderByDescending(o => o.CreatedAt)
                      .ThenByDescending(o => o.Id);
```

Вторая причина — drift. Между запросами страницы 1 и страницы 2 пришёл новый заказ. Все строки сдвинулись на одну позицию вниз, и последний заказ страницы 1 приходит ещё раз. Удаление работает наоборот: результат «сдвигается вверх», и одна строка пропадает.

Так выглядит drift при вставке:

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant D as DB
    C->>A: GET /orders?page=1&pageSize=20
    A->>D: OFFSET 0 LIMIT 20
    D-->>C: заказы 1..20
    Note over D: пришёл новый заказ, все строки сдвинулись на 1
    C->>A: GET /orders?page=2&pageSize=20
    A->>D: OFFSET 20 LIMIT 20
    D-->>C: заказ 20 ещё раз, потом 21..39
```

Offset drift не лечит: страница адресуется позицией, а позиции двигаются. SQL Server гарантирует стабильные страницы, только если данные не меняются (или все запросы идут в одной snapshot/serializable транзакции) и колонки `ORDER BY` уникальны.

Правило: ключ сортировки уникален, не меняется, и порядок полный.

## Keyset Pagination

Как листать без `OFFSET`?

Идея: запомнить ключ последней строки страницы и попросить «следующие 20 после неё». Строки пропускает `WHERE`, а не offset. Другие названия — seek и cursor pagination.

В PostgreSQL это row-value comparison плюс composite index:

```sql
CREATE INDEX ix_orders_created_id ON orders (created_at DESC, id DESC);

SELECT id, customer_id, total, created_at
FROM orders
WHERE (created_at, id) < ($1, $2)   -- $1, $2: created_at и id последней строки
ORDER BY created_at DESC, id DESC
LIMIT 21;                           -- pageSize + 1
```

`(created_at, id) < ($1, $2)` сравнивает слева направо: сначала `created_at`, а при равенстве — `id`. Это тот же порядок, что в `ORDER BY`, поэтому следующая страница начинается ровно там, где закончилась предыдущая.

Запросу нужен индекс, который совпадает с `ORDER BY`. С ним база встаёт на позицию курсора и читает следующие 21 запись, не трогая пропущенные строки. Использует ли запрос индекс, проверяют через `EXPLAIN` — [[Query Plans]]. Как устроен composite index — в [[Indexes]].

Страница адресуется значением, а не позицией. Вставки и удаления позади курсора следующую страницу не сдвигают. Строки впереди курсора, которые меняются во время листания, по-прежнему появляются или пропадают.

EF Core не умеет выражать row values в LINQ. Поэтому в коде пишут развёрнутый предикат, как в документации:

```csharp
public record OrderCursor(DateTimeOffset CreatedAt, long Id, string Sort = "created_desc", string? Status = null);

IQueryable<Order> query = db.Orders.AsNoTracking();
if (cursor is { } c)
    query = query.Where(o => o.CreatedAt < c.CreatedAt
        || (o.CreatedAt == c.CreatedAt && o.Id < c.Id)); // «после» курсора в порядке DESC

var rows = await query
    .OrderByDescending(o => o.CreatedAt)
    .ThenByDescending(o => o.Id)
    .Take(pageSize + 1)
    .ToListAsync(ct);

var hasNext = rows.Count > pageSize;
var items = rows.Take(pageSize).ToList();
```

Npgsql (7.0+) умеет и настоящий row value: `EF.Functions.LessThan(ValueTuple.Create(o.CreatedAt, o.Id), ValueTuple.Create(c.CreatedAt, c.Id))` переводится в `(a, b) < (c, d)`.

Назад: знак сравнения и `ORDER BY` переворачивают, курсор берут с первой строки, результат разворачивают в памяти.

Цена: перейти на страницу 37 нельзя, номеров страниц нет. Каждой сортировке нужен свой индекс и свой формат курсора.

## Cursor Encoding

Что отдавать клиенту в качестве курсора и почему не просто `lastId`?

Ответ выглядит как `{ items, nextCursor }`. На последней странице `nextCursor` равен `null`.

Чтобы узнать, есть ли следующая страница, читают `pageSize + 1` строк. Пришла лишняя строка — следующая страница есть. Саму лишнюю строку клиенту не отдают.

Курсор opaque: это base64url от ключей последней строки, плюс сортировка и фильтр, к которым он относится. Клиент возвращает строку как есть и не разбирает её. Поэтому сервер может поменять формат курсора, не ломая клиентов. Голый `?afterId=123` привязывает клиента к одному ключу, а сортировке по дате нужны два.

`Base64Url` встроен в .NET 9+ без пакетов: он заменяет `+` и `/` на `-` и `_`, и строку можно класть в URL:

```csharp
using System.Buffers.Text;
using System.Text.Json;

static string EncodeCursor(OrderCursor cursor) =>
    Base64Url.EncodeToString(JsonSerializer.SerializeToUtf8Bytes(cursor));

static OrderCursor? DecodeCursor(string token)
{
    try
    {
        return JsonSerializer.Deserialize<OrderCursor>(Base64Url.DecodeFromChars(token));
    }
    catch (Exception e) when (e is FormatException or JsonException)
    {
        return null; // битый base64 или JSON: endpoint вернёт 400
    }
}
```

Битый курсор (не base64 или не JSON) — это 400 через `TypedResults.BadRequest()`. Base64 не защищает от правки: изменённый, но валидный курсор пройдёт. Если ключи нельзя показывать или менять, курсор защищают `IDataProtector.Protect`; `Unprotect` на изменённых данных бросает `CryptographicException` → 400.

## Total Count

Нужен ли `totalCount` в ответе на список?

`totalCount` — это второй запрос `COUNT(*)` с тем же фильтром. Он читает все подходящие строки и бывает дороже самой страницы. В PostgreSQL `count(*)` медленный из-за MVCC: база проходит все строки, чтобы проверить их видимость. Про MVCC — [[Locking and MVCC]].

Что дать вместо точного числа:

- `hasNext` из `pageSize + 1`;
- примерное число строк всей таблицы (без фильтра) из `pg_class.reltuples`, актуальное на последний `VACUUM` или `ANALYZE`;
- закэшированный count;
- отдельный `/orders/count`, который UI вызывает, только когда число нужно.

Ленте с infinite scroll total не нужен. Админке со «страница 7 из 120» нужен, и там offset вместе с count — нормальный выбор.

## Offset vs Keyset

Что выбрать для нового API списка? Ленте, экспорту и публичному API подходит keyset, админке с номерами страниц — offset. Гибрид тоже работает: keyset для next/previous, offset для прыжка на страницу.

| | Offset | Keyset |
|---|---|---|
| Глубокие страницы | обрабатывает все пропущенные строки | встаёт на курсор по индексу |
| Прыжок на страницу N | да | нет |
| Номера страниц, total | естественно | нет, только `hasNext` |
| Вставки и удаления позади курсора | сдвигают страницы | не влияют |
| Индекс на каждую сортировку | желателен | обязателен |
| Сложность | `Skip`/`Take` | предикат, курсор, кодирование |
| Типичное место | админка, грид | лента, экспорт, публичный API |

## Pitfalls & Trade-offs

1. **Неограниченный `pageSize`.** Запрос `?pageSize=100000` тянет полтаблицы в память API. Значение зажимают (`Math.Clamp(q.PageSize, 1, 100)`) или отвечают 400. Где это валидировать — [[Model Binding]].
2. **Keyset по изменяемой или nullable колонке.** Список отсортирован по `UpdatedAt`, клиент листает, а заказ обновили. Заказ переехал на уже прочитанную страницу и не попадёт к клиенту вовсе. Если в паре значений есть `NULL`, row comparison даёт unknown, и строка выпадает из `WHERE`. Берут неизменяемую колонку плюс `Id`, `NOT NULL` или `COALESCE` с индексом по тому же выражению.
3. **Курсор не привязан к сортировке и фильтру.** Клиент переключил `?status=Shipped`, но прислал старый курсор. Сервер продолжает другой список с чужого ключа и отдаёт не ту страницу. Сортировку и фильтр кладут в курсор и при несовпадении отвечают 400.
4. **Смешанные направления** (`CreatedAt DESC, Total ASC`). Одно row-value сравнение уже не подходит: у каждой колонки свой знак, и предикат расписывают по колонкам. Индекс тоже нужен со смешанными направлениями, например `(created_at DESC, total ASC)`.
5. **Trade-off: keyset vs offset.** Получаешь: глубокая страница не читает пропущенные строки, а изменения позади курсора не сдвигают выдачу. Платишь: нет прыжка на страницу, нет дешёвого точного total. На каждую сортировку нужны индекс и формат курсора, а фронтенд хранит токены вместо номеров.

## In Production

Иллюстративный сценарий, не benchmark. Ночной экспорт в бухгалтерию читает 3 млн заказов через `page=1..N` с `pageSize=1000`. Первые страницы занимают миллисекунды, последние — секунды: каждая страница заново проходит все строки перед собой. Суммарный объём прочитанного растёт квадратично от числа страниц, и job идёт часами.

Экспорт наползает на утреннюю нагрузку. CPU базы растёт, p99 latency API тоже. Заказы, созданные во время экспорта, сдвигают offset, и бухгалтерия получает дубли.

Исправление — keyset-цикл по `(CreatedAt, Id)` с composite index. Каждая страница начинается с последнего ключа, а job укладывается в минуты. Экспорт идёт по возрастанию: при DESC заказы, созданные во время экспорта, оказались бы позади курсора и пропали, а при ASC новые строки ложатся в конец.

```csharp
// ❌ BAD: страница N проходит N × 1000 строк, новые заказы сдвигают offset
for (var page = 1; ; page++)
{
    var batch = await db.Orders.AsNoTracking()
        .OrderByDescending(o => o.CreatedAt).ThenByDescending(o => o.Id)
        .Skip((page - 1) * 1000).Take(1000)
        .ToListAsync(ct);
    if (batch.Count == 0) break;
    await accounting.ExportOrdersAsync(batch, ct);
}

// ✅ GOOD: ASC, следующая страница начинается после последнего ключа
OrderCursor? last = null;
while (true)
{
    IQueryable<Order> query = db.Orders.AsNoTracking();
    if (last is { } c)
        query = query.Where(o => o.CreatedAt > c.CreatedAt
            || (o.CreatedAt == c.CreatedAt && o.Id > c.Id));

    var batch = await query
        .OrderBy(o => o.CreatedAt).ThenBy(o => o.Id)
        .Take(1000)
        .ToListAsync(ct);
    if (batch.Count == 0) break;

    await accounting.ExportOrdersAsync(batch, ct);
    last = new OrderCursor(batch[^1].CreatedAt, batch[^1].Id, "created_asc"); // ключ последней строки
}
```

## Questions

> [!qard]- Offset или keyset pagination — когда что выбрать?
> Offset — когда нужны номера страниц и прыжок на страницу N: админка, грид с «7 из 120».
> Keyset — для ленты, экспорта и публичного API: глубокие страницы не обрабатывают пропущенные строки, а вставки позади курсора не дают дублей.
> Компромисс — гибрид: keyset для next/previous, offset для прыжка.

> [!qard]- Почему `OFFSET 100000` медленный, даже если есть индекс на колонке сортировки?
> Индекс убирает сортировку, но не даёт прыгнуть на позицию 100 000.
> База проходит пропущенные строки по порядку и выбрасывает их, так что цена растёт с номером страницы.
> Keyset заменяет позицию на значение: `WHERE (created_at, id) < (...)` начинает чтение индекса сразу с курсора.

> [!qard]- Как сделать keyset pagination, если сортировка по неуникальному полю, например по дате?
> Добавить уникальный tiebreaker: `ORDER BY created_at DESC, id DESC`, курсор хранит обе колонки.
> Предикат сравнивает пару: дата меньше или дата равна и `id` меньше.
> Под это нужен composite index `(created_at, id)`. Колонки должны быть `NOT NULL`, иначе сравнение с `NULL` даёт unknown.

> [!qard]- Почему курсор должен быть opaque, а не просто `?afterId=123`?
> Клиент не должен знать, из чего сделан курсор. Тогда сервер может перейти с одного ключа на `(date, id)` или добавить фильтр в курсор без ломающего изменения API.
> В курсор кладут ключи, сортировку и фильтр, кодируют в base64url; битый курсор → 400. От подделки защищает только Data Protection (подпись + шифрование).

> [!qard]- Клиент просит `totalCount` для таблицы на 50 млн строк. Что ответишь?
> Сначала спрошу, зачем он нужен. Для infinite scroll хватит `hasNext`.
> Точный `COUNT(*)` в PostgreSQL проверяет видимость каждой подходящей строки и на каждом запросе может стоить дороже самой страницы.
> Варианты: оценка из `reltuples`, закэшированное число или отдельный `/count`, который UI вызывает редко.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Indexes]]
- [[Query Plans]]
- [[SQL Basics]]
- [[EF Core Performance]]
- [[Model Binding]]
- [[Async Streams]]
- [[Output Caching]]
- [[Locking and MVCC]]

## References

- [EF Core: Pagination](https://learn.microsoft.com/en-us/ef/core/querying/pagination)
- [PostgreSQL: LIMIT and OFFSET](https://www.postgresql.org/docs/current/queries-limit.html)
- [PostgreSQL: Row and Array Comparisons](https://www.postgresql.org/docs/current/functions-comparisons.html)
- [PostgreSQL: Indexes and ORDER BY](https://www.postgresql.org/docs/current/indexes-ordering.html)
- [PostgreSQL Wiki: Slow Counting](https://wiki.postgresql.org/wiki/Slow_Counting)
- [PostgreSQL: Row Estimation Examples](https://www.postgresql.org/docs/current/row-estimation-examples.html)
- [SQL Server: ORDER BY clause (OFFSET / FETCH)](https://learn.microsoft.com/en-us/sql/t-sql/queries/select-order-by-clause-transact-sql)
- [Npgsql EF Core: Row value translations](https://www.npgsql.org/efcore/mapping/translations.html)
- [Npgsql EF Core 7.0 release notes](https://www.npgsql.org/efcore/release-notes/7.0.html)
- [pgsql-hackers: row compares and keyset pagination](https://www.postgresql.org/message-id/CAH2-Wz%3DdCBTZk%2Ba%3DR1q8tm7MdPshPZiuugRdcZx57KetJRK26A%40mail.gmail.com)
- [.NET API: System.Buffers.Text.Base64Url](https://learn.microsoft.com/en-us/dotnet/api/system.buffers.text.base64url)
- [.NET API: DataProtectionCommonExtensions.Unprotect](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.dataprotection.dataprotectioncommonextensions.unprotect)
