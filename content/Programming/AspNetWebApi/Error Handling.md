---
publish: true
title: Error Handling
created: 2026-12-10
modified: 2026-12-15T15:01:01.313Z
published: 2026-12-15T15:01:01.313Z
tags:
  - aspnet-core
  - error-handling
  - api-design
  - exceptions
summary: "Глобальная обработка ошибок в ASP.NET Core: UseExceptionHandler, IExceptionHandler и ответы в формате ProblemDetails без утечки stack trace."
status: done
order: 7
prereqs:
  - "[[Exceptions]]"
  - "[[Middleware Pipeline]]"
---

> [!summary]
> В ASP.NET Core ошибки обрабатывают в одном месте: `UseExceptionHandler` ловит исключение из любого endpoint, а `IExceptionHandler` (.NET 8+) превращает его в ответ формата `ProblemDetails` (RFC 9457).
> Клиент получает предсказуемый JSON с правильным status code, а stack trace остаётся в логах.

## Global Exception Handler

**Нужен ли `try/catch` в каждом action, чтобы API не отдавал голый 500?**

Не нужен. `try/catch` в каждом action дублирует код, и каждый разработчик придумает свой формат ошибки. Ошибки ловят в одном месте: в exception handler middleware. Что сервер делает с исключением, которое никто не поймал, разобрано в [[Exceptions]].

`app.UseExceptionHandler()` ставят первым в pipeline, и он оборачивает весь остальной pipeline в `try/catch`. Когда endpoint бросает исключение, middleware делает по порядку:

1. Если клиент отключился или ответ уже начат, handlers не вызываются (Pitfalls 1 и 3).
2. Очищает response (`Response.Clear()`).
3. Ставит status code: `StatusCodeSelector` (.NET 9+) или 500.
4. Зовёт зарегистрированные `IExceptionHandler` по очереди.
5. Если ни один не обработал исключение, срабатывает fallback: error path, lambda (`UseExceptionHandler(errorApp => ...)`) или ProblemDetails через `IProblemDetailsService`.

Необработанное исключение middleware ещё и логирует. Ловит он только то, что стоит ниже него в pipeline; порядок разобран в [[Middleware Pipeline]].

В Development приложение, созданное через `WebApplication.CreateBuilder`, само включает Developer Exception Page. Она показывает stack trace, заголовки и cookies запроса, поэтому handler в примере ниже включён только вне Development.

Exception filters из MVC видят только исключения внутри MVC action, поэтому глобальный слой — middleware ([[Filters]]).

Вся настройка — несколько строк в `Program.cs`:

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<DomainExceptionHandler>();

var app = builder.Build();
if (!app.Environment.IsDevelopment())
    app.UseExceptionHandler(); // первым: ловит всё, что ниже
app.UseStatusCodePages();
app.UseAuthentication();
app.UseAuthorization();
app.MapOrderEndpoints();
app.Run();
```

Путь исключения из endpoint до клиента:

```mermaid
sequenceDiagram
    participant C as Client
    participant EH as ExceptionHandler middleware
    participant P as Остальной pipeline
    participant E as Endpoint
    participant H as IExceptionHandler chain
    C->>EH: GET /orders/42
    EH->>P: next(context)
    P->>E: вызов endpoint
    E--xP: throw OrderNotFoundException
    P--xEH: исключение летит вверх
    EH->>H: TryHandleAsync(...)
    H-->>EH: true, ответ записан
    EH-->>C: 404 application/problem+json
```

## ProblemDetails

**В каком формате API должен отдавать ошибку?**

В одном формате на все ошибки, чтобы клиент писал один парсер. Стандарт — ProblemDetails из RFC 9457, он заменил RFC 7807. В JSON у него content type `application/problem+json`.

| Поле | Что туда писать |
|---|---|
| `type` | URI типа ошибки; нет поля — значит `about:blank` |
| `title` | короткое название типа ошибки |
| `status` | HTTP status code |
| `detail` | объяснение именно этого случая для клиента |
| `instance` | URI конкретного случая |
| extensions | свои поля, например `traceId` и `errors` |

`ValidationProblemDetails` добавляет `errors`: имя поля → массив сообщений. Именно его отдаёт автоматический 400 от `[ApiController]`, подробнее в [[Model Binding]].

`builder.Services.AddProblemDetails()` регистрирует `IProblemDetailsService`. После этого ProblemDetails пишут exception handler (если не задан свой path или lambda), status code pages и Developer Exception Page для запросов без `text/html` в `Accept`. Если `Accept` просит только не-JSON тип, например `application/xml`, ProblemDetails не пишется. Пустые `type` и `title` writer заполняет по status code.

Так клиент видит 409 на `POST /orders/42/cancel`:

```json
{
  "type": "https://tools.ietf.org/html/rfc9110#section-15.5.10",
  "title": "Conflict",
  "status": 409,
  "detail": "Order 42 already shipped",
  "traceId": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
}
```

## Status Code Pages

**Endpoint вернул 404 без тела — что увидит клиент?**

Только код и пустое тело, парсить нечего. `app.UseStatusCodePages()` добавляет тело к ответам 400–599, у которых тела ещё нет. Вместе с `AddProblemDetails` это тело — ProblemDetails. Ответы с телом этот middleware не трогает, а исключения ловит не он, а exception handler.

## IExceptionHandler

**Как превратить `OrderNotFoundException` в 404, а `OrderAlreadyShippedException` в 409, не трогая контроллеры?**

Написать свой `IExceptionHandler` (.NET 8+). У интерфейса один метод: `ValueTask<bool> TryHandleAsync(HttpContext, Exception, CancellationToken)`. `true` значит «ответ записан», и остальные handlers не вызываются. `false` значит «не моё», и middleware зовёт следующий handler.

Handler регистрируют через `AddExceptionHandler<T>()`. Handler — singleton, поэтому scoped-сервис вроде `DbContext` берут из `httpContext.RequestServices`, а не из конструктора: иначе captive dependency ([[Dependency Injection]]).

Одной регистрации мало: handlers вызывает только middleware, нужен ещё `app.UseExceptionHandler()`. Middleware требует и fallback на случай, когда все handlers вернули `false`: error path, lambda или `AddProblemDetails()`. Без fallback вызов `UseExceptionHandler()` без аргументов бросает `InvalidOperationException` на старте, даже если handler зарегистрирован.

Handler для Orders API: доменные исключения получают свой код, остальные уходят дальше.

```csharp
public sealed class DomainExceptionHandler(IProblemDetailsService problemDetails)
    : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(
        HttpContext httpContext, Exception exception, CancellationToken cancellationToken)
    {
        int? status = exception switch
        {
            OrderNotFoundException => StatusCodes.Status404NotFound,
            OrderAlreadyShippedException => StatusCodes.Status409Conflict,
            _ => null
        };
        if (status is null) return false; // не наш случай — следующий handler

        httpContext.Response.StatusCode = status.Value;
        return await problemDetails.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = httpContext,
            Exception = exception,
            ProblemDetails = new ProblemDetails { Status = status, Detail = exception.Message }
        });
    }
}
```

Handler, который вернул `true`, отвечает за весь ответ: status code и тело. Тело пишут через `IProblemDetailsService.TryWriteAsync`, который возвращает `ValueTask<bool>`.

Если нужен только маппинг «тип исключения → код», хватит `ExceptionHandlerOptions.StatusCodeSelector` без своего handler.

В .NET 10 исключения, которые handler обработал (вернул `true`), по умолчанию больше не попадают в логи и метрики; в .NET 8 и 9 попадали. Значит, в .NET 10 404/409 из `DomainExceptionHandler` в логи не попадут. Это меняют через `SuppressDiagnosticsCallback`.

## Expected Errors

**Заказа нет — бросать исключение или вернуть 404?**

Вернуть 404. Нет заказа, не прошла валидация, заказ уже отправлен — это ожидаемые исходы бизнес-логики. Endpoint возвращает их как результат: `TypedResults.NotFound()`, `TypedResults.Problem(...)` с нужным `statusCode` или `TypedResults.ValidationProblem(errors)` для 400. Тип `Results<Ok<Order>, NotFound>` перечисляет в сигнатуре все исходы endpoint, и его проще тестировать.

В контроллерах те же исходы дают `NotFound()`, `Problem()` и `ValidationProblem()`. С `[ApiController]` MVC сам превращает результат с кодом 400 и выше в ProblemDetails. Для 400 вызывают `ValidationProblem()`, а не `BadRequest()`: так свой 400 выглядит как автоматический.

Исключение с `IExceptionHandler` остаётся для неожиданного и для глубоких слоёв, откуда результат не протащить без смены всех сигнатур. Глобальный handler ловит то, что не предусмотрели, а не служит основным control flow. Сколько стоит исключение, разобрано в [[Exceptions]].

Ожидаемый промах по id — результат, а не исключение:

```csharp
// ❌ BAD: обычное «нет заказа» идёт через throw и глобальный handler
app.MapGet("/orders/{id:int}", async (int id, IOrderRepository orders) =>
    await orders.FindAsync(id) ?? throw new OrderNotFoundException(id));

// ✅ GOOD: 404 — часть сигнатуры endpoint
app.MapGet("/orders/{id:int}", async Task<Results<Ok<Order>, NotFound>> (int id, IOrderRepository orders) =>
    await orders.FindAsync(id) is { } order ? TypedResults.Ok(order) : TypedResults.NotFound());
```

## Production Responses

**Что не так с ответом, где в `detail` лежит `ex.Message` из базы?**

Он раскрывает внутренности. Текст `NpgsqlException` и stack trace показывают имена таблиц, SQL, пути к файлам и версии библиотек. Атакующему это подсказка, а клиенту от этого текста пользы нет. Документация прямо запрещает отдавать клиенту такие данные.

Правила для Production:

- `detail` неизвестной ошибки — общий текст, полное исключение — только в лог. Как логировать, разобрано в [[Logging]].
- Developer Exception Page — только в Development.
- Сообщение доменной ошибки (`"Order 42 already shipped"`) отдавать можно: этот текст вы писали сами и для клиента.

Чтобы связать ответ с записью в логе, нужен `traceId`. Default writer ProblemDetails добавляет его сам: `Activity.Current?.Id ?? HttpContext.TraceIdentifier`. Стандартный 500 без вашего кода уже содержит `traceId`. Клиент присылает этот id в поддержку, и по нему находят исключение в логах.

Какой код выбрать (404, 409 или 422) и чем 4xx отличается от 5xx для клиента и мониторинга, разобрано в [[HTTP Semantics]].

## Pitfalls & Trade-offs

1. **Ответ уже начат.** Endpoint стримит `IAsyncEnumerable<Order>` ([[Async Streams]]), и на сотом заказе падает база. Status code 200 и заголовки уже ушли клиенту, сменить их на 500 нельзя. Middleware видит начатый ответ, логирует исключение и пробрасывает его дальше, так что ProblemDetails клиент не получит. Защита: загружать и проверять всё, что может упасть, до первого байта ответа.

2. **Handler стоит не первым.** Authentication, CORS или свой middleware зарегистрированы раньше `UseExceptionHandler`. Исключение из них до handler не дойдёт, и клиент не получит ProblemDetails.
   ```csharp
   // ❌ BAD: исключение из authentication пройдёт мимо UseExceptionHandler
   app.UseAuthentication();
   app.UseExceptionHandler();
   ```

3. **Отключение клиента как 500.** Пользователь закрыл вкладку, `RequestAborted` отменился, запрос к базе бросил `OperationCanceledException` ([[CancellationToken]]). Встроенный middleware проверяет этот случай раньше всех handlers: ставит 499, если ответ не начат, и не зовёт handlers. Самописный `catch (Exception)` вернёт 500 и запишет error, и 5xx-алерты сработают на закрытые вкладки.

4. **Error path и HTTP-метод.** `UseExceptionHandler("/error")` повторно выполняет запрос с исходным HTTP-методом. Error endpoint с `[HttpGet]` не сработает на упавший `POST /orders/42/cancel`. Если ошибку должны видеть неаутентифицированные пользователи, error endpoint должен разрешать анонимный доступ. `IExceptionHandler` с `AddProblemDetails` обходится без этих ловушек.

5. **Trade-off: доменные исключения как control flow.** Выигрыш: сервисы и endpoints короткие, маппинг «исключение → код» живёт в одном handler. Цена: исход не виден в сигнатуре метода, исключение дорого стоит на частом пути (сотни 404 в секунду от бота), а новый тип, забытый в `switch`, превращается в 500 вместо 409. Компромисс: частые исходы возвращать через `TypedResults`, редкие и глубокие — бросать.

## In Production

Orders API с самописным middleware. Команда поймала всё одним `catch`:

```csharp
// ❌ BAD: любая ошибка → 500 и полный текст исключения в ответе
public sealed class ErrorHandlingMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try { await next(context); }
        catch (Exception ex)
        {
            context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            await context.Response.WriteAsJsonAsync(new { error = ex.ToString() });
        }
    }
}
```

Симптомы:

1. Pen-test находит в ответах stack trace и текст `NpgsqlException` с именами таблиц.
2. `OrderNotFoundException` даёт 500. Мобильный клиент повторяет запрос, а 5xx-алерты срабатывают на обычное «нет такого заказа».
3. Ошибки приходят как `{ "error": ... }`, а 400 валидации — как ProblemDetails. Клиенту нужны два парсера.

Исправление: удалить свой middleware и подключить встроенный.

```csharp
// ✅ GOOD
builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<DomainExceptionHandler>(); // 404 и 409

app.UseExceptionHandler(); // первым; остальное → 500 ProblemDetails с traceId
```

Теперь 404 и 409 приходят как ProblemDetails, прочие ошибки — как 500 с `traceId`, а stack trace остаётся в логе.

## Questions

> [!qard]- Как устроена глобальная обработка ошибок в ASP.NET Core Web API?
> `UseExceptionHandler` стоит первым и ловит исключения из всего pipeline ниже себя.
> Он очищает ответ, ставит 500 и опрашивает `IExceptionHandler` в порядке регистрации; первый `true` останавливает цепочку.
> Если все ответили `false`, работает fallback, обычно ProblemDetails через `AddProblemDetails`.
> Exception filters видят только MVC action, поэтому глобальный слой — middleware.

> [!qard]- Что такое ProblemDetails и зачем он нужен?
> Стандартный JSON для ошибок HTTP API: RFC 9457, content type `application/problem+json`.
> Поля `type`, `title`, `status`, `detail`, `instance` и свои extensions вроде `traceId` или `errors`.
> `AddProblemDetails` переводит на этот формат exception handler, status code pages и Developer Exception Page.
> Клиент пишет один парсер на все ошибки; оговорка — клиент с `Accept: application/xml` ProblemDetails не получит.

> [!qard]- Свой middleware с `try/catch` или `IExceptionHandler`?
> Встроенный, если нет особой причины.
> Он уже знает порядок handlers, fallback на 500 ProblemDetails с `traceId`, отключение клиента (499) и начатый ответ.
> Самописный `catch` повторяет ту же идею, но всё это приходится писать и поддерживать самому, и что-то обычно забывают.
> Цена встроенного: handler — singleton: scoped-сервис берут из `httpContext.RequestServices`, а не из конструктора.

> [!qard]- Заказа нет: исключение или `NotFound()`?
> `NotFound()`: отсутствие заказа — ожидаемый исход, и ему место в типе ответа, например `Results<Ok<Order>, NotFound>`.
> Исключение прячет исход от вызывающего кода и стоит дорого, когда таких запросов много.
> Бросать стоит при неожиданных сбоях и в глубоких слоях; тогда `IExceptionHandler` маппит тип в код в одном месте.

> [!qard]- Как вернуть клиенту полезную ошибку и не раскрыть внутренности?
> Неизвестная ошибка — это 500 с общим `detail`, а исключение целиком пишут в лог.
> Доменные сообщения, написанные для клиента, можно отдавать как есть.
> `traceId` в ответе связывает жалобу клиента с записью в логе, default writer добавляет его сам.
> Developer Exception Page со stack trace включают только в Development.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Exceptions]]. `throw`/`catch`, цена исключений, Result против исключения.
- [[Middleware Pipeline]]. Стандартный порядок middleware.
- [[Filters]]. Exception filters в MVC, filter против middleware.
- [[Model Binding]]. Автоматический 400 и `ValidationProblemDetails`.
- [[Minimal APIs]]. `TypedResults` и `Results<...>`.
- [[HTTP Semantics]]. Выбор status code, 4xx против 5xx.
- [[CancellationToken]]. `RequestAborted` и отключение клиента.
- [[Async Streams]]. Стриминг ответа через `IAsyncEnumerable`.
- [[Logging]]. Как логировать исключения.
- [[Dependency Injection]]. Lifetimes и captive dependency.

## References

- [Handle errors in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0). `UseExceptionHandler`, `IExceptionHandler`, fallback, re-execution, .NET 10 diagnostics.
- [Handle errors in ASP.NET Core APIs](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/error-handling-api?view=aspnetcore-10.0). `AddProblemDetails`, status code pages, `TypedResults`, Developer Exception Page.
- [RFC 9457: Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457.html).
- [IExceptionHandler.TryHandleAsync](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.diagnostics.iexceptionhandler.tryhandleasync?view=aspnetcore-10.0) and [ExceptionHandlerOptions.StatusCodeSelector](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.builder.exceptionhandleroptions.statuscodeselector?view=aspnetcore-10.0).
- [IProblemDetailsService.TryWriteAsync](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.iproblemdetailsservice.trywriteasync?view=aspnetcore-10.0) and [ProblemDetailsContext](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.problemdetailscontext?view=aspnetcore-10.0).
- [Create web APIs with ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/web-api/?view=aspnetcore-10.0). `[ApiController]` client error mapping and automatic 400.
- [ExceptionHandlerMiddlewareImpl.cs (dotnet/aspnetcore)](https://github.com/dotnet/aspnetcore/blob/main/src/Middleware/Diagnostics/src/ExceptionHandler/ExceptionHandlerMiddlewareImpl.cs). Order of steps, client abort (499), started response.
- [DefaultProblemDetailsWriter.cs (dotnet/aspnetcore)](https://github.com/dotnet/aspnetcore/blob/main/src/Http/Http.Extensions/src/DefaultProblemDetailsWriter.cs). Default `traceId`, `application/problem+json`.
- [ProblemDetailsDefaults.cs (dotnet/aspnetcore)](https://github.com/dotnet/aspnetcore/blob/main/src/Shared/ProblemDetails/ProblemDetailsDefaults.cs). Default `type` and `title` per status code.
