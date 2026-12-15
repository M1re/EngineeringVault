---
publish: true
title: Minimal APIs vs Controllers
created: 2026-07-09
modified: 2026-12-15T15:02:27.881Z
published: 2026-12-15T15:02:27.881Z
tags:
  - aspnet-core
  - minimal-api
  - api-design
summary: "Две модели HTTP API в ASP.NET Core поверх одного endpoint routing: чем minimal API отличается от контроллеров, TypedResults, route groups, endpoint filters, Native AOT и как выбрать."
status: done
order: 3
prereqs:
  - "[[Middleware Pipeline]]"
  - "[[Routing]]"
---

> [!summary]
> Controllers и minimal API — две модели поверх одного endpoint routing: общий middleware pipeline, DI и auth. Разница в том, что стоит между выбранным endpoint-ом и вашим кодом: MVC с filters и `ModelState` или делегат, собранный под конкретный handler.
> Для новых проектов Microsoft рекомендует minimal API; от выбора зависят валидация, filters и Native AOT.

## Two Programming Models

**`POST /api/orders` можно написать контроллером, а можно одной строкой `app.MapPost`. Чем они отличаются внутри?**

Оба варианта — endpoint-ы одного routing. `MapGet` и `MapPost` подключают к routing делегаты, `MapControllers` — контроллеры. До endpoint-а запрос идёт через тот же middleware pipeline: authentication, authorization, CORS. DI тоже общий.

Разница начинается после того, как routing выбрал endpoint:

- **Controller.** Регистрация — `AddControllers()` и `MapControllers()`. MVC создаёт экземпляр контроллера на каждый запрос, складывает результат binding-а в `ModelState` и запускает MVC filter pipeline вокруг action и result.
- **Minimal API.** Handler — lambda, local function или метод. Без Native AOT фреймворк компилирует handler в `RequestDelegate` в памяти при старте приложения; с Native AOT это делает Request Delegate Generator при сборке. Экземпляра контроллера, `ModelState` и MVC filters здесь нет.

Обе модели живут в одном приложении. Microsoft Learn даже показывает, как повесить один endpoint filter и на handler-ы, и на actions контроллеров.

Один и тот же `GET /api/orders/{id}` в двух моделях:

```csharp
// Controller: класс, атрибуты, базовый класс
[ApiController]
[Route("api/orders")]
public sealed class OrdersController(OrderService orders) : ControllerBase
{
    [HttpGet("{id:guid}")]
    public async Task<ActionResult<Order>> Get(Guid id, CancellationToken ct)
    {
        var order = await orders.FindAsync(id, ct);
        if (order is null) return NotFound();
        return order;
    }
}

// Minimal API: тот же endpoint одной регистрацией
app.MapGet("/api/orders/{id:guid}", async (Guid id, OrderService orders, CancellationToken ct) =>
    await orders.FindAsync(id, ct) is { } order ? Results.Ok(order) : Results.NotFound());
```

Где расходятся пути запроса:

```mermaid
flowchart LR
    R[Request] --> M[Middleware: auth, CORS] --> E{Endpoint}
    E -->|MVC| F[MVC filters] --> A[Controller action]
    E -->|Minimal API| EF[Endpoint filters] --> H[Handler]
```

## Handler Parameters and Results

**Откуда minimal API знает, что `id` пришёл из route, а `CreateOrderRequest` — из body? И что вернуть, чтобы и тест, и OpenAPI видели 404?**

Атрибутов на параметрах обычно нет: фреймворк выводит источник по типу и имени. Проверки идут строго по порядку:

1. Явный атрибут: `[FromRoute]`, `[FromQuery]`, `[FromHeader]`, `[FromBody]`, `[FromServices]`, `[AsParameters]` и другие.
2. Специальные типы: `HttpContext`, `CancellationToken`, `ClaimsPrincipal` и другие.
3. Тип со static `BindAsync`.
4. `string` или тип со static `TryParse`: из route, если имя есть в template, иначе из query string.
5. Сервис из DI, `[FromServices]` не нужен.
6. Всё остальное — JSON body. Body-параметр может быть только один, а `GET`, `HEAD`, `OPTIONS` и `DELETE` неявно из body не читают.

`[AsParameters]` (.NET 7+) собирает простые параметры в один тип. Подробно — в [[Model Binding|Model Binding and Validation]].

`Results.Ok(order)` возвращает `IResult`. Тесту приходится приводить его к конкретному типу, а OpenAPI не узнает тип ответа без `.Produces<T>()`.

`TypedResults.Ok(order)` возвращает `Ok<Order>` (.NET 7+). Если веток несколько, handler объявляет union `Results<Ok<Order>, NotFound>`. Компилятор не даст вернуть тип, которого нет в списке, а OpenAPI берёт metadata прямо из сигнатуры. В union помещается до шести типов.

У контроллеров тот же контракт пишут через `ActionResult<Order>` и `[ProducesResponseType]`.

Тип возврата — это контракт, и его видно в первой строке handler-а:

```csharp
// ❌ BAD: IResult. Тест делает cast, OpenAPI не знает ни Order, ни 404
app.MapGet("/api/orders/{id:guid}", async (Guid id, OrderService orders, CancellationToken ct) =>
{
    var order = await orders.FindAsync(id, ct);
    if (order is null) return Results.NotFound();
    return Results.Ok(order);
});

// ✅ GOOD: оба ответа в сигнатуре; вернуть что-то третье не скомпилируется
app.MapGet("/api/orders/{id:guid}",
    async Task<Results<Ok<Order>, NotFound>> (Guid id, OrderService orders, CancellationToken ct) =>
{
    var order = await orders.FindAsync(id, ct);
    if (order is null) return TypedResults.NotFound();
    return TypedResults.Ok(order);
});
```

## Route Groups

**Как не повторять `/api/orders` и `RequireAuthorization()` на каждом из двадцати endpoint-ов?**

`app.MapGroup("/api/orders")` (.NET 7+) возвращает `RouteGroupBuilder`: общий префикс плюс conventions на всю группу. `RequireAuthorization`, `WithTags`, `AddEndpointFilter` на группе работают так, будто их вызвали на каждом endpoint-е. Группы вкладываются друг в друга, и filter внешней группы выполняется раньше filter-а внутренней.

Endpoint-ы не обязаны жить в `Program.cs`: одна feature — один static class с extension-методом на `RouteGroupBuilder`.

У контроллеров то же самое дают `[Route("api/orders")]` и `[Authorize]` на классе. Templates и precedence — в [[Routing]].

Conventions задаются один раз, на строке с `MapGroup`:

```csharp
public static class OrderEndpoints
{
    public static RouteGroupBuilder MapOrderEndpoints(this RouteGroupBuilder group)
    {
        group.MapGet("/{id:guid}", GetOrder);
        group.MapPost("/", CreateOrder);
        return group;
    }

    static async Task<Results<Ok<Order>, NotFound>> GetOrder(Guid id, OrderService orders, CancellationToken ct) =>
        await orders.FindAsync(id, ct) is { } order ? TypedResults.Ok(order) : TypedResults.NotFound();

    static async Task<Created<Order>> CreateOrder(CreateOrderRequest request, OrderService orders, CancellationToken ct)
    {
        var order = await orders.CreateAsync(request, ct);
        return TypedResults.Created($"/api/orders/{order.Id}", order);
    }
}

// Program.cs: префикс, auth и тег для обоих endpoint-ов
app.MapGroup("/api/orders")
    .MapOrderEndpoints()
    .RequireAuthorization()
    .WithTags("Orders");
```

## Endpoint Filters vs MVC Filters

**В minimal API нет `ActionFilterAttribute`. Куда тогда положить валидацию или логирование «вокруг» handler-а?**

`ActionFilterAttribute` — тип MVC, он работает внутри MVC filter pipeline. Видов MVC filters несколько. Authorization filters выполняются первыми, resource — после них. Action filters оборачивают action, result filters — результат. Exception filters ловят необработанные исключения из action и result. Подробно — в [[Filters]].

У minimal API один вид — endpoint filter (.NET 7+): delegate или класс с `IEndpointFilter`. Он выполняется перед handler-ом, после binding-а. Если проверка параметра не прошла, filter всё равно запускается, но аргументы могут быть связаны лишь частично. Filter читает их типизированно через `context.GetArgument<T>(index)`. Дальше он либо вызывает `next`, либо сам возвращает результат, и handler не запускается.

Несколько filters вкладываются друг в друга: код до `next` идёт в порядке регистрации, код после `next` — в обратном.

От middleware endpoint filter отличается охватом. Middleware видит каждый запрос и только `HttpContext`. Endpoint filter висит на одном endpoint-е или группе и видит аргументы handler-а.

Filter отклоняет заказ с `Quantity <= 0` до вызова handler-а:

```csharp
public sealed class PositiveQuantityFilter : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        // аргумент 0 handler-а уже связан из JSON body
        var request = context.GetArgument<CreateOrderRequest?>(0);
        if (request is { Quantity: <= 0 })
        {
            // short-circuit: 400, handler не вызывается
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                [nameof(CreateOrderRequest.Quantity)] = ["Quantity must be positive."]
            });
        }
        return await next(context);
    }
}

// только на POST: у GET аргумент 0 — Guid, а не CreateOrderRequest
group.MapPost("/", CreateOrder).AddEndpointFilter<PositiveQuantityFilter>();
```

## Native AOT and Performance

**Почему для Native AOT ASP.NET Core поддерживает minimal API, а контроллеры — нет?**

Native AOT компилирует приложение в нативный код при publish. Trimming вырезает неиспользуемый код, поэтому unbounded reflection в runtime недоступна. Взамен приложение занимает меньше места на диске, может быстрее стартовать и потреблять меньше памяти.

В таблице совместимости Learn у minimal API стоит partial support, у MVC — not supported. Причину Learn не раскрывает: шаблон `webapiaot` использует только minimal API, «as MVC isn't yet compatible with Native AOT».

Minimal API проходит, потому что handler-ы компилирует Request Delegate Generator. Это source generator: код binding-а он пишет при сборке, а не в runtime. Он включается сам при publish с Native AOT или при включённом trimming. Шаблон создаёт приложение через `WebApplication.CreateSlimBuilder()`, где включён только минимум features.

Каждый тип из body и из ответов должен быть описан в `JsonSerializerContext`: reflection-based System.Text.Json в Native AOT не работает. Детали — в [[JSON Serialization]].

Про скорость Learn пишет только «reduced overhead compared to controllers», без цифр. Рядом с запросом в БД такая разница редко заметна, поэтому модель по скорости не выбирают.

AOT-приложению нужна JSON metadata, сгенерированная при компиляции:

```csharp
var builder = WebApplication.CreateSlimBuilder(args);
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.TypeInfoResolverChain.Insert(0, AppJsonContext.Default));

var app = builder.Build();
app.MapGroup("/api/orders").MapOrderEndpoints();
app.Run();

// source generator создаёт metadata для этих типов при сборке
[JsonSerializable(typeof(Order))]
[JsonSerializable(typeof(CreateOrderRequest))]
internal partial class AppJsonContext : JsonSerializerContext { }
```

## Choosing

**Новый сервис — minimal API или контроллеры? А если в проекте уже сто контроллеров?**

Microsoft пишет прямо: «For new projects, we recommend using Minimal APIs». Контроллеры Learn оставляет для больших приложений со сложной логикой, для команд, привыкших к MVC, и для фич, которые есть только в MVC.

| Критерий | Minimal API | Controllers |
|---|---|---|
| Структура | группы и extension-методы, конвенцию задаёт команда | класс на ресурс, атрибуты routing |
| Filters | endpoint filters (`IEndpointFilter`) | authorization, resource, action, exception, result и endpoint filters |
| Валидация | `AddValidation()` (.NET 10+) | `[ApiController]` отдаёт 400 автоматически |
| Свой binding | static `TryParse` / `BindAsync` | `IModelBinder`, `IModelBinderProvider` |
| Расширение MVC | нет | application parts, application model, OData |
| Native AOT | partial support | not supported |
| OpenAPI metadata | `TypedResults`, `Results<…>` | `ActionResult<T>` + `[ProducesResponseType]` |
| Команда | надо договориться о структуре | привычно командам с опытом MVC |

Код на контроллерах не переписывают ради моды. Миграция стоит времени и теряет неявное поведение `[ApiController]`. Новые features можно писать minimal endpoint-ами в том же приложении.

## Pitfalls & Trade-offs

1. **Валидация пропадает после миграции.**
   `CreateOrderRequest` с `[Range(1, 100)]` под `[ApiController]` сам отдавал 400.
   В minimal API до .NET 10 встроенной валидации нет, и заказ с `Quantity = 0` доходит до `OrderService`.
   Фикс: `AddValidation()` (.NET 10+) или validation filter на группе. Полный случай — в In Production.

2. **MVC filter нельзя просто перенести.**
   Статья про MVC filters покрывает controllers и Razor Pages, minimal API в неё не входит.
   `AuditActionFilter : ActionFilterAttribute` при переезде переписывают в `IEndpointFilter`.
   Если аудит нужен и там, и там, `AddEndpointFilter` вызывают на builder-е от `MapControllers()`.

3. **Забытая регистрация превращает сервис в body.**
   `app.MapPost("/api/orders/{id:guid}/cancel", (Guid id, PaymentService payments) => ...)`, а `AddScoped<PaymentService>()` забыли.
   Фреймворк не находит тип в DI и молча делает `payments` JSON body-параметром: endpoint строится, а каждый cancel без JSON body получает 400. Контроллеры с `[ApiController]` выводят источник так же.
   На `GET` тот же handler бросил бы `InvalidOperationException` при построении endpoint-а, и сообщение подсказало бы регистрацию или `[FromServices]`.
   Фикс: зарегистрировать сервис; `[FromServices]` делает источник явным.

4. **`Program.cs` на шестьдесят lambda.**
   Без конвенции стартовый файл растёт до тысячи строк, и каждый PR конфликтует в нём.
   Minimal API даёт меньше церемоний и свободу в структуре. Платите тем, что конвенцию надо придумать и держать на code review.

5. **Native AOT — выигрыш с ценой.**
   Выигрываете старт и память, что важно для serverless и scale-to-zero.
   Платите отказом от MVC и библиотек на reflection, пока их не обновят.
   AOT warnings не игнорируют: несовместимые features бросают исключения в runtime.

## In Production

Orders API переехал с контроллеров на minimal API (.NET 8). DTO не меняли:

```csharp
public sealed class CreateOrderRequest
{
    public Guid ProductId { get; init; }

    [Range(1, 100)]
    public int Quantity { get; init; }
}
```

После релиза заказы с `Quantity = 0` начали доходить до БД. Check constraint в таблице бросал исключение, клиент получал 500 вместо 400, а error rate на `POST /api/orders` вырос. С контроллерами `[Range]` проверял `[ApiController]`: его `ModelStateInvalidFilter` отдавал 400 с `ValidationProblemDetails`. Minimal API на .NET 8 этот атрибут просто не читает.

```csharp
// ❌ BAD: .NET 8, расчёт на [Range] — никто его не проверяет
var orders = app.MapGroup("/api/orders").RequireAuthorization();
orders.MapPost("/", async (CreateOrderRequest request, OrderService service, CancellationToken ct) =>
{
    var order = await service.CreateAsync(request, ct);
    return TypedResults.Created($"/api/orders/{order.Id}", order);
});

// ✅ GOOD (.NET 10): встроенная валидация, 400 с ошибками до handler-а
builder.Services.AddValidation();
// MapPost не меняется: тип CreateOrderRequest генератор находит по сигнатуре handler-а
```

`AddValidation()` проверяет data annotations через endpoint filter на каждом endpoint-е. Generator видит только handler-ы в сборке, где вызван `AddValidation()`. Если endpoint-ы замаплены в другой сборке, metadata нет: валидация молча не идёт, без исключения и без записи в логе. До .NET 11 nullable value-type параметры handler-а не валидируются. На .NET 8 и 9 встроенной валидации нет, поэтому на `POST` вешают свой filter вроде `PositiveQuantityFilter`.

Вывод: `[ApiController]` делал работу неявно. В чек-листе миграции стоят все его поведения: автоматический 400, `ProblemDetails` для ошибок, требование attribute routing, вывод multipart/form-data.

## Questions

> [!qard]- Minimal API или контроллеры для нового сервиса? Что бы вы выбрали и почему?
> Minimal API: Microsoft рекомендует их для новых проектов, они дают меньше церемоний и поддерживают Native AOT.
> Контроллеры выбирают, когда нужны `IModelBinder`, application model или OData, или когда команда живёт в MVC.
> Существующие контроллеры не переписывают; новые features можно добавлять minimal endpoint-ами рядом.

> [!qard]- Что дают `TypedResults` и `Results<Ok<Order>, NotFound>` по сравнению с `Results.Ok`?
> `Results.Ok` прячет тип за `IResult`, `TypedResults.Ok` возвращает конкретный `Ok<Order>`.
> Union в сигнатуре — проверяемый компилятором контракт: лишний тип ответа не скомпилируется.
> Плюс тест проверяет тип без cast, а OpenAPI получает коды и схемы без `.Produces<T>()`. Предел — шесть вариантов.

> [!qard]- Чем endpoint filter отличается от MVC action filter и от middleware?
> MVC action filter живёт в MVC pipeline контроллеров; endpoint filter — механизм minimal API, его можно повесить и на actions.
> Endpoint filter запускается после binding-а, читает аргументы через `GetArgument<T>` и может вернуть ответ без handler-а.
> Middleware работает для всех запросов и знает только `HttpContext`, поэтому общие вещи — туда, проверки конкретного endpoint-а — в filter.

> [!qard]- Почему контроллеры не поддерживают Native AOT, а minimal API поддерживают?
> Learn говорит лишь, что MVC «isn't yet compatible»; общая причина проблем с AOT — trimming и запрет на unbounded reflection.
> Для minimal API Request Delegate Generator пишет код binding-а при сборке, поэтому runtime-генерация не нужна.
> Поддержка частичная: JSON-типы должны быть в `JsonSerializerContext`, а AOT warnings надо чинить.

> [!qard]- Как организовать полсотни endpoints в minimal API, чтобы `Program.cs` не стал свалкой?
> По feature: static class с `MapOrderEndpoints(this RouteGroupBuilder)` на каждый ресурс.
> `Program.cs` только вызывает `MapGroup(...)` и вешает на группу auth, теги и filters.
> Группы вкладываются, так что общие правила для `/api` задаются один раз; конвенцию закрепляют на code review.

> [!qard]- Minimal API быстрее контроллеров? Насколько это важно в реальном сервисе?
> Да, у них меньше оверхеда, но Microsoft не даёт цифр.
> В типичном API время уходит на БД и сеть, так что выигрыш на запрос теряется.
> Реальная разница — в старте и памяти, если сервис уходит в Native AOT.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Middleware Pipeline]]
- [[Routing]]
- [[Model Binding|Model Binding and Validation]]
- [[Filters]]
- [[Error Handling]]
- [[JSON Serialization]]
- [[OpenAPI]]
- [[Dependency Injection]]
- [[Source Generators]]
- [[CLR and JIT]]
- [[Reflection]]

## References

- [APIs overview](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/apis?view=aspnetcore-10.0) — Microsoft Learn
- [Routing in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/routing?view=aspnetcore-10.0) — Microsoft Learn
- [Create web APIs with ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/web-api/?view=aspnetcore-10.0) — Microsoft Learn
- [Parameter binding in Minimal API apps](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/parameter-binding?view=aspnetcore-10.0) — Microsoft Learn
- [Create responses in Minimal API apps](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/responses?view=aspnetcore-10.0) — Microsoft Learn
- [Route handlers in Minimal API apps](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/route-handlers?view=aspnetcore-10.0) — Microsoft Learn
- [Filters in Minimal API apps](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/min-api-filters?view=aspnetcore-10.0) — Microsoft Learn
- [Filters in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/mvc/controllers/filters?view=aspnetcore-10.0) — Microsoft Learn
- [ASP.NET Core support for Native AOT](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/native-aot?view=aspnetcore-10.0) — Microsoft Learn
- [Request Delegate Generator](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/aot/request-delegate-generator/rdg?view=aspnetcore-10.0) — Microsoft Learn
- [Validation in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/validation?view=aspnetcore-10.0) — Microsoft Learn
- [What's new in ASP.NET Core 7.0](https://learn.microsoft.com/en-us/aspnet/core/release-notes/aspnetcore-7.0?view=aspnetcore-7.0) — Microsoft Learn
- [What's new in ASP.NET Core 10.0](https://learn.microsoft.com/en-us/aspnet/core/release-notes/aspnetcore-10.0?view=aspnetcore-10.0) — Microsoft Learn
- [RequestDelegateFactory.cs](https://github.com/dotnet/aspnetcore/blob/main/src/Http/Http.Extensions/src/RequestDelegateFactory.cs) — dotnet/aspnetcore source
