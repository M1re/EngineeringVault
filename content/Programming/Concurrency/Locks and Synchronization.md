---
publish: true
title: Locks and Synchronization
created: 2026-07-09
modified: 2026-12-14T16:20:28.173Z
published: 2026-12-14T16:20:28.173Z
tags:
  - concurrency
  - synchronization
  - multithreading
summary: "lock, Interlocked, SemaphoreSlim, ReaderWriterLockSlim, Mutex: какой примитив защищает общее состояние, во что компилируется lock и почему await внутри него не компилируется."
status: done
order: 4
prereqs:
  - "[[Race Conditions]]"
  - "[[Threads and the Thread Pool]]"
---

> [!summary]
> Примитив синхронизации пропускает к общему состоянию по своему правилу: один поток (`lock`), N задач (`SemaphoreSlim`), одна атомарная операция (`Interlocked`), много reader-ов или один writer (`ReaderWriterLockSlim`). Выбор зависит от того, что защищаешь и есть ли внутри `await`. Все они работают в одном процессе: два инстанса сервиса они не синхронизируют.

## Choosing a Primitive

**`lock`, `Interlocked`, `SemaphoreSlim` — что выбрать для защиты общего состояния?**

Зависит от того, что защищаешь: одну переменную, блок кода или блок с `await` внутри.

Гонка возникает, когда «прочитать — проверить — записать» выполняют два потока вперемешку; сам сбой разобран в [[Race Conditions]]. Примитив превращает эту последовательность в **critical section** — блок кода, в котором одновременно работает только один поток. Защита работает, только если весь код ресурса берёт один и тот же экземпляр примитива.

| | Защищает | С `await` | Повторный вход | Типичное применение |
|---|---|---|---|---|
| `lock` | блок кода | нет, CS1996 | да, для владельца | проверить и обновить состояние |
| `Interlocked` | одну переменную | — (одна операция) | — | счётчик, сумма |
| `SemaphoreSlim` | блок или N слотов | да, `WaitAsync` | владельца нет: второй `WaitAsync` на `SemaphoreSlim(1, 1)` просто ждёт | async-секция, лимит вызовов |
| `ReaderWriterLockSlim` | много reader-ов или один writer | нет: привязан к потоку | по умолчанию нет | кэш, который часто читают |
| `Mutex` / `Semaphore` (named) | блок кода | нет | `Mutex` — да, для владельца; `Semaphore` — владельца нет | между процессами на одной машине |

## lock and Monitor

**Во что компилируется `lock` и почему в него нельзя передать `int`?**

`lock` пропускает в блок один поток, остальные блокируются и ждут. Поток-владелец может войти в тот же `lock` повторно (reentrancy). Компилятор превращает `lock (x)` в `Monitor.Enter(x, ref lockWasTaken)` внутри `try` и `Monitor.Exit` в `finally`, поэтому при исключении lock освобождается (но изменённые до исключения данные не откатываются):

```csharp
private readonly object _sync = new();
private readonly Dictionary<int, int> _stock = new();

// Исходный код: lock (_sync) { if (_stock[productId] == 0) return false; _stock[productId]--; return true; }
// Что генерирует компилятор:
public bool Reserve(int productId)
{
    object lockObj = _sync;
    bool lockTaken = false;
    try
    {
        Monitor.Enter(lockObj, ref lockTaken);   // lockTaken = true ровно в момент захвата
        if (_stock[productId] == 0) return false;
        _stock[productId]--;
        return true;
    }
    finally
    {
        if (lockTaken) Monitor.Exit(lockObj);    // выполнится и при return, и при исключении
    }
}
```

`Monitor` хранит состояние lock-а при конкретном объекте: кто владеет и кто ждёт. Поэтому `lock` принимает только reference type, а `lock` на `int` — ошибка компиляции CS0185. Если передать `int` в `Monitor.Enter` напрямую, каждый вызов упакует число в новый объект (boxing). `Enter` никогда не заблокирует, а `Exit` бросит `SynchronizationLockException`, потому что получит другой объект.

Правила и их причины:

1. Lock на приватный `readonly`-объект. Не на `this` (вызывающий код тоже может его заблокировать), не на `Type` (его достанет любой через `typeof`), не на строку (строки интернируются). Чужой код на том же объекте даёт неожиданное ожидание или deadlock.
2. Блок короткий, без I/O: все остальные потоки в это время стоят. Один lock-объект — на один ресурс.

Отпустить `Monitor` может только поток-владелец: `Exit` из чужого потока бросает `SynchronizationLockException`. На каждый `Enter` нужен свой `Exit`, иначе lock не освободится.

С .NET 9 и C# 13 рекомендуют отдельный объект типа `System.Threading.Lock`; для него `lock` превращается в `using (x.EnterScope())`. Поле объявляют как `private readonly Lock _sync = new();`, а `lock (_sync)` в коде не меняется. Отдельный тип создан именно для синхронизации, и его труднее случайно переиспользовать для чего-то ещё. `Lock` тоже reentrant. Если `Lock` привести к `object`, компилятор выдаст предупреждение CS9216 и возьмёт обычный `Monitor`.

Ждать lock с таймаутом умеет `Monitor.TryEnter`; это защита от deadlock-а, она разобрана в [[Deadlocks]].

## Interlocked

**Как посчитать обработанные заказы из десяти потоков без `lock`?**

`_processedOrders++` — это три шага: прочитать значение, увеличить, записать. Между ними другой поток успевает записать своё, и одно увеличение теряется. `Interlocked.Increment(ref _processedOrders)` делает это одной атомарной операцией и возвращает новое значение.

Набор методов, которым пользуются на практике:

- `Increment` / `Decrement` / `Add` — счётчики и суммы;
- `Exchange` — записать новое значение и атомарно получить старое (с полным барьером);
- `CompareExchange` — **CAS** (compare-and-swap): записать новое значение, только если в переменной всё ещё то, что я прочитал. Сравнение и запись — одна атомарная операция, а возвращается всегда исходное значение.

Если обновление сложнее сложения, CAS крутят в цикле. Например, максимальная сумма заказа за день:

```csharp
private long _maxOrderCents;   // в центах: перегрузок для decimal у Interlocked нет

public void TrackOrder(long amountCents)
{
    long seen = Interlocked.Read(ref _maxOrderCents);   // атомарное чтение long
    while (amountCents > seen)
    {
        long original = Interlocked.CompareExchange(ref _maxOrderCents, amountCents, seen);
        if (original == seen) return;   // никто не вмешался: наше значение записано
        seen = original;                // другой поток успел записать — перечитываем и пробуем снова
    }
}
```

При конфликте цикл не усыпляет поток, а повторяет попытку.

Предел — одна переменная; для нескольких полей сразу нужен `lock`. Видимость записей разобрана в [[Memory Model and volatile]], обмен неизменяемым snapshot-ом — в [[Immutable Collections]].

## SemaphoreSlim

**Почему `await` внутри `lock` — ошибка компиляции?**

`await` внутри `lock` — ошибка компиляции CS1996. Документация объясняет: пауза с удержанием lock грозит deadlock, lock остаётся захваченным при переходе на другие потоки. Причина на уровне `Monitor`: он привязан к потоку, отпустить его должен тот же поток, что захватил, а после `await` метод может продолжиться на другом. Асинхронный код берёт `SemaphoreSlim(1, 1)`:

```csharp
private readonly SemaphoreSlim _refreshGate = new(1, 1);   // в блоке не больше одного вызова

public async Task RefreshAsync(CancellationToken ct)
{
    await _refreshGate.WaitAsync(ct);   // асинхронно ждём входа, поток не блокируется
    try { _prices = await _priceRepository.LoadAllAsync(ct); }   // await внутри — можно
    finally { _refreshGate.Release(); } // в finally: иначе исключение навсегда закроет вход
}
```

`SemaphoreSlim` не проверяет, какой поток или задача вызывает `WaitAsync` и `Release`: парность вызовов — забота программиста. Поэтому и повторного входа нет: семафор не знает владельца и не может его узнать.

Семафор — это счётчик свободных слотов. `initialCount` — сколько слотов свободно на старте, `maxCount` — больше скольких их не станет. `WaitAsync` занимает слот, `Release` возвращает. При `(1, 1)` получается взаимное исключение, при `(10, 10)` — лимит параллельных вызовов платёжного провайдера:

```csharp
public sealed class PaymentGatewayClient(HttpClient http)
{
    // Семафор общий на всё приложение: экземпляр на каждый запрос ничего не ограничит
    private static readonly SemaphoreSlim _gatewaySlots = new(10, 10);

    public async Task<PaymentResult> ChargeAsync(ChargeRequest request, CancellationToken ct)
    {
        await _gatewaySlots.WaitAsync(ct);   // 11-й вызов ждёт, пока кто-то вернёт слот
        try
        {
            using var response = await http.PostAsJsonAsync("/charges", request, ct);
            response.EnsureSuccessStatusCode();
            return (await response.Content.ReadFromJsonAsync<PaymentResult>(ct))!;
        }
        finally { _gatewaySlots.Release(); }
    }
}
```

Порядок, в котором ждущие получают слот, не гарантирован: ни FIFO, ни LIFO. Синхронный `Wait()` сначала крутится на CPU (spin-wait), потом блокирует поток пула на всё ожидание; `WaitAsync` не крутится и поток не держит, поэтому в async-коде берут его (см. [[Thread Pool Starvation]]).

## ReaderWriterLockSlim

**Каталог цен читают тысячи запросов в секунду, а обновляют раз в минуту. Зачем всем reader-ам стоять в одной очереди?**

`ReaderWriterLockSlim` пускает reader-ов параллельно. У него три режима:

- **read** — сколько угодно потоков одновременно;
- **write** — один поток, и пока он пишет, никто не входит ни в каком режиме;
- **upgradeable read** — один поток, который читает и может перейти в write, не отпуская чтение.

Пока writer ждёт, новые reader-ы тоже ждут: политика в пользу writer-ов. Кэш цен с таким lock-ом:

```csharp
public sealed class PriceCache : IDisposable
{
    private readonly ReaderWriterLockSlim _rw = new();   // по умолчанию NoRecursion
    private readonly Dictionary<string, decimal> _prices = new();

    public decimal? GetPrice(string sku)
    {
        _rw.EnterReadLock();   // reader-ы входят одновременно
        try { return _prices.TryGetValue(sku, out var price) ? price : null; }
        finally { _rw.ExitReadLock(); }
    }

    public void ReplaceAll(IReadOnlyDictionary<string, decimal> fresh)
    {
        _rw.EnterWriteLock();   // ждёт выхода всех reader-ов; новые reader-ы ждут writer-а
        try
        {
            _prices.Clear();
            foreach (var (sku, price) in fresh) _prices[sku] = price;
        }
        finally { _rw.ExitWriteLock(); }
    }

    public void Dispose() => _rw.Dispose();
}
```

Ограничения как у `Monitor`: lock привязан к потоку, значит `await` внутри нельзя, и компилятор этого не поймает: `ExitReadLock` на другом потоке бросит `SynchronizationLockException`. Рекурсия по умолчанию выключена (`LockRecursionPolicy.NoRecursion`). Выход — в `finally`, а сам объект — `IDisposable`.

Перед заменой `lock` на `ReaderWriterLockSlim` замеряют: выигрыш есть только при долгих чтениях и редких записях. Если кэш заменяют целиком, lock не нужен вовсе: новый неизменяемый snapshot публикуют присваиванием ссылки (`Volatile.Write` или `Interlocked.Exchange` — с барьером).

## Mutex and Semaphore

**Чем `SemaphoreSlim` отличается от `Semaphore`, и когда нужен `Mutex`?**

`SemaphoreSlim` и `Monitor` — лёгкие типы: они живут внутри процесса и по умолчанию не используют handle операционной системы. `Mutex` и `Semaphore` наследуют `WaitHandle` — обёртку над объектом синхронизации OS. Лёгкие типы обычно быстрее, но между процессами не работают.

Объект OS даёт то, чего нет у лёгких типов: **named** `Mutex` виден другим процессам по имени. Ночной `StockImportJob` создаёт `Mutex` с фиксированным именем, и второй экземпляр job на том же сервере ждёт, пока первый закончит. На Unix named mutex по умолчанию виден только процессам того же пользователя: так стало в .NET 11 и в свежих сервисных релизах .NET 8–10.

`Mutex` привязан к потоку: отпустить его может только владелец. Если поток завершится, не отпустив `Mutex`, следующий поток, который его получит, получит и `AbandonedMutexException`, а данные под ним могут быть несогласованы. У `Semaphore` владельца нет. Named `Semaphore` для синхронизации процессов документирован только на Windows.

## Beyond One Process

**Сервис запущен в двух экземплярах. `lock` спасёт последний товар на складе?**

`lock`, `SemaphoreSlim`, `Interlocked` и `ReaderWriterLockSlim` работают внутри одного процесса, named `Mutex` — в пределах одной машины. Два экземпляра сервиса за балансировщиком обычно стоят на разных машинах и продадут последний товар дважды. Там решает база (условный `UPDATE ... WHERE stock > 0`, optimistic concurrency, см. [[Locking and MVCC]]) или [[Distributed Locks|distributed lock]].

## Pitfalls & Trade-offs

1. **`SemaphoreSlim(1, 1)` не reentrant.** `RefreshAsync` держит `_refreshGate` и вызывает `EnsureLoadedAsync`, а тот снова делает `await _refreshGate.WaitAsync(ct)`. Свободных слотов ноль, и семафор не отличает «свой» поток выполнения от чужого. Вызов висит, пока не отменят `ct`; исключения нет. С `lock` та же вложенность работала бы. Шлюз берут только во внешнем публичном методе, внутренние методы его не трогают.
2. **Лишний `Release`.** `Release` и в `catch`, и в `finally` возвращает слот дважды. На `new(1, 1)` второй вызов бросит `SemaphoreFullException`. На `new(1)` максимума нет: счётчик молча станет 2, и в «эксклюзивный» блок пройдут два потока. Явный `maxCount` превращает тихую гонку в исключение, которое видно в логах; цена — упавший запрос вместо испорченных данных.
3. **`Lock` в generic-хелпере.** Метод `WithLock<T>(T gate, Action action) where T : class` с `lock (gate)` внутри получает `Lock` как `T`. Особая обработка работает, только когда тип выражения ровно `System.Threading.Lock`; для `T` используется `Monitor`, и предупреждения CS9216 не будет. Хелпер принимает параметр типа `Lock`, а не `T` или `object`.
4. **Два атомарных поля — не атомарная пара.** `Interlocked.Increment(ref _orderCount)` и `Interlocked.Add(ref _totalCents, amountCents)` по отдельности атомарны. Отчёт, прочитавший поля между этими вызовами, видит заказ в количестве, но не в сумме, и средний чек врёт. `Interlocked` избавляет от ожидания на одной переменной; `lock` даёт согласованность нескольких полей, но потоки встают в очередь.
5. **Апгрейд read → write.** Reader не нашёл цену, решил дописать её и вызывает `EnterWriteLock`, не выйдя из read lock. `ReaderWriterLockSlim` сразу бросает `LockRecursionException` при любой политике рекурсии: иначе два таких reader-а ждали бы друг друга вечно. Для «прочитал и, может быть, запишу» есть upgradeable read. Выигрыш `ReaderWriterLockSlim` — параллельные reader-ы; цена — привязка к потоку и правила сложнее, чем у `lock`.

## In Production

Каталог отдаёт цены, а раз в минуту перечитывает их у сервиса цен. Первая версия обновляла кэш прямо в `GetPrice` под `lock`. `await` внутри `lock` не компилируется, поэтому вызов сделали синхронным через `.Result`:

```csharp
// ❌ BAD: HTTP-вызов под lock; все запросы цены стоят за одним сетевым вызовом
public decimal GetPrice(string sku)
{
    lock (_sync)
    {
        if (DateTime.UtcNow - _loadedAt > TimeSpan.FromMinutes(1))
        {
            _prices = _http.GetFromJsonAsync<Dictionary<string, decimal>>("/prices").Result!;
            _loadedAt = DateTime.UtcNow;
        }
        return _prices[sku];
    }
}
```

Симптом (пример сценария, не замер): HTTP-вызов идёт, скажем, 800 мс, и раз в минуту каждый запрос цены встаёт в очередь за ним. Потоки пула стоят заблокированными, p99 прыгает с десятков миллисекунд до секунд, а число потоков процесса растёт.

Исправление: данные грузятся вне всякого lock-а через `await`, а новый неизменяемый snapshot публикуется одной операцией. Обновление запускает фоновый таймер; `WaitAsync(0)` сразу возвращает `false`, если обновление уже идёт:

```csharp
// ✅ GOOD: reader-ы не блокируются, обновление вне lock, не больше одного за раз
private ImmutableDictionary<string, decimal> _prices = ImmutableDictionary<string, decimal>.Empty;
private readonly SemaphoreSlim _refreshGate = new(1, 1);

public decimal GetPrice(string sku) => _prices[sku];   // snapshot не меняется — lock не нужен

public async Task RefreshAsync(CancellationToken ct)
{
    if (!await _refreshGate.WaitAsync(0, ct)) return;   // обновление уже идёт — пропускаем
    try
    {
        var fresh = await _http.GetFromJsonAsync<Dictionary<string, decimal>>("/prices", ct);
        Interlocked.Exchange(ref _prices, fresh!.ToImmutableDictionary());   // публикация с полным барьером
    }
    finally { _refreshGate.Release(); }
}
```

## Questions

> [!qard]- Во что компилируется `lock` и что будет при исключении внутри блока?
> В `Monitor.Enter` и `Monitor.Exit`, обёрнутые в `try`/`finally`: исключение не оставит lock захваченным.
> Флаг `lockTaken` выставляется атомарно при захвате, поэтому `finally` отпускает lock ровно тогда, когда его взяли.
> Для поля типа `System.Threading.Lock` (.NET 9+) генерируется `using (x.EnterScope())` с той же гарантией.
> Освобождение lock-а не откатывает данные: если исключение вылетело на полпути, состояние уже может быть наполовину изменено.

> [!qard]- На каком объекте делать `lock` и почему не на `this`, строке или `int`?
> На приватном `readonly`-поле, которое не видит никто снаружи; в .NET 9+ — типа `Lock`.
> `this` и `typeof(...)` доступны чужому коду, а одинаковые строковые литералы могут оказаться одним интернированным объектом. Посторонний код встанет в ту же очередь или устроит deadlock.
> `int` не скомпилируется (CS0185): после boxing у каждого вызова был бы свой объект, и синхронизации бы не было.

> [!qard]- Почему `lock` нельзя использовать вместе с `await`?
> Компилятор запрещает `await` внутри `lock` (ошибка CS1996).
> `lock` держит `Monitor`, привязанный к потоку, а после `await` метод может продолжиться на другом потоке.
> Для асинхронного кода используют `SemaphoreSlim.WaitAsync()`. Его цена: нет reentrancy, а `Release` нужно вызывать в `finally`.

> [!qard]- `Interlocked` или `lock` — когда что? Что такое `CompareExchange`?
> `Interlocked` — когда всё состояние помещается в одну переменную: счётчик, сумма, ссылка на snapshot.
> `CompareExchange` записывает новое значение, только если в переменной всё ещё ожидаемое, и возвращает то, что там было; на этом строят CAS-цикл с повтором.
> Как только два поля должны меняться согласованно, нужен `lock`: атомарность каждой операции не делает атомарной их пару.

> [!qard]- Чем `SemaphoreSlim` отличается от `Semaphore` и `Mutex`?
> `SemaphoreSlim` — лёгкий семафор одного процесса, умеет `WaitAsync`.
> `Semaphore` и `Mutex` — обёртки над объектами OS: их можно назвать по имени и делить между процессами, но обычно они медленнее.
> `Mutex` знает владельца и требует release от того же потока; `Semaphore` и `SemaphoreSlim` владельца не проверяют.
> Named `Semaphore` между процессами документирован только на Windows, named `Mutex` — кроссплатформенно.

> [!qard]- Сервис масштабировали до трёх инстансов — что станет с вашими `lock`-ами?
> Каждый `lock` защищает только свой процесс, так что у трёх инстансов три независимые очереди.
> Проверка остатка в одном инстансе не видит резерв в другом, и последний товар продадут дважды.
> Инвариант переносят туда, где состояние общее: атомарный условный `UPDATE` или row version в базе, реже distributed lock.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Race Conditions]]. Сам сбой: read-modify-write и check-then-act.
- [[Deadlocks]]. Порядок захвата lock-ов и `Monitor.TryEnter` с таймаутом.
- [[Memory Model and volatile]]. Видимость записей, barriers, `volatile`.
- [[Thread Pool Starvation]]. Что делает с пулом блокирующее ожидание.
- [[Concurrent Collections]] и [[Immutable Collections]]. Готовые потокобезопасные структуры и обмен snapshot-ом.
- [[Async and Await|Asynchronous Execution]] и [[Multithreading]].
- [[Locking and MVCC]] и [[Distributed Locks]]. Синхронизация за пределами процесса.

## References

- [lock statement (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock). Lowering to `Monitor` and to `Lock.EnterScope`, lock-object guidelines.
- [Resolve errors and warnings for lock statements](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/lock-semantics). CS0185, CS9216, `lock` in async methods.
- [Async and await errors (CS1996)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors).
- [Overview of synchronization primitives (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/overview-of-synchronization-primitives).
- [Monitor class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.monitor) and [Lock class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.lock).
- [Interlocked class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked) and [Interlocked.CompareExchange](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked.compareexchange).
- [SemaphoreSlim class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim) and [Semaphore and SemaphoreSlim](https://learn.microsoft.com/en-us/dotnet/standard/threading/semaphore-and-semaphoreslim).
- [ReaderWriterLockSlim class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.readerwriterlockslim).
- [Mutex class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.mutex) and [Named mutexes on Unix default to user scope](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/11/named-mutexes-unix-default-scope).
