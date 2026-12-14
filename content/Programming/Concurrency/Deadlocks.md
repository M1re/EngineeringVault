---
publish: true
title: Deadlocks
created: 2026-07-09
modified: 2026-12-14T16:30:47.596Z
published: 2026-12-14T16:30:47.596Z
tags:
  - concurrency
  - deadlock
  - thread-safety
  - async
summary: Deadlock — каждый поток держит ресурс, нужный другому, и ждёт его. Четыре условия Коффмана, глобальный порядок lock-ов, TryEnter с таймаутом, async-варианты с .Result и SemaphoreSlim, поиск в дампе.
status: done
order: 5
prereqs:
  - "[[Multithreading]]"
  - "[[Locks and Synchronization]]"
---

> [!summary]
> Deadlock — каждый поток держит ресурс, нужный другому, и ждёт его; ни один не продолжит. Сам он не разрешается: `lock` ждёт без таймаута, и все следующие потоки за теми же lock-ами тоже виснут.
> Предотвращают его одним глобальным порядком захвата lock-ов, а находят в дампе процесса.

## Deadlock

**Два перевода между одними и теми же счетами пошли навстречу друг другу, и оба зависли. Почему?**

**Deadlock** — каждый поток держит ресурс, нужный другому, и ждёт его. Ни один не продолжит.

1. Поток A переводит со счёта 1 на счёт 2 и берёт lock счёта 1.
2. Поток B переводит со счёта 2 на счёт 1 и берёт lock счёта 2.
3. A пытается взять счёт 2 и ждёт B.
4. B пытается взять счёт 1 и ждёт A. Оба ждут вечно.

Deadlock случается не при каждом запуске. Нужно, чтобы поток переключился ровно между двумя захватами. Поэтому тесты его почти не ловят.

Исключения нет. `lock` на объекте блокирует поток, пока владелец не отпустит lock; таймаута у `Monitor.Enter` нет. Новые потоки за этими lock-ами тоже повиснут. Заблокированные потоки ждут, а не считают, поэтому CPU обычно низкий.

Если нарисовать, кто кого ждёт, граф замыкается в круг. Круг в этом графе и есть признак deadlock-а:

```mermaid
flowchart LR
    A["Thread A (1 → 2)"] -- "ждёт" --> S2["Account 2"]
    S2 -- "владелец" --> B["Thread B (2 → 1)"]
    B -- "ждёт" --> S1["Account 1"]
    S1 -- "владелец" --> A
```

## Coffman Conditions

**Какие условия нужны для deadlock-а, и какое из них проще всего сломать?**

Coffman, Elphick и Shoshani (1971) назвали четыре условия. Deadlock возможен, только если все четыре выполнены одновременно:

- **Mutual exclusion** — ресурсом владеет один поток.
- **Hold and wait** — поток держит один ресурс и ждёт другой.
- **No preemption** — ресурс нельзя силой отнять у владельца.
- **Circular wait** — потоки ждут друг друга по кругу.

Достаточно сломать одно условие. Проще всего circular wait — его и ломают на практике.

| Условие | Как сломать в .NET-коде |
|---|---|
| Mutual exclusion | убрать общее изменяемое состояние: неизменяемый snapshot, `Interlocked` для одной переменной |
| Hold and wait | взять все lock-и сразу, атомарно; цена — их надо знать заранее, параллельности меньше |
| No preemption | `Monitor.TryEnter` с таймаутом: не взял — отпустить своё и повторить |
| Circular wait | один глобальный порядок захвата |

## Lock Ordering

**Как написать перевод между счетами, чтобы встречные переводы не зависали?**

Все потоки берут lock-и в одном глобальном порядке: счета по возрастанию `Id`. Тогда оба встречных перевода сначала идут за счётом 1. Второй ждёт у первого же lock-а, ничего не держа, и круг не замыкается.

Ключ порядка — уникальный и неизменяемый `Id`, а не имя или баланс: те совпадают или меняются. Порядок не зависит от того, в каком порядке пришли `from` и `to`.

```csharp
// ❌ BAD: порядок lock зависит от направления перевода
lock (from.Sync)      // A (1 → 2) взял счёт 1, B (2 → 1) взял счёт 2
lock (to.Sync)        // A ждёт счёт 2, B ждёт счёт 1: круг замкнулся
    _ledger.Move(from, to, amount);

// ✅ GOOD: всегда сначала счёт с меньшим Id — круга не бывает
(Account first, Account second) = from.Id < to.Id ? (from, to) : (to, from);
lock (first.Sync)     // Sync — internal readonly object внутри Account
lock (second.Sync)
    _ledger.Move(from, to, amount);
```

Порядок обязан соблюдать каждый путь кода, который берёт два этих lock-а, а не только `Transfer`. Это соглашение, компилятор его не проверяет: один путь в обход порядка возвращает deadlock.

## Lock Timeouts

**Порядок нельзя гарантировать — как не дать потоку зависнуть навсегда?**

`Monitor.TryEnter(obj, TimeSpan)` ждёт не дольше таймаута и возвращает `false`, если lock не взят. Тогда можно записать в лог, откатить и повторить. Microsoft так и советует: таймауты нужны, чтобы обнаружить deadlock.

Формально это ломает no preemption. Lock у потока никто не отнимает: поток сам отказывается от того, что держит.

Перегрузка с `ref bool lockTaken` атомарно сообщает, взят ли lock. Critical section выполняют только при `true`, а `Monitor.Exit` вызывают в `finally`:

```csharp
public TransferResult Transfer(Account from, Account to, decimal amount)
{
    bool taken = false;
    Monitor.Enter(from.Sync);                    // первый lock держим
    try
    {
        Monitor.TryEnter(to.Sync, TimeSpan.FromSeconds(2), ref taken);
        if (!taken)
            return TransferResult.Retry;         // второй не взят за 2 с: finally отпустит from, вызывающий повторит
        _ledger.Move(from, to, amount);
        return TransferResult.Completed;
    }
    finally
    {
        if (taken) Monitor.Exit(to.Sync);        // отпускаем только то, что взяли
        Monitor.Exit(from.Sync);
    }
}
```

Для async-кода есть `SemaphoreSlim.WaitAsync(TimeSpan, CancellationToken)`: он возвращает `Task<bool>`, `false` — не вошли.

Цена таймаута: вечное зависание превращается в ошибку и повтор. Повторы в такт друг другу дают livelock.

## Hidden Lock Acquisition

**Почему случается deadlock, если в моём классе всего один `lock`?**

Потому что под lock вызывается чужой код: событие, callback, виртуальный метод, sink логгера. Неизвестно, какие lock-и он возьмёт, и порядок захвата уже не твой. Инкапсуляция его прячет: `ledgerA.MergeFrom(ledgerB)` и `ledgerB.MergeFrom(ledgerA)` в двух потоках берут два lock-а навстречу друг другу, и вызывающий код этого не видит.

`ConcurrentDictionary.GetOrAdd` поэтому вызывает `valueFactory` вне своих внутренних lock-ов, «to avoid the problems that can arise from executing unknown code under a lock».

Публичный объект блокировки — та же дыра. Lock на `this`, `typeof(...)` или строку может взять чужой код и встроиться в твой порядок. Правила выбора объекта — в [[Locks and Synchronization]].

Событие баланса под lock и после него:

```csharp
// ❌ BAD: обработчик BalanceChanged выполняется, пока мы держим _sync
public void Withdraw(decimal amount)
{
    lock (_sync)
    {
        _balance -= amount;
        BalanceChanged?.Invoke(this, _balance);   // подписчик берёт свои lock-и под нашим
    }
}

// ✅ GOOD: под lock только своё состояние, чужой код — после
public void Withdraw(decimal amount)
{
    decimal newBalance;
    lock (_sync)
    {
        _balance -= amount;
        newBalance = _balance;
    }
    BalanceChanged?.Invoke(this, newBalance);   // _sync уже отпущен
}
```

## Async Deadlocks

**Почему `.Result` вешает WPF-приложение, а в ASP.NET Core — нет?**

Сначала термин. **`SynchronizationContext`** — объект, который отправляет код обратно в «свой» поток. `await` по умолчанию запоминает текущий контекст, и continuation идёт через него. В WPF и WinForms этот поток — UI-поток.

В WPF-бэкофисе обработчик кнопки вызывает `_paymentClient.RefundAsync(orderId).Result` и блокирует UI-поток. HTTP-запрос завершается, continuation `RefundAsync` встаёт в очередь UI-потока. Выполнить её может только UI-поток, а он заблокирован. Это тот же круг, что с двумя lock-ами, только ресурс — сам поток.

`.Wait()` и `.GetAwaiter().GetResult()` блокируют так же. Один `ConfigureAwait(false)` на первом `await` в общем случае не спасает. Лечение — async all the way; подробно в [[SynchronizationContext and ConfigureAwait]].

В ASP.NET Core `SynchronizationContext` по умолчанию нет, поэтому круга через UI-контекст нет. Но каждый заблокированный запрос держит поток пула, и sync over async — самая частая причина [[Thread Pool Starvation]].

`lock` реентерабелен — тот же поток войдёт повторно; у `SemaphoreSlim` владельца нет, поэтому повторный `WaitAsync` на нуле ждёт `Release`, даже из той же async-цепочки вызовов. Поэтому async-deadlock бывает и без единого `lock`:

```csharp
private readonly SemaphoreSlim _walletGate = new(1, 1);

public async Task ChargeAsync(Wallet wallet, decimal amount)
{
    await _walletGate.WaitAsync();               // счётчик 1 → 0
    try
    {
        await _walletApi.DebitAsync(wallet.Id, amount);
        await RefreshBalanceAsync(wallet);       // ❌ сюда не вернёмся
    }
    finally { _walletGate.Release(); }
}

public async Task RefreshBalanceAsync(Wallet wallet)
{
    await _walletGate.WaitAsync();               // ❌ ждёт сам себя: владельца у SemaphoreSlim нет
    try { wallet.Balance = await _walletApi.GetBalanceAsync(wallet.Id); }
    finally { _walletGate.Release(); }
}
// ✅ Исправление: тело в private RefreshBalanceCoreAsync без _walletGate; ChargeAsync зовёт его.
```

## Livelock

**Чем livelock отличается от deadlock?**

При livelock потоки не заблокированы. Они всё время реагируют друг на друга, но работа не движется. CPU занят, результата нет.

Пример из таймаутов: оба перевода не взяли второй lock, отпустили первый и повторили в тот же момент, и так по кругу. Лечение — случайная задержка перед повтором (jitter). Лучше — порядок lock-ов, при котором повторы редки.

## Finding a Deadlock

**Сервис висит, CPU около нуля, запросы не отвечают — как доказать, что это deadlock?**

В учебном примере Microsoft endpoint перестаёт отвечать, а потоки копятся: в дампе их больше 300. Низкий CPU указывает на deadlock: при livelock и бесконечном цикле CPU загружен.

Доказательство — дамп. `dotnet-dump collect -p <PID>` снимает его, `dotnet-dump analyze` открывает оболочку SOS.

- `syncblk` показывает lock-и `Monitor`: MonitorHeld — взят ли lock и сколько ждут, Owning Thread Info — владелец.
- `setthread <N>` и `clrstack` на каждом владельце показывают, что он сам стоит в `Monitor.Enter` — это и есть круг.

Для `System.Threading.Lock` (.NET 9+) `syncblk` пуст — нужен `dumplock` в WinDbg/LLDB. Async-deadlock из примера с `SemaphoreSlim` не блокирует ни одного потока: его ищут через `dumpasync -waiting`, список приостановленных async state machine. Sync over async виден как поток, заблокированный в `.Result`.

```bash
dotnet-dump collect -p 4120          # снять дамп процесса с PID 4120 (тем же пользователем или root)
dotnet-dump analyze <dump_path>      # путь к файлу, который напечатал collect

# внутри оболочки SOS:
syncblk          # кто владеет каждым Monitor и сколько потоков его ждёт
clrstack -all    # стеки всех управляемых потоков: кто стоит в Monitor.Enter
parallelstacks   # те же стеки, слитые в дерево, как Parallel Stacks в Visual Studio
dumpasync -waiting   # приостановленные async state machine: async-deadlock без заблокированного потока
```

База данных ведёт себя иначе: она сама находит круг и откатывает одну транзакцию-жертву. У `Monitor` такого механизма нет: поток ждёт, пока владелец не отпустит lock. Deadlock-и в базе — в [[Data Persistence/RelationalDatabases/Locking and MVCC|Locking and MVCC]].

## Pitfalls & Trade-offs

1. **Порядок по нестабильному или неуникальному ключу.** Переводы упорядочили по балансу. У двух счетов баланс совпал, и для этой пары порядок не определён: один поток берёт счёт 1 первым, другой — счёт 2. `GetHashCode` не лучше: у разных объектов hash code может совпасть.
   ```csharp
   var (first, second) = from.Balance <= to.Balance ? (from, to) : (to, from);   // ❌ ключ меняется и повторяется
   ```
2. **Проигнорированный результат `TryEnter`.** Вызов `Monitor.TryEnter(account.Sync, timeout)` без проверки `bool` пускает поток в critical section без lock-а: зависание сменилось гонкой. Если потом вызвать `Monitor.Exit`, не владея lock-ом, вылетит `SynchronizationLockException`, и в логах видно его, а не исходный таймаут.
3. **Lock-и через слои.** `OrderService` под `_orderSync` читает `PriceCache`, а тот под `_cacheSync` при инвалидации уведомляет `OrderService`. Каждый класс на ревью выглядит правильно. Круг виден только тому, кто читает оба класса вместе. Правило: держа lock, не вызывать другие сервисы.
4. **Trade-off: один грубый lock или lock на каждый счёт.** Один lock на все счета: deadlock невозможен, но все переводы встают в одну очередь. Lock на счёт: переводы идут параллельно, но каждый путь кода обязан соблюдать порядок. Таймауты: вечных зависаний нет, зато есть повторы и риск livelock.

## In Production

Платёжный сервис. API-переводы уже берут lock-и по возрастанию `Id`. Ночной settlement берёт сначала счёт мерчанта, потом счета клиентов в порядке списка. Каждый путь по отдельности корректен.

Settlement задержался до вечера. Запросы `/transfers` повисли, потоки пула копятся. В дампе `syncblk` показывает два потока: каждый владеет `Monitor`, которого ждёт другой. Клиентский перевод на мерчанта взял счёт клиента (меньший `Id`), settlement — счёт мерчанта.

```csharp
// ❌ BAD: settlement — сначала мерчант, потом клиенты; API — по возрастанию Id
lock (merchant.Sync)
{
    foreach (Account customer in customers)
        lock (customer.Sync)
            _ledger.Move(customer, merchant, fees[customer.Id]);
}

// ✅ GOOD: единственный способ взять lock-и счетов — один helper с порядком по Id
public static class AccountLocks
{
    public static void Run(Action action, params Account[] accounts)
    {
        Account[] ordered = accounts.DistinctBy(a => a.Id).OrderBy(a => a.Id).ToArray();
        int entered = 0;
        try
        {
            foreach (Account account in ordered)
            {
                Monitor.Enter(account.Sync);
                entered++;
            }
            action();
        }
        finally
        {
            for (int i = entered - 1; i >= 0; i--)
                Monitor.Exit(ordered[i].Sync);   // отпускаем в обратном порядке
        }
    }
}

// и settlement, и API-перевод идут через него
foreach (Account customer in customers)
    AccountLocks.Run(() => _ledger.Move(customer, merchant, fees[customer.Id]), customer, merchant);
```

Исправление не «чинит settlement», а убирает возможность взять lock-и счетов в другом порядке.

## Questions

> [!qard]- Что такое deadlock, какие условия для него нужны и какое проще сломать?
> Потоки держат ресурсы друг друга и ждут по кругу, никто не продолжит.
> Нужны все четыре условия Коффмана: mutual exclusion, hold and wait, no preemption, circular wait. Без любого из них deadlock невозможен.
> Проще всего сломать circular wait: единый порядок захвата. Таймаут ломает no preemption, но приносит повторы.

> [!qard]- Как написать перевод между двумя счетами без deadlock-а?
> Брать lock-и счетов по возрастанию `Id`, независимо от направления перевода.
> Ключ уникальный и неизменяемый, и порядок соблюдает каждый путь кода, лучше всего через один helper.
> Запасной вариант — `Monitor.TryEnter` с таймаутом и повтором. Самый простой — один lock на все счета, ценой параллельности.

> [!qard]- Почему `.Result` вешает WPF, но не ASP.NET Core — и почему «не вешает» всё равно плохо?
> В WPF continuation после `await` должна выполниться на UI-потоке, а UI-поток заблокирован в `.Result`: они ждут друг друга.
> В ASP.NET Core нет `SynchronizationContext`, continuation не привязана к заблокированному потоку.
> Но заблокированный поток пула под нагрузкой ведёт к starvation. Лечение в обоих случаях — async all the way.

> [!qard]- Может ли быть deadlock с `SemaphoreSlim` и без единого `lock`?
> Да. У `SemaphoreSlim` нет владельца, поэтому повторный `WaitAsync` на `(1, 1)` в той же async-цепочке ждёт `Release`, который сам и блокирует.
> Второй случай — два семафора, взятые в разном порядке: тот же circular wait.
> Помогает приватный метод без семафора для внутренних вызовов и `WaitAsync` с таймаутом.

> [!qard]- Сервис завис с почти нулевым CPU: как найти deadlock в production?
> Снять дамп `dotnet-dump collect`, открыть `dotnet-dump analyze`.
> `syncblk` даёт владельцев; `setthread <N>` и `clrstack` на каждом владельце показывают, что он сам стоит в `Monitor.Enter` — это и есть круг.
> Высокий CPU при зависании указывает скорее на livelock или бесконечный цикл. Async-deadlock без заблокированного потока (как с `SemaphoreSlim`) находит `dumpasync -waiting`; sync over async — поток в `.Result`.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Multithreading]]. Общее изменяемое состояние и карта инструментов.
- [[Locks and Synchronization]]. `lock`, `Monitor`, `System.Threading.Lock`, `SemaphoreSlim`, правила объекта блокировки.
- [[Race Conditions]]. Что ломается без lock-а.
- [[SynchronizationContext and ConfigureAwait]]. Deadlock на `.Result` под UI-контекстом подробно.
- [[Thread Pool Starvation]]. Sync over async в ASP.NET Core.
- [[Concurrent Collections]]. Почему фабрики `ConcurrentDictionary` выполняются вне lock-ов.
- [[Static Members and Type Initialization]]. Deadlock в инициализаторе типа.
- [[Data Persistence/RelationalDatabases/Locking and MVCC|Locking and MVCC]]. Deadlock-и в базе данных и транзакция-жертва.

## References

- [Managed threading best practices (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/managed-threading-best-practices). Определение deadlock, таймауты, lock на публичных типах, `Interlocked`.
- [Lock class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.lock). Последовательность deadlock-а T1/T2, правило одного порядка, `lock` и `Monitor`.
- [Monitor.Enter](https://learn.microsoft.com/en-us/dotnet/api/system.threading.monitor.enter), [Monitor.TryEnter](https://learn.microsoft.com/en-us/dotnet/api/system.threading.monitor.tryenter) и [Monitor.Exit](https://learn.microsoft.com/en-us/dotnet/api/system.threading.monitor.exit). Ожидание без таймаута, `lockTaken`, `SynchronizationLockException`.
- [lock statement (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock). Reentrancy, правила объекта блокировки.
- [SemaphoreSlim](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim) и [SemaphoreSlim.WaitAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim.waitasync). Нет владельца, счётчик, `WaitAsync` с таймаутом.
- [ConcurrentDictionary.GetOrAdd](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd). Фабрика вне внутренних lock-ов.
- [Object.GetHashCode](https://learn.microsoft.com/en-us/dotnet/api/system.object.gethashcode). Hash code не уникален.
- [ConfigureAwait FAQ](https://devblogs.microsoft.com/dotnet/configureawait-faq/). `SynchronizationContext`, deadlock на `.Result`, ASP.NET Core без контекста.
- [Debug ThreadPool starvation](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-threadpool-starvation). Sync over async как главная причина starvation.
- [Debug a deadlock in .NET](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-deadlock), [dotnet-dump](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-dump) и [SOS debugging extension](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/sos-debugging-extension). Симптомы, `syncblk`, `clrstack -all`, `parallelstacks`.
- [Arpaci-Dusseau, Operating Systems: Three Easy Pieces, ch. 32 "Common Concurrency Problems"](https://pages.cs.wisc.edu/~remzi/OSTEP/threads-bugs.pdf), со ссылкой на E.G. Coffman, M.J. Elphick, A. Shoshani, "System Deadlocks", ACM Computing Surveys 3:2, 1971. Четыре условия, порядок lock-ов, trylock, livelock.
- [Starvation and Livelock (Oracle Java tutorial)](https://docs.oracle.com/javase/tutorial/essential/concurrency/starvelive.html). Определение livelock.
- [SQL Server deadlocks guide](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-deadlocks-guide) и [PostgreSQL: Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html). Обнаружение deadlock-а и транзакция-жертва в базе.
