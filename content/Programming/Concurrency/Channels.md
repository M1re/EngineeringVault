---
publish: true
title: Channels
created: 2026-12-10
modified: 2026-12-14T16:20:28.172Z
published: 2026-12-14T16:20:28.172Z
tags:
  - concurrency
  - async
  - producer-consumer
  - backpressure
summary: "Channel<T> — асинхронная очередь producer/consumer внутри процесса: bounded-канал даёт back-pressure, а ожидание не держит поток."
status: done
order: 16
prereqs:
  - "[[Async and Await|Asynchronous Execution]]"
  - "[[Concurrent Collections]]"
---

> [!summary]
> `Channel<T>` — асинхронная FIFO-очередь для схемы producer/consumer внутри одного процесса. Одни компоненты пишут в `Writer`, другие читают из `Reader`, и ожидание не держит поток.
> Bounded-канал даёт back-pressure: когда очередь полна, producer ждёт или элементы отбрасываются по выбранной политике.
> Это стандартный способ вынести медленную работу (письма, вебхуки) из HTTP-запроса в фоновый worker.

## Producer / Consumer

**Endpoint `POST /orders` отправляет письмо и ждёт SMTP 2 секунды. Как вернуть ответ сразу и не потерять отправку?**

**Producer/consumer** — одни участники кладут работу в очередь, другие её разбирают. Endpoint — producer: сохранил заказ, положил `OrderPlaced` в очередь, ответил клиенту. Фоновый `EmailWorker` — consumer: забирает сообщения и шлёт письма в своём темпе.

Очередь посередине развязывает их по времени и по скорости.

До каналов такую очередь строили двумя способами. `ConcurrentQueue<T>` плюс цикл с `Task.Delay`: worker просыпается впустую или реагирует с задержкой. `BlockingCollection<T>.Take()`: ждёт элемента и блокирует вызывающий поток, а в ASP.NET Core это поток из пула. Обе коллекции подробно — в [[Concurrent Collections]].

`System.Threading.Channels` реализует producer/consumer асинхронно через FIFO-очередь. С .NET Core 3.0 библиотека входит в shared framework, для старых target-ов есть NuGet-пакет. Consumer делает `await` и не держит поток, пока очередь пуста.

Путь одного заказа:

```mermaid
flowchart LR
    E["POST /orders"] -->|"Writer.WriteAsync"| C[("channel buffer")]
    C -->|"Reader.ReadAllAsync"| W["EmailWorker"]
    W --> S["SMTP"]
```

## Channel API

**Из чего состоит `Channel<T>` и зачем его делят на `Writer` и `Reader`?**

`Channel<T>` — пара объектов: `ChannelWriter<T>` для записи и `ChannelReader<T>` для чтения. Компоненту отдают только нужную половину: endpoint-у — writer, worker-у — reader. Так сразу видно, кто пишет в очередь, а кто её разбирает.

Канал создают фабрикой: `Channel.CreateUnbounded<T>()` или `Channel.CreateBounded<T>(capacity)`.

Методы writer-а:

- `TryWrite` — синхронная попытка, `false`, если места нет;
- `WriteAsync` — пишет, при необходимости дожидаясь места;
- `WaitToWriteAsync` — ждёт, пока появится место;
- `Complete` / `TryComplete` — «больше записей не будет».

Методы reader-а: `TryRead`, `ReadAsync`, `WaitToReadAsync` и `ReadAllAsync`. `ReadAllAsync` возвращает `IAsyncEnumerable<T>`, его читают через `await foreach` (механика — в [[Async Streams]]).

Классический цикл consumer-а — `while (await reader.WaitToReadAsync())` с вложенным `while (reader.TryRead(out var order))`. Он забирает всё, что уже лежит в буфере, без `await` на каждый элемент. В отличие от голого цикла по `ReadAsync`, он не бросает исключение при закрытии канала. `ReadAllAsync` — короткая запись того же цикла.

Канал регистрируют singleton-ом в DI: writer нужен в запросе, reader — в фоновом сервисе (хостинг consumer-а — в [[Background Services]]). Для краткости здесь оба получают весь `Channel<T>`:

```csharp
// Program.cs: builder.Services.AddSingleton(Channel.CreateBounded<OrderPlaced>(1000));
//             builder.Services.AddHostedService<EmailWorker>();
// В endpoint-е POST /orders, после сохранения заказа:
await emails.Writer.WriteAsync(placed, ct);   // канал полон → запрос ждёт (back-pressure)

public sealed class EmailWorker(Channel<OrderPlaced> emails, IEmailSender sender) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (OrderPlaced order in emails.Reader.ReadAllAsync(stoppingToken))
            await sender.SendOrderConfirmationAsync(order, stoppingToken);
    }
}
```

## Bounded vs Unbounded

**Что случится с unbounded-каналом, если consumer медленнее producer-а?**

У unbounded-канала нет предела. `TryWrite` всегда возвращает `true`, пока канал не завершён, а `WriteAsync` завершается синхронно. Producer никак не узнаёт, что consumer отстаёт.

Например, распродажа: заказов в 10 раз больше, SMTP-провайдер ограничивает скорость. Каждое неотправленное письмо — объект в памяти. Память процесса растёт, GC срабатывает всё чаще, в конце контейнер убивают по OOM.

У bounded-канала есть capacity больше нуля. Когда канал полон, срабатывает политика `FullMode` из следующего раздела.

Правило: unbounded — только когда скорость producer-а ограничена самой задачей и точно не выше скорости consumer-а. Во всех остальных случаях — bounded.

Capacity выбирают от допустимой задержки. Например, 1000 элементов при worker-е на 50 писем в секунду — до 20 секунд ожидания для последнего письма.

## Backpressure and Full Mode

**Что такое back-pressure и что делает `WriteAsync`, когда bounded-канал полон?**

**Back-pressure** — сигнал от медленного consumer-а быстрому producer-у: «притормози».

Поведение полного канала задаёт `BoundedChannelFullMode`, в нём ровно четыре значения:

| Режим | Что происходит, когда канал полон |
|---|---|
| `Wait` (default) | `WriteAsync` ждёт места, `TryWrite` сразу возвращает `false` |
| `DropNewest` | удаляется самый новый элемент в канале, новый записывается |
| `DropOldest` | удаляется самый старый элемент в канале, новый записывается |
| `DropWrite` | отбрасывается сам записываемый элемент |

С `Wait` быстрый producer притормаживает до скорости consumer-а. В отличие от `BlockingCollection`, ожидание не блокирует поток.

В drop-режимах запись всегда «успешна»: `TryWrite` возвращает `true`, а `WriteAsync` завершается сразу, даже в `DropWrite`, где элемент просто выброшен. Поэтому drop годится для данных, где важно только последнее состояние: котировки, метрики. Для платежей и писем — нет.

Чтобы потери были видны, есть перегрузка `CreateBounded<T>(BoundedChannelOptions, Action<T>? itemDropped)` (.NET 6+). Делегат вызывается на каждый выброшенный элемент.

```csharp
// Письма: терять нельзя → ждём места (Wait и так default, пишем явно для читателя)
Channel<OrderPlaced> emails = Channel.CreateBounded<OrderPlaced>(
    new BoundedChannelOptions(1000) { FullMode = BoundedChannelFullMode.Wait });

// Котировки: нужна только последняя цена → вытесняем старые
long droppedTicks = 0;
Channel<PriceTick> ticks = Channel.CreateBounded<PriceTick>(
    new BoundedChannelOptions(100) { FullMode = BoundedChannelFullMode.DropOldest }, // старая цена не нужна
    dropped => Interlocked.Increment(ref droppedTicks)); // потери считаем, а не теряем молча
```

## Completion and Shutdown

**Как consumer узнаёт, что работы больше не будет, и почему `await foreach` по каналу может висеть вечно?**

`ReadAllAsync` заканчивает перебор, когда данных нет и больше не будет. Сигнал даёт `Writer.Complete()`: после него consumer дочитывает оставшееся и выходит из цикла. Без `Complete()` пустой канал означает «данные ещё придут», и `await foreach` ждёт вечно.

После `Complete()` канал закрыт для записи:

- `TryWrite` и `WaitToWriteAsync` возвращают `false`;
- `await WriteAsync(...)` бросает `ChannelClosedException`: метод возвращает faulted `ValueTask`, исключение всплывает на `await`;
- повторный `Complete()` бросает `ChannelClosedException`, наследника `InvalidOperationException`, а `TryComplete` вернёт `false`.

`Complete(ex)` передаёт ошибку producer-а reader-ам. `ReadAsync` бросает `ChannelClosedException` с `ex` во `InnerException`; `WaitToReadAsync` и `ReadAllAsync` бросают сам `ex`. `OperationCanceledException` приходит как есть.

`Reader.Completion` — задача, которая завершается, когда прочитан последний элемент. После `Complete(ex)` она падает с `ex`, а для `OperationCanceledException` отменяется.

При нескольких producer-ах `Complete()` вызывают, только когда закончили все:

```csharp
ChannelWriter<ProductImport> writer = imports.Writer;

Task shopify = shopifyImporter.ImportAsync(writer, ct);
Task csv = csvImporter.ImportAsync(writer, ct);
try
{
    await Task.WhenAll(shopify, csv);
    writer.Complete();     // только после всех producer-ов
}
catch (Exception ex)
{
    writer.Complete(ex);   // consumer в await foreach получит сам ex
}
```

`stoppingToken` в `ExecuteAsync` срабатывает при вызове `StopAsync`. Токен проверяется только в `WaitToReadAsync`: элементы, уже забранные внутренним циклом `TryRead`, ещё отдаются, затем следующий `WaitToReadAsync` бросает `OperationCanceledException`. Всё, что осталось в буфере, исчезает вместе с процессом: канал живёт только в памяти. Как дочитать буфер перед выходом — в [[Graceful Shutdown]].

## Consumers and Options

**Как обрабатывать канал в 4 потока и что станет с порядком сообщений?**

Несколько consumer-ов могут читать один `Reader`. Каждый элемент забирает ровно один из них: чтение удаляет элемент из общей очереди. Это competing consumers, а не broadcast.

Буфер отдаёт элементы по FIFO, но четыре consumer-а заканчивают обработку в любом порядке. Письмо по второму заказу может уйти раньше письма по первому. Если нужен порядок по ключу, делают один consumer на ключ: например, N каналов и выбор канала по `OrderId`.

`SingleReader` и `SingleWriter` (по умолчанию `false`) — гарантии создателя канала: «reader один», «одновременно идёт не больше одной записи». Реализация может на них оптимизироваться, поэтому нарушать их нельзя.

`AllowSynchronousContinuations` (по умолчанию `false`) разрешает continuation-у consumer-а выполниться прямо в потоке writer-а. Пропускная способность растёт, но producer может застрять, выполняя код consumer-а.

## Channels vs Alternatives

**Почему не `BlockingCollection`, не TPL Dataflow и не RabbitMQ?**

| | `BlockingCollection<T>` | `Channel<T>` | TPL Dataflow | Брокер (RabbitMQ) |
|---|---|---|---|---|
| Ожидание | блокирует поток | `await` | `await` | `await` по сети |
| Ограничение размера | есть | bounded | есть | есть |
| Где живут данные | память процесса | память процесса | память процесса | диск брокера |
| Между процессами | нет | нет | нет | да |
| Когда брать | синхронный код | очередь в async-коде | pipeline из стадий | работа, которая переживёт рестарт |

Канал — буфер в памяти одного процесса: крэш или деплой теряет всё, что в нём лежало. Работа, которая обязана пережить рестарт, идёт в брокер или в [[Transactional Outbox]], а pipeline из нескольких связанных стадий — в [[TPL Dataflow]].

## Pitfalls & Trade-offs

1. **Unbounded-канал как тихая утечка памяти.** Под нагрузкой ничего не падает и не пишет в лог, растёт только память пода. Отдавайте длину очереди в метрики через `Reader.Count` (.NET 5+). Bounded и обычный unbounded канал его поддерживают; unbounded с `SingleReader = true` — нет, поэтому сначала проверяйте `CanCount`.

2. **Канал не переживает рестарт.** Деплой, крэш, OOM — и неотправленные подтверждения пропали. Выигрываем скорость и простоту: ни базы, ни брокера. Платим гарантией доставки: письмо, которое обязано дойти, кладут в outbox.

3. **Исключение в цикле consumer-а.** Одно сообщение с битым адресом — и `ExecuteAsync` выходит с исключением. С .NET 6 оно логируется и по умолчанию останавливает host (`BackgroundServiceExceptionBehavior.StopHost`). С `Ignore` ошибка попадает в лог, но host живёт без consumer-а, и канал продолжает наполняться; до .NET 6 исключение терялось молча.
   ```csharp
   await foreach (OrderPlaced order in emails.Reader.ReadAllAsync(stoppingToken))
   {
       try { await sender.SendOrderConfirmationAsync(order, stoppingToken); }
       catch (Exception ex) when (ex is not OperationCanceledException)
       {
           logger.LogError(ex, "Confirmation for order {OrderId} failed", order.OrderId); // worker жив
       }
   }
   ```

4. **Scoped-сервисы в singleton consumer-е.** `AddHostedService` регистрирует worker singleton-ом, scope для него не создаётся. `DbContext`, взятый в конструкторе, живёт всё время работы сервиса и копит отслеживаемые сущности. Создавайте scope на каждое сообщение через `IServiceScopeFactory.CreateAsyncScope()`, подробнее — в [[Dependency Injection]].
   ```csharp
   await using AsyncServiceScope scope = scopeFactory.CreateAsyncScope(); // scope на одно письмо
   ShopDbContext db = scope.ServiceProvider.GetRequiredService<ShopDbContext>();
   ```

5. **`Wait`, drop или `TryWrite` + 503.** `await WriteAsync` внутри запроса покупает back-pressure ценой задержки, которая переезжает к клиенту. Drop-режим держит скорость записи, но теряет данные. Отказ держит сервер живым, а клиент получает ошибку и должен повторить запрос.

## In Production

Распродажа. `EmailWorker` читает unbounded-канал, SMTP-провайдер режет скорость отправки. Час память API-пода растёт по прямой, затем pod убивают по OOM. Вместе с ним пропадают все подтверждения, которые ждали в очереди, а клиенты пишут в поддержку «где письмо?».

Исправление: письмо больше не живёт в памяти. Заказ и строка outbox пишутся одним `SaveChangesAsync`, то есть в одной транзакции ([[Transactional Outbox]]). Relay читает неотправленные строки, шлёт письма с try/catch на каждое и помечает их отправленными. Канал остался только сигналом «в outbox есть работа»: relay просыпается сразу, а не на следующем опросе.

Выигрываем: письмо не теряется ни при крэше, ни при деплое, память не растёт, длина outbox видна в метриках. Платим: таблица outbox и relay в коде, а если сигнал пропал (рестарт, полный канал), письмо уходит только со следующим опросом relay, через секунды.

```csharp
// ❌ BAD: TryWrite у unbounded всегда true — очередь растёт без предела
builder.Services.AddSingleton(Channel.CreateUnbounded<OrderPlaced>());

app.MapPost("/orders", async (CreateOrder cmd, OrderService orders,
    Channel<OrderPlaced> emails, CancellationToken ct) =>
{
    OrderPlaced placed = await orders.PlaceAsync(cmd, ct);
    emails.Writer.TryWrite(placed);                 // результат никто не проверяет
    return Results.Accepted($"/orders/{placed.OrderId}");
});

// ✅ GOOD: заказ и outbox — одна транзакция; канал только будит relay
builder.Services.AddSingleton(Channel.CreateBounded<Guid>(new BoundedChannelOptions(1)
    { FullMode = BoundedChannelFullMode.DropWrite }));   // сигнал уже есть → лишний не нужен

app.MapPost("/orders", async (CreateOrder cmd, ShopDbContext db,
    Channel<Guid> outboxSignal, CancellationToken ct) =>
{
    Order order = Order.Place(cmd);
    db.Orders.Add(order);
    db.OutboxMessages.Add(OutboxMessage.For(new OrderPlaced(order.Id, order.CustomerEmail)));
    await db.SaveChangesAsync(ct);                  // заказ и письмо сохраняются вместе или никак
    outboxSignal.Writer.TryWrite(order.Id);         // fast path; сигнал потерян → relay найдёт строку опросом
    return Results.Accepted($"/orders/{order.Id}");
});
```

## Questions

> [!qard]- Чем `Channel<T>` лучше `BlockingCollection<T>` в ASP.NET Core?
> `Take()` держит поток, пока ждёт элемент; `ReadAsync` и `ReadAllAsync` возвращают поток в пул.
> Под нагрузкой десятки заблокированных потоков пула ведут к [[Thread Pool Starvation]].
> `BlockingCollection` по-прежнему нормальный выбор для чисто синхронного кода, например консольного pipeline-а.

> [!qard]- Что такое back-pressure и как его даёт bounded-канал?
> Это механизм, который замедляет producer-а до скорости consumer-а.
> В режиме `Wait` полный канал заставляет `WriteAsync` ждать места, поэтому producer не может уйти вперёд больше чем на capacity элементов.
> Цена — задержка на стороне producer-а: в web-приложении её видит клиент.

> [!qard]- Какой `BoundedChannelFullMode` выбрать для писем, а какой для котировок?
> Критерий один: можно ли потерять элемент.
> Письмо с подтверждением терять нельзя → `Wait`.
> Котировка устаревает со следующей ценой → `DropOldest` плюс `itemDropped`, чтобы считать потери.

> [!qard]- Как корректно остановить consumer канала?
> Producer-ы вызывают `Writer.Complete()` после того, как закончили все; consumer дочитывает буфер и выходит из `await foreach`.
> При остановке сервиса `stoppingToken` отменяет чтение, и `ReadAllAsync` бросает `OperationCanceledException`.
> Непрочитанное остаётся в памяти и пропадает вместе с процессом, если его не дочитать заранее.

> [!qard]- Когда channel не подходит и нужен брокер сообщений?
> Когда работа должна пережить рестарт или её разбирают несколько экземпляров сервиса.
> Канал — объект в памяти одного процесса: нет хранения на диске, нет доставки между процессами.
> Брокер даёт это ценой инфраструктуры и сетевой задержки на каждое сообщение.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Multithreading]]
- [[Concurrent Collections]] — `ConcurrentQueue`, `BlockingCollection` подробно.
- [[Async and Await|Asynchronous Execution]]
- [[Async Streams]] — `IAsyncEnumerable` и `await foreach`.
- [[CancellationToken]]
- [[Thread Pool Starvation]] — почему блокирующее ожидание опасно.
- [[Background Services]] — хостинг consumer-а.
- [[Graceful Shutdown]] — как дочитать буфер при остановке.
- [[Dependency Injection]] — scoped-сервисы внутри singleton.
- [[TPL Dataflow]]
- [[Transactional Outbox]]

## References

- [Channels (.NET)](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels) — модель, API, bounded/unbounded, back-pressure, несколько producer-ов и consumer-ов.
- [BoundedChannelFullMode](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.boundedchannelfullmode) и [Channel.CreateBounded](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channel.createbounded) — режимы полного канала, `itemDropped`.
- [ChannelReader.ReadAllAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelreader-1.readallasync), [ChannelReader.Completion](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelreader-1.completion), [ChannelReader.Count](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelreader-1.count).
- [ChannelWriter.Complete](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelwriter-1.complete), [ChannelWriter.TryComplete](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelwriter-1.trycomplete), [ChannelClosedException](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelclosedexception).
- [ChannelOptions](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channeloptions) — `SingleReader`, `SingleWriter`, `AllowSynchronousContinuations`.
- [dotnet/runtime: BoundedChannel.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Threading.Channels/src/System/Threading/Channels/BoundedChannel.cs), [UnboundedChannel.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Threading.Channels/src/System/Threading/Channels/UnboundedChannel.cs), [ChannelUtilities.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Threading.Channels/src/System/Threading/Channels/ChannelUtilities.cs) — drop-режимы, завершение с ошибкой, competing consumers.
- [An Introduction to System.Threading.Channels (.NET Blog)](https://devblogs.microsoft.com/dotnet/an-introduction-to-system-threading-channels/).
- [BlockingCollection.Take](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.blockingcollection-1.take).
- [BackgroundService.ExecuteAsync](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.backgroundservice.executeasync), [Unhandled exceptions from a BackgroundService (.NET 6)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/6.0/hosting-exception-handling), [Use scoped services within a BackgroundService](https://learn.microsoft.com/en-us/dotnet/core/extensions/scoped-service).
