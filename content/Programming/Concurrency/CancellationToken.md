---
publish: true
title: CancellationToken
created: 2026-12-10
modified: 2026-12-14T15:41:38.142Z
published: 2026-12-14T15:41:38.142Z
tags:
  - async
  - cancellation
  - concurrency
  - aspnet-core
summary: "Кооперативная отмена в .NET: CancellationTokenSource подаёт сигнал, CancellationToken его читает, и метод сам решает остановиться."
status: done
order: 10
prereqs:
  - "[[Async and Await]]"
---

> [!summary]
> Отмена в .NET кооперативная: `CancellationTokenSource` подаёт сигнал, `CancellationToken` его читает, и метод сам решает остановиться.
> Без токена сервер доделывает работу, которую клиент уже не ждёт.

## Cooperative Cancellation

**Что происходит с запросом на сервере, если клиент закрыл вкладку?**

Если отмену никто не передал, запрос продолжает работать до конца. Пользователь пять раз перезагрузил страницу отчёта по заказам. Без отмены сервер пять раз строит один и тот же тяжёлый отчёт, и четыре из них никто не увидит.

Отмена в .NET кооперативная. Убить работающий метод снаружи нельзя: `Thread.Abort` на .NET Core и .NET 5+ бросает `PlatformNotSupportedException`. Прерывать чужой поток опасно: неизвестно, какой код успел выполниться, а какой нет. Могут не выполниться static constructors и не освободиться ресурсы. Поэтому метод сам замечает запрос на отмену и сам решает, как аккуратно остановиться.

У отмены две роли, и у каждой свой тип:

| | `CancellationTokenSource` | `CancellationToken` |
|---|---|---|
| У кого | у того, кто отменяет | у того, кого отменяют |
| Что умеет | `Token`, `Cancel()`, `CancelAfter()` | `IsCancellationRequested`, `ThrowIfCancellationRequested()`, `Register()` |
| Что это | класс, `IDisposable` | `readonly struct` |

Токен начать отмену не может. Когда владелец источника вызывает `Cancel`, `IsCancellationRequested` становится `true` на каждой копии токена.

Отмена одноразовая: `IsCancellationRequested` уже не вернётся в `false`, и отменённый токен повторно не используют. `TryReset` (.NET 6+) сбрасывает только источник, который ещё не отменяли.

## Passing and Checking the Token

**Метод принял `CancellationToken`. Значит ли это, что он остановится?**

Нет. Сам токен ничего не прерывает. I/O-методы (EF Core, `HttpClient`, `Stream`) проверяют его внутри, поэтому метод обязан передать токен дальше, до самого низа цепочки.

```csharp
// ❌ BAD: токен принят, но не передан — запрос к базе идёт до конца
List<Order> orders = await _db.Orders.Where(o => o.OrderDate >= from).ToListAsync();

// ✅ GOOD: токен дошёл до I/O-вызова
List<Order> orders = await _db.Orders.Where(o => o.OrderDate >= from).ToListAsync(ct);
```

Дальше решает провайдер базы. EF Core передаёт токен провайдеру, а тот может его учесть или нет. Npgsql 5.0+ сначала просит PostgreSQL отменить запущенную команду. Если это не удалось быстро, он закрывает соединение и бросает исключение.

В CPU-цикле I/O нет, и метод проверяет токен сам:

```csharp
foreach (Order order in orders)
{
    ct.ThrowIfCancellationRequested();   // бросит OperationCanceledException, если клиент ушёл
    report.Add(Summarize(order));
}
```

`ThrowIfCancellationRequested` бросает `OperationCanceledException`, внутри которого лежит этот токен. Проверка дешёвая, а частоту выбирает разработчик. Если внутренний цикл очень быстрый, токен проверяют раз на итерацию внешнего.

`IsCancellationRequested` нужен, когда остановиться надо без исключения: например, сохранить уже посчитанную часть. Цена такая: задача, которая просто вернулась, завершается `RanToCompletion` (задача выглядит успешной), а не `Canceled`.

Токен по соглашению — последний параметр с именем `cancellationToken`, часто . `default` равен `CancellationToken.None`, а такой токен отменить нельзя. Analyzer CA2016 находит вызовы, куда токен можно было передать, но не передали. Правило срабатывает, только если токен — последний параметр и у вашего метода, и у вызываемого.

## Request Token in ASP.NET Core

**Откуда в эндпоинте берётся токен и когда он срабатывает?**

Токен запроса — `HttpContext.RequestAborted`. Он срабатывает, когда обрывается соединение, по которому пришёл запрос. В minimal API параметр `CancellationToken` привязывается к нему сам:

```csharp
app.MapGet("/reports/orders", async (DateOnly from, OrderReportService reports, CancellationToken ct) =>
    Results.Ok(await reports.BuildAsync(from, ct)));   // ct — это HttpContext.RequestAborted
```

Это не таймаут. По умолчанию ASP.NET Core не ограничивает время обработки запроса, и медленный, но живой клиент токен не отменит. Исключение — middleware request timeouts (ASP.NET Core 8.0+) с явно настроенным лимитом: по таймауту он тоже отменяет `RequestAborted`. Если приложение не ответило само, клиент получит 504.

У фоновых сервисов свой токен. `stoppingToken` в `BackgroundService.ExecuteAsync` срабатывает, когда host вызывает `StopAsync`. Если `ExecuteAsync` не завершится быстро, сервис остановят неаккуратно, по shutdown timeout. Этот же токен передают в `PeriodicTimer.WaitForNextTickAsync`; подробности — в [[Timers]] и [[Graceful Shutdown]].

## Timeouts and Linked Tokens

**Как дать платёжному шлюзу 5 секунд и при этом не потерять отмену от клиента?**

Нужен один токен, который срабатывает по любой из двух причин. Его даёт связанный источник:

```csharp
// Таймаут 5 с на платёж поверх токена запроса
public async Task<PaymentResult> ChargeAsync(Payment payment, CancellationToken requestCt)
{
    using var cts = CancellationTokenSource.CreateLinkedTokenSource(requestCt);
    cts.CancelAfter(TimeSpan.FromSeconds(5));
    return await _paymentGateway.ChargeAsync(payment, cts.Token);
}
```

Связанный источник отменяется, когда отменён любой из исходных токенов. Его можно отменить и отдельно, своим `Cancel`. `CancelAfter` запускает отсчёт прямо в момент вызова, а повторный вызов отсчёт сбрасывает. `new CancellationTokenSource(TimeSpan)` запускает тот же отсчёт в конструкторе.

`CancellationTokenSource` — `IDisposable`, отсюда `using`. Связанный источник регистрирует callback на родительском токене, и снимает его только `Dispose`. Без `Dispose` долгоживущий родитель (`stoppingToken`) держит в памяти каждый созданный linked source.

У самого `HttpClient.Timeout` по умолчанию 100 секунд, и из двух таймаутов срабатывает меньший.

Две причины отмены сходятся в одном токене:

```mermaid
flowchart LR
    R["requestCt<br/>клиент закрыл вкладку"] --> L["linked CTS"]
    T["CancelAfter 5 s<br/>шлюз молчит"] --> L
    L -->|cts.Token| G["_paymentGateway.ChargeAsync"]
    G -->|токен отменён| E["OperationCanceledException"]
```

## Handling OperationCanceledException

**Как отличить, что запрос отменил клиент, а не сработал таймаут?**

Сначала — чем заканчивается отмена:

- Код, который ждал отменённую задачу через `await`, получает `OperationCanceledException` или его наследника. `TaskCanceledException` — такой наследник, поэтому ловят базовый тип. `Wait()` вместо `await` бросит `AggregateException` с `TaskCanceledException` внутри.
- Если `OperationCanceledException` вылетело из `async`-метода, его задача становится `Canceled`, а не `Faulted`, какой бы токен ни лежал в исключении. У `Task.Run(action, ct)` правило строже, оно разобрано в [[Task and TaskScheduler]].
- `HttpClient` и при отмене токена, и по таймауту бросает `OperationCanceledException`. На .NET 5+ при таймауте внутри лежит `TimeoutException`.

Причину различают по токену: проверяют, какой из них отменён.

```csharp
try
{
    return await ChargeAsync(payment, requestCt);
}
catch (OperationCanceledException) when (requestCt.IsCancellationRequested)
{
    // клиент ушёл: это не error, отвечать уже некому
    _logger.LogInformation("Client left during payment for {OrderId}", payment.OrderId);
    throw;
}
catch (OperationCanceledException ex)
{
    // requestCt не отменён, значит сработал свой таймаут 5 с: шлюз не ответил
    _logger.LogError(ex, "Payment gateway timeout for {OrderId}", payment.OrderId);
    throw;
}
```

Общий `catch (Exception)` вокруг кода с токеном должен пропускать отмену: `catch (Exception ex) when (ex is not OperationCanceledException)`.

## Register Callbacks

**Как отменить операцию, API которой не принимает `CancellationToken`?**

Зарегистрировать на токене callback, который остановит операцию своим способом. Пусть старый SDK службы доставки умеет только `Abort()`:

```csharp
using CancellationTokenRegistration registration = ct.Register(() => _labelClient.Abort());
ShippingLabel label = await _labelClient.PrintLabelAsync(shipment);   // токена в этом API нет
```

`Register` возвращает `CancellationTokenRegistration`, и его `Dispose` снимает callback; отсюда `using`. Если токен уже отменён, callback выполнится сразу и синхронно, внутри `Register`. Исключение из callback вылетит из того же `Register`.

Callback должен быть быстрым. Он выполняется синхронно, и `Cancel()` не вернёт управление, пока callback не закончит. `Dispose` регистрации ждёт, пока уже запущенный callback закончит. Если поток держит lock и вызывает `Dispose`, а callback ждёт этот же lock — оба потока стоят: deadlock.

## Pitfalls & Trade-offs

1. **Токен принят, но не передан.** Сигнатура обещает отмену, а ни один вызов внутри метода токен не получает.
   CA2016 по умолчанию включён только как suggestion в IDE, а не как build warning, и сборку не ломает.
   Явный `default` или `CancellationToken.None` глушит правило. Поэтому `ToListAsync(default)` проходит ревью как осознанное решение, хотя отмена так же потеряна.

2. **Отмена как ошибка.** `catch (Exception)` с `LogError` пишет каждую закрытую вкладку как error, и алерты срабатывают на обычное поведение клиентов.
   Обратная крайность — проглотить `OperationCanceledException` и вернуть результат. Метод завершится успешно, и вызывающий код не узнает, что отчёт не построен.

3. **`Dispose` раньше времени.** `Dispose` у `CancellationTokenSource` можно вызывать только после того, как все остальные операции с источником закончены.
   `using var cts` в методе, который запускает задачу и не ждёт её, нарушает это правило: метод вышел, а задача ещё работает с токеном. `Dispose` уничтожает таймер `CancelAfter` и связь с родительским токеном: задача больше не получит отмену, а `Cancel()` бросит `ObjectDisposedException`.
   Dispose вызывают там, где задача уже завершилась: после её `await` или в `finally` внутри неё.

4. **Таймаут без отмены.** `Task.WhenAny(work, Task.Delay(5000))` или `work.WaitAsync(TimeSpan.FromSeconds(5))` (.NET 6+) только перестают ждать. `WaitAsync` вернёт задачу с `TimeoutException`, а сама операция может работать ещё долго.
   Исправление: передать токен в саму операцию.

5. **Trade-off: где перестать слушать токен.** Операция не обязана принимать отмену на любом шаге.
   Отмена экономит работу, которую никто не ждёт. Платишь тем, что операция может оборваться между двумя записями, уже после побочного эффекта.
   После point of no return (деньги списаны) токен клиента дальше не передают.

## In Production

Оформление заказа в магазине на PostgreSQL. Сначала списываем деньги, потом сохраняем заказ, и оба шага получают токен запроса.

```csharp
// ❌ BAD: один токен запроса на всё оформление
public async Task<Order> CheckoutAsync(Cart cart, CancellationToken ct)
{
    Order order = Order.FromCart(cart);
    PaymentResult payment = await _payments.ChargeAsync(order.Payment, ct);
    order.MarkPaid(payment.TransactionId);
    _db.Orders.Add(order);
    await _db.SaveChangesAsync(ct);   // клиент ушёл здесь → OperationCanceledException: деньги списаны, заказа нет
    return order;
}

// ✅ GOOD: после списания отмена клиента больше не слушается
public async Task<Order> CheckoutAsync(Cart cart, CancellationToken ct)
{
    Order order = Order.FromCart(cart);
    // order.Id — idempotency key: повтор запроса не спишет деньги второй раз
    // point of no return: после этого вызова деньги списаны, дальше токен клиента не слушаем
    PaymentResult payment = await _payments.ChargeAsync(order.Payment, idempotencyKey: order.Id, ct);
    order.MarkPaid(payment.TransactionId);
    _db.Orders.Add(order);
    await _db.SaveChangesAsync(CancellationToken.None);
    return order;
}
```

Отмена во время самого `ChargeAsync` всё ещё возможна: шлюз списал, а ответ мы не получили. Повтор с тем же ключом идемпотентности шлюз узнает и второй раз не спишет; остаток ловит сверка.

Симптом: сверка с платёжным провайдером каждый день находит несколько платежей без заказов: соединение рвётся между списанием и `SaveChangesAsync`, и Npgsql отменяет `INSERT`.

Исправление в два шага. После списания заказ сохраняют с `CancellationToken.None` или с отдельным коротким таймаутом, не связанным с клиентом. Idempotency key защищает от двойного списания, когда клиент повторяет запрос.

## Questions

> [!qard]- Что такое `CancellationToken` и почему отмена в .NET кооперативная?
> Токен — `readonly struct`, через который метод узнаёт о запросе на отмену. Отменяет его владелец `CancellationTokenSource`.
> Снаружи метод не убить: `Thread.Abort` на .NET Core и .NET 5+ бросает `PlatformNotSupportedException`, а прерывание оставляло состояние приложения неизвестным.
> Цена модели: метод, который не проверяет токен и не передаёт его дальше, не остановится никогда.

> [!qard]- Клиент закрыл вкладку. Что нужно, чтобы запрос к базе на сервере остановился?
> В minimal API параметр `CancellationToken` привязан к `HttpContext.RequestAborted`. Его надо пронести по цепочке до `ToListAsync(ct)`.
> EF Core отдаёт токен провайдеру. Npgsql 5.0+ просит PostgreSQL отменить команду, а при неудаче рвёт соединение.
> Учтёт ли токен провайдер, зависит от провайдера: это проверяют в его документации.

> [!qard]- Как сделать таймаут на вызов внешнего сервиса и не потерять отмену запроса?
> `CreateLinkedTokenSource(requestCt)` плюс `CancelAfter(5 s)` и `cts.Token` в вызов. Связанный источник срабатывает, когда отменён любой из токенов.
> Источник — `IDisposable`, поэтому `using`.
> Если вызов идёт через `HttpClient`, учти его `Timeout` (100 с по умолчанию): сработает меньший из двух таймаутов.

> [!qard]- Как отличить отмену клиентом от таймаута? Что ловить: `TaskCanceledException` или `OperationCanceledException`?
> Ловят базовый `OperationCanceledException`: `TaskCanceledException` — его наследник, и `await` может бросить любой из них.
> Причину определяет фильтр `when (requestCt.IsCancellationRequested)`: ушёл клиент, это не error. Иначе сработал свой таймаут, и это сбой.
> У `HttpClient` на .NET 5+ при таймауте внутри исключения лежит `TimeoutException`.

> [!qard]- Эндпоинт должен за 200 мс получить ответ хотя бы от одного из N провайдеров цен. Как?
> Один linked source от токена запроса с `CancelAfter(200 ms)`, его токен — во все вызовы, затем `Task.WhenAny`.
> Когда победитель есть, `cts.Cancel()` останавливает проигравших: без токена внутри они работали бы дальше.
> Цикл: `WhenAny` по оставшимся; успешная — берём результат и `cts.Cancel()`; упавшая — убираем из списка и ждём дальше. Dispose источника — после того, как проигравшие завершились.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Async and Await]]. `await`, `Task` и композиция `WhenAll` / `WhenAny`, на которых держится отмена.
- [[Task and TaskScheduler]]. Состояние `Canceled` и правило совпадения токена у `Task.Run(action, ct)`.
- [[Timers]]. `PeriodicTimer` и `stoppingToken` в фоновом цикле.
- [[Background Services]] и [[Graceful Shutdown]]. Откуда берётся `stoppingToken` и сколько host ждёт остановки.
- [[Parallel Programming]]. `ParallelOptions.CancellationToken` и отмена PLINQ.
- [[Channels]] и [[Async Streams]]. Отмена чтения из канала и `IAsyncEnumerable`.
- [[Exceptions]]. Фильтры исключений `when`.
- [[HttpClient Factory]]. Таймауты исходящих HTTP-вызовов.

## References

- [Cancellation in managed threads (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads). The cooperative model, polling, linked sources, callbacks.
- [CancellationToken struct](https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtoken) and [CancellationTokenSource class](https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource). The two roles and `Dispose` rules.
- [CancellationToken.Register](https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtoken.register). Registration and synchronous callbacks.
- [Task cancellation (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/task-cancellation). `Canceled` vs `RanToCompletion`, the token-match rule.
- [Task-based Asynchronous Pattern](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/task-based-asynchronous-pattern-tap). Cancellation in TAP.
- [AsyncTaskMethodBuilder\<T> source (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncTaskMethodBuilderT.cs). OCE escaping an `async` method sets `Canceled`.
- [Thread.Abort](https://learn.microsoft.com/en-us/dotnet/api/system.threading.thread.abort). `PlatformNotSupportedException` on .NET Core and .NET 5+.
- [CA2016: Forward the CancellationToken parameter](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2016).
- [Minimal APIs parameter binding](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/parameter-binding) and [HttpContext.RequestAborted](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.httpcontext.requestaborted).
- [Request timeouts middleware in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/timeouts).
- [Background tasks with hosted services in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/hosted-services).
- [HttpClient.Timeout](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.timeout) and [HttpClient.GetAsync](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.getasync).
- [Async programming with EF Core](https://learn.microsoft.com/en-us/ef/core/miscellaneous/async) and [Npgsql 5.0 release notes](https://www.npgsql.org/doc/release-notes/5.0.html).
- [How do I cancel non-cancelable async operations? (.NET Blog)](https://devblogs.microsoft.com/dotnet/how-do-i-cancel-non-cancelable-async-operations/).
