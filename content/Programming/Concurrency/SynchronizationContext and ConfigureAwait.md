---
publish: true
title: SynchronizationContext and ConfigureAwait
created: 2026-12-10
modified: 2026-12-14T16:21:02.387Z
published: 2026-12-14T16:21:02.387Z
tags:
  - async
  - synchronization-context
  - configureawait
  - concurrency
summary: "SynchronizationContext решает, в какой поток вернётся метод после await, а ConfigureAwait(false) запрещает этот возврат. Отсюда deadlock от .Result в WPF и правило: в библиотеке ConfigureAwait(false) на каждом await, в коде приложения — нет."
status: done
order: 11
prereqs:
  - "[[Async and Await]]"
---

> [!summary]
> `SynchronizationContext` — объект, через который `await` возвращает continuation метода в «свой» поток, например на UI-поток WPF. `ConfigureAwait(false)` говорит `await` туда не возвращаться.
> Отсюда два практических вывода: почему `.Result` вешает WPF, но не ASP.NET Core, и где писать `ConfigureAwait(false)`.

## SynchronizationContext

**Где продолжится метод после `await` — и почему в обработчике кнопки после `await` можно обновить `TextBlock`?**

Сначала два термина. **UI thread** — единственный поток GUI-приложения, которому можно трогать контролы. **`SynchronizationContext`** — объект, который умеет отправить кусок кода обратно в «свой» поток; в GUI-приложении он пропускает только один кусок кода за раз.

Отправляет он через `Post`: метод ставит делегат в очередь и сразу возвращается, не дожидаясь выполнения. Контекст WPF похож на кассу с одним окном. Его `Post` вызывает `Dispatcher.BeginInvoke` и кладёт делегат в очередь `Dispatcher`, а UI-поток выполняет делегаты по одному, в порядке очереди.

`await` по умолчанию смотрит на `SynchronizationContext.Current`, а если его нет — на нестандартный `TaskScheduler.Current` (не `TaskScheduler.Default`; см. [[Task and TaskScheduler]]). Если контекст был, `await` его запоминает, и continuation метода уходит в него через `Post`. Поэтому после `await` в обработчике кнопки можно обновить `StatusText`: код вернулся на UI-поток.

Если контекста нет, continuation выполняется там, где завершилась задача, обычно на потоке пула. Как `await` ставит метод на паузу и продолжает его — в [[Async and Await]].

| Приложение | `SynchronizationContext.Current` |
|---|---|
| WPF | `DispatcherSynchronizationContext` |
| WinForms | `WindowsFormsSynchronizationContext` |
| Классический ASP.NET (.NET Framework) | `AspNetSynchronizationContext`: continuation-ы одного запроса выполняются по одному |
| ASP.NET Core (MVC, Web API, Minimal API) | нет |
| Blazor Server | свой контекст на каждый circuit: код компонента выполняется по одному |
| Console app | обычно `null` |

## The .Result Deadlock

**Почему `.Result` приводит к deadlock в WPF, но не в ASP.NET Core?**

`Deadlock` — ситуация, когда две стороны ждут друг друга и обе зависают навсегда. Общая картина — в [[Deadlocks]].

Deadlock по шагам:

1. `RefundButton_Click` на UI-потоке вызывает `RefundAsync(...)`. Метод доходит до `await` HTTP-запроса, запоминает UI-контекст и возвращает незавершённый `Task`.
2. Обработчик вызывает `.Result` и блокирует UI-поток.
3. HTTP-запрос завершается. Continuation ставится в очередь контекста, то есть на UI-поток.
4. UI-поток ждёт `.Result`, continuation ждёт UI-поток. Оба ждут друг друга вечно.

```csharp
// ❌ BAD: UI-поток заблокирован, а continuation внутри RefundAsync ждёт именно его
private void RefundButton_Click(object sender, RoutedEventArgs e)
    => StatusText.Text = _paymentClient.RefundAsync(_orderId).Result.Message;

// ✅ GOOD: async void допустим в обработчике; после await мы снова на UI-потоке
private async void RefundButton_Click(object sender, RoutedEventArgs e)
    => StatusText.Text = (await _paymentClient.RefundAsync(_orderId)).Message;
```

Те же четыре шага на диаграмме:

```mermaid
sequenceDiagram
    participant UI as UI thread
    participant R as RefundAsync
    participant H as HttpClient
    UI->>R: RefundAsync(orderId)
    R->>H: await PostAsync, UI-контекст запомнен
    R-->>UI: незавершённый Task
    UI->>UI: .Result блокирует поток
    H-->>R: ответ пришёл
    R->>UI: Post(continuation) в очередь Dispatcher
    Note over UI,R: UI-поток ждёт Task, continuation ждёт UI-поток
```

`GetAwaiter().GetResult()` не спасает. `.Result` заворачивает исключение в `AggregateException`, `GetAwaiter().GetResult()` бросает исходное. Но оба блокируют поток и оба дают тот же deadlock.

В классическом ASP.NET на .NET Framework свой `SynchronizationContext` был, и там тот же deadlock. В ASP.NET Core контекста нет: continuation идёт на свободный поток пула, и deadlock-а нет. Но заблокированный поток пула под нагрузкой ведёт к starvation, см. [[Thread Pool Starvation]].

Лечится deadlock отказом от `.Result`: `async` по всей цепочке, до обработчика. `ConfigureAwait(false)` — только смягчение.

## ConfigureAwait(false)

**Что на самом деле делает `ConfigureAwait(false)` — и что он не гарантирует?**

`ConfigureAwait(false)` значит «не возвращайся в захваченный контекст». `await` делает вид, что нет ни `SynchronizationContext`, ни нестандартного `TaskScheduler`. Continuation выполняется там, где завершилась задача, обычно на потоке пула. `ConfigureAwait(true)` — поведение по умолчанию, писать его явно незачем.

Он настраивает именно этот `await`, а не задачу и не метод. Поток он сам не переключает. Гарантия одна: continuation не поставят в очередь исходного контекста. Если задача уже была готова, паузы нет, и код после `await` остаётся на том же потоке; в WPF-обработчике это всё ещё UI-поток:

```csharp
// Внутри обработчика кнопки WPF. Cache hit: GetAsync вернул уже завершённый Task<decimal>
decimal price = await _priceCache.GetAsync(_productId).ConfigureAwait(false);
// Задача уже готова: паузы нет, мы всё ещё на UI-потоке
```

Поэтому `ConfigureAwait(false)` только на первом `await` метода не хватает. Если та задача была готова, метод остаётся в UI-контексте, и следующий `await` без `ConfigureAwait(false)` снова захватит контекст. Метод библиотеки, вызванный с UI-потока, тоже стартует в UI-контексте, поэтому каждый его `await` тоже должен иметь `ConfigureAwait(false)`. Deadlock из прошлого раздела исчезает, только когда `ConfigureAwait(false)` стоит на каждом `await` цепочки.

Есть и выигрыш в скорости. Постановка continuation в очередь контекста стоит дороже прямого вызова, а `ConfigureAwait(false)` её убирает. UI-поток не тратит время на continuation-ы библиотечного кода.

(.NET 8+) `ConfigureAwait(ConfigureAwaitOptions.ForceYielding)` заставляет `await` уйти с потока даже на уже готовой задаче; `ConfigureAwaitOptions.None` — то же, что `ConfigureAwait(false)`.

## Library vs App Code

**Нужен ли `ConfigureAwait(false)` в ASP.NET Core?**

Правило: в коде приложения `ConfigureAwait(false)` не пишут, в библиотеке общего назначения пишут.

Обработчику кнопки WPF контекст нужен: после `await` он трогает контролы. В коде приложения ASP.NET Core вне Blazor контекста нет, поэтому `ConfigureAwait(false)` там ничего не меняет и только добавляет шум. Миф «в .NET Core `ConfigureAwait(false)` не нужен» верен только для кода приложения; библиотеке он нужен так же, как на .NET Framework.

Общий пакет `PaymentClient` вызывают и из WPF-бэкофиса, и из ASP.NET Core checkout-сервиса. Библиотека не знает, есть ли у вызывающего контекст. Поэтому она пишет `ConfigureAwait(false)` на каждом `await`.

Анализатор CA2007 «Do not directly await a Task» находит `await` без `ConfigureAwait`. По умолчанию он выключен; его включают в проектах библиотек и подавляют в коде приложения.

## ExecutionContext and AsyncLocal

**Пропадёт ли `CorrelationId` в `AsyncLocal` после `ConfigureAwait(false)`?**

Нет: это два разных контекста. `SynchronizationContext` решает, **где** выполнится continuation. `ExecutionContext` — контейнер ambient-данных (данные, видимые всему асинхронному потоку вызовов без передачи параметром), например значений `AsyncLocal<T>`; он решает, **что** код увидит.

`ExecutionContext` течёт через `await` всегда, с `ConfigureAwait(false)` или без. `SynchronizationContext` не течёт: `await` его захватывает и делает в него `Post`.

Middleware checkout-сервиса кладёт `CorrelationId` в `AsyncLocal<string?>`, а `PaymentClient` пишет его в лог после `await` с `ConfigureAwait(false)`:

```csharp
public static class Correlation
{
    public static readonly AsyncLocal<string?> Id = new();
}

// Middleware, до вызова next:
Correlation.Id.Value = "ord-42";

// PaymentClient.ChargeAsync:
// content, ct — параметры ChargeAsync
using HttpResponseMessage response = await _http
    .PostAsync("charges", content, ct)
    .ConfigureAwait(false);
_logger.LogInformation("Charged {CorrelationId}", Correlation.Id.Value);
// CorrelationId всё ещё "ord-42": ExecutionContext приехал вместе с continuation
```

На том же механизме стоит `IHttpContextAccessor`: стандартный `HttpContextAccessor` хранит `HttpContext` в статическом `AsyncLocal`.

## Pitfalls & Trade-offs

1. **UI после `ConfigureAwait(false)`.** Совет «всегда пиши `ConfigureAwait(false)`» скопировали в WPF-обработчик. Если `RefundAsync` к моменту `await` ещё не завершился, код после `await` продолжается на потоке пула, и WPF бросает `InvalidOperationException`: «The calling thread cannot access this object because a different thread owns it». Если задача уже готова, тот же код работает, поэтому баг плавающий.
   ```csharp
   await _paymentClient.RefundAsync(_orderId).ConfigureAwait(false);
   StatusText.Text = "Возврат оформлен"; // ❌ InvalidOperationException: не UI-поток
   ```

2. **`Task.Run(...).Result` как «починка» deadlock-а.** Лямбда в `Task.Run` выполняется на потоке пула, где `SynchronizationContext.Current == null`. `await` внутри `RefundAsync` не захватывает UI-контекст, и цикла ожидания нет. Выигрыш: deadlock ушёл без правки библиотеки. Плата: UI-поток заблокирован на весь HTTP-вызов, окно висит, а ошибка приходит в обёртке `AggregateException`.
   ```csharp
   var result = Task.Run(() => _paymentClient.RefundAsync(_orderId)).Result; // ❌ deadlock-а нет, но окно висит
   ```

3. **Trade-off: `ConfigureAwait(false)` на каждом `await` библиотеки.** Выигрыш: вызывающий код, который блокируется на `.Result`, не ловит deadlock, а continuation-ы не ходят через очередь UI-потока. Плата: шум в каждой строке с `await` и постоянная дисциплина; без CA2007 пропуск заметят только по зависанию. Блокировку в вызывающем коде это не убирает, а только делает безопасной от deadlock-а.

4. **`AsyncLocal`, присвоенный в вызываемом методе, теряется у вызывающего.** Async-метод при выходе восстанавливает `ExecutionContext` вызывающего, чтобы ambient-данные не утекали наружу. Значения текут только вниз по вызовам.
   ```csharp
   await SetTenantAsync(tenantId);
   string? tenant = Tenant.Value; // null: значение осталось в ExecutionContext метода SetTenantAsync
   ```
   Исправление: присваивать значение в вызывающем коде, например в middleware, до вызова вниз.

## In Production

Общий NuGet-пакет `PaymentClient`. В WPF-бэкофисе есть старый синхронный интерфейс `IRefundStatusProvider.GetStatus()`; в этом релизе его нельзя сделать асинхронным, поэтому реализация зовёт `GetRefundStatusAsync(...).Result`. Симптом: по кнопке «Проверить статус» окно зависает навсегда, процессор не нагружен, а в дампе UI-поток стоит в `.Result`.

```csharp
// ❌ BAD: оба await захватывают UI-контекст вызывающего
public async Task<RefundStatus?> GetRefundStatusAsync(string orderId, CancellationToken ct = default)
{
    using HttpResponseMessage response = await _http
        .PostAsync("refunds/status", JsonContent.Create(new RefundStatusRequest(orderId)), ct);
    response.EnsureSuccessStatusCode();
    return await response.Content.ReadFromJsonAsync<RefundStatus>(ct);
}
```

```csharp
// ✅ GOOD: ConfigureAwait(false) на каждом await, включая чтение тела ответа
public async Task<RefundStatus?> GetRefundStatusAsync(string orderId, CancellationToken ct = default)
{
    using HttpResponseMessage response = await _http
        .PostAsync("refunds/status", JsonContent.Create(new RefundStatusRequest(orderId)), ct)
        .ConfigureAwait(false);
    response.EnsureSuccessStatusCode();
    return await response.Content.ReadFromJsonAsync<RefundStatus>(ct).ConfigureAwait(false);
}
```

После выпуска новой версии пакета зависание пропало у всех клиентов, которые блокируются на этом методе. Это смягчение: бэкофис всё равно замирает на время HTTP-вызова, пока `IRefundStatusProvider` не станет асинхронным.

## Questions

> [!qard]- Что такое `SynchronizationContext` и в каких приложениях он есть?
> Это объект, через который `await` возвращает continuation в нужную среду: `await` запоминает `SynchronizationContext.Current`, а потом вызывает у него `Post`.
> В WPF и WinForms за ним стоит очередь UI-потока, в классическом ASP.NET — контекст запроса.
> В ASP.NET Core вне Blazor и в консольном приложении его нет. Поэтому одна и та же библиотека ведёт себя по-разному в разных хостах.

> [!qard]- Почему `.Result` вешает WPF, но не ASP.NET Core — и почему в Core его всё равно нельзя?
> В WPF continuation ждёт свободного UI-потока, а UI-поток стоит в `.Result` и ждёт continuation.
> В ASP.NET Core контекста нет: continuation берёт любой свободный поток пула, цикла ожидания нет.
> Но каждый `.Result` держит поток пула всё время ожидания, и под нагрузкой потоки кончаются — это starvation. Лечение одно: `async` по всей цепочке.

> [!qard]- Что гарантирует `ConfigureAwait(false)`, а что нет?
> Гарантирует одно: continuation не отправят в захваченный контекст или нестандартный планировщик.
> Смену потока он не гарантирует: на уже готовой задаче паузы нет, и код идёт дальше на том же потоке.
> Поэтому от deadlock-а он защищает, только если стоит на каждом `await` цепочки, которая может начаться на UI-потоке.

> [!qard]- Нужен ли `ConfigureAwait(false)` в ASP.NET Core?
> В коде приложения ASP.NET Core вне Blazor нет: контекста нет, и вызов ничего не меняет.
> В библиотеке да: она не знает своего хоста, и тот же пакет может вызвать WPF-приложение через `.Result`.
> Цена — шум на каждом `await`; следить за ним помогает CA2007, включённый только в проектах библиотек.

> [!qard]- Чем `ExecutionContext` отличается от `SynchronizationContext`? Теряется ли `AsyncLocal` после `ConfigureAwait(false)`?
> `SynchronizationContext` отвечает на вопрос «где выполнить continuation», `ExecutionContext` — «какие ambient-данные он увидит».
> `ConfigureAwait(false)` отключает только первое: `AsyncLocal<T>` едет через любой `await`, и `CorrelationId` не теряется.
> Ограничение: значение течёт вниз, но не обратно. Присвоение внутри вызванного async-метода вызывающий не увидит.

## Related

- [[Async and Await]] — как `await` ставит метод на паузу и продолжает его.
- [[Thread Pool Starvation]] — sync over async в ASP.NET Core под нагрузкой.
- [[Deadlocks]] — общая картина взаимных блокировок.
- [[Task and TaskScheduler]] — `TaskScheduler.Current` и свои планировщики.
- [[Async State Machine]] — как builder подписывает continuation и переносит `ExecutionContext`.
- [[Threads and the Thread Pool]] — откуда берутся потоки пула для continuation.

## References

- [ConfigureAwait FAQ (.NET Blog)](https://devblogs.microsoft.com/dotnet/configureawait-faq/). Что захватывает `await`, что гарантирует `ConfigureAwait(false)`, правило для библиотек, миф про .NET Core.
- [ExecutionContext and SynchronizationContext (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/executioncontext-synchronizationcontext). Захват контекста, `Post`, чем отличаются два контекста.
- [SynchronizationContext Class (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.synchronizationcontext). `Post` и `Send`.
- [It's All About the SynchronizationContext (MSDN Magazine)](https://learn.microsoft.com/en-us/archive/msdn-magazine/2011/february/msdn-magazine-parallel-computing-it-s-all-about-the-synchronizationcontext). Контексты WPF, WinForms и классического ASP.NET.
- [How Async/Await Really Works in C# (.NET Blog)](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/). Правило захвата в коде runtime, восстановление `ExecutionContext`.
- [CA2007: Do not directly await a Task (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2007). Анализатор для библиотек.
- [Task.ConfigureAwait (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.configureawait). Перегрузки и `ConfigureAwaitOptions`.
- [Async Guidance (AspNetCoreDiagnosticScenarios)](https://github.com/davidfowl/AspNetCoreDiagnosticScenarios/blob/master/AsyncGuidance.md). Sync over async, `Task.Run(...).Result`.
- [AsyncLocal<T> (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.asynclocal-1). Ambient-данные асинхронного потока управления.
