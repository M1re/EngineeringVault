---
title: "Transactions and Isolation Levels"
summary: "Что гарантирует транзакция в SQL Server и как: transaction log, блокировки и версии строк. Какие аномалии чтения допускает каждый isolation level, почему NOLOCK опасен и как правильно открывать транзакции из ADO.NET, EF Core и TransactionScope."
tags: [sql, transactions, isolation-levels, acid, locking, sql-server]
format: focused
status: in-progress
publish: true
order: 11
created: 2026-12-10
---

> [!summary]
> Транзакция в SQL Server выполняется целиком или не выполняется вовсе, а transaction log делает это надёжным даже при падении сервера. Isolation level решает, что транзакция увидит из чужой работы: строгие уровни дольше держат блокировки, а row versioning вместо ожидания отдаёт reader старую версию строки. Из .NET транзакцию открывают через `SqlTransaction`, EF Core или `TransactionScope`, и у каждого способа свои ловушки.

## ACID and the Transaction Log

Транзакция — группа команд, которая выполняется целиком или не выполняется совсем, и держится это на transaction log. Каждое изменение сначала попадает в лог и только потом в файл данных, а `COMMIT` отвечает клиенту «OK» лишь после того, как лог транзакции лёг на диск.

От транзакции ждут четырёх свойств, по первым буквам ACID. Atomicity и durability держатся на логе, consistency — на constraints, которые транзакция не может нарушить, а isolation — на блокировках или версиях строк, о них ниже.

Порядок «сначала лог» называется write-ahead logging (WAL): изменённые данные никогда не уходят на диск раньше своей записи в логе. Когда именно они туда уйдут, для надёжности уже не важно, поэтому SQL Server может записать их позже.

```mermaid
sequenceDiagram
    participant App
    participant SQL as SQL Server
    participant Log as Лог на диске
    participant Data as Файл данных
    App->>SQL: UPDATE
    Note over SQL: изменение в памяти
    App->>SQL: COMMIT
    SQL->>Log: записать лог на диск
    SQL-->>App: OK
    SQL->>Data: данные позже
```

Если сервер упал, при старте SQL Server читает лог: закоммиченные изменения, которые не успели попасть в файл данных, накатывает заново, а незакоммиченные откатывает. `ROLLBACK` работает по тем же записям, только проходит их в обратном порядке.

Без `BEGIN TRAN` каждая команда сама по себе транзакция. Поэтому цикл из 10 000 `INSERT` без общей транзакции 10 000 раз ждёт записи лога на диск, а в одной транзакции ждёт один раз, на `COMMIT`. Скорость диска с логом — это и есть скорость ваших коммитов.

### XACT_ABORT

У atomicity есть дыра: ошибка внутри транзакции не обязательно её откатывает. При `SET XACT_ABORT OFF`, а это значение по умолчанию, многие runtime-ошибки откатывают только упавшую команду, и транзакция продолжается. Дойдёт код до `COMMIT` — половина работы сохранится.

```sql
BEGIN TRAN;
INSERT INTO OrderLines (OrderId, ProductId) VALUES (1, 10);
INSERT INTO OrderLines (OrderId, ProductId) VALUES (1, 999); -- нет такого товара: ошибка FK
INSERT INTO OrderLines (OrderId, ProductId) VALUES (1, 11);
COMMIT; -- XACT_ABORT OFF: две строки из трёх сохранены
```

Некоторые ошибки откатывают всю транзакцию и при `OFF`, но полагаться на это нельзя. С `SET XACT_ABORT ON` любая runtime-ошибка откатывает транзакцию целиком. Поэтому хранимые процедуры с транзакциями начинают с `SET XACT_ABORT ON`.

## Read Anomalies

Пока транзакции идут параллельно, одна может наткнуться на чужую незаконченную или только что закоммиченную работу. Такие эффекты называют аномалиями:

- **Dirty read** — транзакция читает изменение, которое другая ещё не закоммитила. Если та откатится, прочитанного значения в базе никогда не было.
- **Non-repeatable read** — транзакция дважды читает одну строку и получает разные значения: между чтениями другая транзакция её изменила. Проверка остатка в начале и списание в конце работают с разными числами.
- **Phantom read** — повторный запрос с тем же `WHERE` возвращает новые строки: другая транзакция их вставила. Итог в отчёте перестаёт сходиться со списком строк под ним.
- **Lost update** — две транзакции читают одно значение, обе считают от него новое и записывают. Вторая запись затирает первую.

Lost update дороже всех обходится в продакшене, потому что ничего не падает. Два покупателя берут последний товар:

```text
время  Транзакция A           Транзакция B
t1     SELECT Stock → 5
t2                            SELECT Stock → 5
t3     UPDATE Stock = 4
t4     COMMIT
t5                            UPDATE Stock = 4   ← продажа A потеряна
t6                            COMMIT
```

Продано два товара, а остаток уменьшился на один. Под READ COMMITTED, уровнем по умолчанию, это проходит молча: каждое чтение видит только закоммиченное, но между `SELECT` и `UPDATE` строку никто не держит. Самое простое исправление — не читать отдельно, а посчитать новое значение в самом `UPDATE`:

```sql
UPDATE Products SET Stock = Stock - 1
WHERE Id = 7 AND Stock > 0; -- 0 строк: товар закончился
```

`UPDATE` держит lock на строке до конца транзакции, поэтому второй такой же запрос ждёт первый и вычитает уже из нового значения.

## Isolation Levels

Isolation level решает, какие аномалии транзакция готова терпеть. Чем строже уровень, тем дольше транзакция держит блокировки и тем чаще другие запросы её ждут.

Классически SQL Server строит уровни на блокировках. Reader берёт на строку shared lock, коротко S. Writer берёт exclusive lock, коротко X. Эти два lock несовместимы: пока на строке висит X, прочитать её с S нельзя, и наоборот. Уровни отличаются тем, сколько держится S:

| Уровень | S lock на прочитанное | Dirty read | Non-repeatable read | Phantom | Lost update |
|---|---|---|---|---|---|
| READ UNCOMMITTED | не берётся | да | да | да | да |
| READ COMMITTED | снят после чтения строки | нет | да | да | да |
| REPEATABLE READ | до конца транзакции | нет | нет | да | нет |
| SERIALIZABLE | до конца + диапазон ключей | нет | нет | нет | нет |

По умолчанию SQL Server работает в READ COMMITTED.

REPEATABLE READ спасает от lost update грубо. Обе транзакции держат S на прочитанной строке до конца, и для `UPDATE` каждой нужно, чтобы другая сняла свой S. Это deadlock, и SQL Server откатывает одну из транзакций, чтобы его разорвать:

```text
время  Транзакция A              Транзакция B
t1     SELECT Stock → 5  (S)
t2                               SELECT Stock → 5  (S)
t3     UPDATE: ждёт S от B
t4                               UPDATE: ждёт S от A
t5     UPDATE проходит           ← deadlock: B откачена
```

Продажа не теряется, но B получает ошибку, и приложение должно повторить транзакцию.

SERIALIZABLE против phantoms блокирует ещё и диапазон ключей в индексе, попавший под `WHERE`. Поэтому `INSERT` в этот диапазон ждёт до конца транзакции.

X lock от уровня не зависит: изменённая строка держит его до конца транзакции на любом уровне. Поэтому уровень управляет в основном чтением, а writers одной строки всегда ждут друг друга.

### NOLOCK

Hint `WITH (NOLOCK)` — это READ UNCOMMITTED для одной таблицы. Его любят как лекарство от блокировок: reader не берёт S и не ждёт чужих X. Но цена больше, чем просто dirty read:

- **Откаченные данные.** Запрос видит строки транзакции, которая потом откатится.
- **Строка дважды или ни разу.** Если параллельный `UPDATE` меняет ключ и строка переезжает в индексе, скан может встретить её дважды или пропустить.

Итог — отчёт с суммами, которых в базе никогда не было. Блокировки между readers и writers лечат row versioning, о нём дальше.

## Row Versioning

Второй способ изоляции — не блокировать reader, а отдать ему последнюю закоммиченную версию строки. Writer, меняя строку, сначала кладёт её старую версию в version store — хранилище предыдущих версий строк. Reader, наткнувшись на незакоммиченное изменение, идёт по цепочке версий назад.

```text
Accounts, Id = 42
  текущая  Balance = 70    ← T3, не закоммичена
  версия   Balance = 120   ← закоммитила T2
  версия   Balance = 100   ← закоммитила T1
```

Запрос, начатый после коммита T2, прочитает 120 и не будет ждать T3. Readers больше не ждут writers, а writers — readers. Сами writers по-прежнему берут X и ждут друг друга.

Уровней на версиях два, и разница в том, на какой момент берётся snapshot: на каждый statement или на всю транзакцию. RCSI переключает обычный READ COMMITTED на версии во всей базе, и код приложения не меняется. SNAPSHOT сначала разрешают в базе настройкой `ALLOW_SNAPSHOT_ISOLATION ON`, а потом транзакция выбирает его сама через `SET TRANSACTION ISOLATION LEVEL SNAPSHOT`.

| | READ COMMITTED SNAPSHOT (RCSI) | SNAPSHOT |
|---|---|---|
| Snapshot данных | на начало каждого statement | на первое обращение транзакции к данным |
| Non-repeatable read и phantom | возможны | нет |
| Чужое изменение той же строки | ждёт X и пишет поверх | ошибка 3960, транзакция откатывается |

RCSI включают одной настройкой `READ_COMMITTED_SNAPSHOT ON`, и readers перестают ждать по всей базе. В Azure SQL Database он включён по умолчанию. Но код, который рассчитывал, что `SELECT` подождёт чужую запись, теперь молча читает старое значение.

Версии стоят места: version store растёт, пока старые версии может прочитать хоть одна активная транзакция.

### SNAPSHOT and Write Conflicts

SNAPSHOT не даёт потерять update. Транзакция A начала читать. Транзакция B изменила ту же строку и закоммитила. Когда A пытается изменить эту строку, она получает ошибку 3960 и откатывается, а приложение должно её повторить.

При этом SNAPSHOT — не SERIALIZABLE. Правило «на смене хотя бы один дежурный»: две транзакции видят двух дежурных, и каждая снимает с дежурства своего. Строки разные, конфликта нет, дежурных ноль. SERIALIZABLE такое не пропустит: каждая транзакция держит S на прочитанном, и SQL Server откатит одну из них, чтобы разорвать deadlock.

## Long Transactions

Транзакция держит X locks до `COMMIT`, поэтому всё, чего она ждёт внутри, ждут и другие запросы. Самый частый случай — HTTP-вызов внутри транзакции:

```csharp
await using var tx = await db.Database.BeginTransactionAsync();
var order = await db.Orders.SingleAsync(o => o.Id == orderId);
order.Status = OrderStatus.Paid;
await db.SaveChangesAsync();             // X lock на строку заказа
await paymentClient.CaptureAsync(order); // ❌ HTTP внутри транзакции: 2 секунды или 30
await tx.CommitAsync();
```

Пока шлюз отвечает, каждый запрос, который читает этот заказ под READ COMMITTED на блокировках, ждёт. Под нагрузкой ожидания копятся, connection pool пустеет, и сервис падает по timeout, хотя база почти не работает.

Долгая транзакция мешает и самой базе. Transaction log нельзя очистить дальше начала самой старой активной транзакции, поэтому лог растёт. А если в базе включён row versioning, растёт и version store: версии нельзя выбросить, пока их может прочитать долгая транзакция. Найти виновника помогает `DBCC OPENTRAN`: он показывает самую старую открытую транзакцию в базе.

Лечат порядком действий: внешний вызов идёт между двумя короткими транзакциями.

```csharp
await SetStatusAsync(orderId, OrderStatus.PaymentPending); // транзакция 1
var paid = await paymentClient.CaptureAsync(orderId);     // ✅ вне транзакции
await SetStatusAsync(orderId, paid ? OrderStatus.Paid : OrderStatus.PaymentFailed); // транзакция 2
```

Если сервис упадёт между шагами, заказ останется в `PaymentPending`, и фоновая проверка его найдёт и доведёт.

## SqlTransaction

В ADO.NET транзакцию открывают на connection методом `BeginTransaction`, и каждую команду нужно явно к ней привязать. Команду без `Transaction` на такой connection SqlClient не выполнит и бросит `InvalidOperationException`.

```csharp
await using var conn = new SqlConnection(connectionString);
await conn.OpenAsync();
await using var tx = (SqlTransaction)await conn.BeginTransactionAsync(IsolationLevel.ReadCommitted);

await using var debit = new SqlCommand(
    "UPDATE Accounts SET Balance -= @amount WHERE Id = @from", conn, tx);
// ... параметры, второй UPDATE для зачисления
await debit.ExecuteNonQueryAsync();
await tx.CommitAsync(); // не дошли сюда — Dispose откатит транзакцию
```

Если до `CommitAsync` вылетело исключение, `using` вызовет `Dispose`, и незакоммиченная транзакция откатится. Явный `try/catch` с `Rollback` для этого не нужен.

### Isolation Level Leak

`BeginTransaction(IsolationLevel.Serializable)` меняет уровень всей сессии, а не только этой транзакции. На SQL Server этот уровень переживает возврат connection в pool:

```text
запрос 1  BeginTransaction(Serializable) → COMMIT
          connection уходит в pool, уровень SERIALIZABLE
запрос 2  берёт ту же connection → SELECT под SERIALIZABLE
```

Со стороны это выглядит как случайные deadlocks в коде, который никогда не просил строгий уровень. Поэтому уровень задают явно в каждой транзакции, а после строгого возвращают обычный.

## EF Core Transactions

`SaveChanges` сам применяет все изменения одного вызова атомарно: если одна команда упала, не применится ни одна. Для большинства сценариев явная транзакция не нужна.

Она нужна, когда в одну единицу работы входят несколько `SaveChanges` или raw SQL. Тогда её открывают через `db.Database.BeginTransactionAsync()` и в конце вызывают `CommitAsync()`, а без коммита `Dispose` её откатит.

Ловушка появляется вместе с `EnableRetryOnFailure`. Он включает execution strategy — механизм, который повторяет операцию при временной ошибке, например при обрыве соединения. Каждый запрос и каждый `SaveChanges` она повторяет по отдельности, а транзакцию, открытую вами, по кускам повторить нельзя. Поэтому сам `BeginTransaction` пройдёт, а первый запрос или `SaveChanges` внутри этой транзакции бросит `InvalidOperationException`.

Решение — отдать стратегии всю транзакцию целиком:

```csharp
var strategy = db.Database.CreateExecutionStrategy();
await strategy.ExecuteAsync(async () =>
{
    // dbFactory — IDbContextFactory: новый context на каждую попытку
    await using var ctx = await dbFactory.CreateDbContextAsync();
    await using var tx = await ctx.Database.BeginTransactionAsync();
    // ... изменения и SaveChangesAsync
    await tx.CommitAsync();
});
```

`DbContext` создают внутри delegate. Старый context помнит изменения неудачной попытки, поэтому повтор стартует из грязного состояния и может упасть или молча потерять строки первой попытки.

## TransactionScope

`TransactionScope` создаёт ambient transaction — транзакцию, привязанную к текущему потоку выполнения. Каждая connection, открытая внутри scope, сама в неё входит, и передавать транзакцию явно не нужно. `scope.Complete()` в конце разрешает коммит, а без него `Dispose` откатит всё.

```csharp
var options = new TransactionOptions { IsolationLevel = IsolationLevel.ReadCommitted };
using var scope = new TransactionScope(
    TransactionScopeOption.Required, options, TransactionScopeAsyncFlowOption.Enabled);

await orders.SaveAsync(order);  // connection сама входит в транзакцию
await outbox.AddAsync(evt);
scope.Complete();
```

Удобство оплачено ловушками:

- **SERIALIZABLE по умолчанию.** `new TransactionScope()` без `TransactionOptions` работает в SERIALIZABLE, а не в READ COMMITTED. Отсюда блокировки диапазонов и deadlocks там, где их никто не ждал.
- **async.** Без `TransactionScopeAsyncFlowOption.Enabled` ambient transaction не переходит через `await`, и `Dispose` на другом потоке бросит `InvalidOperationException`.
- **Timeout.** По умолчанию транзакция живёт 1 минуту, максимум 10 минут. По истечении она откатывается, даже если код ещё работает.
- **Distributed transaction.** Две одновременно открытые connection внутри scope превращают транзакцию в distributed — общую для нескольких серверов или баз. В .NET 7+ вместо этого по умолчанию вылетит `NotSupportedException`.

## Key Takeaways

- ACID держится на transaction log: изменение попадает в лог раньше, чем в файл данных, а `COMMIT` ждёт записи лога на диск.
- При `XACT_ABORT OFF` многие ошибки откатывают только одну команду, и `COMMIT` сохранит половину работы. В процедурах ставят `SET XACT_ABORT ON`.
- Четыре аномалии: dirty read, non-repeatable read, phantom, lost update. Lost update проходит под READ COMMITTED молча; проще всего его избежать одним `UPDATE ... SET x = x - 1`.
- Уровни на блокировках отличаются тем, сколько держится S lock; X держится до конца транзакции на любом уровне. По умолчанию — READ COMMITTED.
- NOLOCK — это не только dirty read, но и строки, прочитанные дважды или пропущенные.
- RCSI и SNAPSHOT читают версии строк из version store: readers не ждут writers. RCSI даёт snapshot на statement, SNAPSHOT — на транзакцию и ошибку 3960 при конфликте записи.
- Долгая транзакция держит блокировки и не даёт чистить лог и version store. Внешние вызовы выносят за транзакцию.
- Из .NET: `using` откатывает незакоммиченную транзакцию, уровень изоляции утекает через pool, retry в EF Core требует всю транзакцию в `strategy.ExecuteAsync`, а `TransactionScope` по умолчанию SERIALIZABLE.

## Questions

> [!qard]- Как SQL Server обеспечивает atomicity и durability?
> Через transaction log по правилу write-ahead logging: изменённые данные не уходят на диск раньше своей записи в логе, а `COMMIT` ждёт записи лога на диск. После сбоя SQL Server по логу накатывает закоммиченное и откатывает незакоммиченное.

> [!qard]- Чем non-repeatable read отличается от phantom read?
> Non-repeatable read — уже прочитанная строка изменилась при повторном чтении. Phantom — повторный запрос с тем же `WHERE` вернул новые строки, вставленные другой транзакцией.

> [!qard]- Какой isolation level в SQL Server по умолчанию и какие аномалии он допускает?
> READ COMMITTED. Он не даёт dirty read, но допускает non-repeatable read, phantom и lost update.

> [!qard]- Почему `NOLOCK` опасен?
> Запрос читает незакоммиченные данные, а ещё может прочитать строку дважды или пропустить её, когда она переезжает в индексе. Отчёт покажет числа, которых в базе не было.

> [!qard]- Чем RCSI отличается от SNAPSHOT?
> RCSI меняет поведение READ COMMITTED для всей базы и даёт snapshot на начало каждого statement. SNAPSHOT транзакция просит явно, snapshot держится на всю транзакцию, а конфликт записи даёт ошибку 3960.

> [!qard]- Что не так с HTTP-вызовом внутри транзакции?
> Пока идёт вызов, транзакция держит X locks, и другие запросы ждут. Ещё она не даёт очистить transaction log и version store.

> [!qard]- Какой isolation level у `new TransactionScope()`?
> SERIALIZABLE. Нужный уровень передают через `TransactionOptions`, а для async-кода включают `TransactionScopeAsyncFlowOption.Enabled`.

> [!qard]- Почему с `EnableRetryOnFailure` нельзя просто вызвать `BeginTransaction`?
> Стратегия повторяет отдельные операции, а транзакцию по кускам повторить нельзя. `BeginTransaction` пройдёт, но первый запрос внутри транзакции бросит `InvalidOperationException`, поэтому всю транзакцию заворачивают в `strategy.ExecuteAsync` с новым `DbContext` внутри.

## References

- [Transaction locking and row versioning guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide)
- [SET TRANSACTION ISOLATION LEVEL — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-transaction-isolation-level-transact-sql)
- [SQL Server transaction log architecture and management guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-log-architecture-and-management-guide)
- [SET XACT_ABORT — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-xact-abort-transact-sql)
- [Table hints (NOLOCK) — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table)
- [DBCC OPENTRAN — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/database-console-commands/dbcc-opentran-transact-sql)
- [Local transactions in ADO.NET — Microsoft Learn](https://learn.microsoft.com/en-us/sql/connect/ado-net/local-transactions)
- [Transactions — EF Core — Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/saving/transactions)
- [Connection resiliency — EF Core — Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/miscellaneous/connection-resiliency)
- [Implementing an implicit transaction using TransactionScope — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/data/transactions/implementing-an-implicit-transaction-using-transaction-scope)
- [TransactionManager.ImplicitDistributedTransactions — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.transactions.transactionmanager.implicitdistributedtransactions)
- [dotnet/runtime: TransactionManager.cs (default and maximum timeout)](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Transactions.Local/src/System/Transactions/TransactionManager.cs)
