---
publish: true
title: Authorization
created: 2026-07-09
modified: 2026-12-15T14:59:05.631Z
published: 2026-12-15T14:59:05.631Z
tags:
  - aspnet-core
  - authorization
  - security
  - web-api
summary: "Authorization решает, можно ли опознанному пользователю это действие: policies из requirements и handlers, resource-based проверка против IDOR и fallback policy, чтобы API было закрыто по умолчанию."
status: done
order: 9
prereqs:
  - "[[Authentication]]"
  - "[[Middleware Pipeline]]"
---

> [!summary]
> Authorization отвечает на вопрос «этому пользователю можно это действие?». Authentication отвечает на другой вопрос: «кто это?». В ASP.NET Core правило задают через policy: набор requirements плюс handlers, которые их проверяют.
> Без resource-based проверки роль пускает пользователя к чужим данным.

## Authentication vs Authorization

Запрос без токена и запрос с токеном, но без нужной роли: что вернёт API в каждом случае?

Authentication отвечает на вопрос «кто это?» и строит `ClaimsPrincipal` в `HttpContext.User`. Authorization читает claims этого principal-а и решает, пускать ли запрос к endpoint-у. Схемы и handler-ы authentication разобраны в [[Authentication]].

Отказ бывает двух видов:

- пользователь не опознан → authorization вызывает **challenge** схемы;
- пользователь опознан, но прав нет → authorization вызывает **forbid**.

Обе реакции выполняет authentication handler схемы. В API с JWT bearer challenge — это 401 с заголовком `WWW-Authenticate: Bearer`, а forbid — 403. Cookie-схема вместо этого делает redirect на страницу логина или access denied.

Authorization middleware стоит после `UseRouting` и `UseAuthentication`. К этому моменту routing уже выбрал endpoint. Middleware читает метаданные endpoint-а (`[Authorize]`, `RequireAuthorization`), находит policy и проверяет её до вызова endpoint-а. `WebApplication` сам добавляет `UseAuthentication` и `UseAuthorization` сразу после `UseRouting`, если их сервисы зарегистрированы, а код не вызвал их сам.

Путь запроса в API с JWT bearer:

```mermaid
flowchart LR
    R["UseRouting: выбран endpoint"] --> A["UseAuthentication: HttpContext.User"]
    A --> Z{"UseAuthorization: policy endpoint-а"}
    Z -- "нет пользователя" --> C["challenge: 401"]
    Z -- "нет прав" --> F["forbid: 403"]
    Z -- "ok" --> E["endpoint"]
```

## Authorize Attribute and Roles

Что значит `[Authorize(Roles = "Admin,Support")]`, и чем это отличается от двух отдельных атрибутов?

Голый `[Authorize]` пускает любого аутентифицированного пользователя. На контроллере атрибут действует на все его actions. `[AllowAnonymous]` снимает проверку: на MVC-контроллере он перекрывает `[Authorize]`. В Minimal APIs то же делают `.RequireAuthorization()` и `.AllowAnonymous()`. `RequireAuthorization()` вешают и на route group, тогда правило получают все endpoint-ы группы.

Роли через запятую — это OR. Два атрибута на одном action — это AND: нужны обе роли.

Пример:

```csharp
[ApiController]
[Route("refunds")]
public class RefundsController : ControllerBase
{
    [HttpGet("{id:int}")]
    [Authorize(Roles = "Admin,Support")] // OR: Admin или Support
    public IActionResult Get(int id) => Ok();

    [HttpPost("{id:int}/approve")]
    [Authorize(Roles = "Support")]
    [Authorize(Roles = "Payments")]      // AND: нужны обе роли
    public IActionResult Approve(int id) => Ok();
}
```

Роль — обычный claim. `User.IsInRole("Support")` ищет claim с типом `RoleClaimType` этой identity и значением `Support`.

Минус ролей: строки ролей разбросаны по атрибутам. Правило «кто может делать refund» нельзя прочитать в одном месте.

## Policies

Зачем policies, если есть роли?

Policy — именованное правило: набор requirements, которые нужно выполнить. Его регистрируют один раз. Endpoint ссылается на правило по имени: `[Authorize(Policy = "CanRefund")]` на контроллере или `.RequireAuthorization("CanRefund")` в Minimal APIs.

`AddAuthorizationBuilder()` (.NET 7+) регистрирует сервисы авторизации и возвращает builder для policies:

```csharp
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("CanRefund", policy => policy
        .RequireRole("Support")                   // requirement 1
        .RequireClaim("department", "payments")); // requirement 2: нужны оба

app.MapPost("/payments/{id:int}/refund", async (int id, RefundService refunds) =>
    {
        await refunds.RefundAsync(id);
        return Results.NoContent();
    })
    .RequireAuthorization("CanRefund");           // endpoint знает только имя правила
```

`RequireRole`, `RequireClaim`, `RequireAuthenticatedUser` и `RequireAssertion` — короткая запись requirements: каждый вызов добавляет requirement в policy.

Правило меняют в одном месте. Endpoint говорит, _что_ нужно (`CanRefund`), а не _кто_ (`Support`).

| | Roles | Policies | Resource-based |
|---|---|---|---|
| Где живёт правило | строка в атрибуте | одна регистрация в `Program.cs` | policy + handler, который получает ресурс |
| Когда проверяется | до вызова endpoint-а | до вызова endpoint-а | в коде, после загрузки ресурса |
| Видит данные | нет | нет | да |

Роли против атрибутов как модели доступа — в [[RBAC vs ABAC]].

## Requirements and Handlers

Как выразить правило, которое не сводится к одному claim? Например, «refund только после MFA».

Такое правило собирают из двух типов. Requirement реализует `IAuthorizationRequirement` — пустой маркер-интерфейс, поэтому requirement хранит только данные правила. Handler наследует `AuthorizationHandler<TRequirement>` и держит логику проверки. Успех handler сообщает вызовом `context.Succeed(requirement)`.

MFA видна по claim `amr` со значением `mfa`. Это значение из реестра RFC 8176, но выдавать его IdP не обязан:

```csharp
public sealed record MfaRequirement : IAuthorizationRequirement; // только маркер, без логики

public sealed class MfaHandler : AuthorizationHandler<MfaRequirement>
{
    protected override Task HandleRequirementAsync(
        AuthorizationHandlerContext context, MfaRequirement requirement)
    {
        if (context.User.HasClaim("amr", "mfa"))
            context.Succeed(requirement); // requirement выполнен
        // не вызвали Succeed — handler просто промолчал, решают другие handlers
        return Task.CompletedTask;
    }
}

builder.Services.AddSingleton<IAuthorizationHandler, MfaHandler>();
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("CanRefund", policy =>
    {
        policy.RequireRole("Support");
        policy.Requirements.Add(new MfaRequirement()); // AND с ролью
    });
```

Policy проходит, только когда выполнены _все_ её requirements: это AND. Для OR на один requirement регистрируют несколько handlers, и хватает одного `Succeed`. Пример: refund одобряет менеджер магазина _или_ сотрудник поддержки — два handler-а на один `RefundApproverRequirement`.

Handler, который не вызвал `Succeed`, ничего не решает: другой handler того же requirement-а ещё может его выполнить. `context.Fail()` — явный запрет: проверка падает, даже если другой handler вызвал `Succeed`. Остальные handlers после `Fail` всё равно вызываются, потому что `InvokeHandlersAfterFailure` по умолчанию true. Handlers вызываются даже при неудачной authentication, и порядок их вызова не гарантирован, поэтому handler должен спокойно обработать анонимный `User` без нужного claim-а.

Handlers регистрируют в DI как `IAuthorizationHandler`, поэтому они могут инжектить сервисы, например репозиторий магазинов. Подходит любой lifetime, в документации пример с singleton. Как выбрать lifetime по зависимостям — в [[Dependency Injection]].

## Resource-Based Authorization

Покупатель должен видеть только свои заказы. Почему `[Authorize]` тут не поможет?

Атрибут проверяется до model binding и до загрузки данных. В этот момент заказа ещё нет, и атрибут не знает, чей он. Поэтому проверку делают в коде после загрузки — это imperative authorization.

`IAuthorizationService.AuthorizeAsync(user, resource, policyName)` прогоняет policy и передаёт handler-ам ресурс. Ответ — `AuthorizationResult` с флагом `Succeeded`. Handler с ресурсом наследует `AuthorizationHandler<TRequirement, TResource>`.

Handler сравнивает владельца заказа с пользователем, а endpoint вызывает проверку после загрузки:

```csharp
public sealed record OrderOwnerRequirement : IAuthorizationRequirement;

public sealed class OrderOwnerHandler : AuthorizationHandler<OrderOwnerRequirement, Order>
{
    protected override Task HandleRequirementAsync(
        AuthorizationHandlerContext context, OrderOwnerRequirement requirement, Order order)
    {
        // ShopClaims.CustomerId — тип claim-а с id покупателя после маппинга (см. ниже)
        // нет claim-а (анонимный User) → null, не совпадёт с CustomerId, Succeed не вызываем
        if (order.CustomerId == context.User.FindFirstValue(ShopClaims.CustomerId))
            context.Succeed(requirement);
        return Task.CompletedTask;
    }
}

// policy "OrderOwner" = OrderOwnerRequirement; OrderOwnerHandler зарегистрирован как IAuthorizationHandler
app.MapGet("/orders/{id:int}", async (int id, ClaimsPrincipal user,
    ShopDbContext db, IAuthorizationService authz) =>
{
    var order = await db.Orders.FindAsync(id);                          // 1. сначала загружаем заказ
    if (order is null) return Results.NotFound();

    var result = await authz.AuthorizeAsync(user, order, "OrderOwner"); // 2. policy + заказ
    return result.Succeeded
        ? Results.Ok(order)
        : Results.Forbid();                                             // 3. forbid схемы
});
```

Тип claim-а с id покупателя не хардкодят как `"sub"`. JWT bearer по умолчанию маппит типы входящих claims (`MapInboundClaims` = true), поэтому тип проверяют на реальном токене.

`Results.Forbid()` вызывает forbid схемы: по умолчанию это 403, а cookie-схема превращает его в redirect. Если само существование заказа — секрет, возвращают `NotFound()`.

Это защита от IDOR (insecure direct object reference): пользователь перебирает id в URL. Роль `Customer` у него есть, поэтому роль перебор не остановит.

## Default and Fallback Policies

Новый endpoint забыли пометить `[Authorize]`. Что произойдёт, и как закрыть API по умолчанию?

Default policy применяется к голому `[Authorize]` и к `RequireAuthorization()` без имени. По умолчанию она требует аутентифицированного пользователя.

Fallback policy применяется к endpoint-ам без _всяких_ authorization-метаданных. По умолчанию она null, поэтому забытый endpoint открыт всем. Настроенная authentication сама доступ не ограничивает.

Secure by default: fallback требует аутентифицированного пользователя, а публичные endpoint-ы открывают явно:

```csharp
builder.Services.AddAuthorizationBuilder()
    .SetFallbackPolicy(new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser() // endpoint без метаданных требует пользователя
        .Build());

app.MapGet("/health", () => Results.Ok("Healthy"))
    .AllowAnonymous();              // публичный endpoint открыт явно
```

Fallback не смешивается с named или default policy. Она защищает только запросы, которые дошли до authorization middleware: static files, отданные раньше, она не закрывает.

Цена: каждый публичный endpoint (health, login, webhooks) нужно не забыть открыть. Зато ошибка видна сразу, как 401 в тестах, а не как утечка данных.

## Pitfalls & Trade-offs

1. **Authorization middleware не на своём месте.** `UseAuthorization` перед `UseRouting` ещё не видит endpoint и не читает его `[Authorize]`: работает только fallback policy, если она задана. Анализатор ASP0001 предупреждает об этом порядке.
   Если authorization middleware нет совсем, а у endpoint-а есть authorization-метаданные, `EndpointMiddleware` на запросе бросает `InvalidOperationException`: «…contains authorization metadata, but a middleware was not found that supports authorization». Стандартный порядок — в [[Middleware Pipeline]].
2. **Роль в токене есть, а `IsInRole` возвращает false.** Если после маппинга claim с ролью получил тип, который не совпадает с `RoleClaimType` identity, проверка роли не находит его. Симптом: 403 при правильном токене и правильной роли.
   Fix: посмотреть claims, которые реально лежат в `HttpContext.User`, и задать `TokenValidationParameters.RoleClaimType` явно. Что внутри токена — в [[JWT]].
3. **Права в claims токена или запрос в БД из handler-а (trade-off).** Claims проверяются без запросов, но живут до `exp`: уволенный сотрудник делает refund, пока не истёк его токен.
   Handler с запросом в БД видит свежие права, но платит запросом на каждую проверку. Средний путь — короткий lifetime токена или кеш прав с коротким TTL.
4. **403 или 404 для чужого ресурса (trade-off).** 403 честнее и проще в отладке, но подтверждает, что заказ с таким id существует.
   404 скрывает это, зато поддержке труднее разбирать обращения «не вижу заказ». Выбор зависит от того, насколько чувствителен сам факт существования ресурса.
5. **Сотня permissions — сотня `AddPolicy`.** Альтернатива — свой `IAuthorizationPolicyProvider`, который строит policy из имени вроде `"Permission:orders.refund"` в runtime.
   Выигрыш: нет ручной регистрации. Цена: правило спрятано в парсере имени, а провайдер один на приложение и должен сам отдавать default и fallback policy (обычно через `DefaultAuthorizationPolicyProvider`). Строку имени прячут за typed-атрибутом вроде `[MinimumAgeAuthorize(21)]`.
6. **Проверки прав в коде endpoint-а.** `if (User.IsInRole("Support"))` расползается по контроллерам, и одно правило живёт в десяти копиях.
   Handler выносит правило в один класс, и его покрывают unit-тестом с фейковым `ClaimsPrincipal`.

## In Production

Shop API: `GET /orders/{id}` закрыт только `[Authorize(Roles = "Customer")]`. Роль `Customer` есть у каждого покупателя. Bug bounty присылает отчёт: последовательные id отдают 200 с чужими адресами и телефонами. В логах ошибок пусто, потому что каждый запрос формально авторизован.

```csharp
// ❌ BAD: роль есть у любого покупателя, чужой id тоже проходит
[HttpGet("{id:int}")]
[Authorize(Roles = "Customer")]
public async Task<IActionResult> Get(int id)
{
    var order = await _db.Orders.FindAsync(id);
    return order is null ? NotFound() : Ok(order);
}

// ✅ GOOD: владельца проверяем после загрузки; чужой заказ неотличим от несуществующего
[HttpGet("{id:int}")]
public async Task<IActionResult> Get(int id)
{
    var order = await _db.Orders.FindAsync(id);
    if (order is null) return NotFound();

    var result = await _authz.AuthorizeAsync(User, order, "OrderOwner"); // IAuthorizationService из конструктора
    return result.Succeeded ? Ok(order) : NotFound(); // 404: не подтверждаем, что заказ есть
}
```

Вторая часть фикса — `SetFallbackPolicy` с `RequireAuthenticatedUser()`. GOOD-версии не нужен `[Authorize]`, а следующий новый endpoint не окажется открытым случайно.

## Questions

> [!qard]- Чем authentication отличается от authorization, и когда API отвечает 401, а когда 403?
> Authentication выясняет, кто пришёл, authorization решает, что ему можно.
> Если пользователь не опознан, authorization вызывает challenge схемы, если опознан, но прав нет — forbid.
> В JWT bearer API это 401 и 403. Cookie-схема в обоих случаях делает redirect, поэтому коды зависят от схемы.

> [!qard]- Зачем policies, если есть `[Authorize(Roles = ...)]`? Что будет, если на action два атрибута с разными ролями?
> Два атрибута дают AND: пользователю нужны обе роли. Роли через запятую в одном атрибуте — это OR.
> Policy собирает правило в одном месте под именем, а endpoint ссылается на имя.
> Поменять правило «кто делает refund» можно в `Program.cs`, не трогая контроллеры.

> [!qard]- Как комбинируются requirements и handlers внутри одной policy?
> Requirements комбинируются через AND: policy проходит, только если выполнены все.
> Handlers одного requirement-а — через OR: достаточно одного `Succeed`.
> Молчание handler-а ничего не решает, а `context.Fail()` валит проверку даже при чужом `Succeed`.

> [!qard]- Как сделать, чтобы пользователь мог редактировать только свои заказы?
> Атрибут тут бессилен: он срабатывает до загрузки заказа.
> Загружаем заказ, вызываем `IAuthorizationService.AuthorizeAsync(User, order, "OrderOwner")`, handler сравнивает владельца с id из claims.
> При неудаче — 403 или 404, если нельзя раскрывать, что заказ существует. Это и есть защита от IDOR.

> [!qard]- Как сделать все endpoint-ы закрытыми по умолчанию, и чем fallback policy отличается от default policy?
> Задать fallback policy с `RequireAuthenticatedUser()`, а публичные endpoint-ы пометить `AllowAnonymous()`.
> Default policy срабатывает на голом `[Authorize]`, fallback — только там, где authorization-метаданных нет вообще.
> По умолчанию fallback равна null, и забытый endpoint открыт. Цена закрытого режима — явно открывать health, login и webhooks.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Authentication]]
- [[Middleware Pipeline]]
- [[JWT]]
- [[OAuth 2.0 and OpenID Connect]]
- [[RBAC vs ABAC]]
- [[Minimal APIs]]
- [[Filters]]
- [[Error Handling]]
- [[Dependency Injection]]

## References

- [Overview of ASP.NET Core authentication](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/)
- [ASP.NET Core Middleware: order](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/)
- [Routing in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/routing)
- [ASP0001: Authorization middleware is incorrectly configured](https://learn.microsoft.com/en-us/aspnet/core/diagnostics/asp0001)
- [EndpointMiddleware.cs (source)](https://source.dot.net/Microsoft.AspNetCore.Routing/EndpointMiddleware.cs.html)
- [Simple authorization in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/simple)
- [Role-based authorization in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/roles)
- [Policy-based authorization in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/policies)
- [Resource-based authorization in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/resourcebased)
- [Custom authorization policy providers using IAuthorizationPolicyProvider](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/iauthorizationpolicyprovider)
- [Authentication and authorization in Minimal APIs](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/security)
- [Route handlers in Minimal API apps](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/route-handlers)
- [ClaimsPrincipal.IsInRole](https://learn.microsoft.com/en-us/dotnet/api/system.security.claims.claimsprincipal.isinrole)
- [TokenValidationParameters.RoleClaimType](https://learn.microsoft.com/en-us/dotnet/api/microsoft.identitymodel.tokens.tokenvalidationparameters.roleclaimtype)
- [JwtBearerOptions.MapInboundClaims](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.authentication.jwtbearer.jwtbeareroptions.mapinboundclaims)
- [Results.Forbid](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.results.forbid)
- [AuthorizationOptions.FallbackPolicy](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.authorization.authorizationoptions.fallbackpolicy)
- [RFC 8176: Authentication Method Reference Values](https://www.rfc-editor.org/rfc/rfc8176.html)
