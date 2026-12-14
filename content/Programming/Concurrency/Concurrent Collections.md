---
publish: true
title: Concurrent Collections
created: 2026-12-10
modified: 2026-12-14T16:20:28.172Z
published: 2026-12-14T16:20:28.172Z
tags:
  - concurrency
  - collections
  - thread-safety
summary: "Коллекции из System.Collections.Concurrent: каждый вызов потокобезопасен, но последовательность вызовов — нет; где фабрики GetOrAdd запускаются дважды и что выбрать вместо lock."
status: done
order: 14
prereqs:
  - "[[Multithreading]]"
  - "[[Race Conditions]]"
  - "[[Collections Internals]]"
---

> [!summary]
> Concurrent-коллекции (`ConcurrentDictionary`, `ConcurrentQueue`, `ConcurrentBag`, `BlockingCollection`) делают потокобезопасным каждый отдельный вызов, но не цепочку вызовов.
> Фабрики `GetOrAdd` и `AddOrUpdate` выполняются вне lock и могут выполниться несколько раз.
> Это главный источник багов «код на `ConcurrentDictionary`, а гонка осталась».

## Thread-Safe Collections

**Почему `Dictionary` в singleton-сервисе ломается под нагрузкой, и почему бы просто не обернуть его в `lock`?**

`List<T>` и `Dictionary<TKey,TValue>` не синхронизируют потоки. Много reader-ов безопасны, только пока коллекцию никто не меняет. Параллельная запись портит внутреннюю структуру словаря, разбор — в [[Collections Internals]].

Thread-safe коллекция — такая, которую каждый вызов оставляет целой, даже если этот вызов одновременно делают много потоков. Такие коллекции лежат в `System.Collections.Concurrent`.

`lock` вокруг `Dictionary` тоже работает. Но тогда каждый reader и каждый writer ждёт один и тот же lock, и под нагрузкой потоки стоят в очереди. Concurrent-коллекции синхронизируют мельче: чтение без lock, запись под одним из многих маленьких lock, операции `Interlocked`.

`lock` лучше, когда операция меняет несколько структур, которые должны измениться вместе: заказ и счётчик остатка. Concurrent-коллекция делает атомарным свой вызов, но не связку с другой структурой.

## ConcurrentDictionary

**Делает ли `ConcurrentDictionary` код потокобезопасным?**

Каждый отдельный вызов — да: все public-методы потокобезопасны. Запись идёт под мелкими внутренними lock, чтение — без lock. В текущей реализации это lock striping: массив lock, каждый охраняет свой участок таблицы.

API построен на `Try*`, потому что между двумя вызовами другой поток может поменять тот же ключ. `TryAdd` возвращает `false`, если ключ уже есть. `TryRemove(key, out value)` отдаёт удалённое значение.

Два вызова подряд — снова check-then-act ([[Race Conditions]]). На распродаже `PriceCache` проверяет ключ и загружает цену:

```csharp
private readonly ConcurrentDictionary<int, decimal> _prices = new();

// ❌ BAD: каждый вызов потокобезопасен, а пара вызовов — нет
public decimal GetPrice(int productId)
{
    if (!_prices.ContainsKey(productId))                        // оба потока: ключа нет
        _prices[productId] = _priceRepository.Load(productId);  // оба идут в базу
    return _prices[productId];
}
```

## GetOrAdd and Lazy

**Почему при `GetOrAdd` цена загрузилась из базы два раза?**

`GetOrAdd(key, factory)` — один вызов, но не атомарный целиком. Фабрика выполняется вне внутренних lock. Гонка идёт так:

1. Поток A не находит ключ и запускает фабрику.
2. Поток B делает то же самое, первым доходит до lock и добавляет свою пару.
3. Фабрика A заканчивает работу, A берёт lock и видит, что ключ уже есть.
4. A возвращает значение, которое добавил B.

Итог: фабрика выполнилась дважды, в словаре одна пара, и все вызывающие получают её. С фабриками `AddOrUpdate` происходит то же самое.

Если фабрика ходит в базу или списывает деньги, двойной вызов — реальная проблема. Решение — хранить в словаре `Lazy<T>`. `Lazy<T>(Func<T>)` работает в режиме `ExecutionAndPublication`: значение создаёт ровно один поток. Лишний `Lazy` может создаться, но его `.Value` никто не прочитает, потому что все получают сохранённый экземпляр.

```csharp
private readonly ConcurrentDictionary<int, Lazy<decimal>> _prices = new();

// ✅ GOOD: лишний Lazy создать дёшево, а Load выполнит только сохранённый
public decimal GetPrice(int productId) =>
    _prices.GetOrAdd(productId, id => new Lazy<decimal>(() => _priceRepository.Load(id))).Value;
```

Цена `Lazy<T>`: исключение фабрики кэшируется. Один сбой базы — и ключ бросает эту ошибку на каждом `.Value`, пока его не удалят. Поэтому при ошибке ключ убирают через `_prices.TryRemove(KeyValuePair.Create(productId, lazy))` (.NET 5+): эта перегрузка удаляет пару, только если в словаре всё ещё лежит именно упавший `lazy`, и не сотрёт новый, который уже успел положить другой поток. Следующий запрос создаёт новый `Lazy`.

Для async-загрузки хранят `Lazy<Task<T>>`; упавший `Task` кэшируется так же, как исключение `Lazy`.

Перегрузка с `factoryArgument` передаёт аргумент в фабрику без closure, подробно — в [[Lambdas and Closures]].

## Atomic Updates

**Как считать продажи по каждому SKU из сотни потоков, не теряя обновлений?**

Чтение значения и запись нового — два вызова. Между ними другой поток записывает своё, и одна продажа пропадает.

`AddOrUpdate` делает обновление одним вызовом. В текущей реализации он крутит цикл: читает старое значение, вызывает вашу функцию и заменяет значение, только если оно всё ещё равно старому (compare-and-swap). Если другой поток успел раньше, функция вызывается снова.

```csharp
// ❌ BAD: TryGetValue и запись — два вызова, продажа теряется
_sales.TryGetValue(sku, out int sold);
_sales[sku] = sold + quantity;

// ✅ GOOD: если значение изменилось, лямбда пересчитает от нового old
_sales.AddOrUpdate(sku, quantity, (_, old) => old + quantity);
```

Документация прямо пишет, что `AddOrUpdate` не атомарен: функция выполняется вне lock и может выполниться несколько раз. Отсюда правило: функция обновления чистая и быстрая, без I/O и побочных эффектов.

`TryUpdate(key, newValue, comparisonValue)` — тот же compare-and-swap вручную. Он заменяет значение, только если текущее равно `comparisonValue`, и возвращает `bool`.

## Queue, Stack and Bag

**Собираем результаты из параллельных потоков в одну коллекцию — `ConcurrentQueue` или `ConcurrentBag`?**

`ConcurrentQueue<T>` — FIFO-очередь: `Enqueue`, `TryDequeue`, `TryPeek`. Метода `Dequeue` нет: очередь может оказаться пустой, и тогда `TryDequeue` вернёт `false`. По документации очередь обходится без lock, на операциях `Interlocked`.

`ConcurrentStack<T>` — LIFO: `Push`, `TryPop`, а `PushRange` и `TryPopRange` кладут и снимают пачку атомарно.

`ConcurrentBag<T>` — неупорядоченный набор. В текущей реализации у каждого потока свой локальный список. `TryTake` берёт сначала из своего и крадёт у других, только когда свой пуст. Поэтому Bag оптимизирован под случай, когда один и тот же поток и кладёт, и забирает. Если producer-ы и consumer-ы — разные потоки и нужен порядок, берут очередь.

Для сбора результатов `Parallel.ForEach` Bag подходит, но PLINQ проще ([[Parallel Programming]]):

```csharp
var invoices = new ConcurrentBag<InvoiceResult>();
Parallel.ForEach(orders, order => invoices.Add(_invoicing.Build(order)));

// проще: PLINQ сам соберёт результаты в List
List<InvoiceResult> results = orders.AsParallel().Select(_invoicing.Build).ToList();
```

## BlockingCollection

**Как сделать очередь producer/consumer с ограничением размера, и почему в async-коде её берут из Channels?**

Producer/consumer: одни потоки кладут работу в очередь, другие её забирают. `BlockingCollection<T>` добавляет к concurrent-коллекции ограничение размера и блокирующее ожидание; по умолчанию внутри `ConcurrentQueue<T>`. Когда коллекция полна, `Add` блокирует producer-а, пока место не освободится. Когда пуста, `Take` блокирует consumer-а. Ограничение не даёт producer-ам уйти далеко вперёд и съесть память.

Конец работы — `CompleteAdding()`. `GetConsumingEnumerable()` отдаёт элементы и завершает `foreach`, когда коллекция пуста и новых не будет.

```csharp
private readonly BlockingCollection<OrderPlaced> _exports = new(boundedCapacity: 1000);

public void OnOrderPlaced(OrderPlaced order) =>
    _exports.Add(order);                     // 1000 заказов в очереди — поток producer-а ждёт

// выделенный поток consumer-а
private void ExportLoop()
{
    foreach (var order in _exports.GetConsumingEnumerable())
        _exporter.Send(order);               // очередь пуста — поток ждёт здесь
}

public void Stop() => _exports.CompleteAdding();   // foreach закончится, когда очередь опустеет
```

`BlockingCollection` занимает поток на всё время ожидания. Если это поток пула, он простаивает вместо обработки запросов, см. [[Thread Pool Starvation]]. `Channel<T>` ждёт асинхронно: bounded-канал держит producer-а в `await WriteAsync`, пока не появится место. Поэтому в async-коде берут [[Channels]].

## Choosing a Collection

**`lock`, `ConcurrentDictionary`, immutable или `FrozenDictionary` — что выбрать для общего кэша?**

Выбор по тому, как часто данные меняются и сколько структур меняется вместе:

| Сценарий | Выбор |
|---|---|
| Редкая запись, составная операция над несколькими структурами | `Dictionary` + `lock` |
| Частые чтения и записи по ключу | `ConcurrentDictionary` |
| Данные загружены один раз, дальше только чтение | `FrozenDictionary` (.NET 8+) |
| В основном чтение, периодическая полная перезагрузка | новый `FrozenDictionary` + замена ссылки, [[Immutable Collections]] |
| Очередь работы, синхронные потоки | `ConcurrentQueue` / `BlockingCollection` |
| Очередь работы, async-код | `Channel<T>`, [[Channels]] |
| Кэш с лимитом размера и сроком жизни | `MemoryCache`, не `ConcurrentDictionary` |

## Pitfalls & Trade-offs

1. **`Count`, `ToArray`, `Keys`, `Values` на горячем пути.** Метрика размера кэша пишет `_prices.Count` на каждый запрос. В текущей реализации эти члены берут все внутренние lock словаря, и пока они работают, каждый writer ждёт. Выигрываешь точное число, платишь остановкой всех записей.
   ```csharp
   _metrics.ReportCacheSize(_prices.Count);   // все lock словаря на каждый запрос
   ```
   Исправление: свой счётчик через `Interlocked` рядом с `TryAdd`/`TryRemove`, а для проверки на пустоту — `IsEmpty`.
2. **Перебор — не snapshot.** Отчёт суммирует `_sales` через `foreach`, пока продажи идут. Перебор безопасен, но может увидеть изменения, сделанные после его начала, а может и не увидеть, поэтому итог смешивает разные моменты. Для согласованной картины нужен `ToArray()`: он возвращает snapshot, но тоже берёт все lock.
3. **`ConcurrentDictionary` как кэш.** У словаря нет ни срока жизни записей, ни лимита размера. Статический кэш с ключом `sku:customerId` растёт, пока не кончится память ([[Memory Leaks]]). Для кэша берут `MemoryCache` со `SizeLimit` и expiration. Его `GetOrCreate` тоже не атомарен; фабрику один раз на ключ в пределах процесса гарантирует `HybridCache` (пакет `Microsoft.Extensions.Caching.Hybrid`, .NET 9+).
4. **Только внутри процесса.** Два pod-а делают `TryAdd(orderId)` для идемпотентности, и оба получают `true`. Уникальность между экземплярами держит unique constraint в базе или distributed lock.
5. **Concurrent-коллекция против `lock`.** Concurrent покупает потокобезопасность каждого вызова и короткое ожидание. Платит памятью: в текущей реализации каждая запись — отдельный объект `Node`, а `Dictionary` хранит записи в одном массиве структур. Словарь на 1M записей — это 1M объектов `Node` в куче и лишняя нагрузка на GC. И ещё платит тем, что два вызова не становятся одной операцией. `Dictionary` + `lock` даёт простые составные операции, но все потоки ждут один lock.

## In Production

Корзины покупателей лежат в singleton `ConcurrentDictionary<Guid, List<CartLine>>`. Покупатель на распродаже жмёт «в корзину» с телефона и с сайта одновременно, и два запроса добавляют строку в одну корзину параллельно:

```csharp
private readonly ConcurrentDictionary<Guid, List<CartLine>> _carts = new();

// ❌ BAD: словарь потокобезопасен, List внутри — нет
public void AddLine(Guid cartId, CartLine line) =>
    _carts.GetOrAdd(cartId, _ => new List<CartLine>()).Add(line);   // два Add в один List одновременно
```

Документация говорит только, что `List<T>` не потокобезопасен. Что именно сломается, не определено: строка может пропасть, `Add` может упасть. Баг проявляется редко, под нагрузкой, и локально не воспроизводится.

```csharp
private readonly ConcurrentDictionary<Guid, ImmutableList<CartLine>> _carts = new();

// ✅ GOOD: значение неизменяемое, AddOrUpdate подменяет его целиком
public void AddLine(Guid cartId, CartLine line) =>
    _carts.AddOrUpdate(
        cartId,
        _ => ImmutableList.Create(line),     // корзины нет — список из одной строки
        (_, lines) => lines.Add(line));      // корзина есть — новый список; повтор при гонке безопасен
```

`ImmutableList<T>.Add` возвращает новый список и не трогает старый, поэтому функция обновления чистая, и её повторный запуск ничего не портит. Другой вариант — `lock` на объект корзины. Словарь защищает слот, а не объект, который в нём лежит.

## Questions

> [!qard]- Concurrent-коллекция или обычная коллекция под `lock` — когда что?
> Concurrent — когда много потоков делают независимые операции по ключу: вызовы потокобезопасны, а ждут меньше, потому что lock мелкие или их нет.
> `lock` — когда несколько структур должны поменяться вместе: concurrent-коллекция не склеит два своих вызова в одну операцию.
> Оба варианта работают внутри одного процесса; между экземплярами сервиса согласованность держит база.

> [!qard]- Делает ли `ConcurrentDictionary` код потокобезопасным? Что не так с `GetOrAdd`?
> Отдельный вызов — да, последовательность вызовов — нет: `ContainsKey`, а потом запись — это check-then-act.
> `GetOrAdd` запускает фабрику вне lock, и при гонке фабрика выполняется несколько раз, хотя в словарь попадает одно значение.
> Если фабрика дорогая или с побочным эффектом, в словаре хранят `Lazy<T>`. Цена — закэшированное исключение: после ошибки ключ удаляют.

> [!qard]- Как правильно увеличить счётчик по ключу в `ConcurrentDictionary`?
> `AddOrUpdate(sku, quantity, (_, old) => old + quantity)`; `_sales[sku] += quantity` читает и пишет двумя вызовами.
> `AddOrUpdate` не атомарен, но обновление не теряет: заменяет значение, только если оно не изменилось, иначе зовёт функцию снова.
> Поэтому функция должна быть чистой. Ручной вариант того же — `TryUpdate` как compare-and-swap; для одного общего числа без ключей хватит `Interlocked`.

> [!qard]- `ConcurrentQueue` или `ConcurrentBag` — когда Bag?
> Bag — когда одни и те же потоки и кладут, и забирают.
> В текущей реализации у Bag локальный список на поток и work stealing у соседей, когда свой пуст.
> Передача работы от producer-ов к другим потокам по порядку — `ConcurrentQueue`. Чтобы просто собрать результаты параллельного цикла, часто проще PLINQ и `ToList()`.

> [!qard]- `BlockingCollection` или `Channel<T>`?
> Оба дают очередь producer/consumer с ограничением размера.
> `BlockingCollection` блокирует поток в `Add` и `Take`; bounded `Channel<T>` ждёт асинхронно, в `await WriteAsync`.
> В async-сервисах берут Channels, а `BlockingCollection` оставляют коду на выделенных потоках.

## Related

- [[Concurrency/index|Concurrency & Parallelism]]
- [[Multithreading]] — общее состояние и карта инструментов синхронизации.
- [[Race Conditions]] — check-then-act и lost update.
- [[Locks and Synchronization]] — `lock`, `Interlocked`, `SemaphoreSlim`.
- [[Collections Internals]] — почему обычный `Dictionary` ломается от параллельной записи.
- [[Immutable Collections]] — неизменяемые snapshot-ы и `FrozenDictionary`.
- [[Channels]] — асинхронный producer/consumer с back-pressure.
- [[Parallel Programming]] — `Parallel.ForEach` и PLINQ.
- [[Lambdas and Closures]] — `factoryArgument` и static lambdas.
- [[Memory Leaks]] — кэш, который только растёт.
- [[Thread Pool Starvation]] — блокирующее ожидание на потоках пула.

## References

- [Thread-safe collections](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/). Обзор `System.Collections.Concurrent`, lock-free очередь и стек, лёгкие примитивы.
- [How to add and remove items from a ConcurrentDictionary](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/how-to-add-and-remove-items). Неатомарные `GetOrAdd`/`AddOrUpdate`, порядок гонки.
- [ConcurrentDictionary\<TKey,TValue>](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2), [GetOrAdd](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd), [AddOrUpdate](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.addorupdate), [TryUpdate](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.tryupdate), [GetEnumerator](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getenumerator). Гарантии каждого метода.
- [ConcurrentDictionary.cs (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Concurrent/ConcurrentDictionary.cs). Lock striping, `Node`, цикл `AddOrUpdate`, `AcquireAllLocks`.
- [Lazy<T> constructor](https://learn.microsoft.com/en-us/dotnet/api/system.lazy-1.-ctor) и [LazyThreadSafetyMode](https://learn.microsoft.com/en-us/dotnet/api/system.threading.lazythreadsafetymode). `ExecutionAndPublication`, кэширование исключений.
- [ConcurrentQueue<T>](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentqueue-1), [ConcurrentStack<T>](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentstack-1), [ConcurrentBag<T>](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentbag-1) и [ConcurrentBag.cs (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Collections.Concurrent/src/System/Collections/Concurrent/ConcurrentBag.cs). API и work-stealing.
- [BlockingCollection overview](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/blockingcollection-overview). Bounding, blocking, `CompleteAdding`, `GetConsumingEnumerable`.
- [Channels (.NET)](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels). Асинхронное ожидание bounded-канала.
- [FrozenDictionary\<TKey,TValue>](https://learn.microsoft.com/en-us/dotnet/api/system.collections.frozen.frozendictionary-2) и [What's new in .NET 8 runtime](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-8/runtime). Frozen-коллекции.
- [Caching in-memory in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/caching/memory). `SizeLimit`, expiration, неатомарный `GetOrCreate`.
