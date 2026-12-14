---
publish: true
title: Exceptions
created: 2026-07-09
modified: 2026-12-14T16:20:54.801Z
published: 2026-12-14T16:20:54.801Z
tags:
  - csharp
  - exceptions
  - error-handling
summary: "Исключения в C#: как CLR ищет `catch` и выполняет `finally`, какой тип бросать, `throw;` против `throw ex;`, exception filters, цена исключений и Try-pattern, что происходит с необработанным исключением в потоке, в `Task`, в запросе и в `BackgroundService`."
status: done
order: 14
prereqs:
  - "[[Inheritance and Polymorphism]]"
---

> [!summary]
> Исключение — объект-наследник `System.Exception`. После `throw` CLR ищет подходящий `catch` вверх по стеку вызовов, раскручивает стек с выполнением `finally` и входит в найденный `catch`.
> От того, какой тип бросить, как не потерять stack trace и где заменить исключение на `Try…` или Result, зависят логи, цена ошибки на горячем пути и то, упадёт ли процесс.

## Throwing and Catching

Что происходит между `throw` и `catch`, и почему порядок `catch`-блоков важен?

Exception — объект, наследник `System.Exception`. У него есть `Message`, `StackTrace` и `InnerException` — исключение, которое стало причиной этого. `throw` прерывает метод в этой строке.

Дальше CLR ищет обработчик: сначала в текущем методе, потом в вызвавшем, и так вверх по стеку. `catch` подходит, если в нём указан тот же класс или базовый класс исключения. В одном `try` блоки проверяются сверху вниз, и выполняется не больше одного.

Поэтому узкие типы пишут выше общих. `catch (Exception)` без фильтра перед `catch (HttpRequestException)` — ошибка компиляции CS0160.

`finally` выполняется при любом выходе из `try`: обычном, через `return` или из-за исключения. Он не выполняется, только если программа завершается немедленно, например через `Environment.FailFast`. `StackOverflowException` нельзя поймать, процесс по умолчанию завершается.

В `PaymentService.ChargeAsync` комментарии показывают, какой путь доходит до какого блока:

```csharp
public async Task ChargeAsync(Order order, CancellationToken ct)
{
    var timer = Stopwatch.StartNew();
    try
    {
        await _gateway.ChargeAsync(order.Id, order.Total, ct); // 1. шлюз бросил HttpRequestException
    }
    catch (HttpRequestException)  // 2. проверяется первым: тип совпал, входим сюда
    {
        _metrics.GatewayFailed();
        throw;
    }
    catch (Exception)             // 3. HttpRequestException сюда уже не попадёт
    {                             //    поставить этот блок выше — ошибка CS0160
        _metrics.UnknownFailed();
        throw;
    }
    finally                       // 4. выполняется и после успеха, и после исключения
    {
        _metrics.RecordChargeDuration(timer.Elapsed);
    }
}
```

## Choosing an Exception Type

В `Account.Withdraw` пришла отрицательная сумма, а в другом вызове счёт заморожен. Какие исключения бросить?

Тип выбирают по причине. Плохой аргумент — `ArgumentException` или самый точный из его наследников. Объект в неподходящем состоянии — `InvalidOperationException`.

`Exception` и `SystemException` не бросают, `ApplicationException` не бросают и не наследуют. `NullReferenceException` и `IndexOutOfRangeException` их не бросают вручную: это исключения runtime, и в public API они означают баг.

Для аргументов есть static throw helpers, и Learn советует их вместо ручного `throw new`. Имя параметра подставит `CallerArgumentExpression` (C# 10), передавать его не нужно.

В `Withdraw` две разные проблемы дают два разных типа:

```csharp
public void Withdraw(decimal amount)
{
    ArgumentOutOfRangeException.ThrowIfNegativeOrZero(amount);         // проблема в аргументе
    if (IsFrozen)
        throw new InvalidOperationException($"Account {Id} is frozen"); // проблема в состоянии счёта
    Balance -= amount;
}
```

| Ситуация | Тип | Helper |
|---|---|---|
| `order` равен `null` | `ArgumentNullException` | `ArgumentNullException.ThrowIfNull` (.NET 6) |
| сумма ≤ 0 | `ArgumentOutOfRangeException` | `ThrowIfNegativeOrZero` (.NET 8) |
| пустой `customerEmail` | `ArgumentException` | `ArgumentException.ThrowIfNullOrEmpty` |
| счёт заморожен | `InvalidOperationException` | — |
| сервис уже disposed | `ObjectDisposedException` | `ObjectDisposedException.ThrowIf` |
| денег не хватает | свой `InsufficientFundsException` | — |

Learn разрешает новый класс, только когда готовый не подходит. Мы добавляем свой критерий: свой тип нужен, когда вызывающий код обработает его иначе. `InsufficientFundsException` API превращает в 422 и понятное клиенту сообщение, а `InvalidOperationException` — это баг и 500.

Оформление: наследник `Exception`, имя на `Exception`, три стандартных конструктора. Свойства добавляют, только если код их читает.

```csharp
public sealed class InsufficientFundsException : Exception
{
    public InsufficientFundsException() { }
    public InsufficientFundsException(string message) : base(message) { }
    public InsufficientFundsException(string message, Exception inner) : base(message, inner) { }

    public Guid AccountId { get; init; }    // handler кладёт в ответ клиенту
    public decimal Requested { get; init; }
}
```

## Rethrowing

Чем `throw;` отличается от `throw ex;`?

`throw;` внутри `catch` бросает то же исключение дальше. `StackTrace` сохраняется, место исходного `throw` в нём видно.

`throw ex;` перезаписывает `StackTrace`. След начинается в текущем методе, а frames между ним и местом падения теряются. Эту ошибку ловит анализатор CA2200.

Третий вариант — обернуть: бросить новое исключение, а исходное передать как `InnerException`. Так слой добавляет контекст («платёж заказа 42 не прошёл»), а причина остаётся внутри. `ToString()` печатает всю цепочку вместе со stack traces.

Бросить исключение позже, вне `catch` (после цикла, в другом потоке), позволяет `ExceptionDispatchInfo.Capture(ex).Throw()`. Исходный след сохраняется, к нему дописывается место повторного броска.

Три варианта рядом; в реальном `catch` пишут один из них:

```csharp
catch (HttpRequestException ex)
{
    throw ex;   // ❌ StackTrace начинается здесь, строка в GatewayClient потеряна
    throw;      // ✅ то же исключение, исходный след
    throw new PaymentFailedException($"Charge failed for order {order.Id}", ex); // ✅ причина в InnerException
}
```

## Exception Filters

Зачем `catch (…) when (…)`, если можно проверить условие внутри `catch` и сделать `throw;`?

Filter (C# 6) — условие `when` на `catch`. `catch` срабатывает, только если подошёл тип и фильтр вернул `true`. При `false` поиск идёт дальше, как будто этого `catch` нет.

Важно, когда фильтр выполняется:

1. CLR ищет обработчик и вычисляет фильтры. Стек ещё не раскручен, локальные переменные целы.
2. Стек раскручивается: выполняются `finally` вложенных `try`.
3. Управление входит в найденный `catch`.

Фильтр с `false` стек не трогает: в crash dump и отладчике видно место падения. `catch` с `if` и `throw;` уже раскрутил стек и выполнил внутренние `finally`.

Если фильтр сам бросит, это исключение проглатывается, а фильтр считается `false`. Поэтому в фильтре держат простые проверки, которые не бросают. Как фильтром отделить отмену по токену — в [[Async and Await]].

Порядок событий от `throw` до `catch`:

```mermaid
flowchart TD
    A["throw в GatewayClient"] --> B["Поиск обработчика вверх по стеку:<br/>типы и фильтры when, стек цел"]
    B -->|"найден catch"| C["Раскрутка стека:<br/>выполняются finally вложенных try"]
    C --> D["Вход в найденный catch"]
    B -->|"подходящего catch нет"| E["CLR завершает поток,<br/>обычно и приложение"]
```

Повторять запрос стоит только при 429 и 503. `StatusCode` имеет тип `HttpStatusCode?` и равен `null`, если исключение не про ответ сервера, тогда pattern просто не совпадёт:

```csharp
catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.TooManyRequests
                                                     or HttpStatusCode.ServiceUnavailable)
{
    await RetryChargeAsync(order, ct); // 400, 500 и сетевые ошибки сюда не попадают вообще
}
```

## finally and Cleanup

Почему `Dispose` вызывают в `finally`, а не просто после `try`, и что будет, если `finally` сам бросит?

Код после `try` при исключении не выполнится, а `finally` выполнится. Поэтому освобождение ресурсов пишут там. `using` компилятор превращает в `try/finally` с вызовом `Dispose()`, для reference типа — с проверкой на `null`. Подробнее — в [[IDisposable and Finalizers]].

Исключение, брошенное в `finally` и не пойманное там же, летит дальше, а исключение, которое летело до него, теряется. В логе остаётся вторичная ошибка, причина исчезла.

Выйти из `finally` через `return`, `break`, `continue` или `goto` нельзя: ошибка CS0157.

Правило: в `finally` только код, который не бросает, или свой `try/catch` внутри.

Как теряется исходная ошибка:

```csharp
var connection = await _gatewayPool.RentAsync(ct);
try
{
    await connection.SendChargeAsync(order, ct); // бросает TimeoutException
}
finally
{
    connection.Close(); // соединение уже порвано, Close бросает IOException
}                       // ❌ наверх летит IOException, исходный TimeoutException потерян
```

## Cost and Alternatives

Почему «заказ не найден» или невалидный ввод не стоит возвращать исключением?

Исключение дорогое: создать объект, захватить stack trace, найти обработчик, раскрутить стек. Метод, который бросает, может работать на порядки медленнее. Больше 100 исключений в секунду заметно бьют по производительности большинства приложений. В .NET 9 обработка исключений в CoreCLR построена на модели NativeAOT и в micro-benchmarks быстрее в 2–4 раза, но правило не меняется.

Исключение — для случая, когда метод не может сделать то, что обещает его имя. Обычный control flow на исключениях не строят. Частая ситуация — проверка, редкая — исключение.

Альтернативы:

- **Try-pattern:** префикс `Try`, результат `bool`, значение в `out`: `int.TryParse`, `Dictionary.TryGetValue`. Рядом обычно есть метод, который бросает.
- **Tester-Doer:** сначала проверка (`IsReadOnly`), потом действие (`Add`). Между ними состояние может измениться, и исключение всё равно возможно.
- **Result-тип** (`Result<Order, OrderError>`) для бизнес-ошибок.

Result делает ошибку частью сигнатуры, но каждый вызов надо проверить, а ошибку протащить через слои. Исключение пролетает слои само, но его не видно в сигнатуре, и на горячем пути оно дорого. Как превратить исключение в HTTP-ответ — в [[Error Handling]].

Заказа нет — обычный исход запроса, а не сбой:

```csharp
// ❌ BAD: каждый запрос с неизвестным id бросает и ловит исключение
try { return Results.Ok(repo.GetOrder(id)); }
catch (OrderNotFoundException) { return Results.NotFound(); }

// ✅ GOOD: промах — это false, а не исключение
if (!repo.TryGetOrder(id, out var order)) return Results.NotFound();
return Results.Ok(order);
```

## Unhandled Exceptions

Что случится с исключением в фоновом потоке, в `Task`, который никто не ждёт, и в запросе ASP.NET Core?

Если исключение не поймано в потоке, CLR завершает этот поток. В большинстве случаев это завершает и приложение. `AppDomain.CurrentDomain.UnhandledException` — хук, чтобы залогировать ошибку перед завершением; сам по себе процесс он не спасает.

Исключение в `Task` хранится в задаче. Его бросят `await`, `Wait()` или `.Result`. Про `AggregateException` и `async void` — в [[Async and Await]].

Если задачу никто не ждёт, исключение unobserved. Когда GC собирает задачу, срабатывает `TaskScheduler.UnobservedTaskException`, но процесс по умолчанию не падает — так с .NET Framework 4.5. Ошибка молча теряется.

В ASP.NET Core исключение, которое не поймал middleware, ловит сервер, и процесс живёт. Если заголовки ещё не ушли, клиент получает 500 без тела, если ушли — сервер закрывает соединение.

С .NET 6 исключение из `BackgroundService.ExecuteAsync` логируется, и по умолчанию host останавливается (`BackgroundServiceExceptionBehavior.StopHost`).

## Pitfalls & Trade-offs

1. **`catch`, который глотает.** В `RefundService` стоит `catch { return false; }`. `NullReferenceException` от бага превращается в «возврат отклонён»: ни лога, ни алерта.
   ```csharp
   catch { return false; } // ❌ баг выглядит как бизнес-отказ
   ```
   Ловите то, что умеете обработать. Catch-all — только на границе: global handler, цикл фонового воркера. И всегда с логом.
2. **Лог и `throw;` в каждом слое.** Repository, service и controller пишут `LogError` и бросают дальше. Один сбой даёт три одинаковые записи, алерты срабатывают трижды. Логируют один раз, там, где исключение обрабатывают. Нижние слои добавляют контекст обёрткой, а не логом.
3. **Общий `catch` принимает отмену за сбой.** `catch (Exception ex)` вокруг вызова шлюза ловит и `OperationCanceledException`, когда клиент ушёл. В логе ошибка, запускается retry. Исключите отмену фильтром:
   ```csharp
   catch (Exception ex) when (ex is not OperationCanceledException) { /* лог и retry */ }
   ```
4. **Много своих типов или один `DomainException` с кодом ошибки.** Один базовый тип даёт один маппинг в global handler вместо `switch` по двадцати типам. Платите тем, что поймать один конкретный случай без проверки кода уже нельзя. Отдельный тип оставляйте там, где код действительно ветвится.

## In Production

`OrdersApi` в том же процессе запускает `OutboxPublisher : BackgroundService`. Он читает таблицу outbox и публикует события в брокер.

```csharp
// ❌ BAD: нет try/catch внутри цикла
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    while (!stoppingToken.IsCancellationRequested)
    {
        await PublishPendingAsync(stoppingToken); // брокер недоступен → исключение
        await Task.Delay(PollInterval, stoppingToken);
    }
}
```

Как ломается:

1. Брокер недоступен 30 секунд, `PublishPendingAsync` бросает.
2. Исключение выходит из `ExecuteAsync`. На .NET 6+ host пишет его в лог и останавливается (`StopHost`).
3. Вместе с host завершается весь процесс API. Orchestrator его перезапускает, а пока брокер лежит, процесс снова падает.
4. Симптом: restart loop и 5xx на всех HTTP endpoints, хотя сломан только фоновый воркер.

```csharp
// ✅ GOOD: сбой одной итерации не выходит из ExecuteAsync
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    while (!stoppingToken.IsCancellationRequested)
    {
        var delay = PollInterval;
        try
        {
            await PublishPendingAsync(stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            break; // host останавливается — нормальный выход
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Outbox publish failed, retrying in {Delay}", RetryDelay);
            delay = RetryDelay; // пауза перед следующей попыткой
        }
        await Task.Delay(delay, stoppingToken);
    }
}
```

`BackgroundServiceExceptionBehavior.Ignore` отключает остановку host: ошибка попадёт в лог, процесс живёт, но воркер мёртв, события не уходят, а health check API зелёный. Это прячет проблему, а не решает её.

## Questions

> [!qard]- Чем отличаются `throw;`, `throw ex;` и `throw new X("…", ex)`?
> `throw;` бросает то же исключение с исходным stack trace. `throw ex;` начинает след заново с текущего метода, и место падения пропадает из лога (CA2200).
> Обёртка добавляет контекст слоя, а оригинал лежит в `InnerException`, и `ToString()` покажет оба.
> Оборачивают, когда есть что добавить; иначе — `throw;`.

> [!qard]- Всегда ли выполняется `finally`, и что будет, если исключение бросит сам `finally`?
> Почти всегда: при обычном выходе, `return` и исключении. Не выполняется только при немедленном завершении процесса (`Environment.FailFast`); `StackOverflowException` вообще не ловится.
> Если `finally` бросит, новое исключение заменит летящее, и причина сбоя пропадёт.
> Поэтому `Dispose` и `Close` в `finally` не должны бросать, либо их оборачивают в свой `try/catch`.

> [!qard]- Как работают exception filters и чем `when` лучше проверки внутри `catch` с `throw;`?
> Фильтр — условие на `catch`: при `false` блок пропускается, поиск идёт выше.
> CLR вычисляет фильтры до раскрутки стека, а `finally` вложенных `try` и тело `catch` — после.
> Поэтому отклонённое фильтром исключение долетает до dump или отладчика с нетронутым стеком. Цена: исключение из самого фильтра молча превращается в `false`.

> [!qard]- Какое исключение бросить для неверного аргумента и для неверного состояния объекта? Когда нужен свой тип?
> Аргумент — `ArgumentException` и наследники через `ThrowIfNull`, `ThrowIfNegativeOrZero`. Состояние — `InvalidOperationException`. `Exception` и `ApplicationException` не бросают.
> Свой тип — когда готовые не подходят, а вызывающий код реагирует на случай по-своему, например отвечает 422.
> Наследник `Exception`, три стандартных конструктора, данные — свойствами.

> [!qard]- Когда бросать исключение, а когда возвращать `bool Try…` или Result?
> Исключение — когда метод не смог сделать то, что обещает имя, и это редкость. Ожидаемый частый исход — `Try…` или Result.
> Бросок на порядки дороже обычного возврата; больше 100 исключений в секунду уже заметны.
> Result видно в сигнатуре, но его надо проверять на каждом шаге. Исключение пролетает слои само.

> [!qard]- Что произойдёт с необработанным исключением в потоке, в `Task`, который никто не ждёт, и в `BackgroundService`?
> Поток: CLR завершает поток, обычно и приложение; `AppDomain.UnhandledException` успеет только залогировать.
> Неожидаемый `Task`: исключение unobserved, при сборке задачи срабатывает `UnobservedTaskException`, процесс живёт, ошибка теряется.
> `BackgroundService` (.NET 6+): лог и остановка host, то есть всего API. Поэтому в цикле воркера нужен свой `try/catch`.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком и порядок чтения.
- [[Inheritance and Polymorphism]] — иерархия классов, по которой `catch` подбирает тип.
- [[Async and Await]] — `AggregateException`, `WhenAll`, `async void`, отмена и `OperationCanceledException`.
- [[Error Handling]] — `UseExceptionHandler`, `IExceptionHandler`, `ProblemDetails`, маппинг в status codes.
- [[IDisposable and Finalizers]] — `using` и `Dispose` pattern.
- [[Static Members and Type Initialization]] — `TypeInitializationException`.
- [[CLR and JIT]] — как runtime исполняет код.
- [[Retries, Timeouts and Circuit Breakers]] — что делать с временными сбоями.
- [[Background Services]] — жизненный цикл hosted services.
- [[Arrays and Iterators]] — `finally` внутри iterator.
- [[Equality and Hashing]] — `StackOverflowException` от рекурсивного `operator ==`.
- [[Structured Logging]] — как логировать исключения.
- [[Memory Dumps]] — разбор падений по dump.

## References

- Microsoft Learn — Exception-handling statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/exception-handling-statements
- C# language specification — Exceptions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/exceptions
- C# language specification — Statements (try, using): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/statements
- Microsoft Learn — CS0160: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0160
- Microsoft Learn — Jump statement errors (CS0157): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/jump-statement-errors
- Microsoft Learn — Best practices for exceptions: https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions
- Microsoft Learn — How to create user-defined exceptions: https://learn.microsoft.com/en-us/dotnet/standard/exceptions/how-to-create-user-defined-exceptions
- Framework Design Guidelines — Using standard exception types: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/using-standard-exception-types
- Framework Design Guidelines — Exception throwing: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/exception-throwing
- Framework Design Guidelines — Exceptions and performance: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/exceptions-and-performance
- Microsoft Learn — ArgumentNullException.ThrowIfNull: https://learn.microsoft.com/en-us/dotnet/api/system.argumentnullexception.throwifnull
- Microsoft Learn — ArgumentOutOfRangeException.ThrowIfNegativeOrZero: https://learn.microsoft.com/en-us/dotnet/api/system.argumentoutofrangeexception.throwifnegativeorzero
- Microsoft Learn — ExceptionDispatchInfo: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.exceptionservices.exceptiondispatchinfo
- Microsoft Learn — Exception.ToString: https://learn.microsoft.com/en-us/dotnet/api/system.exception.tostring
- Microsoft Learn — HttpRequestException.StatusCode: https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httprequestexception.statuscode
- Microsoft Learn — What's new in .NET 9 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/runtime
- Microsoft Learn — Exceptions in managed threads: https://learn.microsoft.com/en-us/dotnet/standard/threading/exceptions-in-managed-threads
- Microsoft Learn — AppDomain.UnhandledException: https://learn.microsoft.com/en-us/dotnet/api/system.appdomain.unhandledexception
- Microsoft Learn — Exception handling (Task Parallel Library): https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/exception-handling-task-parallel-library
- Microsoft Learn — TaskScheduler.UnobservedTaskException: https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.taskscheduler.unobservedtaskexception
- .NET Blog — Task Exception Handling in .NET 4.5: https://devblogs.microsoft.com/dotnet/task-exception-handling-in-net-4-5
- Microsoft Learn — Handle errors in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/error-handling
- Microsoft Learn — Unhandled exceptions from a BackgroundService (.NET 6 breaking change): https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/6.0/hosting-exception-handling
- Microsoft Learn — BackgroundServiceExceptionBehavior: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.backgroundserviceexceptionbehavior
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
