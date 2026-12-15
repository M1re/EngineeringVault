---
publish: true
title: JWT
created: 2026-12-10
modified: 2026-12-15T15:00:01.843Z
published: 2026-12-15T15:00:01.843Z
tags:
  - jwt
  - authentication
  - tokens
  - web-security
summary: JWT — подписанный JSON с claims, который любой сервис проверяет без запроса в базу; цена — токен нельзя отозвать до exp, поэтому access token короткий, а к нему идёт refresh token.
status: done
order: 4
---

> [!summary]
> JWT — подписанный JSON с claims: любой сервис проверяет его подпись сам, без запроса в базу.
> Цена: токен нельзя отозвать до `exp`, поэтому access token живёт недолго, а продлевается через refresh token.
> Почему это важно: один выключенный флаг валидации пускает в API любого.

## Structure

Что внутри JWT и почему его можно прочитать на jwt.io без ключа?

JWT (JSON Web Token) — компактный способ передать claims между двумя сторонами. **Claim** — одно утверждение о субъекте: `sub: "user-42"`, `role: "customer"`.

Токен — три части в Base64url, склеенные точками: `header.payload.signature`. Padding `=` в конце отбрасывается. Base64url — кодировка, а не шифрование: декодирует её кто угодно, ключ не нужен.

Header говорит, как токен подписан: `alg` (алгоритм), `typ` (тип), `kid` (каким ключом). Payload несёт claims. Signature защищает первые две части от подделки.

Обычный JWT подписан (JWS), но не зашифрован: payload читает любой, у кого есть токен. Зашифрованный JWT (JWE) состоит из пяти частей и для access token встречается редко, он разобран в [[Encryption]].

Registered claims из RFC 7519:

| Claim | Что значит | Кто проверяет |
|---|---|---|
| `iss` | кто выпустил токен | API: совпадает с ожидаемым issuer-ом |
| `sub` | о ком токен (ID пользователя) | приложение берёт как user ID |
| `aud` | для каких сервисов токен | API: в списке есть его имя |
| `exp` | с этого момента токен не принимать | API |
| `nbf` | до этого момента токен не принимать | API |
| `iat` | когда выпущен | для аудита и политик возраста |
| `jti` | уникальный ID токена | denylist при отзыве |

Время в `exp`, `nbf`, `iat` — секунды от 1970-01-01 UTC. `aud` бывает строкой или массивом строк.

Так выглядят декодированные header и payload токена, который `auth.shop.example` выдал пользователю `user-42` для `orders-api`. Строку `"role": "customer"` видит любой, у кого есть токен: для этого не нужен ни ключ, ни сервер.

```json
{
  "header": {
    "alg": "RS256",
    "typ": "at+jwt",
    "kid": "2026-12"
  },
  "payload": {
    "iss": "https://auth.shop.example",
    "sub": "user-42",
    "aud": "orders-api",
    "iat": 1797328800,
    "exp": 1797329400,
    "jti": "9f1c2b7e-5d4a-4e7b-a1c3-2f8e6d0b4a91",
    "role": "customer"
  }
}
```

## Signing

HS256 или RS256 — что выбрать, если токен проверяют пять сервисов?

Подпись доказывает две вещи: токен выпустил issuer, и в нём не поменяли ни байта. Клиент заменил `"customer"` на `"admin"` — подпись больше не сходится, и API отклоняет токен.

HS256 — это HMAC: один общий секрет и подписывает, и проверяет. Значит, каждый сервис, который проверяет токены, может их и выпускать. Секрет утёк из `catalog-api` — атакующий выпускает токены для `payments-api`. HS256 подходит, только когда issuer и проверяющий — одно приложение.

RS256 и ES256 асимметричные. Private key есть только у auth server, им он подписывает. Сервисы держат public key и могут только проверять.

Issuer публикует public keys как JWKS (JSON Web Key Set) по адресу `jwks_uri` из OIDC discovery — документа `/.well-known/openid-configuration` с адресами issuer-а. Симметричный ключ туда класть нельзя. Header `kid` подсказывает, каким ключом подписан токен. Так ключ меняют без простоя: публикуют новый ключ, подписывают им, а старый убирают, когда истекли все токены со старой подписью.

JwtBearer с `Authority` сам скачивает metadata и ключи. Он обновляет их раз в 12 часов, а при незнакомом `kid` — сразу, но не чаще раза в 5 минут.

| | HS256 | RS256 | ES256 |
|---|---|---|---|
| Ключ | общий секрет от 256 бит | RSA от 2048 бит | ECDSA на кривой P-256 |
| Кто может выпустить токен | любой, кто проверяет | только владелец private key | только владелец private key |
| Размер подписи | 32 байта | около 256 байт при ключе 2048 бит | 64 байта |
| Где уместен | монолит: issuer = проверяющий | несколько сервисов | несколько сервисов, токен короче |

Путь токена от auth server до `orders-api`. У `orders-api` есть только public key, поэтому выпустить токен он не может.

```mermaid
sequenceDiagram
    participant Auth as auth.shop.example
    participant Client as Клиент
    participant Orders as orders-api
    Auth->>Client: JWT, подписан private key (kid=2026-12)
    Client->>Orders: Authorization: Bearer <JWT>
    Orders->>Auth: GET jwks_uri (один раз, дальше из кэша)
    Auth-->>Orders: JWKS: public keys с их kid
    Orders->>Orders: выбрать ключ по kid, проверить подпись
```

## Validation

Какие проверки сервер обязан сделать, прежде чем поверить токену?

Пока токен не проверен, его claims — просто текст от клиента. Сначала формат, `alg` и подпись; claims проверяют только после подписи, их порядок между собой не важен.

1. Разобрать три части. Битый формат — 401.
2. `alg` из header входит в allowlist сервера. Другой алгоритм — отказ до проверки подписи.
3. Подпись проверяется ключом, который сервер ждёт от своего issuer-а, а не ключом, на который указывает токен.
4. `iss` равен ожидаемому issuer-у.
5. `aud` содержит имя этого сервиса. Токен для `catalog-api` не открывает `payments-api`.
6. `typ` равен `at+jwt`: иначе ID token того же issuer-а сойдёт за access token.
7. `exp` и `nbf`: токен не истёк и уже действует, с небольшим допуском на расхождение часов.
8. Только теперь приложение читает claims.

Алгоритм выбирает сервер, а не токен. `alg: "none"` означает токен без подписи, и библиотека не должна принимать его по умолчанию. При algorithm confusion атакующий меняет `RS256` на `HS256`, и наивная библиотека проверяет HMAC, взяв public key как секрет. Public key знают все, поэтому атакующий подписывает этим «секретом» любой payload.

В Microsoft.IdentityModel проверки `iss`, `aud` и lifetime включены по умолчанию. Но `ValidIssuer` и `ValidAudience` по умолчанию `null`, их задают явно: `null` означает отказ, а не «пропустить»; опасен только `Validate* = false`. `typ` не проверяется, пока не задан `ValidTypes`.

`ClockSkew` по умолчанию 5 минут. Допуск применяется при проверке времени, поэтому токен принимается до `exp` + `ClockSkew`: 5-минутный токен живёт до 10 минут.

Параметры валидации в `orders-api`: вверху версия, скопированная «чтобы заработало на деве», внизу рабочая.

```csharp
// ❌ BAD: принимает токен любого issuer-а, для любого сервиса, хоть прошлогодний
var devParameters = new TokenValidationParameters
{
    ValidateIssuer = false,
    ValidateAudience = false,
    ValidateLifetime = false,
};

// ✅ GOOD: все проверки включены (это default), ожидаемые значения заданы
var parameters = new TokenValidationParameters
{
    ValidIssuer = "https://auth.shop.example",
    ValidAudience = "orders-api",
    ValidTypes = ["at+jwt"],
    ValidAlgorithms = [SecurityAlgorithms.RsaSha256], // "RS256" и только он: HS256 и none отклоняются
    ClockSkew = TimeSpan.FromSeconds(30),
    // Ключи не задаём руками: JwtBearer берёт их из JWKS issuer-а через Authority
};
```

## Stateless Sessions

Почему бы не положить всю сессию пользователя в JWT и выкинуть Redis?

Stateless значит: сервер ничего не хранит, всё нужное лежит в токене. Выигрыш реальный: нет похода в session store на каждый запрос, и любой инстанс обслуживает любой запрос.

Цена первая — устаревшие данные. Claims — snapshot на момент выдачи. С пользователя сняли роль `admin`, а токен говорит `admin` до `exp`.

Цена вторая — нет logout на сервере. Клиент удалил токен, но копия из лога прокси или у атакующего продолжает работать.

Цена третья — размер. Токен едет в каждом запросе, и корзина или список permissions в claims раздувают headers.

Правило: в JWT кладут identity и грубые роли, данные сессии остаются на сервере. Классические cookie-сессии разобраны в [[Authentication]].

## Revocation

Пользователя заблокировали. Как отозвать его JWT прямо сейчас?

By design — никак. API проверяет подпись и `exp` и никого не спрашивает.

Варианты, от дешёвого к дорогому:

1. Короткий `exp` (минуты) и отказ в следующем refresh. Пользователь теряет доступ, когда истечёт access token.
2. Denylist по `jti` в Redis. Запись живёт до `exp` токена, поэтому список маленький.
3. Версия токенов на пользователя. ASP.NET Core Identity так проверяет `SecurityStamp` для своих cookies. Для JWT такую проверку добавляют сами, например в `JwtBearerEvents.OnTokenValidated`.
4. Смена ключа подписи. Отзывает токены всех пользователей сразу.

Варианты 2 и 3 возвращают lookup на каждый запрос — то, от чего JWT избавлял. Поэтому их включают per endpoint: refund в `payments-api` проверяет denylist, чтение каталога — нет.

## Refresh Tokens

Зачем нужен refresh token, если есть access token?

Access token живёт коротко (на практике минуты), уходит в каждый API и не отзывается. Refresh token живёт долго, уходит только на auth server, и auth server может его отозвать.

Refresh token обычно делают opaque — случайной строкой без claims. Хорошая практика — хранить в базе только его hash: утечка таблицы не даёт рабочих токенов.

Rotation: каждый refresh возвращает новый refresh token, старый инвалидируется, а auth server помнит связь между ними. RFC 9700 требует для public clients (SPA, мобильное приложение — клиент, который не может хранить секрет) rotation или sender-constrained refresh tokens (привязанные к ключу клиента через DPoP или mTLS).

Reuse detection: старый токен пришёл снова — значит, его скопировали. Auth server не знает, кто его прислал, вор или клиент, поэтому RFC 9700 отзывает активный refresh token. На практике гасят всю цепочку от одного логина (её называют family): вор теряет доступ, пользователь логинится заново.

Как не отдавать refresh token в JavaScript браузера (BFF), разобрано в [[OAuth 2.0 and OpenID Connect]].

`RefreshTokenService` на `auth.shop.example`: первый обмен токена проходит, второй обмен того же токена гасит цепочку.

```csharp
public sealed class RefreshTokenService(IRefreshTokenStore store, ITokenIssuer issuer, TimeProvider clock)
{
    public async Task<TokenPair?> RefreshAsync(string presented, CancellationToken ct)
    {
        // В базе лежит только hash, поэтому ищем по hash.
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(presented)));
        RefreshToken? token = await store.FindByHashAsync(hash, ct);
        if (token is null || token.RevokedAt is not null)
            return null; // 401

        if (token.UsedAt is not null)
        {
            // Второй проход: токен уже обменяли, значит, его скопировали.
            // Кто прислал его сейчас, вор или клиент, не понять: гасим всю цепочку этого логина.
            await store.RevokeFamilyAsync(token.FamilyId, clock.GetUtcNow(), ct);
            return null; // 401: пользователь логинится заново
        }

        // Первый проход: обычный refresh. Старый токен помечаем использованным,
        // выдаём новый access и новый refresh в той же цепочке.
        token.UsedAt = clock.GetUtcNow();
        TokenPair pair = issuer.Issue(token.UserId, token.FamilyId);
        await store.SaveAsync(token, pair.Refresh, ct);
        return pair;
    }
}
```

## Pitfalls & Trade-offs

1. **Слабый секрет HS256.** Атакующему хватит одного перехваченного токена: в нём есть и данные, и подпись, и секрет можно перебирать offline, не трогая сервер. Подобрал — выпускает себе `role: admin`. Microsoft.IdentityModel при создании подписи бросает `ArgumentOutOfRangeException` (IDX10720) на HS256-ключе короче 32 байт. Но строка `"shop-secret-key-change-me-in-prod!"` длиной 34 байта эту проверку проходит и подбирается по словарю. HS256 даёт простоту, а платите тем, что секрет должен быть случайным и его знает каждый проверяющий.
2. **Персональные данные в payload.** Email, телефон и адрес из claims оседают в хранилище браузера, логах прокси и трейсах APM. Выигрыш — меньше запросов к профилю; цена — данные уходят с каждой строкой лога. В `sub` кладут opaque ID вроде `user-42`.
3. **Где браузер хранит токен.** Из `localStorage` токен читает любой XSS-скрипт на странице. `HttpOnly` cookie скрипту недоступна, но браузер сам прикладывает её к запросам с чужих сайтов. Значит, нужна защита от CSRF: `SameSite` и anti-forgery token. Cookie прячет токен от XSS, а платите вы CSRF-защитой.
4. **Раздутый токен.** Каждый permission отдельным claim — и заголовок `Authorization` растёт. Kestrel по умолчанию принимает до 32 KB заголовков, сверх лимита отвечает `431` раньше, чем запрос дойдёт до вашего кода. В cookie браузер гарантирует только 4096 байт. Решение: грубые роли в токене, детальные permissions на сервере.
5. **Ключ, который выбрал токен.** `jku` и `x5u` — URL, где лежат ключи или сертификат. Сервер, который по ним ходит, проверяет подпись ключом атакующего и заодно открывает SSRF: сервер сам идёт по URL, который выбрал атакующий. `kid`, подставленный в SQL или путь к файлу, даёт injection. Ключи берутся только из JWKS настроенного issuer-а.

## In Production

`payments-api` добавили позже остальных и скопировали валидацию из dev-примера с `ValidateAudience = false`. Все сервисы магазина получают токены от одного `auth.shop.example`. Партнёрская интеграция с read-only доступом к каталогу получала токены с `aud: "catalog-api"`. Такой токен прошёл в `payments-api`: подпись верная, issuer верный, а `aud` никто не смотрел. Партнёрский скрипт вызвал refund endpoint: refund проверял только роль, а у партнёрского клиента она тоже была `customer`.

Симптом: в audit log появились refunds, сделанные токеном с `aud`, равным `catalog-api`.

```csharp
// ❌ BAD: токен для любого сервиса магазина открывает refunds
var copiedFromDev = new TokenValidationParameters
{
    ValidIssuer = "https://auth.shop.example",
    ValidateAudience = false,
};

// ✅ GOOD: payments-api принимает только токены, выпущенные для него
var parameters = new TokenValidationParameters
{
    ValidIssuer = "https://auth.shop.example",
    ValidAudience = "payments-api",
};
```

К исправлению добавили интеграционный тест: запрос к refund endpoint с токеном для `catalog-api` должен получить 401.

## Questions

> [!qard]- Что такое JWT и чем он отличается от сессии в cookie?
> JWT несёт claims в самом себе и подписан issuer-ом, поэтому API проверяет его без запроса в хранилище.
> Session cookie несёт только ID, а данные сессии сервер ищет в store на каждом запросе.
> JWT убирает lookup и упрощает масштабирование, но его нельзя отозвать до `exp`, а claims устаревают.

> [!qard]- HS256 или RS256 — когда что?
> Вопрос в том, кто может выпускать токены.
> С HS256 секрет общий: любой проверяющий сервис может и подделать токен.
> С RS256 подписывает только auth server, а сервисы берут public keys из JWKS по `kid`, что даёт ротацию без простоя.
> HS256 оставляю для монолита, где issuer и проверяющий — одно приложение.

> [!qard]- Что сервер обязан проверить в JWT?
> Сначала `alg` из allowlist и подпись ключом своего issuer-а, потом `iss`, `aud`, `exp`/`nbf` с небольшим `ClockSkew` и `typ`; их порядок между собой не важен.
> Только после этого claims можно читать.
> Алгоритм фиксирует сервер: иначе `none` или подмена RS256 на HS256 пропустят поддельный токен.

> [!qard]- Как отозвать JWT до истечения `exp`?
> Сам токен — никак: API доверяет подписи и никого не спрашивает.
> Поэтому access token делают коротким и отказывают в refresh, а для критичных endpoint держат denylist по `jti` или версию токенов пользователя.
> Denylist и версия возвращают lookup на каждый запрос, так что включаю их точечно, например на refunds.

> [!qard]- Зачем refresh token и что такое rotation?
> Refresh token долгоживущий, ходит только на auth server и отзывается там; он позволяет держать access token коротким.
> Rotation: каждый обмен выдаёт новый refresh token, а старый становится недействительным.
> Если старый токен вернулся, его украли: auth server гасит активный токен, на практике всю цепочку логина, и пользователь входит заново.

## Related

- [[Security/WebSecurity/index|Web Application Security]]
- [[Authentication]] — `AddJwtBearer`, handler на каждом запросе, `ClaimsPrincipal`, 401 vs 403
- [[OAuth 2.0 and OpenID Connect]] — кто выпускает токены, flows, PKCE, ID token, BFF
- [[Encryption]] — JWE и шифрование в целом
- [[Password Hashing and Secrets Management]] — где хранить ключ подписи
- [[Service-to-Service Auth]] — токены между сервисами
- [[OWASP Top 10]] — XSS и CSRF как классы атак

## References

- [RFC 7519: JSON Web Token (JWT)](https://www.rfc-editor.org/rfc/rfc7519)
- [RFC 7515: JSON Web Signature (JWS)](https://www.rfc-editor.org/rfc/rfc7515)
- [RFC 7516: JSON Web Encryption (JWE)](https://www.rfc-editor.org/rfc/rfc7516)
- [RFC 7517: JSON Web Key (JWK)](https://www.rfc-editor.org/rfc/rfc7517)
- [RFC 7518: JSON Web Algorithms (JWA)](https://www.rfc-editor.org/rfc/rfc7518)
- [RFC 8725: JSON Web Token Best Current Practices](https://www.rfc-editor.org/rfc/rfc8725)
- [RFC 9068: JWT Profile for OAuth 2.0 Access Tokens](https://www.rfc-editor.org/rfc/rfc9068)
- [RFC 9700: OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700)
- [OpenID Connect Discovery 1.0](https://openid.net/specs/openid-connect-discovery-1_0.html)
- [TokenValidationParameters (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/microsoft.identitymodel.tokens.tokenvalidationparameters)
- [Validators.cs source (AzureAD/microsoft-identitymodel)](https://raw.githubusercontent.com/AzureAD/azure-activedirectory-identitymodel-extensions-for-dotnet/dev/src/Microsoft.IdentityModel.Tokens/Validators.cs)
- [JwtBearerOptions source (dotnet/aspnetcore)](https://github.com/dotnet/aspnetcore/blob/main/src/Security/Authentication/JwtBearer/src/JwtBearerOptions.cs)
- [Configure ASP.NET Core Identity: SecurityStamp](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/identity-configuration?view=aspnetcore-10.0)
- [RFC 6585: Additional HTTP Status Codes (431)](https://www.rfc-editor.org/rfc/rfc6585)
