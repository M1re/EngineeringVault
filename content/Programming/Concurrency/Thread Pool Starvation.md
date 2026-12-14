---
publish: true
title: Thread Pool Starvation
created: 2026-12-10
modified: 2026-12-14T16:20:37.625Z
published: 2026-12-14T16:20:37.625Z
tags:
  - thread-pool
  - async-await
  - concurrency
  - performance
summary: Starvation — потоки пула заблокированы ожиданием, работа стоит в очереди, а пул добавляет потоки медленно; самая частая причина — sync over async
status: done
order: 13
prereqs:
  - "[[Threads and the Thread Pool]]"
  - "[[Async and Await]]"
---

> [!summary]
> Thread pool starvation — в очереди пула есть работа, а свободного потока нет: потоки заблокированы ожиданием, CPU при этом низкий. Самая частая причина — sync over async (`.Result`, `.Wait()`), а пул добавляет новые потоки медленно.
> Под нагрузкой это превращает «медленный вызов» в сервис, у которого время ответа растёт в разы.

## What Starvation Is

**Что такое thread pool starvation — и почему CPU при этом почти ноль?**

Worker thread пула берёт work items из очереди и выполняет их. Если все потоки заняты, новая работа ждёт в очереди. Как устроены пул и его очереди — в [[Threads and the Thread Pool]].

**Starvation** — в очереди есть работа, а свободного потока нет. Потоки при этом не считают, а **заблокированы**: каждый ждёт чего-то и ничего не делает.

Это не «слишком много context switches». Заблокированный поток не стоит на CPU. Поэтому CPU намного ниже 100%, а время ответа растёт. Переключения — проблема слишком многих _runnable_ потоков, это другой случай.

Если все потоки заняты расчётами и CPU на 100%, это перегрузка CPU, а не starvation. Её лечат иначе: меньше работы или больше ядер.

Пример на всю заметку: checkout-сервис на ASP.NET Core в распродажу. `OrderService` вызывает платёжный шлюз через `PaymentClient.ChargeAsync`, шлюз отвечает ~300 ms.

## Sync over Async

**В ASP.NET Core по умолчанию нет `SynchronizationContext`. Почему `.Result` там всё равно нельзя?**

**Sync over async** — синхронное ожидание async-метода: `.Result`, `.Wait()`, `GetAwaiter().GetResult()`. Это самая частая причина starvation.

`await` на время I/O отпускает поток: он обслуживает другие work items, а после ответа метод продолжает любой поток пула. `.Result` блокирует вызывающий поток до конца операции. Worker стоит все 300 ms ожидания шлюза вместо микросекунд работы.

Заблокированный так поток проводит около трёх checkout в секунду. Сотни одновременных checkout занимают все worker-ы. С `await` небольшой пул держит тысячи одновременных запросов.

ASP.NET Core по умолчанию не ставит свой `SynchronizationContext`, поэтому deadlock-а как в WPF нет. Но поток всё равно заблокирован, и в веб-приложении так делать нельзя. Как тот же `.Result` вешает UI — в [[SynchronizationContext and ConfigureAwait]].

`GetAwaiter().GetResult()` не лучше. Он бросает исходное исключение вместо `AggregateException`, но блокирует поток так же.

Тот же вызов шлюза, заблокированный и асинхронный:

```csharp
// ❌ BAD: синхронная обёртка над async-клиентом
public OrderResult PlaceOrder(Order order)
{
    PaymentResult payment = _payments.ChargeAsync(order, CancellationToken.None).Result;   // ❌ worker стоит ~300 ms, пока шлюз отвечает
    return payment.IsApproved ? OrderResult.Placed(order.Id) : OrderResult.PaymentDeclined(order.Id);
}

// ✅ GOOD: на время ответа шлюза поток возвращается в пул
public async Task<OrderResult> PlaceOrderAsync(Order order, CancellationToken ct)
{
    PaymentResult payment = await _payments.ChargeAsync(order, ct);
    return payment.IsApproved ? OrderResult.Placed(order.Id) : OrderResult.PaymentDeclined(order.Id);
}
```

## Why the Pool Cannot Save Itself

**Пул же умеет добавлять потоки. Почему сервис не восстанавливается сам?**

`.Result` ждёт, пока `ChargeAsync` завершится. После ответа шлюза остаток `ChargeAsync` должен выполнить поток пула. Свободных потоков нет. После ответа шлюза continuation `ChargeAsync` встаёт в очередь пула — за уже ждущими новыми checkout.

До минимума (по умолчанию — число ядер) пул создаёт потоки по запросу. Выше минимума он добавляет их медленно. В демо Learn после быстрого скачка до 2–3× ядер шло 1–2 потока в секунду. При сотнях запросов в секунду это капля.

Новый поток берёт из очереди первый work item, обычно новый checkout, а не continuation. Он тоже блокируется на `.Result`, и очередь не уменьшается. Получается замкнутый круг.

Рост идёт, пока потоков не станет достаточно для всей работы, пул не упрётся в максимум или CPU не загрузится. Если нагрузка скачет или сервис перезапускается, пул каждый раз голодает заново.

Дальше возможен каскад: health checks не успевают ответить, балансировщик выводит инстанс, его трафик уходит на соседей, и они голодают тоже.

С .NET 6 для работы, которая ждёт другую задачу (типичный sync over async), пул добавляет потоки по отдельному, более быстрому правилу. Starvation становится короче, но не исчезает.

Цикл, из которого пул не выходит сам:

```mermaid
flowchart TD
    A["Checkout занимает worker"] --> B["worker ждёт .Result"]
    B --> C["Шлюз ответил: остаток ChargeAsync в очереди пула"]
    C --> D{"Есть свободный worker?"}
    D -- "нет, все ждут .Result" --> E["Пул медленно добавляет поток"]
    E --> F["Новый поток берёт новый checkout"]
    F --> B
    D -- "да" --> G["ChargeAsync завершается, worker свободен"]
```

## Hidden Blocking

**В коде нет ни одного `.Result`, а пул всё равно голодает. Что ещё блокирует поток?**

Любое ожидание без `await` держит worker. Кроме sync over async это долгий или contended `lock`, `Monitor.Enter`, `SemaphoreSlim.Wait`, `ManualResetEventSlim.Wait`. И синхронные перегрузки, у которых есть async-аналог: `HttpClient.Send`, `DbContext.SaveChanges`. I/O и доступ к данным вызывают асинхронно, если async API есть.

Sync over async прячется и в API фреймворка: `HttpContext.Request.Form` (вместо `ReadFormAsync`), синхронное чтение `Request.Body`, `IEnumerable<T>` из action — сериализатор перебирает его синхронно.

`.Result` прячется в местах, которые легко пропустить. Например: фабрика в DI, конструктор, static constructor ([[Static Members and Type Initialization]]), `Dispose` асинхронного ресурса, синхронный метод SDK. Такое видно только в стеке.

Быстрый ввод потоков из .NET 6 работает только для ожидания другой задачи. `Thread.Sleep`, `lock`, `SemaphoreSlim.Wait`, синхронный I/O по-прежнему идут медленным путём.

Retry в `PaymentClient` без единого `.Result`, который всё равно держит поток:

```csharp
// ❌ BAD
catch (HttpRequestException) when (attempt < MaxAttempts)
{
    Thread.Sleep(backoff); // ❌ нет .Result, а поток пула всё равно стоит
}

// ✅ GOOD: таймер без потока, поток свободен на время паузы
catch (HttpRequestException) when (attempt < MaxAttempts)
{
    await Task.Delay(backoff, ct);
}
```

## Symptoms and Diagnosis

**p99 вырос в десять раз, CPU 15%. Как доказать, что это starvation, а не медленная база?**

Главные сигналы: число потоков пула медленно и ровно растёт, а CPU намного ниже 100%. Счётчик — `dotnet.thread_pool.thread.count` на .NET 9+. На .NET 8 и ниже `dotnet-counters` показывает старый `threadpool-thread-count`. Часто, но не всегда, растёт и `dotnet.thread_pool.queue.length`. Сами инструменты — в [[Profiling]].

Если число потоков остановилось выше ~3× ядер, код обычно блокирует потоки, а пул компенсирует это числом.

Медленная база с `await` поток не держит. Время ответа растёт, а потоков пулу для этого не нужно.

Доказательство — стеки. `dotnet-stack report` печатает managed-стеки всех потоков. При starvation в выводе много одинаковых стеков. Для `.Result` сверху идут `ManualResetEventSlim.Wait`, `Task.SpinThenBlockingWait`, `Task.InternalWaitCore`, ``Task`1.GetResultCore``, ниже — метод, который блокирует. Frame `ThreadPoolWorkQueue.Dispatch` внизу значит, что это поток пула.

`dotnet-stack` ловит только постоянную блокировку. Для редкой нужен trace через `dotnet-trace`; dump — в [[Memory Dumps]].

| | Starvation | Перегрузка CPU | Медленная зависимость (`await`) |
|---|---|---|---|
| CPU | намного ниже 100% | около 100% | низкий |
| Потоки пула | медленно растут | не главный сигнал | ожидание поток не держит |
| Стеки | много одинаковых в `Wait` | в вычислениях | без блокирующих frame-ов |
| Лечение | не блокировать потоки | меньше работы, больше ядер | чинить зависимость |

Две команды на живом процессе: сначала счётчики, потом стеки.

```bash
dotnet-counters monitor -n Checkout --counters System.Runtime
dotnet-stack report -n Checkout
```

## Fixes

**Нашли `.Result` в checkout. Поднять `SetMinThreads` или переписывать?**

Настоящий фикс один: потоки пула не должны блокироваться. Async all the way — от `HttpClient` до action контроллера, весь стек вызовов async. `CancellationToken` передают по цепочке ([[CancellationToken]]).

Если граница синхронная (фабрика в DI, конструктор), ожидание переносят туда, где `await` разрешён. Например, в top-level `Program.cs` до `Build()` или в `async Task Main`.

`ThreadPool.SetMinThreads` — пластырь на время инцидента. Потоки до нового минимума появляются сразу. Цена — больше context switches, дольше обход стеков в GC, больше памяти. Причина остаётся. Механика — в [[Threads and the Thread Pool]].

Блокировку, которую не убрать (драйвер только с sync API), изолируют. Ограничивают число одновременных вызовов через `SemaphoreSlim` ([[Locks and Synchronization]]) или выносят на свои потоки.

Тарифы из конфиг-сервиса: синхронная фабрика в DI против загрузки в `Program.cs`.

```csharp
// ❌ BAD: фабрика синхронная, .Result держит поток пула при первом resolve
builder.Services.AddSingleton<TariffTable>(sp =>
    sp.GetRequiredService<TariffConfigClient>().GetTariffsAsync().Result);

// ✅ GOOD: top-level Program.cs разрешает await — тарифы грузятся до Build()
var configClient = new TariffConfigClient(new HttpClient()); // разовый вызов при старте
TariffTable tariffs = await configClient.GetTariffsAsync();
builder.Services.AddSingleton(tariffs);
var app = builder.Build();
```

## Pitfalls & Trade-offs

1. **`SetMinThreads` как постоянный фикс.** Выигрыш: пик переживается без ожидания новых потоков. Цена: каждый поток резервирует стек (1.5 MB на Windows и macOS, 8 MB на Linux — это адресное пространство; физическая память выделяется по мере использования). Потолок просто сдвигается. Подняли минимум до 500, следующая распродажа больше — снова starvation. Learn прямо пишет, что в большинстве случаев пул лучше справляется своим алгоритмом.

2. **`Task.Run` вокруг блокирующего вызова.** ASP.NET Core и так выполняет код на потоках пула. `Task.Run` добавляет лишнее планирование, а блокирующий код занимает уже другой поток пула.
   ```csharp
   PaymentResult payment = await Task.Run(() => _payments.Charge(order)); // ❌ те же 300 ms, просто на соседнем потоке
   ```

3. **В тестах starvation не видна.** Один тестировщик на прогретом сервисе её не вызовет. В простое пул убирает лишние потоки сверх минимума, и следующий всплеск снова наращивает их по 1–2 в секунду. Load test должен давать всплеск concurrency, а не ровный RPS. Он дороже, зато проблема видна до релиза.

4. **`Parallel.ForEach` с блокирующим I/O внутри запроса.** Он берёт столько потоков, сколько даёт планировщик, а по умолчанию это потоки пула. Для долгих тел эвристика может впрыснуть слишком много потоков, и один запрос объедает соседей. Замена — `Parallel.ForEachAsync` с async-телом (`await` на I/O): по умолчанию не больше `ProcessorCount` операций параллельно. Подробно — [[Parallel Programming]].

## In Production

Распродажа. Раз в час p99 всех endpoints прыгает до секунд на одну-две минуты. CPU низкий, ошибок в логах нет. Час — это срок жизни OAuth-токена платёжного шлюза. Цифры иллюстративные.

`dotnet-stack report` показывает сотни потоков с одним стеком: `ManualResetEventSlim.Wait` → `Task.SpinThenBlockingWait` → `Task.InternalWaitCore` → ``Task`1.GetResultCore`` → `PaymentTokenCache.GetToken`. Токен истёк, каждый запрос к шлюзу синхронно ждёт refresh.

```csharp
// ❌ BAD: DelegatingHandler асинхронный, а токен берётся синхронно
protected override Task<HttpResponseMessage> SendAsync(
    HttpRequestMessage request, CancellationToken cancellationToken)
{
    string token = _tokens.GetToken(); // ❌ внутри .Result на refresh
    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
    return base.SendAsync(request, cancellationToken);
}

// ✅ GOOD: await по всей цепочке, refresh выполняет один запрос
protected override async Task<HttpResponseMessage> SendAsync(
    HttpRequestMessage request, CancellationToken cancellationToken)
{
    string token = await _tokens.GetTokenAsync(cancellationToken);
    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
    return await base.SendAsync(request, cancellationToken);
}

// PaymentTokenCache
public async Task<string> GetTokenAsync(CancellationToken ct)
{
    if (_token is { } cached && cached.ExpiresAt > DateTimeOffset.UtcNow)
        return cached.Value;

    await _refreshLock.WaitAsync(ct); // SemaphoreSlim(1, 1): ждём без блокировки потока
    try
    {
        AccessToken? token = _token;
        // Пока ждали семафор, токен мог обновить другой запрос
        if (token is null || token.ExpiresAt <= DateTimeOffset.UtcNow)
            _token = token = await _authApi.RefreshAsync(ct);
        return token.Value;
    }
    finally
    {
        _refreshLock.Release();
    }
}
```

После фикса окно refresh стоит одного вызова к auth-серверу. Остальные запросы ждут его через `await` и не держат потоки.

## Questions

> [!qard]- Что такое thread pool starvation? Это из-за слишком большого числа context switches?
> Нет. Starvation — работа стоит в очереди пула, потому что все потоки заблокированы ожиданием.
> Заблокированный поток CPU не тратит, поэтому CPU низкий, а latency растёт.
> Context switches мешают, когда runnable потоков больше ядер, — это перегрузка, а не голодание.

> [!qard]- Почему `.Result` в ASP.NET Core нельзя, если `SynchronizationContext` там по умолчанию нет?
> Deadlock-а как в WPF нет, но поток пула стоит всё время I/O.
> При 300 ms на вызов один поток обслуживает несколько запросов в секунду вместо сотен.
> Под нагрузкой заблокированы все worker-ы. `GetAwaiter().GetResult()` меняет только форму исключения.

> [!qard]- Пул добавляет потоки. Почему сервис сам не выходит из starvation?
> Выше минимума потоки добавляются медленно, в демо Learn — 1–2 потока в секунду.
> Новый поток часто берёт новый входящий запрос и тоже блокируется, а continuation-ы, которые разблокировали бы ожидающих, стоят в той же очереди.
> С .NET 6 для sync over async пул растёт быстрее, но это сокращает голодание, а не убирает.

> [!qard]- p99 вырос, CPU низкий. Как отличить starvation от медленной базы?
> Смотрю число потоков пула: при starvation оно медленно и ровно растёт, часто растёт и очередь.
> Решает стек: `dotnet-stack report` покажет десятки одинаковых стеков с `GetResultCore` и `ManualResetEventSlim.Wait` над методом-виновником.
> Медленная база с `await` потоки не держит, таких стеков не будет.

> [!qard]- Метод интерфейса синхронный, а реализация может быть только async. Что делать?
> Лучше всего поменять контракт на `Task<T>` и протащить `await` до action контроллера.
> Если граница — старт приложения, ожидание переносят в top-level `Program.cs` до `Build()`.
> Если контракт не поменять, блокировку изолируют: лимит через `SemaphoreSlim` или отдельные потоки. Это осознанная цена, а не фикс.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Threads and the Thread Pool]]
- [[Async and Await]]
- [[SynchronizationContext and ConfigureAwait]]
- [[Task and TaskScheduler]]
- [[Locks and Synchronization]]
- [[Parallel Programming]]
- [[CancellationToken]]
- [[Profiling]]
- [[Memory Dumps]]
- [[Static Members and Type Initialization]]

## References

- [Debug ThreadPool starvation (.NET)](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-threadpool-starvation). Определение, сигналы, демо с `.Result`, стеки в `dotnet-stack`, `WaitHandleWait`.
- [ASP.NET Core best practices](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices). Не блокировать `Task.Wait`/`.Result`, скрытый sync over async, `Task.Run`.
- [ThreadPool.SetMinThreads](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool.setminthreads). Минимум по умолчанию и цена его повышения.
- [The managed thread pool (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/the-managed-thread-pool). Очередь work items, когда брать свои потоки.
- [Runtime configuration options for threading](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/threading). Ввод потоков при блокировке (.NET 6+), размер стека.
- [ConfigureAwait FAQ (.NET blog)](https://devblogs.microsoft.com/dotnet/configureawait-faq/). `SynchronizationContext` в ASP.NET Core.
- [Task exception handling (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/task-exception-handling). `.Result` против `GetAwaiter().GetResult()`.
- [Runtime metrics](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/built-in-metrics-runtime), [dotnet-counters](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters), [dotnet-stack](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-stack).
- [ParallelOptions.MaxDegreeOfParallelism](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.paralleloptions.maxdegreeofparallelism), [Parallel.ForEachAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.parallel.foreachasync).
