---
publish: true
title: CORS
created: 2026-07-09
modified: 2026-12-15T15:01:47.101Z
published: 2026-12-15T15:01:47.101Z
tags:
  - cors
  - aspnet-core
  - web-security
  - http
summary: CORS — заголовки, которыми сервер разрешает браузеру отдать ответ скрипту с другого origin; применяет их браузер, а не сервер.
status: done
order: 10
---

> [!summary]
> CORS — заголовки ответа, которыми сервер разрешает браузеру отдать ответ скрипту с другого origin. Применяет их браузер: `curl` и backend-сервисы CORS не замечают.
> Ошибка в политике даёт либо CORS error на рабочем фронтенде, либо утечку данных пользователя на чужой сайт.

## Same-Origin Policy

**SPA на `https://shop.example.com` делает `fetch` к `https://api.shop.example.com/orders`. Сервер вернул 200, а в консоли CORS error. Кто заблокировал ответ?**

Браузер. Чтобы понять почему, нужен термин origin.

Origin — это scheme + host + port. Два URL имеют один origin, только если совпадают все три части. `https://api.shop.example.com` — другой subdomain, значит другой origin.

Same-Origin Policy (SOP) — правило браузера: скрипт страницы читает ответы только своего origin. Отправлять запросы на чужой origin (ссылки, формы) обычно можно, читать ответы — нет. Так вредный сайт не прочитает данные пользователя с другого сайта.

Поэтому блокирует браузер, а не сервер. Сервер выполнил запрос и ответил 200. Браузер не нашёл в ответе `Access-Control-Allow-Origin` и не отдал ответ JS.

CORS (Cross-Origin Resource Sharing) — способ сервера ослабить SOP. Сервер пишет в ответ заголовки, и по ним браузер решает, каким origin-ам можно прочитать ответ. Заголовок `Origin` в запрос браузер ставит сам.

## What CORS Does Not Protect

**Мы закрыли API через CORS. Теперь чужие не смогут его вызывать?**

Смогут. CORS применяют только браузеры. `curl`, Fiddler или `HttpClient` в соседнем сервисе получают ответ независимо от CORS. Каждый запрос всё равно проходит [[Authentication]] и [[Authorization]].

Microsoft прямо пишет: CORS — не security feature, и API не становится безопаснее, когда его включают. Нет политики — это самое строгое состояние, а не открытое.

Запрос, похожий на отправку формы, доходит до сервера и выполняется без CORS-разрешения. Браузер блокирует только чтение ответа. Поэтому CORS не остановит cross-site `POST` формы, который меняет данные. Это CSRF, от него защищают anti-forgery токены и `SameSite` cookie: см. [[Security/WebSecurity/Web Application Security|Web Application Security]] и [[OWASP Top 10]].

CORS — и не защита от XSS. Скрипт, внедрённый в ваш сайт, может отправить украденные данные на CORS-сайт атакующего.

## Simple Requests and Preflight

**Почему `GET` уходит сразу, а `POST` с JSON сначала шлёт `OPTIONS`?**

Браузер делит запросы на два вида. Simple request выглядит как отправка HTML-формы. Для него должны выполняться все условия сразу:

- метод `GET`, `HEAD` или `POST`;
- вручную заданы только safelisted-заголовки: `Accept`, `Accept-Language`, `Content-Language`, `Content-Type`, `Range`;
- `Content-Type` только `application/x-www-form-urlencoded`, `multipart/form-data` или `text/plain`.

Simple request уходит сразу, с заголовком `Origin`. `Access-Control-Allow-Origin` браузер проверяет уже в ответе.

Для любого другого запроса браузер сначала шлёт preflight. `POST /orders` с `Content-Type: application/json` и `X-Correlation-Id` нарушает два условия. Preflight — это `OPTIONS` с `Origin`, `Access-Control-Request-Method` и `Access-Control-Request-Headers`. Cookie в нём не бывает никогда.

Сервер отвечает `Access-Control-Allow-Origin`, `-Allow-Methods` и `-Allow-Headers`. Если метод и заголовки разрешены, браузер шлёт настоящий запрос. Если нет, настоящий запрос не уходит вообще.

Preflight — лишний round-trip. `Access-Control-Max-Age` разрешает браузеру кэшировать его результат. Без заголовка кэш живёт 5 секунд; Chromium ограничивает его 2 часами, Firefox — 24 часами.

Так выглядит `POST /orders` из SPA:

```mermaid
sequenceDiagram
    participant B as Browser (shop.example.com)
    participant A as OrdersApi (api.shop.example.com)
    B->>A: OPTIONS /orders<br/>Origin, Access-Control-Request-Method: POST<br/>Access-Control-Request-Headers: content-type, x-correlation-id
    A-->>B: 204 No Content<br/>Access-Control-Allow-Origin: https://shop.example.com<br/>Allow-Methods, Allow-Headers
    Note over B: метод и заголовки разрешены
    B->>A: POST /orders (JSON, Origin)
    A-->>B: 201 Created<br/>Access-Control-Allow-Origin: https://shop.example.com
    Note over B: JS получает ответ
```

Bearer-токен в `Authorization` тоже вызывает preflight. Сырой `Access-Control-Allow-Headers: *` его не покрывает. В ASP.NET Core `AllowAnyHeader()` возвращает запрошенные заголовки и работает, но явный `WithHeaders("Authorization", …)` уже.

## CORS Policies in ASP.NET Core

**Как разрешить только наш фронтенд и только нужные методы?**

Policy — именованный allow-list: origin-ы, методы, заголовки. Её регистрируют в `AddCors` и применяют глобально через `app.UseCors("Storefront")` или к endpoint через `RequireCors`. Origin-ы берут из конфигурации: у dev и prod они разные ([[Configuration and Options]]).

Policy `Storefront` для двух endpoint-ов `OrdersApi`:

```csharp
string[] storefrontOrigins = builder.Configuration
    .GetSection("Cors:StorefrontOrigins").Get<string[]>() ?? [];   // "https://shop.example.com"

builder.Services.AddCors(options =>
    options.AddPolicy("Storefront", policy => policy
        .WithOrigins(storefrontOrigins)
        .WithMethods("GET", "POST")
        .WithHeaders("Content-Type", "X-Correlation-Id")));

var app = builder.Build();
app.UseRouting();
app.UseCors();   // default policy нет: CORS включён только там, где RequireCors

app.MapGet("/orders", (OrderService orders) => orders.GetForCurrentUserAsync())
   .RequireCors("Storefront");
app.MapPost("/orders", (CreateOrderRequest request, OrderService orders) => orders.CreateAsync(request))
   .RequireCors("Storefront");
```

Без default policy `app.UseCors()` сам CORS не включает: cross-origin запросы примут только endpoint-ы с `RequireCors`. У контроллеров ту же роль играет `[EnableCors("Storefront")]`. `[DisableCors]` выключает CORS, включённый через `[EnableCors]`, но не через `RequireCors`.

На preflight к `/orders` отвечает сама CORS middleware. Она пишет CORS-заголовки, ставит 204 и не вызывает следующий шаг pipeline, поэтому endpoint для `OPTIONS` не выполняется.

Две детали ломают совпадение. Origin в `WithOrigins` пишут без слеша в конце: `"https://shop.example.com/"` не совпадёт никогда. Заголовок, которого нет в `WithHeaders`, ломает preflight: ответ перечисляет только разрешённые заголовки, браузер видит, что `x-correlation-id` в нём нет, и настоящий запрос не отправляет.

`AllowAnyOrigin()` отдаёт `Access-Control-Allow-Origin: *`. Это годится для публичного API только на чтение и без cookie. В остальных случаях это небезопасно: запросы к API сможет делать любой сайт.

## Credentials and Wildcards

**Фронтенд ходит с cookie. Почему `AllowAnyOrigin().AllowCredentials()` не работает и чем опасен обходной путь?**

По умолчанию браузер не отправляет на чужой origin credentials: cookie и данные HTTP authentication. Включить их должны обе стороны. Клиент пишет `credentials: 'include'`, сервер вызывает `AllowCredentials()` и отвечает `Access-Control-Allow-Credentials: true`. Без этого заголовка браузер не отдаст ответ JS.

С credentials спецификация запрещает `Access-Control-Allow-Origin: *`: сервер возвращает один конкретный origin. ASP.NET Core проверяет это сам: `AllowAnyOrigin()` вместе с `AllowCredentials()` бросает `InvalidOperationException`, когда policy собирается.

Обходной путь — `SetIsOriginAllowed(_ => true)`. ASP.NET Core копирует `Origin` запроса в `Access-Control-Allow-Origin` и добавляет `Access-Control-Allow-Credentials: true`. Теперь `evil.example` читает `/orders` залогиненного пользователя. Microsoft прямо называет эту конфигурацию небезопасной.

Разница в одной строке:

```csharp
// ❌ BAD: Origin любого сайта уходит обратно вместе с Allow-Credentials: true
policy.SetIsOriginAllowed(_ => true).AllowCredentials();

// ✅ GOOD: cookie принимаются только от нашего фронтенда
policy.WithOrigins("https://shop.example.com").AllowCredentials();
```

Уйдёт ли cookie с `evil.example`, решает её `SameSite`. Site — это registrable domain (`example.com`), поддомены — один site. `evil.example` — другой site: cookie со `Strict` не уйдёт, cookie с `SameSite=None; Secure` уйдёт. `shop.example.com` и `api.shop.example.com` — разные origin-ы, но один site, поэтому наш SPA это ограничение не задевает.

Для поддоменов есть встроенная проверка: `WithOrigins("https://*.shop.example.com").SetIsOriginAllowedToAllowWildcardSubdomains()`. Самописная проверка `origin.EndsWith("shop.example.com")` пропустит `https://evilshop.example.com`.

## Middleware Order

**Preflight падает, и браузер пишет CORS error. Где ошибка?**

Часто в порядке middleware. `UseCors` стоит после `UseRouting` и до `UseAuthentication`, `UseAuthorization`, `UseResponseCaching` и `UseOutputCache`. Весь порядок — в [[Middleware Pipeline]].

После `UseRouting` — потому что `RequireCors` и `[EnableCors]` хранятся в метаданных endpoint-а. CORS middleware читает их у endpoint-а, который уже выбрал routing.

До authorization — потому что preflight идёт без cookie. Если authorization стоит раньше и endpoint требует пользователя, она вероятно отклонит preflight до CORS. У bearer-схемы это 401, у cookie-схемы может быть redirect на login. CORS-заголовков в таком ответе нет, и браузер показывает CORS error вместо настоящей причины. Когда `UseCors` стоит раньше, CORS middleware сама отвечает на preflight кодом 204.

JS при этом видит только факт ошибки, без статуса и причины:

```csharp
// ❌ BAD: preflight без cookie и токена отклоняет authorization, CORS-заголовков в ответе нет
app.UseRouting();
app.UseAuthentication();
app.UseAuthorization();
app.UseCors();

// ✅ GOOD: CORS отвечает на preflight сам, до authorization он не доходит
app.UseRouting();
app.UseCors();
app.UseAuthentication();
app.UseAuthorization();
```

## Pitfalls & Trade-offs

1. **Origin отражается с credentials вручную.** Своя middleware копирует `Origin` в ответ и ставит `Allow-Credentials`. Встроенная проверка wildcard + credentials такой код не видит.
   ```csharp
   // ❌ BAD: любой сайт читает ответы с cookie пользователя
   context.Response.Headers.AccessControlAllowOrigin = context.Request.Headers.Origin;
   context.Response.Headers.AccessControlAllowCredentials = "true";
   ```
   Страница `evil.example` вызывает `fetch(".../orders", { credentials: "include" })` и получает заказы пользователя, если его cookie ушла.
2. **CORS вместо авторизации.** Внутренний admin API оставили без `[Authorize]`: «CORS пускает только admin SPA». Скрипт с `HttpClient` или Postman вызывает `DELETE /admin/orders/{id}` напрямую, CORS для них не существует.
3. **Origin не совпадает строкой.** В `appsettings.Development.json` есть `http://localhost:5173`, а в prod-конфиге origin-а нет, он записан со слешем или с `http`. Симптом: локально всё работает, после деплоя CORS error на каждом запросе.
4. **Чинят по тексту консоли.** Сообщение «No 'Access-Control-Allow-Origin' header is present» выглядит как проблема policy. Разработчик добавляет origin-ы, хотя preflight отклонила authorization (см. Middleware Order). Начинать надо со статуса строки `OPTIONS` во вкладке Network и с лога сервера.
5. **Redirect на HTTPS.** `UseHttpsRedirection` перенаправляет preflight с `http://`, и браузер падает с `ERR_INVALID_REDIRECT`. API лучше отклонять HTTP, а не перенаправлять.
6. **Один origin через reverse proxy или BFF против CORS.** SPA на `shop.example.com`, API на `shop.example.com/api` через gateway: preflight-ов и CORS-политики нет. Платите лишним hop-ом через proxy и связанным деплоем фронтенда и API. CORS оставляет их раздельными: платите round-trip-ом preflight-а (его кэширует `SetPreflightMaxAge`) и политикой, которую поддерживают для каждого окружения.

## In Production

**Симптом.** После релиза каждый `POST /orders` из SPA падает с CORS error. `GET /orders` с cookie работает. В релиз добавили fallback authorization policy: каждый endpoint требует залогиненного пользователя.

**Ложный fix.** Разработчик ставит `AllowAnyOrigin().AllowCredentials()` — policy при сборке бросает `InvalidOperationException`. Тогда он пишет `SetIsOriginAllowed(_ => true)`. `POST` падает как прежде, а `/orders` теперь читает любой сайт.

**Причина.** `GET` — simple request: preflight нет, cookie проходит authorization. `POST` с JSON сначала шлёт preflight, а в нём cookie нет. `UseCors` стоит после `UseAuthorization`, и fallback policy отклоняет preflight раньше, чем CORS ответит. Это вывод из порядка pipeline: точный ответ (401 или redirect на login) зависит от схемы аутентификации.

Fix: вернуть allow-list и поднять `UseCors` выше authorization.

```csharp
builder.Services.AddAuthorization(options =>
    options.FallbackPolicy = new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser()   // новое в релизе: все endpoint-ы требуют пользователя
        .Build());

builder.Services.AddCors(options =>
    options.AddPolicy("Storefront", policy => policy
        // ❌ BAD, «быстрый fix»: .SetIsOriginAllowed(_ => true) — отражает любой Origin с cookie
        .WithOrigins("https://shop.example.com")   // ✅ GOOD: точный allow-list
        .WithMethods("GET", "POST")
        .WithHeaders("Content-Type", "X-Correlation-Id")
        .AllowCredentials()));

var app = builder.Build();
app.UseRouting();
app.UseCors("Storefront");   // ✅ было после UseAuthorization: preflight не доходил до CORS
app.UseAuthentication();
app.UseAuthorization();
```

**Урок.** CORS error в консоли — это симптом, а не диагноз. Строка `OPTIONS` в Network и лог сервера показывают, кто на самом деле отклонил запрос.

## Questions

> [!qard]- Что такое CORS и от чего он защищает? Кто его применяет — сервер или браузер?
> CORS — opt-in сервера: заголовки `Access-Control-*` разрешают браузеру отдать ответ скрипту с другого origin.
> Сервер выполняет запрос в любом случае, а проверяет заголовки и прячет ответ браузер.
> Защищает он данные пользователя: чужая страница не прочитает их через его браузер. От вызовов API вне браузера CORS не защищает.

> [!qard]- Когда браузер отправляет preflight-запрос и что в нём?
> Когда запрос не simple: метод не `GET`/`HEAD`/`POST`, есть заголовок вне safelist (`Authorization`, свой `X-*`) или `Content-Type` вроде `application/json`.
> Preflight — `OPTIONS` с `Origin` и `Access-Control-Request-Method`/`-Headers`, без cookie.
> Не подошёл ответ — настоящий запрос не уходит. Цена — лишний round-trip, его снижает `Access-Control-Max-Age`, но браузер ограничивает срок кэша.

> [!qard]- Почему нельзя `Access-Control-Allow-Origin: *` вместе с credentials и что не так с `SetIsOriginAllowed(_ => true)`?
> Спецификация запрещает `*` с credentials: ответ с cookie пользователя можно отдать только названному origin.
> ASP.NET Core на `AllowAnyOrigin().AllowCredentials()` бросает `InvalidOperationException`.
> `SetIsOriginAllowed(_ => true)` обходит проверку: любой `Origin` возвращается обратно, и любой сайт читает данные залогиненного пользователя. Правильно — явный allow-list или `SetIsOriginAllowedToAllowWildcardSubdomains`.

> [!qard]- Защищает ли CORS от CSRF или от вызова API через `curl`?
> Нет. `curl` и серверные клиенты CORS игнорируют, доступ закрывают authentication и authorization.
> Запрос, похожий на форму, сервер выполнит и без CORS-разрешения, браузер заблокирует только чтение ответа.
> От CSRF защищают anti-forgery токены и `SameSite` cookie. CORS только ослабляет SOP.

> [!qard]- Где `UseCors` стоит в pipeline и что сломается, если поставить его после `UseAuthorization`?
> После `UseRouting` (нужны метаданные endpoint-а) и до `UseAuthentication`/`UseAuthorization`.
> Preflight идёт без credentials. Если authorization требует пользователя, она отклонит `OPTIONS` раньше CORS, и ответ уйдёт без CORS-заголовков.
> Браузер покажет CORS error, хотя policy верная, а настоящую причину видно только в Network и логах.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Middleware Pipeline]]
- [[Authentication]]
- [[Authorization]]
- [[Configuration and Options]]
- [[HTTP Semantics]]
- [[Security/WebSecurity/Web Application Security|Web Application Security]]
- [[OWASP Top 10]]

## References

- [Enable Cross-Origin Requests (CORS) in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/cors?view=aspnetcore-10.0)
- [ASP.NET Core Middleware — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/?view=aspnetcore-10.0)
- [Fetch Standard — WHATWG](https://fetch.spec.whatwg.org/)
- [Cross-Origin Resource Sharing (CORS) — MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS)
- [Same-origin policy — MDN](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy)
- [Access-Control-Max-Age — MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Max-Age)
- [Using HTTP cookies — MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies)
- [CorsService.cs — dotnet/aspnetcore](https://raw.githubusercontent.com/dotnet/aspnetcore/main/src/Middleware/CORS/src/Infrastructure/CorsService.cs)
