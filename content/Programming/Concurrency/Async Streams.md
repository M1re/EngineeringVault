---
publish: true
title: Async Streams
created: 2026-12-10
modified: 2026-12-14T16:20:28.171Z
published: 2026-12-14T16:20:28.171Z
tags:
  - async
  - iterators
  - streaming
summary: "Async stream (`IAsyncEnumerable<T>`) отдаёт элементы порциями по мере готовности: вызывающий перебирает их через `await foreach`, не блокирует поток на I/O и не держит всю выборку в памяти."
status: done
order: 12
prereqs:
  - "[[Async and Await]]"
  - "[[Arrays and Iterators]]"
---

> [!summary]
> `IAsyncEnumerable<T>` — async stream: элементы приходят порциями, вызывающий перебирает их через `await foreach`. В EF Core его возвращает `AsAsyncEnumerable()`.
> Так сервис отдаёт большую выборку по одной строке: первый элемент приходит сразу, память не растёт с размером результата, поток не стоит на I/O.

## Async Streams

**Как вернуть из сервиса 100 000 заказов из базы, если каждое чтение — I/O, и не держать их все в памяти?**

Producer пишет `yield return` в `async`-методе. Фича появилась в C# 8 и .NET Core 3.0. Интерфейсы есть в .NET Standard 2.1 и в пакете `Microsoft.Bcl.AsyncInterfaces`.

Два очевидных варианта не подходят:

- `Task<List<Order>>` ждёт всю выборку. Первый заказ вызывающий видит в самом конце, а память растёт с числом строк.
- `IEnumerable<Order>` ленивый, но `MoveNext()` синхронный. Каждое чтение из базы блокирует поток на всё время I/O. Под нагрузкой это ведёт к [[Thread Pool Starvation]].

`IAsyncEnumerable<Order>` берёт лучшее от обоих. Первый заказ обрабатывается, как только пришёл, и коллекция на весь результат не нужна. Пока итератор ждёт следующую строку, поток свободен.

| Тип | Первый элемент | Память | Поток во время I/O |
|---|---|---|---|
| `Task<List<T>>` | после всей выборки | растёт с числом строк | свободен |
| `IEnumerable<T>` | как только прочитан | один элемент | заблокирован |
| `IAsyncEnumerable<T>` | как только прочитан | один элемент | свободен |

Форма возвращаемого типа решает, когда вызывающий получит первый заказ:

```csharp
// первый заказ — только когда весь список собран в памяти
Task<List<OrderDto>> GetOrdersAsync(DateTime from, CancellationToken ct);

// первый заказ — сразу, но поток стоит на каждом чтении из базы
IEnumerable<OrderDto> GetOrders(DateTime from);

// первый заказ — сразу, поток не блокируется
IAsyncEnumerable<OrderDto> StreamOrdersAsync(DateTime from, CancellationToken ct = default);
```

## Async Iterators and await foreach

**Что генерирует компилятор, когда в одном методе есть и `async`, и `yield return`?**

Async iterator — метод с `async`, который возвращает `IAsyncEnumerable<T>` (или `IAsyncEnumerator<T>`) и содержит `yield return` или `yield break`. Как работают `yield` и отложенное выполнение — в [[Arrays and Iterators]]. Здесь то же самое, только с `await` внутри.

Сервис выгрузки читает заказы строка за строкой, а consumer останавливается после сотни:

```csharp
public sealed class OrderExportService(string connectionString)
{
    public async IAsyncEnumerable<OrderDto> StreamOrdersAsync(DateTime from)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(
            "SELECT Id, Total, CreatedAt FROM Orders WHERE CreatedAt >= @from", connection);
        command.Parameters.AddWithValue("@from", from);

        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())   // ждём базу, поток свободен
            yield return new OrderDto(reader.GetInt32(0), reader.GetDecimal(1), reader.GetDateTime(2));
    }
}

// Consumer
int written = 0;
await foreach (OrderDto order in exports.StreamOrdersAsync(from))
{
    await writer.WriteLineAsync(order.Id.ToString());
    if (++written == 100) break;   // break → DisposeAsync → await using закрывает reader
}
```

Контракт — два интерфейса:

- `IAsyncEnumerable<T>.GetAsyncEnumerator(CancellationToken = default)` создаёт enumerator.
- `IAsyncEnumerator<T>` наследует `IAsyncDisposable`. `MoveNextAsync()` возвращает `ValueTask<bool>`, `Current` хранит текущий элемент, `DisposeAsync()` возвращает `ValueTask`.

Почему `ValueTask<bool>`, а не `Task<bool>`. Синхронный шаг оборачивает просто `bool`. Асинхронный шаг оборачивает переиспользуемый `IValueTaskSource<bool>`, и эту роль играет сам сгенерированный объект итератора. Так без аллокации проходят и асинхронные шаги. Подробнее — [[ValueTask]].

`await foreach` — это три вызова: `GetAsyncEnumerator`, цикл `while (await MoveNextAsync())` и `await DisposeAsync()` в `finally`. Поэтому `break` не бросает итератор на полпути: `DisposeAsync` выполняет его незавершённые `finally` и `await using`.

Упрощённо цикл из примера выше разворачивается так:

```csharp
// упрощённо
IAsyncEnumerator<OrderDto> e = exports.StreamOrdersAsync(from).GetAsyncEnumerator(); // с WithCancellation(ct) сюда придёт ct
try
{
    while (await e.MoveNextAsync())   // тело итератора идёт до следующего yield return
    {
        OrderDto order = e.Current;
        await writer.WriteLineAsync(order.Id.ToString());
    }
}
finally
{
    await e.DisposeAsync();           // выполняет finally и await using итератора
}
```

Вызов `StreamOrdersAsync(from)` тело не запускает: метод только создаёт enumerable, а код тела выполняется внутри `MoveNextAsync`.

Это pull-модель: итератор читает следующую строку, только когда consumer попросил следующий заказ. Медленный consumer сам тормозит producer-а. У канала, прочитанного через `ReadAllAsync`, producer пишет независимо, пока bounded-канал не заполнится (unbounded — без ограничений), см. [[Channels]].

Один шаг цикла — один запрос consumer-а:

```mermaid
sequenceDiagram
    participant C as await foreach
    participant I as StreamOrdersAsync
    participant DB as SQL Server
    C->>I: MoveNextAsync()
    I->>DB: await ReadAsync()
    DB-->>I: строка
    I-->>C: yield return order (true)
    C->>I: MoveNextAsync()
    I->>DB: await ReadAsync()
    DB-->>I: строка
    I-->>C: yield return order (true)
    C->>I: break, DisposeAsync()
    I->>DB: await using закрывает reader
```

`await foreach` последователен. Следующий `MoveNextAsync` нельзя вызывать, пока не завершился предыдущий, и цикл это правило соблюдает сам. Для параллельной обработки есть `Parallel.ForEachAsync` с перегрузкой для `IAsyncEnumerable<T>` (.NET 6+), см. [[Parallel Programming]]. Что именно генерирует компилятор (builder, общая state machine) — в [[Async State Machine]].

## Cancellation

**Почему токен, переданный через `WithCancellation`, не отменяет мой async iterator?**

Токен consumer-а из `WithCancellation` попадает в итератор через `GetAsyncEnumerator(ct)`.

Внутри итератора этот токен виден только в параметре с атрибутом `[EnumeratorCancellation]` из `System.Runtime.CompilerServices`. Если у итератора есть параметр `CancellationToken` без атрибута — предупреждение CS8425. Если параметра нет вообще, токен из `WithCancellation` молча теряется, без предупреждения. Атрибут на двух параметрах — ошибка CS8426.

Без атрибута отмена запроса не доходит до базы:

```csharp
// ❌ BAD: CancellationToken ct = default без атрибута —
//    токен из WithCancellation в тело не попадёт (предупреждение CS8425)

// ✅ GOOD: компилятор кладёт сюда токен из GetAsyncEnumerator(ct)
public async IAsyncEnumerable<OrderDto> StreamOrdersAsync(
    DateTime from, [EnumeratorCancellation] CancellationToken ct = default)
{
    // открывает connection с CommandBehavior.CloseConnection
    await using SqlDataReader reader = await OpenOrdersReaderAsync(from, ct);
    while (await reader.ReadAsync(ct))   // токен действует, только если тело его передаёт
        yield return MapOrder(reader);
}

// Consumer
await foreach (OrderDto order in exports.StreamOrdersAsync(from).WithCancellation(ct))
    await writer.WriteLineAsync(order.Id.ToString());
```

Если токен передан и аргументом метода, и через `WithCancellation`, сгенерированный код связывает их в linked token. Тело видит отмену любого из двух. `WithCancellation` нужен, когда consumer получил чужой `IAsyncEnumerable<T>` и передать аргумент не может.

Сам токен ничего не останавливает. Тело должно передать его в свои `await` (`ReadAsync(ct)`) или проверять его само. Подробно — в [[CancellationToken]].

По умолчанию `await foreach` обрабатывает элементы в захваченном контексте. Библиотечный код пишет `source.WithCancellation(ct).ConfigureAwait(false)`, см. [[SynchronizationContext and ConfigureAwait]].

## Sources in .NET

**Где в реальном .NET-коде вы встречаете `IAsyncEnumerable<T>`, не написав ни одного `yield`?**

- **EF Core.** `AsAsyncEnumerable()` превращает `IQueryable<T>` в async stream (EF Core 3.0+). EF отдаёт приложению по одному результату и не держит всю выборку в памяти. Плоская память — только без tracking: tracking-запрос копит все сущности в ChangeTracker; проекция в DTO или `AsNoTracking()` это убирают. Пока цикл идёт, `DbContext` занят: несколько активных операций на одном контексте не поддерживаются.
- **ASP.NET Core MVC.** Action может вернуть `IAsyncEnumerable<T>`. С System.Text.Json MVC в .NET 6+ его не буферизует. В ASP.NET Core 3.0–5 MVC собирал весь поток в память, не больше `MvcOptions.MaxIAsyncEnumerableBufferLimit` элементов (по умолчанию 8192). С Newtonsoft.Json или XML-форматтерами MVC буферизует и сейчас, с тем же лимитом.
- **Channels.** `ChannelReader<T>.ReadAllAsync(ct)` отдаёт содержимое канала как поток, см. [[Channels]].
- **JSON.** `JsonSerializer.DeserializeAsyncEnumerable<T>(stream)` (.NET 6+) и `HttpClient.GetFromJsonAsAsyncEnumerable<T>` (.NET 8+) читают большой JSON-массив по элементу.
- **gRPC, клиент.** Ответ server streaming вызова читают через `await foreach` по `call.ResponseStream.ReadAllAsync()`.

Эндпоинт выгрузки просто возвращает поток, а MVC пишет JSON-массив по мере чтения:

```csharp
[ApiController]
[Route("orders")]
public sealed class OrderExportController(AppDbContext db) : ControllerBase
{
    [HttpGet("export")]
    public IAsyncEnumerable<OrderDto> Export(DateTime from) =>
        db.Orders
            .Where(o => o.CreatedAt >= from)   // уходит в SQL
            .AsNoTracking()
            .Select(o => new OrderDto(o.Id, o.Total, o.CreatedAt))
            .AsAsyncEnumerable();              // MVC + System.Text.Json: без буфера (.NET 6+)
}
```

> [!warning] Unverified
> Документация не подтверждает, что minimal API, вернувший `IAsyncEnumerable<T>`, тоже пишет JSON без буферизации (изменение .NET 6 описано только для MVC).

MVC + System.Text.Json передаёт `HttpContext.RequestAborted` в `GetAsyncEnumerator`, поэтому обрыв клиента отменяет EF-запрос.

## LINQ over Async Streams

**Можно ли написать `.Where(...).Select(...)` по `IAsyncEnumerable<T>`?**

До .NET 10 — не из BCL: операторы давал NuGet-пакет `System.Linq.Async` из проекта dotnet/reactive.

.NET 10 добавляет в BCL класс `System.Linq.AsyncEnumerable` с полным набором LINQ.

При апгрейде старый пакет вызывает ошибки неоднозначности. Прямую ссылку на `System.Linq.Async` убирают или поднимают до 7.0.0. Часть имён поменялась: `SelectAwait` стал `Select` с async-лямбдой.

С EF Core важна граница. Операторы до `AsAsyncEnumerable()` переводятся в SQL, после неё выполняются в приложении над всеми строками из базы. Поэтому фильтр ставят до границы, см. [[LINQ]].

## Pitfalls & Trade-offs

1. **Буфер посреди потока.** Кто-то добавил `.ToListAsync()` «чтобы посчитать `Count`», и выгрузка снова держит в памяти все 500 000 заказов. EF буферизует и сам, если настроена retrying execution strategy. Trade-off: список даёт `Count`, повторные проходы и свободный `DbContext` сразу после запроса. Поток даёт плоскую память и ранний первый элемент, но контекст занят до конца цикла.

2. **Медленный consumer держит `DbContext`.** На каждый заказ делается HTTP-вызов в CRM, и выгрузка идёт десять минут. Всё это время на контексте нельзя запустить другую операцию. Lazy loading в сущностях, которые MVC стримит без буфера, может запустить параллельные запросы к одному контексту. Выход: читать страницами или забирать ограниченные пачки.

3. **Ошибка приходит в цикле, а не при вызове.** Тело итератора стартует в первом `MoveNextAsync`. Значит, `ArgumentException` из проверки `from` в теле вылетит из `await foreach`, а не из строки вызова. В ASP.NET Core после отправки заголовков статус уже не поменять и exception handler не запустится: ответ можно только завершить или оборвать соединение. Выход — проверка в обычном методе:

```csharp
public IAsyncEnumerable<OrderDto> StreamOrdersAsync(DateTime from) =>
    from > DateTime.UtcNow ? throw new ArgumentOutOfRangeException(nameof(from))
                           : StreamOrdersCoreAsync(from);   // private async iterator
```

4. **Второй проход — второй запрос.** Отчёт сначала считает заказы одним `await foreach`, потом пишет их другим. Каждый перебор запускает тело заново с исходными аргументами, и база выполняет выборку дважды.

5. **Ожидание параллелизма.** Обогащение заказа идёт 200 мс, и 500 000 заказов по одному обрабатываются часами. `Parallel.ForEachAsync(source, options, body)` берёт несколько элементов сразу; без `ParallelOptions` — не больше `ProcessorCount`. Trade-off: выигрываешь throughput, платишь порядком элементов и нагрузкой на downstream-сервис.

## In Production

Отчётная система выгружает 500 000 заказов через `GET /orders/export`.

```csharp
// ❌ BAD: вся выборка в List, первый байт уходит только после последней строки
[HttpGet("export")]
public async Task<List<OrderDto>> Export(DateTime from, CancellationToken ct) =>
    await db.Orders
        .Where(o => o.CreatedAt >= from)
        .Select(o => new OrderDto(o.Id, o.Total, o.CreatedAt))
        .ToListAsync(ct);

// ✅ GOOD: MVC пишет JSON по мере чтения строк, память не растёт с числом заказов
[HttpGet("export")]
public IAsyncEnumerable<OrderDto> Export(DateTime from) =>
    db.Orders
        .Where(o => o.CreatedAt >= from)
        .AsNoTracking()
        .Select(o => new OrderDto(o.Id, o.Total, o.CreatedAt))
        .AsAsyncEnumerable();
```

Симптом BAD-версии: память запроса растёт с числом строк, а клиент ждёт до конца выборки. Например, несколько параллельных выгрузок могут довести процесс до OOM и рестарта pod-а: память запроса растёт линейно с числом строк. В GOOD-версии (проекция в DTO, без tracking) память EF не зависит от числа строк, а MVC не буферизует поток (.NET 6+, System.Text.Json). Цена — пункт 2 из Pitfalls: `DbContext` занят, пока клиент читает ответ.

## Questions

> [!qard]- Чем `IAsyncEnumerable<T>` отличается от `Task<IEnumerable<T>>`?
> `Task<IEnumerable<T>>` завершается один раз, когда готов весь результат. `IAsyncEnumerable<T>` отдаёт элементы по одному, и каждый шаг ждёт асинхронно.
> Отсюда ранний первый элемент и память, не зависящая от числа строк.
> Цена: с EF Core `DbContext` занят, пока consumer не дочитает.

> [!qard]- Что делает `await foreach` под капотом?
> Получает enumerator через `GetAsyncEnumerator(token)`, крутит `while (await e.MoveNextAsync())` и читает `Current`.
> `MoveNextAsync` возвращает `ValueTask<bool>`, чтобы асинхронные шаги переиспользовали один `IValueTaskSource<bool>`.
> В `finally` вызывается `await DisposeAsync()`, поэтому ранний выход закрывает ресурсы итератора.

> [!qard]- Зачем нужен `[EnumeratorCancellation]`?
> Он связывает токен из `GetAsyncEnumerator` (то есть из `WithCancellation`) с параметром итератора.
> Есть параметр `CancellationToken` без атрибута — компилятор лишь предупреждает CS8425; параметра нет вообще — токен из `WithCancellation` молча теряется.
> Даже с атрибутом отмена работает, только если тело передаёт токен в свои `await`.

> [!qard]- Обрабатывает ли `await foreach` элементы параллельно? Как ускорить?
> Нет: `MoveNextAsync` нельзя вызывать конкурентно, следующий шаг ждёт предыдущий.
> Ускоряют через `Parallel.ForEachAsync` по тому же `IAsyncEnumerable<T>` с `MaxDegreeOfParallelism`.
> Платишь порядком обработки и пиковой нагрузкой на базу или внешний API.

> [!qard]- Когда вернуть из API `IAsyncEnumerable<T>`, а когда список?
> Поток — для больших или неограниченных выборок: экспорт, отчёты, тикеры.
> Список — когда результат мал и ограничен: проще ошибки (статус ещё не отправлен), есть `Count`, контекст освобождается сразу.
> Для UI с пагинацией часто лучше страницы, чем поток на всю таблицу.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Async and Await]]
- [[Arrays and Iterators]]
- [[Async State Machine]]
- [[ValueTask]]
- [[CancellationToken]]
- [[SynchronizationContext and ConfigureAwait]]
- [[Channels]]
- [[Parallel Programming]]
- [[LINQ]]
- [[Thread Pool Starvation]]

## References

- Microsoft Learn — [Generate and consume async streams](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/generate-consume-asynchronous-stream)
- Microsoft Learn — [Iteration statements: `await foreach`](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/iteration-statements)
- Microsoft Learn — [Errors and warnings for iterators and `foreach` (CS8419, CS8425, CS8426)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/foreach-diagnostics)
- Microsoft Learn — [`EnumeratorCancellationAttribute`](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.enumeratorcancellationattribute)
- Stephen Toub — [Iterating with Async Enumerables in C# 8](https://learn.microsoft.com/en-us/archive/msdn-magazine/2019/november/csharp-iterating-with-async-enumerables-in-csharp-8), MSDN Magazine, Nov 2019
- csharplang — [LDM 2019-04-29](https://github.com/dotnet/csharplang/blob/main/meetings/2019/LDM-2019-04-29.md)
- EF Core — [Efficient querying: buffering and streaming](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying)
- EF Core — [Asynchronous programming](https://learn.microsoft.com/en-us/ef/core/miscellaneous/async)
- ASP.NET Core — [IAsyncEnumerable not buffered by MVC (.NET 6 breaking change)](https://learn.microsoft.com/en-us/dotnet/core/compatibility/aspnet-core/6.0/iasyncenumerable-not-buffered-by-mvc)
- ASP.NET Core source — [`SystemTextJsonOutputFormatter.cs`](https://github.com/dotnet/aspnetcore/blob/main/src/Mvc/Mvc.Core/src/Formatters/SystemTextJsonOutputFormatter.cs)
- System.Text.Json source — [`IAsyncEnumerableOfTConverter.cs`](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Collection/IAsyncEnumerableOfTConverter.cs)
- ASP.NET Core — [Handle errors](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0)
- gRPC for .NET — [Call gRPC services with the .NET client](https://learn.microsoft.com/en-us/aspnet/core/grpc/client?view=aspnetcore-10.0)
- .NET 10 — [System.Linq.AsyncEnumerable breaking change](https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/10.0/asyncenumerable)
- API — [`Parallel.ForEachAsync`](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.parallel.foreachasync), [`ChannelReader<T>.ReadAllAsync`](https://learn.microsoft.com/en-us/dotnet/api/system.threading.channels.channelreader-1.readallasync), [`JsonSerializer.DeserializeAsyncEnumerable`](https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonserializer.deserializeasyncenumerable)
