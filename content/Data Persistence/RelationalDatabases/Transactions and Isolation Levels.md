---
publish: true
title: Transactions and Isolation Levels
created: 2026-12-10
modified: 2026-12-17T14:15:15.047Z
published: 2026-12-17T14:15:15.047Z
tags:
  - sql
  - transactions
  - isolation-levels
  - acid
  - locking
  - sql-server
summary: Транзакция в SQL Server применяет изменения целиком или никак, а isolation level решает, сколько чужой работы она видит. Чем строже уровень, тем дольше другие ждут блокировок.
format: focused
status: done
order: 11
---

> [!summary]
> Транзакция склеивает несколько изменений в одно: либо применятся все, либо ни одного, и после `COMMIT` они переживут падение сервера. Isolation level решает, сколько чужой незаконченной работы видит транзакция. Чем строже уровень, тем дольше другие ждут блокировок.

## ACID

Транзакция склеивает несколько изменений в одно: либо применятся все, либо ни одного.

Классический пример — перевод 100 со счёта 1 на счёт 2. Это два `UPDATE`: списать с первого счёта и зачислить на второй. Если сервер упадёт между ними без транзакции, деньги спишутся, но никуда не придут.

```sql
BEGIN TRANSACTION;
UPDATE Accounts SET Balance = Balance - 100 WHERE Id = 1;
UPDATE Accounts SET Balance = Balance + 100 WHERE Id = 2;
COMMIT;
```

Что именно обещает транзакция, описывают четыре буквы ACID:

- **Atomicity.** Изменения применяются целиком или откатываются целиком. Половины перевода в базе не бывает.
- **Consistency.** После транзакции выполняются все правила из схемы: ключи, `CHECK`, `NOT NULL`. Бизнес-правила, которых в схеме нет, база не проверяет, их держит код.
- **Isolation.** Параллельные транзакции не видят недоделанную работу друг друга. Насколько строго, решает isolation level.
- **Durability.** После успешного `COMMIT` изменения переживут падение сервера.

Без `BEGIN TRANSACTION` SQL Server работает в autocommit: каждый statement сам по себе отдельная транзакция. Поэтому один `UPDATE` на миллион строк атомарен, а два `UPDATE` подряд — уже нет.

### XACT\_ABORT

Ошибка внутри транзакции не всегда откатывает её целиком. По умолчанию `XACT_ABORT` выключен, и при многих ошибках SQL Server откатывает только упавший statement, а транзакция идёт дальше.

Пусть на счёте 1 лежит 50, а на таблице стоит `CHECK (Balance >= 0)`. Списание 100 падает на этом `CHECK`, но откатывается только оно. Зачисление на счёт 2 проходит, и `COMMIT` фиксирует 100, которые взялись из ниоткуда.

```sql
SET XACT_ABORT ON; -- без этой строки COMMIT зафиксирует одно зачисление
BEGIN TRANSACTION;
UPDATE Accounts SET Balance = Balance - 100 WHERE Id = 1; -- падает на CHECK
UPDATE Accounts SET Balance = Balance + 100 WHERE Id = 2;
COMMIT;
```

`SET XACT_ABORT ON` меняет правило: любая ошибка во время выполнения откатывает всю транзакцию. Поэтому его ставят первой строкой в каждой процедуре, которая открывает транзакцию.

## Transaction Log

`COMMIT` обещает, что изменения переживут падение сервера, хотя страницы с данными в этот момент могут быть ещё только в памяти.

Данные лежат в файле страницами, и для изменения SQL Server читает страницу в память. Пусть `UPDATE` меняет баланс счёта 1 с 500 на 400:

1. Страница со счётом 1 меняется в памяти.
2. В transaction log пишется запись «счёт 1: 500 → 400». Transaction log — отдельный файл, куда по порядку пишется каждое изменение.
3. На `COMMIT` SQL Server ждёт, пока эта запись дойдёт до диска, и только потом отвечает клиенту.
4. Изменённая страница уходит в файл данных позже, в фоне.

```mermaid
sequenceDiagram
    participant App as Приложение
    participant Mem as Память
    participant Log as Log на диске
    participant Data as Файл данных
    App->>Mem: UPDATE 500 → 400
    Note over Mem: страница изменена в памяти
    App->>Mem: COMMIT
    Mem->>Log: запись «500 → 400»
    Log-->>App: COMMIT OK
    Mem-->>Data: страница, позже
```

Порядок здесь главное: страница никогда не попадает на диск раньше своей записи в log. Это правило называется write-ahead logging. Поэтому после падения SQL Server при старте читает log, доигрывает закоммиченные изменения, которые не успели дойти до файла данных, и откатывает незакоммиченные.

Отсюда два практических следствия:

- **Каждый `COMMIT` ждёт диск.** Тысячи вставок, каждая в своей транзакции, ждут запись log тысячи раз. Та же работа одной транзакцией или пачкой ждёт один раз и идёт заметно быстрее.
- **Открытая транзакция держит log.** Log нельзя обрезать дальше начала самой старой открытой транзакции. Транзакция, которую забыли закрыть, не даёт освободить место, log растёт, а когда место кончится, база перестаёт принимать запись.

## Concurrency Anomalies

Когда две транзакции работают с одними строками одновременно, одна может увидеть недоделанную или меняющуюся работу другой.

Пусть на счёте 1 лежит 500, а у клиента 7 три заказа. Транзакция A меняет данные, транзакция B их читает. Стандарт SQL называет три вида того, что B может при этом увидеть:

| Аномалия | Что происходит | Пример |
|---|---|---|
| Dirty read | B читает изменение, которое A ещё не закоммитила | A пишет 400, B читает 400, A делает rollback: B видела число, которого не было |
| Non-repeatable read | B читает одну строку дважды и получает разные значения | B читает 500, A коммитит 400, B читает снова и видит 400 |
| Phantom read | B повторяет запрос по условию, и появляются новые строки | B считает заказы клиента 7 и получает 3, A вставляет заказ, B получает 4 |

Isolation levels различаются как раз тем, какие из трёх аномалий они запрещают. Опасна не сама аномалия, а решение, которое код принял по прочитанному: отчёт, сумма которого не сходится, или проверка остатка, которая к моменту записи уже неверна.

### Lost Update

Есть ещё одна аномалия, которая в эту тройку не входит, — lost update: две транзакции прочитали одно значение, и каждая записала своё, посчитанное от него. Пусть на складе 10 штук товара 42, и два запроса продают по одной:

```mermaid
sequenceDiagram
    participant A as Запрос A
    participant DB as Товар 42
    participant B as Запрос B
    A->>DB: SELECT Stock → 10
    B->>DB: SELECT Stock → 10
    A->>DB: UPDATE Stock = 9
    B->>DB: UPDATE Stock = 9
    Note over DB: продано 2, Stock = 9
```

Продали две штуки, а остаток уменьшился на одну. READ COMMITTED этому не мешает: каждое чтение видит закоммиченные данные, просто к моменту записи они устарели.

Проще всего не переносить значение через приложение, а посчитать его в одном statement:

```sql
UPDATE Products SET Stock = Stock - 1
WHERE Id = 42 AND Stock > 0;
```

Такой `UPDATE` читает и меняет строку под своей блокировкой. Второй запрос ждёт первого, читает уже 9 и пишет 8. Если изменилось 0 строк, товар кончился. Когда логику между чтением и записью в один statement не уложить, строку блокируют при чтении или проверяют при записи её версию.

## Isolation Levels

Чем надёжнее транзакция защищена от чужих изменений, тем дольше другим приходится её ждать.

По умолчанию SQL Server держит изоляцию на блокировках. Reader ставит на строку shared lock: пока он стоит, строку нельзя изменить. Writer ставит exclusive lock, и reader с shared lock ждёт, пока его снимут. Exclusive lock держится до конца транзакции на любом уровне, поэтому isolation level меняет в основном то, как читают.

Пусть транзакция читает счёт 1, а потом все заказы клиента 7. Уровни различаются тем, как долго держится её shared lock:

- **READ UNCOMMITTED** не ставит shared lock и не ждёт чужих exclusive. Видит незакоммиченные изменения — это dirty read.
- **READ COMMITTED** ставит shared lock на строку счёта 1 и отпускает его, как только прочитал строку. Грязных данных не видит, но до повторного чтения строку могут изменить — это non-repeatable read.
- **REPEATABLE READ** держит shared lock на счёте 1 и на всех прочитанных заказах до `COMMIT`. Изменить их нельзя, а вот вставить новый заказ клиента 7 можно — это phantom read.
- **SERIALIZABLE** вдобавок блокирует диапазон ключей «CustomerId = 7». Вставка нового заказа клиента 7 ждёт до `COMMIT`.

Вся разница между READ COMMITTED и REPEATABLE READ видна на одной строке. Транзакция B прочитала счёт 1, и транзакция A хочет его изменить:

```mermaid
sequenceDiagram
    participant B as Транзакция B
    participant Row as Счёт 1
    participant A as Транзакция A
    B->>Row: SELECT Balance → 500
    A->>Row: UPDATE 500 → 400
    alt READ COMMITTED
        Row-->>A: сразу, lock уже снят
    else REPEATABLE READ
        Row-->>A: ждёт
        B->>Row: COMMIT
        Row-->>A: теперь проходит
    end
```

Вот что каждый уровень пропускает:

| Уровень | Dirty read | Non-repeatable read | Phantom read |
|---|---|---|---|
| READ UNCOMMITTED | возможен | возможен | возможен |
| READ COMMITTED | нет | возможен | возможен |
| REPEATABLE READ | нет | нет | возможен |
| SERIALIZABLE | нет | нет | нет |
| SNAPSHOT | нет | нет | нет |

SNAPSHOT в таблице особый: он не ставит shared lock вовсе, а читает данные такими, какими они были закоммичены на старт транзакции.

По умолчанию SQL Server работает в READ COMMITTED. Поднимать уровень дорого: shared locks живут до конца транзакции, writers ждут readers, и deadlock-и случаются чаще. Поэтому REPEATABLE READ и SERIALIZABLE включают точечно, для транзакции, которой это действительно нужно: `SET TRANSACTION ISOLATION LEVEL SERIALIZABLE` перед `BEGIN TRANSACTION`. Уровень остаётся на соединении до следующей смены.

## Read Committed Snapshot

С read committed snapshot isolation (RCSI) reader не ждёт writer, а читает последнюю закоммиченную версию строки. Это опция базы, а уровень остаётся прежним — READ COMMITTED.

Транзакция A меняет баланс счёта 1 с 500 на 400 и ещё не закоммитила. Транзакция B читает этот счёт:

```mermaid
sequenceDiagram
    participant A as Транзакция A
    participant Row as Счёт 1
    participant B as Транзакция B
    A->>Row: UPDATE 500 → 400
    Note over Row: версия 500 сохранена
    B->>Row: SELECT Balance
    Row-->>B: 500 из версии
    A->>Row: COMMIT
```

Перед изменением SQL Server сохранил прежнюю закоммиченную копию строки — row version, и B сразу прочитала 500 из неё. Без RCSI B встала бы в очередь за exclusive lock транзакции A и дождалась её `COMMIT`. Каждый statement видит данные такими, какими они были закоммичены на момент его старта.

RCSI включают командой `ALTER DATABASE Shop SET READ_COMMITTED_SNAPSHOT ON`, и код приложения не меняется. В Azure SQL Database эта опция включена по умолчанию.

Readers больше не блокируют writers, а writers — readers. Writers друг друга по-прежнему ждут: два `UPDATE` одной строки идут по очереди.

Платите вы местом под старые версии строк и одной сменой поведения. Код «прочитал, проверил, записал» раньше мог полагаться на то, что чтение подождёт чужую транзакцию. Теперь он читает последнюю закоммиченную версию, которая к моменту записи уже может устареть.

## Snapshot Isolation

SNAPSHOT даёт транзакции одну картину данных на весь её срок.

Отчёт открыл транзакцию, когда на счёте 1 было 500, и прочитал его. Другая транзакция списала 100 и закоммитила. Под READ COMMITTED второе чтение отчёта увидело бы 400. Под SNAPSHOT отчёт до конца видит 500: все его запросы читают версии строк на момент старта транзакции.

С RCSI его легко спутать, поэтому разница в одной таблице:

| | RCSI | SNAPSHOT |
|---|---|---|
| Как включить | `READ_COMMITTED_SNAPSHOT ON` в базе | `ALLOW_SNAPSHOT_ISOLATION ON` в базе и `SET TRANSACTION ISOLATION LEVEL SNAPSHOT` в сессии |
| Данные на момент | старта statement | старта транзакции |
| Чужое изменение той же строки при записи | запись ждёт и пишет поверх | ошибка 3960, транзакция откатывается |

Последняя строка — главное отличие для кода. Если SNAPSHOT-транзакция меняет строку, которую другая транзакция изменила и закоммитила после её старта, SQL Server прерывает её ошибкой 3960. Это update conflict. Так SNAPSHOT ловит lost update: два запроса прочитали остаток 10 и оба пишут 9, но второй вместо тихой перезаписи получит ошибку. Обработать её должно приложение: повторить всю транзакцию с начала, с новым чтением.

### Write Skew

SNAPSHOT защищает от тех же трёх аномалий, что и SERIALIZABLE, но равным ему не становится.

В смене два дежурных врача, и правило требует, чтобы хотя бы один остался. Оба одновременно просят снять их с дежурства. Каждая транзакция видит в своей картине двоих дежурных, решает, что можно, и меняет свою строку. Строки разные, update conflict не возникает, и дежурных становится ноль. Это write skew: каждая транзакция права по своей картине данных, а вместе они нарушили правило.

Под SERIALIZABLE обе транзакции держат shared lock на прочитанных строках, поэтому их записи столкнутся, и одна откатится как жертва deadlock. Другой путь — отдать правило самой базе: сделать его constraint или свести к одной строке, которую меняют обе транзакции.

## NOLOCK

Отчёт по заказам пишут с `WITH (NOLOCK)`, чтобы он не ждал блокировок и не мешал записи. Для этой таблицы это то же самое, что READ UNCOMMITTED, и отчёт начинает врать двумя способами.

Первый — откатившиеся данные. Отчёт видит изменения, которые ещё не закоммичены. Платёж на 5 000, который через секунду откатили, уже попал в сумму за день.

Второй — пропущенные и двойные строки. С NOLOCK SQL Server может читать таблицу по порядку страниц в файле, а не по ключу. Если в это время в полную страницу вставляют строку, происходит page split: половина строк переезжает на новую страницу, и она может оказаться впереди скана:

```text
Скан идёт слева направо      стр. 3      стр. 8
1. скан прочитал стр. 3      Id 1-100
2. вставка, split стр. 3     Id 1-50     Id 51-100
3. скан дошёл до стр. 8                  Id 51-100  <-- второй раз
```

Строки 51–100 попали в отчёт дважды. Бывает и наоборот: скан ещё не дошёл до стр. 3, а новая страница легла позади него. Тогда строки 51–100 уезжают туда, где скан уже прошёл, и в отчёт не попадают. Иногда скан и вовсе не может продолжить и падает с ошибкой.

Если отчёт не должен ждать writers, вместо NOLOCK включают RCSI. Reader тоже не ждёт, но видит только закоммиченные данные и целую картину на момент запроса.

## Transactions in .NET

Из .NET транзакцию открывают на соединении, и каждая команда внутри должна идти через неё.

```csharp
await using var conn = new SqlConnection(connectionString);
await conn.OpenAsync();
await using var tx = (SqlTransaction)await conn.BeginTransactionAsync(IsolationLevel.ReadCommitted);

await using var debit = new SqlCommand(
    "UPDATE Accounts SET Balance = Balance - 100 WHERE Id = 1", conn, tx);
await debit.ExecuteNonQueryAsync();
// зачисление на счёт 2 — так же
await tx.CommitAsync();
```

Если до `CommitAsync` вылетело исключение, `await using` вызовет `Dispose`, и транзакция откатится. Команда на этом соединении без переданной транзакции бросит исключение.

В EF Core `SaveChanges` уже применяет все накопленные изменения в одной транзакции. Явная `context.Database.BeginTransactionAsync()` нужна, когда атомарными должны быть несколько `SaveChanges` или `SaveChanges` вместе с сырым SQL.

Две вещи ломаются чаще всего:

- **Isolation level живёт на соединении.** Если транзакция подняла его до SERIALIZABLE, соединение вернётся в pool с этим уровнем. В SQL Server следующий, кто возьмёт это соединение, будет работать в SERIALIZABLE. Поэтому уровень задают явно в каждой транзакции.
- **Долгая транзакция держит блокировки.** HTTP-вызов, отправка письма или ожидание очереди внутри транзакции растягивают её на секунды, и всё это время другие запросы ждут её блокировок. Внешние вызовы делают до или после транзакции.

### TransactionScope

`TransactionScope` открывает транзакцию на весь блок кода, и соединения, открытые внутри, подключаются к ней сами. Такая транзакция называется ambient: она лежит в контексте выполнения, а не передаётся параметром.

```csharp
using var scope = new TransactionScope(
    TransactionScopeOption.Required,
    new TransactionOptions { IsolationLevel = IsolationLevel.ReadCommitted },
    TransactionScopeAsyncFlowOption.Enabled);

await using var conn = new SqlConnection(connectionString);
await conn.OpenAsync(); // соединение само подключается к scope
// команды без явной транзакции
scope.Complete();       // без Complete на Dispose будет откат
```

Здесь три ловушки:

- **Serializable по умолчанию.** `new TransactionScope()` без опций открывает транзакцию с уровнем Serializable, а не READ COMMITTED, как сама база. Под нагрузкой это лишние ожидания и deadlock-и.
- **async.** Без `TransactionScopeAsyncFlowOption.Enabled` ambient-транзакция не переходит через `await`. Код после `await` может оказаться вне транзакции, а `Dispose` на другом потоке бросит исключение.
- **Одно соединение.** Если внутри scope одновременно открыты два соединения, транзакция становится распределённой. В .NET 7+ это по умолчанию запрещено, и попытка заканчивается `NotSupportedException`.

## Key Takeaways

- Транзакция применяет изменения целиком или никак; без `BEGIN TRANSACTION` каждый statement — отдельная транзакция.
- С выключенным `XACT_ABORT` ошибка часто откатывает только один statement; в процедурах ставят `SET XACT_ABORT ON`.
- Durability держится на transaction log: `COMMIT` ждёт записи log на диск, страницы данных пишутся позже.
- Isolation level решает, какие из dirty, non-repeatable и phantom read возможны; чем строже уровень, тем дольше держатся блокировки.
- По умолчанию в SQL Server READ COMMITTED; lost update он не предотвращает, поэтому остаток считают в одном `UPDATE`.
- RCSI и SNAPSHOT читают версии строк: RCSI на начало statement, SNAPSHOT на начало транзакции. SNAPSHOT ловит update conflict, но допускает write skew.
- NOLOCK читает откатившиеся данные и может пропустить или задвоить строки; вместо него включают RCSI.
- В .NET `SaveChanges` уже транзакционен, `TransactionScope` по умолчанию Serializable, а isolation level переживает возврат соединения в pool.

## Questions

> [!qard]- Что гарантирует транзакция?
> ACID: изменения применяются целиком или никак, правила схемы соблюдены, параллельные транзакции изолированы, а после `COMMIT` данные переживут падение сервера.

> [!qard]- Чем отличаются dirty read, non-repeatable read и phantom read?
> Dirty read — чтение незакоммиченного изменения. Non-repeatable read — одна строка изменилась между двумя чтениями. Phantom read — повторный запрос по условию вернул новые строки.

> [!qard]- Какой isolation level в SQL Server по умолчанию и от чего он не защищает?
> READ COMMITTED. Он не даёт читать незакоммиченное, но допускает non-repeatable read, phantom read и lost update.

> [!qard]- Как избежать lost update?
> Считать новое значение в одном `UPDATE`: `SET Stock = Stock - 1`. Ещё можно блокировать строку при чтении или проверять её версию при записи. Под SNAPSHOT второй writer получит ошибку 3960.

> [!qard]- Чем RCSI отличается от SNAPSHOT?
> RCSI — опция базы для READ COMMITTED: каждый statement читает версии на свой старт. SNAPSHOT — отдельный уровень с версиями на старт транзакции и ошибкой 3960 при update conflict.

> [!qard]- Равен ли SNAPSHOT уровню SERIALIZABLE?
> Нет. Он допускает write skew: две транзакции по одной картине данных меняют разные строки и вместе нарушают правило. SERIALIZABLE такие записи сталкивает.

> [!qard]- Почему NOLOCK опасен?
> Это READ UNCOMMITTED: запрос видит откатившиеся изменения, а при page split может пропустить или прочитать строки дважды. Чтобы не ждать writers, включают RCSI.

> [!qard]- Как `COMMIT` гарантирует durability, если страницы данных ещё в памяти?
> `COMMIT` ждёт, пока запись transaction log ляжет на диск. После падения SQL Server по log доигрывает закоммиченное и откатывает незакоммиченное.

> [!qard]- Какой isolation level у `new TransactionScope()`?
> Serializable. Уровень задают явно через `TransactionOptions`, а для async добавляют `TransactionScopeAsyncFlowOption.Enabled`.

> [!qard]- Почему транзакции держат короткими?
> Пока транзакция открыта, она держит блокировки и не даёт обрезать transaction log. Внешние вызовы внутри неё заставляют другие запросы ждать.

## References

- [Transaction locking and row versioning guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide)
- [SET TRANSACTION ISOLATION LEVEL — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-transaction-isolation-level-transact-sql)
- [SET XACT\_ABORT — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-xact-abort-transact-sql)
- [The transaction log — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/logs/the-transaction-log-sql-server)
- [SQL Server transaction log architecture and management guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-log-architecture-and-management-guide)
- [Table hints (NOLOCK) — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table)
- [Transactions — EF Core, Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/saving/transactions)
- [Implementing an implicit transaction using TransactionScope — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/data/transactions/implementing-an-implicit-transaction-using-transaction-scope)
- [TransactionManager.ImplicitDistributedTransactions — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.transactions.transactionmanager.implicitdistributedtransactions)
- [A Critique of ANSI SQL Isolation Levels — Microsoft Research](https://www.microsoft.com/en-us/research/publication/a-critique-of-ansi-sql-isolation-levels/)
