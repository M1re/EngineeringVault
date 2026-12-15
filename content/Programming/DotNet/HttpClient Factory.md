---
publish: true
title: HttpClient Factory
created: 2026-12-10
modified: 2026-12-15T14:58:05.843Z
published: 2026-12-15T14:58:05.843Z
tags:
  - http-client
  - resilience
  - dependency-injection
summary: "`new HttpClient()` на каждый запрос исчерпывает порты, а один вечный клиент не видит смену DNS; IHttpClientFactory держит пул handler-ов с ротацией, даёт typed clients и подключает resilience одним вызовом."
status: done
order: 6
prereqs:
  - "[[Dependency Injection]]"
---

> [!summary]
> `HttpClient` — лёгкий объект с настройками и заголовками; соединения держит handler под ним. Клиент на каждый запрос исчерпывает порты, один вечный клиент не замечает смену DNS. `IHttpClientFactory` переиспользует handler-ы и периодически их меняет, внедряет typed clients через DI и подключает retry и таймауты через `AddStandardResilienceHandler`.
> Это стандартный способ ходить из .NET-сервиса во внешние HTTP API: ошибка в нём роняет сервис под нагрузкой, а не в тестах.

## HttpClient Lifetime

**Почему `new HttpClient()` на каждый запрос — баг, а один `static HttpClient` на всё приложение — тоже баг?**

`HttpClient` сам в сеть не ходит. Запрос отправляет handler под ним: с .NET Core 2.1 эту работу делает `SocketsHttpHandler`. У handler-а свой connection pool. Открытое TCP-соединение переиспользуется следующими запросами, и TLS handshake делается один раз.

Первая ошибка — socket exhaustion. Она происходит так:

1. `new HttpClient()` создаёт свой handler и владеет им.
2. `Dispose` клиента закрывает handler и его соединения.
3. ОС не освобождает порт закрытого соединения сразу: соединение висит в TCP `TIME_WAIT`.
4. При большом числе запросов в секунду свободные порты кончаются, и запросы падают с `SocketException`.

Каждый такой запрос ещё и заново платит за TCP и TLS handshake.

Вторая ошибка — stale DNS. `HttpClient` резолвит DNS только при открытии соединения и не смотрит на TTL. `PooledConnectionLifetime` по умолчанию бесконечен: соединение, через которое постоянно идёт трафик, живёт вечно и не делает новый DNS lookup. Платёжный шлюз после failover переехал на новый IP ([[DNS]]), а трафик всё ещё идёт на старый.

Правильных решений два: долгоживущий клиент с ограниченным `PooledConnectionLifetime` или короткоживущие клиенты из `IHttpClientFactory`. В .NET Framework docs советуют factory.

| Вариант | Сокеты | DNS | DI и конфигурация |
|---|---|---|---|
| `new HttpClient()` на вызов | кончаются порты | свежий | нет |
| `static HttpClient` | переиспользуются | старый IP навсегда | нет |
| `static` + `PooledConnectionLifetime` | переиспользуются | обновляется при пересоздании соединения | вручную |
| `IHttpClientFactory` | переиспользуются | обновляется при ротации handler-а | `AddHttpClient`, handler-ы, resilience |

## IHttpClientFactory

**Что делает `IHttpClientFactory` и почему её `HttpClient` можно не диспозить?**

Factory разделяет лёгкий `HttpClient` и тяжёлый handler с соединениями. Любой вызов `AddHttpClient` регистрирует `IHttpClientFactory` в DI.

- `CreateClient` каждый раз возвращает новый `HttpClient`.
- Handler под ним factory берёт из пула, свой для каждого имени клиента. Пока lifetime handler-а не истёк, его отдают новым клиентам. Соединения живут между вызовами, и порты не кончаются.
- Handler lifetime по умолчанию две минуты, меняется через `SetHandlerLifetime`. Клиент, созданный после истечения lifetime, получает новый handler, а с ним новые соединения и свежий DNS.
- Старый handler factory освобождает, когда его lifetime истёк и ни один `HttpClient` его больше не использует.

`Dispose` клиента из factory не закрывает handler, поэтому socket exhaustion не будет. Обычно такой клиент вообще не диспозят: `Dispose` только отменяет его исходящие запросы.

Путь запроса: клиент из factory получает handler из пула, запрос проходит цепочку `DelegatingHandler` и уходит в сеть через primary handler.

```mermaid
flowchart LR
    F[IHttpClientFactory] -->|CreateClient| C[HttpClient]
    P["handler pool<br/>(по имени клиента)"] -.->|handler, пока lifetime не истёк| C
    C --> D1[CorrelationIdHandler] --> D2[resilience handler] --> S[primary handler] --> G[(payment gateway)]
```

## Named and Typed Clients

**Named или typed client — что выбрать и где держать `BaseAddress`?**

Named client настраивают при регистрации по строковому имени: `AddHttpClient("payments", c => ...)`. Код получает его через `factory.CreateClient("payments")`. Каждый вызов создаёт новый `HttpClient` и заново запускает настройку.

Typed client — класс, который принимает `HttpClient` в конструкторе. `AddHttpClient<PaymentGatewayClient>` регистрирует его как Transient, а factory создаёт настроенный `HttpClient` и передаёт в конструктор. Строкового ключа нет, URL и JSON спрятаны в одном классе.

`BaseAddress` задаётся при регистрации, а класс работает с относительными путями:

```csharp
var paymentsUrl = new Uri(builder.Configuration["PaymentGateway:BaseUrl"]!);
builder.Services.AddHttpClient<PaymentGatewayClient>(client => client.BaseAddress = paymentsUrl);

public sealed record ChargeRequest(Guid OrderId, decimal Amount, string Currency);
public sealed record ChargeResult(string PaymentId, string Status);

public sealed class PaymentGatewayClient(HttpClient http)   // factory передаёт уже настроенный клиент
{
    public async Task<ChargeResult> ChargeAsync(ChargeRequest charge, CancellationToken ct)
    {
        using var response = await http.PostAsJsonAsync("v1/charges", charge, ct);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ChargeResult>(ct))!;
    }
}
```

Отдельно регистрировать `PaymentGatewayClient` в DI нельзя: более поздняя регистрация перезапишет ту, что сделал `AddHttpClient`.

Typed client — выбор по умолчанию для внешнего сервиса. Named подходит, когда в приложении много разных настроек клиента, и когда клиент нужен singleton-у (следующий раздел). Число имён должно быть ограничено: имя из пользовательского ввода приведёт к исчерпанию ресурсов.

## Typed Client in a Singleton

**Typed client внедрили в singleton-сервис. Что сломалось?**

Transient-сервис внутри singleton-а живёт столько же, сколько singleton. Это captive dependency, подробно — в [[Dependency Injection]].

Для typed client это значит вот что. `HttpClient` привязан к своему handler-у с момента создания. После создания typed client-а factory им больше не управляет. Ротация handler-ов до него не доходит, и клиент может перестать замечать смену DNS. Ошибок в логах нет: запросы просто идут на старый IP.

Первый fix: singleton берёт `IHttpClientFactory` и создаёт named client на каждую операцию.

```csharp
// ❌ BAD: FraudCheckService — singleton, PaymentGatewayClient создан один раз
builder.Services.AddSingleton<FraudCheckService>();
public sealed class FraudCheckService(PaymentGatewayClient payments) { /* ... */ }

// ✅ GOOD: новый HttpClient на каждую проверку, handler из пула
builder.Services.AddHttpClient("payments", c => c.BaseAddress = paymentsUrl);
public sealed class FraudCheckService(IHttpClientFactory factory)
{
    public Task<PaymentStatus?> GetStatusAsync(string paymentId, CancellationToken ct)
    {
        var http = factory.CreateClient("payments");   // свежий handler, если старый истёк
        return http.GetFromJsonAsync<PaymentStatus>($"v1/payments/{paymentId}", ct);
    }
}
```

Второй fix оставляет typed client. Ротацию соединений тогда делает сам `SocketsHttpHandler` через `PooledConnectionLifetime`. Ротацию на уровне factory после этого можно выключить, но это необязательный шаг.

```csharp
builder.Services.AddHttpClient<PaymentGatewayClient>(c => c.BaseAddress = paymentsUrl)
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        PooledConnectionLifetime = TimeSpan.FromMinutes(2)   // соединение пересоздаётся → новый DNS lookup
    })
    .SetHandlerLifetime(Timeout.InfiniteTimeSpan);           // необязательно: ротацию делает SocketsHttpHandler
```

## DelegatingHandler

**Как добавить correlation id ко всем исходящим запросам платёжного клиента?**

`DelegatingHandler` — middleware для исходящих запросов. Он переопределяет `SendAsync`: делает свою работу, вызывает `base.SendAsync`, чтобы передать запрос следующему handler-у, и может обработать ответ после.

Handler регистрируют в DI как Transient и подключают через `AddHttpMessageHandler<T>()`. Singleton-регистрация падает с `InvalidOperationException`, когда handler используют повторно. Handler-ы выполняются в порядке регистрации: первый видит запрос первым и оборачивает остальные.

Заголовок ставится до `base.SendAsync`:

```csharp
public sealed class CorrelationIdHandler : DelegatingHandler
{
    protected override Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request, CancellationToken ct)
    {
        // Activity.Current — текущая операция трассировки (System.Diagnostics)
        request.Headers.Add("X-Correlation-Id", Activity.Current?.TraceId.ToString() ?? Guid.NewGuid().ToString());
        return base.SendAsync(request, ct);   // дальше по цепочке, к шлюзу
    }
}

builder.Services.AddTransient<CorrelationIdHandler>();
builder.Services.AddHttpClient<PaymentGatewayClient>(c => c.BaseAddress = paymentsUrl)
    .AddHttpMessageHandler<CorrelationIdHandler>();
```

## Resilience

**Платёжный шлюз ответил 503 или завис на 20 секунд. Что должен сделать клиент?**

Повторить запрос, ограничить время ожидания и перестать слать запросы в шлюз, который лежит. В .NET это делает пакет `Microsoft.Extensions.Http.Resilience`, построенный на Polly. Старый `Microsoft.Extensions.Http.Polly` deprecated. Теория backoff, jitter и circuit breaker — в [[Retries, Timeouts and Circuit Breakers]].

`AddStandardResilienceHandler()` одним вызовом ставит пять стратегий. Порядок снаружи внутрь и значения по умолчанию:

| # | Стратегия | По умолчанию | Что делает |
|---|---|---|---|
| 1 | Rate limiter | 1000 разрешений, очередь 0 | ограничивает число одновременных запросов к шлюзу |
| 2 | Total timeout | 30 с | ограничивает весь вызов вместе с повторами |
| 3 | Retry | 3 повтора, exponential backoff с jitter, задержка 2 с | повторяет запрос после временной ошибки |
| 4 | Circuit breaker | 10% ошибок, минимум 100 запросов за 30 с, break 5 с | временно перестаёт слать запросы в лежащий шлюз |
| 5 | Attempt timeout | 10 с | ограничивает одну попытку |

Attempt timeout стоит внутри retry. Зависшая попытка обрывается через 10 секунд, и retry отправляет следующую. Total timeout снаружи ограничивает все попытки вместе. Без attempt timeout одна зависшая попытка съела бы весь бюджет в 30 секунд.

Retry и circuit breaker считают временной (transient) ошибкой ответы 5xx, 408 и 429, а также `HttpRequestException` и `TimeoutRejectedException`. `TimeoutRejectedException` бросает timeout Polly, это не `System.TimeoutException`. Если шлюз прислал заголовок `Retry-After`, retry ждёт столько, сколько в нём сказано.

Значения по умолчанию меняют в делегате:

```csharp
builder.Services.AddHttpClient<PaymentGatewayClient>(c => c.BaseAddress = paymentsUrl)
    .AddStandardResilienceHandler(options =>
    {
        options.AttemptTimeout.Timeout = TimeSpan.FromSeconds(5);   // одна попытка — не дольше 5 с
    });
```

У самого `HttpClient` есть свой `Timeout`, 100 секунд по умолчанию. Когда он истекает, .NET 5+ бросает `OperationCanceledException` с вложенным `TimeoutException`. Подробно — в [[CancellationToken]].

Standard handler сразу на все клиенты ставит `services.ConfigureHttpClientDefaults(b => b.AddStandardResilienceHandler())`.

## Pitfalls & Trade-offs

1. **Retry неидемпотентного POST.** Standard handler повторяет запросы любого метода. Attempt timeout оборвал `ChargeAsync`, но шлюз успел списать деньги, и повтор списывает их второй раз. Fix: idempotency key, по которому шлюз узнаёт повтор ([[Idempotency]]), или `options.Retry.DisableForUnsafeHttpMethods()`, который выключает повторы POST, PATCH, PUT, DELETE и CONNECT. Без повторов платёж чаще падает на временной ошибке; с повторами шлюз обязан проверять ключ.
   ```csharp
   using var request = new HttpRequestMessage(HttpMethod.Post, "v1/charges") { Content = JsonContent.Create(charge) };
   request.Headers.Add("Idempotency-Key", charge.OrderId.ToString());   // повтор с тем же ключом шлюз не спишет
   ```

2. **Повторы на нескольких слоях.** Пример: `OrderService` повторяет оплату 3 раза, и клиент внутри повторяет каждый вызов 3 раза. Одна ошибка шлюза превращается в 4 × 4 = 16 запросов, и перегруженный шлюз получает ещё больше нагрузки. Fix: повторяет один слой, а не каждый уровень стека вызовов. Отдельное правило из docs: на клиенте один resilience handler, без стопки таких handler-ов.

3. **Короткий `HttpClient.Timeout` при длинном attempt timeout.** Поставили `Timeout` = 5 с «чтобы быстрее падать», а attempt timeout оставили 10 с. Первая же медленная попытка отменяется таймаутом клиента, и retry не успевает сработать. Короткий таймаут быстрее отпускает вызывающий код, длинный даёт retry шанс.
   > \[!warning] Unverified
   > Docs не говорят прямо, что `HttpClient.Timeout` покрывает всю цепочку handler-ов вместе с повторами. Это вывод: resilience handler стоит в цепочке внутри клиента, а `Timeout` клиент отсчитывает на весь вызов.

4. **Scoped-сервис в `DelegatingHandler`.** Factory создаёт для каждого handler-а свой DI scope, отдельный от scope входящего запроса. Factory резолвит `ICurrentTenant` в scope handler-а: middleware заполнил другой экземпляр, и handler видит пустой tenant. Если сервис при создании прочитал tenant из `HttpContext`, handler до конца своего lifetime шлёт tenant A в чужих запросах. Fix: читать данные запроса через `IHttpContextAccessor` или передавать их в `HttpRequestMessage.Options`.

5. **Per-user заголовок в `DefaultRequestHeaders`.** `DefaultRequestHeaders` нельзя менять, пока у клиента есть незавершённые запросы. Сервис с общим клиентом (static или typed client внутри singleton-а) кладёт туда `Authorization` текущего пользователя, а клиентом параллельно пользуются другие запросы: токен одного пользователя уходит в чужой запрос. Клиенты из factory заголовки не делят, у каждого свой `DefaultRequestHeaders`. Fix: заголовок ставят на `HttpRequestMessage`.
   ```csharp
   // ❌ BAD: общий для всех запросов клиента
   http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", userToken);
   // ✅ GOOD: заголовок только этого запроса
   request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", userToken);
   ```

6. **Cookies и пул handler-ов.** Handler-ы из пула делят один `CookieContainer` между частями приложения, а при ротации handler-а его cookies пропадают. Docs советуют не брать factory, если приложению нужны cookies.

## In Production

Распродажа, чекаут интернет-магазина. `ShippingRatesClient` создаёт `HttpClient` на каждый расчёт доставки. Через несколько минут пика на сервере растёт число сокетов в `TIME_WAIT`, расчёт доставки падает с `SocketException`, чекаут отвечает 500. CPU и память при этом в норме, поэтому автоскейлинг по CPU не срабатывает.

```csharp
// ❌ BAD: новый клиент и новое соединение на каждый расчёт
public sealed class ShippingRatesClient
{
    public async Task<ShippingQuote?> GetQuoteAsync(Cart cart, CancellationToken ct)
    {
        using var http = new HttpClient { BaseAddress = new Uri("https://api.carrier.example/") };
        using var response = await http.PostAsJsonAsync("v2/rates", cart, ct);
        return await response.Content.ReadFromJsonAsync<ShippingQuote>(ct);
    }
}

// ✅ GOOD: typed client — соединения из пула factory, повторы и таймауты из standard handler
builder.Services.AddHttpClient<ShippingRatesClient>(c => c.BaseAddress = new Uri("https://api.carrier.example/"))
    .AddStandardResilienceHandler();   // расчёт тарифа ничего не меняет, повтор этого POST безопасен

public sealed class ShippingRatesClient(HttpClient http)
{
    public async Task<ShippingQuote?> GetQuoteAsync(Cart cart, CancellationToken ct)
    {
        using var response = await http.PostAsJsonAsync("v2/rates", cart, ct);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<ShippingQuote>(ct);
    }
}
```

После fix-а число открытых сокетов держится ровным на любом трафике, а редкие 503 перевозчика закрывает retry, и покупатель их не видит.

## Questions

> [!qard]- Почему нельзя создавать `HttpClient` на каждый запрос и почему не спасает один static-клиент?
> Клиент на запрос закрывает свои соединения при `Dispose`, порты зависают в `TIME_WAIT`, и под нагрузкой приходит `SocketException`.
> Static-клиент держит занятые соединения вечно, а DNS резолвится только при открытии соединения, поэтому смена IP не видна.
> Решения два: долгоживущий клиент с `PooledConnectionLifetime` или клиенты из `IHttpClientFactory`.

> [!qard]- Как `IHttpClientFactory` решает обе проблемы? Что такое handler lifetime?
> Клиенты дешёвые и новые на каждый `CreateClient`, а handler-ы с соединениями factory берёт из пула. Это убирает socket exhaustion.
> Handler lifetime по умолчанию две минуты: после него новые клиенты получают новый handler и заново резолвят DNS.
> Старый handler освобождается, когда его больше не использует ни один клиент.

> [!qard]- Какой lifetime у typed client и что будет, если внедрить его в singleton?
> Transient. В singleton-е он живёт вечно, его `HttpClient` привязан к одному handler-у, и ротация перестаёт работать: stale DNS без единой ошибки.
> Fix: в singleton внедрить `IHttpClientFactory` и создавать named client на операцию, или дать typed client-у `SocketsHttpHandler` с `PooledConnectionLifetime`.

> [!qard]- Что делает `AddStandardResilienceHandler` и почему attempt timeout стоит внутри retry?
> Ставит rate limiter, total timeout, retry, circuit breaker и attempt timeout, в этом порядке снаружи внутрь.
> Attempt timeout внутри retry обрывает одну зависшую попытку, и retry пробует снова. Total timeout снаружи ограничивает все попытки вместе.
> По умолчанию повторяются все методы, так что для POST нужен idempotency key или `DisableForUnsafeHttpMethods`.

> [!qard]- Нужно ли вызывать `Dispose` у `HttpClient`, полученного из factory?
> Не нужно, но и не вредно: `Dispose` такого клиента не трогает handler из пула и только отменяет его исходящие запросы.
> У `new HttpClient()` всё иначе: клиент владеет handler-ом, и `Dispose` закрывает соединения.

## Related

- [[Programming/DotNet/index|.NET]]
- [[Dependency Injection]] — lifetimes и captive dependency.
- [[Retries, Timeouts and Circuit Breakers]] — теория retry, backoff, jitter и circuit breaker.
- [[Idempotency]] — idempotency key для повторов POST.
- [[CancellationToken]] — `HttpClient.Timeout` и отмена запросов.
- [[DNS]] — TTL и смена IP.

## References

- [HttpClient class](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient) — Microsoft Learn.
- [HttpClient constructors](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.-ctor) — Microsoft Learn.
- [Guidelines for using HttpClient](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines) — Microsoft Learn.
- [SocketsHttpHandler.PooledConnectionLifetime](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.socketshttphandler.pooledconnectionlifetime) — Microsoft Learn.
- [SocketsHttpHandler.PooledConnectionIdleTimeout](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.socketshttphandler.pooledconnectionidletimeout) — Microsoft Learn.
- [IHttpClientFactory with .NET](https://learn.microsoft.com/en-us/dotnet/core/extensions/httpclient-factory) — Microsoft Learn.
- [Make HTTP requests using IHttpClientFactory in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/http-requests) — Microsoft Learn.
- [Introduction to resilient app development](https://learn.microsoft.com/en-us/dotnet/core/resilience/) — Microsoft Learn.
- [Build resilient HTTP apps](https://learn.microsoft.com/en-us/dotnet/core/resilience/http-resilience) — Microsoft Learn.
- [HttpRetryStrategyOptions.ShouldRetryAfterHeader](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.http.resilience.httpretrystrategyoptions.shouldretryafterheader) — Microsoft Learn.
- [ConfigureHttpClientDefaults](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.httpclientfactoryservicecollectionextensions.configurehttpclientdefaults) — Microsoft Learn.
- [HttpClient.Timeout](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.timeout) — Microsoft Learn.
- [HttpClient.SendAsync](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.sendasync) — Microsoft Learn.
- [HttpClient.DefaultRequestHeaders](https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.defaultrequestheaders) — Microsoft Learn.
