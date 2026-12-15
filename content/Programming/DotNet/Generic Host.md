---
publish: true
title: Generic Host
created: 2026-07-09
modified: 2026-12-15T15:00:00.538Z
published: 2026-12-15T15:00:00.538Z
tags:
  - dotnet-hosting
  - aspnet-core
  - app-lifecycle
summary: "Generic Host владеет DI, конфигурацией, logging и hosted services: запускает их по очереди в порядке регистрации и останавливает в обратном; один и тот же для worker-а и веб-приложения."
status: done
order: 1
---

> [!summary]
> Generic Host (`IHost`) — объект, который владеет ресурсами приложения: DI-контейнером, конфигурацией, logging и hosted services. Он запускает hosted services по очереди и останавливает их в обратном порядке.
> Из этого порядка следует, почему медленный `StartAsync` откладывает старт Kestrel и почему код после `app.Run()` не выполняется при обычной работе.

## What a Host Is

**У worker-а, который читает очередь платежей, нет ни одного HTTP-запроса. Зачем ему host, если можно написать цикл в `Main`?**

Host (`IHost`) — объект, который владеет ресурсами приложения: DI-контейнером, конфигурацией, logging и hosted services. Всё собрано в одном объекте ради управления жизнью приложения: стартом и graceful shutdown.

Hosted service (`IHostedService`) — класс с методами `StartAsync` и `StopAsync`, которые вызывает host. При старте host вызывает `StartAsync` у каждого зарегистрированного hosted service. Как написать свой — в [[Background Services]].

«Generic» значит «не привязан к вебу». Веб-приложение — тот же host: HTTP-сервер в нём запускает один из hosted services, `GenericWebHostService`.

Цикл в `Main` придётся дописывать руками: ловить Ctrl+C и SIGTERM, останавливать сервисы по порядку, подключать ту же конфигурацию, logging и DI, что у веб-приложения.

## Builder APIs

**Чем `Host.CreateApplicationBuilder` отличается от `Host.CreateDefaultBuilder` и `WebApplication.CreateBuilder`, и какой брать в новом проекте?**

| API | Возвращает | Стиль | Когда брать |
|---|---|---|---|
| `Host.CreateApplicationBuilder` | `HostApplicationBuilder` | линейный | новый worker, шаблон Worker Service |
| `Host.CreateDefaultBuilder` | `IHostBuilder` | callbacks | существующий legacy-код |
| `WebApplication.CreateBuilder` | `WebApplicationBuilder` | линейный | веб-приложение (.NET 6+) |
| `WebApplication.CreateSlimBuilder` | `WebApplicationBuilder` | линейный, минимум defaults | веб-приложение с минимумом defaults (ASP.NET Core 8+) |

Линейный стиль — это свойства `builder.Services`, `builder.Configuration`, `builder.Logging`, которые настраивают сверху вниз. Learn рекомендует его для новых проектов, и текущие шаблоны используют его. Callback-стиль передаёт лямбды в `ConfigureServices` и `ConfigureAppConfiguration`.

Оба стиля дают одни и те же defaults. Разница в форме кода, а не в том, что builder настраивает.

Worker `PaymentEventsConsumer` в линейном стиле, как в шаблоне Worker Service:

```csharp
HostApplicationBuilder builder = Host.CreateApplicationBuilder(args);
builder.Services.AddHostedService<PaymentEventsConsumer>();   // свойство builder-а, без callback-ов

IHost host = builder.Build();
host.Run();
```

Тот же worker в callback-стиле:

```csharp
IHost host = Host.CreateDefaultBuilder(args)
    .ConfigureServices(services => services.AddHostedService<PaymentEventsConsumer>())
    .Build();
host.Run();
```

## Default Wiring

**Что builder уже настроил до первой твоей строки в `Program.cs`?**

Content root — текущая директория процесса, `Directory.GetCurrentDirectory()`. Относительно неё ищется `appsettings.json`.

Сначала читается host configuration: переменные окружения с префиксом `DOTNET_` и аргументы командной строки. Веб-приложение добавляет переменные с префиксом `ASPNETCORE_`.

Потом app configuration, по порядку: `appsettings.json` → `appsettings.{Environment}.json` → user secrets (только в Development) → переменные окружения → аргументы командной строки. На одном ключе побеждает источник, прочитанный последним. Подробно — в [[Configuration and Options]].

В worker-е user secrets сами не заработают: нужен явный package reference на `Microsoft.Extensions.Configuration.UserSecrets`.

Logging providers: Console, Debug, EventSource и EventLog, последний только на Windows. Уровни и фильтры — в [[Logging]].

Scope validation и `ValidateOnBuild` в DI включены только в Development. Что они ловят — в [[Dependency Injection]].

`Build()` у `HostApplicationBuilder` вызывается один раз. После него `builder.Services` становится read-only, и новая регистрация бросает `InvalidOperationException`.

## Environments

**Как приложение понимает, что оно в Production, и что будет, если переменную окружения забыли задать?**

`IHostEnvironment.EnvironmentName` берётся из `DOTNET_ENVIRONMENT`. Worker читает только её, `ASPNETCORE_ENVIRONMENT` он игнорирует. Веб-приложение читает обе, и у `WebApplication.CreateBuilder` побеждает `DOTNET_ENVIRONMENT`. Чтобы не гадать, какая из двух победит, для веба задают только `ASPNETCORE_ENVIRONMENT`. Локально `dotnet run` берёт `ASPNETCORE_ENVIRONMENT=Development` из `Properties/launchSettings.json`.

Если не задана ни одна, environment — `Production`. Это безопасный default: в Production выключено большинство debugging features, например диагностические страницы ошибок.

Framework знает имена `Development`, `Staging` и `Production`, но допустимо любое, и регистр не важен. Проверки — `IsDevelopment()`, `IsStaging()`, `IsProduction()`, `IsEnvironment("QA")`. Пока приложение работает, environment не меняется.

Без твоего кода environment решает, какой `appsettings.{Environment}.json` загрузится и читаются ли user secrets. Ещё он включает проверку DI.

Environment выбирает конфигурацию, а не поведение кода. `if (env.IsDevelopment())` в бизнес-логике — это feature flag, спрятанный в имя окружения.

Connection string `Orders`: файл с именем environment читается позже и перекрывает общий.

```csharp
// appsettings.json:            { "ConnectionStrings": { "Orders": "Host=localhost;Database=orders" } }
// appsettings.Production.json: { "ConnectionStrings": { "Orders": "Host=orders-db;Database=orders" } }
var builder = WebApplication.CreateBuilder(args);

// ASPNETCORE_ENVIRONMENT не задана → Production → второй файл читается позже и побеждает
string? orders = builder.Configuration.GetConnectionString("Orders");   // "Host=orders-db;Database=orders"
```

## Startup and Shutdown Order

**В каком порядке стартуют hosted services, когда Kestrel начинает принимать запросы, и что будет, если `StartAsync` упадёт?**

`host.Run()` запускает host, блокирует вызывающий поток до сигнала остановки и затем останавливает host. Код после `Run()` выполняется только после остановки, когда host уже disposed вместе с DI-контейнером.

По умолчанию host вызывает `StartAsync` у hosted services последовательно, в порядке регистрации. Следующий сервис стартует только после того, как `StartAsync` предыдущего завершился. Поэтому медленный `StartAsync` задерживает все сервисы после него. Как в этот порядок вписывается `BackgroundService` — в [[Background Services]].

У `WebApplication` HTTP-сервер — это `GenericWebHostService`, и `Build()` добавляет его после всех hosted services приложения. Значит, Kestrel начинает слушать порт, только когда все твои `StartAsync` завершились.

Когда завершились все `StartAsync`, срабатывает `ApplicationStarted`.

Если `StartAsync` бросает исключение, старт прерывается на первой ошибке. Исключение пробрасывается из `StartAsync` host-а как есть. Весь старт ограничивает `HostOptions.StartupTimeout`, но по умолчанию он бесконечен.

Остановка идёт в обратном направлении: `ApplicationStopping`, затем `StopAsync` у hosted services в обратном порядке, затем `ApplicationStopped`. Каждый сервис получает попытку остановиться, а ошибки собираются и пробрасываются в конце. Всю остановку ограничивает `ShutdownTimeout`, по умолчанию 30 секунд. Сигналы, Kestrel и Kubernetes — в [[Graceful Shutdown]].

`IHostedLifecycleService` добавляет шаги `StartingAsync` / `StartedAsync` вокруг `StartAsync` и `StoppingAsync` / `StoppedAsync` вокруг `StopAsync`. `HostOptions.ServicesStartConcurrently` и `ServicesStopConcurrently` запускают асинхронную часть сервисов параллельно; по умолчанию оба `false`.

Orders API: порядок регистрации — это порядок старта.

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSingleton<PriceCache>();
builder.Services.AddHostedService<PriceCacheWarmer>();   // StartAsync первым, StopAsync последним
builder.Services.AddHostedService<OutboxPublisher>();    // StartAsync ждёт, пока warmer закончит свой

var app = builder.Build();   // GenericWebHostService добавлен после них: Kestrel стартует третьим
app.Run();                   // код ниже этой строки выполнится только при остановке
```

Весь путь от старта до остановки на одной диаграмме:

```mermaid
sequenceDiagram
    participant Host
    participant W as PriceCacheWarmer
    participant O as OutboxPublisher
    participant K as GenericWebHostService
    participant L as IHostApplicationLifetime
    Host->>W: StartAsync (await)
    Host->>O: StartAsync (await)
    Host->>K: StartAsync (Kestrel слушает порт)
    Host->>L: ApplicationStarted
    Note over Host: работа... SIGTERM → ConsoleLifetime → StopApplication()
    Host->>L: ApplicationStopping
    Host->>K: StopAsync
    Host->>O: StopAsync
    Host->>W: StopAsync
    Host->>L: ApplicationStopped
```

## Application Lifetime

**Как выполнить код, когда приложение полностью стартовало, или первым делом при остановке?**

`IHostApplicationLifetime` регистрирует сам `Build()`, и его можно внедрить в любой класс. В нём три `CancellationToken` и метод `StopApplication()`:

- `ApplicationStarted` — host полностью стартовал, все `StartAsync` завершились.
- `ApplicationStopping` — начался graceful shutdown, запросы ещё могут обрабатываться.
- `ApplicationStopped` — graceful shutdown завершается.

Token срабатывает, когда host вызывает `Cancel()` у его `CancellationTokenSource`. Колбэки из `Register(...)` выполняются синхронно, в потоке, который вызвал `Cancel()`. Остановка ждёт, пока колбэки `ApplicationStopping` и `ApplicationStopped` отработают. Поэтому медленный колбэк держит всю остановку.

На Started логируют «ready». На Stopping переводят readiness в Unhealthy ([[Health Checks]]). `StopApplication()` вызывает worker, который закончил работу: без этого вызова host работает бесконечно. Для остановки из кода вызывают `StopApplication()`, а не `Environment.Exit`.

Снаружи host останавливает `IHostLifetime`, по умолчанию `ConsoleLifetime`. Он ловит SIGINT (Ctrl+C), SIGQUIT и SIGTERM и вызывает `StopApplication()`. Основы токенов — в [[CancellationToken]].

Hosted service, который подписывается на события lifetime:

```csharp
public sealed class LifetimeLogger(
    IHostApplicationLifetime lifetime, ILogger<LifetimeLogger> logger) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        // колбэки выполнятся синхронно, когда host вызовет Cancel() у токена
        lifetime.ApplicationStarted.Register(() => logger.LogInformation("Orders API ready"));
        lifetime.ApplicationStopping.Register(() => logger.LogInformation("Orders API stopping"));
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
```

## Pitfalls & Trade-offs

1. **`StartAsync` бросил исключение — сервис не работает.** Брокер недоступен, `PaymentEventsConsumer.StartAsync` подключается и бросает исключение. Старт прерывается: исключение выходит из `Run()`, host disposed, процесс падает, и оркестратор перезапускает контейнер, пока брокер не вернётся.
   Fail fast гарантирует, что живой процесс полностью рабочий, но любой сбой зависимости превращается в рестарт. Подключение в фоне с retry переживает сбой брокера, но тогда процесс жив и бесполезен, и это должна показывать readiness.
2. **Seed после `app.Run()`.** `await SeedCatalogAsync(app.Services);` под строкой `app.Run();` не выполнится при обычной работе: `Run` блокирует поток до остановки, а после неё `app.Services` уже disposed. Seed и миграции ставят до `Run()`.
3. **Синхронное ожидание в колбэке `ApplicationStopping`.** `Register(() => outbox.FlushAsync().Wait())` блокирует поток, который вызвал `Cancel()`, а остановка ждёт колбэк. `StopAsync` hosted services начинаются позже, и платформа может убить процесс раньше, чем `OutboxPublisher` допубликует события. Flush-у место в `StopAsync` с его токеном; бюджет времени — в [[Graceful Shutdown]].
4. **Environment не задан в контейнере.** `ASPNETCORE_ENVIRONMENT=Staging` забыли в манифесте, и приложение молча работает как `Production`. `appsettings.Staging.json` не читается, staging-инстанс берёт строки подключения из `appsettings.Production.json`.
   Безопасный default не выставляет диагностические страницы наружу, но ошибка деплоя проходит без единого сообщения. Дешёвая защита — логировать `EnvironmentName` при старте.

## In Production

Orders API. `PriceCacheWarmer.StartAsync` ждёт полной загрузки ~200 тысяч цен из каталога, без таймаута. Обычно это секунды. Во время деградации базы загрузка заняла больше двух минут.

```csharp
// ❌ BAD: StartAsync ждёт весь каталог; пока он не вернётся, GenericWebHostService не стартует
public sealed class PriceCacheWarmer(PriceCache cache) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken) => cache.LoadAllAsync(cancellationToken);
    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}

// ✅ GOOD: прогрев идёт в фоне; readiness отвечает Unhealthy, пока cache.IsWarm == false
public sealed class PriceCacheWarmer(PriceCache cache) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) => cache.LoadAllAsync(stoppingToken);
}
```

Симптом BAD-версии: Kestrel не слушает порт все две минуты. Если liveness probe не получает ответа дольше, чем `failureThreshold × periodSeconds`, kubelet перезапускает контейнер, и прогрев начинается заново.

С GOOD-версией Kestrel слушает порт сразу, pod жив, но не готов: readiness probe Unhealthy → pod убран из endpoints Service, пока кэш не прогрет ([[Health Checks]]). Цена: нужна отдельная readiness-проверка, и pod дольше добирается до готовности, зато его не убивают за медленную базу.

## Questions

> [!qard]- Что такое Generic Host и что он даёт worker-у без ASP.NET Core?
> Объект, который владеет DI-контейнером, конфигурацией, logging и hosted services и управляет стартом и остановкой.
> Worker получает ту же конфигурацию, logging и DI, что и веб-приложение, обработку Ctrl+C и SIGTERM через `ConsoleLifetime` и остановку сервисов в обратном порядке.
> Веб-приложение — тот же host: Kestrel запускается одним из hosted services, `GenericWebHostService`.

> [!qard]- Чем `Host.CreateApplicationBuilder` отличается от `Host.CreateDefaultBuilder`?
> Стилем, а не defaults. `CreateApplicationBuilder` линейный: `builder.Services`, `builder.Configuration` настраивают сверху вниз. `CreateDefaultBuilder` принимает лямбды в `ConfigureServices` и `ConfigureAppConfiguration`.
> Defaults одинаковые: content root, `appsettings.*.json`, переменные окружения, logging providers, проверка DI в Development. Для нового проекта берут линейный стиль, callback-стиль оставляют в legacy-коде.

> [!qard]- В каком порядке стартуют и останавливаются hosted services, и что будет, если один `StartAsync` долго работает?
> Стартуют по одному, в порядке регистрации; следующий ждёт, пока завершится `StartAsync` предыдущего. Останавливаются в обратном порядке.
> Медленный `StartAsync` задерживает всех после себя, включая Kestrel: `GenericWebHostService` добавляется последним, и порт не слушается, пока прогрев не кончится.
> Долгую работу выносят в фон, а готовность показывают через readiness.

> [!qard]- Откуда приложение берёт environment и что будет, если переменная не задана?
> Из `DOTNET_ENVIRONMENT`, а в веб-приложении ещё из `ASPNETCORE_ENVIRONMENT`; если заданы обе, у `WebApplication.CreateBuilder` побеждает `DOTNET_ENVIRONMENT`. Worker `ASPNETCORE_ENVIRONMENT` игнорирует.
> Не задана — `Production`: debugging features выключены, грузится `appsettings.Production.json`. Это безопасно, но забытая переменная на staging проходит молча.

> [!qard]- Зачем `IHostApplicationLifetime` и когда срабатывают `ApplicationStarted`, `ApplicationStopping`, `ApplicationStopped`?
> Чтобы выполнить код на событиях жизни приложения и остановить его из кода через `StopApplication()`.
> `ApplicationStarted` — после всех `StartAsync`; `ApplicationStopping` — до `StopAsync` hosted services; `ApplicationStopped` — после них.
> Колбэки выполняются синхронно, и остановка их ждёт, поэтому в `ApplicationStopping` нельзя блокироваться на долгой работе.

## Related

- [[Programming/DotNet/index|.NET]] — обзор темы.
- [[Dependency Injection]] — lifetimes, scope validation, captive dependencies.
- [[Configuration and Options]] — providers, порядок перекрытия, `IOptions*`.
- [[Logging]] — `ILogger<T>`, фильтры и providers.
- [[Background Services]] — `BackgroundService` и `ExecuteAsync`.
- [[Graceful Shutdown]] — SIGTERM, `ShutdownTimeout`, Kestrel и Kubernetes.
- [[Health Checks]] — readiness после прогрева.
- [[Middleware Pipeline]] — что `WebApplication` делает после `Build()`.
- [[CancellationToken]] — основы токенов отмены.

## References

- [.NET Generic Host](https://learn.microsoft.com/en-us/dotnet/core/extensions/generic-host). Builder-ы, defaults, порядок событий, `IHostApplicationLifetime`, `ConsoleLifetime`.
- [.NET Generic Host in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/generic-host?view=aspnetcore-10.0). Префикс `ASPNETCORE_`, `Run`, `ShutdownTimeout`.
- [Use multiple environments in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/environments?view=aspnetcore-10.0). Default `Production`, приоритет `DOTNET_ENVIRONMENT`.
- [Worker services in .NET](https://learn.microsoft.com/en-us/dotnet/core/extensions/workers). Шаблон worker-а, user secrets, `StopApplication`.
- [ASP.NET Core Web Host](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/web-host?view=aspnetcore-10.0). Legacy-host и смысл lifetime-событий.
- [HostApplicationBuilder (API)](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.hostapplicationbuilder?view=net-10.0) и [WebApplication.CreateSlimBuilder (API)](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.builder.webapplication.createslimbuilder?view=aspnetcore-8.0).
- [CancellationTokenSource.Cancel](https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.cancel?view=net-10.0). Синхронные колбэки.
- dotnet/runtime source: [Host.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting/src/Internal/Host.cs), [HostApplicationBuilder.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting/src/HostApplicationBuilder.cs), [ApplicationLifetime.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting/src/Internal/ApplicationLifetime.cs). Порядок старта и остановки.
- dotnet/aspnetcore source: [WebApplicationBuilder.cs](https://github.com/dotnet/aspnetcore/blob/main/src/DefaultBuilder/src/WebApplicationBuilder.cs). `GenericWebHostService` после hosted services приложения.
- dotnet/runtime source: [HostingAbstractionsHostExtensions.cs](https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/Microsoft.Extensions.Hosting.Abstractions/src/HostingAbstractionsHostExtensions.cs). `RunAsync`: исключение из `StartAsync` выходит наружу, `finally` делает dispose host-а.
- [Liveness, Readiness, and Startup Probes](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/). Рестарт по liveness, исключение из endpoints по readiness.
