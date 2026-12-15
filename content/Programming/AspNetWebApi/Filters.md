---
publish: true
title: Filters
created: 2026-07-09
modified: 2026-12-15T15:00:55.507Z
published: 2026-12-15T15:00:55.507Z
tags:
  - aspnet-core
  - filters
  - middleware
  - api-design
summary: Фильтры MVC выполняют код вокруг стадий вызова action (authorization, resource, action, exception, result) и видят аргументы и результат action; middleware видит только HttpContext, а в minimal API вместо фильтров MVC работают endpoint filters.
status: done
order: 6
prereqs:
  - "[[Middleware Pipeline]]"
  - "[[Routing]]"
---

> [!summary]
> Фильтр — код, который ASP.NET Core MVC выполняет до и после конкретных стадий вызова action: авторизации, model binding, самого action, результата. В отличие от middleware, фильтр знает, какой action вызывается, с какими аргументами и какой результат вернулся.
> Выбор между фильтром и middleware решает, увидит ли код аргументы после model binding, результат action и endpoint-ы вне MVC.

## Filters vs Middleware

**Чем action filter отличается от middleware и когда что выбрать?**

Middleware — звено общего pipeline. Он видит только `HttpContext` и работает для каждого запроса ([[Middleware Pipeline]]).

Фильтр работает внутри MVC. Routing уже выбрал endpoint, endpoint middleware его выполняет, а filter pipeline оборачивает вызов action и выполнение результата. Как routing выбирает endpoint — в [[Routing]].

Поэтому фильтр видит то, чего нет у middleware: какой controller и action вызываются, аргументы после model binding (`ActionArguments`), `ModelState` и `IActionResult` до сериализации.

Задача для всего приложения, которой MVC не нужен (CORS, compression, correlation id), — это middleware. Задача, которой нужны аргументы action, его результат или атрибут на конкретном action, — это фильтр.

| | Middleware | MVC filter |
|---|---|---|
| Где работает | общий pipeline, до и после routing | внутри выбранного endpoint-а controller-а |
| Что видит | `HttpContext` | + action, аргументы, `ModelState`, результат |
| Scope | каждый запрос | global, controller, action |
| Minimal APIs | да | нет, там endpoint filters |

Пример на всю заметку — Payments API. `POST /payments` в `PaymentsController.Create` требует заголовок `Idempotency-Key`: по нему сервер узнаёт повтор того же платежа ([[HTTP Semantics]]).

## Filter Pipeline

**В каком порядке выполняются фильтры и где между ними model binding?**

Filter pipeline — цепочка фильтров внутри MVC. Она запускается, когда запрос дошёл до endpoint-а controller-а. Типов пять, по порядку:

1. **Authorization** — первыми. Прерывают pipeline, если запрос не авторизован. Исключение из них exception filters не ловят.
2. **Resource** — сразу после authorization. `OnResourceExecuting` идёт до model binding, `OnResourceExecuted` — после всего остального, включая результат. Пример: кэш, который на cache hit не пускает запрос дальше.
3. **Action** — после создания controller-а и model binding, прямо вокруг метода. Видят и меняют аргументы и результат.
4. **Exception** — ловят необработанные исключения в action-части pipeline.
5. **Result** — вокруг выполнения `IActionResult`. Для API это сериализация ответа.

Вложенность целиком: exception filters накрывают только action-часть, result-фильтры работают уже снаружи.

```mermaid
flowchart TD
    AU["Authorization filters"] --> R1["Resource filters: before"]
    R1 --> C
    subgraph EX["Зона exception filters"]
        C["Создание controller-а"] --> MB["Model binding"]
        MB --> AF1["Action filters: before"]
        AF1 --> ACT["Action"]
        ACT --> AF2["Action filters: after"]
    end
    AF2 --> RF1["Result filters: before"]
    RF1 --> RE["Выполнение IActionResult (сериализация)"]
    RE --> RF2["Result filters: after"]
    RF2 --> R2["Resource filters: after"]
```

`[Authorize]` при endpoint routing MVC в фильтр не превращает. Его проверяет `AuthorizationMiddleware` из `UseAuthorization()` по endpoint metadata. Фильтром работает только `AuthorizeFilter`, добавленный явно. Подробнее — [[Authorization]].

Автоматический 400 от `[ApiController]` — тоже action filter, `ModelStateInvalidFilter`. Он проверяет `ModelState` до вызова action. Детали — [[Model Binding and Validation]].

## Action Filters and Short-Circuit

**Как проверить заголовок `Idempotency-Key` для всех POST в платёжном controller-е, не копируя код в каждый action?**

Action filter. Интерфейсов два. Sync `IActionFilter`: `OnActionExecuting` до action и `OnActionExecuted` после. Async `IAsyncActionFilter`: один метод `OnActionExecutionAsync(context, next)`. Код до `await next()` выполняется до action, код после — после него.

Short-circuit: фильтр присваивает `context.Result` и не вызывает `next`. Тогда ни action, ни следующие action-фильтры не выполняются, а клиент получает этот результат.

`next()` запускает оставшиеся action-фильтры и action и возвращает `ActionExecutedContext`. В нём есть `Result` и `Exception`, и `Result` можно подменить.

Фильтр без заголовка отвечает 400 и не пускает запрос в action:

```csharp
public sealed class RequireIdempotencyKeyFilter : IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        // До action: controller создан, аргументы уже привязаны.
        if (!context.HttpContext.Request.Headers.TryGetValue("Idempotency-Key", out var key)
            || string.IsNullOrWhiteSpace(key))
        {
            context.Result = new BadRequestObjectResult("Idempotency-Key header is required");
            return; // next() не вызван — action не выполнится
        }

        ActionExecutedContext executed = await next(); // остальные action-фильтры и сам action
        // После action: executed.Result — то, что вернул Create.
    }
}
```

Такой фильтр удобно сделать атрибутом. Но атрибут на controller-е не получает зависимости через конструктор.

## Filter Scope, Order and DI

**Как зарегистрировать фильтр, которому нужен scoped `PaymentsDbContext`?**

Scope три: global (`MvcOptions.Filters`), атрибут на controller-е и атрибут на action. Внутри одного типа фильтров global оборачивает controller, а controller — action. Код «после» идёт в обратном порядке. `IOrderedFilter.Order` важнее scope: меньший `Order` раньше на входе и позже на выходе.

Атрибут — это метаданные. Его аргументы задаются там, где он стоит, поэтому DI в конструктор атрибута не работает. Зависимости дают три способа:

- `[ServiceFilter(typeof(X))]` берёт фильтр из DI. `X` нужно зарегистрировать, lifetime задаёт регистрация. Без регистрации `GetRequiredService` бросает `InvalidOperationException` при создании фильтра во время запроса, а не на старте.
- `[TypeFilter(typeof(X))]` регистрации не требует. Экземпляр создаёт `ObjectFactory`, параметры конструктора берутся из DI, можно передать дополнительные аргументы. По умолчанию экземпляр не переиспользуется (`IsReusable = false`).
- Global по типу, `options.Filters.Add<X>()`: новый экземпляр на каждый запрос, конструктор из DI.

Global экземпляром, `options.Filters.Add(new X())`, — один singleton на все запросы, и он не thread-safe. Scoped-зависимость внутри него становится captive dependency ([[Dependency Injection]]).

Все три способа в Payments API:

```csharp
builder.Services.AddScoped<IdempotencyFilter>(); // без регистрации ServiceFilter упадёт при запросе
builder.Services.AddControllers(options =>
{
    options.Filters.Add<AuditFilter>(); // global по типу: новый экземпляр на запрос
});

[ApiController]
[Route("payments")]
[ServiceFilter(typeof(IdempotencyFilter))] // из DI, lifetime — Scoped
public sealed class PaymentsController : ControllerBase
{
    [HttpPost]
    [TypeFilter(typeof(DailyPaymentLimitFilter), Arguments = new object[] { 5 })] // ctor (PaymentsDbContext db, int maxPerDay): db из DI, 5 из Arguments
    public IActionResult Create(CreatePaymentRequest request) => Accepted();
}
```

## Exception and Result Filters

**Почему exception filter не поймал исключение, которое упало при сериализации ответа?**

Exception filter накрывает только action-часть: создание controller-а, model binding, action-фильтры и сам action. Исключения из resource-фильтров, result-фильтров и выполнения результата до него не доходят. Сериализация ответа — это выполнение результата.

Исключение помечают обработанным так: `ExceptionHandled = true` или присвоить `context.Result`. Результат exception filter-а обычные result-фильтры пропускают. Action filter может обработать исключение (`executed.ExceptionHandled = true` или `Exception = null`), и тогда его `Result` выполняется через result-фильтры, как обычный ответ action.

Документация советует обрабатывать ошибки в middleware. Exception filter остаётся для случаев, когда обработка зависит от action. Пример: доменное `PaymentAlreadyCapturedException` → 409 только в `PaymentsController`. Глобальный обработчик и `ProblemDetails` — в [[Error Handling]].

Result filter оборачивает выполнение результата: добавить заголовок, обернуть ответ. Он работает, только если результат вернул action или action filter. Если pipeline прервал authorization или resource фильтр или результат дал exception filter, result-фильтры не выполняются. Для всех результатов есть `IAlwaysRunResultFilter`. В `OnResultExecuted` ответ, скорее всего, уже отправлен, и менять его поздно.

## Endpoint Filters

**Как сделать ту же проверку `Idempotency-Key` в minimal API, где MVC-фильтров нет?**

MVC-фильтры описаны для controller-ов и Razor Pages. У minimal API свой механизм — endpoint filters (.NET 7+).

Тип один: `IEndpointFilter.InvokeAsync(EndpointFilterInvocationContext, EndpointFilterDelegate next)`. Код до `await next(context)` выполняется до handler-а, после — после него. Вернуть результат без вызова `next` — это short-circuit.

Аргументы handler-а к этому моменту уже привязаны: `context.Arguments` в порядке объявления или `context.GetArgument<T>(index)`.

`AddEndpointFilter<T>()` вешают на один endpoint или на route group из `MapGroup`. Первый добавленный фильтр выполняется первым до handler-а и последним после. Фильтр внешней группы идёт раньше фильтра вложенной, в каком бы порядке их ни добавили.

Тот же фильтр можно повесить на controller-ы: `app.MapControllers().AddEndpointFilter<T>()` (документация .NET 10). Когда выбирать minimal API, а когда controller-ы, — в [[Minimal APIs vs Controllers]].

Фильтр на всю группу `/payments`:

```csharp
var payments = app.MapGroup("/payments")
    .AddEndpointFilter<IdempotencyEndpointFilter>(); // один раз для всех endpoint-ов группы

payments.MapPost("/", (CreatePaymentRequest request, PaymentService service) => service.CreateAsync(request));

public sealed class IdempotencyEndpointFilter : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        if (!context.HttpContext.Request.Headers.ContainsKey("Idempotency-Key"))
            return Results.BadRequest("Idempotency-Key header is required"); // handler не вызван

        return await next(context); // дальше — следующий фильтр или handler
    }
}
```

## Pitfalls & Trade-offs

1. **Exception filter вместо глобального обработчика ошибок.** Команда вешает global exception filter и считает ошибки закрытыми. Исключение в result-фильтре, в сериализации ответа или в middleware до MVC проходит мимо фильтра. Глобальную обработку делают в middleware ([[Error Handling]]), а exception filter оставляют для маппинга, специфичного для action.

2. **Sync и async интерфейс в одном классе.** Runtime сначала ищет async-интерфейс и вызывает только его. Sync-логика молча не выполняется:

   ```csharp
   // ❌ BAD: OnActionExecuting никогда не вызовется
   public sealed class PaymentAuditFilter : IActionFilter, IAsyncActionFilter
   {
       public void OnActionExecuting(ActionExecutingContext context) { /* аудит потерян */ }
       public void OnActionExecuted(ActionExecutedContext context) { }
       public Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next) => next();
   }
   ```

3. **`next` в цикле retry.** Фильтр ловит `DbUpdateConcurrencyException` и вызывает `await next()` повторно, чтобы перезапустить action. `next` вызывают один раз. После присвоения `context.Result` вызов `next` бросает `InvalidOperationException`, а на поведение повторного вызова полагаться нельзя. Retry ставят внутри сервиса, а не вокруг `next`.

4. **Бизнес-логика в фильтрах.** Выигрыш: проверка лимитов или idempotency написана один раз, а не в каждом action. Цена: поведение `Create` не видно из его кода. Unit-тест action фильтр не запускает, а порядок фильтров становится частью контракта.

5. **Замер времени запроса action-фильтром.** В замер не попадают model binding и сериализация ответа: они снаружи action filter-а. Minimal API endpoint-ы и запросы, для которых routing не выбрал action controller-а, до filter pipeline не доходят вовсе. Метрики запросов снимают в middleware.

## In Production

Idempotency-фильтр Payments API добавили глобально экземпляром. `PaymentsDbContext` фильтр получил один раз, при старте:

```csharp
// ❌ BAD: один экземпляр фильтра и один DbContext на все параллельные запросы
builder.Services.AddControllers(o =>
    o.Filters.Add(new IdempotencyFilter(new PaymentsDbContext(dbOptions))));

// ✅ GOOD: фильтр scoped, на каждый запрос свой DbContext
builder.Services.AddDbContext<PaymentsDbContext>(o => o.UseNpgsql(connectionString));
builder.Services.AddScoped<IdempotencyFilter>();
// на PaymentsController: [ServiceFilter(typeof(IdempotencyFilter))]

public sealed class IdempotencyFilter(PaymentsDbContext db) : IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        // заголовок уже проверил RequireIdempotencyKeyFilter
        string key = context.HttpContext.Request.Headers["Idempotency-Key"].ToString();
        if (await db.IdempotencyKeys.AnyAsync(k => k.Key == key))
        {
            context.Result = new ConflictResult(); // этот платёж уже принят
            return;
        }

        // гонку двух одновременных повторов ловит уникальный индекс на Key: DbUpdateException → 409
        db.IdempotencyKeys.Add(new IdempotencyKey { Key = key });
        await db.SaveChangesAsync();
        await next();
    }
}
```

Симптом: локально и на одиночных запросах всё работает. Под нагрузкой два запроса одновременно идут в один `DbContext`, и EF Core бросает `InvalidOperationException`: «A second operation was started on this context instance before a previous operation completed». EF Core не поддерживает параллельные операции на одном context.

## Questions

> [!qard]- Чем action filter отличается от middleware? Когда что выбрать?
> Middleware работает для каждого запроса и видит только `HttpContext`. Action filter работает внутри выбранного MVC endpoint-а и видит action, привязанные аргументы, `ModelState` и `IActionResult`.
> Сквозную задачу без MVC (CORS, compression, метрики) кладут в middleware. Задачу, которой нужны аргументы или результат action, — в фильтр.
> Цена фильтра: он не сработает для minimal API и запросов, не дошедших до controller-а.

> [!qard]- Какие типы фильтров есть в MVC и в каком порядке они выполняются?
> Authorization → Resource (before) → создание controller-а, model binding → Action filters → метод action → Result filters → Resource (after).
> Exception filters накрывают только action-часть: от создания controller-а до action-фильтров.
> Resource filter оборачивает почти всё, включая выполнение результата, поэтому подходит для кэша.

> [!qard]- Как внедрить scoped-зависимость в фильтр? `ServiceFilter` vs `TypeFilter`.
> В конструктор атрибута DI не работает: аргументы атрибута задаются в месте применения.
> `ServiceFilter` берёт фильтр из DI, тип нужно зарегистрировать, lifetime задаёт регистрация. Без регистрации — `InvalidOperationException` при запросе к action, а не на старте.
> `TypeFilter` создаёт фильтр через `ObjectFactory` без регистрации и принимает дополнительные аргументы. Нельзя: `Filters.Add(new X(...))` со scoped-зависимостью — это singleton.

> [!qard]- Как прервать выполнение action из фильтра? Что тогда с result-фильтрами?
> В action filter присвоить `context.Result` и не вызывать `next`: action и следующие action-фильтры не выполнятся.
> Result-фильтры при этом работают: результат вернул action filter.
> Если прервал authorization или resource фильтр или результат дал exception filter, обычные result-фильтры пропускаются. Для них есть `IAlwaysRunResultFilter`.

> [!qard]- Как сделать аналог action filter в minimal API?
> `IEndpointFilter` (.NET 7+): `InvokeAsync(context, next)`, код до и после `await next(context)`.
> Аргументы handler-а читают через `context.GetArgument<T>(index)`. Short-circuit — вернуть результат без `next`.
> Вешают через `AddEndpointFilter<T>()` на endpoint или на `MapGroup`. Первый добавленный выполняется первым до handler-а и последним после.

## Related

- [[AspNetWebApi/index|ASP.NET Web API]] — обзор темы.
- [[Middleware Pipeline]] — порядок middleware и short-circuit.
- [[Routing]] — как выбирается endpoint до filter pipeline.
- [[Minimal APIs vs Controllers]] — когда minimal API, когда controller-ы.
- [[Model Binding and Validation]] — `[ApiController]` и автоматический 400.
- [[Error Handling]] — `UseExceptionHandler`, `IExceptionHandler`, `ProblemDetails`.
- [[Authorization]] — `[Authorize]`, policies.
- [[Dependency Injection]] — lifetimes и captive dependency.
- [[HTTP Semantics]] — idempotency keys.

## References

- [Filters in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/mvc/controllers/filters). Типы фильтров, порядок, scope, `ServiceFilter` / `TypeFilter`, exception и result filters.
- [Filters in Minimal API apps](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/min-api-filters). `IEndpointFilter`, порядок, фильтры на controller-ах.
- [Route handlers in Minimal API apps](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/route-handlers). Фильтры на route groups.
- [Create web APIs with ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/web-api/). `[ApiController]` и `ModelStateInvalidFilter`.
- [EndpointFilterExtensions.AddEndpointFilter](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.endpointfilterextensions.addendpointfilter).
- [AuthorizationAppBuilderExtensions.UseAuthorization](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.builder.authorizationappbuilderextensions.useauthorization).
- [dotnet/aspnetcore: ResourceInvoker.cs](https://github.com/dotnet/aspnetcore/blob/main/src/Mvc/Mvc.Core/src/Infrastructure/ResourceInvoker.cs), [ControllerActionInvoker.cs](https://github.com/dotnet/aspnetcore/blob/main/src/Mvc/Mvc.Core/src/Infrastructure/ControllerActionInvoker.cs) и [AuthorizeFilter.cs](https://github.com/dotnet/aspnetcore/blob/main/src/Mvc/Mvc.Core/src/Authorization/AuthorizeFilter.cs). Вложенность exception filters, `next()` после `context.Result`, `[Authorize]` при endpoint routing.
- [Asynchronous programming (EF Core)](https://learn.microsoft.com/en-us/ef/core/miscellaneous/async). Нет параллельных операций на одном context.
