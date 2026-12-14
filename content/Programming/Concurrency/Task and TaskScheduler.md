---
publish: true
title: Task and TaskScheduler
created: 2026-12-10
modified: 2026-12-14T16:30:47.630Z
published: 2026-12-14T16:30:47.630Z
tags:
  - task
  - async
  - concurrency
  - thread-pool
summary: "Task — promise результата, а не поток: его завершает scheduler или владелец через TaskCompletionSource. Task.Run — `StartNew` с безопасными аргументами (`Default`, `DenyChildAttach`, unwrap), а StartNew с async-лямбдой и TaskScheduler.Current — частые баги."
status: done
order: 8
prereqs:
  - "[[Async and Await|Asynchronous Execution]]"
  - "[[Threads and the Thread Pool]]"
---

> [!summary]
> `Task` — promise-объект: он один раз завершится значением, исключением или отменой. Код задачи запускает `TaskScheduler` на потоке, а задачу без кода завершает её владелец, например `TaskCompletionSource`.
> Это важно на практике: `Task.Factory.StartNew` с async-лямбдой оставляет ошибки во внутренней задаче, которую никто не ждёт, а неявный `TaskScheduler.Current` уводит работу на UI-поток.

## Task as a Promise

**Что такое `Task` — это поток?**

Нет. `Task<T>` — promise результата. Это объект, который завершится один раз: значением, исключением или отменой. Кто выполняет код и есть ли код вообще, в `Task` не записано. Чем поток отличается от задачи — в [[Multithreading]].

Задачи бывают двух видов:

- **delegate task** — обёртка над кодом, который scheduler запускает на потоке: `Task.Run(() => _fraudScorer.Score(order))`;
- **promise task** — своего кода нет, задачу завершает её владелец: async-метод, асинхронный I/O или `TaskCompletionSource`.

Запрос EF Core или вызов `HttpClient` — promise task.

Задача заканчивается одним из трёх финальных состояний:

- `RanToCompletion` — метод дошёл до `return` или до конца тела;
- `Faulted` — из метода вылетело необработанное исключение;
- `Canceled` — необработанным исключением было `OperationCanceledException` или наследник (для async-метода; у `Task.Run` — только если токен исключения совпадает с переданным в `Task.Run`, иначе `Faulted`).

Финальное состояние больше не меняется, и задача навсегда хранит результат. Поэтому `Task` можно ждать сколько угодно раз, в отличие от [[ValueTask]].

До финала задача проходит промежуточные статусы. `Created` — cold-задача из `new Task`, её ещё не запланировали. `WaitingToRun` — задача стоит в очереди scheduler'а, `Running` — выполняется. Задача от `TaskCompletionSource` начинает с `WaitingForActivation`:

```mermaid
stateDiagram-v2
    [*] --> Created: new Task (cold)
    Created --> WaitingToRun: Start()
    [*] --> WaitingToRun: Task.Run
    WaitingToRun --> Running
    Running --> RanToCompletion
    Running --> Faulted
    Running --> Canceled
    [*] --> WaitingForActivation: promise task (TCS)
    WaitingForActivation --> RanToCompletion: SetResult
    WaitingForActivation --> Faulted: SetException
    WaitingForActivation --> Canceled: SetCanceled
```

`IsCompleted` равен `true` во всех трёх финальных состояниях. `IsCompletedSuccessfully` (.NET Core 2.0+) — только в `RanToCompletion`.

У `Faulted`-задачи свойство `Exception` хранит `AggregateException`. `.Result` и `.Wait()` бросают `AggregateException`, даже если исключение одно. `await` бросает первое внутреннее исключение. Что это значит для `WhenAll` — в [[Async and Await|Asynchronous Execution]].

## Creating Tasks

**Какими способами можно получить `Task`?**

1. **Async-метод.** Задачу создаёт и завершает код, который генерирует компилятор, подробно — в [[Async State Machine]].
2. **`Task.Run`** ставит delegate task в thread pool. Это способ для CPU-работы.
3. **Готовый результат:** `Task.CompletedTask`, `Task.FromResult`, `Task.FromException`, `Task.FromCanceled`. `Task.FromResult` есть с .NET Framework 4.5, остальные три — с 4.6. Такая задача уже завершена: ни потока, ни state machine.
4. **`TaskCompletionSource<T>`** — задача, которую завершаешь вручную (следующий раздел).
5. **`new Task(...)` + `Start()`** — cold task в статусе `Created`. В прикладном коде почти не встречается: TAP-метод обязан вернуть уже запущенную задачу.

Готовую задачу отдают на cache hit или в синхронной реализации интерфейса:

```csharp
public Task<decimal> GetExchangeRateAsync(string currency, CancellationToken ct)
{
    if (_rates.TryGetValue(currency, out decimal rate))
        return Task.FromResult(rate); // cache hit: задача уже RanToCompletion, поток не нужен

    return LoadRateAsync(currency, ct); // промах: настоящий I/O
}
```

## TaskCompletionSource

**Как превратить callback-API старого платёжного SDK в `Task`, чтобы его можно было `await`?**

`TaskCompletionSource<T>` (TCS) — сторона producer-а у promise task. Вызывающему отдают `tcs.Task`. Владелец TCS позже вызывает `SetResult`, `SetException` или `SetCanceled`. Изменить состояние задачи может только тот, у кого есть TCS.

Поток при этом никто не держит. SDK вызывает callback, callback завершает задачу, и запускается continuation того, кто ждал.

Callback и отмена могут прийти одновременно. Все методы TCS потокобезопасны. `TrySetResult` на уже завершённой задаче возвращает `false`, а `SetResult` бросает `InvalidOperationException`. Поэтому в гонке используют `Try*`.

По умолчанию continuation-ы ожидающих могут выполниться синхронно, прямо внутри вызова `SetResult`, на потоке, который его вызвал. Для SDK это значит: его callback-поток выполняет чужой код заказа. Если SDK держит при этом свой lock, continuation работает под этим lock'ом — отсюда deadlock или неожиданный reentrancy. Флаг `TaskCreationOptions.RunContinuationsAsynchronously` (.NET Framework 4.6+) заставляет continuation-ы выполняться асинхронно.

Обёртка над callback-API, в комментариях — какой поток что делает:

```csharp
public async Task<PaymentResult> ChargeAsync(Payment payment, CancellationToken ct)
{
    var tcs = new TaskCompletionSource<PaymentResult>(
        TaskCreationOptions.RunContinuationsAsynchronously);

    // Отмена гоняется с callback'ом: побеждает первый Try*.
    using var registration = ct.Register(() => tcs.TrySetCanceled(ct));

    _sdk.Charge(payment,
        onSuccess: result => tcs.TrySetResult(result),  // поток SDK завершает задачу...
        onError: error => tcs.TrySetException(error));  // ...но continuation не выполняет

    return await tcs.Task; // пока SDK работает, ни один поток здесь не ждёт
}
```

`TrySetCanceled(ct)` сохраняет токен в отменённой задаче. Для операций без результата есть non-generic `TaskCompletionSource` (.NET 5+).

## TaskScheduler

**Кто решает, на каком потоке выполнится `Task.Run` — и можно ли это поменять?**

`TaskScheduler` — объект, который берёт delegate task и запускает её код на потоке. Promise task scheduler не нужен: её завершает владелец.

`TaskScheduler.Default` отдаёт задачи в thread pool. Как пул раскладывает их по очередям — в [[Threads and the Thread Pool]].

`TaskScheduler.Current` — scheduler задачи, которая выполняется сейчас. Вне задачи это `Default`. Отсюда ловушка: внутри задачи, запущенной на UI-scheduler, `Current` — это UI-scheduler. Внутри делегата `Task.Run` `Current` всегда `Default`.

`TaskScheduler.FromCurrentSynchronizationContext()` создаёт scheduler, который выполняет каждую задачу через `Post` текущего `SynchronizationContext`. В WPF и WinForms это значит — на UI-потоке.

`await` тоже смотрит на scheduler. Он сначала захватывает `SynchronizationContext`, а если его нет — нестандартный `TaskScheduler.Current`. Подробно — в [[SynchronizationContext and ConfigureAwait]].

Свой scheduler пишут редко. Готовый `ConcurrentExclusiveSchedulerPair` даёт два связанных scheduler'а. `ConcurrentScheduler` выполняет задачи параллельно с лимитом `maxConcurrencyLevel`. `ExclusiveScheduler` выполняет задачу, только когда остальные задачи пары не работают. Для async-кода проще [[Locks and Synchronization|SemaphoreSlim]] или [[Channels]].

## Task.Run vs Task.Factory.StartNew

**Чем `Task.Run` отличается от `Task.Factory.StartNew`, и почему `StartNew(async () => …)` — баг?**

`StartNew` появился в .NET Framework 4.0. `Task.Run` пришёл в 4.5 как короткий вариант с безопасными настройками. `Task.Run(action)` — ровно такой вызов `StartNew`:

```csharp
Task.Run(() => _fraudScorer.Score(order));
// ровно то же самое:
Task.Factory.StartNew(() => _fraudScorer.Score(order), CancellationToken.None,
    TaskCreationOptions.DenyChildAttach, TaskScheduler.Default);
```

Сверх этого у `Task.Run` есть перегрузки для `Func<Task>` и `Func<Task<T>>`. Они возвращают proxy-задачу, то есть делают unwrap внутренней задачи.

**Scheduler.** `StartNew` без аргумента scheduler берёт `TaskScheduler.Current`. Вызови его из задачи на UI-scheduler, и «фоновая» работа выполнится на UI-потоке.

**Async-лямбда.** `StartNew(async () => …)` возвращает `Task<Task>`. Лямбда выполняется синхронно до первого `await`, который реально ждёт. На этом месте делегат закончился, и `StartNew` завершает внешнюю задачу. Результат и исключения лямбды живут только во внутренней задаче. Их отдают `Unwrap()` или `Task.Run`:

```csharp
// ❌ BAD: тип — Task<Task>, внешняя задача завершилась на первом await лямбды
Task<Task> started = Task.Factory.StartNew(async () => await _gateway.CaptureAsync(paymentId));
await started; // дождались только старта; ошибка CaptureAsync осталась во внутренней задаче

// ✅ GOOD: Task.Run делает unwrap внутренней задачи, await видит её ошибку
await Task.Run(() => _gateway.CaptureAsync(paymentId));
```

**Child tasks.** Задачи с `AttachedToParent` к `Task.Run` не присоединяются, а к `StartNew` присоединяются.

`StartNew` оправдан, когда нужен свой scheduler или `TaskCreationOptions.LongRunning`. `LongRunning` — подсказка scheduler'у, что задаче может понадобиться отдельный поток. Стандартный scheduler сейчас создаёт для неё отдельный поток. Пример — в [[Threads and the Thread Pool]].

С async-лямбдой `LongRunning` бессмысленен. По гайду David Fowler по async в ASP.NET Core, выделенный поток уничтожается после первого `await`. Он обслуживает только код до этого `await`.

| | `Task.Run` | `Task.Factory.StartNew` |
|---|---|---|
| Scheduler | всегда `Default` | `Current`, если не передан |
| Async-лямбда | делает unwrap до `Task` | `Task<Task>` |
| Child tasks с `AttachedToParent` | не присоединяются | присоединяются |
| Свой scheduler, `LongRunning` | нет | да |

`await Task.Run(...)` внутри запроса ASP.NET Core ничего не даёт, см. [[Async and Await|Asynchronous Execution]].

## Pitfalls & Trade-offs

1. **`StartNew` в чужой библиотеке на UI-scheduler.** WPF-бэкофис продолжает работу через `ContinueWith(..., TaskScheduler.FromCurrentSynchronizationContext())`. В continuation вызывается библиотека, которая делает `Task.Factory.StartNew(GenerateInvoicePdf)`. PDF рендерится на UI-потоке, окно висит секунды. Исправление — `Task.Run` или явный `TaskScheduler.Default`.
2. **TCS без `RunContinuationsAsynchronously`.** Код после `await ChargeAsync` сохраняет заказ и вызывает `_sdk.GetReceipt`. Всё это идёт на callback-потоке SDK под его lock'ом. Если lock — `Monitor`, поток войдёт повторно (lock реентерабелен): reentrancy застанет SDK в промежуточном состоянии. Если `GetReceipt` ждёт другой поток SDK, которому нужен тот же lock, — deadlock. Выигрыш флага: поток SDK сразу свободен. Цена: лишний переход через очередь пула — continuation стартует, когда до него дойдёт свободный поток (при starvation — с задержкой).
3. **TCS, который никто не завершит.** SDK потерял callback, таймаута нет — `await` висит вечно, а запрос держит соединение и память. Поток не заблокирован, поэтому счётчики потоков ничего не покажут. `WaitAsync(TimeSpan)` (.NET 6+) возвращает новую задачу, которая падает с `TimeoutException`; сама TCS-задача остаётся незавершённой, поэтому надёжнее отменять через `CancellationToken` + `TrySetCanceled`, как в примере выше.
4. **`ContinueWith` вместо `await`.** Без аргументов он берёт `TaskScheduler.Current` и запускает continuation при любом финале, даже при `Faulted`. Ошибка предыдущей задачи видна только в `t.Exception`. Выигрыш — тонкие опции вроде `OnlyOnFaulted` и `ExecuteSynchronously`. Цена — читаемость, поэтому в прикладном коде пишут `await`.
5. **`Task.Run` внутри библиотеки.** `CalculateTaxAsync` оборачивает синхронный расчёт в `Task.Run`. Вызывающий не знает, что работа CPU-bound, а сервер тратит лишний поток пула на каждый запрос. Пусть решает вызывающий код (тот же «fake async» из [[Async and Await|Asynchronous Execution]]).

## In Production

Сервис заказов обрабатывает webhooks платёжного провайдера. Обработчик запускают при старте так:

```csharp
// ❌ BAD: Task<Task> + LongRunning; выделенный поток живёт до первого await
_ = Task.Factory.StartNew(async () =>
{
    while (!ct.IsCancellationRequested)
    {
        var batch = await _queue.ReadBatchAsync(ct);
        await _handler.ProcessAsync(batch, ct); // DB timeout → внутренняя задача Faulted
    }
}, TaskCreationOptions.LongRunning);
```

Внешняя задача завершилась ещё на первом `await`, её выбросили через `_`. Однажды `ProcessAsync` падает по таймауту БД. Внутреннюю задачу никто не ждёт, а с .NET Framework 4.5 и в .NET Core unobserved исключения не перебрасываются. Процесс жив. Симптом: health check зелёный, но webhooks не обрабатываются. Статусы оплат копятся часами.

Исправление — `BackgroundService`. Его `ExecuteAsync` возвращает задачу, которая живёт столько же, сколько сервис:

```csharp
// ✅ GOOD: цикл в ExecuteAsync, ошибка одного батча логируется и не убивает цикл
public sealed class PaymentWebhookProcessor(
    IWebhookQueue queue,
    IPaymentWebhookHandler handler,
    ILogger<PaymentWebhookProcessor> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var batch = await queue.ReadBatchAsync(stoppingToken);
                await handler.ProcessAsync(batch, stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(ex, "Webhook batch failed");
                await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken);
            }
        }
    }
}
```

Если исключение всё же вылетит из `ExecuteAsync`, с .NET 6 хост его залогирует и по умолчанию остановится (`BackgroundServiceExceptionBehavior.StopHost`). Падение станет видно, а не тихим.

## Questions

> [!qard]- Что такое `Task`, и чем delegate task отличается от promise task?
> `Task` — promise результата, а не поток: он один раз завершается в `RanToCompletion`, `Faulted` или `Canceled` и больше не меняется.
> Delegate task несёт код, его запускает `TaskScheduler` на потоке (`Task.Run`). Promise task кода не несёт, его завершает владелец: async-метод, I/O, `TaskCompletionSource`.
> В бэкенде почти все задачи — promise tasks, поэтому тысячи ожидающих запросов не требуют тысяч потоков.

> [!qard]- Чем `Task.Run` отличается от `Task.Factory.StartNew`? Что вернёт `StartNew(async () => …)`?
> `Task.Run` — это `StartNew` с `TaskScheduler.Default`, `DenyChildAttach` и развёрткой async-лямбды.
> `StartNew` без scheduler берёт `TaskScheduler.Current`, а с async-лямбдой возвращает `Task<Task>`: внешняя задача завершается на первом `await`, ошибки остаются во внутренней.
> `StartNew` нужен для своего scheduler или `LongRunning`; во всех остальных случаях — `Task.Run`.

> [!qard]- Зачем нужен `TaskCompletionSource`, и что делает `RunContinuationsAsynchronously`?
> TCS превращает callback или событие в `Task`: отдаёшь `tcs.Task`, а позже вызываешь `TrySetResult` / `TrySetException` / `TrySetCanceled`.
> Без флага continuation-ы ожидающих могут выполниться синхронно внутри `SetResult`, на потоке, который его вызвал, даже под его lock'ом.
> С флагом `SetResult` только ставит continuation в очередь: в thread pool, а если `await` захватил `SynchronizationContext` — через его `Post`. Поток producer-а сразу свободен.

> [!qard]- `TaskScheduler.Default` vs `TaskScheduler.Current` — где это бьёт?
> `Default` — thread pool. `Current` — scheduler задачи, которая выполняется сейчас, или `Default` вне задачи.
> API, которые молча берут `Current` (`StartNew`, `ContinueWith` без аргумента), внутри задачи на UI-scheduler планируют работу на UI-поток.
> Поэтому в библиотеках scheduler передают явно или используют `Task.Run`.

> [!qard]- Имеет ли смысл `TaskCreationOptions.LongRunning` с async-лямбдой?
> Нет. `LongRunning` — подсказка выделить отдельный поток, и стандартный scheduler его создаёт.
> Но async-лямбда отпускает этот поток на первом `await`, после чего он уничтожается: поток обслужил только синхронное начало.
> К тому же `StartNew` вернёт `Task<Task>`. Для долгого async-цикла берут `BackgroundService` или `Task.Run` и хранят полученную задачу.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Async and Await|Asynchronous Execution]] — как `await` приостанавливает метод, `WhenAll` / `WhenAny`.
- [[Threads and the Thread Pool]] — очереди пула, work-stealing, пример с `LongRunning`.
- [[Multithreading]] — `Thread` vs `Task`, когда нужен свой поток.
- [[Async State Machine]] — код, который компилятор генерирует для async-метода.
- [[ValueTask]] — результат без аллокации `Task`.
- [[SynchronizationContext and ConfigureAwait]] — где выполняется continuation после `await`.
- [[Thread Pool Starvation]] — `.Result` / `.Wait()` и блокировка потоков пула.
- [[Exceptions]] — `UnobservedTaskException` и unobserved ошибки задач.
- [[Lambdas and Closures]] — захват переменной цикла в `Task.Run`.

## References

- [Task-based Asynchronous Pattern (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/task-based-asynchronous-pattern-tap). Cold и hot задачи, что может делать TAP-метод.
- [TaskStatus (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskstatus). Все статусы задачи.
- [The meaning of TaskStatus (.NET Blog, Stephen Toub)](https://devblogs.microsoft.com/pfxteam/the-meaning-of-taskstatus/). `WaitingForActivation`, финальные состояния.
- [Exception handling in the TPL (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/exception-handling-task-parallel-library). `AggregateException`, `await` vs `Wait`.
- [TaskCompletionSource\<TResult> (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskcompletionsource-1). Producer side, потокобезопасность.
- [New Task APIs in .NET 4.6 (.NET Blog)](https://devblogs.microsoft.com/dotnet/new-task-apis-in-net-4-6/). `RunContinuationsAsynchronously`, `FromException`, `CompletedTask`.
- [Async coordination primitives (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/async-coordination-primitives). Синхронные continuation-ы TCS под lock.
- [TaskScheduler.Current (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskscheduler.current). `Current` вне задачи — `Default`.
- [ConfigureAwait FAQ (.NET Blog)](https://devblogs.microsoft.com/dotnet/configureawait-faq/). Что захватывает `await`.
- [Task.Run vs Task.Factory.StartNew (.NET Blog, Stephen Toub)](https://devblogs.microsoft.com/pfxteam/task-run-vs-task-factory-startnew/). Эквивалентный вызов `StartNew`, `Task<Task>`.
- [Potential pitfalls to avoid when passing around async lambdas (.NET Blog)](https://devblogs.microsoft.com/pfxteam/potential-pitfalls-to-avoid-when-passing-around-async-lambdas/). Когда завершается внешняя задача `StartNew`.
- [TaskFactory.StartNew (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskfactory.startnew). Scheduler по умолчанию, child tasks.
- [TaskCreationOptions (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskcreationoptions). `LongRunning`, `DenyChildAttach`, `RunContinuationsAsynchronously`.
- [ASP.NET Core async guidance (David Fowler, GitHub)](https://github.com/davidfowl/AspNetCoreDiagnosticScenarios/blob/master/AsyncGuidance.md). `LongRunning` с async-кодом.
- [Unhandled exceptions from BackgroundService (.NET 6 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/6.0/hosting-exception-handling). Хост останавливается по умолчанию.
