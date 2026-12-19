---
publish: true
title: Exceptions
created: 2026-07-09
modified: 2026-12-19T13:08:12.912Z
published: 2026-12-19T13:08:12.912Z
tags:
  - csharp
  - exceptions
  - error-handling
summary: Как исключение поднимается по стеку до catch, что гарантирует finally, зачем фильтры when и почему исключениями не управляют обычным потоком программы.
format: focused
status: in-progress
order: 14
---

> [!summary]
> Исключение прерывает метод и поднимается по стеку вызовов до первого подходящего `catch`, а по дороге выполняются все `finally`. Бросать исключение дорого, поэтому ожидаемый отказ возвращают обычным результатом. Исключение, которое никто не поймал, обычно завершает весь процесс.

## Throwing and Catching

Исключение прерывает метод и идёт вверх по стеку вызовов, пока не найдёт подходящий `catch`. Возьмём оплату заказа: контроллер вызывает `OrderService.Place`, тот вызывает `PaymentClient.Charge`, а банк отклоняет карту.

```csharp
// OrderService.Place
try
{
    _payments.Charge(order.CustomerId, order.Total); // внутри бросает PaymentDeclinedException
    return OrderResult.Paid(order.Id);
}
catch (PaymentDeclinedException ex)
{
    return OrderResult.Declined(order.Id, ex.Reason);
}
```

`throw` внутри `Charge` сразу прекращает этот метод: строки после него не выполнятся. Runtime ищет `catch` сначала в `Charge`, потом в методе, который его вызвал, и так дальше по стеку. Каждый метод, через который прошло исключение, снимается со стека. Это называют stack unwinding (раскрутка стека).

```mermaid
flowchart BT
    P["PaymentClient.Charge: throw"] -->|"frame снят"| S["OrderService.Place: catch ✓"]
    S -->|"обычный return"| C["OrdersController.Create"]
    C --> R["ответ: оплата отклонена"]
```

`catch` подходит, если тип исключения совпадает с указанным или наследует его. Блоки проверяются сверху вниз, и выполняется только первый подходящий. Поэтому частный тип пишут раньше общего. Если поставить `catch (Exception)` выше `catch (PaymentDeclinedException)`, компилятор откажется собирать код: второй блок никогда не сработает.

Ловить исключение стоит там, где с ним можно что-то сделать: вернуть понятный ответ, повторить запрос, откатить изменения. Если сделать нечего, `try/catch` не нужен — пусть исключение летит выше.

## Exception Types

Тип исключения говорит вызывающему коду, что пошло не так и кто виноват. От этого зависит, будет ли кто-то его ловить.

```csharp
public void Ship(Order order, int quantity)
{
    ArgumentNullException.ThrowIfNull(order);
    ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);

    if (order.Status != OrderStatus.Paid)
        throw new InvalidOperationException($"Order {order.Id} is not paid.");
    // ...
}
```

Первые две проверки ловят баг вызывающего кода: он передал `null` или ноль. Для этого есть `ArgumentNullException` и `ArgumentOutOfRangeException`, а их методы `ThrowIf…` проверяют и бросают одной строкой. Такие исключения не ловят, их исправляют в коде.

Третья проверка говорит о другом: с аргументами всё в порядке, но заказ ещё не оплачен. Неподходящее состояние объекта — это `InvalidOperationException`.

Из своего кода не бросают `Exception`, `NullReferenceException` и `IndexOutOfRangeException`. Первое ничего не говорит о причине, а два других runtime бросает сам, когда в коде баг.

Своё исключение заводят, когда вызывающий код будет ловить именно этот случай. `PaymentDeclinedException` со свойством `Reason` — хороший пример: контроллер ловит его отдельно и показывает клиенту причину отказа.

## Rethrowing

`throw;` бросает исключение дальше и сохраняет место ошибки, `throw ex;` его стирает. Типичный случай — залогировать и бросить дальше:

```csharp
catch (Exception ex)
{
    _logger.LogError(ex, "Order {OrderId} failed", order.Id);
    throw ex; // ❌ stack trace начнётся отсюда
}
```

`Exception.StackTrace` хранит путь от места `throw` до места `catch`. `throw;` без аргумента бросает то же исключение дальше и дописывает к этому пути новые frames. А `throw ex;` бросает исключение заново, и stack trace начинается с текущего метода:

```text
throw;                              throw ex;
────────────────────────────        ────────────────────────────
at PaymentClient.Charge()           at OrderService.Place()
at OrderService.Place()             at OrdersController.Create()
at OrdersController.Create()
```

Справа `PaymentClient.Charge` больше нет, и искать причину придётся вслепую. Анализатор CA2200 предупреждает о таком `throw ex;`.

Иногда исключение хочется обернуть своим, чтобы добавить контекст: `throw new OrderPlacementException($"Order {order.Id} failed", ex);`. Исходное исключение уезжает в `InnerException` вместе со своим stack trace, и в логе видны оба.

Бывает и так, что исключение нужно бросить позже, уже вне `catch`. Например, цикл повторов запоминает последнюю ошибку и бросает её после третьей попытки. Для этого есть `ExceptionDispatchInfo.Capture(ex)` в `catch` и `.Throw()` потом. Исходный stack trace сохранится.

## Finally Blocks

`finally` выполняется при любом выходе из `try`: код дошёл до конца, сработал `return` или вылетело исключение.

```csharp
_activeImports++;
try
{
    return ImportOrders(file); // finally выполнится и после return, и после исключения
}
finally
{
    _activeImports--;
}
```

```mermaid
flowchart LR
    T["try"] -->|"дошёл до конца"| F["finally: _activeImports--"]
    T -->|"return или break"| F
    T -->|"исключение"| C["подходящий catch"]
    C --> F
    F --> O["выход из блока"]
    T -->|"catch не нашёлся"| F2["finally: _activeImports--"]
    F2 --> U["исключение летит выше"]
```

Если `catch` нашёлся, `finally` выполнится после него. Если нет, `finally` всё равно выполнится, и исключение полетит выше. Именно на этом построен `using`: компилятор превращает его в `try/finally` с вызовом `Dispose()`.

Бросать исключение из самого `finally` нельзя. Новое исключение заменит то, которое летело, и исходная ошибка исчезнет без следа. Типичный случай — `Close()` в `finally` падает на уже разорванном соединении, и в логе остаётся только эта вторичная ошибка.

Гарантия у `finally` не абсолютная. Он не выполнится, если процесс завершается мгновенно:

- **`Environment.FailFast`.** Процесс останавливается сразу, без раскрутки стека.
- **`StackOverflowException`.** Runtime завершает процесс, перехватить его нельзя.
- **Процесс убили снаружи.** Например, контейнер упёрся в лимит памяти.

Поэтому `finally` годится для уборки внутри процесса. То, что должно пережить его падение, держат в транзакции базы.

## Exception Filters

Фильтр `when` решает, ловить ли исключение, ещё до того, как стек раскрутится. Допустим, платёжный шлюз временно недоступен, и `OrdersController.Create` ловит только ответ 503, чтобы попросить клиента повторить позже:

```csharp
// OrdersController.Create
catch (HttpRequestException ex) when (ex.StatusCode == HttpStatusCode.ServiceUnavailable)
{
    return StatusCode(503); // клиент повторит позже
}
```

Исключение бросил `PaymentClient`, а внутри него и в `OrderService` есть свои `finally`, но нет подходящего `catch`. Runtime действует в два прохода:

```mermaid
sequenceDiagram
    participant P as PaymentClient
    participant S as OrderService
    participant C as OrdersController
    P->>P: throw HttpRequestException
    Note over P,C: первый проход: поиск обработчика
    P->>P: catch нет
    P->>S: ищем выше
    S->>S: catch нет
    S->>C: ищем выше
    C->>C: when → true
    Note over P,C: второй проход: раскрутка
    P->>P: finally в PaymentClient
    S->>S: finally в OrderService
    C->>C: тело catch
```

Это и есть two-pass exception handling: первый проход идёт по стеку и вызывает фильтры, ничего не снимая. Второй проход начинается, только когда обработчик найден: он снимает frames, выполняет `finally` по дороге и передаёт управление в `catch`.

Отсюда главная польза фильтра. Если он вернул `false`, стек остался нетронутым, и исключение ищет обработчик дальше. Когда процесс в итоге падает, отладчик показывает место `throw` со всеми локальными переменными. Вариант `catch` + `if` + `throw;` стек уже раскрутил, и эта картина потеряна.

На том же построен приём с логированием: `catch (Exception ex) when (LogAndReturnFalse(ex))`. Метод пишет ошибку в лог и возвращает `false`, поэтому исключение не ловится, но попадает в лог с полным контекстом.

Есть и обратная сторона порядка: фильтр внешнего метода выполняется раньше, чем `finally` внутренних. Если `PaymentClient` в `finally` уменьшает счётчик активных платежей `_inFlight`, фильтр в контроллере ещё увидит его равным 1.

## Cost of Exceptions

Бросить исключение намного дороже, чем вернуть `false`. Runtime создаёт объект исключения, проходит стек дважды, собирает stack trace и выполняет все фильтры и `finally` по пути. В .NET 9 обработка исключений стала быстрее, но не бесплатной.

Пока исключение редкое, его цена не видна. Проблема появляется, когда исключение — нормальный исход. Возьмём импорт прайса, где в каждой десятой строке цена записана с ошибкой, например `"12,5O"` с буквой O вместо нуля:

```csharp
try { price = decimal.Parse(text); }           // ❌ FormatException на каждой плохой строке
catch (FormatException) { badRows++; continue; }

if (!decimal.TryParse(text, out price))        // ✅ просто false
{ badRows++; continue; }
```

`TryParse` — это Try-pattern: метод возвращает `bool` и кладёт результат в `out`-параметр. Так же устроен `Dictionary.TryGetValue`.

Для бизнес-отказа есть третий путь. `OrderService.Place` при отклонённой карте возвращает `OrderResult.Declined` вместо того, чтобы бросать исключение, — это тип результата.

| Способ | Когда подходит | Цена неудачи |
|---|---|---|
| Исключение | ошибка редкая и неожиданная: упала база, баг в коде | объект, два прохода по стеку, stack trace |
| Try-метод | плохой ввод — обычное дело | `false`, без аллокации |
| Тип результата (`OrderResult.Declined`) | отказ — часть бизнес-логики | обычный `return` |

На горячем пути разница заметна в профиле: сервис, который бросает исключение на каждый невалидный запрос, тратит на это процессор, а логи забиваются одинаковыми stack trace. `dotnet-counters` показывает, сколько исключений произошло в процессе, и рост этого числа — первый признак.

## Unhandled Exceptions

Исключение, которое никто не поймал, завершает весь процесс. Например, фоновая задача в `ThreadPool.QueueUserWorkItem` бросила `NullReferenceException`, и `catch` на её пути нет. Runtime дойдёт до начала потока, никого не найдёт и остановит приложение вместе со всеми активными запросами.

Но многие хосты ставят свой `catch` на верхушке стека, поэтому результат зависит от того, где исключение вылетело:

| Где исключение никто не поймал | Что происходит |
|---|---|
| `Main`, свой `Thread`, work item в Thread Pool | процесс завершается |
| Обработка запроса в ASP.NET Core | если нет middleware обработки ошибок, сервер отвечает `500`; процесс живёт |
| `BackgroundService.ExecuteAsync` | начиная с .NET 6 ошибка пишется в лог, host останавливается |

С `BackgroundService` это частый сюрприз: одна необработанная ошибка в фоновом обработчике останавливает весь сервис. Поэтому цикл внутри `ExecuteAsync` обычно оборачивают в `try/catch` и логируют каждую итерацию.

`AppDomain.CurrentDomain.UnhandledException` процесс не спасает. Это последний шанс записать ошибку в лог, после которого приложение всё равно завершится. `StackOverflowException` не доходит и сюда: процесс падает сразу.

## Swallowed Exceptions

В сервисе заказов репозиторий когда-то написали «надёжно»:

```csharp
public Order? FindOrder(int id)
{
    try { return _db.Orders.Find(id); }
    catch (Exception) { return null; } // ❌ любая ошибка превращается в «не найдено»
}
```

Ночью база недоступна десять минут. Каждый запрос получает `SqlException`, репозиторий молча возвращает `null`, и API отвечает клиентам `404 Not Found`. Ошибок в логе нет, алерт на рост `500` молчит, а о проблеме узнают из жалоб в поддержку.

Лечат тем, что ловят только то, что умеют обработать. Отсутствие заказа здесь и так выражено `null` из `Find`, поэтому `try/catch` не нужен вовсе. Тогда исключение долетит до верхнего обработчика, превратится в `500` и попадёт в мониторинг.

У `catch (Exception)` есть и вторая ловушка: он ловит `OperationCanceledException`. Клиент закрыл вкладку, запрос отменился, а в логе появилась ошибка. Если широкий `catch` всё же нужен, отмену пропускают фильтром: `catch (Exception ex) when (ex is not OperationCanceledException)`.

## Key Takeaways

- Исключение поднимается по стеку до первого подходящего `catch`; `catch` пишут от частного типа к общему.
- Argument-исключения сообщают о баге вызывающего кода и не ловятся; своё исключение заводят, когда его будут ловить отдельно.
- `throw;` сохраняет stack trace, `throw ex;` начинает его заново; `ExceptionDispatchInfo` бросает позже без потери стека.
- `finally` выполняется при любом выходе из `try`, но не при `FailFast`, переполнении стека и убийстве процесса.
- Фильтр `when` работает в первом проходе, до раскрутки стека, поэтому false-фильтр оставляет стек нетронутым.
- Исключения дорогие: ожидаемый отказ возвращают Try-методом или типом результата.
- Необработанное исключение завершает процесс; ASP.NET Core превращает его в `500`, а `BackgroundService` останавливает host.
- Широкий `catch` с `return null` прячет аварии и ловит отмену запроса.

## Questions

> [!qard]- Чем `throw;` отличается от `throw ex;`?
> `throw;` бросает то же исключение дальше и сохраняет stack trace до исходного `throw`. `throw ex;` начинает stack trace с текущего метода, и место ошибки теряется.

> [!qard]- Когда `finally` не выполняется?
> Когда процесс завершается мгновенно: `Environment.FailFast`, `StackOverflowException`, процесс убили снаружи. После `return` и исключения `finally` выполняется.

> [!qard]- Чем фильтр `when` лучше `catch` с `if` и `throw;` внутри?
> Фильтр выполняется до раскрутки стека. Если он вернул `false`, стек нетронут, и отладчик покажет место `throw` с локальными переменными.

> [!qard]- Почему исключениями не управляют обычным потоком программы?
> Бросок исключения создаёт объект, проходит стек дважды и собирает stack trace. Для частого ожидаемого отказа есть Try-методы и тип результата.

> [!qard]- Что будет, если `finally` бросит исключение?
> Новое исключение заменит то, которое летело, и исходная ошибка пропадёт. Поэтому из `finally` не бросают.

> [!qard]- Что будет с процессом при необработанном исключении?
> В своём потоке или Thread Pool процесс завершится. В ASP.NET Core на исключение запроса отвечают `500`, и процесс живёт. `BackgroundService` начиная с .NET 6 пишет ошибку в лог и останавливает host.

> [!qard]- Можно ли спасти процесс через `AppDomain.UnhandledException`?
> Нет. Событие даёт только записать ошибку в лог, после чего процесс всё равно завершится.

> [!qard]- Когда заводить своё исключение?
> Когда вызывающий код будет ловить именно этот случай, например `PaymentDeclinedException` с причиной отказа. Для неверных аргументов и неподходящего состояния хватает стандартных типов.

## References

- [Exception-handling statements — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/exception-handling-statements)
- [Exceptions — C# language specification](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/exceptions)
- [Best practices for exceptions — .NET](https://learn.microsoft.com/en-us/dotnet/standard/exceptions/best-practices-for-exceptions)
- [Exceptions in managed threads — .NET](https://learn.microsoft.com/en-us/dotnet/standard/threading/exceptions-in-managed-threads)
- [AppDomain.UnhandledException Event](https://learn.microsoft.com/en-us/dotnet/api/system.appdomain.unhandledexception)
- [What's new in .NET 9 runtime: Faster exceptions](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/runtime#faster-exceptions)
- [ASP.NET Core Best Practices: Minimize exceptions](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices#minimize-exceptions)
- [Handle errors in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/error-handling)
- [.NET 6 breaking change: Exception handling in hosting](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/6.0/hosting-exception-handling)
- [CA2200: Rethrow to preserve stack details](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2200)
