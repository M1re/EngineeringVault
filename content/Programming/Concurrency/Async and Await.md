---
publish: true
title: Asynchronous Execution
created: 2026-07-11
modified: 2026-12-14T16:20:28.171Z
published: 2026-12-14T16:20:28.171Z
tags:
  - async
  - concurrency
  - task
  - io-bound
summary: "Асинхронный метод запускает медленную I/O-операцию и отпускает поток вместо ожидания: на await он встаёт на паузу и продолжается, когда результат готов."
status: done
order: 6
prereqs:
  - "[[Threads and the Thread Pool]]"
---

> [!summary]
> Асинхронный метод запускает медленную операцию (запрос в базу, HTTP-вызов) и отпускает поток, вместо того чтобы ждать. На `await` метод встаёт на паузу и продолжается, когда результат готов.
> Так сервер обслуживает тысячи запросов на небольшом числе потоков. Это concurrency, а не parallelism: один вызов быстрее не становится, просто поток перестаёт стоять без дела.

## Blocking vs Async

**Зачем нужен `async`, если поток может синхронно дождаться ответа базы?**

Потому что ожидание занимает поток, а поток стоит дорого. Заблокированный поток резервирует стек (по умолчанию 1.5 MB на Windows) и, главное, не может взять другой запрос, а пул добавляет новые потоки постепенно. Запрос в базу идёт ~20 мс, и все 20 мс поток ничего не делает и не может взять другой запрос.

```csharp
// ❌ BAD: поток пула стоит все ~20 мс, пока база ищет заказ
public Order? GetOrder(int id) => _db.Orders.Find(id);

// ✅ GOOD: на время запроса поток возвращается в пул и обслуживает другие запросы
public async Task<Order?> GetOrderAsync(int id, CancellationToken ct)
    => await _db.Orders.FindAsync(new object[] { id }, ct);   // FindAsync возвращает ValueTask<Order?>
```

Под нагрузкой блокирующие вызовы съедают свободные потоки пула, и новые запросы ждут в очереди. Это thread-pool starvation, подробно — в [[Thread Pool Starvation]].

Async расползается по цепочке вызовов: стал асинхронным репозиторий — станут `async` и сервис, и контроллер. Вернуться в середине цепочки к синхронному коду через `.Result` — значит получить starvation на сервере или deadlock в UI-приложении. Почему — в [[Thread Pool Starvation]] и [[SynchronizationContext and ConfigureAwait]].

## I/O-bound vs CPU-bound

**Ускоряет ли `async` CPU-bound код, например расчёт скидки?**

Нет. Всё решает один вопрос: пока операция идёт, работает ли какой-то поток?

- **I/O-bound** (база, HTTP, диск). Работу делает устройство или удалённый сервер. Пока она идёт, у настоящего асинхронного I/O ни один поток не ждёт. ОС сообщает о завершении, и метод продолжается.
- **CPU-bound** (хеширование, генерация PDF, тяжёлый LINQ). Работу делает сам поток. Здесь `async` ничего не меняет.

Частый миф: «`async` запускает метод в другом потоке». Нет: `async` и `await` не создают потоков. Асинхронный метод выполняется синхронно, на вызывающем потоке, до первого `await` незавершённой задачи. В расчёте скидки нет ни одного `await`, и он целиком пройдёт синхронно.

```csharp
// ❌ BAD: async без await. Метод всё равно синхронный, плюс лишняя state machine
public async Task<decimal> CalculateDiscountAsync(Order order)
    => order.Lines.Sum(l => l.Price * l.Quantity * _rates.For(l.ProductId));

// ✅ GOOD: честный синхронный метод
public decimal CalculateDiscount(Order order)
    => order.Lines.Sum(l => l.Price * l.Quantity * _rates.For(l.ProductId));
```

`Task.Run` отдаёт CPU-работу потоку пула. В UI-приложении, например WPF-бэкофисе, это полезно: `await Task.Run(() => _pricing.CalculateDiscount(order))` в обработчике кнопки уносит расчёт с UI-потока, и окно не замерзает. В ASP.NET Core `await Task.Run(...)` внутри запроса бесполезен: код и так работает на потоке пула, а `Task.Run` добавляет лишнее планирование и не спасает от блокировки.

## How await Works

**Что происходит с потоком, когда выполнение доходит до `await`?**

Если задача ещё не готова, поток возвращается вызывающему коду. Метод встаёт на паузу и продолжится позже, возможно, на другом потоке.

Два термина. **Continuation** — остаток метода после `await`, который надо вызвать, когда задача завершится. **State machine** — объект, в который компилятор превращает async-метод: он помнит, на каком `await` метод остановился, и хранит локальные переменные через паузу. Как он устроен — в [[Async State Machine]].

1. Метод выполняется синхронно до первого `await`.
2. Задача уже завершена (`IsCompleted == true`): паузы нет, метод идёт дальше синхронно.
3. Задача не завершена: метод отдаёт задаче свою continuation и возвращает вызывающему `Task`, который ещё не завершён. Поток свободен.
4. **Кто будит метод.** У задачи есть «хозяин» — код, который её создал и обязан её завершить. Для HTTP-запроса это `HttpClient`: ОС сообщает о завершении I/O, и .NET кладёт результат в задачу. Если задачу вернул другой async-метод, её хозяин — этот метод: дойдя до `return`, он завершает свою задачу, и это будит того, кто её ждёт. Так пробуждение идёт по цепочке снизу вверх, от `HttpClient` до контроллера.
5. Метод продолжается и вызывает `GetResult()`: он возвращает результат или пробрасывает исключение задачи.

Завершаясь, задача сама вызывает continuation — никто не опрашивает её в цикле. `SynchronizationContext` — объект, который умеет запустить делегат на «своём» потоке; у UI-потока он через `Post` кладёт continuation в очередь сообщений окна. Где метод продолжится: если при паузе был `SynchronizationContext` (UI), continuation отправляется в него через `Post`, иначе обычно выполняется прямо там, где завершилась операция. Подробно, вместе с `ConfigureAwait(false)`, — в [[SynchronizationContext and ConfigureAwait]].

```mermaid
flowchart TD
    A[Метод идёт синхронно до await] --> B{"GetAwaiter().IsCompleted?"}
    B -->|true| C["GetResult(): дальше синхронно, без паузы"]
    B -->|false| D[Задаче отдана continuation]
    D --> E[Вызывающему — незавершённый Task, поток свободен]
    E --> F[Хозяин завершает задачу, задача запускает continuation]
    F --> G{"Захвачен SynchronizationContext (и нет ConfigureAwait(false))?"}
    G -->|да| H[Post на UI-поток]
    G -->|нет| I[Сразу, обычно на потоке, где завершилась операция]
    H --> J["continuation: метод продолжается за await, GetResult()"]
    I --> J
```

**Пошагово.** Тот же путь — вызов, пауза, ожидание без потока, continuation и результат — в интерактивной схеме. Переключите контекст, `ConfigureAwait(false)`, готовый `Task` или ошибку, и шаги перестроятся.

```viz
scenario: async-await
```

## Task

**Что возвращать из async-метода: `Task`, `ValueTask` или `void`?**

По умолчанию `Task` или `Task<T>` — promise результата: задача хранит состояние операции, а в конце результат или исключение. Задача заканчивается одним из трёх финальных состояний, подробно — в [[Task and TaskScheduler]]:

- `RanToCompletion` — метод дошёл до `return` или до конца тела;
- `Faulted` — из метода вылетело необработанное исключение;
- `Canceled` — операция подтвердила отмену через `OperationCanceledException`.

| Тип | Когда |
|---|---|
| `Task<T>` | по умолчанию |
| `ValueTask<T>` | горячий путь, который обычно завершается синхронно; строгие правила — в [[ValueTask]] |
| `async void` | только обработчики событий |
| `IAsyncEnumerable<T>` | элементы приходят порциями, `await foreach` — в [[Async Streams]] |

Все четыре — допустимые возвращаемые типы async-метода. У `async void` нет `Task`: вызывающий не может его дождаться и не поймает его исключение.

Каждый async-метод принимает `CancellationToken` и передаёт его дальше, в EF Core и `HttpClient`. В ASP.NET Core параметр `CancellationToken` у action и в minimal API привязывается к `HttpContext.RequestAborted`. Как работает отмена — в [[CancellationToken]].

## Composition

**Как выполнить три независимых запроса по 100 мс за ~100 мс, а не за 300?**

Сначала запустить все задачи, потом ждать. `Task.WhenAll` завершается, когда завершились все переданные задачи. Итог — примерно самый долгий запрос, а не сумма. Ждать только через `await`: `Task.WaitAll`, `.Result` и `.Wait()` блокируют поток.

```csharp
// ❌ BAD: три await подряд, ~100 + ~100 + ~100 мс
bool fraudOk = await _fraud.CheckAsync(order, ct);
bool inStock = await _inventory.CheckStockAsync(order, ct);
decimal shipping = await _shipping.QuoteAsync(order, ct);

// ✅ GOOD: все три запроса уже в полёте, ждём самый долгий
Task<bool> fraud = _fraud.CheckAsync(order, ct);
Task<bool> stock = _inventory.CheckStockAsync(order, ct);
Task<decimal> quote = _shipping.QuoteAsync(order, ct);
Task all = Task.WhenAll(fraud, stock, quote);
try { await all; }
catch { _logger.LogError(all.Exception, "Checkout checks failed for {OrderId}", order.Id); throw; }
bool fraudOk = await fraud;   // уже завершена: не блокирует, берёт результат
// аналогично stock и quote
```

Если упали две задачи, `await` бросит только одно из исключений. Все они лежат в `all.Exception` в виде `AggregateException`. Поэтому задачу от `WhenAll` сохраняют в переменную.

`Task.WhenAny` возвращает задачу, результат которой — победившая задача, и завершается вместе с первой готовой задачей. Сам он не бросает, даже если победитель упал, поэтому результат или исключение получают через `await` победившей задачи. Остальные задачи продолжают работать, и отменить их нужно самому, через `CancellationToken`.

Обратная крайность — неограниченный fan-out, то есть запуск сразу всех задач без лимита. Письма 10 000 покупателям через один `WhenAll` — это 10 000 одновременных запросов к почтовому сервису. Ограничь параллелизм: `Parallel.ForEachAsync` (.NET 6+) с `MaxDegreeOfParallelism` или `SemaphoreSlim`. Подробно — в [[Parallel Programming]].

```csharp
var options = new ParallelOptions { MaxDegreeOfParallelism = 10 };   // не больше 10 писем сразу
await Parallel.ForEachAsync(customers, options, async (customer, token) =>
    await _emailSender.SendOrderConfirmationAsync(customer, token));
```

EF Core не поддерживает параллельные операции на одном `DbContext`. Если EF Core это заметит, бросит `InvalidOperationException` («A second operation started on this context...»), если не заметит — undefined behaviour. Два параллельных запроса к базе — это два разных `DbContext`.

## Pitfalls & Trade-offs

1. **Sync over async** — синхронное ожидание через `.Result`, `.Wait()` или `GetAwaiter().GetResult()`. Все три блокируют вызывающий поток, отличается только форма исключения. В UI-приложении и классическом ASP.NET это deadlock, если ожидаемый async-метод продолжается на захваченном контексте (без `ConfigureAwait(false)`): continuation встаёт в очередь UI-потока, а тот заблокирован `.Result`; разбор — в [[SynchronizationContext and ConfigureAwait]]. В ASP.NET Core контекста нет, но каждый такой вызов держит поток пула, пример — в In Production. Исправление — async по всей цепочке, до контроллера.
2. **`async void` вне обработчиков событий.** Исключение из такого метода уходит через `Post` в `SynchronizationContext`, который был текущим при вызове. Если контекста не было, исключение выбрасывается на Thread Pool, и по умолчанию процесс завершается. Исправление — возвращать `Task`; в настоящем обработчике событий `await` оборачивают в `try/catch`.
   ```csharp
   public async void SendConfirmation(Order order) => await _emailSender.SendAsync(order);   // ❌
   ```
3. **Fire-and-forget в запросе.**
   ```csharp
   _ = SendConfirmationAsync(order.Id);   // ❌ внутри читает заказ через scoped _db
   return Ok(order.Id);
   ```
   Ответ уходит клиенту, request scope закрывается, и DI уничтожает scoped `DbContext`. Когда `SendConfirmationAsync` после своего `await` снова обратится к базе, он получит `ObjectDisposedException`. Эту задачу никто не ждёт, поэтому исключение никто не поймает. Runtime сообщит о нём через `TaskScheduler.UnobservedTaskException`, но только когда задачу финализирует GC, то есть поздно. Исправление — `await` или очередь, которую разбирает `BackgroundService` в собственном scope; про scoped-сервисы — [[Dependency Injection]].
4. **Fake async.** `await Task.Run(() => _db.Orders.Find(id))` в ASP.NET Core только меняет один поток пула на другой: синхронный `Find` всё так же блокирует поток. Исправление — настоящий асинхронный `FindAsync`.
5. **Trade-off.** Async покупает throughput: поток не простаивает на I/O. Платишь за это state machine и объектом `Task` в куче, что заметно в горячих циклах. Отлаживать тоже труднее: метод выполняется кусками между `await`, и эти куски могут идти на разных потоках.

## In Production

Распродажа, checkout на ASP.NET Core. Глубоко внутри `OrderService` сидит синхронный платёжный клиент:

```csharp
// ❌ BAD: каждый checkout держит поток пула, пока платёжный шлюз отвечает
public PaymentResult Charge(Payment payment)
{
    HttpResponseMessage response = _http.PostAsync("charges", ToJson(payment)).Result;
    return response.IsSuccessStatusCode ? PaymentResult.Approved : PaymentResult.Declined;
}

// ✅ GOOD: async до самого контроллера, токен запроса передан до HttpClient
public async Task<PaymentResult> ChargeAsync(Payment payment, CancellationToken ct)
{
    using HttpResponseMessage response = await _http.PostAsync("charges", ToJson(payment), ct);
    return response.IsSuccessStatusCode ? PaymentResult.Approved : PaymentResult.Declined;
}
// OrdersController: await _orderService.PlaceOrderAsync(request, HttpContext.RequestAborted);
```

Симптом (цифры условные): при ~20 запросах в секунду (RPS) всё хорошо, а при ~300 RPS p99 растёт с ~100 мс до нескольких секунд. **p99** — время ответа, в которое укладываются 99% запросов. CPU при этом низкий. `dotnet-counters monitor` показывает рост `dotnet.thread_pool.queue.length` и `dotnet.thread_pool.thread.count`; на .NET 8 и ниже — `threadpool-queue-length` и `threadpool-thread-count`. Медленный рост числа потоков при низком CPU — главный признак starvation: пул добавляет потоки с задержкой (с .NET 6 для `.Result` быстрее, но не мгновенно). Почему пул не спасает себя сам — в [[Thread Pool Starvation]].

## Questions

> [!qard]- Блокирует ли `await` поток? Что с ним происходит?
> Нет. Если задача не готова, метод отдаёт ей continuation и возвращает вызывающему незавершённый `Task`. Поток уходит обратно — в пул или на UI-поток.
> Когда операция завершится, задача сама вызовет continuation: через `Post` в захваченный `SynchronizationContext`, если он был, иначе обычно там, где завершилась операция. Если задача уже готова, паузы нет вообще.

> [!qard]- Почему в ASP.NET Core нельзя `.Result`, если deadlock-а там нет?
> В ASP.NET Core нет `SynchronizationContext`, continuation не ждёт заблокированный поток, поэтому deadlock-а нет.
> Но `.Result` держит поток пула всё время ожидания. Под нагрузкой такие потоки кончаются, запросы копятся в очереди, p99 растёт — это starvation.
> В UI-приложении тот же `.Result` ещё и вешает приложение навсегда, если ожидаемый async-метод продолжается на захваченном контексте (без `ConfigureAwait(false)`): continuation встаёт в очередь UI-потока, а тот заблокирован `.Result` — см. [[SynchronizationContext and ConfigureAwait]].

> [!qard]- Метод пересчитывает цены в цикле. Поможет ли `async`? Когда нужен `Task.Run`?
> Нет. Метод без `await` выполняется синхронно на вызывающем потоке, `async` добавит только state machine.
> `Task.Run` переносит CPU-работу на поток пула: в UI-приложении это спасает UI-поток от зависания. В ASP.NET Core `await Task.Run(...)` в запросе ничего не даёт, код уже на потоке пула.

> [!qard]- Почему `async void` опасен и где он допустим?
> Вызывающий получает `void`, а не `Task`: ждать нечего, и `try/catch` вокруг вызова ошибку не увидит.
> Исключение уходит в `SynchronizationContext`, а без него выбрасывается на Thread Pool, и процесс падает.
> Допустим только в обработчиках событий: тип делегата события требует `void`, другого выбора нет, поэтому обработчик сам оборачивает `await` в `try/catch`.

> [!qard]- Две задачи в `Task.WhenAll` упали. Какое исключение увидит `await`, и как получить все?
> `await` пробросит одно из исключений. `WhenAll` не прерывается на первой ошибке: он ждёт все задачи.
> Все исключения лежат в `Exception` его задачи как `AggregateException`. Поэтому задачу от `WhenAll` держат в переменной и в `catch` читают `all.Exception.InnerExceptions`.

> [!qard]- Можно ли запустить два запроса EF Core параллельно через `WhenAll`?
> Не на одном `DbContext`: он не поддерживает параллельные операции. EF Core бросит `InvalidOperationException`, а если не заметит — поведение не определено.
> Каждой параллельной операции нужен свой `DbContext`. Если таких операций много, fan-out ещё и ограничивают через `Parallel.ForEachAsync`.

## Related

- [[Async State Machine]] — что генерирует компилятор: `MoveNext`, поле `state`, builders, awaiter pattern.
- [[Task and TaskScheduler]] — `Task` как promise, его состояния, `TaskCompletionSource`, `Task.Run` и schedulers.
- [[ValueTask]] — результат без аллокации для обычно синхронных методов и правила использования.
- [[CancellationToken]] — кооперативная отмена: источники, связанные токены, таймауты.
- [[SynchronizationContext and ConfigureAwait]] — где продолжается метод, `ConfigureAwait(false)`, `ExecutionContext` и `AsyncLocal`.
- [[Async Streams]] — `IAsyncEnumerable<T>` и `await foreach`.
- [[Thread Pool Starvation]] — sync over async под нагрузкой: симптомы, диагностика, рост пула.
- [[Parallel Programming]] — `Parallel.ForEachAsync` и ограничение параллелизма.
- [[Dependency Injection]] — scoped `DbContext` и почему fire-and-forget теряет его.
- [[Multithreading]] — async это concurrency, а не parallelism.
- [[Threads and the Thread Pool]] — где на самом деле выполняются continuations.
- [[Locks and Synchronization]] — `await` внутри `lock` и `SemaphoreSlim` как асинхронный lock.
- [[Deadlocks]] — общая картина взаимных блокировок.

## References

- [Consuming the Task-based Asynchronous Pattern (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/consuming-the-task-based-asynchronous-pattern). Где продолжается метод, исключения `WhenAll`, `WhenAny`.
- [Task-based Asynchronous Pattern (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/task-based-asynchronous-pattern-tap). Модель TAP.
- [Task asynchronous programming model (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/task-asynchronous-programming-model). `async` не создаёт потоков, continuation, возврат задачи при паузе.
- [Asynchronous programming scenarios (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios). I/O-bound против CPU-bound, `Task.Run` в UI, `WhenAll`, аллокация `Task`.
- [Task exception handling (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/task-exception-handling). `.Result` против `GetAwaiter().GetResult()`, unobserved exceptions.
- [await operator (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/await) и [C# standard: await expressions](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions). Порядок `GetAwaiter` → `IsCompleted` → `OnCompleted` → `GetResult`.
- [Async return types (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types). `Task`, `ValueTask`, `async void`, async streams, `Result` блокирует.
- [TaskStatus API](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskstatus). Финальные состояния задачи.
- [Async/Await FAQ (.NET blog)](https://devblogs.microsoft.com/pfxteam/asyncawait-faq/). Синхронный старт метода, исключения `async void`.
- [How Async/Await Really Works in C# (.NET blog)](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/). Синхронное выполнение до первой паузы, `GetResult()` и исключения.
- [ConfigureAwait FAQ (.NET blog)](https://devblogs.microsoft.com/dotnet/configureawait-faq/). Захват `SynchronizationContext`, где выполняется continuation.
- [Using async for file access (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/using-async-for-file-access) и [I/O completion ports (Win32)](https://learn.microsoft.com/en-us/windows/win32/fileio/i-o-completion-ports). Асинхронный I/O без ожидающего потока.
- [Runtime configuration: threading (.NET)](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/threading). Размер стека потока, реакция пула на блокировку.
- [ASP.NET Core best practices](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices). Блокирующие вызовы, `Task.Run`, fire-and-forget и scoped-сервисы.
- [Model binding (ASP.NET Core)](https://learn.microsoft.com/en-us/aspnet/core/mvc/models/model-binding) и [Minimal API parameter binding](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/parameter-binding). Привязка `CancellationToken` к `RequestAborted`.
- [DbContext configuration (EF Core)](https://learn.microsoft.com/en-us/ef/core/dbcontext-configuration/) и [DbSet.FindAsync](https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.dbset-1.findasync). Параллельные операции на одном `DbContext`, `FindAsync` возвращает `ValueTask`.
- [Task.WhenAll](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall) и [Task.WhenAny](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenany). Семантика комбинаторов.
- [Parallel.ForEachAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.parallel.foreachasync) и [ParallelOptions.MaxDegreeOfParallelism](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.paralleloptions.maxdegreeofparallelism). Ограниченный fan-out.
- [Debug ThreadPool starvation (.NET)](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-threadpool-starvation) и [The managed thread pool](https://learn.microsoft.com/en-us/dotnet/standard/threading/the-managed-thread-pool). Симптомы starvation и рост пула.
- [dotnet-counters](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters) и [Well-known EventCounters](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/available-counters). Счётчики Thread Pool.
