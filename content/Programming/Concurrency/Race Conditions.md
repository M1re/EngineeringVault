---
publish: true
title: Race Conditions
created: 2026-07-09
modified: 2026-12-14T16:20:28.175Z
published: 2026-12-14T16:20:28.175Z
tags:
  - concurrency
  - thread-safety
  - race-conditions
summary: "Гонка: результат зависит от порядка шагов потоков над общим состоянием; read-modify-write, check-then-act, async и несколько экземпляров сервиса."
status: done
order: 3
prereqs:
  - "[[Multithreading]]"
---

> [!summary]
> Race condition — результат зависит от того, в каком порядке потоки выполнили свои шаги над общим изменяемым состоянием. Две классические формы: read-modify-write (`count++`) и check-then-act («если есть — списать»).
> Гонка не видна в тестах и продаёт последний товар дважды под нагрузкой, в том числе в async-коде и между экземплярами сервиса.

## Race Condition

**Два потока одновременно резервируют последний товар на складе. Почему продаются оба?**

Потому что проверка остатка и списание — два отдельных шага, и между ними успевает влезть второй поток.

**Race condition** — результат зависит от того, в каком порядке потоки выполнили свои шаги.

Гонка возникает только на **shared mutable state** — поле, которое читают и пишут несколько потоков. Нет общего изменяемого состояния — нет гонки. В веб-приложении такое состояние живёт в singleton, в `static`-поле, в кэше: запросы выполняются одновременно на потоках Thread Pool, а объект у них общий.

**Atomic** (атомарная) операция — шаг, который другие потоки видят либо целиком, либо не видят вовсе. Гонка появляется, когда логически один шаг на деле состоит из нескольких. Две классические формы — read-modify-write и check-then-act.

В тестах гонка почти не видна: окно между чтением и записью короткое, и потоки попадают в него редко. Под нагрузкой на многих ядрах — регулярно.

## Read-Modify-Write

**Почему `_processedOrders++` из десяти потоков насчитал меньше заказов, чем обработано?**

Потому что `++` не атомарен. Увеличение занимает три шага: загрузить значение в регистр, увеличить, записать обратно. Спецификация C# не гарантирует атомарный read-modify-write, кроме библиотечных функций, сделанных для этого.

Те же три шага, расписанные вручную:

```csharp
// ❌ BAD: _processedOrders++ — это три шага
int value = _processedOrders;   // Поток A прочитал 41.
value = value + 1;              // A увеличил до 42, и ОС сняла его с ядра.
                                // Поток B прочитал 41, увеличил, записал 42.
_processedOrders = value;       // A продолжил и записал 42 поверх 42 от B: заказ B потерян.

// ✅ GOOD: чтение, увеличение и запись — одна атомарная операция
Interlocked.Increment(ref _processedOrders);
```

`Interlocked.Increment` увеличивает и сохраняет значение одной атомарной операцией и возвращает новое значение. Потоки при этом не блокируются.

Та же ловушка — `+=`: `total += order.Amount` тоже read-modify-write. Для `int` и `long` есть `Interlocked.Add`, для `uint` и `ulong` — с .NET 5. Перегрузки для `decimal` нет, поэтому денежную сумму защищают `lock`.

Если несколько полей должны меняться вместе, одной атомарной операции мало: нужен `lock` ([[Locks and Synchronization]]).

## Check-Then-Act

**`ConcurrentDictionary` потокобезопасен — значит, гонок в коде с ним нет?**

Нет. Check-then-act — pattern «если условие верно — действуй». Между проверкой и действием другой поток успевает изменить состояние, и условие уже ложно.

Резерв последней единицы товара:

```csharp
// ❌ BAD: проверка и списание не защищены
if (_stock[productId] > 0)   // Поток A прочитал 1. Поток B тоже прочитал 1.
{
    _stock[productId]--;     // A записал 0. B вычел из своей единицы и тоже записал 0.
    return true;             // Оба вернули true: один товар продан дважды.
}
return false;

// ✅ GOOD: проверка и списание — один неделимый шаг под lock (_sync — private readonly object)
lock (_sync)
{
    if (_stock[productId] == 0) return false;
    _stock[productId]--;
}
return true;
```

`lock` пускает в своё тело не больше одного потока за раз. Объект блокировки — отдельный, ни для чего другого не используется.

Каждая отдельная операция `ConcurrentDictionary` атомарна. Последовательность вызовов — нет: `ContainsKey`, а потом индексатор — тот же check-then-act с окном между двумя вызовами. Поэтому берут метод, который проверяет и действует за один вызов: `TryAdd`, `TryUpdate`, `GetOrAdd`. Их подводные камни — в [[Concurrent Collections]].

Если состояние — одна переменная, check-then-act закрывают без блокировок циклом CAS (compare-and-swap): `Interlocked.CompareExchange` записывает новое значение, только если поле всё ещё равно прочитанному, иначе цикл пробует снова.

```csharp
int current;
do { current = _available; if (current == 0) return false; }
while (Interlocked.CompareExchange(ref _available, current - 1, current) != current);
```

## Visibility

**Флаг остановки выставлен в `true`, а рабочий цикл крутится дальше. Почему?**

Компилятор, runtime и процессор могут переставлять чтения и записи ради скорости. Без `volatile` runtime вправе вынести чтение `_stopRequested` за пределы цикла `while`. Тогда цикл больше не перечитывает поле и крутится вечно, хотя другой поток уже поставил `true`. `volatile` на поле запрещает эту оптимизацию: поле читается на каждой итерации.

`volatile` не делает `++` атомарным, не предотвращает гонки и не упорядочивает остальные операции с памятью. Поэтому Microsoft советует в большинстве случаев брать `Interlocked`, `lock` (взаимное исключение плюс memory barriers — запрет переставлять чтения и записи через эту точку) или класс `Volatile`. Для остановки работы — `CancellationToken` вместо флага. Подробно — в [[Memory Model and volatile]] и [[CancellationToken]].

## Races in Async Code

**В async-коде нет `Thread`, всё на `await`. Гонки бывают?**

Бывают. Гонке нужны не явные потоки, а конкурентные операции — шаги которых чередуются; параллельность не обязательна. Даже на одном UI-потоке два обработчика с `await` между проверкой и действием чередуются и продают товар дважды. ASP.NET Core выполняет код приложения на обычных потоках Thread Pool. `SynchronizationContext` в нём нет. Два запроса к singleton-сервису работают с ним одновременно.

`await` посреди check-then-act расширяет окно гонки. Без `await` между проверкой и списанием проходят наносекунды. С `await` — всё время внешнего вызова.

Резерв товара с авторизацией оплаты:

```csharp
// ❌ BAD: await между проверкой и списанием
public async Task<bool> ReserveAsync(Order order, CancellationToken ct)
{
    if (_stock[order.ProductId] == 0) return false;
    await _payments.AuthorizeAsync(order, ct);   // Пока ждём оплату, второй запрос прошёл ту же проверку.
    _stock[order.ProductId]--;                   // Оба списали последнюю единицу.
    return true;
}

// ✅ GOOD: сначала резерв под lock, потом await
public async Task<bool> ReserveAsync(Order order, CancellationToken ct)
{
    lock (_sync)
    {
        if (_stock[order.ProductId] == 0) return false;
        _stock[order.ProductId]--;               // Единица уже наша.
    }
    try
    {
        await _payments.AuthorizeAsync(order, ct);
        return true;
    }
    catch
    {
        lock (_sync) { _stock[order.ProductId]++; }   // Оплата не прошла: возвращаем единицу.
        throw;
    }
}
```

`await` внутри `lock` не скомпилируется: ошибка CS1996: `lock` привязан к потоку, а после `await` метод может продолжиться на другом. Поэтому путей два. Первый — сжать критическую секцию: зарезервировать под `lock` до `await`, а при ошибке вернуть резерв, как в коде выше. Второй — `SemaphoreSlim(1, 1)` и `await WaitAsync()` вокруг всей асинхронной секции. Это проще, но все резервы ждут друг друга, пока идёт вызов оплаты. Разбор — в [[Locks and Synchronization]].

## Beyond One Process

**Два пользователя покупают последний билет, сервис запущен в трёх экземплярах. Как не продать билет дважды?**

`lock`, `Interlocked` и `SemaphoreSlim` работают внутри одного процесса. Два экземпляра за балансировщиком снова гоняются — теперь за строку в базе.

Чтение через ORM — загрузить сущность, проверить, `SaveChanges` — это check-then-act между процессами. Закрыть его можно тремя способами:

1. **Атомарный условный UPDATE.** Проверка уходит в `WHERE`, и база выполняет её вместе с записью. Число изменённых строк говорит, удалась ли покупка.
2. **Optimistic concurrency.** На строке есть concurrency token, например `rowversion`. Если строку изменили после чтения, UPDATE не находит строк, и `SaveChanges` бросает `DbUpdateConcurrencyException`. Приложение перечитывает данные и повторяет.
3. **Pessimistic lock.** `SELECT … FOR UPDATE` в PostgreSQL блокирует строку до конца транзакции; в SQL Server — хинт `UPDLOCK`.

Условный UPDATE:

```sql
UPDATE stock
SET quantity = quantity - 1
WHERE product_id = 42 AND quantity > 0;   -- 0 строк — товара нет
```

В PostgreSQL при READ COMMITTED (уровень по умолчанию) второй UPDATE той же строки ждёт коммита первого и заново проверяет `WHERE` на новой версии строки. Вторая покупка видит `quantity = 0` и меняет 0 строк. В SQL Server механизм другой: строки отбираются под update (U) lock, который держит одна транзакция за раз, а строка, не прошедшая условие, пропускается.

Distributed lock — отдельная тема: [[Distributed Locks]]. Механика блокировок в базе — в [[Locking and MVCC]] и [[Transactions and Isolation Levels]].

## Choosing a Fix

**Нашли гонку. Чем её закрыть — `lock`, `Interlocked`, concurrent-коллекцией?**

Сначала убери общее состояние: локальная переменная, объект на запрос, неизменяемый snapshot, который подменяют атомарной заменой ссылки ([[Immutable Collections]]). Если общее состояние нужно, бери самый дешёвый инструмент, который покрывает весь инвариант — правило, связывающее поля, например «`Total` равен сумме позиций».

| Что общее | Инструмент | Цена |
|---|---|---|
| один счётчик или сумма (`int`, `long`) | `Interlocked` (`Increment`/`Add`/`CompareExchange`) | только одна переменная |
| несколько полей, один инвариант | `lock` | потоки ждут; внутри нельзя `await` |
| секция с `await` | `SemaphoreSlim(1, 1)` | не отслеживает владельца; `Release` в `finally` |
| кэш ключ-значение | single-call API `ConcurrentDictionary` | последовательность вызовов не атомарна |
| редко меняемый конфиг или каталог | immutable snapshot + замена ссылки | копия при каждой записи |
| состояние между экземплярами | условный UPDATE или optimistic concurrency | round-trip, повторы |

## Pitfalls & Trade-offs

1. **Shared mutable state в singleton или `static`.** `AddSingleton` создаёт один `PriceCache` на всё приложение:
   ```csharp
   builder.Services.AddSingleton<PriceCache>();   // внутри Dictionary<int, decimal> и int _hits
   ```
   `_hits++` теряет обновления. Обычный `Dictionary` выдерживает параллельное чтение, только пока его никто не меняет; для записи из нескольких потоков нужна своя синхронизация. Замена — в [[Concurrent Collections]].
2. **Наполовину защищённый инвариант.** `Total` и `Count` пишутся под `lock`, а читаются без него. Отчёт берёт новый `Total` и старый `Count`, и средний чек выходит неверным. Та же беда, если одно правило охраняют два разных lock-объекта: они не исключают друг друга. Обратное тоже плохо: один lock-объект на разные ресурсы грозит deadlock и contention — потоки ждут друг друга без нужды.
3. **Ленивая инициализация руками.**
   ```csharp
   // ❌ BAD: два запроса увидели null и создали два клиента
   public PaymentClient Client => _client ??= new PaymentClient(_options);

   // ✅ GOOD: в конструкторе
   _client = new Lazy<PaymentClient>(() => new PaymentClient(options));
   ```
   По умолчанию `Lazy<T>` потокобезопасен: только один поток за раз пытается создать значение, и все потоки получают один экземпляр. Режим `PublicationOnly` пускает фабрику в нескольких потоках, побеждает один результат. Для `static` хватает static constructor: он вызывается не больше одного раза — см. [[Static Members and Type Initialization]].
4. **Общая переменная в параллельной лямбде.** `Parallel.ForEach(orders, o => total += o.Amount)` — `total` захвачен один на все итерации, и слагаемые теряются. Считай частичные суммы и складывай в конце: [[Parallel Programming]], [[Lambdas and Closures]].
5. **Trade-offs.**
   - `lock` даёт простоту и защиту блока любого размера. Платишь ждущими потоками и запретом `await` внутри; ASP.NET Core best practices советуют не брать блокировки на частых путях кода.
   - `Interlocked` не блокирует потоки, но покрывает одну переменную.
   - Immutable snapshot даёт чтение без блокировок. Платишь новой копией при каждой записи.
   - Условный UPDATE в базе работает при любом числе экземпляров. Платишь round-trip на каждый вызов и обязательной проверкой числа строк.

## In Production

Распродажа, сервис в трёх экземплярах. `ReserveAsync` на EF Core читает строку остатка, проверяет и вызывает `SaveChangesAsync`. Например, последние 50 единиц акционного товара продаются около 60 раз (числа иллюстративные), лишние заказы отменяют вручную. `lock` в коде не помог бы: у каждого экземпляра свой lock-объект, а спорят они за строку в общей базе.

```csharp
// ❌ BAD: чтение, проверка и запись — с разрывом между ними
public async Task<bool> ReserveAsync(int productId, CancellationToken ct)
{
    var stock = await _db.Stock.SingleAsync(s => s.ProductId == productId, ct);
    if (stock.Quantity == 0) return false;   // Экземпляры A и B оба прочитали 1.
    stock.Quantity--;
    await _db.SaveChangesAsync(ct);          // Оба записали 0: единица продана дважды.
    return true;
}

// ✅ GOOD: проверка и списание — один UPDATE в базе (EF Core 7+)
public async Task<bool> ReserveAsync(int productId, CancellationToken ct)
{
    int updated = await _db.Stock
        .Where(s => s.ProductId == productId && s.Quantity > 0)
        .ExecuteUpdateAsync(s => s.SetProperty(x => x.Quantity, x => x.Quantity - 1), ct);
    return updated > 0;                      // 0 строк: товар закончился.
}
```

`ExecuteUpdateAsync` появился в EF Core 7. Он выполняется сразу, без change tracker, и возвращает число обновлённых строк. Сам он concurrency control не делает, поэтому проверка `updated == 0` обязательна. После исправления лишних заказов нет: опоздавший покупатель получает `false`. Если новое значение не выражается одним SQL-выражением (лимит на клиента, скидка от корзины), берут optimistic concurrency с повтором при `DbUpdateConcurrencyException`.

## Questions

> [!qard]- Что такое race condition? Приведи пример.
> Ошибка, при которой корректность зависит от чередования шагов разных потоков.
> Пример: два запроса оформляют последний товар, оба видят остаток 1, склад уходит в минус.
> Нужны два условия: общее изменяемое состояние и составная операция над ним.
> Лучше всего не делить состояние; если делить нужно, составную операцию делают неделимой.

> [!qard]- Почему `count++` из нескольких потоков теряет обновления? Поможет ли `volatile`?
> Поток, который ОС сняла с ядра между чтением и записью, затирает результат соседа.
> `volatile` запрещает JIT делать hoisting чтения поля из цикла — поле перечитывается при каждом обращении, но «самое свежее значение» документация не гарантирует; атомарно только само чтение или запись поля, а `++` остаётся тремя шагами.
> Нужен `Interlocked.Increment`, а если вместе со счётчиком меняются другие поля — `lock`.

> [!qard]- Если все коллекции concurrent, гонок нет?
> Есть: атомарен каждый метод, а не логика из двух вызовов.
> `TryGetValue`, затем `TryAdd` — между ними другой поток добавит свой ключ.
> Берут метод «проверь и запиши» (`GetOrAdd`, `AddOrUpdate`, `TryUpdate`).
> Если правило охватывает больше одного ключа — `lock`.

> [!qard]- Бывают ли гонки в async-коде без явных потоков?
> Да: одновременные запросы ASP.NET Core идут на потоках пула и трогают общий singleton.
> Опаснее всего `await` между проверкой и действием: окно растягивается до длительности сетевого вызова.
> С `lock` не выйдет (CS1996). Выбор: короткая секция до `await` с компенсацией или `SemaphoreSlim.WaitAsync`, где вызовы ждут друг друга.

> [!qard]- Два пользователя покупают последний билет на нескольких инстансах — как не продать дважды?
> Внутрипроцессные примитивы не помогут: у каждого инстанса свой `lock`.
> Проверку переносят в базу: `UPDATE … WHERE quantity > 0` с проверкой числа строк, optimistic concurrency с повтором или `SELECT … FOR UPDATE`.
> Условный UPDATE — один round-trip без повторов; optimistic — без блокировок, но с повторами при конфликтах; pessimistic — конкуренты ждут, пока строка занята.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Multithreading]]
- [[Locks and Synchronization]]
- [[Memory Model and volatile]]
- [[Concurrent Collections]]
- [[CancellationToken]]
- [[Parallel Programming]]
- [[Deadlocks]]
- [[Immutable Collections]]
- [[Lambdas and Closures]]
- [[Static Members and Type Initialization]]
- [[Locking and MVCC]]
- [[Transactions and Isolation Levels]]

## References

- [Interlocked Class — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked)
- [Interlocked.Increment — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked.increment)
- [Interlocked.Add — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked.add)
- [C# specification: Variables (atomicity)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/variables)
- [The lock statement — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock)
- [volatile — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/volatile)
- [Async/await compiler errors (CS1996)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors)
- [ConcurrentDictionary\<TKey,TValue> — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2)
- [Dictionary\<TKey,TValue> — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2)
- [Lazy Initialization — .NET](https://learn.microsoft.com/en-us/dotnet/framework/performance/lazy-initialization)
- [SemaphoreSlim — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim)
- [Static Constructors — C# programming guide](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-constructors)
- [ASP.NET Core Best Practices](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices)
- [Async Guidance — ASP.NET Core Diagnostic Scenarios](https://raw.githubusercontent.com/davidfowl/AspNetCoreDiagnosticScenarios/master/AsyncGuidance.md)
- [ConfigureAwait FAQ — .NET Blog](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
- [Handling Concurrency Conflicts — EF Core](https://learn.microsoft.com/en-us/ef/core/saving/concurrency)
- [ExecuteUpdate and ExecuteDelete — EF Core](https://learn.microsoft.com/en-us/ef/core/saving/execute-insert-update-delete)
- [ExecuteUpdateAsync — EF Core API](https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.entityframeworkqueryableextensions.executeupdateasync)
- [What's New in EF Core 7.0](https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-7.0/whatsnew)
- [PostgreSQL: Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- [PostgreSQL: Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html)
- [SQL Server: Transaction Locking and Row Versioning Guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide)
- [SQL Server: Table Hints (UPDLOCK)](https://learn.microsoft.com/en-us/sql/t-sql/queries/hints-transact-sql-table)
