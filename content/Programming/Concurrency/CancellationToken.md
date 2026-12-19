---
publish: true
title: CancellationToken
created: 2026-12-10
modified: 2026-12-19T11:26:25.210Z
published: 2026-12-19T11:26:25.210Z
tags:
  - async
  - cancellation
  - concurrency
  - aspnet-core
summary: "Отмена в .NET кооперативная: CancellationTokenSource выставляет флаг, а код сам проверяет токен и выходит. Код, до которого токен не дошёл, отменить нельзя."
format: focused
status: in-progress
order: 10
---

> [!summary]
> Отмена в .NET кооперативная: `CancellationTokenSource` выставляет флаг, а код, получивший `CancellationToken`, сам проверяет его и выходит. Два повода остановиться склеивают в один linked token, а таймаут — это тот же токен с таймером. Код, до которого токен не дошёл, отменить нельзя.

## Cooperative Cancellation

Остановить чужой код посреди работы в .NET нельзя, его можно только попросить остановиться. Раньше был `Thread.Abort`, но он обрывал поток в любой точке, например посреди записи файла или с наполовину обновлёнными данными. В .NET Core и .NET 5+ он не работает.

Вместо этого код сам проверяет, не просили ли его остановиться. Например, импорт файлов заказов, который пользователь может прервать кнопкой «Стоп»:

```csharp
using var cts = new CancellationTokenSource();   // кнопка «Стоп» вызывает cts.Cancel()
await ImportOrdersAsync(files, cts.Token);

async Task ImportOrdersAsync(IReadOnlyList<string> files, CancellationToken ct)
{
    foreach (var file in files)
    {
        ct.ThrowIfCancellationRequested();          // проверка перед каждым файлом
        await _repository.SaveAsync(await ParseAsync(file, ct), ct);
    }
}
```

Здесь работают два типа. `CancellationTokenSource` — тот, кто отменяет: у него есть `Cancel()`. `CancellationToken` умеет только смотреть: `IsCancellationRequested` и `ThrowIfCancellationRequested()`. Метод получает токен, поэтому не может отменить чужие операции, а только услышать отмену. Такая модель называется cooperative cancellation: тот, кто отменяет, только просит, а остановиться должен сам код.

```mermaid
flowchart LR
    S["cts.Cancel()"] -- "выставляет флаг" --> T["cts.Token"]
    T --> I["ImportOrdersAsync"]
    I -- "перед следующим файлом" --> E["OperationCanceledException"]
    I -- "передаёт ct" --> R["SaveAsync(order, ct)"]
    R --> Q["просит базу прервать запрос"]
```

Отсюда главное следствие: `Cancel()` только выставляет флаг и не ждёт, пока работа остановится. Метод, который не проверяет токен и не передаёт его дальше, доработает до конца, сколько бы раз его ни отменяли. А отменённый токен уже не сбросить, поэтому для новой операции создают новый `CancellationTokenSource`.

## OperationCanceledException

Отменённая операция сообщает об этом исключением, а не возвращаемым значением. Можно проверить `IsCancellationRequested` и тихо выйти, но тогда вызывающий код решит, что работа сделана целиком. Поэтому обычно вызывают `ThrowIfCancellationRequested()`: он бросает `OperationCanceledException`, если токен отменён.

Задача, из которой вылетело это исключение, заканчивается не так, как при ошибке:

```mermaid
stateDiagram-v2
    state "выполняется" as Running
    [*] --> Running
    Running --> RanToCompletion: return
    Running --> Faulted: другое исключение
    Running --> Canceled: OperationCanceledException
```

Async-метод с `OperationCanceledException` переводит свою задачу в состояние `Canceled`, а не `Faulted`. `await` такой задачи снова бросает `OperationCanceledException` или его наследника `TaskCanceledException`, поэтому ловят базовый тип.

С `Task.Run(work, token)` токен проверяется только до старта: если он уже отменён, делегат не запустится. Дальше делегат должен сам проверять `ct`, иначе токен его не остановит.

В логах отмена не должна выглядеть как сбой. Широкий `catch (Exception)` пишет её как ошибку, а цикл повторов ещё и повторяет отменённую операцию. Отмену ловят отдельно и проверяют, чей это токен:

```csharp
try { await ImportOrdersAsync(files, ct); }
catch (OperationCanceledException) when (ct.IsCancellationRequested)
{
    _logger.LogInformation("Импорт остановлен пользователем");  // наша отмена, не ошибка
}
```

Если `ct` не отменён, а исключение всё равно прилетело, это чужой таймаут где-то внутри. Фильтр его пропустит, и он уйдёт выше как настоящая ошибка.

## Cancellation Callbacks

Не всякое ожидание умеет проверять токен, и тогда токену дают callback, который прервёт это ожидание снаружи. Например, старый SDK принимает только вызов `Abort()` и ничего не знает о токенах:

```csharp
public async Task<Report> DownloadAsync(CancellationToken ct)
{
    using var registration = ct.Register(() => _legacyClient.Abort());
    return await _legacyClient.DownloadReportAsync();  // Abort() прервёт загрузку
}
```

`Register` возвращает `CancellationTokenRegistration` — запись о том, что этот callback подписан на токен. Её `Dispose` отписывает callback, поэтому здесь стоит `using`. Без него callback и всё, что он захватил, остаются в источнике токена. С токеном, который живёт весь процесс, это утечка памяти.

Callback выполняется синхронно, прямо внутри `Cancel()`, на том потоке, который его вызвал. Допустим, загрузку отчёта запускают из окна, а кнопка «Стоп» вызывает `cts.Cancel()` в UI-потоке. Если `_legacyClient.Abort()` зависнет, вместе с ним зависнут кнопка и всё окно. А исключение из callback вылетит из самого `Cancel()`, то есть прямо в обработчик кнопки. Поэтому callback должен быть коротким и не бросать.

## Linked Tokens

Часто работу должны остановить сразу два повода, а метод принимает один токен. Например, фоновый экспорт заказов надо прервать и при остановке приложения, и по кнопке «Отменить экспорт». Об остановке сообщает `stoppingToken` — токен, который хост отменяет, когда приложение завершается, а кнопка отменяет свой `exportCts`:

```csharp
using var linked = CancellationTokenSource.CreateLinkedTokenSource(
    stoppingToken, exportCts.Token);
await ExportAsync(orders, linked.Token);
```

`CreateLinkedTokenSource` создаёт новый `CancellationTokenSource`, чей токен отменится, как только отменят любой из переданных токенов. Такой токен называют linked token. Внутри источник подписывает свой callback на каждого родителя, и каждая такая подписка хранится в родителе.

Вот почему linked source обязательно освобождают: его `Dispose` снимает эти подписки. Если в цикле создавать linked source на каждый заказ и не делать `Dispose`, подписки копятся в `stoppingToken`, который живёт до остановки процесса. Память растёт с каждым заказом, хотя сами заказы давно обработаны.

```mermaid
flowchart LR
    A["stoppingToken"] -- "остановка приложения" --> L["linked.Token"]
    B["exportCts.Token"] -- "кнопка «Отменить экспорт»" --> L
    L --> E["ExportAsync(orders, ct)"]
    C["linked.Cancel()"] --> L
    C -. "вверх не идёт" .-> N["stoppingToken не тронут"]
```

Отмена идёт только вниз. `linked.Cancel()` отменит экспорт, но не остановит приложение и не нажмёт кнопку за пользователя.

## Timeouts

Таймаут в .NET — это тот же токен отмены, который отменяется по таймеру. `CancelAfter(TimeSpan)` заводит такой таймер на существующем источнике, а `new CancellationTokenSource(TimeSpan)` делает то же самое при создании. Таймер держит ресурсы, поэтому источник с таймаутом тоже создают через `using`.

Например, запрос курса валют должен уложиться в 2 секунды, но и отмену вызывающего кода нельзя потерять:

```csharp
public async Task<Rate> GetRateAsync(string currency, CancellationToken ct)
{
    using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
    cts.CancelAfter(TimeSpan.FromSeconds(2));
    try { return await _ratesApi.GetAsync(currency, cts.Token); }
    catch (OperationCanceledException) when (!ct.IsCancellationRequested)
    {
        throw new TimeoutException($"Курс {currency} не пришёл за 2 секунды");
    }
}
```

По типу исключения таймаут не отличить от обычной отмены: в обоих случаях прилетает `OperationCanceledException`. Отличают по токену вызывающего кода. Если `ct` не отменён, сработал наш таймер, и наружу уходит понятный `TimeoutException`.

В .NET есть и готовые таймауты, но ведут они себя по-разному:

| Способ | Что останавливает | Что прилетает |
|---|---|---|
| `CancelAfter` | всё, что слушает токен | `OperationCanceledException` |
| `HttpClient.Timeout` | HTTP-запрос; по умолчанию 100 секунд | `TaskCanceledException` с `TimeoutException` внутри |
| `Task.WaitAsync(TimeSpan)` | только ожидание, сама операция идёт дальше | `TimeoutException` |

У `HttpClient.Timeout` по умолчанию 100 секунд, а для вызова, который должен уложиться в 2 секунды, это слишком долго. Поэтому в такой вызов передают свой токен с таймаутом.

Главная ловушка здесь в `WaitAsync`. Вызывающий код получил `TimeoutException` и пошёл дальше, а запрос к базе или внешнему API продолжает работать и тратить соединение. Чтобы операция действительно остановилась, ей передают токен.

## Request Cancellation in ASP.NET Core

Когда клиент закрыл соединение, продолжать его запрос обычно незачем. Для этого у запроса есть `HttpContext.RequestAborted` — токен, который отменяется, когда клиент отключился. Параметр `CancellationToken` в action контроллера или в обработчике minimal API ASP.NET Core связывает с ним сам.

Например, отчёт по заказам считается 40 секунд, а пользователь закрыл вкладку через 2:

```mermaid
sequenceDiagram
    participant C as Браузер
    participant K as Kestrel
    participant H as GetReport(ct)
    participant D as SQL Server
    C->>K: GET /reports/sales
    K->>H: ct = RequestAborted
    H->>D: ToListAsync(ct), запрос на 40 с
    C--xK: вкладка закрыта через 2 с
    K->>H: RequestAborted отменён
    H->>D: прервать запрос
    H-->>K: OperationCanceledException
```

Если токен передан в EF Core, EF Core попросит SQL Server прервать запрос, ведь отчёт уже никто не увидит. Без токена запрос доработает все 40 секунд и займёт соединение из пула.

С записью всё сложнее. Допустим, обработчик списал деньги у платёжного провайдера и затем вызывает `SaveChangesAsync(ct)`. Если клиент ушёл именно в этот момент, `SaveChangesAsync` увидит отменённый токен и бросит `OperationCanceledException`, не записав заказ. Деньги списаны, а заказа нет. Поэтому токен запроса передают в чтение и в работу, которую не жалко бросить. Списание денег — точка невозврата: после него запись делают с `CancellationToken.None`, чтобы она дошла до конца.

## Graceful Shutdown

При остановке приложения фоновая работа получает свой токен отмены. Это `stoppingToken`, параметр `ExecuteAsync` у `BackgroundService`. Когда хост останавливается, например по Ctrl+C или SIGTERM от Kubernetes, он отменяет этот токен и ждёт, пока `ExecuteAsync` завершится.

Например, worker, который рассылает накопленные сообщения пачками по 100:

```csharp
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    while (!stoppingToken.IsCancellationRequested)
    {
        var batch = await _messages.TakeAsync(100, stoppingToken);
        await _publisher.PublishAsync(batch, CancellationToken.None); // пачку доводим до конца
        await Task.Delay(TimeSpan.FromSeconds(1), stoppingToken);
    }
}
```

Новую пачку при остановке брать не нужно, поэтому выборка и пауза слушают `stoppingToken`. Начатую пачку лучше дописать. Если оборвать её посередине, часть сообщений уже уйдёт, но не будет отмечена как отправленная, и после перезапуска worker отправит их второй раз.

Ждать хост будет не вечно. `HostOptions.ShutdownTimeout` по умолчанию 30 секунд, и после него хост перестаёт ждать и завершает остановку. Пачка, которая публикуется дольше, всё равно оборвётся, поэтому её размер подбирают так, чтобы она укладывалась в этот срок.

## Key Takeaways

- Отмена кооперативная: `Cancel()` только выставляет флаг, а код сам проверяет токен и выходит.
- `CancellationTokenSource` отменяет, `CancellationToken` только слушает. Метод без токена отменить нельзя.
- `OperationCanceledException` переводит задачу в `Canceled`. Ловят базовый `OperationCanceledException` с фильтром по своему токену.
- Callback из `Register` выполняется синхронно внутри `Cancel()`; регистрацию освобождают через `Dispose`.
- Linked token отменяется от любого родителя. Без `Dispose` его подписки копятся в долгоживущем токене.
- Таймаут — это токен с таймером. Таймаут от отмены вызывающего кода отличают по токену вызывающего, а `WaitAsync` операцию не останавливает.
- Параметр `CancellationToken` в ASP.NET Core — это `RequestAborted`. Его передают в чтение, а запись после точки невозврата делают с `CancellationToken.None`.
- `BackgroundService` останавливается через `stoppingToken`; хост ждёт 30 секунд по умолчанию.

## Questions

> [!qard]- Почему в .NET нельзя принудительно остановить чужой код?
> `Thread.Abort` обрывал поток в любой точке и мог оставить данные наполовину обновлёнными. В .NET Core и .NET 5+ он не работает, а отмена кооперативная: код сам проверяет токен.

> [!qard]- Зачем отдельные `CancellationTokenSource` и `CancellationToken`?
> Источник умеет отменять, токен только слушать. Метод получает токен и не может отменить чужие операции.

> [!qard]- Чем `ThrowIfCancellationRequested` лучше проверки `IsCancellationRequested` с `return`?
> Тихий `return` выглядит как успешное завершение. Исключение переводит задачу в `Canceled`, и вызывающий код знает, что работа не доделана.

> [!qard]- Остановит ли токен, переданный в `Task.Run`, уже запущенный делегат?
> Нет. `Task.Run` проверяет токен только до старта, а запущенный делегат должен сам проверять токен.

> [!qard]- Как отличить таймаут от отмены вызывающим кодом?
> По токену: если `OperationCanceledException` прилетело, а токен вызывающего кода не отменён, сработал собственный таймер. Обычно его превращают в `TimeoutException`.

> [!qard]- Зачем делать `Dispose` у linked `CancellationTokenSource`?
> Он подписан callbacks на родительские токены. Без `Dispose` регистрации остаются в долгоживущем родителе, и память растёт.

> [!qard]- Нужно ли передавать токен запроса в запись в базу?
> Не всегда. После точки невозврата, например после списания денег, запись делают с `CancellationToken.None`, иначе ушедший клиент оставит систему в половинчатом состоянии.

> [!qard]- Что делает `Task.WaitAsync(TimeSpan)` по истечении времени?
> Бросает `TimeoutException` и перестаёт ждать, но сама операция продолжает работать. Чтобы её остановить, нужен токен.

## References

- [Cancellation in managed threads — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads)
- [Task cancellation — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/task-cancellation)
- [CancellationTokenSource Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource)
- [CancellationTokenSource.Cancel — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.cancel)
- [CancellationToken.Register — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtoken.register)
- [Thread.Abort — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.thread.abort)
- [HttpClient.Timeout — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.timeout)
- [HttpClient.SendAsync — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.sendasync)
- [Task.WaitAsync — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.waitasync)
- [HttpContext.RequestAborted — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.httpcontext.requestaborted)
- [Model binding in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/mvc/models/model-binding)
- [.NET Generic Host: shutdown timeout — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/generic-host)
- [Background tasks with hosted services — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/hosted-services)
- [dotnet/runtime: AsyncTaskMethodBuilderT.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncTaskMethodBuilderT.cs)
