---
publish: true
title: Task and TaskScheduler
created: 2026-12-10
modified: 2026-12-19T11:27:16.119Z
published: 2026-12-19T11:27:16.119Z
tags:
  - task
  - async
  - concurrency
  - thread-pool
summary: "Task — объект, в котором позже появится результат операции, а не поток: пока идёт I/O, он не держит ни одного потока. Исключение задача хранит у себя, поэтому у задачи, которую никто не ждёт, ошибка теряется."
format: focused
status: in-progress
order: 8
---

> [!summary]
> `Task` — объект, в котором позже появится результат операции, а не поток: пока идёт I/O, задача не держит ни одного потока. Код задач запускает `TaskScheduler`, по умолчанию это thread pool. Исключение задача хранит у себя, поэтому у задачи, которую никто не ждёт, ошибка теряется.

## Task as a Promise

`Task` — не поток, а объект, в котором позже появится результат операции. Вызов `httpClient.GetStringAsync(url)` возвращает `Task<string>` сразу, ещё до того, как сервер ответил. Запрос ушёл в сеть, и ждёт его ОС, а не поток .NET. Когда ответ приходит, задача получает строку и запускает код, который ждал её через `await`.

Такой объект называют promise: он обещает результат, который появится позже. Поток нужен только тогда, когда выполняется код, а на время ожидания ответа ни один поток не занят. Поэтому 1000 одновременных HTTP-запросов не требуют 1000 потоков.

Каждая задача в конце попадает в одно из трёх конечных состояний:

- **`RanToCompletion`** — результат готов.
- **`Faulted`** — внутри лежит исключение.
- **`Canceled`** — операцию отменили.

`IsCompleted` возвращает `true` для любого из трёх, в том числе для `Faulted`. Так что `IsCompleted` не значит «всё прошло хорошо»: успех проверяют через `IsCompletedSuccessfully`.

Задачи из async-методов и `Task.Run` уже запущены, когда вы их получили. А вот `new Task(...)` без токена отмены создаёт задачу, которую никто не запускал. Пока не вызван `Start()`, она не дойдёт ни до одного из трёх состояний, и `await` на ней повиснет навсегда.

## Task.Run

`Task.Run` отдаёт синхронный код потоку из thread pool и возвращает `Task`, который завершится вместе с этим кодом. Типичный случай — UI-приложение: ресайз картинки занимает 300 ms процессора, и если делать его в обработчике кнопки, окно замирает.

```csharp
private async void OnResizeClick(object sender, RoutedEventArgs e)
{
    // 300 ms чистого CPU уходят на поток pool, UI-поток свободен
    var resized = await Task.Run(() => ResizeImage(_bytes));
    Preview.Source = ToBitmap(resized);
}
```

`Task.Run` помогает только там, где поток реально считает. Такую работу называют CPU-bound, а работу, где поток лишь ждёт сеть или диск, — I/O-bound:

| | CPU-bound | I/O-bound |
|---|---|---|
| Пример | ресайз картинки, хеш пароля | HTTP-запрос, SQL, чтение файла |
| Кто занят во время работы | поток считает | никто, ждёт ОС |
| Как писать | `Task.Run`, если нужно освободить текущий поток | async API: `GetStringAsync`, `ToListAsync` |
| Что даёт обёртка в `Task.Run` | вызывающий поток свободен | синхронный I/O в `Task.Run`: поток pool блокируется на всё ожидание |

В ASP.NET Core выгоды нет и для CPU-работы. Каждый запрос там уже выполняется на потоке thread pool, поэтому `await Task.Run(...)` в контроллере просто перекладывает работу с одного потока pool на другой. Получается лишний переход с потока на поток и никакого выигрыша.

## TaskScheduler

Код задачи запускает не сама задача: её ставят в очередь, а потоки эту очередь разбирают. Когда вы пишете `Task.Run(() => HashPassword(password))`, делегат попадает в очередь thread pool, и его выполняет первый свободный поток pool.

Решает, в какую очередь и на какие потоки попадёт делегат, `TaskScheduler`. Почти весь код видит только `TaskScheduler.Default`, то есть thread pool. Есть ещё `TaskScheduler.Current` — scheduler задачи, которая выполняется прямо сейчас; вне задачи это тот же `Default`.

Свой scheduler нужен, когда тяжёлую работу надо ограничить. Генерация PDF-отчёта съедает много памяти, и одновременно их должно идти не больше двух. Писать наследника `TaskScheduler` для этого не нужно. В .NET уже есть `ConcurrentExclusiveSchedulerPair`. Его `ConcurrentScheduler` выполняет не больше N задач одновременно поверх thread pool, а остальные держит в своей очереди.

`Task.Run` scheduler не принимает, поэтому задачи запускают через `Task.Factory.StartNew`:

```csharp
var pair = new ConcurrentExclusiveSchedulerPair(TaskScheduler.Default, maxConcurrencyLevel: 2);
var reports = orders.Select(o => Task.Factory.StartNew(
    () => RenderPdf(o), CancellationToken.None,
    TaskCreationOptions.None, pair.ConcurrentScheduler));
await Task.WhenAll(reports);
```

```mermaid
flowchart LR
    Q["10 задач RenderPdf"] --> S["ConcurrentScheduler, лимит 2"]
    S --> T1["поток pool: отчёт 1"]
    S --> T2["поток pool: отчёт 2"]
    S -.-> W["отчёты 3-10 ждут"]
```

Лимит считает только код, который выполняется прямо сейчас. Async lambda на таком scheduler после `await` вернётся на него же, но пока она ждёт I/O, место в лимите свободно. Два слота легко пропустят сотню HTTP-запросов, которые одновременно ждут ответа. Поэтому свой scheduler ограничивает CPU-работу, а для числа одновременных async-операций берут `SemaphoreSlim` с `WaitAsync` или `Parallel.ForEachAsync`.

### Task.Factory.StartNew

`Task.Run` — короткая форма `Task.Factory.StartNew` с безопасными настройками. Если звать `StartNew` напрямую, есть две ловушки:

- **Async lambda.** `StartNew(async () => ...)` возвращает `Task<Task>`. Внешняя задача завершается на первом `await`, который реально ждёт, поэтому `await` на ней не ждёт конца работы. `Task.Run` сам делает unwrap такой задачи, а у `StartNew` нужен `.Unwrap()`.
- **Scheduler.** Без явного аргумента `StartNew` берёт `TaskScheduler.Current`. Если вызвать его внутри задачи на своём ограниченном scheduler, работа уйдёт туда, а не в thread pool. `Task.Run` всегда берёт `TaskScheduler.Default`.

`StartNew` нужен, когда нужны именно его параметры: свой scheduler или `TaskCreationOptions.LongRunning`. Для `LongRunning` default scheduler создаёт отдельный поток, поэтому бесконечный синхронный цикл не занимает навсегда поток pool.

## Task.WhenAll

Независимые операции можно ждать одновременно, и тогда общее время равно самой долгой из них, а не сумме. Страница заказа собирает профиль за 300 ms, последние заказы за 200 ms и рекомендации за 400 ms:

```csharp
var profileTask = _users.GetProfileAsync(id);
var ordersTask = _orders.GetRecentAsync(id);
var recsTask = _recs.GetForUserAsync(id);

await Task.WhenAll(profileTask, ordersTask, recsTask);
var page = new OrderPage(await profileTask, await ordersTask, await recsTask);
```

Задача стартует в момент вызова метода, а не на `await`. Здесь все три запроса уходят сразу, и `WhenAll` просто ждёт последний. Если же написать `await` на каждом вызове по очереди, следующий запрос уйдёт только после ответа на предыдущий:

```text
операция       длится    по очереди     WhenAll
профиль        300 ms    0-300 ms       0-300 ms
заказы         200 ms    300-500 ms     0-200 ms
рекомендации   400 ms    500-900 ms     0-400 ms
страница                 900 ms         400 ms
```

После `WhenAll` повторный `await` на каждой задаче ничего не ждёт: они уже завершены, и он просто отдаёт результат.

С ошибками `WhenAll` ведёт себя так. Он всегда дожидается всех задач, даже если одна упала в самом начале. Если упали несколько, все ошибки лежат в свойстве `Exception` задачи, которую вернул `WhenAll`, а `await` бросает только первую. Чтобы в логах были все ошибки, логируют это свойство:

```csharp
var all = Task.WhenAll(profileTask, ordersTask, recsTask);
try { await all; }
catch
{
    _log.LogError(all.Exception, "Order page failed"); // внутри все ошибки
    throw;
}
```

Обратная сторона — `WhenAll` не ограничивает число одновременных операций. `WhenAll` по 10 000 id отправит 10 000 запросов разом и завалит соседний сервис. Для такого есть `Parallel.ForEachAsync`: он выполняет async lambda для каждого элемента, но не больше `MaxDegreeOfParallelism` одновременно.

## Task.WhenAny

`WhenAny` завершается, как только завершилась первая из задач, а остальные продолжают работать. Чаще всего так делают таймаут: вызов платёжного провайдера соревнуется с `Task.Delay` на 2 секунды.

```csharp
var charge = _payments.ChargeAsync(order);
var winner = await Task.WhenAny(charge, Task.Delay(TimeSpan.FromSeconds(2)));
if (winner != charge)
    throw new TimeoutException("Payment provider is slow");

var receipt = await charge; // ошибка charge вылетит здесь
```

`WhenAny` возвращает `Task<Task>`: результат — сама задача-победитель. `await Task.WhenAny(...)` никогда не бросает исключение, даже если победитель упал. Поэтому победителя нужно ещё раз await-ить, иначе его ошибка пройдёт незамеченной.

Главная ловушка — проигравшие задачи никто не останавливает. Через 2 секунды код бросил `TimeoutException`, а `ChargeAsync` продолжает работать и может успешно списать деньги. Клиент видит ошибку, а платёж прошёл. Чтобы операция реально прекратилась, ей передают `CancellationToken` и отменяют его по таймауту.

В .NET 6 появился `charge.WaitAsync(TimeSpan.FromSeconds(2))`: он делает то же самое короче и точно так же не останавливает операцию.

## TaskCompletionSource

API, которое сообщает о результате через callback или событие, можно превратить в обычный `Task` и ждать через `await`. Допустим, старая библиотека шины сообщений умеет только `Send(message, onAck, onError)`:

```csharp
public Task<Ack> SendAsync(Message message)
{
    var tcs = new TaskCompletionSource<Ack>(
        TaskCreationOptions.RunContinuationsAsynchronously);
    _legacyBus.Send(message,
        onAck: ack => tcs.TrySetResult(ack),
        onError: ex => tcs.TrySetException(ex));
    return tcs.Task;
}
```

`TaskCompletionSource` создаёт задачу, за которой не стоит никакой код. Вызывающий код получает `tcs.Task` и ждёт его, а завершает задачу тот, кто вызовет `TrySetResult` или `TrySetException`:

```mermaid
sequenceDiagram
    participant C as Вызывающий код
    participant S as SendAsync
    participant B as legacy bus
    C->>S: await SendAsync(msg)
    S->>B: Send(msg, onAck, onError)
    S-->>C: tcs.Task, ещё не готов
    Note over C: поток свободен
    B->>S: onAck(ack) на потоке шины
    S->>C: TrySetResult(ack), await продолжается
```

Код, который стоит после `await` и ждёт задачу, называют continuation. По умолчанию `TrySetResult` может выполнить continuation прямо внутри себя, на потоке шины. Пока этот код не дойдёт до следующего `await`, шина стоит, а если она в этот момент держит `lock`, легко получить deadlock. Флаг `RunContinuationsAsynchronously` отправляет continuation в thread pool, поэтому его ставят почти всегда.

Ещё два правила:

- **`TrySet*` вместо `Set*`.** `SetResult` на уже завершённой задаче бросает `InvalidOperationException`. Если callback может прийти дважды, `TrySetResult` просто вернёт `false`.
- **Callback может не прийти.** Тогда задача не завершится никогда, и `await` повиснет навсегда. Поэтому такие обёртки ставят таймаут или принимают отмену.

## Exceptions in Tasks

Исключение внутри задачи не летит сразу: задача ловит его и хранит, пока кто-то не заберёт результат. Если `_repo.LoadAsync(id)` упал с `SqlException`, задача переходит в `Faulted`. В её свойстве `Exception` лежит `AggregateException` — обёртка над списком исключений, внутри которой и сидит `SqlException`. Список нужен потому, что у задачи бывает несколько ошибок, как у `WhenAll`.

Что вылетит наружу, зависит от того, как вы ждёте задачу:

| Как ждём | Что вылетит |
|---|---|
| `await task` | исходное `SqlException` |
| `task.Result`, `task.Wait()` | `AggregateException`, внутри `SqlException` |
| `task.GetAwaiter().GetResult()` | исходное `SqlException` |

Отсюда тихая поломка при переходе с `await` на `.Result`: `catch (SqlException)` перестаёт срабатывать, потому что наружу летит `AggregateException`.

### ExceptionDispatchInfo

`await` бросает исходное исключение, не теряя, где оно случилось. Обычный `throw ex;` переписал бы stack trace на место повторного броска, и в логах пропал бы метод, где ошибка возникла на самом деле. `await` использует для этого `ExceptionDispatchInfo`. Этот класс запоминает исключение вместе с его stack trace. Позже он бросает его снова, хоть на другом потоке. Новые frame-ы при этом дописываются к старым.

Тот же класс нужен в своём коде, когда ошибку поймали на одном потоке, а бросить её надо на другом:

```csharp
ExceptionDispatchInfo? failure = null;
var worker = new Thread(() =>
{
    try { ImportFile(path); }
    catch (Exception ex) { failure = ExceptionDispatchInfo.Capture(ex); }
});
worker.Start();
worker.Join();
failure?.Throw(); // в stack trace по-прежнему виден ImportFile
```

## Unobserved Exceptions

Ошибку задачи, которую никто не ждёт, никто и не увидит. После оплаты заказа сервис отправляет письмо с чеком и не ждёт его: `_ = _email.SendReceiptAsync(order);`. SMTP-сервер недоступен, задача падает и хранит исключение у себя. Но никто не делает `await`, не читает `.Result` и не смотрит `Exception`. Такую ошибку называют unobserved exception: её не прочитал никто. В логах пусто, а клиент так и не получил чек.

Runtime узнаёт об этой ошибке только тогда, когда GC собирает упавшую задачу:

```mermaid
flowchart LR
    A["_ = SendReceiptAsync()"] --> B["SMTP упал: Faulted"]
    B --> C["никто не await-ит"]
    C --> D["GC собирает Task"]
    D --> E["UnobservedTaskException"]
    E --> F["процесс живёт дальше"]
```

Событие `TaskScheduler.UnobservedTaskException` срабатывает, но процесс не падает: так ведёт себя .NET начиная с .NET Framework 4.5. В .NET Framework 4.0 такая задача роняла процесс. Событие приходит поздно, только после сборки мусора, а пока на задачу ещё есть ссылка, не приходит вовсе. Поэтому подписка на него годится лишь как страховка для логов.

Лечат саму причину: fire-and-forget запускают через обёртку, которая ловит и логирует ошибку.

```csharp
_ = LogFailures(_email.SendReceiptAsync(order));

async Task LogFailures(Task task)
{
    try { await task; }
    catch (Exception ex) { _log.LogError(ex, "Background task failed"); }
}
```

Если работа важная, надёжнее положить её в очередь, которую разбирает `BackgroundService`: там ошибку можно не только залогировать, но и повторить.

## Key Takeaways

- `Task` — promise результата, а не поток. Пока идёт I/O, ни один поток не занят.
- `Task.Run` нужен для CPU-работы, которую надо увести с текущего потока. В ASP.NET Core и вокруг синхронного I/O он ничего не даёт.
- Свой `TaskScheduler` с лимитом ограничивает только выполняющийся код, а не ожидание I/O; async-операции ограничивают `SemaphoreSlim`.
- `StartNew` с async lambda возвращает `Task<Task>` и берёт `TaskScheduler.Current`; без особой причины пишут `Task.Run`.
- `WhenAll` даёт время самой долгой операции; `await` бросает первую ошибку, все лежат в `Exception`.
- `WhenAny` не останавливает проигравших: таймаут без отмены оставляет операцию работать.
- `TaskCompletionSource` превращает callback в `Task`; почти всегда с `RunContinuationsAsynchronously` и `TrySet*`.
- Ошибку задачи, которую никто не ждёт, видно только через `UnobservedTaskException` после GC; fire-and-forget оборачивают в try/catch с логом.

## Questions

> [!qard]- Чем `Task` отличается от потока?
> `Task` — объект, в котором позже появится результат. Пока async-операция ждёт сеть или диск, она не держит ни одного потока, поэтому тысячи запросов обходятся несколькими потоками.

> [!qard]- Когда нужен `Task.Run`, а когда он вреден?
> Нужен, чтобы увести CPU-работу с потока, который должен быть свободен, например с UI-потока. В ASP.NET Core `await Task.Run` лишь перекладывает работу на другой поток pool, а вокруг синхронного I/O блокирует поток на всё ожидание.

> [!qard]- Чем `Task.Run` отличается от `Task.Factory.StartNew`?
> `Task.Run` всегда берёт `TaskScheduler.Default` и сам делает unwrap async lambda. `StartNew` берёт `TaskScheduler.Current` и для async lambda возвращает `Task<Task>`, который завершается на первом `await`, который реально ждёт.

> [!qard]- Что будет, если в `WhenAll` упали две задачи?
> `WhenAll` дождётся всех задач. `await` бросит первую ошибку, а все ошибки лежат в свойстве `Exception` задачи, которую вернул `WhenAll`.

> [!qard]- Останавливает ли таймаут через `WhenAny` операцию?
> Нет. `WhenAny` только перестаёт ждать, проигравшая задача работает дальше. Остановить её можно отменой через `CancellationToken`.

> [!qard]- Зачем `TaskCompletionSource` флаг `RunContinuationsAsynchronously`?
> Без него код после `await` может выполниться прямо внутри `TrySetResult`, на потоке того, кто завершил задачу. Флаг отправляет этот код в thread pool и не даёт заблокировать чужой поток.

> [!qard]- Чем `await` отличается от `.Result` по исключениям?
> `await` бросает исходное исключение, а `.Result` и `.Wait()` — `AggregateException` с ним внутри. Поэтому `catch (SqlException)` после `.Result` не сработает.

> [!qard]- Что происходит с исключением в задаче, которую никто не ждёт?
> Оно хранится в задаче, и когда GC её собирает, срабатывает `TaskScheduler.UnobservedTaskException`. Процесс не падает, а ошибка без подписки на событие нигде не видна.

> [!qard]- Как ограничить параллелизм своим `TaskScheduler`?
> `ConcurrentExclusiveSchedulerPair` даёт `ConcurrentScheduler` с лимитом, задачи запускают через `StartNew`. Лимит считает только выполняющийся код, поэтому async-операции, ждущие I/O, ограничивают `SemaphoreSlim`.

## References

- [Task Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task)
- [Task-based asynchronous programming — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/task-based-asynchronous-programming)
- [ASP.NET Core Best Practices — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices)
- [Task.Run vs Task.Factory.StartNew — .NET Blog](https://devblogs.microsoft.com/dotnet/task-run-vs-task-factory-startnew/)
- [Task.WhenAll — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall)
- [Task.WhenAny — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenany)
- [TaskCompletionSource<TResult> — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskcompletionsource-1)
- [Exception handling (Task Parallel Library) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/exception-handling-task-parallel-library)
- [ExceptionDispatchInfo — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.exceptionservices.exceptiondispatchinfo)
- [TaskScheduler.UnobservedTaskException — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskscheduler.unobservedtaskexception)
- [ConcurrentExclusiveSchedulerPair — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.concurrentexclusiveschedulerpair)
- [ConfigureAwait FAQ — .NET Blog](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
