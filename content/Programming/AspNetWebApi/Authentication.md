---
publish: true
title: Authentication
created: 2026-07-09
modified: 2026-12-15T15:04:39.763Z
published: 2026-12-15T15:04:39.763Z
tags:
  - authentication
  - aspnet-core
  - web-security
summary: Authentication в ASP.NET Core превращает заголовок или cookie в ClaimsPrincipal; 401/403 решает authorization, а ответ пишет handler схемы.
status: done
order: 8
prereqs:
  - "[[Middleware Pipeline]]"
---

> [!summary]
> Authentication в ASP.NET Core читает заголовок `Authorization` или cookie, строит `ClaimsPrincipal` и кладёт его в `HttpContext.User`. Сама она запрос не отклоняет: 401 или 403 возвращает authorization, вызывая handler схемы.
> Ошибка здесь — это открытый endpoint, API с redirect-ом на login вместо 401 или outage после ротации ключей.

## Identity and Claims

**После логина в контроллере есть `User`. Что это за объект и откуда он взялся?**

Authentication отвечает «кто ты?», authorization — «что тебе можно?». Authentication выдаёт `ClaimsPrincipal`, по которому решает authorization. Вторая часть — в [[Authorization]].

Claim — пара type/value о вызывающем: `sub`, `email`, `role`. Claim говорит, кто это, а не что ему можно. `ClaimsIdentity` — набор claims плюс authentication type — строка, которую задал handler; пока она пустая, identity считается анонимной. `ClaimsPrincipal` держит одну или несколько identity.

Вся работа authentication: прочитать заголовок или cookie, собрать `ClaimsPrincipal` и положить его в `HttpContext.User`.

У анонимного запроса `User` тоже не `null`: это principal с пустой identity. `User.Identity.IsAuthenticated` у него `false`.

Minimal API получает `User` параметром `ClaimsPrincipal`:

```csharp
app.MapGet("/orders/my", async (ClaimsPrincipal user, OrderService orders) =>
{
    // Claims уже положила authentication middleware, endpoint их только читает.
    // FindFirstValue — extension-метод; вернёт null, если claim нет.
    string? customerId = user.FindFirstValue(ClaimTypes.NameIdentifier);
    return Results.Ok(await orders.GetByCustomerAsync(customerId!));
})
.RequireAuthorization(); // без этого endpoint открыт и анониму (см. Request Flow)
```

## Schemes and Handlers

**Что регистрирует `AddAuthentication().AddJwtBearer()` и что такое scheme?**

Scheme — имя, за которым стоят handler и его options. `AddJwtBearer` регистрирует схему `"Bearer"`, `AddCookie` — схему `"Cookies"`.

Handler создаётся на каждый запрос и умеет три действия:

- **Authenticate** — читает запрос и строит principal. Итог: success, no result или failure.
- **Challenge** — аноним пришёл на защищённый endpoint. JWT bearer отвечает 401, cookie-handler делает redirect на login.
- **Forbid** — вызывающий известен, но доступа нет. JWT bearer отвечает 403, cookie-handler делает redirect на access denied.

У cookie-handler-а есть ещё `SignInAsync` и `SignOutAsync`. У JWT bearer их нет: токены выпускает identity provider.

Аргумент `AddAuthentication(...)` задаёт default scheme. `DefaultAuthenticateScheme`, `DefaultChallengeScheme` и `DefaultForbidScheme` без значения берут `DefaultScheme`. (.NET 7+) Единственная зарегистрированная схема становится default сама.

Регистрация Orders API:

```csharp
builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme) // default scheme = "Bearer"
    .AddJwtBearer(o =>                                         // "Bearer" → JwtBearerHandler
    {
        o.Authority = "https://login.shop.example"; // identity provider
        o.Audience = "orders-api";                  // идентификатор этого API
    });

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
```

## Request Flow

**Запрос пришёл без токена на endpoint без `[Authorize]`. Будет 401?**

Нет. Сначала remote-схемы (OAuth/OIDC callback) могут сами обработать запрос и закончить его. Иначе `UseAuthentication()` вызывает `AuthenticateAsync` у default authenticate scheme, пишет principal в `HttpContext.User` и вызывает `next`, даже если токена нет. С невалидным токеном так же: запрос идёт дальше с анонимным `User`. Endpoint без `[Authorize]` выполняется.

Отказывает `UseAuthorization()`. Она берёт policy из метаданных endpoint-а (`[Authorize]`, `RequireAuthorization()`) и проверяет её. Policy не прошла: аутентификации нет — Challenge, есть — Forbid. Вызывает их authorization у схем policy или у default scheme. Итог: 401 решает authorization, а пишет handler аутентификации.

Порядок: `UseRouting` → `UseCors` → `UseAuthentication` → `UseAuthorization` → endpoints. Authorization идёт после routing: ей нужны метаданные выбранного endpoint-а. Весь порядок — в [[Middleware Pipeline]], место `UseCors` — в [[CORS]].

Если приложение не вызвало эти middleware, `WebApplication` при зарегистрированных сервисах вставит `UseAuthentication` и `UseAuthorization` сразу после `UseRouting`. С `UseCors` их вызывают явно.

Покупатель вызывает `POST /orders/{id}/refund`, которому нужна роль `support`:

```mermaid
sequenceDiagram
    participant C as Client
    participant AN as AuthenticationMiddleware
    participant H as JwtBearerHandler
    participant AZ as AuthorizationMiddleware
    participant E as Endpoint
    C->>AN: POST /orders/42/refund
    AN->>H: AuthenticateAsync()
    H-->>AN: principal / NoResult / Fail
    AN->>AZ: next (HttpContext.User задан или анонимный)
    alt policy прошла
        AZ->>E: next
    else анонимный
        AZ->>H: ChallengeAsync() → 401
    else нет роли support
        AZ->>H: ForbidAsync() → 403
    end
```

Обратный порядок docs прямо не описывают, это вывод из кода. Policy без своих схем не запускает handler и смотрит на `context.User`. Authentication ещё не работала, `User` анонимный, значит Challenge, и JWT bearer отвечает 401. Policy с явными схемами аутентифицирует сама и так не ломается.

```csharp
// ❌ BAD: User ещё анонимный — каждый [Authorize] без схем вернёт 401 даже с валидным токеном
app.UseAuthorization();
app.UseAuthentication();

// ✅ GOOD
app.UseRouting();
app.UseCors();
app.UseAuthentication();
app.UseAuthorization();
```

## 401 vs 403

**Чем 401 отличается от 403, и кто в ASP.NET Core решает, какой вернуть?**

401 Unauthorized — «не знаю, кто ты». Токена нет, или у него неверная подпись, истёк срок, не тот `aud` или `iss`. Это результат Challenge. Ответ 401 обязан нести `WWW-Authenticate`. JWT bearer пишет туда `Bearer`. Если токен был и его отклонили, добавляет `error="invalid_token"`.

403 Forbidden — «знаю, кто ты, но нельзя». Это Forbid: покупатель с валидным токеном вызывает `refund` без роли `support`.

API не делает redirect на identity provider. 404 вместо 403 допустим, когда API скрывает, что ресурс существует. Семантика кодов — в [[HTTP Semantics]].

## JWT Bearer

**Как `AddJwtBearer` проверяет токен и откуда берёт ключи для подписи?**

Handler читает `Authorization: Bearer <token>`. Заголовка нет — `NoResult`, запрос не отклоняется.

`Authority` — адрес identity provider-а. Handler скачивает `/.well-known/openid-configuration` через `ConfigurationManager`. По `jwks_uri` из этого документа приходят signing keys. `ConfigurationManager` кэширует их и обновляет раз в 12 часов. Токен с неизвестным ключом запускает внеочередной refresh, не чаще раза в 5 минут. Поэтому ротация ключей у provider-а не требует deploy.

По умолчанию handler проверяет подпись, `iss`, `aud` и срок жизни. `Audience` — идентификатор API, здесь `"orders-api"`. Проверки времени идут с допуском `ClockSkew`, по умолчанию 5 минут. Чек-лист и атаки на `alg` — в [[JWT]].

`MapInboundClaims` по умолчанию `true`: `sub` превращается в `ClaimTypes.NameIdentifier`. `MapInboundClaims = false` оставляет оригинальные имена. Выберите один вариант на весь код.

(.NET 8+) Handler использует `JsonWebTokenHandler`: в событиях `SecurityToken` — это `JsonWebToken`, и cast к `JwtSecurityToken` не срабатывает.

## Cookies vs Tokens

**Для SPA — cookie или JWT в `localStorage`?**

`SignInAsync` cookie-схемы кладёт principal в cookie, зашифрованную Data Protection. Браузер шлёт её сам, но только выдавшему домену. Пока cookie валидна, пользователь залогинен, даже заблокированный. Отозвать её можно проверкой в `ValidatePrincipal` на каждом запросе, ценой производительности.

Браузер прикладывает cookie и к запросам, которые запустил чужой сайт, поэтому cookie-схеме нужна CSRF-защита (`SameSite`, antiforgery); bearer token в заголовке браузер сам не шлёт.

Ловушка для API: Challenge cookie-handler-а — 302 на `/Account/Login`. Клиент API вместо 401 получает redirect на HTML-страницу логина. (.NET 10) Endpoint-ы с metadata `IDisableCookieRedirectMetadata` получают 401/403. Её добавляют автоматически: `[ApiController]`, minimal API с JSON, `TypedResults`, SignalR. `Location` остаётся. `AllowCookieRedirect()` возвращает redirect, `DisableCookieRedirect()` даёт 401/403 остальным endpoint-ам.

До .NET 10 redirect не получали только XHR с `X-Requested-With: XMLHttpRequest`. Остальным статус ставят в событиях cookie-схемы:

```csharp
builder.Services.AddAuthentication()
    .AddCookie(CookieAuthenticationDefaults.AuthenticationScheme, o =>
    {
        // default — 302 на /Account/Login; для API ставим 401/403
        o.Events.OnRedirectToLogin = ctx =>
        {
            ctx.Response.StatusCode = 401;
            return Task.CompletedTask;
        };
        o.Events.OnRedirectToAccessDenied = ctx =>
        {
            ctx.Response.StatusCode = 403;
            return Task.CompletedTask;
        };
    });
```

Bearer token клиент прикладывает сам, и его можно отправить на другие серверы. Токен в `localStorage` или `sessionStorage` Learn называет уязвимостью: любой XSS-скрипт читает `localStorage` (см. [[JWT]]). Для браузера рекомендуют BFF: токен живёт на backend, браузер получает `HttpOnly` cookie. Подробно — в [[OAuth 2.0 and OpenID Connect]].

| | Cookie | Bearer token |
|---|---|---|
| Кто прикладывает | браузер, автоматически | код клиента, в `Authorization` |
| Куда уходит | только на выдавший домен | на любой сервер |
| Challenge | 302 на login; (.NET 10) 401 для API endpoint-ов | 401 + `WWW-Authenticate` |
| CSRF | нужна защита | нет |
| Отзыв | `ValidatePrincipal` на каждом запросе | стратегии — в [[JWT]] |
| Типичный клиент | веб-приложение, BFF | мобильное приложение, сервис, сторонний клиент |

## Multiple Schemes

**Один API: покупатели ходят с JWT, партнёры — с API key. Как это настроить?**

Регистрируют обе схемы. На каждом запросе работает только default scheme. Вторая запускается, когда её назвал endpoint: `[Authorize(AuthenticationSchemes = "ApiKey")]` или policy с `AuthenticationSchemes`. Default при этом всё равно отработала в middleware, а policy заменяет `context.User` principal-ом своих схем. Схем несколько, default нет, endpoint схему не назвал — `InvalidOperationException`.

Policy scheme выбирает настоящую схему для каждого запроса: `ForwardDefaultSelector` получает `HttpContext` и возвращает имя схемы.

```csharp
builder.Services.AddAuthentication("OrdersAuth")              // default — policy scheme
    .AddPolicyScheme("OrdersAuth", displayName: null, o =>
        o.ForwardDefaultSelector = ctx =>
            ctx.Request.Headers.ContainsKey("X-Api-Key")       // партнёр: POST /partner/orders
                ? "ApiKey"
                : JwtBearerDefaults.AuthenticationScheme)      // покупатель с JWT
    .AddJwtBearer(o => { o.Authority = "https://login.shop.example"; o.Audience = "orders-api"; });
// Схема "ApiKey" — свой AuthenticationHandler, её регистрация здесь опущена.
```

Схема `ApiKey` — класс от `AuthenticationHandler<TOptions>`. Он переопределяет `HandleAuthenticateAsync` и возвращает `AuthenticateResult.Success(ticket)`, `NoResult()` или `Fail(...)`. Межсервисные варианты — в [[Service-to-Service Auth]].

## Pitfalls & Trade-offs

1. **Проверки выключают, «чтобы заработало».** `ValidateAudience` и `ValidateIssuer` по умолчанию `true`. С `ValidateAudience = false` Orders API примет токен того же provider-а, выпущенный для `notifications-api`. Fix: задать `Audience` и получать токены на конкретный API.
2. **`ClockSkew = TimeSpan.Zero`.** Default 5 минут — допуск на проверках времени токена. Он прощает расхождение часов между API и provider-ом. Ноль даёт строгую проверку срока, но API на сервере с убежавшими часами начинает отвечать 401 на свежие токены.
3. **`FindFirst("sub")` возвращает `null`.** Handler переименовал claim в `ClaimTypes.NameIdentifier`, а `FindFirst` без совпадения даёт `null`.
   ```csharp
   // ❌ BAD: при MapInboundClaims = true claim "sub" уже называется по-другому
   string customerId = user.FindFirst("sub")!.Value; // NullReferenceException
   // ✅ GOOD: o.MapInboundClaims = false в AddJwtBearer — или читать ClaimTypes.NameIdentifier
   ```
4. **Схема есть, защиты нет.** Новый `MapPost("/orders/{id}/cancel")` без `RequireAuthorization()` открыт анониму: authentication никого не отклоняет. Закрыть всё по умолчанию помогает fallback policy, см. [[Authorization]].
5. **Stateless или stateful.** Bearer token проверяется по закэшированным ключам и уходит в любой сервис. Платите отзывом: способы — в [[JWT]]. Cookie отзывается через `ValidatePrincipal`. Платите проверкой на каждом запросе и привязкой к одному домену.

## In Production

**Симптом.** Утром запросы покупателей с токенами, выпущенными после ротации, получают 401 с `error="invalid_token"`, а к обеду, когда старые токены истекли, — все запросы. Так продолжается до redeploy с новым ключом. Ночью identity provider сменил ключ подписи.

**Причина.** Ключ скопировали из JWKS provider-а в код, `Authority` не задан. Без `Authority` и `MetadataAddress` нет `ConfigurationManager`. Токен с новым `kid` даёт `SecurityTokenSignatureKeyNotFoundException`, а refresh-ить конфигурацию нечем.

```csharp
// ❌ BAD: ключ зашит в код — после ротации все новые токены отклоняются до redeploy
.AddJwtBearer(o => o.TokenValidationParameters = new TokenValidationParameters
{
    ValidIssuer = "https://login.shop.example",
    ValidAudience = "orders-api",
    IssuerSigningKey = new RsaSecurityKey(rsaFromCopiedJwks),
});

// ✅ GOOD: ключи из jwks_uri, кэш и refresh на неизвестный kid
.AddJwtBearer(o =>
{
    o.Authority = "https://login.shop.example";
    o.Audience = "orders-api";
});
```

С `Authority` handler сам скачивает ключи из `jwks_uri`. На неизвестный ключ он вызывает `RequestRefresh()`, и новые токены проходят без deploy.

## Questions

> [!qard]- Чем authentication отличается от authorization? Когда ASP.NET Core вернёт 401, а когда 403?
> Authentication строит `ClaimsPrincipal` («кто ты»), authorization решает по нему («что можно»).
> Если policy не прошла, authorization middleware смотрит, удалась ли аутентификация: нет — Challenge (401 + `WWW-Authenticate`), да — Forbid (403).
> 404 вместо 403 — осознанный выбор, когда API прячет существование ресурса.

> [!qard]- Что такое authentication scheme и какие действия выполняет handler?
> Scheme — имя, связанное с handler-ом и его options: `"Bearer"` → `JwtBearerHandler`, `"Cookies"` → cookie-handler.
> Handler умеет Authenticate, Challenge и Forbid. Cookie-handler ещё делает SignIn/SignOut, JWT bearer — нет, токены выпускает provider.
> Defaults задаются по действиям, а `DefaultScheme` — запасной вариант для всех.

> [!qard]- Запрос без токена пришёл на endpoint с `[Authorize]`. Что происходит в pipeline по шагам?
> Authentication middleware вызывает `AuthenticateAsync` default-схемы, получает `NoResult`, оставляет анонимный `User` и зовёт `next`.
> Routing уже выбрал endpoint; authorization middleware читает его policy, проверка падает.
> Аутентификации нет, поэтому Challenge: JWT bearer отвечает 401 с `WWW-Authenticate: Bearer`.

> [!qard]- Как `AddJwtBearer` проверяет токен и что будет, когда identity provider сменит ключ подписи?
> По `Authority` handler скачивает OIDC metadata и ключи из `jwks_uri`, кэширует их и обновляет раз в 12 часов.
> Проверяет подпись, `iss`, `aud`, срок с допуском `ClockSkew`.
> При ротации токен с неизвестным `kid` запускает refresh (не чаще раза в 5 минут). Если ключ зашит в код, refresh-ить нечего, и все новые токены получают 401.

> [!qard]- Cookie или bearer token для SPA? Что выбрать и чем платишь?
> Learn не советует держать токены в `localStorage`: для браузера — BFF, токен на backend, у браузера `HttpOnly` cookie.
> Cookie отзывается через `ValidatePrincipal`, но это проверка на каждом запросе; цена cookie — CSRF-защита. До .NET 10 её Challenge для API — redirect, а не 401.
> Bearer token уходит в любой сервис — это выбор для мобильных клиентов и service-to-service.

> [!qard]- Как в одном API поддержать JWT для пользователей и API key для партнёров?
> Зарегистрировать обе схемы. Default работает на каждом запросе, вторую называют в `[Authorize(AuthenticationSchemes = "ApiKey")]` или в policy.
> Или policy scheme: `ForwardDefaultSelector` по заголовку `X-Api-Key` выбирает схему на каждый запрос.
> API key — свой `AuthenticationHandler<TOptions>` с `HandleAuthenticateAsync`.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Middleware Pipeline]]
- [[Authorization]]
- [[CORS]]
- [[JWT]]
- [[OAuth 2.0 and OpenID Connect]]
- [[Service-to-Service Auth]]
- [[HTTP Semantics]]

## References

- [Overview of ASP.NET Core Authentication — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/?view=aspnetcore-10.0)
- [Configure JWT bearer authentication in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/configure-jwt-bearer-authentication?view=aspnetcore-10.0)
- [Use cookie authentication without ASP.NET Core Identity — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/cookie?view=aspnetcore-10.0)
- [Authorize with a specific scheme in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/authorize-with-a-specific-scheme?view=aspnetcore-10.0)
- [Policy schemes in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/policyschemes?view=aspnetcore-10.0)
- [Mapping, customizing, and transforming claims — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/claims?view=aspnetcore-10.0)
- [ASP.NET Core Middleware — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/?view=aspnetcore-10.0)
- [Breaking change: cookie login redirects disabled for known API endpoints (.NET 10) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/compatibility/aspnet-core/10/cookie-authentication-api-endpoints)
- [Breaking change: security token events return JsonWebToken (.NET 8) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/compatibility/aspnet-core/8.0/securitytoken-events)
- [Prevent Cross-Site Request Forgery (XSRF/CSRF) attacks in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/anti-request-forgery)
- [AuthenticationMiddleware.cs — dotnet/aspnetcore](https://github.com/dotnet/aspnetcore/blob/main/src/Security/Authentication/Core/src/AuthenticationMiddleware.cs)
- [PolicyEvaluator.cs — dotnet/aspnetcore](https://github.com/dotnet/aspnetcore/blob/main/src/Security/Authorization/Policy/src/PolicyEvaluator.cs)
- [JwtBearerHandler.cs — dotnet/aspnetcore](https://github.com/dotnet/aspnetcore/blob/main/src/Security/Authentication/JwtBearer/src/JwtBearerHandler.cs)
