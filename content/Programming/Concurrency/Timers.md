---
publish: true
title: Timers
created: 2026-12-10
modified: 2026-12-15T15:32:59.888Z
published: 2026-12-15T15:32:59.888Z
tags:
  - timers
  - async
  - background-jobs
summary: System.Threading.Timer сам вызывает callback на потоке пула, и вызовы могут перекрываться; PeriodicTimer — async-цикл ждёт тик, перекрытий нет. На сервере периодическая работа живёт в BackgroundService.
status: done
order: 18
prereqs:
  - "[[Threads and the Thread Pool]]"
  - "[[Async and Await]]"
---

> [!summary]
> Таймер вызывает ваш код через заданное время или с заданным периодом. `System.Threading.Timer` сам запускает callback на потоке пула, и два запуска могут идти одновременно. `PeriodicTimer` устроен наоборот: ваш async-цикл ждёт следующий тик, поэтому запуски не перекрываются.
> От выбора таймера зависят дубли в фоновых задачах, падение процесса из-за одного исключения и корректная остановка сервиса.

## Timer Types

В .NET есть `System.Threading.Timer`, `System.Timers.Timer`, `PeriodicTimer` и просто `Task.Delay` в цикле. Что брать для фоновой задачи на сервере?

Таймеры отличаются тем, кто кого вызывает:

- **Push** — таймер сам вызывает ваш код на потоке Thread Pool. Момент запуска решает таймер.
- **Pull** — ваш async-цикл ждёт следующий тик и сам решает, когда работать.

| Type | Model | Where your code runs | When to use |
|---|---|---|---|
| `System.Threading.Timer` | push | callback на потоке пула | короткие синхронные callbacks, библиотечный код |
| `System.Timers.Timer` | push | событие `Elapsed` на потоке пула, если `SynchronizingObject` равен `null` | старый компонентный код |
| `PeriodicTimer` (.NET 6+) | pull | ваш цикл после `await WaitForNextTickAsync` | периодическая async-работа |
| цикл с `Task.Delay` | pull | ваш цикл | нужна пауза _между_ запусками |

`System.Timers.Timer` молча глотает исключения синхронных обработчиков `Elapsed`. Исключение из async-обработчика с `await` он не глотает: оно вылетает наружу.

UI-таймеры (WinForms `Timer`, `DispatcherTimer`) работают на UI-потоке и к серверу не относятся. Для нового серверного кода мой выбор по умолчанию — `PeriodicTimer`.

## System.Threading.Timer

Где выполняется callback `System.Threading.Timer` и что случится, если в нём вылетит исключение?

Callback выполняется не на потоке, который создал таймер, а на потоке пула. При создании задают `dueTime` — паузу до первого запуска — и `period` — паузу между следующими. `Change` меняет оба значения, а `Timeout.InfiniteTimeSpan` в `period` отключает повторы.

`OutboxPublisher` публикует события заказов из outbox (таблица событий, которые ещё надо отправить в broker) каждые 5 секунд:

```csharp
public sealed class OutboxPublisher : IDisposable
{
    private readonly ILogger<OutboxPublisher> _logger;
    private readonly Timer _timer; // поле держит таймер, пока жив OutboxPublisher

    public OutboxPublisher(ILogger<OutboxPublisher> logger)
    {
        _logger = logger;
        // dueTime = 0: первый запуск сразу; period = 5 с: дальше каждые 5 секунд
        _timer = new Timer(PublishPending, null, TimeSpan.Zero, TimeSpan.FromSeconds(5));
    }

    private void PublishPending(object? state)
    {
        // callback выполнится на потоке пула, не на этом
        try { PublishBatch(); }
        catch (Exception ex) { _logger.LogError(ex, "Outbox publish failed"); }
    }

    private void PublishBatch() { /* читает outbox и отправляет события в broker */ }

    public void Dispose() => _timer.Dispose();
}
```

Поток пула общий, поэтому callback должен быть коротким и не блокировать его ([[Thread Pool Starvation]]).

Исключение, которое никто не поймал на потоке пула, завершает процесс. Поэтому тело callback всегда в `try/catch` с логированием.

Таймер должен лежать в поле живого объекта. Активный таймер сам себя от GC не защищает; история про таймер в локальной переменной `Main` — в [[Garbage Collection]]. Обратная сторона: lambda-callback, захватившая `this`, держит владельца живым, пока жив делегат — см. [[Memory Leaks]].

`Dispose()` не гарантирует, что callbacks закончились: уже поставленные в очередь пула ещё выполнятся. Дождаться их можно через `Dispose(WaitHandle)` или `await DisposeAsync()` (.NET Core 3.0+).

## Overlapping Callbacks

Outbox опрашивается раз в 5 секунд, а публикация под нагрузкой заняла 8. Сколько копий callback сейчас работает?

Две. `Timer` срабатывает по своему расписанию и не ждёт конца предыдущего callback. Если callback дольше интервала, следующий запускается параллельно на другом потоке пула. То же бывает, когда пул занят и callback встал в очередь несколько раз.

```mermaid
sequenceDiagram
    participant T as Timer
    participant P1 as Pool thread 1
    participant P2 as Pool thread 2
    T->>P1: 0 s: PublishPending
    T->>P2: 5 s: PublishPending
    Note over P1,P2: 5–8 s: обе копии читают одни и те же строки outbox
    P1-->>T: 8 s: done
```

Два поллера читают одни и те же строки outbox и публикуют событие дважды. Общие поля без lock дают [[Race Conditions]].

Защита для push-таймера — **one-shot**. С `period = InfiniteTimeSpan` таймер срабатывает один раз. Callback сам взводит следующий запуск через `Change`. Если таймер успели уничтожить, `Change` бросает `ObjectDisposedException`. Цена: интервал превращается в паузу _после_ работы, и расписание съезжает.

Следующий запуск взводится в `finally`, когда текущий уже закончился:

```csharp
private static readonly TimeSpan Interval = TimeSpan.FromSeconds(5);

public OutboxPublisher(ILogger<OutboxPublisher> logger)
{
    _logger = logger;
    // period = InfiniteTimeSpan: таймер сработает ровно один раз
    _timer = new Timer(PublishPending, null, Interval, Timeout.InfiniteTimeSpan);
}

private void PublishPending(object? state)
{
    try { PublishBatch(); }
    catch (Exception ex) { _logger.LogError(ex, "Outbox publish failed"); }
    finally
    {
        // следующий запуск взводится только после конца этого
        try { _timer.Change(Interval, Timeout.InfiniteTimeSpan); }
        catch (ObjectDisposedException) { } // сервис уже остановлен: не взводим
    }
}
```

Другой вариант — флаг «уже работаю» через `Interlocked.CompareExchange`: тик, заставший флаг поднятым, просто пропускается.

Частая ошибка — передать в `Timer` async-lambda. `TimerCallback` возвращает `void`, поэтому `async _ => await ...` становится `async void`. Таймер его не ждёт, и вызовы снова перекрываются. Без `SynchronizationContext` (как в ASP.NET Core) исключение из `async void` выбрасывается на потоке пула и завершает процесс. Подробнее про `async void` — в [[Delegates and Events]].

## PeriodicTimer

Чем `PeriodicTimer` лучше `Timer` для async-кода?

Callback нет. Ваш цикл ждёт `WaitForNextTickAsync`. Метод возвращает `ValueTask<bool>` ([[ValueTask]]): `true` на тик, `false` после `Dispose`. Отмена через токен даёт `OperationCanceledException` и прерывает только это ожидание; сам таймер продолжает тикать. Первый тик — через `period`; нужна работа сразу — вызовите её до цикла.

Следующее ожидание начинается только после работы:

```csharp
using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
while (await timer.WaitForNextTickAsync(ct))
{
    // следующий WaitForNextTickAsync начнётся только после этой строки
    await PublishBatchAsync(ct);
}
```

Второй запуск не начнётся, пока цикл не вернулся к ожиданию. Исключение из `PublishBatchAsync` попадает в ваш цикл, а не на чужой поток пула.

Пропущенные тики склеиваются. Таймер ведёт себя как auto-reset event: несколько тиков между вызовами превращаются в один. Батч занял 12 секунд при периоде 5 — следующее ожидание вернётся сразу, один раз, без пачки догоняющих запусков.

Consumer только один: в каждый момент допустим один вызов `WaitForNextTickAsync`. В текущей реализации второй параллельный вызов бросает `InvalidOperationException`. `Dispose` из другого потока прерывает ожидание, и оно возвращает `false`.

**Fixed rate или fixed delay.** В текущей реализации тики планирует сам таймер, а не отсчёт от конца вашей работы. Пример: работа 2 секунды, период 5. С `PeriodicTimer` запуск каждые 5 секунд. С `await Task.Delay(5 с)` после работы — каждые 7. Пример `ScopedBackgroundService` из документации (`Task.Delay(10_000)` после работы) — это fixed delay. Выбирайте по бизнес-правилу: «каждую минуту» или «минута тишины между запусками».

В .NET 8+ `Period` можно менять на лету, а конструктор принимает `TimeProvider`.

## Timers in Background Services

Как правильно написать фоновую задачу «раз в минуту сверять статусы платежей» в ASP.NET Core?

Форма: цикл с `PeriodicTimer` внутри `BackgroundService.ExecuteAsync(stoppingToken)`. `stoppingToken` срабатывает, когда host вызывает `StopAsync`. Жизненный цикл сервиса — в [[Background Services]].

**Scope на каждый тик.** Hosted service — singleton, и scope для него по умолчанию не создаётся. `PaymentsDbContext` — scoped. Поэтому в сервис внедряют `IServiceScopeFactory` и на каждый тик создают свой scope. Иначе один `DbContext` живёт весь процесс — captive dependency ([[Dependency Injection]]).

**`try/catch` на каждый тик.** С .NET 6 исключение из `ExecuteAsync` логируется и по умолчанию останавливает host. Фильтр — по `stoppingToken`, а не по типу: timeout `HttpClient` тоже `OperationCanceledException`.

`PaymentReconciliationService` сверяет платежи; scoped `IPaymentReconciler` работает через `PaymentsDbContext`:

```csharp
public sealed class PaymentReconciliationService(
    IServiceScopeFactory scopeFactory,
    ILogger<PaymentReconciliationService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                // новый scope на каждый тик: свежий PaymentsDbContext
                await using var scope = scopeFactory.CreateAsyncScope();
                var reconciler = scope.ServiceProvider.GetRequiredService<IPaymentReconciler>();
                // единица работы — один платёж: обрыв между платежами доделает следующий тик
                await reconciler.ReconcilePendingAsync(stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                // упавший тик логируем, цикл живёт дальше
                logger.LogError(ex, "Payment reconciliation failed");
            }
        }
    }
}
```

**Остановка.** Между тиками цикл останавливает `WaitForNextTickAsync(stoppingToken)`. Внутрь тика токен передают, только если единица работы мельче тика. Здесь это один платёж: если статус каждого платежа обновляется своей транзакцией, а сверка идемпотентна, оборванный запуск доделает следующий. Если шаги должны пройти вместе (отправить письмо и поставить отметку), токен проверяют только между единицами работы, а шаги внутри идут с `CancellationToken.None` — правило из [[Graceful Shutdown]].

Host ждёт сервисы не дольше `ShutdownTimeout`: 30 секунд по умолчанию, в .NET 5 и раньше — 5. Потом host перестаёт ждать, процесс завершается, и недоделанная работа обрывается.

**Реплики.** Каждый процесс строит свой host и запускает свои hosted services. Три pod'а — три сверки в минуту. Если задачу должен выполнять один инстанс, берут distributed lock или leader election ([[Distributed Locks]]), либо внешний scheduler вроде Hangfire или Quartz.NET.

## Time in Tests

Как протестировать сверку «раз в минуту», не ожидая минуту в тесте?

`TimeProvider` — абстракция над часами и таймерами в `System`, встроенная с .NET 8. В production это `TimeProvider.System`. Сервис получает `TimeProvider` через DI и создаёт `new PeriodicTimer(interval, timeProvider)`; с .NET 10 весь `ExecuteAsync` идёт в фоне, поэтому таймер создаётся в конструкторе — до `StartAsync`.

В тестах вместо него `FakeTimeProvider` из пакета `Microsoft.Extensions.TimeProvider.Testing`, namespace `Microsoft.Extensions.Time.Testing`. Сами часы не идут: тест двигает их через `Advance`, и это видят таймеры, созданные от этого провайдера.

Здесь `PaymentReconciliationService` принимает `TimeProvider` третьим параметром, а таймер держит в поле:

```csharp
public sealed class PaymentReconciliationService(
    IServiceScopeFactory scopeFactory,
    ILogger<PaymentReconciliationService> logger,
    TimeProvider timeProvider) : BackgroundService
{
    // создан до StartAsync: тест может двигать часы сразу после старта
    private readonly PeriodicTimer _timer = new(TimeSpan.FromMinutes(1), timeProvider);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (await _timer.WaitForNextTickAsync(stoppingToken))
        {
            // тело тика — scope и try/catch, как выше
        }
    }

    public override void Dispose() { _timer.Dispose(); base.Dispose(); }
}
```

`RecordingReconciler` — test double для `IPaymentReconciler`, `ScopeFactoryWith` регистрирует его в `ServiceCollection`:

```csharp
[Fact]
public async Task Reconciles_after_one_minute()
{
    var fakeTime = new FakeTimeProvider();
    var reconciler = new RecordingReconciler();
    using var service = new PaymentReconciliationService(
        ScopeFactoryWith(reconciler), NullLogger<PaymentReconciliationService>.Instance, fakeTime);

    await service.StartAsync(CancellationToken.None);
    fakeTime.Advance(TimeSpan.FromMinutes(1)); // сдвигаем часы, а не ждём минуту
    await reconciler.FirstCall;                // ждём, пока цикл дойдёт до сверки

    Assert.Equal(1, reconciler.Calls);
}
```

## Pitfalls & Trade-offs

1. **Scoped `DbContext` в конструкторе hosted service.** Scoped-сервис, созданный из root-контейнера, фактически становится singleton. Change tracker копит сущности с каждой сверкой, и память процесса растёт. В Development scope validation ловит это при построении провайдера.
   ```csharp
   // ❌ BAD: PaymentsDbContext проживёт столько же, сколько процесс
   public PaymentReconciliationService(PaymentsDbContext db) => _db = db;
   ```

2. **Задачу запускает каждая реплика.** Сервис отправляет клиенту письмо «платёж подтверждён», а pod'ов три — клиент получает три письма. Distributed lock даёт один инстанс, который выполняет задачу, но вы платите обработкой TTL: если держатель lock умер, задача стоит, пока TTL не истечёт. Внешний scheduler даёт хранение задач, retries и dashboard, но это ещё одна зависимость в production.

3. **Fixed rate против fixed delay под нагрузкой.** `PeriodicTimer` держит ритм, но если сверка тормозит, следующая стартует сразу за предыдущей, и БД не отдыхает. `Task.Delay` после работы гарантирует паузу для БД, но время запуска плывёт и «ровно в начале минуты» не получится.

4. **Блокирующий вызов в callback.** Каждый тик занимает поток пула на всё время запроса.
   ```csharp
   // ❌ BAD: поток пула висит на запросе к broker каждые 5 секунд
   private void PublishPending(object? state) => _broker.PublishAsync(_batch).Wait();
   ```
   Когда блокированных потоков больше, чем `minThreads` (по умолчанию — число ядер), пул добавляет новые медленно, и входящие запросы ждут ([[Thread Pool Starvation]]).

5. **Таймер переживает владельца.** Сервис уже выведен из работы, а его `Timer` не уничтожен: тикает, пишет в БД после остановки и держит сервис в памяти. Пример Microsoft отключает таймер в `StopAsync` через `Change(Timeout.Infinite, 0)` и освобождает его в `DisposeAsync`.

## In Production

`OutboxPublisher` публиковал события заказов через `System.Threading.Timer` с async-lambda и периодом 5 секунд. Под нагрузкой БД замедлилась, батч стал занимать около 8 секунд.

```csharp
// ❌ BAD
_timer = new Timer(async _ => await PublishPendingAsync(), null, 0, 5000);
// async void: таймер не ждёт окончания, исключение некому поймать
```

Симптомы: два callback работали одновременно, и consumers получали `OrderPaid` дважды. Потом broker ответил timeout, исключение вылетело из `async void`, процесс упал, и сервис ушёл в цикл перезапусков.

```csharp
// ✅ GOOD: один цикл, один запуск за раз, ошибка тика не роняет host
public sealed class OutboxPublisherService(
    IServiceScopeFactory scopeFactory,
    ILogger<OutboxPublisherService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopeFactory.CreateAsyncScope();
                var outbox = scope.ServiceProvider.GetRequiredService<IOutboxPublisher>();
                await outbox.PublishPendingAsync(stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(ex, "Outbox publish failed");
            }
        }
    }
}
```

После исправления каждое событие публикуется одним запуском, перезапусков нет. Consumers всё равно должны быть идемпотентными: outbox гарантирует at-least-once, и после падения между отправкой и отметкой в БД событие уйдёт повторно ([[Transactional Outbox]]).

## Questions

> [!qard]- Чем `PeriodicTimer` отличается от `System.Threading.Timer`, и что брать в новом коде?
> `Timer` — push: он сам запускает callback на пуле, не дожидаясь предыдущего. `PeriodicTimer` — pull: async-цикл забирает тик, когда освободился.
> Отсюда у `PeriodicTimer` нет параллельных запусков, а исключения остаются в вашем коде.
> Цена: нужен async-цикл, у таймера один consumer, и пропущенные тики склеиваются в один.

> [!qard]- Что произойдёт, если callback `Timer` выполняется дольше периода?
> Запустится вторая копия на другом потоке пула, и обе будут работать одновременно.
> Лечится one-shot таймером с повторным `Change` в `finally`, флагом через `Interlocked` или переходом на `PeriodicTimer`.
> One-shot платит дрейфом: интервал отсчитывается от конца работы.

> [!qard]- Как сделать периодическую задачу в `BackgroundService`, которой нужен `DbContext`?
> `PeriodicTimer` в `ExecuteAsync`, `stoppingToken` в `WaitForNextTickAsync`. Внутрь тика токен передают, только если работа идемпотентна и каждый шаг атомарен; иначе — `CancellationToken.None` внутри единицы работы.
> `DbContext` берётся из нового async scope на каждой итерации, потому что сам сервис — singleton.
> Тело итерации — в `try/catch`: начиная с .NET 6 необработанное исключение по умолчанию гасит host.

> [!qard]- Может ли GC собрать работающий `System.Threading.Timer`?
> Да. То, что таймер активен, не удерживает его от сборки.
> Если ссылок на таймер не осталось, GC соберёт его вместе с расписанием.
> Ссылку держат в поле долгоживущего объекта, например singleton-сервиса.

> [!qard]- Задача должна выполняться раз в минуту, а сервис запущен в трёх репликах. Что делать?
> Hosted service стартует в каждом процессе, так что задача выполнится три раза.
> Чтобы задачу выполнял один инстанс, берут distributed lock или leader election, либо выносят задачу во внешний scheduler.
> Lock проще внедрить, но требует продуманного TTL. Scheduler даёт retries и историю запусков ценой новой зависимости.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Threads and the Thread Pool]]
- [[Async and Await]]
- [[CancellationToken]]
- [[ValueTask]]
- [[Thread Pool Starvation]]
- [[Race Conditions]]
- [[Garbage Collection]]
- [[Memory Leaks]]
- [[Delegates and Events]]
- [[Background Services]]
- [[Graceful Shutdown]]
- [[Dependency Injection]]
- [[Distributed Locks]]
- [[Transactional Outbox]]

## References

- [Timers — .NET](https://learn.microsoft.com/en-us/dotnet/standard/threading/timers)
- [System.Threading.Timer](https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer), [Timer.Change](https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer.change), [Timer.Dispose](https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer.dispose), [Timer.DisposeAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer.disposeasync)
- [System.Timers.Timer](https://learn.microsoft.com/en-us/dotnet/api/system.timers.timer)
- [PeriodicTimer](https://learn.microsoft.com/en-us/dotnet/api/system.threading.periodictimer), [WaitForNextTickAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.periodictimer.waitfornexttickasync), [Period](https://learn.microsoft.com/en-us/dotnet/api/system.threading.periodictimer.period)
- [PeriodicTimer.cs — dotnet/runtime](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/PeriodicTimer.cs)
- [Exceptions in managed threads](https://learn.microsoft.com/en-us/dotnet/standard/threading/exceptions-in-managed-threads)
- [Async return types (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types)
- [Unhandled exceptions from a BackgroundService (.NET 6 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/6.0/hosting-exception-handling)
- [Use scoped services within a BackgroundService](https://learn.microsoft.com/en-us/dotnet/core/extensions/scoped-service), [Implement IHostedService with a Timer](https://learn.microsoft.com/en-us/dotnet/core/extensions/timer-service)
- [Dependency injection in .NET](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/overview)
- [.NET Generic Host in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/generic-host?view=aspnetcore-10.0)
- [BackgroundService.ExecuteAsync runs entirely in the background (.NET 10 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task)
- [TimeProvider](https://learn.microsoft.com/en-us/dotnet/api/system.timeprovider), [FakeTimeProvider.Advance](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.time.testing.faketimeprovider.advance)
