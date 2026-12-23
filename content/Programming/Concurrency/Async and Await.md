---
publish: true
title: Async and Await
created: 2026-07-11
modified: 2026-12-23T14:38:33.388Z
published: 2026-12-23T14:38:33.388Z
tags:
  - async
  - await
  - task
  - concurrency
  - thread-pool
summary: async/await отпускает поток, пока программа ждёт базу или сеть, и продолжает метод, когда ответ готов. Поэтому код после await может идти на другом потоке, а исключение живёт внутри Task.
format: focused
status: done
order: 6
---

> [!summary]
> `async`/`await` отпускает поток, пока программа ждёт базу или сеть: метод выходит на `await` и продолжается, когда ответ готов. Для этого компилятор превращает метод в state machine. Отсюда главное: код после `await` может идти на другом потоке, а исключение живёт внутри `Task`.

> [!info] Будет расширено
> Заметка будет расширена темами: Async State Machine, Async Method Rules.

## Asynchronous I/O

Async нужен затем, чтобы поток не стоял без дела, пока база или сеть готовят ответ.

Представьте API, в который одновременно пришли 100 запросов, и каждый ждёт SQL-запрос по 200 ms. В синхронном коде поток отправляет запрос в базу и блокируется до ответа. Получается 100 потоков thread pool, которые ничего не делают, но заняты. Новым запросам потоков не хватает, и они встают в очередь.

С `await` поток отправляет запрос и сразу возвращается в thread pool. Пока база думает, этот запрос не ждёт ни один поток: о пришедшем ответе сообщит ОС. Тогда любой свободный поток подхватит метод и доведёт его до конца.

```mermaid
sequenceDiagram
    participant T7 as поток 7
    participant DB as SQL Server
    participant T12 as поток 12
    T7->>DB: SELECT заказа
    Note over T7: вернулся в thread pool
    DB-->>T12: ответ через 200 ms
    Note over T12: дописывает метод
```

Отсюда ответ на частый вопрос: async не ускоряет отдельный запрос. Те же 200 ms он ждёт так же. Выигрыш в другом: сервер держит намного больше одновременных запросов теми же несколькими потоками.

По той же причине async ничего не даёт работе на CPU. Если метод считает хеш большого файла, поток занят расчётом, и отпускать его нечего. `Task.Run` в таком случае не делает работу асинхронной, а просто переносит её на другой поток thread pool.

## The await Operator

Если задача ещё не готова, `await` не ждёт её на месте, а выходит из метода и продолжает его потом.

Возьмём метод, который грузит заказ:

```csharp
public async Task<OrderDto> GetOrderAsync(int id)
{
    _logger.LogInformation("Loading order {Id}", id); // выполняется сразу, у вызывающего
    var order = await _db.Orders.FindAsync(id);       // здесь метод может выйти
    return order.ToDto();                             // выполнится, когда база ответит
}
```

Вызов `GetOrderAsync(42)` начинается как обычный метод: на потоке вызывающего кода, строка за строкой. На `await` метод проверяет у задачи `IsCompleted`. Ответа от базы ещё нет, поэтому `false`.

Тогда метод запоминает, с какого места продолжать, и выходит. Вызывающий код получает незавершённый `Task<OrderDto>` и может сам сделать на нём `await`. Остаток метода, начиная с `return order.ToDto()`, подписан на завершение задачи — это continuation. Когда база ответит, continuation выполнится и завершит тот самый `Task`, который получил вызывающий код.

```mermaid
flowchart TD
    A["await FindAsync(42)"] --> B{"IsCompleted?"}
    B -- да --> C["идём дальше сразу"]
    B -- нет --> D["подписать continuation"]
    D --> E["вернуть незавершённый Task"]
    E --> F["база ответила"]
    F --> G["continuation дописывает метод"]
```

Если задача уже готова, например заказ отдал кэш, `IsCompleted` возвращает `true`. Метод идёт дальше, никуда не выходя. Это fast path: ни continuation, ни смены потока.

Из этого порядка следуют две вещи на практике:

- **Синхронный старт.** Всё до первого незавершённого `await` выполняется у вызывающего. Если метод сначала 300 ms разбирает JSON, а потом идёт в сеть, вызывающий поток эти 300 ms занят.
- **`await` подряд.** Два `await` подряд идут друг за другом: второй запрос стартует только после ответа на первый. Чтобы они шли одновременно, сначала запускают обе задачи, а потом ждут обе через `Task.WhenAll`.

## Continuations

Код после `await` не обязан продолжиться на том же потоке, на котором метод начался.

В ASP.NET Core это видно прямо в логе:

```csharp
_logger.LogInformation("before: {Thread}", Environment.CurrentManagedThreadId); // 7
await _db.SaveChangesAsync();
_logger.LogInformation("after: {Thread}", Environment.CurrentManagedThreadId);  // 12
```

Когда задача завершилась, остаток метода после `await` — continuation — нужно где-то запустить. В UI-приложениях его возвращает на UI-поток SynchronizationContext, потому что менять контролы можно только с UI-потока.

| Где выполняется код | Кто выполнит continuation |
|---|---|
| ASP.NET Core, консоль, worker | любой поток thread pool |
| WPF, WinForms | UI-поток |

Поэтому код после `await` не должен полагаться на конкретный поток. `lock` компилятор вообще не пустит: `await` внутри `lock` — ошибка компиляции. `lock` привязан к потоку, который его взял, и отпустить его с другого потока нельзя.

Для асинхронного кода есть `SemaphoreSlim`. Его `WaitAsync` ждёт через `await`, не занимая поток, а `Release` можно вызвать с любого потока:

```csharp
private readonly SemaphoreSlim _gate = new(1, 1); // один владелец за раз

await _gate.WaitAsync();
try { await RefreshCacheAsync(); }
finally { _gate.Release(); }
```

## State Machine

Чтобы метод мог выйти на `await`, а потом продолжить с той же строки, компилятор переписывает его в объект, который помнит, где остановился.

Возьмём метод с двумя `await`:

```csharp
public async Task<decimal> GetTotalAsync(int orderId)
{
    var order = await _orders.GetAsync(orderId);        // точка 0
    var rate = await _fx.GetRateAsync(order.Currency);  // точка 1
    return order.Amount * rate;
}
```

Такой объект называют state machine: у него есть поле `state` и метод `MoveNext`. `MoveNext` — это тело исходного метода, разрезанное по `await` на куски, а `state` говорит, с какого куска начать. Каждый вызов `MoveNext` выполняет код до следующего незавершённого `await`, записывает номер этой точки в `state` и возвращается. Когда задача завершится, `MoveNext` вызовут снова, и он перейдёт прямо к нужному куску.

```mermaid
flowchart LR
    A["до await GetAsync"] --> B["выход: ждём заказ"]
    B -- "заказ готов, MoveNext" --> C["до await GetRateAsync"]
    C --> D["выход: ждём курс"]
    D -- "курс готов, MoveNext" --> E["return сумма"]
```

Переменная `order` нужна после первого `await`, а стек метода к этому моменту уже снят. Поэтому она становится полем state machine.

В Release state machine — struct, в Debug — class, чтобы работал Edit and Continue. Пока метод не остановился, struct живёт как обычная локальная переменная, а при первой настоящей остановке уезжает в кучу, потому что должна пережить выход из метода.

Параметры тоже копируются в поля state machine, а ссылку на чужую переменную в таком поле не сохранить. Поэтому `ref` и `out` параметры в async-методе компилятор запрещает.

## Exceptions

Исключение из async-метода не летит в вызывающий код сразу: оно ложится внутрь возвращённого `Task`.

Это касается даже проверки аргументов в первой строке, до любого `await`:

```csharp
public async Task SaveAsync(Order order)
{
    ArgumentNullException.ThrowIfNull(order);
    await _db.SaveChangesAsync();
}

var task = SaveAsync(null); // не бросает: исключение лежит в task
await task;                 // ArgumentNullException вылетает здесь
```

Компилятор оборачивает всё тело метода в `try/catch`. Пойманное исключение переводит `Task` в состояние Faulted — завершён с ошибкой. Наружу оно вылетает только там, где задачу ждут. Поэтому `try/catch` ставят вокруг `await`, а не вокруг вызова.

Ждать задачу можно по-разному, и исключение тогда выглядит по-разному:

- **`await`** бросает исходное исключение, например `ArgumentNullException`, и сохраняет стек вызовов из места ошибки.
- **`.Wait()` и `.Result`** заворачивают его в `AggregateException`, так что `catch (ArgumentNullException)` его уже не поймает.
- **`GetAwaiter().GetResult()`** бросает исходное исключение, но поток блокирует так же, как `.Result`.

### Eliding Async and Await

Иногда метод не ждёт задачу, а просто возвращает её: без `async` и без `await`. Так не создаётся state machine, но поведение меняется.

```csharp
public Task<Order> GetAsync(int id)
{
    using var db = _factory.CreateDbContext();
    return db.Orders.FirstAsync(o => o.Id == id); // ❌ db закроется раньше ответа
}
```

`using` вызывает `Dispose` на `return`, а запрос в этот момент ещё идёт. Дальше он работает с объектом, который уже освобождён. Вторая разница в исключениях: проверка аргументов в таком методе бросает сразу при вызове, а не на `await`. Поэтому задачу возвращают напрямую только из простой обёртки, где нет `using`, `try` и кода после вызова.

## Async Void

`async void` метод нельзя дождаться, и его исключение некому поймать.

Типичная ошибка — отправить чек «в фоне» прямо из контроллера:

```csharp
public IActionResult Pay(PaymentRequest request)
{
    _payments.Charge(request);
    SendReceipt(request.Email); // ответ клиенту уходит, не дожидаясь письма
    return Ok();
}

private async void SendReceipt(string email) => await _smtp.SendAsync(email);
```

Ответ клиенту уже ушёл, а через пару секунд SMTP-сервер отвечает ошибкой. У метода `async Task` исключение легло бы в `Task`. У `async void` задачи нет, поэтому исключение бросается прямо в поток. В UI-приложении оно попадает на UI-поток, в ASP.NET Core — на поток thread pool. Там его никто не ловит, и по умолчанию процесс падает вместе со всеми активными запросами.

```mermaid
flowchart TD
    E["исключение в методе"] --> Q{"какой метод?"}
    Q -- "async Task" --> T["Task стал Faulted"]
    T --> W["await бросает его"]
    Q -- "async void" --> N["Task нет"]
    N --> P["брошено в thread pool"]
    P --> X["процесс падает"]
```

`try/catch` вокруг вызова `SendReceipt` не поможет: метод вернул управление ещё на `await`, до ошибки. Вторая беда — никто не знает, когда он закончился. Запрос завершился, его DI-scope закрылся, и scoped-сервисы, которыми метод ещё пользуется, уже disposed.

Поэтому `async void` оставляют только для обработчиков событий, где сигнатуру `void` требует сам делегат, например `button.Click`. Тело такого обработчика целиком оборачивают в `try/catch`. Для настоящей фоновой работы метод возвращает `Task`, а задачу отдают в очередь, которую разбирает `BackgroundService`.

## Key Takeaways

- `await` отпускает поток на время ожидания I/O: один запрос не становится быстрее, но сервер держит больше нагрузки.
- Async-метод выполняется синхронно до первого незавершённого `await`; готовая задача проходит по fast path без остановки.
- Код после `await` в ASP.NET Core выполняет любой поток thread pool, в WPF и WinForms — UI-поток. На конкретный поток полагаться нельзя, `await` внутри `lock` не компилируется.
- Компилятор делает из метода state machine: `state` помнит точку `await`, `MoveNext` продолжает с неё, а переменные, нужные после `await`, становятся полями.
- В Release state machine — struct и уезжает в кучу только при первой настоящей остановке; в Debug это class.
- Исключение async-метода лежит в `Task` и вылетает на `await`; `.Result` и `.Wait()` заворачивают его в `AggregateException`.
- Возврат задачи без `async` ломает `using` и меняет момент, когда вылетает исключение.
- `async void` — только для обработчиков событий: его исключение по умолчанию роняет процесс.

## Questions

> [!qard]- Создаёт ли `await` новый поток?
> Нет. Пока задача не готова, метод выходит, и поток возвращается в thread pool. Continuation выполнит поток, который окажется свободен, когда придёт ответ.

> [!qard]- Ускоряет ли async отдельный запрос?
> Нет, ожидание базы длится столько же. Async отпускает поток на время ожидания, поэтому сервер обслуживает больше одновременных запросов.

> [!qard]- Что происходит на `await`, если задача уже завершена?
> `IsCompleted` возвращает `true`, и метод идёт дальше без остановки, на том же потоке. State machine при этом в кучу не уезжает.

> [!qard]- На каком потоке выполнится код после `await`?
> В ASP.NET Core и консоли — на любом свободном потоке thread pool. В WPF и WinForms SynchronizationContext вернёт его на UI-поток.

> [!qard]- Почему нельзя `await` внутри `lock`?
> `lock` привязан к потоку, а после `await` код может идти на другом. Компилятор выдаёт ошибку; вместо `lock` берут `SemaphoreSlim.WaitAsync`.

> [!qard]- Почему у async-метода не может быть `ref` или `out` параметра?
> Параметры копируются в поля state machine, которая может уехать в кучу. Ссылку на чужую переменную там не сохранить, поэтому компилятор это запрещает.

> [!qard]- Почему `.Result` бросает `AggregateException`, а `await` — исходное исключение?
> `.Result` и `.Wait()` заворачивают ошибку задачи в `AggregateException`. `await` достаёт исходное исключение и бросает его с исходным стеком.

> [!qard]- Чем опасен `async void`?
> Его нельзя дождаться, и у него нет `Task` для исключения. Ошибка улетает в SynchronizationContext или thread pool и по умолчанию роняет процесс.

## References

- [Asynchronous programming with async and await — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/)
- [Task asynchronous programming model — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/task-asynchronous-programming-model)
- [The await operator — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/await)
- [Async return types — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types)
- [The lock statement — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock)
- [SemaphoreSlim Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim)
- [How Async/Await Really Works in C# — .NET Blog](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/)
- [Async/Await Best Practices in Asynchronous Programming — MSDN Magazine](https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/march/async-await-best-practices-in-asynchronous-programming)
- [dotnet/roslyn: AsyncRewriter.cs](https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Lowering/AsyncRewriter/AsyncRewriter.cs)
- [dotnet/runtime: AsyncVoidMethodBuilder.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncVoidMethodBuilder.cs)
