---
publish: true
title: Background Services
created: 2026-12-10
modified: 2026-12-15T15:00:32.596Z
published: 2026-12-15T15:00:32.596Z
tags:
  - background-jobs
  - hosting
  - async
summary: Hosted service host запускает на старте и останавливает при остановке; BackgroundService — база для долгого цикла в ExecuteAsync. Важно, что блокирует старт, что делает исключение и как сервис останавливается.
status: done
order: 5
prereqs:
  - "[[Generic Host]]"
  - "[[Dependency Injection]]"
  - "[[Async and Await]]"
---

> [!summary]
> Hosted service — класс, который host запускает при старте приложения и останавливает при остановке. `BackgroundService` — базовый класс для долгой работы: вы пишете цикл в `ExecuteAsync`, а об остановке сообщает `stoppingToken`.
> Ошибка в таком сервисе задерживает старт, тихо убивает фоновую работу или теряет её при остановке.

## Hosted Services

Нужно прогреть кеш каталога до первого запроса и всё время читать события заказов из broker. Где в ASP.NET Core живёт такой код?

В hosted service. Это класс с интерфейсом `IHostedService` и двумя методами: `StartAsync(CancellationToken)` и `StopAsync(CancellationToken)`. Вызывает их host, а не ваш код.

`AddHostedService<T>()` регистрирует класс как singleton `IHostedService`. Этот же метод работает и в web-приложении, и в Worker Service из `dotnet new worker`. Тот же host запускается как Windows Service через `AddWindowsService` или под systemd через `AddSystemd`.

Host запускает сервисы по одному, в порядке регистрации. Следующий не стартует, пока не закончился `StartAsync` предыдущего. В web-приложении HTTP-сервер — тоже hosted service, и `StartAsync` ваших сервисов вызывается до старта сервера. Остановка идёт в обратном порядке. Параллельный старт и lifecycle-хуки — в [[Generic Host]].

Отсюда следствие: долгий `StartAsync` задерживает старт приложения. Для прогрева кеша это и нужно. Исключение из `StartAsync` host логирует и пробрасывает дальше, и приложение не стартует.

Порядок старта для сервисов этой заметки:

```mermaid
sequenceDiagram
    participant H as Host
    participant W as CatalogCacheWarmup
    participant C as OrderEventsConsumer
    participant S as HTTP server
    H->>W: StartAsync (host ждёт)
    H->>C: StartAsync (host ждёт)
    H->>S: StartAsync: сервер начинает слушать
    Note over H: ApplicationStarted
```

`CatalogCacheWarmup` загружает каталог до первого запроса:

```csharp
public sealed class CatalogCacheWarmup(ICatalogCache cache) : IHostedService
{
    public async Task StartAsync(CancellationToken cancellationToken)
    {
        // приложение не начнёт принимать запросы, пока этот await не закончится
        await cache.LoadAsync(cancellationToken);
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}

// Program.cs
builder.Services.AddHostedService<CatalogCacheWarmup>();
```

## BackgroundService

Чем `BackgroundService` отличается от `IHostedService`, и на каком потоке работает `ExecuteAsync`?

`BackgroundService` — абстрактный базовый класс, который уже реализует `IHostedService`. Вы переопределяете только `ExecuteAsync(CancellationToken stoppingToken)`.

Базовый `StartAsync` вызывает `ExecuteAsync`, сохраняет возвращённый `Task` в свойство `ExecuteTask` и не ждёт его конца. Этот `Task` — вся жизнь сервиса. Если переопределяете `StartAsync` или `StopAsync`, вызовите `base` и дождитесь его.

Своего потока у сервиса нет. С .NET 10 `ExecuteAsync` целиком запускается на Thread Pool; до .NET 10 его начало шло на пути старта (см. ExecuteAsync Startup). После каждого `await` цикл продолжается на потоках пула, как любой async-код. Блокирующий вызов внутри держит поток пула ([[Thread Pool Starvation]]).

`OrderEventsConsumer` читает события заказов, пока host не попросит остановиться:

```csharp
public sealed class OrderEventsConsumer(
    IOrderEventBus bus,
    IOrderEventHandler handler) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            // stoppingToken в каждом await: остановка прервёт ожидание
            var orderEvent = await bus.ReceiveAsync(stoppingToken);
            await handler.HandleAsync(orderEvent, stoppingToken);
        }
    }
}
```

Сервис — singleton, поэтому scoped `DbContext` через конструктор он не получит. На каждое сообщение создают свой scope через `IServiceScopeFactory`; код и ловушка captive dependency — в [[Dependency Injection]]. Периодическая работа — цикл с `PeriodicTimer`, см. [[Timers]].

| | `IHostedService` | `BackgroundService` |
|---|---|---|
| Что вы пишете | `StartAsync` и `StopAsync` | только `ExecuteAsync` |
| Когда брать | короткое действие на старте или при остановке | долгий цикл на всё время жизни процесса |

## ExecuteAsync Startup

Добавили `BackgroundService`, и приложение перестало отвечать на health check при старте. Почему?

До .NET 10 `StartAsync` вызывал `ExecuteAsync` прямо на пути старта. Код до первого `await`, который реально ждёт, выполнялся синхронно на главном потоке. Host ждал, и следующие сервисы вместе с HTTP-сервером не стартовали. Если задача к этому моменту уже завершилась с ошибкой, `StartAsync` возвращал её, и падал весь старт.

Типичные виновники — синхронный прогрев индекса и блокирующий цикл `Consume()`. Обход до .NET 10: первой строкой `await Task.Yield()` или вынести блокирующую работу в `Task.Run`.

Один и тот же сервис до и после исправления:

```csharp
// ❌ BAD (до .NET 10)
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    LoadDeduplicationIndex(); // до .NET 10: этот вызов идёт внутри StartAsync и задерживает старт host
    await ConsumeAsync(stoppingToken);
}

// ✅ GOOD (до .NET 10; в .NET 10 не нужно)
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    await Task.Yield(); // StartAsync возвращается здесь, дальше код идёт на потоке пула
    LoadDeduplicationIndex();
    await ConsumeAsync(stoppingToken);
}
```

В .NET 10 это breaking change: весь `ExecuteAsync` идёт в фоне и не блокирует другие сервисы. По исходникам dotnet/runtime, `StartAsync` теперь запускает `ExecuteAsync` через `Task.Run` и всегда возвращает завершённую задачу. Значит, исключение до первого `await` больше не роняет старт: host обрабатывает его как любой сбой `ExecuteAsync`.

Работе, которая обязана закончиться до трафика, место в `StartAsync` перед вызовом `base.StartAsync` или в отдельном `IHostedService`, а не в начале `ExecuteAsync`.

## Exception Handling

`ExecuteAsync` бросил исключение. Что будет с приложением?

С .NET 6 host логирует исключение и по умолчанию останавливает приложение. Поведение задаёт `HostOptions.BackgroundServiceExceptionBehavior`, значение по умолчанию — `StopHost`.

До .NET 6 исключение терялось: лог пуст, а процесс продолжает работать. Документация называет это zombie-процессом. С `Ignore` host пишет ошибку в лог, но процесс живёт дальше, а сервис уже мёртв: тот же zombie, только с записью в логе.

`StopHost` лучше: процесс завершается, и orchestrator поднимает новый. Живой pod с мёртвым consumer никто не заметит.

Код выхода зависит от версии. До .NET 11 приложение обычно завершалось с кодом 0. С .NET 11 задача из `RunAsync` падает с исключением, и код выхода, как правило, ненулевой.

Переключить поведение можно, но обычно не нужно:

```csharp
builder.Services.Configure<HostOptions>(options =>
    // ❌ обычно не нужно: упавший сервис станет zombie
    options.BackgroundServiceExceptionBehavior = BackgroundServiceExceptionBehavior.Ignore);
```

Ожидаемые ошибки ловите внутри цикла, на каждом сообщении: лог, retry, dead-letter. Наружу выпускайте только то, после чего сервис работать не может.

Отмена при остановке — не ошибка. Если host уже останавливается, а задача завершилась как отменённая с `OperationCanceledException`, host не пишет её в лог как сбой.

## Stopping

Pod получает SIGTERM посреди обработки сообщения. Что происходит с `BackgroundService`?

Host вызывает `StopAsync` у сервисов в обратном порядке. `BackgroundService.StopAsync` отменяет `stoppingToken` и ждёт одно из двух: конец `ExecuteAsync` или отмену токена, который host передал в `StopAsync`. Этот токен срабатывает по `ShutdownTimeout`, по умолчанию через 30 секунд.

Поэтому цикл передаёт `stoppingToken` в каждый `await` и дорабатывает текущее сообщение. Сервис, который не успел за timeout, останавливается посреди работы. SIGTERM и Kubernetes — в [[Graceful Shutdown]], основы токенов — в [[CancellationToken]].

## Background Work Queue

Endpoint создаёт заказ и должен отправить письмо, но клиент не должен ждать SMTP. Почему нельзя просто `_ = Task.Run(...)`?

Такая задача переживает свой request: scoped `DbContext` уже disposed, исключение некому поймать, при остановке host её не ждёт. Подробно — в Pitfalls [[Async and Await]].

Документация предлагает очередь в памяти: `Channel<T>`, зарегистрированный как singleton. Endpoint пишет в неё и сразу отвечает `202 Accepted`, а `BackgroundService` читает и обрабатывает элементы по одному. Как устроен `Channel<T>` — в [[Channels]].

Endpoint кладёт письмо в очередь и сразу отвечает:

```csharp
app.MapPost("/orders", async (CreateOrderRequest request, OrderService orders,
    OrderEmailQueue emails, CancellationToken ct) =>
{
    var order = await orders.CreateAsync(request, ct);
    await emails.EnqueueAsync(new(order.Id, order.CustomerEmail), ct); // очередь полна — ждём место
    return TypedResults.Accepted($"/orders/{order.Id}"); // клиент не ждёт SMTP
});
```

Очередь и `EmailDispatcher`, который её разбирает (оба регистрируются: `AddSingleton<OrderEmailQueue>()`, `AddHostedService<EmailDispatcher>()`):

```csharp
public sealed record OrderConfirmationEmail(Guid OrderId, string CustomerEmail);

public sealed class OrderEmailQueue
{
    private readonly Channel<OrderConfirmationEmail> _channel = Channel.CreateBounded<OrderConfirmationEmail>(
        new BoundedChannelOptions(1_000) { FullMode = BoundedChannelFullMode.Wait });

    public ValueTask EnqueueAsync(OrderConfirmationEmail email, CancellationToken ct) =>
        _channel.Writer.WriteAsync(email, ct);

    public IAsyncEnumerable<OrderConfirmationEmail> ReadAllAsync(CancellationToken ct) =>
        _channel.Reader.ReadAllAsync(ct);
}

public sealed class EmailDispatcher(
    OrderEmailQueue queue, IOrderEmailSender sender, ILogger<EmailDispatcher> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var email in queue.ReadAllAsync(stoppingToken))
        {
            // sender — singleton; нужен DbContext — свой scope на каждое письмо (Dependency Injection)
            try { await sender.SendAsync(email, stoppingToken); }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            { logger.LogError(ex, "Confirmation email for order {OrderId} failed", email.OrderId); }
        }
    }
}
```

Канал ограниченный, режим `BoundedChannelFullMode.Wait`. Когда очередь полна, `WriteAsync` ждёт место, а request ждёт вместе с ним. Это backpressure: память не растёт, растёт latency.

Очередь живёт в памяти процесса. При падении (`StopAsync` может не вызваться) и даже при обычном redeploy (dispatcher перестаёт читать по `stoppingToken`) всё, что не успели разобрать, пропадёт. Письмо уйдёт не больше одного раза, но может не уйти совсем. Работу, которую нельзя терять, кладут в надёжное хранилище: [[Transactional Outbox]], broker, Hangfire или Quartz.NET.

## Pitfalls & Trade-offs

1. **Hot loop при постоянной ошибке.** Broker недоступен, а `catch` на каждом сообщении сразу идёт на следующую итерацию. Цикл крутится без пауз: CPU 100 %, логи забиты одной и той же ошибкой. Retry внутри цикла держит процесс живым, но прячет сбой, поэтому нужен ещё health check.
   ```csharp
   catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
   {
       logger.LogError(ex, "Order event handling failed");
       await Task.Delay(backoff, stoppingToken); // ✅ растущая пауза перед retry
   }
   ```

2. **Zombie worker.** `Ignore` или проглоченная фатальная ошибка: pod здоров, consumer стоит, lag в broker растёт. `Ignore` даёт одно: сломанный worker не валит API в том же процессе. Платите тем, что сбой виден только в логе: probe и orchestrator его не замечают. Выход — `StopHost` или health check по времени последней успешной итерации ([[Health Checks]]).

3. **Unbounded queue.** `Channel.CreateUnbounded` при всплеске трафика: память растёт до OOM, и падение уносит всё, что лежало в очереди. Bounded-канал держит память в пределах capacity, зато requests ждут, пока в очереди не освободится место.

4. **Два экземпляра одного сервиса.** `AddHostedService` регистрирует только `IHostedService`, не сам тип. Добавили ещё `AddSingleton<OrderEventsConsumer>()` — контейнер создаст второй экземпляр: в контроллер внедряется один, а работает другой. Исправление — пробросить тот же экземпляр через фабрику:
   ```csharp
   builder.Services.AddSingleton<OrderEventsConsumer>();
   builder.Services.AddHostedService(sp => sp.GetRequiredService<OrderEventsConsumer>());
   ```

## In Production

`OrderEventsConsumer` на .NET 8 читал события заказов из Kafka через Confluent.Kafka. `Consume` синхронный: он блокирует поток, пока не придёт сообщение или не отменят операцию.

```csharp
// ❌ BAD (.NET 8): ни одного await, StartAsync не вернётся никогда
protected override Task ExecuteAsync(CancellationToken stoppingToken)
{
    consumer.Subscribe("order-events");
    while (!stoppingToken.IsCancellationRequested)
        handler.Handle(consumer.Consume(stoppingToken).Message.Value);
    return Task.CompletedTask;
}
```

Симптом: host застрял в `StartAsync` этого сервиса, HTTP-сервер так и не начал слушать. Probes не проходили, и Kubernetes перезапускал pod по кругу.

```csharp
// ✅ GOOD: блокирующий цикл уходит с пути старта на поток пула
protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
    Task.Run(() => ConsumeLoop(stoppingToken), stoppingToken);

private void ConsumeLoop(CancellationToken stoppingToken)
{
    consumer.Subscribe("order-events");
    try
    {
        while (!stoppingToken.IsCancellationRequested)
            handler.Handle(consumer.Consume(stoppingToken).Message.Value); // блокирует поток пула, не старт
    }
    finally { consumer.Close(); } // commit offsets и выход из group на SIGTERM
}
```

После исправления pod стартует за секунды, consumer работает в фоне. На .NET 10 старт не завис бы и без `Task.Run`, но один поток пула `Consume` занимает в любой версии.

## Questions

> [!qard]- Чем `IHostedService` отличается от `BackgroundService`, когда что брать?
> `IHostedService` — контракт из двух методов, `BackgroundService` — его готовая реализация для долгого цикла.
> Короткое действие вроде прогрева кеша пишут в `StartAsync`: host дождётся его до старта сервера.
> Бесконечную работу пишут в `ExecuteAsync`: base class её не ждёт и останавливает через `stoppingToken`.

> [!qard]- Что произойдёт, если `ExecuteAsync` бросит необработанное исключение?
> С .NET 6 host пишет ошибку в лог и по умолчанию гасит приложение (`StopHost`).
> До .NET 6 сервис умирал молча; с `Ignore` ошибка попадает в лог, но процесс живёт дальше.
> Ожидаемые ошибки ловят на каждой итерации, наружу пускают только фатальные. С .NET 11 такая остановка обычно даёт ненулевой exit code.

> [!qard]- Почему приложение может не стартовать из-за `BackgroundService`?
> До .NET 10 синхронная часть `ExecuteAsync` до первого реального `await` выполнялась на пути старта.
> Блокирующий цикл там не отдаёт управление, и HTTP-сервер не запускается.
> Обход — `await Task.Yield()` первой строкой или `Task.Run`. В .NET 10 весь метод уходит в фон, но блокирующий вызов всё равно держит поток пула.

> [!qard]- Как выполнить работу после ответа клиенту, не используя `Task.Run`?
> Endpoint кладёт задачу в singleton-очередь на bounded `Channel<T>` и отвечает 202, а `BackgroundService` разбирает очередь.
> Когда очередь полна, request ждёт места, и память не растёт.
> Очередь в памяти теряет задачи при падении процесса. Если терять нельзя — outbox, broker или persistent scheduler.

> [!qard]- Как `BackgroundService` останавливается при SIGTERM?
> Host вызывает `StopAsync`, base class отменяет `stoppingToken` и ждёт конца `ExecuteAsync`.
> Ждёт не дольше `ShutdownTimeout`, по умолчанию 30 секунд; потом сервис бросают посреди работы.
> Поэтому токен передают в каждый вызов и дорабатывают текущее сообщение.

## Related

- [[Programming/DotNet/index|.NET]]
- [[Generic Host]]
- [[Dependency Injection]]
- [[Graceful Shutdown]]
- [[Health Checks]]
- [[Timers]]
- [[Async and Await]]
- [[CancellationToken]]
- [[Channels]]
- [[Thread Pool Starvation]]
- [[Transactional Outbox]]

## References

- [Background tasks with hosted services in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/hosted-services)
- [Worker services in .NET](https://learn.microsoft.com/en-us/dotnet/core/extensions/workers)
- [Create a Windows Service using BackgroundService](https://learn.microsoft.com/en-us/dotnet/core/extensions/windows-service)
- [.NET Generic Host in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/generic-host?view=aspnetcore-10.0)
- [Unhandled exceptions from a BackgroundService (.NET 6 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/6.0/hosting-exception-handling)
- [BackgroundService runs all of ExecuteAsync as a Task (.NET 10 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task)
- [IHost.RunAsync/StopAsync throw on BackgroundService failure (.NET 11 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/extensions/11/ihost-runasync-stopasync-throw-backgroundservice-failure)
- [BackgroundService.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting.Abstractions/src/BackgroundService.cs), [Host.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting/src/Internal/Host.cs), [ServiceCollectionHostedServiceExtensions.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting.Abstractions/src/ServiceCollectionHostedServiceExtensions.cs) — dotnet/runtime
- [SystemdHostBuilderExtensions.AddSystemd](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.systemdhostbuilderextensions.addsystemd)
- [BoundedChannelFullMode](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.boundedchannelfullmode), [ChannelReader.ReadAllAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelreader-1.readallasync)
- [TypedResults.Accepted](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.typedresults.accepted)
- [Confluent.Kafka IConsumer](https://docs.confluent.io/platform/current/clients/confluent-kafka-dotnet/_site/api/Confluent.Kafka.IConsumer-2.html)
