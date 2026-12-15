---
publish: true
title: Logging
created: 2026-12-10
modified: 2026-12-15T15:01:22.484Z
published: 2026-12-15T15:01:22.484Z
tags:
  - logging
  - observability
  - performance
summary: ILogger<T> пишет записи с category и уровнем, фильтры из конфигурации решают, что дойдёт до providers; message templates дают поля вместо текста, scopes добавляют контекст запроса, а на горячем пути лог стоит аллокаций даже при выключенном уровне.
status: done
order: 4
prereqs:
  - "[[Generic Host]]"
  - "[[Dependency Injection]]"
---

> [!summary]
> `ILogger<T>` пишет запись с category и уровнем, а фильтры из `appsettings.json` решают, какие providers её получат. Message template превращает значения в поля, по которым ищут, а scope добавляет `OrderId` и `TraceId` ко всем записям запроса.
> В production лог — это поиск инцидентов по полям, счёт за хранилище и риск утечки персональных данных.

## ILogger and Providers

**Откуда в `OrderService` берётся `ILogger<OrderService>`, и куда в итоге уходит строка лога?**

Хост кладёт в DI настроенный `ILoggerFactory`, и контейнер создаёт через него `ILogger<OrderService>`. **Category** этого logger — полное имя типа, `Shop.Orders.OrderService`. По category записи фильтруют и ищут.

Category видна прямо в выводе консоли:

```csharp
namespace Shop.Orders;

public sealed class OrderService(ILogger<OrderService> logger, PaymentClient payments)
{
    public async Task PlaceOrderAsync(Order order, CancellationToken ct)
    {
        logger.LogInformation("Placing order {OrderId}", order.Id);
        // info: Shop.Orders.OrderService[0]
        //       Placing order A-1042
        await payments.ChargeAsync(order, ct);
    }
}
```

**Provider** (`ILoggerProvider`) решает, куда запись уходит физически. `WebApplication.CreateBuilder` добавляет Console, Debug, EventSource и EventLog (только на Windows). Что ещё настраивает builder, описано в [[Generic Host]].

Запись получает каждый provider, чей фильтр её пропускает. OpenTelemetry exporter — такой же provider за тем же `ILogger`. Serilog обычно подменяет весь `ILoggerFactory`, и уровни тогда задаёт его `MinimumLevel`, а не `Logging:LogLevel`. Код `OrderService` в обоих случаях не меняется.

Один вызов проходит фильтр и расходится по нескольким providers:

```mermaid
flowchart LR
    A["logger.LogInformation(...)"] --> B["ILogger<br/>category Shop.Orders.OrderService"]
    B --> F{"filter rules<br/>per provider"}
    F --> C[Console]
    F --> J[JSON console]
    F --> O[OpenTelemetry]
```

## Log Levels and Filtering

**Почему `LogDebug` не видно в production, и как включить Debug только для одного namespace?**

| Level | Value | Когда писать |
|---|---|---|
| Trace | 0 | Самые подробные детали, могут содержать чувствительные данные; в production не включают |
| Debug | 1 | Отладка; в production осторожно, объём большой |
| Information | 2 | Обычный ход работы: заказ создан, оплата прошла |
| Warning | 3 | Необычное событие, приложение работает дальше |
| Error | 4 | Упала текущая операция или запрос, а не всё приложение |
| Critical | 5 | Нужна немедленная реакция: потеря данных, кончился диск |
| None | 6 | Не писать ничего |

Минимальный уровень задают по category в `Logging:LogLevel`, а `Default` действует на все остальные category. Без настроек минимум — Information. Запись ниже минимума до provider не доходит.

Ключ в конфигурации — префикс category. Правило для каждого provider выбирается так:

1. Правила этого provider (`Logging:Console:LogLevel`), если они есть, иначе общие.
2. Из них — правило с самым длинным совпавшим префиксом, иначе правило без category (`Default`).
3. Если осталось несколько, побеждает последнее.
4. Если не осталось ни одного, действует `SetMinimumLevel`.

`Shop.Orders.OrderService` попадает под `Shop.Orders` и пишет Debug, а `Microsoft.AspNetCore.Routing.EndpointMiddleware` попадает под `Microsoft.AspNetCore` и пишет только Warning и выше:

```json
{
  "Logging": {
    "LogLevel": {
      "Default": "Information",
      "Microsoft.AspNetCore": "Warning",
      "Shop.Orders": "Debug"
    }
  }
}
```

Project template ASP.NET Core кладёт в `appsettings.Development.json` `Default: Information` и `Microsoft.AspNetCore: Warning`, и Learn рекомендует эти уровни для разработки. Префикс `Microsoft.AspNetCore` глушит шум ASP.NET Core.

Файловая конфигурация по умолчанию перечитывается, поэтому уровни из `appsettings.json` меняются без рестарта. Reload зависит от configuration provider: уровни из переменных окружения без рестарта не перечитываются. Подробнее — в [[Configuration and Options]].

## Message Templates

**Чем `$"Order {orderId} paid"` хуже `"Order {OrderId} paid", orderId`, если текст в консоли одинаковый?**

**Structured logging** — запись состоит из сообщения и именованных полей, а не из одной строки. В logger уходят сами аргументы, а имя поля берётся из placeholder в фигурных скобках. JSON console или OpenTelemetry хранят `OrderId` отдельным полем. Поиск становится запросом `OrderId = "A-1042"`, а не полнотекстовым.

Interpolated string собирается до вызова logger. Связь имени и значения теряется, и каждое значение даёт новый template. Анализатор CA2254 "Template should be a static expression" подсвечивает такой вызов.

Разница видна в записи JSON console:

```csharp
// ❌ BAD: строка собрана до вызова, поля OrderId нет
logger.LogInformation($"Order {order.Id} paid");
// "State": { "Message": "Order A-1042 paid", "{OriginalFormat}": "Order A-1042 paid" }

// ✅ GOOD: placeholder стал полем
logger.LogInformation("Order {OrderId} paid", order.Id);
// "State": { "Message": "Order A-1042 paid", "OrderId": "A-1042", "{OriginalFormat}": "Order {OrderId} paid" }
```

Placeholders связываются с аргументами по позиции, а не по имени. Имя `{OrderId}` ничего не проверяет, оно только подписывает первый аргумент.

Передавайте поля, а не объекты. Встроенный formatter отдаёт объект в `string.Format`, и в текст попадает его `ToString()`. Как record так выносит в лог номер карты, разобрано в [[Records]]. `{@Order}` встроенный formatter не разбирает: выйдет поле `@Order` с тем же `ToString()`. Destructuring — возможность Serilog, она описана в [[Structured Logging]].

Исключение передают первым аргументом: `logger.LogError(ex, "Payment for {OrderId} failed", order.Id)`. Provider получает сам объект `Exception` и сам решает, как записать тип и stack trace.

## Log Scopes

**Как добавить `OrderId` ко всем логам внутри обработки заказа, не передавая его в каждый вызов?**

`BeginScope(state)` возвращает `IDisposable`, и scope живёт до его `Dispose`. Внутри `using` каждая запись получает поля scope. Это работает и для `PaymentClient`, который `OrderId` никогда не видел:

```csharp
using (logger.BeginScope(new Dictionary<string, object> { ["OrderId"] = order.Id }))
{
    logger.LogInformation("Placing order");   // OrderId = A-1042
    await payments.ChargeAsync(order, ct);
    // внутри PaymentClient: logger.LogInformation("Charging card")
    // → запись category Shop.Orders.PaymentClient тоже несёт OrderId = A-1042
}
```

Стек scope-ов лежит в `AsyncLocal`. `AsyncLocal` переходит через `await` вместе с execution context. Поэтому scope следует за асинхронным кодом, и у каждого параллельного запроса свой стек.

Provider должен уметь выводить scopes. В консоли их включает formatter option: `AddSimpleConsole(o => o.IncludeScopes = true)` или `Logging:Console:FormatterOptions:IncludeScopes`. Старое свойство `ConsoleLoggerOptions.IncludeScopes` помечено Obsolete.

ASP.NET Core сам открывает scope на каждый запрос с `RequestId` (это `HttpContext.TraceIdentifier`) и `RequestPath`, если category hosting не выключена целиком (`None`) — поэтому scope есть даже при `Microsoft.AspNetCore: Warning`. Ещё один scope logging строит из `ActivityTrackingOptions`: `TraceId`, `SpanId` и `ParentId` включены по умолчанию.

## Logging Cost

**Сколько стоит `_logger.LogDebug(...)` на горячем пути, если Debug в production выключен?**

Сигнатура — `LogDebug(this ILogger logger, string? message, params object?[] args)`. C# вычисляет аргументы и создаёт массив `params` до вызова метода. Значит, до проверки уровня внутри logger уже случились три вещи:

1. Аллокация `object[]`.
2. Boxing каждого value type, например `decimal Price`.
3. Выполнение выражений в аргументах: `JsonSerializer.Serialize(cart)` отрабатывает на каждом вызове.

```csharp
// ❌ BAD: new object[] и boxing decimal на каждой строке корзины, даже если Debug выключен
foreach (var line in cart.Lines)
    logger.LogDebug("Line {Sku} priced {Price}", line.Sku, line.Price);

// ✅ GOOD: типизированный метод, сгенерированный на этапе сборки
public static partial class CheckoutLog
{
    [LoggerMessage(EventId = 1001, Level = LogLevel.Debug, Message = "Line {Sku} priced {Price}")]
    public static partial void LinePriced(ILogger logger, string sku, decimal price);
}

foreach (var line in cart.Lines)
    CheckoutLog.LinePriced(logger, line.Sku, line.Price);
```

Дорогой аргумент — только внутри `if (logger.IsEnabled(LogLevel.Debug))`. Для частых вызовов — `[LoggerMessage]`: source generator пишет типизированный метод, который по умолчанию сначала проверяет `IsEnabled`. Такой метод убирает boxing и временные аллокации, насколько это возможно. Аргументы всё равно вычисляются до вызова, поэтому `Serialize` в аргумент не передают. Этот подход советует CA1848, а правила для таких методов — в [[Source Generators]].

Разница заметна, когда лог пишется на каждый элемент цикла при тысячах RPS (requests per second). Аллокации там превращаются в лишние сборки Gen0. На обычном вызове контроллера extension method вполне достаточно.

## Logs in Production

**Как найти все логи одного запроса, который прошёл через три сервиса?**

В контейнере приложение пишет в stdout по одной строке JSON на запись (`AddJsonConsole`). Платформа собирает stdout и отправляет его в хранилище логов.

Сервисы связывает `TraceId`. Он попадает в каждую запись через scope, если formatter выводит scopes. .NET по умолчанию использует W3C Trace Context, и ASP.NET Core с `HttpClient` сами передают trace id в заголовке `traceparent`. Поиск по одному `TraceId` собирает запрос через все три сервиса. OpenTelemetry разобран в [[Logs, Metrics, Traces]] и [[Distributed Tracing]].

Пароли, токены, номера карт и персональные данные в лог не пишут. Маскирование через `Microsoft.Extensions.Compliance.Redaction` описано в [[PII Redaction]]. Serilog или встроенный logging — выбор backend за тем же `ILogger`, а не API; sinks и агрегация логов — в [[Structured Logging]].

## Pitfalls & Trade-offs

1. **Исключение как текст.** `LogError($"Failed: {ex.Message}")` теряет тип и stack trace. Если ещё и логировать-и-пробрасывать в каждом слое, одна ошибка оплаты попадёт в лог три раза. Логируйте исключение один раз, там, где его обрабатываете. Основы — в [[Exceptions]].
2. **Перепутанные аргументы.** `"Order {OrderId} for {CustomerId}", customerId, orderId` компилируется и работает. Dashboard по `OrderId` показывает id клиентов, и ничего не падает.
3. **Имена полей — контракт.** Переименовали `{OrderId}` в `{Id}`, и alert на failed payments по `OrderId` молча перестал срабатывать. Поля дают поиск и alerts, а платите вы схемой, которую нельзя менять без правки запросов.
4. **Объём — это деньги и latency.** Information на каждую строку корзины раздувает счёт за хранение логов. Под пиком очередь Console provider заполняется, и по умолчанию (`QueueFullMode = Wait`) поток запроса ждёт, а в режиме `DropWrite` записи теряются. Подробный лог помогает в отладке, но стоит денег: пишите такие записи в Debug и временно поднимайте уровень одной category.
5. **Большой объект в scope.** `logger.BeginScope(order)`: scope держит ссылку на заказ, и formatter пишет его `ToString()` в каждую запись; у record это все свойства, с адресом и телефоном клиента. В scope кладут id, а не объекты.

## In Production

`OrdersApi`, медленный checkout. `Default: Information` уже включает SQL-команды EF Core; кто-то добавил `EnableSensitiveDataLogging()`, чтобы увидеть параметры, и это уехало в production. EF Core пишет в обычный logging приложения, поэтому его category подчиняются правилам из `appsettings.json`. В примере Learn выполненные команды приходят как `info`. С `EnableSensitiveDataLogging` в лог попадают и значения параметров команд.

Симптом — не ошибка, а счёт: объём логов вырос в разы, а в хранилище лежат email и адреса клиентов. Об этом сообщает security-аудит, а не alert.

Было:

```json
{
  "Logging": {
    "LogLevel": {
      "Default": "Information"
    }
  }
}
```

```csharp
// ❌ BAD: значения параметров SQL пишутся в лог в любом окружении
builder.Services.AddDbContext<OrdersDbContext>(o => o
    .UseNpgsql(builder.Configuration.GetConnectionString("Orders"))
    .EnableSensitiveDataLogging());
```

Стало: в `appsettings.json` category команд явно поднята до Warning, Information остался только в `appsettings.Development.json`:

```json
{
  "Logging": {
    "LogLevel": {
      "Default": "Information",
      "Microsoft.EntityFrameworkCore.Database.Command": "Warning"
    }
  }
}
```

```csharp
// ✅ GOOD: значения параметров видны только на машине разработчика
builder.Services.AddDbContext<OrdersDbContext>(o =>
{
    o.UseNpgsql(builder.Configuration.GetConnectionString("Orders"));
    if (builder.Environment.IsDevelopment())
        o.EnableSensitiveDataLogging();
});
```

Если SQL нужен в production, временно поднимают уровень одной category через конфигурацию и возвращают обратно после разбора.

## Questions

> [!qard]- Почему в логах нужен message template, а не интерполяция строк?
> Template передаёт значения отдельно от текста, и provider хранит их как поля: можно искать и строить alerts по `OrderId`.
> Interpolation отдаёт готовую строку без полей, и template у каждого вызова свой (CA2254).
> Цена template: placeholders связываются по позиции, и перепутанные аргументы ничем не ловятся.

> [!qard]- Как работает фильтрация по уровню, и как включить Debug для одного сервиса без релиза?
> Для каждого provider выбирается одно правило: сначала правила этого provider, затем самый длинный совпавший префикс category, иначе `Default`, без настроек — Information.
> Debug включают ключом с namespace сервиса в `Logging:LogLevel`, например `"Shop.Orders": "Debug"`.
> Файловая конфигурация перечитывается сама, рестарт не нужен; уровни из переменных окружения требуют рестарта. Debug пишет много, поэтому уровень потом возвращают.

> [!qard]- Что такое log scope, и как `RequestId` попадает в каждую запись запроса?
> Scope — набор полей, который `BeginScope` прикрепляет ко всем записям до `Dispose`, от любого logger.
> Стек scope-ов хранится в `AsyncLocal` и переживает `await`, поэтому у каждого запроса свой.
> ASP.NET Core hosting открывает scope с `RequestId` и `RequestPath`, logging добавляет `TraceId` и `SpanId`. В выводе они появятся, только если formatter выводит scopes.

> [!qard]- Сколько стоит вызов лога при выключенном уровне, и что даёт `[LoggerMessage]`?
> Обычный `LogDebug` до проверки уровня создаёт `object[]`, боксит value types и вычисляет все аргументы.
> `[LoggerMessage]` генерирует типизированный метод: сначала `IsEnabled`, без boxing.
> Дорогое выражение в аргументе он не спасает, его оборачивают в `IsEnabled`. На обычном запросе разница не видна, в цикле при тысячах RPS это лишние сборки Gen0.

> [!qard]- Как связать логи одного запроса между несколькими сервисами?
> Через `TraceId`: ASP.NET Core и `HttpClient` передают его в заголовке W3C `traceparent`, а logging кладёт его в scope каждой записи.
> Сервисы пишут JSON в stdout, хранилище индексирует поле `TraceId`, и поиск по нему собирает цепочку.
> Логи с trace id — минимум. Полную картину с таймингами даёт distributed tracing через OpenTelemetry.

## Related

- [[Programming/DotNet/index|.NET]]
- [[Generic Host]]
- [[Dependency Injection]]
- [[Configuration and Options]]
- [[Source Generators]]
- [[Extension Methods]]
- [[Records]]
- [[Exceptions]]
- [[PII Redaction]]
- [[Structured Logging]]
- [[Logs, Metrics, Traces]]
- [[Distributed Tracing]]

## References

- [Logging in C# and .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/logging)
- [Logging in .NET and ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/logging/)
- [Console log formatting — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/console-log-formatter)
- [Compile-time logging source generation — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/logger-message-generator)
- [CA1848: Use the LoggerMessage delegates](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1848)
- [CA2254: Template should be a static expression](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2254)
- [Distributed tracing concepts — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/distributed-tracing-concepts)
- [EF Core: Simple logging](https://learn.microsoft.com/en-us/ef/core/logging-events-diagnostics/simple-logging)
- [EF Core: Using Microsoft.Extensions.Logging](https://learn.microsoft.com/en-us/ef/core/logging-events-diagnostics/extensions-logging)
- [DbContextOptionsBuilder.EnableSensitiveDataLogging](https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.dbcontextoptionsbuilder.enablesensitivedatalogging)
- [serilog-extensions-hosting: SerilogServiceCollectionExtensions](https://github.com/serilog/serilog-extensions-hosting/blob/dev/src/Serilog.Extensions.Hosting/SerilogServiceCollectionExtensions.cs)
- [dotnet/runtime: Microsoft.Extensions.Logging source](https://github.com/dotnet/runtime/tree/main/src/libraries/Microsoft.Extensions.Logging)
