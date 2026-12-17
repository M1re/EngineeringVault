---
title: "Transactions and Isolation Levels"
summary: "Транзакции в SQL Server: ACID, лог и commit, вложенность и ошибки, аномалии чтения, уровни изоляции на блокировках и на версиях строк, и что из этого важно в коде на .NET."
tags: [sql, transactions, isolation-levels, acid, locking, sql-server]
format: focused
status: in-progress
publish: true
order: 11
created: 2026-12-10
---

> [!summary]
> Транзакция — единица работы, которая фиксируется целиком или не фиксируется вовсе. Надёжность commit держится на логе, который пишется раньше данных. Уровень изоляции решает, что транзакция видит из чужих изменений: если он построен на блокировках, чтение ждёт запись, а если на версиях строк, чтение берёт прошлую зафиксированную версию и не ждёт.

## ACID

Транзакция — атомарная единица работы: SQL Server выполняет либо все её изменения, либо ни одного. Её гарантии описывают четыре буквы ACID:

- **Atomicity** — всё или ничего. Перевод денег не останется наполовину: списание без зачисления.
- **Consistency** — после завершения транзакции все данные корректны.
- **Isolation** — параллельные транзакции отгорожены от изменений друг друга, а насколько строго, решает уровень изоляции.
- **Durability** — по умолчанию результат завершённой транзакции переживает сбой системы.

Если транзакцию не открыть явно, SQL Server работает в режиме autocommit: каждый оператор сам по себе фиксируется или откатывается. Чтобы два `UPDATE` стали одной единицей, их оборачивают в `BEGIN TRANSACTION` и завершают `COMMIT` или `ROLLBACK`.

```text
Перевод 100 со счёта A на счёт B, сервер падает между двумя UPDATE

autocommit:   UPDATE A −100 → commit │ сбой │ UPDATE B +100 не выполнен
              итог: деньги списаны и пропали

BEGIN TRAN:   UPDATE A −100          │ сбой │ UPDATE B +100 не выполнен
              итог: транзакция не завершена, списание откатывается
```

## Write-Ahead Logging

Durability в SQL Server держится на логе транзакций. Правило write-ahead logging такое: изменённая страница данных не попадает на диск раньше, чем её запись в логе.

`UPDATE` меняет страницу в памяти и пишет запись лога тоже в память. В этот момент ни страница, ни запись лога ещё не обязаны быть на диске. Лог сбрасывается на диск при каждом обычном commit. По умолчанию commit возвращает управление клиенту только после того, как лог записан на диск.

```text
UPDATE     страница меняется в памяти, запись лога — тоже в памяти
COMMIT     лог сбрасывается на диск → клиент получает OK
позже      страница уходит на диск, но не раньше своей записи в логе
сбой       при перезапуске SQL Server читает лог:
           зафиксированные изменения, которых ещё нет в файле данных, накатываются,
           незавершённые транзакции откатываются
```

Поэтому страница данных может отставать от лога сколько угодно: зафиксированная транзакция уже есть в логе, и перезапуск её восстановит.

### Long Transactions

Лог объясняет, почему долгая транзакция вредна. Пока она открыта, SQL Server не может переиспользовать место в логе, и лог растёт. Если она успела много изменить, перезапуск после сбоя займёт больше времени.

## Nested Transactions

Независимых вложенных транзакций в SQL Server нет. Каждый `BEGIN TRANSACTION` лишь увеличивает счётчик `@@TRANCOUNT` на 1, а каждый `COMMIT` уменьшает его на 1.

Фиксирует всё только внешний `COMMIT`. Внутренний `COMMIT` ничего не записывает, он только уменьшает счётчик. `ROLLBACK` бьёт сразу по всему: откатывает внешнюю и все внутренние транзакции и обнуляет `@@TRANCOUNT`.

Частично откатить работу можно только к savepoint — точке сохранения, которую ставит `SAVE TRANSACTION`. `ROLLBACK TRANSACTION` с именем savepoint отменяет изменения после неё, а остальная транзакция живёт дальше.

```text
BEGIN TRAN        @@TRANCOUNT = 1
  BEGIN TRAN      @@TRANCOUNT = 2
  COMMIT          @@TRANCOUNT = 1   ← ничего не зафиксировано
COMMIT            @@TRANCOUNT = 0   ← всё фиксируется здесь

BEGIN TRAN → BEGIN TRAN → ROLLBACK   @@TRANCOUNT = 0, откачено всё

BEGIN TRAN        @@TRANCOUNT = 1
  SAVE TRAN S     @@TRANCOUNT = 1
  UPDATE ...
  ROLLBACK TRAN S @@TRANCOUNT = 1   ← откачено только то, что после S
COMMIT            @@TRANCOUNT = 0
```

Обычный `ROLLBACK` внутри процедуры откатил бы и транзакцию вызывающего кода. Поэтому процедура, которую вызывают и внутри чужой транзакции, и без неё, следует такому pattern:

```sql
IF @@TRANCOUNT > 0
    SAVE TRANSACTION ImportStep;   -- уже внутри транзакции: ставим savepoint
ELSE
    BEGIN TRANSACTION;             -- транзакции нет: открываем свою
```

## Error Handling

С выключенным `XACT_ABORT` многие ошибки откатывают только упавший оператор, а транзакция продолжается. Некоторые ошибки всё равно откатывают всю транзакцию. Если в переводе между двумя счетами упал второй `UPDATE`, а код дошёл до `COMMIT`, зафиксируется половина перевода.

`SET XACT_ABORT ON` меняет правило: любая runtime error откатывает всю транзакцию. По умолчанию `XACT_ABORT` выключен.

```text
Перевод между двумя счетами, второй UPDATE падает с ошибкой

XACT_ABORT OFF:  UPDATE A −100 ✓ │ UPDATE B +100 ✗ откачен только он │ COMMIT
                 итог: зафиксирована половина перевода
XACT_ABORT ON:   UPDATE A −100 ✓ │ UPDATE B +100 ✗ → откат всей транзакции
                 итог: ничего не изменилось
```

```sql
SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;
    UPDATE Accounts SET Balance -= 100 WHERE Id = @from;
    UPDATE Accounts SET Balance += 100 WHERE Id = @to;
    COMMIT;
END TRY BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK;
    THROW;
END CATCH;
```

Deadlock — ошибка, после которой транзакции уже нет. SQL Server сам выбирает жертву, откатывает её транзакцию и возвращает ошибку 1205. Приложение ловит 1205 и повторяет транзакцию.

### Abandoned Transactions

Брошенная транзакция — открытая транзакция, которую клиент уже не завершит. Обычно она появляется после timeout или отмены запроса: `TRY...CATCH` не ловит timeout клиента, отмену запроса и разрыв соединения.

```text
.NET:        команда упала по timeout
SQL Server:  CATCH не выполнился → транзакция открыта
             её блокировки держатся → остальные запросы ждут
пул:         соединение лежит без дела, транзакция висит
             конец — когда соединение возьмут из пула снова
             или когда оно простоит и уйдёт из пула по timeout
```

Среди средств Microsoft называет `SET XACT_ABORT ON` и `IF @@TRANCOUNT > 0 ROLLBACK TRAN` в обработчике ошибок на клиенте.

## Read Anomalies

Аномалия — то, что транзакция видит или теряет из-за параллельной работы других транзакций. Главных аномалий четыре:

- **Dirty read** — транзакция читает строку, которую другая транзакция изменила и ещё не зафиксировала. Если та откатится, прочитанных данных в базе не было никогда.
- **Non-repeatable read** — транзакция читает одну строку несколько раз и каждый раз получает разные данные.
- **Phantom read** — два одинаковых запроса в одной транзакции возвращают разный набор строк: кто-то вставил новые строки под условие.
- **Lost update** — две транзакции читают одну строку, а потом обе обновляют её по исходно прочитанному значению. Вторая запись затирает первую.

```text
Остаток товара = 10, два покупателя

T1: SELECT Stock          → 10
T2: SELECT Stock          → 10
T1: UPDATE Stock = 9; COMMIT
T2: UPDATE Stock = 9; COMMIT    ← продано 2, списано 1
```

Уровни изоляции Microsoft описывает через первые три аномалии. Lost update в этом описании нет, от него защищаются отдельно.

## Isolation Levels

Уровень изоляции решает, от каких аномалий защищено чтение транзакции. В SQL Server их пять, по умолчанию работает `READ COMMITTED`.

Классические уровни построены на блокировках. Чтение ставит shared lock, изменение — exclusive lock. Exclusive lock на изменённые данные держится до конца транзакции на любом уровне, поэтому уровень изоляции в основном управляет чтением. Чтение, которому нужен shared lock, ждёт, пока пишущая транзакция завершится.

| Уровень | Dirty read | Non-repeatable read | Phantom | Как читает |
|---|---|---|---|---|
| `READ UNCOMMITTED` | возможен | возможен | возможен | видит незафиксированное |
| `READ COMMITTED` | нет | возможен | возможен | shared lock на время чтения строки |
| `REPEATABLE READ` | нет | нет | возможен | shared locks до конца транзакции |
| `SNAPSHOT` | нет | нет | нет | зафиксированное до начала транзакции, без блокировок |
| `SERIALIZABLE` | нет | нет | нет | shared locks и key-range locks до конца |

Уровни на блокировках отличаются тем, как долго чтение держит shared lock:

- **`READ COMMITTED`** снимает блокировку строки до перехода к следующей. Поэтому прочитанную строку тут же могут изменить, и второе чтение вернёт другое.
- **`REPEATABLE READ`** держит shared locks на всё прочитанное до конца транзакции. Прочитанные строки никто не изменит, но вставить новые строки под условие можно, отсюда phantom. Конкурентность ниже, чем у `READ COMMITTED`.

```text
READ COMMITTED
T1: SELECT Price → 100        shared lock снят сразу
T2: UPDATE Price = 120; COMMIT ← ничто не мешает
T1: SELECT Price → 120        ← non-repeatable read

REPEATABLE READ
T1: SELECT Price → 100        shared lock держится
T2: UPDATE Price = 120        ← ждёт конца T1
T1: SELECT Price → 100
```

`SERIALIZABLE` ставит ещё и key-range lock — блокировку диапазона ключей в индексе. Она закрывает ключи под условием запроса и промежуток до следующего ключа индекса включительно. Внутри этого диапазона нельзя вставить, изменить или удалить ключ, поэтому phantom не появится.

```text
SERIALIZABLE: SELECT ... WHERE Amount BETWEEN 100 AND 200

индекс по Amount:   90 │ 120   150   180   300 │
                       └──── key-range lock ───┘
другая транзакция: INSERT Amount = 170   → ждёт конца транзакции
другая транзакция: INSERT Amount = 250   → тоже ждёт: lock доходит до ключа 300
```

Для key-range lock нужен индекс, по которому проверяется условие диапазона. `SERIALIZABLE` — самый строгий уровень с самой низкой конкурентностью, и Microsoft советует брать его только при необходимости.

### NOLOCK

`NOLOCK` — table hint, который прямо в `FROM` делает чтение одной таблицы `READ UNCOMMITTED`: оно не ждёт блокировок и платит корректностью. Уровень `READ UNCOMMITTED` делает то же для всех таблиц транзакции.

- **Данные, которых не было.** Dirty read видит изменения, которые потом откатятся.
- **Строка дважды или ни разу.** Если другая транзакция передвинула ключ строки вперёд по ходу сканирования, скан прочитает её второй раз. Если назад, в уже пройденную часть, скан её не увидит.

```text
Скан индекса идёт по ключам слева направо:

  10   20   30   ...   90
  ↑ прочитал строку с ключом 10
  другая транзакция меняет ключ 10 → 95
                              ... 95  ← скан дошёл и читает ту же строку снова
```

Двойное чтение и пропуск строк при перемещении ключа бывают и в `READ COMMITTED` на блокировках: там shared lock держится только на текущей строке.

## Read Committed Snapshot

RCSI, или `READ COMMITTED SNAPSHOT`, — тот же `READ COMMITTED`, но построенный на row versioning. Чтение не ставит shared lock, а берёт последнюю зафиксированную версию строки. Microsoft предлагает RCSI вместо `NOLOCK`: блокировок меньше, а dirty read нет.

Каждый оператор видит snapshot данных, зафиксированных на момент его начала. Чтение под RCSI не ставит блокировок на строки и страницы, поэтому чтение не блокирует запись, а запись не блокирует чтение.

```text
Цена = 100. T1 выполнила UPDATE Price = 120 и ещё не сделала COMMIT

T2: SELECT Price
    READ COMMITTED на блокировках → ждёт COMMIT или ROLLBACK от T1
    RCSI                          → сразу получает 100, последнюю зафиксированную версию
```

RCSI включают на всю базу:

```sql
ALTER DATABASE Shop SET READ_COMMITTED_SNAPSHOT ON;
```

Код приложения не меняется: оно продолжает работать на обычном `READ COMMITTED`. По умолчанию RCSI выключен в SQL Server и включён в Azure SQL Database.

Под RCSI по версиям идёт любое чтение, в том числе чтение таблиц, которые `UPDATE` берёт в join или подзапросе. Сами изменяемые строки меняются в их текущей версии, под блокировками. Если приложение прочитало остаток, а потом записало новое значение, изменение строки между этими шагами RCSI не заметит. Lost update здесь возможен так же, как в обычном `READ COMMITTED`.

### Version Cost

Долгая транзакция мешает SQL Server удалять старые версии строк, и они копятся. Версии лежат в `tempdb`, а в Azure SQL Database и Azure SQL Managed Instance — в самой базе. Версия удаляется, только когда становится старше самой ранней транзакции, которой она ещё может понадобиться.

```text
10:00  T1 (SNAPSHOT) стартует и долго не завершается
10:01  UPDATE → версия v1
10:05  UPDATE → версия v2
10:20  UPDATE → версия v3
       v1, v2, v3 моложе T1 → ни одна не удаляется
11:00  T1 завершилась → старые версии можно удалять
```

Если `tempdb` с версиями заполнится, обновления пойдут без версий, а чтения могут начать падать.

## Snapshot Isolation

`SNAPSHOT` даёт один snapshot на всю транзакцию: каждый её оператор видит данные, зафиксированные до её начала. RCSI берёт snapshot заново для каждого оператора. Snapshot берётся при первом обращении к данным, а не при `BEGIN TRAN`.

Update conflict — ситуация, когда строку, которую `SNAPSHOT`-транзакция хочет изменить, после её старта изменила и зафиксировала другая транзакция. SQL Server прерывает `SNAPSHOT`-транзакцию с ошибкой 3960 и сам её откатывает. Так `SNAPSHOT` ловит lost update: запись по устаревшему чтению молча не пройдёт.

```text
T1 (SNAPSHOT): первое чтение, Stock = 10        ← snapshot T1
T2:            UPDATE Stock = 9; COMMIT
T1:            UPDATE Stock = 9                 → ошибка 3960, T1 откачена
```

| | RCSI | `SNAPSHOT` |
|---|---|---|
| Snapshot | на начало оператора | на начало транзакции |
| Включается | `READ_COMMITTED_SNAPSHOT ON` | `ALLOW_SNAPSHOT_ISOLATION ON` |
| Код приложения | не меняется | явно выбирает уровень `SNAPSHOT` |
| Строку, которую пишем, уже изменили | ошибки 3960 нет | update conflict, ошибка 3960 |
| По умолчанию | `OFF` в SQL Server, `ON` в Azure SQL Database | `OFF` в SQL Server, `ON` в Azure SQL Database |

Отключить проверку конфликтов нельзя: приложение ловит 3960 и повторяет операцию. Если конфликтов много, `SNAPSHOT` — не лучший выбор. Если мало, он выигрывает: неблокирующее чтение заметно снижает вероятность deadlock в сложных транзакциях.

Без `SNAPSHOT` lost update закрывают table hint `UPDLOCK`. Он держит блокировку на прочитанное до конца транзакции, и чужие попытки обновить строку ждут. В `SNAPSHOT` тот же `UPDLOCK` на `SELECT` в начале транзакции снижает число конфликтов.

```sql
BEGIN TRANSACTION;
SELECT @stock = Stock FROM Products WITH (UPDLOCK) WHERE Id = @id; -- вторая такая же транзакция ждёт здесь
UPDATE Products SET Stock = @stock - 1 WHERE Id = @id;
COMMIT;
```

### SNAPSHOT vs SERIALIZABLE

Оба уровня запрещают dirty read, non-repeatable read и phantom, но `SNAPSHOT` может дать результат, недостижимый при `SERIALIZABLE`. Причина в том, что конфликт проверяется только для строк, которые транзакция изменяет. Две транзакции, которые читают общие данные и пишут разные строки, обе фиксируются.

Microsoft показывает это на шарах:

```text
До:   шар 1 = белый, шар 2 = чёрный

T1:   UPDATE Marbles SET Color = 'белый'  WHERE Color = 'чёрный'  → меняет шар 2
T2:   UPDATE Marbles SET Color = 'чёрный' WHERE Color = 'белый'   → меняет шар 1

SNAPSHOT:      обе видят snapshot «до», пишут разные строки, конфликта нет
               → шар 1 = чёрный, шар 2 = белый: цвета поменялись крест-накрест
SERIALIZABLE:  одна транзакция ждёт другую → все шары одного цвета
```

## Transactions in .NET

Из .NET транзакцией управляют через `TransactionScope` или через EF Core. У обоих есть умолчания, которые расходятся с умолчаниями SQL Server.

### TransactionScope

`TransactionScope` создаёт ambient transaction — общую транзакцию, к которой присоединяется код внутри scope. Если код не вызвал `Complete`, транзакция откатывается.

| Настройка | По умолчанию | Что важно |
|---|---|---|
| Уровень изоляции | `Serializable` | строже, чем `READ COMMITTED` у SQL Server; задают через `TransactionOptions` |
| `TransactionScopeOption` | `Required`: присоединиться к ambient transaction или создать новую | `RequiresNew` всегда начинает новую транзакцию, `Suppress` выполняет код вне транзакции |
| Переход через `await` | выключен | без `TransactionScopeAsyncFlowOption.Enabled` транзакция теряется после `await` |
| Timeout | 1 минута, максимум 10 минут | |

Вложенный scope без `Complete` сразу прерывает ambient transaction.

Второе соединение внутри scope может превратить транзакцию в распределённую через MSDTC. В .NET 7+ это по умолчанию выключено, и такая эскалация бросает `NotSupportedException`.

### Pooled Connections

В SQL Server уровень изоляции переживает возврат соединения в пул ADO.NET. Уровень, заданный командой `SET TRANSACTION ISOLATION LEVEL`, живёт на соединении, пока его явно не сменят. Поэтому следующий код, который возьмёт это соединение из пула, унаследует, например, `SERIALIZABLE` от прошлого запроса. В Azure SQL Managed Instance сброс соединения из пула возвращает `READ COMMITTED`.

### EF Core

Один вызов `SaveChanges` по умолчанию сам выполняется в транзакции: сохранятся либо все изменения, либо ни одно. Если несколько `SaveChanges` должны стать одной единицей, транзакцию открывают явно через `Database.BeginTransactionAsync`. Внутри уже открытой транзакции `SaveChanges` сам ставит savepoint.

Execution strategy — механизм EF Core, который повторяет операцию после временного сбоя соединения. Retrying strategy и транзакция, открытая вручную, несовместимы: EF бросает `InvalidOperationException`. Решение — отдать стратегии весь блок с транзакцией, чтобы при сбое он повторялся целиком.

```csharp
var strategy = db.Database.CreateExecutionStrategy();
await strategy.ExecuteAsync(async () =>
{
    await using var ctx = await contextFactory.CreateDbContextAsync(); // новый context на попытку
    await using var tx = await ctx.Database.BeginTransactionAsync();
    // изменения и await ctx.SaveChangesAsync();
    await tx.CommitAsync();
});
```

`DbContext` создают внутри делегата заново. Старый context начнёт повтор из грязного состояния и может упасть или молча потерять строки первой попытки.

Остаётся тонкость с commit. Если соединение рвётся во время commit, исход транзакции неизвестен. Повтор может создать дубликат, если первая попытка на самом деле зафиксировалась.

## Key Takeaways

- Транзакция фиксируется целиком или откатывается. Без `BEGIN TRANSACTION` каждый оператор — отдельная транзакция, это autocommit.
- Write-ahead logging: страница не уходит на диск раньше своей записи в логе, а commit по умолчанию ждёт сброса лога на диск.
- Вложенных транзакций нет: внутренний `COMMIT` лишь уменьшает `@@TRANCOUNT`, `ROLLBACK` откатывает всё. Частичный откат — только к savepoint.
- С выключенным `XACT_ABORT` многие ошибки откатывают только оператор. `SET XACT_ABORT ON` и `ROLLBACK` после ошибки не оставляют половинчатых и брошенных транзакций.
- Уровень изоляции управляет чтением: `READ COMMITTED` по умолчанию, `REPEATABLE READ` держит shared locks, `SERIALIZABLE` добавляет key-range locks.
- `NOLOCK` видит незафиксированные данные и может прочитать строку дважды или пропустить. Вместо него — RCSI или `SNAPSHOT`.
- RCSI берёт snapshot на каждый оператор, `SNAPSHOT` — один на транзакцию, с ошибкой 3960 при update conflict. Долгая транзакция не даёт удалять старые версии строк.
- `TransactionScope` по умолчанию `Serializable` и без `AsyncFlowOption` теряется на `await`. EF Core с retry повторяет транзакцию целиком в новом `DbContext`.

## Questions

> [!qard]- Что гарантирует ACID?
> Atomicity — всё или ничего, Consistency — данные корректны после транзакции, Isolation — параллельные транзакции отгорожены друг от друга, Durability — по умолчанию результат завершённой транзакции переживает сбой.

> [!qard]- Как SQL Server гарантирует durability?
> Через write-ahead logging: страница данных не пишется на диск раньше своей записи в логе, а commit по умолчанию возвращается только после сброса лога на диск. После сбоя лог накатывает зафиксированное и откатывает незавершённое.

> [!qard]- Есть ли в SQL Server вложенные транзакции?
> Независимых нет. Внутренний `BEGIN` и `COMMIT` только меняют `@@TRANCOUNT`, фиксирует внешний `COMMIT`, а `ROLLBACK` откатывает всё. Частичный откат возможен только к savepoint.

> [!qard]- Зачем нужен `SET XACT_ABORT ON`?
> С выключенным `XACT_ABORT` многие ошибки откатывают только упавший оператор, и транзакция может зафиксироваться наполовину. С `XACT_ABORT ON` любая runtime error откатывает всю транзакцию, и Microsoft называет его среди средств против брошенных транзакций.

> [!qard]- Какие аномалии разрешает каждый уровень изоляции?
> `READ UNCOMMITTED` — все три, `READ COMMITTED` — non-repeatable read и phantom, `REPEATABLE READ` — только phantom. `SNAPSHOT` и `SERIALIZABLE` запрещают dirty read, non-repeatable read и phantom.

> [!qard]- Как `SERIALIZABLE` защищает от phantom?
> Он ставит key-range locks на ключи под условием запроса и промежуток до следующего ключа индекса и держит их до конца транзакции. Вставить, изменить или удалить ключ внутри диапазона другие транзакции не могут.

> [!qard]- Почему `NOLOCK` опасен?
> Он читает незафиксированные данные, которые могут откатиться, и может прочитать строку дважды или пропустить, если её ключ сдвинулся во время скана. Microsoft предлагает вместо него RCSI или `SNAPSHOT`.

> [!qard]- Чем RCSI отличается от `SNAPSHOT`?
> RCSI берёт snapshot на начало каждого оператора и включается для всей базы без изменения кода. `SNAPSHOT` держит один snapshot на всю транзакцию, его выбирают явно, и при изменении чужой зафиксированной строки он падает с update conflict 3960.

> [!qard]- Равен ли `SNAPSHOT` уровню `SERIALIZABLE`?
> Нет. `SNAPSHOT` проверяет конфликты только для строк, которые пишет, поэтому две транзакции, читающие общие данные и пишущие разные строки, обе фиксируются. Результат может быть недостижим при `SERIALIZABLE`.

> [!qard]- Как защититься от lost update?
> Читать строку с `UPDLOCK`, чтобы чужое обновление ждало конца транзакции, или работать в `SNAPSHOT`, где запись по устаревшему чтению падает с ошибкой 3960. RCSI от lost update не защищает.

> [!qard]- Какой уровень изоляции у `TransactionScope` по умолчанию?
> `Serializable`, строже `READ COMMITTED` у SQL Server. Нужный уровень задают через `TransactionOptions`.

> [!qard]- Почему retrying execution strategy не работает с транзакцией, открытой вручную?
> Они несовместимы, и EF бросает `InvalidOperationException`. Весь блок с транзакцией отдают в `ExecuteAsync`, чтобы при сбое он повторялся целиком, и внутри создают новый `DbContext`.

## References

- [Transaction locking and row versioning guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide)
- [SET TRANSACTION ISOLATION LEVEL — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-transaction-isolation-level-transact-sql)
- [Table hints — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table)
- [Transaction log architecture and management guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-log-architecture-and-management-guide)
- [Control transaction durability — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/logs/control-transaction-durability)
- [SET XACT_ABORT — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-xact-abort-transact-sql)
- [TRY...CATCH — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/try-catch-transact-sql)
- [SAVE TRANSACTION — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/save-transaction-transact-sql)
- [Understand and resolve blocking problems — Microsoft Learn](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/understand-resolve-blocking)
- [Deadlocks guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-deadlocks-guide)
- [Snapshot isolation in SQL Server (ADO.NET) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql/snapshot-isolation-in-sql-server)
- [How to avoid transaction isolation level issues on Azure SQL — Azure Database Support Blog](https://techcommunity.microsoft.com/t5/azure-database-support-blog/how-to-avoid-transaction-isolation-level-issues-on-azure-sql/ba-p/3967757)
- [Serializable vs. snapshot isolation level — Microsoft SQL Server blog](https://techcommunity.microsoft.com/blog/sqlserver/serializable-vs-snapshot-isolation-level/383281)
- [Implementing an implicit transaction using TransactionScope — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/data/transactions/implementing-an-implicit-transaction-using-transaction-scope)
- [Using transactions — EF Core, Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/saving/transactions)
- [Connection resiliency — EF Core, Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/miscellaneous/connection-resiliency)
