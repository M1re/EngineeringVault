---
publish: true
title: OAuth 2.0 and OpenID Connect
created: 2026-12-10
modified: 2026-12-15T14:59:59.207Z
published: 2026-12-15T14:59:59.207Z
tags:
  - oauth
  - openid-connect
  - authentication
  - authorization
summary: OAuth 2.0 даёт приложению ограниченный доступ к API без пароля пользователя, а OpenID Connect добавляет поверх него login через ID token.
status: done
order: 3
---

> [!summary]
> OAuth 2.0 — framework для delegated authorization: пользователь разрешает приложению ходить в API от своего имени, с ограниченным scope и без пароля. OpenID Connect (OIDC) — слой аутентификации поверх него: тот же code flow плюс ID token, который говорит приложению, кто вошёл.
> На этом стоят «Войти через …», SPA, мобильные приложения и вызовы между сервисами.

## Delegated Access

«Зачем вообще OAuth, если можно просто попросить у пользователя логин и пароль?»

Authentication отвечает на вопрос «кто ты», authorization — на вопрос «что тебе можно».

Приложение для отслеживания заказов хочет читать данные пользователя в другом сервисе. Если отдать ему пароль, оно получит полный и бессрочный доступ, который нельзя ограничить или отозвать отдельно.

OAuth 2.0 (RFC 6749, 2012) — framework для delegated authorization. Пользователь разрешает client действовать от своего имени: права ограничены scope, срок — временем жизни токена, пароль client не видит.

Аналогия — ключ-карта отеля: открывает конкретные двери до даты выезда, паспорт не нужен. Здесь карта — access token от authorization server.

OAuth отвечает на вопрос «что этому client можно», а не «кто пользователь».

## Roles

«Назови участников OAuth-потока. Кто кому выдаёт токен?»

| Роль | Что делает | В нашем магазине |
|---|---|---|
| Resource owner | Владеет данными, даёт согласие | Покупатель |
| Client | Хочет доступ к API от имени пользователя или своего | `Shop.Web`, его SPA, `PaymentsReconciliationWorker` |
| Authorization server | Логинит пользователя, выдаёт токены | Keycloak, Entra ID, Duende IdentityServer |
| Resource server | API, который принимает токены | `Orders API`, `Payments API` |

Clients бывают двух видов. Confidential client умеет хранить secret: серверное web-приложение, worker. Public client не умеет: SPA, мобильное и desktop-приложение. Всё, что отдано на устройство пользователя, можно прочитать.

Authorization server и resource server часто разные сервисы. `Orders API` доверяет подписи authorization server, а не client, который принёс токен.

## Authorization Code Flow with PKCE

«Пройди по шагам, что происходит, когда пользователь жмёт "Войти через …"».

Front channel — путь через браузер: параметры едут в URL и оседают в истории браузера и в логах. Back channel — прямой HTTPS-запрос с сервера на сервер, браузер его не видит.

Шаги потока:

1. `Shop.Web` генерирует случайный `code_verifier` длиной 43–128 символов, считает из него `code_challenge` и создаёт `state`.
2. Браузер уходит редиректом на `/authorize` с `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge` и `code_challenge_method=S256`.
3. Пользователь логинится на authorization server и даёт consent.
4. Authorization server редиректит браузер обратно на `redirect_uri` с `code`.
5. `Shop.Web` по back channel отправляет на `/token` `code` и `code_verifier` (confidential client добавляет secret) и получает токены.

На схеме главное — стрелка `POST /token`: её отправляет `Shop.Web` напрямую, браузер в ней не участвует.

```mermaid
sequenceDiagram
    participant U as User + Browser
    participant W as Shop.Web
    participant AS as Authorization Server
    participant API as Orders API
    U->>W: Клик «Войти»
    W->>W: code_verifier, code_challenge, state
    W-->>U: 302 на /authorize с code_challenge и state
    U->>AS: GET /authorize
    AS->>U: Login + consent
    AS-->>U: 302 на redirect_uri с code и state
    U->>W: GET /signin-oidc с code и state
    W->>AS: POST /token: code + code_verifier
    AS-->>W: access_token, id_token, refresh_token
    W->>API: GET /orders, Authorization: Bearer
```

Почему в redirect едет code, а не сам токен? URL утекает, а code сам по себе ничего не открывает. Он живёт недолго (RFC рекомендует максимум 10 минут) и одноразовый: повторное использование сервер обязан отклонить и по возможности отозвать токены, уже выданные по этому code.

PKCE (RFC 7636) закрывает оставшуюся дыру: code всё равно может утечь. Verifier никогда не идёт через front channel. При `S256` сервер считает `BASE64URL(SHA256(code_verifier))` и сравнивает с challenge из `/authorize`. Public client: украденный code без verifier на `/token` не обменять. Confidential client атакуют иначе — code injection: атакующий начинает свой login в `Shop.Web` и подставляет в свой redirect чужой code; `Shop.Web` меняет его своим secret. PKCE ломает это: verifier из сессии атакующего не совпадает с challenge жертвы (RFC 9700 §4.5).

Client, который умеет `S256`, обязан его использовать; без `code_challenge_method` метод считается `plain`. RFC 9700 (Security BCP, 2025) требует PKCE от public clients и рекомендует confidential clients.

`redirect_uri` сравнивается с зарегистрированным посимвольно, кроме порта в localhost redirect у native-приложений. `state` связывает ответ с запросом client и защищает redirect от CSRF. RFC 6749 велит (SHOULD) использовать его против CSRF, а RFC 9700 разрешает опереться на CSRF-защиту от PKCE.

На wire это два запроса: `code_challenge` едет в URL через браузер, `code_verifier` — только в теле `POST` от сервера.

```http
# Front channel: браузер несёт это в URL. Challenge виден всем, verifier здесь нет.
GET /authorize?response_type=code&client_id=shop-web&redirect_uri=https%3A%2F%2Fshop.example%2Fsignin-oidc&scope=openid%20orders.read&state=af0ifjsldkj&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256
Host: auth.shop.example

###

# Back channel: Shop.Web шлёт это сам, без браузера. Verifier появляется только здесь.
# Confidential client добавляет свой secret (здесь — Basic-заголовок).
POST /token
Host: auth.shop.example
Authorization: Basic <client_id:client_secret в base64>
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&code=SplxlOBeZQQYbYS6WxSbIA&redirect_uri=https%3A%2F%2Fshop.example%2Fsignin-oidc&code_verifier=dBjftJeZ4CVP-mJ92K1RW7RNAiI5CWLM3t8hqwTb8yE
```

## Client Credentials

«Как фоновый сервис без пользователя получает токен для чужого API?»

Здесь нет ни пользователя, ни браузера. `PaymentsReconciliationWorker` шлёт на `/token` `grant_type=client_credentials`, свои credentials и scope `payments.read`. В ответ приходит access token, выданный самому сервису.

Refresh token в этом ответе быть не должно. Токен истёк — сервис просто запрашивает новый. До истечения токен держат в кэше: `expires_in` в ответе — его время жизни в секундах.

mTLS, managed identity и workload identity — в [[Service-to-Service Auth]].

## Deprecated Flows

«Почему implicit flow больше не используют? Что делать SPA?»

Implicit flow (`response_type=token`) отдаёт access token прямо во fragment redirect URI, без refresh token. Токен оказывается на front channel: в истории браузера и в любом JS на странице. RFC 9700: clients SHOULD NOT использовать implicit.

Password grant (Resource Owner Password Credentials) отдаёт client логин и пароль пользователя — ровно то, от чего OAuth уводил. RFC 9700: MUST NOT. OAuth 2.1 собирает эти правила в одну спеку, но пока это draft, а не RFC.

У SPA два пути. Первый — code flow + PKCE как public client; запрос к `/token` с другого origin требует [[CORS]]. Второй — BFF (Backend for Frontend): сервер проходит code flow и хранит токены, а браузер получает только HttpOnly cookie.

## Access Token vs ID Token

«В чём разница между access token и ID token? Какой отправлять в API?»

| | Access token | ID token |
|---|---|---|
| Назначение | Доступ к API | Факт аутентификации |
| Audience (`aud`) | API: `Orders API` | Client: `Shop.Web` |
| Формат | OAuth не фиксирует: JWT (RFC 9068) или opaque | Всегда JWT |
| Кто читает | Resource server; client внутрь не заглядывает | Client проверяет сам |
| Куда идёт | `Authorization: Bearer` в API | Остаётся в client |

Правило: API принимает только access token, выданный для него. ID token в заголовке `Authorization` — баг: его `aud` — client, а не API.

Refresh token ходит только на `/token` за новым access token, в API его не отправляют. У public client refresh token обязан быть одноразовым (rotation) или привязанным к ключу client (DPoP/mTLS). Устройство JWT и чек-лист валидации — в [[JWT]].

## Scopes vs Claims

«Scope и claim — это одно и то же? А role?»

Scope — то, что **client** запросил, а пользователь разрешил: `orders.read`. Это потолок того, что client может делать от имени пользователя.

Claim — утверждение о subject внутри токена: `sub`, `email`, `role`. Role — просто один из claims.

API проверяет оба слоя. Чтобы изменить заказ, нужен scope `orders.write` в токене и право этого пользователя на этот заказ. Client с `orders.write` не даёт покупателю редактировать чужой заказ.

Стандартные scopes OIDC (`profile`, `email`, `address`, `phone`) запрашивают наборы claims: `email` даёт `email` и `email_verified`. Проверку scope в policy ASP.NET Core разбирает [[Authorization]].

## What OIDC Adds

«Что OpenID Connect добавляет поверх OAuth 2.0?»

OIDC — identity layer поверх OAuth. Поток тот же, но в запросе обязателен scope `openid`, а в ответе `/token` появляется `id_token`.

ID token — JWT с обязательными `iss`, `sub`, `aud`, `exp`, `iat`. `sub` уникален в пределах issuer и не переназначается, поэтому ключ пользователя в своей базе — пара `iss` + `sub`, а не email.

`nonce` связывает ID token с сессией client, которая начала login. В code flow параметр опционален; если `nonce` есть в ID token, client обязан сверить его с отправленным.

Discovery-документ по адресу issuer + `/.well-known/openid-configuration` перечисляет endpoints, включая `jwks_uri` с ключами подписи. Поэтому client и API настраиваются по одному URL issuer.

## OIDC in ASP.NET Core

«Как сделать login через внешнего провайдера в ASP.NET Core web-приложении?»

Серверное web-приложение — это cookie-сессия плюс OIDC handler для challenge. Handler проходит code flow, проверяет ID token и логинит пользователя в cookie. `ResponseType` по умолчанию `id_token`, поэтому `code` задают явно; `UsePkce` по умолчанию `true` и работает только с `code`.

```csharp
builder.Services
    .AddAuthentication(options =>
    {
        // Сессия пользователя живёт в cookie.
        options.DefaultScheme = CookieAuthenticationDefaults.AuthenticationScheme;
        // Cookie нет → challenge уводит браузер на провайдера.
        options.DefaultChallengeScheme = OpenIdConnectDefaults.AuthenticationScheme;
    })
    .AddCookie()
    .AddOpenIdConnect(options =>
    {
        options.Authority = builder.Configuration["Auth:Authority"]; // discovery читается отсюда
        options.ClientId = builder.Configuration["Auth:ClientId"];
        options.ClientSecret = builder.Configuration["Auth:ClientSecret"]; // из secrets, не литерал
        options.ResponseType = "code"; // по умолчанию id_token; PKCE включится только с code
        options.Scope.Add("orders.read"); // openid и profile уже добавлены
        options.SaveTokens = true;
    });
```

`openid` и `profile` handler добавляет в `Scope` сам. `SaveTokens = true` сохраняет access и refresh token в AuthenticationProperties, то есть в auth cookie; по умолчанию он `false`, чтобы cookie не разрасталась. Сторона API (`AddJwtBearer`) и схемы — в [[Authentication]].

## Pitfalls & Trade-offs

1. **Access token как доказательство login.** `Shop.Web` логинит пользователя по любому валидному access token провайдера, например проверяя его через UserInfo endpoint.
   Атакующий берёт токен, который пользователь выдал его собственному приложению, и подсовывает в `Shop.Web`.
   RFC 9700 называет это access token injection: в чистом OAuth такую атаку не обнаружить.
   Login — только по ID token, у которого `aud` равен своему `client_id`.
2. **Нестрогое сравнение `redirect_uri`.** Зарегистрирован `https://shop.example/*`, а на домене есть open redirect `/go?to=`.
   Атакующий собирает ссылку на `/authorize` с `redirect_uri=https://shop.example/go?to=https://evil.example`.
   Code через этот redirect уходит на его сервер. Защита — exact match на стороне authorization server.
3. **Токены в `localStorage` у SPA.** Любой XSS читает их и отправляет атакующему, а bearer token работает у любого, кто его держит.
   BFF убирает токены из браузера. Цена: ещё один серверный компонент, сессия в cookie и CSRF-защита этой cookie.
4. **Время жизни access token.** Короткий срок — больше запросов к `/token` и логика refresh в каждом client.
   Длинный срок — украденный JWT работает до `exp`: self-contained токен не отозвать без дополнительной инфраструктуры ([[JWT]]).
   Универсального числа нет; срок выбирают по цене утечки.
5. **Один scope на всё.** Все clients получают scope `api`, и токен read-only виджета с витрины умеет создавать заказы.
   Выигрыш — простая настройка. Цена — blast radius утечки: каждому client нужен свой минимальный scope.

## In Production

`PaymentsReconciliationWorker` перед каждым вызовом `Payments API` запрашивал новый client-credentials токен. Ночью батч вырос, authorization server начал отвечать 429 и тормозить. Job не уложился в своё окно, а login в других приложениях замедлился: authorization server у них общий.

Фикс — кэшировать токен до момента чуть раньше истечения и подставлять его в `DelegatingHandler`, зарегистрированный через [[HttpClient Factory]]. Кэш живёт в singleton: handlers фабрика периодически пересоздаёт, и поле внутри handler потерялось бы.

Общие типы, которые используют обе версии: ответ `/token` и клиент, который его запрашивает.

```csharp
public sealed record TokenResponse(
    [property: JsonPropertyName("access_token")] string AccessToken,
    [property: JsonPropertyName("expires_in")] int ExpiresIn);

public interface IPaymentsTokenClient
{
    // POST /token: grant_type=client_credentials, scope=payments.read
    Task<TokenResponse> RequestAsync(CancellationToken ct);
}
```

Плохая версия ходит в `/token` на каждый запрос.

```csharp
// ❌ BAD: каждый HTTP-вызов в Payments API = ещё один запрос в /token
public sealed class PaymentsAuthHandler(IPaymentsTokenClient tokens) : DelegatingHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request, CancellationToken ct)
    {
        var token = await tokens.RequestAsync(ct);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token.AccessToken);
        return await base.SendAsync(request, ct);
    }
}
```

Хорошая версия берёт токен из singleton-кэша и обновляет его под `SemaphoreSlim`.

```csharp
// ✅ GOOD: один токен на все вызовы, пока не истёк (минус запас)
public sealed class PaymentsTokenCache(IPaymentsTokenClient tokens, TimeProvider clock)
{
    private static readonly TimeSpan SafetyMargin = TimeSpan.FromSeconds(30);
    private readonly SemaphoreSlim _refreshLock = new(1, 1);
    private volatile CachedToken? _current;

    public async Task<string> GetAsync(CancellationToken ct)
    {
        // Быстрый путь: токен есть и ещё жив — /token не вызываем.
        var cached = _current;
        if (cached is not null && clock.GetUtcNow() < cached.RefreshAt) return cached.Value;

        await _refreshLock.WaitAsync(ct);
        try
        {
            // Пока ждали lock, другой запрос мог уже обновить токен.
            cached = _current;
            if (cached is null || clock.GetUtcNow() >= cached.RefreshAt)
            {
                var response = await tokens.RequestAsync(ct);
                var refreshAt = clock.GetUtcNow().AddSeconds(response.ExpiresIn) - SafetyMargin;
                _current = cached = new CachedToken(response.AccessToken, refreshAt);
            }
            return cached.Value;
        }
        finally
        {
            _refreshLock.Release();
        }
    }

    private sealed record CachedToken(string Value, DateTimeOffset RefreshAt);
}

public sealed class PaymentsAuthHandler(PaymentsTokenCache cache) : DelegatingHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request, CancellationToken ct)
    {
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await cache.GetAsync(ct));
        return await base.SendAsync(request, ct);
    }
}

// Регистрация: кэш — singleton, handler — transient в pipeline HttpClient.
builder.Services.AddSingleton<PaymentsTokenCache>();
builder.Services.AddTransient<PaymentsAuthHandler>();
builder.Services.AddHttpClient("Payments").AddHttpMessageHandler<PaymentsAuthHandler>();
```

После фикса запрос к `/token` идёт один раз за время жизни токена, а не на каждый вызов. Готовое решение — `Duende.AccessTokenManagement` (Apache 2.0): библиотека автоматизирует получение и управление временем жизни client-credentials токенов для `HttpClient`.

## Questions

> [!qard]- Чем OAuth 2.0 отличается от OpenID Connect?
> OAuth даёт client право ходить в API от имени пользователя, но не сообщает client, кто этот пользователь.
> OIDC работает внутри того же потока: scope `openid`, ID token, адресованный самому client, и discovery.
> Поэтому «Войти через …» — это OIDC, а вызов чужого API от имени пользователя — OAuth; часто оба в одном login.

> [!qard]- Почему для браузера и мобильных используют authorization code + PKCE, а не implicit? Зачем PKCE, если у сервера есть client secret?
> Implicit кладёт сам токен в URL; code flow кладёт туда только короткоживущий одноразовый code, а токены забирает по back channel.
> PKCE доказывает, что code меняет тот же экземпляр client, который начал поток: verifier знает только он.
> У public client secret не секрет. У confidential secret подтверждает приложение, но не конкретный login-запрос, поэтому PKCE рекомендован и ему.

> [!qard]- Access token vs ID token: что отправить в Orders API и почему?
> Access token: он выписан для API и несёт scopes.
> ID token адресован client, и API отвергнет его по `aud`.
> Client не разбирает access token: провайдер вправе поменять его формат, например на opaque, и client не должен от этого сломаться.

> [!qard]- Scope, claim и role — в чём разница, и что проверяет API?
> Scope ограничивает client, claims описывают пользователя, role — один из claims.
> API проверяет, может ли этот client делать операцию и может ли этот пользователь трогать этот конкретный заказ.
> Один только scope пропустит покупателя к чужому заказу; одна только role пропустит любое приложение, которому пользователь выдал токен.

> [!qard]- Как фоновый сервис без пользователя получает токен, и что с ним делать между вызовами?
> Client credentials: `POST /token` со своими credentials, без браузера и обычно без refresh token.
> Токен кэшируют и переиспользуют, обновляя чуть раньше `expires_in`, под одним lock на все потоки.
> Без кэша каждый вызов становится двумя, и authorization server начинает отвечать 429 и тормозит login у всех; альтернативы secret — в [[Service-to-Service Auth]].

## Related

- [[Security/WebSecurity/index|Web Application Security]]
- [[JWT]]
- [[Authentication]]
- [[Authorization]]
- [[Service-to-Service Auth]]
- [[CORS]]
- [[HttpClient Factory]]
- [[OWASP Top 10]]

## References

- [RFC 6749: The OAuth 2.0 Authorization Framework](https://www.rfc-editor.org/rfc/rfc6749)
- [RFC 6750: Bearer Token Usage](https://www.rfc-editor.org/rfc/rfc6750)
- [RFC 7636: Proof Key for Code Exchange (PKCE)](https://www.rfc-editor.org/rfc/rfc7636)
- [RFC 9700: OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700)
- [RFC 9068: JWT Profile for OAuth 2.0 Access Tokens](https://www.rfc-editor.org/rfc/rfc9068)
- [OAuth 2.1 (IETF draft)](https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/)
- [OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html)
- [OpenID Connect Discovery 1.0](https://openid.net/specs/openid-connect-discovery-1_0.html)
- [oauth.net: User Authentication with OAuth 2.0](https://oauth.net/articles/authentication/)
- [ASP.NET Core 9.0 release notes: OpenID Connect](https://learn.microsoft.com/en-us/aspnet/core/release-notes/aspnetcore-9.0)
- [OpenIdConnectOptions.UsePkce](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.authentication.openidconnect.openidconnectoptions.usepkce)
- [Duende.AccessTokenManagement](https://docs.duendesoftware.com/accesstokenmanagement/)
