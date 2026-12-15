---
publish: true
title: Middleware Pipeline
created: 2026-07-09
modified: 2026-12-15T14:59:40.341Z
published: 2026-12-15T14:59:40.341Z
tags:
  - aspnet-core
  - middleware
  - http-pipeline
summary: Как запрос в ASP.NET Core проходит цепочку middleware, почему важен их порядок и как написать свой middleware без ошибок.
status: done
order: 1
---

> [!summary]
> Pipeline в ASP.NET Core — цепочка middleware: каждый получает `HttpContext` и `next`, делает работу до и после `next` или обрывает запрос сам.
> Порядок регистрации задаёт, что каждый middleware уже знает о запросе: пользователя, выбранный endpoint, политику CORS.
> Ошибку порядка компилятор не ловит: например, `UseStaticFiles` до `UseAuthorization` молча делает файлы публичными.

## Request Pipeline

Что происходит с запросом между Kestrel и вашим controller?

Его проходит цепочка middleware. Middleware — компонент, который получает `HttpContext` и `next`, делегат на следующий middleware. `RequestDelegate` — делегат, который принимает `HttpContext` и возвращает `Task`. Pipeline — вся цепочка таких делегатов. В её конце стоит endpoint: action controller или handler minimal API.

Каждый middleware может сделать работу до `await next(context)` и после него. Запрос идёт по middleware в порядке регистрации, ответ возвращается в обратном порядке. Как матрёшка: первый middleware открывается первым и закрывается последним.

Так общее для всех запросов живёт в одном месте, а не в каждом controller.

Запрос в API заказов идёт вниз по middleware, ответ поднимается по тем же middleware вверх. Если authorization не пускает запрос, endpoint не вызывается:

```mermaid
sequenceDiagram
    participant K as Kestrel
    participant E as ExceptionHandler
    participant R as Routing
    participant A as Authentication
    participant Z as Authorization
    participant H as OrdersController
    K->>E: HttpContext
    E->>R: next
    R->>A: next
    A->>Z: next
    alt доступ есть
        Z->>H: next
        H-->>Z: 200 + JSON
    else нет токена
        Z-->>Z: challenge → 401, next не вызван
    end
    Z-->>A: response
    A-->>R: response
    R-->>E: response
    E-->>K: response
```

Middleware, который замеряет время запроса. Код до `next` выполняется по дороге вниз, код после — по дороге вверх. Перегрузка `Use` с `RequestDelegate` есть с .NET 6+, и Learn советует именно её: она экономит две аллокации на запрос.

```csharp
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

app.Use(async (context, next) =>
{
    var stopwatch = Stopwatch.StartNew();   // дорога вниз: запрос ещё не обработан
    await next(context);                    // запрос ушёл вниз, сюда вернётся ответ
    app.Logger.LogInformation(              // дорога вверх: endpoint уже отработал
        "{Method} {Path} responded {StatusCode} in {ElapsedMs} ms",
        context.Request.Method, context.Request.Path,
        context.Response.StatusCode, stopwatch.ElapsedMilliseconds);
});
```

## Use, Run and Map

Чем `app.Use` отличается от `app.Run` и `app.Map`?

`Use` добавляет middleware, который может вызвать `next`. `Run` добавляет терминальный middleware: параметра `next` у него нет. Первый `Run` всегда завершает pipeline, всё зарегистрированное после него не вызывается.

`Map("/internal")` ветвит pipeline по префиксу пути. Если путь запроса начинается с префикса, запрос уходит в ветку. Совпавший сегмент переносится из `Request.Path` в `Request.PathBase`. `MapWhen` ветвит по любому условию `Func<HttpContext, bool>`.

`UseWhen` тоже ветвит по условию. Но, в отличие от `MapWhen`, после ветки запрос возвращается в основной pipeline, если в ветке нет терминального middleware.

`Map` здесь — ветвление pipeline. `app.MapGet` — другое: он регистрирует endpoint, это тема [[Routing]].

| Метод | Что добавляет | Что дальше |
|---|---|---|
| `Use` | middleware с `next` | следующий middleware, если `next` вызван |
| `Run` | терминальный middleware | ничего |
| `Map` | ветку по префиксу пути | запрос идёт в ветку |
| `MapWhen` | ветку по условию | в основной pipeline не возвращается |
| `UseWhen` | ветку по условию | возвращается в основной pipeline, если в ветке нет терминального middleware |

Ping для балансировщика. Ветка заканчивается `Run`, поэтому дальше в ней ничего не выполняется:

```csharp
app.Map("/internal/ping", branch =>
{
    // Внутри ветки Request.Path == "", Request.PathBase == "/internal/ping"
    // Run — терминальный: next нет, middleware после него в ветке не вызовутся
    branch.Run(context => context.Response.WriteAsync("pong"));
});
```

## Short-Circuiting

Как middleware не пускает запрос дальше и кто так делает в стандартном pipeline?

Short-circuit — middleware не вызывает `next` и сам пишет ответ. Middleware ниже и endpoint не выполняются, лишней работы нет. Если middleware не собирается вызывать `next` никогда, Learn советует `Run` вместо `Use`.

Кто так делает:

- Static Files отдаёт найденный файл и обрывает pipeline.
- Authorization вызывает challenge схемы для анонимного пользователя и forbid для пользователя без прав. У JWT bearer это 401 и 403, у cookies — redirect на login. Authentication запрос не обрывает (кроме OAuth callback).
- CORS сам отвечает на preflight `OPTIONS`, если policy подключена через `UseCors` или `[EnableCors]`. Подробности в [[CORS]].

Middleware выше точки обрыва всё равно выполняют свой код после `next`. Поэтому timing-middleware из первого примера залогирует и 401.

(.NET 8+) `.ShortCircuit()` на endpoint и `MapShortCircuit(404, "robots.txt")` заставляют routing выполнить endpoint сразу и закончить запрос, без authentication и CORS.

Webhook платёжного провайдера с проверкой API key. Неверный ключ — 401, и `next` не вызывается:

```csharp
var paymentsApiKey = builder.Configuration["Webhooks:PaymentsApiKey"]
    ?? throw new InvalidOperationException("Webhooks:PaymentsApiKey is not configured");

app.UseWhen(
    context => context.Request.Path.StartsWithSegments("/webhooks/payments"),
    webhooks => webhooks.Use(async (context, next) =>
    {
        // в реальном коде ключи сравнивают через CryptographicOperations.FixedTimeEquals
        if (context.Request.Headers["X-Api-Key"] != paymentsApiKey)
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return; // next не вызван — endpoint не выполнится
        }
        await next(context);
    }));
```

## Middleware Order

Почему порядок middleware важен? Назовите стандартный порядок.

Порядок — это порядок вызовов `app.Use*` в `Program.cs`. Запрос проходит их сверху вниз, ответ — снизу вверх. Middleware знает только то, что сделали middleware выше него. Поэтому каждый шаг стоит там, где нужные ему данные уже есть.

Стандартный порядок для Web API:

1. `UseExceptionHandler` — первым (за proxy перед ним только `UseForwardedHeaders`), чтобы ловить исключения из всех middleware ниже. Подробно в [[Error Handling]].
2. `UseHsts` и `UseHttpsRedirection`.
3. `UseStaticFiles`, если есть статика: рано, до routing, чтобы отдать файл без лишней работы. Он стоит до `UseAuthorization`, поэтому файлы из web root публичны. (.NET 9+) `MapStaticAssets` — endpoint, поэтому работает с authorization.
4. `UseRouting` — выбирает endpoint. Middleware после него читают metadata endpoint: `[Authorize]`, CORS policy.
5. `UseCors` — после `UseRouting`, но до `UseAuthentication` и `UseAuthorization`.
6. `UseAuthentication` — заполняет `HttpContext.User`.
7. `UseAuthorization` — ему нужны и `User`, и metadata выбранного endpoint.
8. Свои middleware, которым нужен пользователь: аудит, лимиты по клиенту. Correlation id ставят раньше, сразу за exception handler. `UseOutputCache` тоже ставят после routing, CORS и auth, см. [[Output Caching]].
9. Endpoints: `MapControllers`, `MapGet`.

`WebApplication` сам добавляет `UseRouting` в начало и `UseEndpoints` в конец, если вы их не вызвали, а endpoints есть. Так же он сам ставит `UseAuthentication`/`UseAuthorization` сразу после routing, если сервисы зарегистрированы, а вы их не вызвали. Явный `UseRouting` нужен, только чтобы поставить middleware до route matching.

`Program.cs` API заказов. Комментарий у каждой строки объясняет, почему она стоит здесь:

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddProblemDetails();
builder.Services.AddCors(options => options.AddPolicy("Storefront",
    policy => policy.WithOrigins("https://shop.example.com")));
builder.Services.AddAuthentication().AddJwtBearer();
builder.Services.AddAuthorization();
builder.Services.AddControllers();

var app = builder.Build();

app.UseExceptionHandler();                      // первым: ловит исключения всех middleware ниже
app.UseMiddleware<CorrelationIdMiddleware>();   // рано: id попадёт и в логи 401 и ошибок
app.UseRouting();                               // выбирает endpoint, ниже видна его metadata
app.UseCors("Storefront");                      // после routing, до authentication
app.UseAuthentication();                        // заполняет HttpContext.User
app.UseAuthorization();                         // нужны User и [Authorize] выбранного endpoint
app.MapControllers();                           // endpoints в конце

app.Run();
```

## Writing Middleware

Как написать свой middleware? Чем conventional отличается от `IMiddleware`?

Способов три: лямбда в `app.Use`, conventional класс и класс с `IMiddleware`.

Conventional класс работает по соглашению, а не по интерфейсу. Нужен public constructor с параметром `RequestDelegate` и public метод `Invoke` или `InvokeAsync`. Метод возвращает `Task` и первым параметром принимает `HttpContext`. Остальные параметры заполняет DI.

Такой middleware создаётся один раз при старте и живёт всё время приложения. По сути это singleton. Поэтому scoped сервис, например `DbContext`, берут параметром `InvokeAsync`, а не через constructor. Почему — в [[Dependency Injection]]. По той же причине состояние запроса не хранят в полях.

`IMiddleware` — интерфейс с методом `InvokeAsync(HttpContext, RequestDelegate)`. `UseMiddleware` резолвит такой класс через `IMiddlewareFactory` на каждый запрос, поэтому его регистрируют в DI как scoped или transient. Зато scoped сервисы можно брать прямо в constructor. Передать аргументы через `UseMiddleware` нельзя: это `NotSupportedException` в runtime.

| | Conventional | `IMiddleware` |
|---|---|---|
| Lifetime | один экземпляр на приложение | из DI на каждый запрос |
| Scoped зависимости | параметры `InvokeAsync` | constructor |
| Регистрация в DI | не нужна | `AddScoped` или `AddTransient` |
| Контракт | соглашение по имени метода | интерфейс, strong typing |

Correlation id для API заказов. Он стоит сразу за exception handler, logger приходит параметром `InvokeAsync`, id живёт в локальной переменной:

```csharp
public sealed class CorrelationIdMiddleware(RequestDelegate next)
{
    private const string HeaderName = "X-Correlation-Id";

    // DI заполняет параметры после HttpContext на каждый запрос; scoped зависимость тоже идёт сюда
    public async Task InvokeAsync(HttpContext context, ILogger<CorrelationIdMiddleware> logger)
    {
        string correlationId = context.Request.Headers[HeaderName].FirstOrDefault()
            ?? Guid.NewGuid().ToString("N");                  // локальная переменная, не поле
        context.Response.Headers[HeaderName] = correlationId;  // до next: ответ ещё не начался

        using (logger.BeginScope(new Dictionary<string, object> { ["CorrelationId"] = correlationId }))
        {
            await next(context);
        }
    }
}

// Program.cs, сразу после app.UseExceptionHandler()
app.UseMiddleware<CorrelationIdMiddleware>();
```

## Response Already Started

Что будет, если middleware поменяет заголовок или status code после `await next()`?

Ответ «начался», когда headers ушли клиенту. ASP.NET Core не буферизует body ответа: первая запись в body отправляет headers вместе с первым куском данных. После этого `Response.HasStarted` равен `true`.

Менять headers или status code после старта нельзя: это исключение. Писать в body после `next` тоже опасно. Можно отправить больше байт, чем обещал `Content-Length`, или испортить формат ответа.

Правильных способов два. Первый — проверить `HasStarted` перед изменением. Второй — зарегистрировать `Response.OnStarting(callback)` до `await next()`: callback выполнится прямо перед отправкой headers.

Exception handler упирается в то же ограничение: status code уже начатого ответа он не поменяет. Как с этим живут — в [[Error Handling]].

## Pitfalls & Trade-offs

1. **Синхронный I/O в middleware.** Middleware выполняется на каждом запросе, поэтому блокировка в нём бьёт по всему сервису.
   Kestrel по умолчанию запрещает синхронные `Body.Read` и `Body.Write` (.NET Core 3.0+): вызов падает с «Synchronous operations are disallowed…».
   `Request.Form` и `.Result` — sync over async: поток пула блокируется, и под нагрузкой это ведёт к [[Thread Pool Starvation]].
   Фикс: `ReadFormAsync`, `ReadAsync` и `await`.

2. **Состояние запроса в поле conventional middleware.** Экземпляр один на всё приложение.
   Если `CorrelationIdMiddleware` сохранит id в поле `_correlationId`, два параллельных заказа перезапишут его друг другу. В логах заказ A получит id заказа B.
   Состояние запроса держат в локальной переменной или в `HttpContext.Items`.

3. **Логирование body запроса.** Чтобы прочитать body в middleware и оставить его для model binding, вызывают `Request.EnableBuffering()`: body можно читать несколько раз.
   Цена: body лежит в памяти, а больше 30K байт пишется во временный файл. Большой body, прочитанный целиком в память, грозит OOM и DoS.
   Перегрузка с `bufferLimit` бросает `IOException` при чтении сверх лимита, а после чтения возвращают `Body.Position = 0`, иначе model binding прочитает пустой поток.

4. **`ShortCircuit()` на защищённом endpoint (.NET 8+).** Хочется сэкономить на `GET /orders/{id}` и пропустить лишние middleware.
   Но если у endpoint есть `[Authorize]` или CORS metadata, его запросы падают с `InvalidOperationException`.
   Middleware до `UseRouting` short-circuit не пропускает вовсе. Short-circuit оставляют для публичных путей вроде `robots.txt`.

5. **`UseHttpsRedirection` в API с CORS.** Если браузер шлёт запрос по HTTP, redirect на HTTPS ломает preflight: `ERR_INVALID_REDIRECT`.
   Вместо redirect API может отклонять HTTP-запросы.
   Выигрыш: ошибка конфигурации клиента видна сразу. Цена: клиент, который ходит по HTTP, не работает совсем, без подсказки в виде redirect.

## In Production

API заказов добавляет timing middleware, который ставит заголовок `X-Elapsed-Ms` после `await next`. Endpoint `GET /orders/export` стримит большой CSV и пишет body ещё внутри `next`. Когда управление возвращается в middleware, headers уже ушли, и присваивание заголовка бросает исключение.

Симптом: исключение в логах на каждом таком запросе, а заголовка у клиента нет. Фикс — `OnStarting`, зарегистрированный до `next`.

```csharp
// ❌ BAD: заголовок ставится после next — export уже отправил headers с первыми строками CSV
app.Use(async (context, next) =>
{
    var stopwatch = Stopwatch.StartNew();
    await next(context);
    context.Response.Headers["X-Elapsed-Ms"] = stopwatch.ElapsedMilliseconds.ToString(); // исключение
});

// ✅ GOOD: callback регистрируется до next и выполнится прямо перед отправкой headers
app.Use(async (context, next) =>
{
    var stopwatch = Stopwatch.StartNew();
    context.Response.OnStarting(() =>
    {
        context.Response.Headers["X-Elapsed-Ms"] = stopwatch.ElapsedMilliseconds.ToString();
        return Task.CompletedTask;
    });
    await next(context);
});
```

В GOOD-версии заголовок покажет время до первого байта ответа, а не полное время запроса. Полное время пишут в лог после `next`, как в первом примере.

## Questions

> [!qard]- Что такое middleware и как устроен pipeline?
> Middleware — компонент, который получает `HttpContext` и `next` и решает, звать ли следующий.
> Pipeline — цепочка таких `RequestDelegate` с endpoint в конце.
> Код до `await next` работает на пути запроса, код после — на пути ответа, в обратном порядке.
> Не вызвал `next` — short-circuit: middleware ниже и endpoint не выполнятся.

> [!qard]- Почему важен порядок middleware? Где ставят `UseExceptionHandler` и `UseCors`?
> Middleware видит только результат тех, что зарегистрированы выше.
> `UseExceptionHandler` — первым, чтобы оборачивать всё остальное. `UseRouting` — до authorization, ей нужна metadata endpoint.
> `UseCors` по документации стоит после `UseRouting` и до `UseAuthentication`/`UseAuthorization`.
> Цена ошибки: компилятор её не ловит, и `UseStaticFiles` до `UseAuthorization` молча делает файлы публичными.

> [!qard]- `Use` vs `Run` vs `Map`?
> `Use` — middleware с `next`. `Run` — терминальный: `next` нет, всё после него не вызывается.
> `Map` ветвит pipeline по префиксу пути, сегмент уходит в `PathBase`.
> `UseWhen` ветвит по условию и возвращает запрос в основной pipeline, `MapWhen` — нет.
> `MapGet` к этому не относится: это endpoint routing.

> [!qard]- Conventional middleware vs `IMiddleware` — когда что?
> Conventional создаётся один раз на приложение, scoped сервисы получает параметрами `InvokeAsync`.
> `IMiddleware` резолвится из DI на каждый запрос и берёт scoped сервисы в constructor.
> Conventional — выбор по умолчанию, регистрировать его не надо. `IMiddleware` — когда нужен строгий контракт и обычный constructor injection.
> Цена `IMiddleware`: регистрация в DI и запрет на аргументы в `UseMiddleware`.

> [!qard]- Можно ли менять заголовки после `await next()`?
> Только если ответ ещё не начался: проверяют `Response.HasStarted`.
> Первая запись в body отправляет headers, и после этого их изменение бросает исключение.
> Надёжный путь — `Response.OnStarting` до `next`. Callbacks выполняются в обратном порядке регистрации, как middleware на обратном пути.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Routing]] — endpoint routing, `UseRouting`, route templates.
- [[Error Handling]] — `UseExceptionHandler`, `IExceptionHandler`, ProblemDetails.
- [[Authentication]] и [[Authorization]] — что делают эти middleware.
- [[CORS]] — preflight и policies.
- [[Filters]] — MVC и endpoint filters, filter vs middleware.
- [[Output Caching]] — output cache и его место в pipeline.
- [[Dependency Injection]] — lifetimes и captive dependency в constructor middleware.
- [[CancellationToken]] — `RequestAborted` и request timeouts middleware.
- [[Thread Pool Starvation]] — sync over async и `Request.Form`.

## References

- [ASP.NET Core Middleware](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/). Порядок, `Use`/`Run`/`Map`, short-circuit, автоматические middleware `WebApplication`.
- [Write custom ASP.NET Core middleware](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/write). Conventional middleware, lifetime, перегрузки `Use`.
- [Factory-based middleware activation](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/extensibility). `IMiddleware` и `IMiddlewareFactory`.
- [ASP.NET Core Best Practices](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices). Response headers, `OnStarting`, sync I/O, `HttpContext`.
- [Routing in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/routing). `ShortCircuit` и `MapShortCircuit`.
- [Enable CORS in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/security/cors). Место `UseCors`, preflight и HTTPS redirect.
- [Static files in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/static-files). `UseStaticFiles` vs `MapStaticAssets`.
- [Overview of ASP.NET Core Authentication](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/). Challenge и forbid.
- [Re-reading ASP.NET Core request bodies with EnableBuffering](https://devblogs.microsoft.com/dotnet/re-reading-asp-net-core-request-bodies-with-enablebuffering). `Body.Position = 0` после чтения.
- [HttpResponse.OnStarting](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.httpresponse.onstarting) и [HttpRequestRewindExtensions.EnableBuffering](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.httprequestrewindextensions.enablebuffering).
