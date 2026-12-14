---
publish: true
title: Parallel Programming
created: 2026-12-10
modified: 2026-12-14T16:30:47.613Z
published: 2026-12-14T16:30:47.613Z
tags:
  - concurrency
  - parallelism
  - tpl
  - plinq
summary: "Parallel.For/ForEach и PLINQ для CPU-работы над коллекцией, Parallel.ForEachAsync для I/O с лимитом: общее состояние, исключения, закон Амдала."
status: done
order: 15
prereqs:
  - "[[Multithreading]]"
  - "[[Race Conditions]]"
---

> [!summary]
> Parallel programming в .NET: одна CPU-операция над каждым элементом коллекции, на всех ядрах сразу. Инструменты: `Parallel.For/ForEach` и PLINQ, а для I/O по коллекции с лимитом одновременных вызовов — `Parallel.ForEachAsync`.
> Ошибка в выборе стоит дорого: гонки на общем состоянии, потерянные `async`-операции, thread pool starvation в ASP.NET Core.

## Data Parallelism

**Как пересчитать цены миллиона товаров на всех ядрах, не создавая потоки руками?**

**Data parallelism** — одна и та же операция над каждым элементом коллекции, на нескольких ядрах одновременно. Это CPU-bound работа. Для I/O-bound работы нужны не ядра, а concurrency; разница разобрана в [[Multithreading]].

TPL (Task Parallel Library) делит коллекцию на части (partitions), и несколько потоков пула обрабатывают разные части одновременно. Создавать потоки и ставить работу в очередь не нужно. Откуда берутся эти потоки, описано в [[Threads and the Thread Pool]].

`Parallel.For` / `Parallel.ForEach` блокируют вызывающий поток, пока не завершатся все итерации. В текущей реализации вызывающий поток не простаивает: он сам выполняет часть итераций.

Лимита по умолчанию нет: `ParallelOptions.MaxDegreeOfParallelism = -1`, и цикл берёт столько потоков, сколько даст планировщик. Значение в `ParallelOptions` только ограничивает это число.

Тело цикла должно быть независимым: каждая итерация меняет только свой товар. Одна итерация никогда не должна ждать другую, иначе цикл может зависнуть в deadlock.

Ночной `PriceRecalculationJob` пересчитывает цены всего каталога одной строкой:

```csharp
// PriceRecalculationJob: миллион товаров, чистая CPU-работа
Parallel.ForEach(products, product =>
    product.Price = _pricing.Recalculate(product));   // каждая итерация меняет только свой товар
```

Части коллекции расходятся по потокам, а `Parallel.ForEach` возвращает управление только после последней части:

```mermaid
flowchart LR
    P["products: 1 000 000"] --> A["part 1"]
    P --> B["part 2"]
    P --> C["part N"]
    A --> T1["calling thread"]
    B --> T2["pool thread"]
    C --> T3["pool thread"]
    T1 --> J["all parts done"]
    T2 --> J
    T3 --> J
    J --> R["Parallel.ForEach returns"]
```

## Shared State in Parallel Loops

**Почему сумма, посчитанная в `Parallel.ForEach`, каждый раз разная?**

`catalogValue += p.Price` — это read-modify-write: прочитать, сложить, записать. Два потока читают одно и то же старое значение, и одно слагаемое теряется. Механизм гонки разобран в [[Race Conditions]].

`lock` вокруг записи даёт верную сумму, но съедает выигрыш: потоки стоят в очереди за один lock.

Готовый агрегат даёт PLINQ: `AsParallel().Sum(...)` считает частичные суммы по частям и складывает их сам.

```csharp
// ❌ BAD: общая переменная из всех потоков — read-modify-write, слагаемые теряются
decimal catalogValue = 0;
Parallel.ForEach(products, p => catalogValue += p.Price);

// ✅ GOOD: PLINQ считает частичные суммы по частям и складывает их сам
decimal catalogTotal = products.AsParallel().Sum(p => p.Price);
```

Для своего агрегата есть перегрузка `Parallel.ForEach` с partition-local состоянием:

- `localInit` вызывается один раз на часть и создаёт локальный итог;
- `body` получает товар и локальный итог и возвращает новый итог;
- `localFinally` вызывается, когда часть закончена, и сливает локальный итог в общий.

`localFinally` разных частей могут идти одновременно, поэтому запись в общий итог синхронизируют. Для `int` и `long` хватает `Interlocked.Add`. Перегрузки для `decimal` у него нет, там нужен короткий `lock`.

Остатки на складе считаются так; общая переменная меняется один раз на часть, а не на каждый товар:

```csharp
long totalUnits = 0;
Parallel.ForEach<Product, long>(
    products,
    () => 0L,                                              // localInit: свой счётчик у каждой части
    (product, state, local) => local + product.StockUnits, // body: копим без синхронизации
    local => Interlocked.Add(ref totalUnits, local));      // localFinally: одна атомарная запись на часть
```

Объекты без потокобезопасности (`Dictionary`, `List`, `DbContext`) в теле цикла ломаются так же. Данные портятся незаметно, или летит исключение. Потокобезопасные замены описаны в [[Concurrent Collections]].

## PLINQ

**Когда `.AsParallel()` ускоряет LINQ-запрос, а когда делает его медленнее?**

PLINQ — параллельный LINQ to Objects. `.AsParallel()` делает запрос параллельным, дальше идут обычные операторы. PLINQ делит источник на сегменты и выполняет запрос над каждым сегментом на отдельном рабочем потоке.

PLINQ работает только с данными в памяти (`IEnumerable<T>`). Запросы к базе фильтруют и агрегируют в самой базе.

Порядок результатов по умолчанию не сохраняется. `.AsOrdered()` его включает. Запрос остаётся параллельным, но результаты буферизуются и сортируются, поэтому он медленнее.

По умолчанию PLINQ берёт все процессоры. `WithDegreeOfParallelism(n)` ставит потолок, `WithCancellation(ct)` включает отмену.

Отчёт по каталогу, где строки должны идти в исходном порядке:

```csharp
List<string> reportLines = products
    .AsParallel()
    .AsOrdered()                  // без него строки отчёта в случайном порядке
    .WithDegreeOfParallelism(4)   // не больше 4 потоков
    .Select(p => _reportBuilder.BuildLine(p))
    .ToList();
```

PLINQ ускоряет запрос, когда на элемент приходится много работы. На дешёвом теле вроде `Where(p => p.Price > 0)` partitioning, планирование и слияние стоят больше выигрыша. Такой запрос медленнее последовательного.

## Exceptions and Cancellation

**Одна итерация из миллиона бросила исключение. Что будет с остальными?**

Цикл перестаёт брать новые элементы, уже запущенные итерации дорабатывают, и `Parallel.ForEach` бросает одно `AggregateException` с исключениями всех упавших итераций. Остальные товары не обработаны вовсе. Чтобы обработать всё, исключение ловят внутри тела и складывают в `ConcurrentQueue<Exception>`.

```csharp
var options = new ParallelOptions
{
    MaxDegreeOfParallelism = Environment.ProcessorCount,
    CancellationToken = ct
};
try
{
    Parallel.ForEach(products, options, product =>
        product.Price = _pricing.Recalculate(product));
}
catch (AggregateException ex)
{
    // исключения итераций, успевших упасть; остальные товары не обработаны
    foreach (var e in ex.InnerExceptions)
        _logger.LogError(e, "Price recalculation failed");
}
```

Отмену передают через `ParallelOptions.CancellationToken`. Если сработал именно этот токен, цикл бросает одно `OperationCanceledException`, а не `AggregateException`. Если отмену вызвал другой токен, придёт `AggregateException` с `OperationCanceledException` внутри. Как устроена отмена, описано в [[CancellationToken]].

PLINQ ведёт себя так же. Исключения запроса приходят в вызывающий поток внутри `AggregateException`. Отмена через `WithCancellation` останавливает все потоки и бросает `OperationCanceledException`.

## Parallel.ForEachAsync

**Как отправить подтверждения 10 000 заказов и не положить почтовый сервис?**

Отправка письма — I/O. Ядра ей не нужны, нужен лимит одновременных вызовов. Синхронный HTTP-вызов в `Parallel.ForEach` занимает поток пула на всё ожидание ответа. Под нагрузкой это ведёт к [[Thread Pool Starvation]].

`Parallel.ForEachAsync` (.NET 6+) принимает асинхронное тело `async (order, token) => ...`. Тело возвращает `ValueTask`, сам метод возвращает `Task`, и его ждут через `await`. Источник — `IEnumerable<T>` или `IAsyncEnumerable<T>`.

По умолчанию одновременно идут не больше `Environment.ProcessorCount` операций. Значение `-1` в `MaxDegreeOfParallelism` здесь тоже значит `ProcessorCount`. Для I/O лимит задают явно, по возможностям внешнего сервиса, а не по числу ядер.

```csharp
var options = new ParallelOptions
{
    MaxDegreeOfParallelism = 20,   // не больше 20 запросов к почтовому сервису
    CancellationToken = ct
};
await Parallel.ForEachAsync(orders, options, async (order, token) =>
    await _emailSender.SendOrderConfirmationAsync(order, token));
```

В текущей реализации первое исключение в теле отменяет токен, который получают тела, и новые заказы больше не берутся. Возвращённая `Task` завершается с ошибкой, когда доработают уже начатые вызовы.

`await` пробрасывает только первое исключение, а не `AggregateException`; остальные лежат в `task.Exception`. Если отменён внешний токен, придёт `OperationCanceledException`.

`Task.WhenAll` подходит для нескольких независимых вызовов. `orders.Select(SendAsync)` стартует все 10 000 запросов сразу, а `Task.WhenAll` только ждёт их: лимита нет ни там, ни там (см. [[Async and Await|Asynchronous Execution]]). Ограничить `WhenAll` можно вручную через `SemaphoreSlim`, он описан в [[Locks and Synchronization]].

Какой инструмент выбрать:

| Работа | Инструмент |
|---|---|
| CPU-работа над коллекцией | `Parallel.For/ForEach`, PLINQ |
| I/O по коллекции с лимитом | `Parallel.ForEachAsync` |
| Несколько независимых async-вызовов | `Task.WhenAll` |

## Amdahl's Law and Overhead

**Почему 16 ядер не дают ускорения в 16 раз?**

Закон Амдала: ускорение ограничено последовательной частью работы. Ускорение S = 1 / ((1 − p) + p / s), где p — доля работы, которую можно распараллелить, s — ускорение этой доли.

Пусть 20% работы последовательны (чтение из базы, запись результата), p = 0.8. На 16 ядрах: 1 / (0.2 + 0.8 / 16) = 4×. На бесконечном числе ядер — не больше 1 / 0.2 = 5×.

Сверху идут накладные расходы: разбить данные, синхронизировать потоки, собрать результат. Цикл с малым числом итераций и быстрым телом почти не ускорится, поэтому всегда измеряют до и после.

В ASP.NET Core цикл берёт потоки из того же пула, что обслуживает запросы. Поэтому долгую CPU-работу выносят из запроса в background service или из процесса.

## Pitfalls & Trade-offs

1. **Небезопасный объект, захваченный телом.** Лямбда захватывает поле `_db` сервиса, и все итерации пишут в один `DbContext` (захват разобран в [[Lambdas and Closures]]). `DbContext` бросает исключение или портит данные, `List.Add` теряет элементы.
   ```csharp
   Parallel.ForEach(products, p => _db.PriceChanges.Add(new PriceChange(p.Id, p.Price))); // ❌ один DbContext на все потоки
   ```
   Исправление: свой `DbContext` на часть через `IDbContextFactory` (создать в `localInit`, сохранить и освободить в `localFinally`) или посчитать изменения параллельно, а записать одним батчем после цикла. Результаты собирать через PLINQ `ToList()` или `ConcurrentBag`.
2. **Лимит выше, чем выдержит зависимость.** `ForEachAsync` с `MaxDegreeOfParallelism = 200` ходит в базу, а пул соединений SqlClient и Npgsql по умолчанию — 100 соединений. Остальные вызовы ждут соединения и после `Connect Timeout` в SqlClient / `Timeout` в Npgsql (по умолчанию 15 с) падают. Высокий лимит даёт пропускную способность, а платит за неё зависимость. Лимит ставят по узкому месту.
3. **Параллельный цикл внутри запроса.** Эндпоинт `POST /catalog/reprice` запускает `Parallel.ForEach` по каталогу. Десять таких запросов разбирают потоки пула, и обычные запросы ждут свободный поток. Исправление: запрос кладёт задачу в очередь ([[Channels]]), а background service её выполняет.
4. **Крошечное тело.** `Parallel.For` по 1 000 сложений может оказаться медленнее обычного `for`. Вызов делегата стоит примерно как виртуальный вызов и сравним с самой работой. `Partitioner.Create(0, n)` нарезает диапазоны, и делегат вызывается раз на диапазон:
   ```csharp
   Parallel.ForEach(Partitioner.Create(0, prices.Length), range =>
   {
       for (int i = range.Item1; i < range.Item2; i++)
           prices[i] *= markup;   // делегат вызван раз на диапазон, внутри обычный for
   });
   ```
5. **Trade-offs.**
   - `Parallel.ForEach` загружает все ядра, но держит вызывающий поток и требует независимых итераций.
   - PLINQ даёт агрегат в одну строку, но сохранённый порядок оплачивается скоростью.
   - `ForEachAsync` держит I/O-нагрузку в рамках, но правильный лимит подбирают руками под конкретную зависимость.

## In Production

Ночной `OrderConfirmationJob` рассылает подтверждения заказов. Первая версия выглядела безобидно:

```csharp
// ❌ BAD: async-лямбда в Parallel.ForEach становится async void
Parallel.ForEach(orders, async order =>
    await _emailSender.SendOrderConfirmationAsync(order, ct));
_logger.LogInformation("Confirmations sent");   // пишется, пока письма ещё в полёте

// ✅ GOOD: тело возвращает ValueTask, await ждёт все письма
// options: MaxDegreeOfParallelism = 20, CancellationToken = ct
await Parallel.ForEachAsync(orders, options, async (order, token) =>
    await _emailSender.SendOrderConfirmationAsync(order, token));
_logger.LogInformation("Confirmations sent");
```

`Parallel.ForEach` принимает `Action<T>`, поэтому async-лямбда становится `async void`. Цикл возвращается, как только каждое тело дошло до первого `await`, то есть за миллисекунды. Джоб пишет «sent» и завершается, хост останавливается, и часть писем не уходит. Исключение из `async void` вызывающий код поймать не может: оно пробрасывается на поток пула и роняет процесс. Почему `async void` опасен, разобрано в [[Delegates and Events]].

Симптом: часть клиентов не получает подтверждения, а процесс изредка падает. Исправление — `Parallel.ForEachAsync` с явным лимитом.

## Questions

> [!qard]- Для какой работы `Parallel.ForEach`, а для какой — `async`/`await`?
> `Parallel.ForEach` — для CPU-работы над коллекцией: пересчёт цен, рендер PDF. `async`/`await` — для I/O, где поток иначе ждал бы ответа.
> `Parallel.ForEach` занимает потоки пула и держит вызывающий поток до последней итерации. Если тело ждёт сеть, эти потоки простаивают.
> Для I/O по большой коллекции с лимитом есть `Parallel.ForEachAsync`.

> [!qard]- Как безопасно посчитать агрегат в параллельном цикле?
> Не писать в общую переменную из тела: `+=` теряет слагаемые.
> Стандартный агрегат даёт PLINQ `Sum`. Свой агрегат — перегрузка с `localInit`/`localFinally`: каждая часть копит итог отдельно, а общая переменная меняется раз на часть через `Interlocked.Add`.
> `lock` на каждый элемент корректен, но превращает цикл в очередь за одним `lock`.

> [!qard]- `Parallel.ForEach`, `Task.WhenAll` или `Parallel.ForEachAsync` — что выбрать для какой работы?
> `Parallel.ForEach` — CPU-работа по большой коллекции; блокирует вызывающий поток до конца. `Task.WhenAll` — несколько независимых async-вызовов. `Parallel.ForEachAsync` — много I/O-вызовов с лимитом одновременности (по умолчанию `ProcessorCount`).
> `Parallel.ForEach` с синхронным I/O держит потоки на ожидании, а с async-лямбдой вообще не ждёт результата. `WhenAll` по десяти тысячам элементов без лимита перегрузит внешний сервис.

> [!qard]- Что произойдёт, если в параллельном цикле упадёт одна итерация?
> Цикл перестанет брать новые элементы, дождётся уже запущенных итераций и бросит одно `AggregateException` с исключениями упавших. Остальные элементы не обработаны; чтобы обработать всё, исключения ловят в теле.
> Поэтому ловят `AggregateException` и перебирают `InnerExceptions`, а не конкретный тип исключения.
> Особый случай — отмена токеном из `ParallelOptions`: тогда приходит одно `OperationCanceledException` без обёртки.

> [!qard]- Почему 16 ядер не ускоряют расчёт в 16 раз?
> Последовательная часть задаёт потолок: при 20% последовательной работы 16 ядер дают 4×, а сколько угодно ядер — не больше 5×.
> К этому добавляется цена partitioning и синхронизации потоков; на быстром теле она съедает выигрыш.
> Сколько ядер реально помогает, показывает бенчмарк, а не формула. Во вложенных циклах параллелят внешний.

## Related

- [[Concurrency/index|Concurrency & Parallelism]]
- [[Multithreading]] — concurrency vs parallelism, CPU-bound vs I/O-bound.
- [[Threads and the Thread Pool]] — откуда берутся потоки цикла.
- [[Race Conditions]], [[Locks and Synchronization]], [[Concurrent Collections]]
- [[Async and Await|Asynchronous Execution]], [[Thread Pool Starvation]], [[CancellationToken]]
- [[Lambdas and Closures]], [[Delegates and Events]]
- [[Channels]], [[TPL Dataflow]] — pipeline-ы из нескольких стадий.

## References

- [Data Parallelism (Task Parallel Library)](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/data-parallelism-task-parallel-library). Partitioning коллекции, `Parallel.For/ForEach`.
- [Potential pitfalls in data and task parallelism](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/potential-pitfalls-in-data-and-task-parallelism). Блокировка вызывающего потока, общее состояние, over-parallelization, накладные расходы.
- [ParallelOptions.MaxDegreeOfParallelism](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.paralleloptions.maxdegreeofparallelism). Значение `-1` для `For/ForEach` и `ForEachAsync`.
- [How to: Write a Parallel.ForEach loop with partition-local variables](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/how-to-write-a-parallel-foreach-loop-with-partition-local-variables). `localInit` / `localFinally`.
- [Interlocked.Add](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked.add). Перегрузки.
- [Introduction to PLINQ](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/introduction-to-plinq), [Order Preservation in PLINQ](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/order-preservation-in-plinq), [Understanding Speedup in PLINQ](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/understanding-speedup-in-plinq).
- [How to: Handle Exceptions in Parallel Loops](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/how-to-handle-exceptions-in-parallel-loops) и [How to: Cancel a Parallel.For or ForEach Loop](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/how-to-cancel-a-parallel-for-or-foreach-loop).
- [Parallel.ForEachAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.parallel.foreachasync) и [исходный код ForEachAsync](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Threading.Tasks.Parallel/src/System/Threading/Tasks/Parallel.ForEachAsync.cs). Сигнатура, лимит по умолчанию, поведение при исключении.
- [Custom Partitioners for PLINQ and TPL](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/custom-partitioners-for-plinq-and-tpl). `Partitioner.Create` с диапазонами.
- [TaskReplicator (исходный код)](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Threading.Tasks.Parallel/src/System/Threading/Tasks/TaskReplicator.cs). Вызывающий поток выполняет итерации.
- [Async lambda pitfalls](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/async-lambda-pitfalls) и [Async return types](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types). `async void` в `Parallel.ForEach`.
- [ASP.NET Core Best Practices](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices). Долгая CPU-работа вне запроса, агрегация в базе.
- [SQL Server Connection Pooling](https://learn.microsoft.com/en-us/sql/connect/ado-net/sql-server-connection-pooling) и [Npgsql connection string parameters](https://www.npgsql.org/doc/connection-string-parameters.html). Размер пула по умолчанию.
- [Amdahl's Law (Cornell Virtual Workshop)](https://cvw.cac.cornell.edu/parallel/efficiency/amdahls-law); G. M. Amdahl, "Validity of the single processor approach to achieving large scale computing capabilities", AFIPS 1967, [doi:10.1145/1465482.1465560](https://doi.org/10.1145/1465482.1465560).
