---
publish: true
title: Routing
created: 2026-12-10
modified: 2026-12-15T14:57:04.610Z
published: 2026-12-15T14:57:04.610Z
tags:
  - aspnet-core
  - routing
  - api-design
summary: "Как ASP.NET Core выбирает endpoint по пути и HTTP-методу: UseRouting, templates и constraints, precedence, route groups и генерация ссылок."
status: done
order: 2
prereqs:
  - "[[Middleware Pipeline]]"
---

> [!summary]
> Routing сопоставляет путь и HTTP-метод запроса с endpoint — делегатом с metadata. Выбор происходит в начале pipeline, выполнение в конце, поэтому auth и CORS уже знают, куда идёт запрос.
> От порядка middleware и специфичности template зависит, получит клиент 200, 404, 405 или 500.

## Endpoint Routing

**Как ASP.NET Core решает, какой код обработает `GET /api/orders/42`?**

Он ищет endpoint. Endpoint — это `RequestDelegate`, который обработает запрос, плюс metadata: HTTP-методы, `[Authorize]`, CORS policy, имя. Endpoint с маршрутом — это `RouteEndpoint`: у него есть ещё route pattern и `Order`. Endpoint-ы регистрируют `MapGet`, `MapPost`, `MapControllers`.

Работа идёт в два этапа:

1. `UseRouting` смотрит на все endpoint-ы, выбирает лучший для запроса и кладёт его в `HttpContext` через `SetEndpoint`.
2. Endpoint middleware в конце pipeline вызывает делегат выбранного endpoint-а, дальше запрос не идёт.

Если ничего не совпало, endpoint остаётся `null`, запрос проходит pipeline до конца, и клиент получает 404.

Middleware между этапами видят выбранный endpoint. `UseAuthorization` читает `[Authorize]` из metadata и отказывает до того, как запустится код контроллера; `UseCors` так же берёт policy endpoint-а. Полный порядок middleware — в [[Middleware Pipeline]].

`WebApplication` (.NET 6+) сам добавляет `UseRouting` почти в начало pipeline (после developer exception page), если вы его не вызвали и есть хотя бы один endpoint, а `UseEndpoints` — в конец. Ваши middleware встают между ними. Явный `UseRouting` нужен, только если какой-то middleware должен работать до matching.

`app.Map("/admin", branch)` — не endpoint, а ветка pipeline по префиксу пути: совпавший префикс переезжает из `Path` в `PathBase`.

Middleware после `UseRouting` уже знает, какой endpoint выполнится:

```csharp
app.UseRouting();

app.Use(async (context, next) =>
{
    // endpoint уже выбран UseRouting, но ещё не выполнен
    var endpoint = context.GetEndpoint();
    var needsAuth = endpoint?.Metadata.GetMetadata<IAuthorizeData>() is not null;
    app.Logger.LogInformation("{Endpoint}, auth: {NeedsAuth}", endpoint?.DisplayName, needsAuth);
    await next(context);
});

app.MapGet("/api/orders/{id:int}", (int id) => TypedResults.Ok(id)).RequireAuthorization();
```

Путь запроса через оба этапа:

```mermaid
sequenceDiagram
    participant C as Client
    participant R as UseRouting
    participant Au as UseAuthentication
    participant Az as UseAuthorization
    participant E as Endpoint
    C->>R: GET /api/orders/42
    R->>R: match, SetEndpoint
    R->>Au: next
    Au->>Az: next (User заполнен)
    Az->>Az: читает [Authorize] из metadata
    Az->>E: next
    E-->>C: 200 OK
```

## Route Templates and Constraints

**`/api/orders/{id:int}` получил `/api/orders/abc`. Что вернётся клиенту?**

Template состоит из literal-сегментов и параметров в фигурных скобках. Параметр бывает optional `{status?}`, с default `{page=1}` или catch-all `{*path}`, который забирает остаток пути. `{**path}` матчит то же самое, но при генерации ссылки не превращает `/` в `%2F`.

Constraint `{id:int}` — условие на значение сегмента. `abc` не проходит `int`, значит маршрут просто не совпал: routing берёт другой endpoint, а если его нет — 404.

```csharp
app.MapGet("/api/orders/{id:int}", (int id) => TypedResults.Ok(id));
app.MapGet("/api/orders/{orderNumber:regex(^ORD-\\d{{6}}$)}", (string orderNumber) => TypedResults.Ok(orderNumber));
// GET /api/orders/abc → ни один constraint не прошёл → 404, а не 400
```

Документация прямо говорит: constraints различают похожие маршруты, а не валидируют ввод. Невалидный ввод должен давать 400 с понятной ошибкой. Это работа [[Model Binding]].

В template фигурные и квадратные скобки regex удваиваются: `\d{{6}}`. Constraints, которые конвертируют значение в CLR-тип (`datetime`, `decimal`), всегда используют invariant culture. Свой constraint пишут через `IRouteConstraint`.

Встроенные constraints, примеры из документации:

| Constraint | Пример | Совпадает с |
|---|---|---|
| `int` | `{id:int}` | `42`, `-42` |
| `guid` | `{id:guid}` | GUID |
| `bool` | `{active:bool}` | `true`, `FALSE` (регистр не важен) |
| `min(n)` | `{age:min(18)}` | `19` |
| `length(min,max)` | `{sku:length(8,16)}` | строка от 8 до 16 символов |
| `alpha` | `{name:alpha}` | буквы `a`–`z`, регистр не важен |
| `regex(expr)` | `{code:regex(^ORD-\\d{{6}}$)}` | значение под regex |
| `required` | `{name:required}` | требует явное значение при генерации URL |

## Route Precedence

**Есть `/api/orders/{id}` и `/api/orders/pending`. Какой сработает для `pending`, и важен ли порядок регистрации?**

Сработает `pending`. Порядок `Map*` не важен: routing рассматривает всех кандидатов сразу. Исключение — `MapControllerRoute` и `MapAreaRoute`: они раздают `Order` по порядку вызова.

Кандидаты сортируются сначала по `Order`, потом по precedence template: более специфичный template выигрывает. Правила специфичности:

| Сравнение | Специфичнее |
|---|---|
| число сегментов | template с бо́льшим числом сегментов |
| literal vs параметр | literal (`pending`) |
| параметр с constraint vs без | `{id:int}` |
| complex segment (`{a}-{b}`) | так же, как параметр с constraint |
| catch-all (`{*path}`) | наименее специфичен |

```csharp
app.MapGet("/api/orders/{id}", (string id) => TypedResults.Ok(id));
app.MapGet("/api/orders/pending", () => TypedResults.Ok("pending"));
// GET /api/orders/pending → второй endpoint: literal важнее параметра, порядок Map* не важен
```

Если два кандидата одинаково специфичны, `EndpointSelector` бросает `AmbiguousMatchException`. Это происходит при matching запроса, а не при старте: приложение поднимается, а запрос падает с 500. Лечится уточнением template или constraint.

```csharp
// ❌ BAD: одинаковая специфичность
app.MapGet("/api/orders/{id}", (string id) => TypedResults.Ok(id));
app.MapGet("/api/orders/{number}", (string number) => TypedResults.Ok(number));
// GET /api/orders/42 → AmbiguousMatchException на этом запросе → 500
```

HTTP-метод тоже участвует в выборе. Если путь совпал, а метода нет (`PUT` на `/api/orders/42`, где есть только `GET` и `DELETE`), клиент получает 405 Method Not Allowed с заголовком `Allow`, а не 404.

`MapFallback` и `MapFallbackToFile` регистрируют `{*path:nonfile}` с `Order = int.MaxValue`, то есть с самым низким приоритетом. Они срабатывают, только если не совпал ни один другой endpoint и путь не похож на файл.

## Attribute Routing in Controllers

**Чем attribute routing отличается от conventional, и что нужно Web API?**

Conventional routing — один template на всё приложение, например `{controller=Home}/{action=Index}/{id?}` через `MapControllerRoute`. Он типичен для MVC с views.

Attribute routing ставит template прямо на контроллер и action; это вариант для REST API. Template action-а дописывается к template контроллера. Token `[controller]` заменяется именем контроллера без суффикса `Controller`.

```csharp
[ApiController]
[Route("api/[controller]")]
public class OrdersController : ControllerBase
{
    [HttpGet("{id:int}", Name = "GetOrder")] // итог: GET api/Orders/{id:int}
    public ActionResult<OrderDto> GetOrder(int id) => Ok(new OrderDto(id, "Pending"));

    [HttpGet("pending")] // итог: GET api/Orders/pending
    public ActionResult<IEnumerable<OrderDto>> GetPending() => Ok(Array.Empty<OrderDto>());
}

public record OrderDto(int Id, string Status);
```

Action бывает либо conventional, либо attribute, но не оба сразу. Любой route-атрибут на контроллере делает attribute-routed все его actions. `[ApiController]` делает attribute routing обязательным: через conventional-маршруты его actions недоступны.

Template action-а, который начинается с `/` или `~/`, не склеивается с template контроллера. Controllers и minimal API попадают в один набор endpoint-ов и подчиняются одним правилам precedence.

## Route Groups

**Как не повторять `/api/v1/orders` и `RequireAuthorization()` на каждом endpoint?**

`MapGroup` (.NET 7+) возвращает `RouteGroupBuilder`, и prefix группы добавляется ко всем template внутри. Conventions на группе — `RequireAuthorization`, `WithTags`, endpoint filters — работают так, будто их повесили на каждый endpoint. Группы вкладываются, а в prefix можно ставить параметры и constraints.

```csharp
var orders = app.MapGroup("/api/v1/orders").RequireAuthorization();
orders.MapGet("/{id:int}", (int id) => TypedResults.Ok(id));        // итог: GET /api/v1/orders/{id:int}, требует auth
orders.MapDelete("/{id:int}", (int id) => TypedResults.NoContent()); // итог: DELETE /api/v1/orders/{id:int}, требует auth
```

Группа — не endpoint и не ветка pipeline: в итоге получаются обычные endpoint-ы с полным template. Как раскладывать группы по файлам — в [[Minimal APIs]].

## Link Generation

**`POST /api/orders` вернул 201. Как собрать `Location` без захардкоженного URL?**

Routing работает в обе стороны: по template endpoint-а и значениям (`id = 42`) он собирает URL. Для этого endpoint-у дают имя: `.WithName("GetOrder")` в minimal API или `Name = "GetOrder"` в `[HttpGet]`.

`TypedResults.CreatedAtRoute(value, routeName, routeValues)` отдаёт 201 и собирает `Location` по имени endpoint-а:

```csharp
app.MapGet("/api/orders/{id:int}", (int id) => TypedResults.Ok(new OrderDto(id, "Pending")))
   .WithName("GetOrder");

app.MapPost("/api/orders", (CreateOrderRequest request) =>
{
    var order = new OrderDto(42, "Pending"); // в реальном коде id выдаёт база
    // Location: https://<host>/api/orders/42 — абсолютный URI, собран из template endpoint-а "GetOrder"
    return TypedResults.CreatedAtRoute(order, "GetOrder", new { id = order.Id });
});

public record CreateOrderRequest(string CustomerId);
```

В контроллере то же делает `CreatedAtAction(nameof(GetOrder), new { id = order.Id }, order)`. В сервисе вне контроллера берут `LinkGenerator` из DI: `GetPathByName` возвращает абсолютный путь, а `GetUri*` — URI со scheme и host.

Template поменялся с `/api/orders` на `/api/v2/orders` — ссылки поменялись сами. Захардкоженная строка продолжает отдавать старый путь, и ошибку никто не увидит.

Имена endpoint-ов чувствительны к регистру и должны быть глобально уникальными. По документации дубликат имени даёт исключение при старте.

## Pitfalls & Trade-offs

1. **Middleware над явным `UseRouting` не видит endpoint.** Команда вызвала `app.UseRouting()` явно и поставила над ним свой tenant-check, который ищет атрибут в metadata. Там `GetEndpoint()` всегда `null`, и проверка молча пропускает все запросы. Так же ломается `UseRateLimiter` с `[EnableRateLimiting]`: он обязан стоять после `UseRouting`.
2. **Constraint вместо валидации.** `{id:int:min(1)}` на `/api/orders/0` даёт голый 404 без тела. Клиент решает «заказа нет», а не «id неверный». Constraint ничего не стоит и коротко отвечает 404, но объяснить клиенту ошибку не может. Проверка в binding отдаёт 400 с `ProblemDetails` ([[Error Handling]]), зато требует, чтобы endpoint совпал.
3. **Ambiguity видна только в runtime.** Два модуля независимо добавили `GET /api/orders/{id}` и `GET /api/orders/{orderId}`. Сборка и старт проходят, падает первый запрос на этот путь. Защита — интеграционный тест, который вызывает каждый маршрут.
4. **Regex constraint на пользовательском вводе.** Regex выполняется на каждом запросе к пути, а плохой pattern открывает ReDoS. Встроенный `RegexRouteConstraint` ставит match timeout 10 секунд (исходники, ветка `main`). Timeout спасает от зависшего потока, но не от CPU, сожжённого за эти 10 секунд. Встроенные constraints или проверка в коде дешевле.
5. **Attribute vs conventional.** Attribute routing даёт template рядом с action, явные версии и вложенные ресурсы вроде `/orders/{id}/items`. Платите тем, что маршруты разбросаны по файлам, а общий prefix приходится выносить на контроллер или в группу. Conventional даёт один template на всё приложение, но REST-URL с вложенными ресурсами в него не ложатся.

## In Production

SPA и API живут в одном приложении, `MapFallbackToFile("index.html")` отдаёт фронт на любой несовпавший путь. После релиза endpoint `GET /api/v1/orders/{id}/status` удалили, а старая версия мобильного клиента продолжает его звать. Сегмент `status` без расширения, поэтому путь ловит `{*path:nonfile}`. Клиент получает 200 и HTML вместо 404 и падает на парсинге JSON.

Симптом: crash-репорты «Unexpected token <» у клиента, а в логах сервера ни одной ошибки, мониторинг 4xx молчит.

```csharp
// ❌ BAD: fallback SPA ловит и удалённые API-маршруты
app.MapGet("/api/v1/orders/{id:int}", (int id) => TypedResults.Ok(id));
app.MapFallbackToFile("index.html");
// GET /api/v1/orders/42/status → 200, text/html

// ✅ GOOD: свой fallback для /api отвечает 404
app.MapGet("/api/v1/orders/{id:int}", (int id) => TypedResults.Ok(id));
app.MapFallback("/api/{**path}", () => Results.NotFound());
app.MapFallbackToFile("index.html");
// GET /api/v1/orders/42/status → 404
// GET /orders/42 → 200, index.html (маршрут SPA)
```

Оба fallback-а получают `Order = int.MaxValue`, дальше решает precedence. У `/api/{**path}` первый сегмент — literal `api`, а literal специфичнее catch-all, поэтому для `/api/...` выигрывает он. Pattern в `MapFallback(pattern, ...)` используется как есть, `:nonfile` туда не добавляется.

## Questions

> [!qard]- Зачем `UseRouting` и выполнение endpoint-а разнесены по pipeline?
> Чтобы middleware между ними знали, какой endpoint выполнится.
> `UseRouting` выбирает endpoint и кладёт его в `HttpContext`, `UseAuthorization` и `UseCors` читают его metadata, endpoint middleware в конце вызывает делегат.
> Поэтому `[Authorize]` срабатывает до запуска кода. Цена — middleware перед явным `UseRouting` видит `null`.

> [!qard]- Есть `/orders/{id}` и `/orders/pending`. Что сработает и важен ли порядок регистрации?
> Сработает `pending`, порядок `Map*` не важен.
> Routing собирает всех кандидатов и сортирует по `Order`, затем по специфичности: literal > параметр с constraint > параметр без constraint > catch-all.
> Два одинаково специфичных template дают `AmbiguousMatchException` на запросе, а не на старте, поэтому маршруты стоит покрыть тестами.

> [!qard]- Чем route constraint отличается от валидации, и что получит клиент?
> Constraint решает, совпал ли маршрут: не прошёл — 404 или другой endpoint.
> Валидация работает после выбора endpoint-а и отдаёт 400 с описанием ошибки.
> Constraints нужны, чтобы различать `/orders/{id:int}` и `/orders/{number}`, а «id должен быть > 0» — задача binding и validation.

> [!qard]- Когда ASP.NET Core вернёт 405, а когда 404?
> 404 — ни один endpoint не совпал по пути.
> 405 — путь совпал, но endpoint-а с таким HTTP-методом нет; в ответе заголовок `Allow` со списком разрешённых методов.
> Catch-all fallback меняет картину: несовпавший путь уходит в него и получает 200.

> [!qard]- Как вернуть `Location` для созданного ресурса без захардкоженного URL?
> Дать GET-endpoint-у имя (`WithName` или `Name =` в атрибуте) и вернуть `CreatedAtRoute` с его route values; в контроллере — `CreatedAtAction`.
> Routing соберёт URL из template, так что смена маршрута не ломает ссылки.
> Вне контроллера — `LinkGenerator.GetPathByName`. Имена должны быть уникальны глобально.

> [!qard]- Attribute или conventional routing — что выбрать для Web API?
> Attribute: `[ApiController]` делает его обязательным, conventional-маршруты до таких actions не доходят.
> Template контроллера склеивается с template action-а, `[controller]` подставляет имя без суффикса.
> Conventional оставляют для MVC с views, где все URL укладываются в `{controller}/{action}/{id?}`.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Middleware Pipeline]]
- [[Minimal APIs]]
- [[Model Binding]]
- [[Authorization]]
- [[CORS]]
- [[Error Handling]]
- [[HTTP Semantics]]

## References

- [Routing in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/routing?view=aspnetcore-9.0)
- [ASP.NET Core Middleware — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/?view=aspnetcore-9.0)
- [Routing to controller actions — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/mvc/controllers/routing?view=aspnetcore-9.0)
- [Create web APIs with ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/web-api/?view=aspnetcore-9.0)
- [Route handlers in Minimal API apps — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/route-handlers?view=aspnetcore-9.0)
- [MapFallback API — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.builder.fallbackendpointroutebuilderextensions.mapfallback?view=aspnetcore-9.0)
- [MapFallbackToFile API — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.builder.staticfilesendpointroutebuilderextensions.mapfallbacktofile?view=aspnetcore-9.0)
- [TypedResults.CreatedAtRoute API — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.typedresults.createdatroute?view=aspnetcore-9.0)
- [HttpMethodMatcherPolicy.cs — dotnet/aspnetcore](https://github.com/dotnet/aspnetcore/blob/main/src/Http/Routing/src/Matching/HttpMethodMatcherPolicy.cs)
- [RegexRouteConstraint.cs — dotnet/aspnetcore](https://github.com/dotnet/aspnetcore/blob/main/src/Http/Routing/src/Constraints/RegexRouteConstraint.cs)
