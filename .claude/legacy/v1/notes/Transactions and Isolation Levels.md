---
title: "Transactions and Isolation Levels"
summary: "Транзакция в SQL Server выполняется целиком или никак, а уровень изоляции решает, какие чужие изменения видит её чтение и ждёт ли оно пишущих."
tags: [sql, transactions, isolation-levels, acid, locking, sql-server]
format: focused
status: in-progress
publish: true
order: 11
created: 2026-12-10
---

> [!summary]
> Транзакция — единица работы, которая выполняется целиком или не выполняется совсем. Уровень изоляции решает, какие чужие изменения увидит её чтение. По умолчанию SQL Server читает в `READ COMMITTED` через locks и ждёт пишущие транзакции. Уровни, которые читают версии строк, не ждут, но у каждого уровня своя цена.

## ACID

Транзакция — атомарная единица работы: выполняются либо все её изменения, либо ни одно. ACID — четыре свойства, которые SQL Server обещает для транзакции:

- **Atomicity.** Всё или ничего: половина транзакции в базе не останется.
- **Consistency.** После завершения транзакция оставляет все данные в согласованном состоянии.
- **Isolation.** Изменения параллельных транзакций изолированы друг от друга. Насколько строго — решает уровень изоляции, о нём большая часть заметки.
- **Durability.** Результат завершённой fully durable транзакции переживёт даже сбой системы. Зафиксированную транзакцию с delayed durability при сбое всё же можно потерять.

Классический пример — перевод денег. Списание и зачисление должны пройти вместе, иначе деньги исчезнут или появятся из ниоткуда:

```sql
BEGIN TRANSACTION;
UPDATE Accounts SET Balance = Balance - 100 WHERE Id = 1;
UPDATE Accounts SET Balance = Balance + 100 WHERE Id = 2;
COMMIT;
```

Если транзакция охватывает несколько серверов, она распределённая. Её фиксируют через two-phase commit: сначала фаза prepare, потом фаза commit. Транзакция между несколькими базами одного экземпляра формально тоже распределённая, но для пользователя работает как локальная.

## Write-Ahead Logging

Durability в SQL Server держится на логе транзакций. Работает правило write-ahead logging: изменённая страница данных не попадает на диск раньше своей записи в логе.

Записи лога сначала копятся в log buffer — буфере в памяти перед диском. Лог сбрасывается на диск при каждом commit или когда log buffer заполнился. Commit возвращает управление клиенту только после того, как лог транзакции записан на диск. Такой commit называют fully durable.

| Момент | Лог на диске | Страница данных на диске |
|---|---|---|
| после `UPDATE` | может уже быть, а может и нет | может, но не раньше своей записи лога |
| ответ клиенту на `COMMIT` | да | может быть ещё старой |
| позже | да | новая |

Поэтому после сбоя зафиксированные данные не теряются. SQL Server делает recovery по логу: изменения, которые не успели попасть в файлы данных, накатываются заново, а незавершённые транзакции откатываются.

### Delayed Durability

Delayed durability подтверждает commit раньше, чем лог попал на диск. Клиент получает ответ раньше, но при сбое такие данные можно потерять.

Включают её параметром базы `DELAYED_DURABILITY`:

- **`DISABLED`** — по умолчанию, все транзакции fully durable.
- **`ALLOWED`** — delayed durability разрешена.
- **`FORCED`** — delayed durability включена принудительно.

Кросс-базовые и распределённые транзакции всегда fully durable, какой бы ни был параметр.

## Transaction Modes

По умолчанию SQL Server работает в autocommit: каждый оператор фиксируется или откатывается сам по себе. Чтобы объединить несколько операторов, транзакцию открывают явно.

| Режим | Как начинается | Как заканчивается |
|---|---|---|
| Autocommit | сам, на каждый оператор | сам, после оператора |
| Explicit | `BEGIN TRANSACTION` | `COMMIT` или `ROLLBACK` |
| Implicit | сам, после завершения предыдущей | `COMMIT` или `ROLLBACK` |
| Batch-scoped | только в MARS | откат, если batch закончился без commit |

Implicit режим включают через `SET IMPLICIT_TRANSACTIONS ON`. После этого новая транзакция стартует сама, как только закончилась предыдущая, а закрывать её всё равно нужно явно.

Batch-scoped транзакции встречаются только в MARS. MARS — режим, в котором на одном соединении одновременно активны несколько запросов.

## Nested Transactions and Savepoints

Независимых вложенных транзакций в SQL Server нет. Внутренний `BEGIN TRANSACTION` не открывает новую транзакцию, а только увеличивает счётчик `@@TRANCOUNT`.

Каждый `BEGIN TRANSACTION` прибавляет к `@@TRANCOUNT` единицу, каждый `COMMIT` — вычитает. Внутренний `COMMIT` ничего не фиксирует. Всё фиксирует только внешний `COMMIT`, когда счётчик доходит до нуля.

```text
BEGIN TRANSACTION        @@TRANCOUNT = 1
  BEGIN TRANSACTION      @@TRANCOUNT = 2
  COMMIT                 @@TRANCOUNT = 1  ← ничего не зафиксировано
COMMIT                   @@TRANCOUNT = 0  ← фиксируется всё
```

С `ROLLBACK` всё наоборот. `ROLLBACK` без имени откатывает и внешнюю, и все внутренние транзакции и обнуляет `@@TRANCOUNT`.

Откатить только часть работы можно через savepoint — именованную точку внутри транзакции. Её ставят через `SAVE TRANSACTION`, а `ROLLBACK TRANSACTION <имя>` откатывает изменения после неё. Locks, взятые после savepoint, при этом снимаются.

Из этого правила есть два исключения. Остаются эскалированные locks: так называют случай, когда много row locks заменили одним table lock. Остаются и конвертированные locks, то есть те, что сменили режим, например с чтения на запись.

В распределённых транзакциях `SAVE TRANSACTION` не поддерживается.

Отсюда типичный pattern процедуры, которую могут вызвать как внутри чужой транзакции, так и без неё:

```sql
IF @@TRANCOUNT > 0
    SAVE TRANSACTION ImportOrders;  -- нас вызвали внутри транзакции: ставим savepoint
ELSE
    BEGIN TRANSACTION;              -- транзакции нет: открываем свою
```

При ошибке процедура откатывается к своему savepoint и не трогает работу вызывающего кода. Если транзакция своя, процедура откатывает её целиком.

## Error Handling

По умолчанию runtime error откатывает только упавший оператор, а транзакция продолжается. Если после ошибки выполнится `COMMIT`, он зафиксирует всё, что прошло успешно:

```sql
BEGIN TRANSACTION;
INSERT INTO Orders (Id, CustomerId) VALUES (1, 42);
INSERT INTO OrderLines (OrderId, ProductId) VALUES (1, 999); -- падает на foreign key
COMMIT; -- заказ без строк зафиксирован
```

Это поведение меняет `SET XACT_ABORT ON`. С ним любая runtime error откатывает всю транзакцию. Несколько деталей, о которых спрашивают:

- **По умолчанию `OFF`.** В обычном T-SQL `XACT_ABORT` выключен, а внутри trigger включён.
- **Тяжёлые ошибки откатывают всё и так.** Даже при `OFF` серьёзная ошибка может откатить всю транзакцию.
- **Ошибки компиляции от него не зависят.** Например, синтаксическая ошибка ведёт себя одинаково при любом значении.
- **`THROW` и `RAISERROR` ведут себя по-разному.** Ошибка из `THROW` при `XACT_ABORT ON` откатывает транзакцию, из `RAISERROR` — нет.

`TRY...CATCH` ловит не всё. Он не ловит attention — так называют client timeout, отмену запроса и разрыв соединения. Ещё он не ловит ошибки компиляции и разрешения имён в том же batch или той же процедуре, где стоит сам `TRY`.

Внутри `CATCH` важно понять, в каком состоянии транзакция. Это говорит `XACT_STATE()`:

| `XACT_STATE()` | Что значит | Что можно сделать |
|---|---|---|
| 1 | активная транзакция, её можно зафиксировать | `COMMIT` или `ROLLBACK` |
| 0 | транзакции нет | ничего откатывать не надо |
| -1 | транзакция uncommittable | только читать и делать полный `ROLLBACK` |

В uncommittable транзакции запрещены и `COMMIT`, и откат к savepoint. `@@TRANCOUNT` такое состояние не показывает. Поэтому в обработчике ошибок смотрят на `XACT_STATE()`:

```sql
SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;
    -- те же два INSERT
    COMMIT;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK;
    THROW;
END CATCH
```

Обратное тоже верно: `XACT_STATE()` не показывает вложенность, её видно только по `@@TRANCOUNT`.

## Concurrency Anomalies

Когда транзакции идут параллельно, без изоляции они видят и портят работу друг друга. Типичных аномалий четыре:

| Аномалия | Что происходит | Пример |
|---|---|---|
| Lost update | две транзакции прочитали строку, потом обе обновили её по исходно прочитанному значению | обе прочитали остаток 10 и обе записали 9: одна продажа потерялась |
| Dirty read | транзакция читает строку, которую другая ещё меняет и не зафиксировала | отчёт учёл оплату, которую потом откатили |
| Non-repeatable read | одна и та же строка при повторном чтении даёт другие данные | статус заказа был `Pending`, при втором чтении — `Paid` |
| Phantom | два одинаковых запроса в одной транзакции возвращают разный набор строк | `COUNT(*)` по новым заказам дал 5, потом 6 |

## Isolation Levels

Уровень изоляции решает, от каких из этих аномалий защищено чтение. В SQL Server пять уровней, и по таблице Microsoft они различаются так:

| Уровень | Dirty read | Non-repeatable read | Phantom |
|---|---|---|---|
| `READ UNCOMMITTED` | да | да | да |
| `READ COMMITTED` | нет | да | да |
| `REPEATABLE READ` | нет | нет | да |
| `SNAPSHOT` | нет | нет | нет |
| `SERIALIZABLE` | нет | нет | нет |

По умолчанию работает `READ COMMITTED`.

Уровень изоляции в основном защищает чтение. Изменённые данные на любом уровне держат exclusive lock до конца транзакции. Exclusive lock — это lock на запись: пока он стоит, никто другой не изменит эти данные и не поставит на них свой lock.

Но запись от уровня всё же зависит. От него зависит, как `UPDATE` находит свои строки. Под `SNAPSHOT` запись может даже упасть с ошибкой, если строку успел изменить кто-то другой.

Уровень задаётся на соединение и действует, пока его явно не сменят:

```sql
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
```

Несколько правил вокруг этого:

- **Table hint сильнее.** Hint в `FROM`, например `WITH (NOLOCK)`, переопределяет уровень для одной таблицы.
- **Смена посреди транзакции.** Уже прочитанное остаётся под правилами старого уровня, новое чтение подчиняется новому.
- **Процедуры и trigger.** Уровень, заданный внутри stored procedure или trigger, при возврате управления сбрасывается к прежнему.

## READ UNCOMMITTED and NOLOCK

`READ UNCOMMITTED` читает строки, не дожидаясь пишущих транзакций, и видит их незафиксированные изменения. Hint `NOLOCK` делает то же самое, но для одной таблицы.

Его ставят ради скорости, но платят корректностью:

- **Данные, которых не было.** Dirty read может показать строку, которую чужая транзакция потом откатит. Отчёт посчитает оплату, которой в базе так и не появилось.
- **Дубли и пропуски.** Строку можно прочитать дважды или пропустить, если другая транзакция переместила её ключ по ходу сканирования индекса. Это бывает и при обычном `READ COMMITTED` на locks.
- **Пропуски при page split.** Page split — это когда страница переполнилась и часть её строк переехала на новую страницу. При allocation order scan, то есть чтении страниц в порядке их размещения в файле, такие строки могут пропасть. Это случается только при `READ UNCOMMITTED`.
- **На запись не работает.** В `UPDATE` и `DELETE` `NOLOCK` на изменяемой таблице игнорируется. Писать его там устарело.
- **Ломает `SERIALIZABLE`.** `NOLOCK` внутри транзакции `SERIALIZABLE` снимает защиту от phantom для этой таблицы.

Microsoft предлагает вместо `NOLOCK` использовать RCSI или `SNAPSHOT`, о них разделы ниже. Locks там тоже меньше, но dirty read нет.

## Read Committed

`READ COMMITTED` по умолчанию читает через shared locks. Shared lock — lock на чтение: другие тоже могут читать строку, но изменить её не могут, пока он стоит.

Поэтому чтение ждёт, пока пишущая транзакция завершится и снимет свой exclusive lock. Зато свои shared locks чтение держит недолго:

- **Row lock** снимается до перехода к следующей строке.
- **Page lock** снимается при чтении следующей страницы.
- **Table lock** снимается в конце оператора.

Отсюда и аномалии этого уровня. Строку, которую вы уже прочитали, другая транзакция может сразу изменить. Повторное чтение вернёт другие данные.

## Repeatable Read

`REPEATABLE READ` держит shared locks на всё прочитанное до конца транзакции, а не снимает их сразу. Поэтому прочитанную строку никто не изменит, пока вы не закончили, и повторное чтение даст тот же результат.

Цена — конкурентность ниже, чем у `READ COMMITTED`: пишущие транзакции ждут. При этом phantom остаётся. Другие транзакции могут вставить новые строки под условие вашего запроса, и второй `SELECT COUNT(*)` по новым заказам вернёт больше строк, чем первый.

## Read Committed Snapshot

RCSI, read committed snapshot isolation, — тот же `READ COMMITTED`, но чтение берёт последнюю зафиксированную версию строки вместо shared locks. При RCSI каждый оператор видит согласованный snapshot данных на момент своего начала.

Чтение берёт только `Sch-S` — lock, который лишь не даёт поменять схему таблицы во время запроса. Locks на страницы и строки оно не ставит. Поэтому чтение не блокирует запись, а запись не блокирует чтение.

| | `READ COMMITTED` на locks | RCSI |
|---|---|---|
| Что берёт чтение | shared locks | только `Sch-S` на таблицу |
| Чтение и пишущая транзакция | чтение ждёт | чтение не ждёт, видит прошлую версию |
| Согласованность | на момент чтения строки | snapshot на начало оператора |
| По умолчанию | SQL Server, Managed Instance | Azure SQL Database |

RCSI включается для всей базы через `ALTER DATABASE ... SET READ_COMMITTED_SNAPSHOT ON`. Пока команда выполняется, в базе не должно быть других открытых соединений, но single-user mode не нужен. Приложение продолжает использовать обычный `READ COMMITTED`, код менять не надо.

Без optimized locking запись под RCSI работает как в обычном `READ COMMITTED`. `UPDATE` находит строки по актуальным данным и ставит на них update locks. Update lock — lock перед изменением: читать строку другим он не мешает, но второй такой же lock на неё не встанет. RCSI при этом не проверяет, изменил ли кто-то строку после начала оператора.

С optimized locking, который в Azure SQL Database включён всегда, `UPDATE` под RCSI читает последнюю зафиксированную версию, а конфликты движок обнаруживает и повторяет сам.

Microsoft рекомендует RCSI для всех приложений, кроме тех, что полагаются на блокирующее поведение обычного `READ COMMITTED`. Если код рассчитывал, что чтение дождётся пишущей транзакции, под RCSI он вместо ожидания сразу получит старую версию строки. Вернуть ожидание для отдельного оператора можно hint `READCOMMITTEDLOCK`: с ним чтение снова ставит shared locks.

Цена RCSI — хранение версий. Версии, созданные или прочитанные под RCSI, хранятся до конца транзакции, хотя согласованность у RCSI на уровне оператора.

## Snapshot Isolation

`SNAPSHOT` даёт snapshot на всю транзакцию, а не на один оператор. Все операторы транзакции видят данные, зафиксированные до её начала.

Транзакция начинается в момент первого обращения к данным, а не на `BEGIN TRANSACTION`. Поэтому snapshot берётся на момент первого обращения к данным. Свои изменения транзакция `SNAPSHOT` видит.

При чтении транзакция `SNAPSHOT` locks не берёт. Исключение — время, когда база проходит recovery.

| | RCSI | `SNAPSHOT` |
|---|---|---|
| Snapshot | на начало оператора | на начало транзакции |
| Параметр базы | `READ_COMMITTED_SNAPSHOT ON` | `ALLOW_SNAPSHOT_ISOLATION ON` |
| Код приложения | без изменений | явный `SET TRANSACTION ISOLATION LEVEL SNAPSHOT` |
| Ошибка update conflict | нет | есть |

`ALLOW_SNAPSHOT_ISOLATION` по умолчанию `OFF` в SQL Server и Managed Instance и `ON` в Azure SQL Database. Но и при включённом параметре сессия должна сама выбрать `SNAPSHOT` до начала транзакции. Если переключиться на `SNAPSHOT` с другого уровня посреди транзакции, она откатится.

Если транзакция `SNAPSHOT` обращается к другой базе, в той базе тоже должен быть включён `ALLOW_SNAPSHOT_ISOLATION`.

### Update Conflict

Транзакция `SNAPSHOT` падает с update conflict, если строку, которую она меняет, после её старта изменила и зафиксировала другая транзакция. Иначе она перезаписала бы чужое изменение, опираясь на устаревший snapshot.

```text
T1 (SNAPSHOT)                         T2
читает остаток = 10
                                      UPDATE остаток = 9, COMMIT
UPDATE остаток = 9
  → ошибка 3960, T1 откатывается
```

Конфликт приходит как ошибка 3960, и транзакция откатывается автоматически. Отключить проверку нельзя: обрабатывать конфликт и повторять операцию должно приложение.

Число конфликтов снижает hint `UPDLOCK` на `SELECT` в начале транзакции. Он ставит update lock уже при чтении. Если конфликтов всё равно много, `SNAPSHOT` может быть не лучшим выбором. Зато неблокирующее чтение заметно снижает вероятность deadlock в сложных транзакциях.

## Snapshot vs Serializable

`SNAPSHOT` не равен `SERIALIZABLE`, хотя оба запрещают все три аномалии из таблицы. `SNAPSHOT` проверяет конфликт только для строк, которые транзакция изменяет. Поэтому две транзакции, которые читают общие данные, но пишут разные строки, обе зафиксируются.

Microsoft показывает это на шарах. В таблице есть чёрные и белые шары. T1 перекрашивает все чёрные в белый, T2 одновременно перекрашивает все белые в чёрный:

| | Шары 1 и 3 | Шары 2 и 4 |
|---|---|---|
| До | чёрные | белые |
| После `SNAPSHOT` | белые | чёрные |
| После `SERIALIZABLE` | все одного цвета | все одного цвета |

При `SNAPSHOT` каждая транзакция видит исходный snapshot и меняет свои строки. Пересечений по записи нет, обе фиксируются, и цвета меняются крест-накрест. При `SERIALIZABLE` одна транзакция ждёт другую, и вторая перекрашивает уже результат первой. Результат `SNAPSHOT` при `SERIALIZABLE` недостижим.

> [!warning] Unverified
> Такую аномалию обычно называют write skew. Документация Microsoft Learn этот термин не использует.

## Serializable and Range Locks

`SERIALIZABLE` не даёт другим транзакциям вставить строку в диапазон ключей, который вы уже прочитали. Так он и убирает phantom.

Для этого SQL Server ставит key-range locks. Key-range lock закрывает диапазон ключей индекса, подходящий под условие оператора, и держится до конца транзакции. Внутри диапазона он блокирует insert, update и delete ключей.

Раз lock стоит на ключах индекса, без индекса его не поставить. Нужен индекс, через который query processor проверяет условие диапазона.

> [!warning] Unverified
> Без подходящего индекса SQL Server блокирует более крупный ресурс, вплоть до всей таблицы.

Типичный случай — «проверить и вставить», например бронь переговорки на слот:

```sql
SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
BEGIN TRANSACTION;
IF NOT EXISTS (SELECT 1 FROM Bookings WHERE RoomId = 7 AND SlotStart = @slot)
    INSERT INTO Bookings (RoomId, SlotStart) VALUES (7, @slot);
COMMIT;
```

На `READ COMMITTED` две такие транзакции могут обе не найти брони и обе вставить строку. На `SERIALIZABLE` прочитанный диапазон закрыт для вставки до конца транзакции.

`SERIALIZABLE` действует как hint `HOLDLOCK` на всех таблицах всех `SELECT` в транзакции, а сам `HOLDLOCK` — это `SERIALIZABLE` для одной таблицы.

Это самый строгий уровень с самой низкой конкурентностью, и Microsoft советует брать его только при необходимости. Locks держатся дольше, и транзакции чаще ждут друг друга. Если дело дошло до deadlock, жертва получает ошибку 1205, и транзакцию повторяют.

## Preventing Lost Updates

Lost update лечат двумя способами: заранее заблокировать строку или при записи проверить, что её никто не менял.

| | Pessimistic | Optimistic |
|---|---|---|
| Идея | заблокировать строку при чтении | проверить при записи |
| Чем | `UPDLOCK` | concurrency token в EF Core |
| Конкурент | ждёт | получает ошибку и повторяет |

**Pessimistic.** Hint `UPDLOCK` ставит update locks при чтении и держит их до конца транзакции. Другие попытки обновить эти строки ждут, пока первая транзакция не завершится:

```sql
SELECT Stock FROM Products WITH (UPDLOCK) WHERE Id = @id;
```

**Optimistic.** EF Core locks не ставит, а сохранение падает, если данные изменились после чтения. Атрибут `[Timestamp]` или `IsRowVersion()` отображает свойство на SQL Server `rowversion`. Это значение меняется при каждом изменении строки.

```csharp
public sealed class Product
{
    public int Id { get; set; }
    public int Stock { get; set; }
    [Timestamp] public byte[] Version { get; set; } = null!;
}
```

EF Core добавляет этот token в `WHERE` у `UPDATE` и `DELETE`. Если кто-то успел изменить строку, условие не совпадёт и затронуто будет ноль строк. Тогда `SaveChanges` бросает `DbUpdateConcurrencyException`.

Чтобы разрешить конфликт, EF Core даёт три набора значений:

- **Current values** — то, что приложение пыталось записать.
- **Original values** — то, что было прочитано из базы.
- **Database values** — то, что лежит в базе сейчас.

Token можно вести и в приложении: через `[ConcurrencyCheck]` или `IsConcurrencyToken()`, например на GUID, который код меняет при каждом сохранении.

Уровни изоляции укладываются в ту же схему. По документации EF Core, `REPEATABLE READ` в SQL Server — пессимистичный подход через shared locks, а `SNAPSHOT` — оптимистичный, с ошибкой при конфликте. Но повышать уровень изоляции плохо, если транзакция ждёт ввода пользователя: она живёт слишком долго.

> [!warning] Unverified
> Атомарный `UPDATE Products SET Stock = Stock - 1 WHERE Id = @id` вместо чтения и последующей записи защищает от lost update без явных hints.

## TransactionScope

`TransactionScope` из System.Transactions делает транзакцию для блока кода: соединения, открытые внутри блока, работают в ней. По умолчанию он берёт уровень `Serializable`. Это самый строгий уровень, поэтому обычно его задают явно.

Транзакцию, которую открыл scope, называют ambient transaction. Она неявно доступна всему коду внутри блока. Как новый scope относится к уже открытой ambient transaction, задаёт `TransactionScopeOption`:

- **`Required`** — по умолчанию: присоединиться к ambient transaction или создать новую.
- **`RequiresNew`** — всегда начать новую транзакцию.
- **`Suppress`** — выполнить код вне транзакции.

```csharp
var options = new TransactionOptions { IsolationLevel = IsolationLevel.ReadCommitted };
using var scope = new TransactionScope(
    TransactionScopeOption.Required, options, TransactionScopeAsyncFlowOption.Enabled);

await orders.SaveAsync(order);
scope.Complete(); // без этого вызова транзакция откатится
```

Что важно знать о поведении:

- **Нет `Complete` — откат.** Если вложенный scope не вызвал `Complete`, ambient transaction прерывается сразу.
- **Уровни должны совпадать.** Вложенный scope с другим уровнем изоляции при присоединении бросает `ArgumentException`.
- **Async.** Без `TransactionScopeAsyncFlowOption.Enabled` ambient transaction не переходит через `await`. Async commit у `TransactionScope` нет, и его `Dispose` блокирует поток.
- **Повышение до распределённой.** Второе соединение внутри одного scope может повысить транзакцию до распределённой через MSDTC.

В современном .NET распределённые транзакции появились в .NET 7 и работают только на Windows. Даже там повышение до MSDTC идёт, только если приложение выставило `TransactionManager.ImplicitDistributedTransactions = true`. Иначе scope бросает `NotSupportedException`.

Timeout транзакции по умолчанию — 1 минута, а максимум — 10 минут. Эти значения одинаковы в .NET Framework и в современном .NET. В .NET Framework максимум задаётся для всей машины в `machine.config`. В современном .NET это `TransactionManager.MaximumTimeout`, общий для всего процесса.

## EF Core Transactions

Один вызов `SaveChanges` по умолчанию уже идёт в транзакции: сохранится всё или ничего. Отдельная транзакция нужна, только когда вместе должны пройти несколько `SaveChanges`.

Их объединяют через `Database.BeginTransactionAsync`. Если транзакция уже открыта, `SaveChanges` сам ставит savepoint. При включённом MARS savepoint не создаётся.

Ловушка — retrying execution strategy, то есть автоматический повтор при сбоях соединения. С транзакцией, открытой вручную, она несовместима: EF бросает `InvalidOperationException`. Повторять надо весь блок, поэтому транзакцию оборачивают в стратегию:

```csharp
await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
{
    await using var ctx = new ShopContext(); // новый context на каждую попытку
    await using var tx = await ctx.Database.BeginTransactionAsync();
    ctx.Orders.Add(new Order { CustomerId = customerId });
    await ctx.SaveChangesAsync();
    ctx.Payments.Add(new Payment { CustomerId = customerId });
    await ctx.SaveChangesAsync();
    await tx.CommitAsync();
});
```

Если повтор возьмёт старый context, сущности первой попытки останутся в нём отслеживаемыми. Тогда повтор начнётся с грязного состояния. Он может упасть или молча потерять строки первой попытки. Поэтому context и сущности создают внутри delegate.

Остаётся один неприятный случай. Если соединение рвётся во время commit, исход транзакции неизвестен, и повтор может создать дубликат.

## Isolation Level on Pooled Connections

В ADO.NET уровень изоляции задают при открытии транзакции. Например, `Snapshot` передают прямо в `SqlConnection.BeginTransaction`.

Этот уровень остаётся на соединении, которое вернулось в пул. Следующий код, который возьмёт это соединение, унаследует его уровень.

Допустим, один метод выставил `SERIALIZABLE` для отчёта и вернул соединение в пул. Дальше на этом соединении могут пойти совсем другие запросы, и они будут работать с `SERIALIZABLE`, хотя никто его для них не просил. Поэтому уровень, который вы меняли, явно возвращают назад.

Azure SQL Managed Instance, по данным Microsoft, при повторном использовании соединения сбрасывает уровень к умолчанию.

## Long Transactions

Долгая транзакция до самого конца держит свои locks, место в логе и версии строк. Поэтому она дорогая, даже если ничего не делает.

Типичный инцидент выглядит так. Запрос в транзакции упал по command timeout, приложение поймало исключение и пошло дальше. А транзакция на сервере осталась открытой и держит все свои locks. Соединение вернулось в пул, но сбрасывается оно только при повторном использовании, поэтому брошенная транзакция может висеть ещё какое-то время.

Microsoft советует после любой ошибки в клиенте выполнять `IF @@TRANCOUNT > 0 ROLLBACK TRAN` или включать `SET XACT_ABORT ON`.

Даже честно работающая долгая транзакция тормозит три вещи:

- **Лог.** Незакрытая транзакция не даёт сдвинуть MinLSN — начало той части лога, которая ещё нужна. Лог растёт даже в simple recovery model.
- **Recovery.** Долгая транзакция с большим числом изменений удлиняет recovery при перезапуске.
- **Версии строк.** Старые версии удаляются, только когда становятся старше самой ранней транзакции, которой они нужны. Поэтому долгие транзакции раздувают version store — хранилище версий для RCSI и `SNAPSHOT`.

## Key Takeaways

- Транзакция — всё или ничего. Durability держится на write-ahead logging: commit возвращается после записи лога на диск.
- Вложенных транзакций нет: внутренний `COMMIT` только уменьшает `@@TRANCOUNT`. Частичный откат — только к savepoint.
- По умолчанию ошибка откатывает только оператор. `SET XACT_ABORT ON` откатывает всю транзакцию; в `CATCH` смотрят на `XACT_STATE()`.
- Уровень изоляции в основном защищает чтение. Exclusive lock на изменённых данных держится до конца транзакции на любом уровне.
- По умолчанию `READ COMMITTED` на locks. RCSI даёт snapshot на оператор без shared locks и без изменений кода.
- `SNAPSHOT` даёт snapshot на транзакцию и ловит update conflict (ошибка 3960), но не равен `SERIALIZABLE`.
- `NOLOCK` даёт dirty read, дубли и пропуски строк. Вместо него — RCSI или `SNAPSHOT`.
- `TransactionScope` по умолчанию берёт `Serializable`, поэтому уровень задают явно.

## Questions

> [!qard]- Что значит ACID и как SQL Server обеспечивает durability?
> Atomicity, consistency, isolation, durability. Durability даёт write-ahead logging: fully durable commit возвращает управление только после записи лога на диск, а после сбоя recovery накатывает изменения по логу.

> [!qard]- Что делает внутренний `COMMIT` во вложенной транзакции?
> Только уменьшает `@@TRANCOUNT` на 1. Фиксирует всё внешний `COMMIT`, а `ROLLBACK` без имени откатывает всё. Частичный откат возможен только к savepoint.

> [!qard]- Зачем нужен `SET XACT_ABORT ON`?
> По умолчанию runtime error откатывает только упавший оператор, и `COMMIT` зафиксирует остальное. С `XACT_ABORT ON` любая runtime error откатывает всю транзакцию.

> [!qard]- Какие аномалии запрещает каждый уровень изоляции?
> `READ UNCOMMITTED` не запрещает ничего, `READ COMMITTED` запрещает dirty read, `REPEATABLE READ` — ещё и non-repeatable read. `SNAPSHOT` и `SERIALIZABLE` запрещают и phantom.

> [!qard]- Чем опасен `NOLOCK`?
> Он равен `READ UNCOMMITTED`: можно прочитать данные, которые потом откатят, увидеть строку дважды или пропустить её. Microsoft предлагает вместо него RCSI или `SNAPSHOT`.

> [!qard]- Чем RCSI отличается от `SNAPSHOT`?
> RCSI даёт snapshot на начало оператора и работает без изменений кода. `SNAPSHOT` даёт snapshot на всю транзакцию, его выбирают явно, и при записи он проверяет update conflict.

> [!qard]- Что такое update conflict?
> Транзакция `SNAPSHOT` меняет строку, которую после её старта изменила и зафиксировала другая. Она получает ошибку 3960 и откатывается; повторять операцию должно приложение.

> [!qard]- Равен ли `SNAPSHOT` уровню `SERIALIZABLE`?
> Нет. `SNAPSHOT` проверяет конфликт только по изменённым строкам, поэтому две транзакции, читающие общие данные и пишущие разные строки, обе зафиксируются. Такой результат при `SERIALIZABLE` недостижим.

> [!qard]- Как защититься от lost update?
> Pessimistic: `UPDLOCK` при чтении, и конкурент ждёт. Optimistic: `rowversion` как concurrency token в EF Core, и при конфликте `SaveChanges` бросает `DbUpdateConcurrencyException`.

> [!qard]- Какой уровень изоляции у `TransactionScope` по умолчанию?
> `Serializable` — самый строгий уровень с самой низкой конкурентностью. Поэтому уровень обычно задают явно через `TransactionOptions`.

> [!qard]- Почему долгие транзакции вредны?
> Они держат locks, не дают сдвинуть MinLSN, и лог растёт. Ещё они удлиняют recovery и раздувают version store. Брошенная после timeout транзакция держит locks, пока её не откатят.

## References

- [Transaction locking and row versioning guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide)
- [SET TRANSACTION ISOLATION LEVEL — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-transaction-isolation-level-transact-sql)
- [Table hints — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table)
- [Transaction log architecture and management guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-log-architecture-and-management-guide)
- [Control transaction durability — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/logs/control-transaction-durability)
- [SET XACT_ABORT — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/statements/set-xact-abort-transact-sql)
- [TRY...CATCH — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/try-catch-transact-sql)
- [XACT_STATE — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/functions/xact-state-transact-sql)
- [SAVE TRANSACTION — Microsoft Learn](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/save-transaction-transact-sql)
- [Deadlocks guide — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-deadlocks-guide)
- [Optimized locking — Microsoft Learn](https://learn.microsoft.com/en-us/sql/relational-databases/performance/optimized-locking)
- [Understand and resolve blocking problems — Microsoft Learn](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/performance/understand-resolve-blocking)
- [Snapshot isolation in SQL Server — ADO.NET, Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql/snapshot-isolation-in-sql-server)
- [Implementing an implicit transaction using TransactionScope — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/data/transactions/implementing-an-implicit-transaction-using-transaction-scope)
- [TransactionManager.ImplicitDistributedTransactions — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.transactions.transactionmanager.implicitdistributedtransactions)
- [dotnet/runtime: TransactionManager.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Transactions.Local/src/System/Transactions/TransactionManager.cs)
- [Handling concurrency conflicts — EF Core, Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/saving/concurrency)
- [Transactions — EF Core, Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/saving/transactions)
- [Connection resiliency — EF Core, Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/miscellaneous/connection-resiliency)
- [How to avoid transaction isolation level issues on Azure SQL — Microsoft Tech Community](https://techcommunity.microsoft.com/t5/azure-database-support-blog/how-to-avoid-transaction-isolation-level-issues-on-azure-sql/ba-p/3967757)
- [Serializable vs. snapshot isolation level — Microsoft SQL Server Blog](https://techcommunity.microsoft.com/blog/sqlserver/serializable-vs-snapshot-isolation-level/383281)
