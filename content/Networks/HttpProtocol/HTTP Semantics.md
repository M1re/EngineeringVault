---
publish: true
title: HTTP Semantics
created: 2026-12-10
modified: 2026-12-15T14:58:33.298Z
published: 2026-12-15T14:58:33.298Z
tags:
  - http
  - api-design
  - rest
summary: Что означают HTTP-методы и status codes, чем safe отличается от idempotent и как это решает, какой запрос можно повторить.
status: done
order: 2
---

> [!summary]
> Метод говорит, что клиент хочет сделать с ресурсом. Status code говорит, чем это закончилось.
> Два свойства метода, safety и idempotency, решают, кто может повторить запрос автоматически.
> Retry-политики, кэши и прокси читают эту семантику, а не то, что на самом деле делает твой код.

## Methods

«Какие HTTP-методы ты знаешь и чем они отличаются?»

Ресурс — это то, что стоит за URL: `/orders/42` — конкретный заказ. Метод — намерение клиента: прочитать, создать, заменить, удалить. Как устроено само сообщение (start line, headers, body), описано в [[HTTP]]. Методы и status codes определяет RFC 9110 (2022), он заменил RFC 7231.

| Method | Что делает | Safe | Idempotent | Body в запросе |
|---|---|---|---|---|
| GET | читает ресурс | да | да | нет: смысл не определён |
| HEAD | как GET, но ответ без body | да | да | нет |
| POST | создаёт ресурс или запускает действие | нет | нет | да |
| PUT | заменяет ресурс целиком | нет | да | да |
| PATCH | меняет часть ресурса | нет | нет | да |
| DELETE | удаляет ресурс | нет | да | обычно нет |
| OPTIONS | спрашивает, что можно делать с ресурсом | да | да | обычно нет |

На примере orders API:

- `GET /orders/42` читает заказ.
- `POST /orders` создаёт заказ, и id выбирает сервер.
- `PUT /orders/42/shipping-address` заменяет адрес доставки целиком.
- `DELETE /orders/42` удаляет заказ.

Когда POST создал ресурс, сервер отвечает `201 Created` и в `Location` пишет, где этот ресурс живёт:

```http
POST /orders
Content-Type: application/json

{ "customerId": 7, "items": [{ "sku": "BOOK-1", "qty": 1 }] }

HTTP/1.1 201 Created
Location: /orders/42
```

OPTIONS браузер шлёт как CORS preflight перед некоторыми cross-origin запросами, подробности в [[CORS]].

Body в GET не имеет определённого смысла и не меняет цель запроса. Некоторые серверы отклоняют такой запрос и закрывают соединение: body в GET можно использовать для request smuggling (прокси и сервер по-разному поймут границы запроса). Поэтому фильтры поиска кладут в query string, а сложный поиск делают через `POST /orders/search`.

## Safety and Idempotency

«Что такое идемпотентность? `DELETE` во второй раз вернул 404 — он идемпотентен?»

Safe-метод — это чтение с точки зрения клиента: клиент не просит и не ждёт изменений на сервере. Safe-методы: GET, HEAD и OPTIONS. Сервер всё равно может писать access log или считать просмотры. Клиент об этом не просил и не отвечает за это.

Idempotent-метод: N одинаковых запросов дают тот же intended effect на сервере, что и один. Правило про состояние сервера, а не про ответ. Первый `DELETE /orders/42` вернул 204, второй вернул 404, но в обоих случаях заказа больше нет. Значит, DELETE идемпотентен. Idempotent-методы — это safe-методы плюс PUT и DELETE. POST и PATCH не идемпотентны.

Зачем это различие. Соединение оборвалось до того, как клиент прочитал ответ, и клиент не знает, выполнился ли запрос. Idempotent-запрос можно повторить автоматически. Non-idempotent-запрос клиент не должен повторять сам, если не знает, что повтор безопасен; прокси не должен повторять его никогда. На этом контракте строятся retry-политики, gateway и браузеры.

HTTP этот контракт не проверяет: его обещает твой код. Endpoint, который меняет состояние на GET, нарушает обещание:

```csharp
// ❌ BAD: GET меняет состояние.
// Краулер или prefetch пройдёт по ссылке и отменит заказ.
app.MapGet("/orders/{id:int}/cancel", (int id, OrderService orders) => orders.Cancel(id));

// ✅ GOOD: краулеры и prefetch не шлют POST; от повторов защищает idempotency key
app.MapPost("/orders/{id:int}/cancellation", (int id, OrderService orders) => orders.Cancel(id));
```

## PUT vs PATCH

«Чем `PUT` отличается от `PATCH` и `POST`?»

`POST /orders` создаёт новый заказ на каждый вызов, URL выбирает сервер. PUT кладёт **полное** новое состояние по URL, который выбрал клиент. Поле, которого нет в body, после PUT пропадает. Если ресурса не было, PUT создаёт его и отвечает 201; если был, заменяет и отвечает 200 или 204.

PATCH шлёт **изменение**, а не всё состояние. Популярных форматов два. JSON Merge Patch (RFC 7396, `application/merge-patch+json`) — частичный документ, где `null` удаляет поле. JSON Patch (RFC 6902, `application/json-patch+json`) — список операций.

Второй формат показывает, почему PATCH в общем случае не идемпотентен: индекс `-` в `add` дописывает элемент в конец массива.

```http
# Merge Patch: удалить комментарий. Повтор даёт тот же заказ.
PATCH /orders/42
Content-Type: application/merge-patch+json

{ "comment": null }

# JSON Patch: добавить позицию в конец items.
# Каждый повтор добавляет ещё одну позицию.
PATCH /orders/42
Content-Type: application/json-patch+json

[{ "op": "add", "path": "/items/-", "value": { "sku": "BOOK-1", "qty": 1 } }]
```

Merge patch идемпотентен: повтор даёт тот же документ. Но PATCH и PUT одинаково страдают от lost update: два клиента читают заказ, оба пишут, и второй молча затирает изменения первого. Защита — `If-Match: <ETag>`: если ресурс уже изменился, сервер не выполняет запрос и отвечает 412 Precondition Failed. ETag и условные запросы разобраны в [[HTTP Caching]].

## Status Codes

«Какой код вернуть, если заказ не прошёл валидацию? А если пользователь не залогинен?»

Классов пять: 1xx — информационные, 2xx — успех, 3xx — redirect, 4xx — клиент ошибся, 5xx — сервер знает, что ошибся. Rule of thumb: 4xx бессмысленно повторять без изменений, а 5xx повтор может вылечить. Это не текст RFC: 408 и 429 тоже 4xx, но их повторяют.

| Код | Когда |
|---|---|
| 200 OK | `GET /orders/42` вернул заказ |
| 201 Created | `POST /orders` создал заказ, `Location: /orders/42` |
| 202 Accepted | экспорт принят в работу, но ещё не сделан |
| 204 No Content | `DELETE /orders/42` прошёл, body нет |
| 304 Not Modified | conditional GET, см. [[HTTP Caching]] |
| 307 / 308 | redirect без смены метода: временный / постоянный; на 301/302 клиент по историческим причинам может сменить POST на GET |
| 400 Bad Request | невалидный JSON, нет обязательного поля |
| 401 Unauthorized | нет валидных credentials |
| 403 Forbidden | пользователь известен, но прав нет |
| 404 Not Found | заказа нет или его скрывают вместо 403 |
| 409 Conflict | отмена уже отправленного заказа |
| 412 Precondition Failed | `If-Match` не совпал |
| 415 Unsupported Media Type | `Content-Type`, который endpoint не принимает |
| 422 Unprocessable Content | JSON валиден, но `qty: -3` |
| 429 Too Many Requests | rate limit, можно прислать `Retry-After` |
| 500 Internal Server Error | необработанное исключение |
| 502 / 503 / 504 | проблема upstream или перегрузка, см. ниже |

Пары, о которых спрашивают:

- **401 vs 403.** 401 значит «я не знаю, кто ты», и ответ обязан нести `WWW-Authenticate`. 403 значит «я знаю, кто ты, но тебе нельзя». Как их выбирает auth handler, описано в [[Authentication]].
- **404 вместо 403.** Сервер может ответить 404, чтобы не раскрывать, что заказ существует.
- **400 vs 422.** 400 — запрос сломан. 422 — синтаксис верный, но сервер не может выполнить то, что в нём написано. `[ApiController]` на ошибку валидации по умолчанию отдаёт 400 с `ValidationProblemDetails`, см. [[Model Binding|Model Binding and Validation]]. Выбери одну конвенцию на весь API.
- **409 vs 412.** 409 — конфликт с текущим состоянием: «заказ уже отправлен». 412 — не выполнилось условие из headers запроса, обычно `If-Match`.
- **502 vs 503 vs 504.** 502: gateway получил от upstream невалидный ответ. 503: сервис временно перегружен или на maintenance и может прислать `Retry-After`. 504: gateway не дождался ответа upstream.

Body ошибки — `ProblemDetails` по RFC 9457, который заменил RFC 7807. Как его отдаёт ASP.NET Core, описано в [[Error Handling]].

## Idempotency Keys

«Клиент отправил `POST /payments` и получил таймаут. Можно повторить?»

POST не идемпотентен. Слепой повтор может списать деньги дважды, а без повтора платёж может потеряться.

Решение: клиент один раз генерирует `Idempotency-Key` на логическую операцию и шлёт **тот же** key в каждом повторе. Сервер хранит key → ответ и на повтор возвращает сохранённый ответ, не выполняя платёж заново. Серверная сторона (unique index, TTL, атомарная запись) разобрана в [[Idempotency]].

Header описан в `draft-ietf-httpapi-idempotency-key-header`. На декабрь 2026 это Internet-Draft, а не RFC.

Типичный баг на клиенте: key генерируют внутри цикла повторов, и каждая попытка для сервера выглядит новым платежом:

```csharp
public sealed record PaymentRequest(Guid OrderId, decimal Amount, string Currency);

public sealed class PaymentClient(HttpClient http)
{
    // ❌ BAD: новый key в каждой попытке — сервер видит три разных платежа
    public async Task ChargeBadAsync(PaymentRequest payment, CancellationToken ct)
    {
        for (var attempt = 1; attempt <= 3; attempt++)
            if (await TrySendAsync(payment, Guid.NewGuid().ToString(), ct)) return;
        throw new HttpRequestException("Payment status unknown after 3 attempts");
    }

    // ✅ GOOD: один key на логический платёж
    public Task ChargeAsync(PaymentRequest payment, CancellationToken ct) =>
        ChargeAsync(payment, Guid.NewGuid().ToString(), ct); // один раз, ДО цикла повторов

    public async Task ChargeAsync(PaymentRequest payment, string key, CancellationToken ct)
    {
        for (var attempt = 1; attempt <= 3; attempt++)
            if (await TrySendAsync(payment, key, ct)) return;
        throw new HttpRequestException("Payment status unknown after 3 attempts");
    }

    private async Task<bool> TrySendAsync(PaymentRequest payment, string key, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/payments")
        {
            Content = JsonContent.Create(payment)
        };
        request.Headers.Add("Idempotency-Key", key);
        try
        {
            using var response = await http.SendAsync(request, ct);
            if ((int)response.StatusCode >= 500) return false;
            return true; // 2xx/4xx: результат известен
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            return false; // таймаут или обрыв: платёж мог пройти, а мог и нет
        }
    }
}
```

## Long-Running Operations

«Почему endpoint не может работать 30 минут? Как сделать отчёт, который строится полчаса?»

Один HTTP-запрос не должен держать такую работу. Между клиентом и сервером стоят load balancer и прокси, и у каждого звена, включая клиента, свой таймаут. Redeploy обрывает запрос на середине, и полчаса работы теряются.

Поэтому `POST /orders/exports` только ставит работу в очередь и сразу отвечает `202 Accepted` с `Location` на status-ресурс. Работу делает фоновый worker ([[Background Services]]). Клиент опрашивает status-ресурс, а когда отчёт готов, status-ресурс указывает на результат. Вместо polling можно прислать callback через [[Webhooks]].

202 намеренно ничего не обещает: «принято», а не «сделано». Ответ описывает текущий статус и указывает на status monitor. Поэтому POST, который запускает экспорт, тоже защищают idempotency key: иначе повтор после таймаута запустит второй экспорт.

Весь обмен по шагам:

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Orders API
    participant W as Export worker
    C->>A: POST /orders/exports
    A->>W: enqueue export
    A-->>C: 202 Accepted, Location: /orders/exports/7f3a
    C->>A: GET /orders/exports/7f3a
    A-->>C: 200 { state: "Running" }
    W->>A: export done
    C->>A: GET /orders/exports/7f3a
    A-->>C: 200 { state: "Done", resultUrl: "/files/7f3a.csv" }
    C->>A: GET /files/7f3a.csv
```

В minimal API `TypedResults.Accepted` принимает URI, по которому клиент следит за статусом:

```csharp
app.MapPost("/orders/exports", async (ExportRequest request, IExportQueue queue, CancellationToken ct) =>
{
    var id = await queue.EnqueueAsync(request, ct); // только поставили в очередь
    return TypedResults.Accepted($"/orders/exports/{id}", new ExportStatus(id, "Queued", null));
});

app.MapGet("/orders/exports/{id:guid}", async (Guid id, IExportStore store, CancellationToken ct) =>
    await store.FindAsync(id, ct) is { } status ? TypedResults.Ok(status) : TypedResults.NotFound());

public sealed record ExportRequest(DateOnly From, DateOnly To);
public sealed record ExportStatus(Guid Id, string State, string? ResultUrl);
public interface IExportQueue { Task<Guid> EnqueueAsync(ExportRequest request, CancellationToken ct); }
public interface IExportStore { Task<ExportStatus?> FindAsync(Guid id, CancellationToken ct); }
```

## Pitfalls & Trade-offs

1. **Resilience handler повторяет POST.** `AddStandardResilienceHandler` по умолчанию повторяет все методы, включая POST, на 5xx, 408, 429 и таймаут попытки. Провайдер медленно провёл платёж, клиент не дождался, повтор списал второй раз. `DisableForUnsafeHttpMethods()` выключает повторы для POST, PATCH, PUT, DELETE и CONNECT, то есть и для идемпотентных PUT и DELETE. Если нужно выключить только non-idempotent, перечисли методы явно:
   ```csharp
   builder.Services.AddHttpClient<PaymentClient>(c => c.BaseAddress = new Uri("https://payments.example"))
       .AddStandardResilienceHandler(options =>
           options.Retry.DisableFor(HttpMethod.Post, HttpMethod.Patch)); // handler не повторяет POST/PATCH; их повторяет наш код с тем же key
   ```
   Без повторов пользователь чаще видит ошибку. Повтор с key надёжнее, но требует хранилища ключей на сервере. Подробнее в [[HttpClient Factory]].
2. **200 OK с `{"success": false}`.** Алерты считают 5xx, retry-политика смотрит на код, кэш хранит успешные ответы. Ошибка в обёртке 200 не повторяется, не будит дежурного и может попасть в кэш.
3. **500 на ошибку клиента.** Валидация падает исключением и уходит как 500. Standard handler повторяет такой запрос три раза, хотя он не пройдёт никогда, а алерты будят дежурного из-за чужой ошибки. Обратная ошибка, 4xx при упавшей базе, прячет аварию от алертов.
4. **PUT как partial update.** Клиент шлёт `PUT /orders/42` с одним `{"status": "Paid"}`, сервер по контракту заменяет заказ целиком и стирает адрес доставки. PATCH точнее, но идемпотентность у него надо обеспечивать самому. Полный PUT проще и повторяем, но клиент должен сначала прочитать весь ресурс и прислать `If-Match`.
5. **Повтор 4xx и игнор `Retry-After`.** 400 и 422 на тот же запрос вернутся снова. 429 и 503 повторять можно, но мгновенные повторы от тысячи клиентов добивают перегруженный сервис. Жди столько, сколько сказал `Retry-After`, и добавляй jitter к backoff.

## In Production

Checkout-сервис списывает оплату через `POST /payments` к платёжному провайдеру. Typed client стоит за standard resilience handler: таймаут попытки 10 s, до трёх повторов (до фикса из Pitfall 1 он повторял и POST). На распродаже провайдер отвечает медленно. Платёж уже прошёл, но клиент не дождался ответа, и повтор ушёл как новый запрос. Симптом: после распродажи поддержка разбирает двойные списания.

Первый фикс — key на попытку checkout в памяти — не спас: pod перезапускался посреди повторов, и следующая попытка уходила с новым key. Рабочий фикс — key на попытку оплаты, сохранённый в базе до первого запроса. Handler из Pitfall 1 POST не повторяет, так что вызовов не 3×3, а три:

```csharp
public sealed class CheckoutService(ShopDbContext db, PaymentClient payments)
{
    public async Task PayAsync(Order order, CancellationToken ct)
    {
        // ❌ BAD: key живёт только в памяти процесса.
        // Рестарт pod посреди повторов — новый key, провайдер списывает второй раз.
        // var key = Guid.NewGuid().ToString();

        // ✅ GOOD: key сохраняется ДО первого запроса.
        // Новая попытка оплаты от пользователя обнуляет PaymentKey.
        order.PaymentKey ??= Guid.NewGuid().ToString();
        await db.SaveChangesAsync(ct);

        // Любой повтор, в том числе после рестарта, уходит с тем же key
        var payment = new PaymentRequest(order.Id, order.Total, order.Currency);
        await payments.ChargeAsync(payment, order.PaymentKey, ct);
    }
}
```

После фикса дубликаты пропали: провайдер узнаёт повтор по key и возвращает результат первого запроса вместо нового списания.

## Questions

> [!qard]- Чем отличаются `PUT`, `PATCH` и `POST`?
> POST создаёт ресурс по URL, который выбрал сервер, и каждый вызов создаёт новый. PUT заменяет ресурс целиком по URL клиента и идемпотентен.
> PATCH меняет часть ресурса: merge patch задаёт новые значения полей, JSON Patch — список операций.
> PATCH в общем случае не идемпотентен: `add` в конец массива на каждом повторе дописывает элемент. От lost update и PUT, и PATCH защищает `If-Match`.

> [!qard]- `DELETE` второй раз вернул 404. Он идемпотентен? Что значит «safe» и «idempotent»?
> Да. Идемпотентность — про эффект на сервере, а не про ответ: после обоих запросов заказа нет.
> Safe — клиент не просит изменений (GET, HEAD, OPTIONS). Idempotent — повтор даёт тот же эффект, что и один запрос: safe-методы плюс PUT и DELETE.
> Практический смысл: idempotent-запрос можно повторить после обрыва соединения, а POST — нет.

> [!qard]- 401 или 403? 400 или 422? Как выбираешь?
> 401 — личность не установлена, ответ несёт `WWW-Authenticate`. 403 — личность известна, прав нет; 404 вместо 403 скрывает сам факт существования ресурса.
> 400 — запрос сломан. 422 — синтаксис верный, но содержимое невыполнимо (`qty: -3`); конфликт с текущим состоянием ресурса — 409.
> Граница 400/422 — вопрос конвенции. `[ApiController]` отдаёт 400, и главное — держать одно правило во всём API.

> [!qard]- Клиент получил таймаут на `POST /payments`. Как не списать деньги дважды?
> Таймаут не говорит, прошёл ли платёж, а POST повторять вслепую нельзя.
> Клиент генерирует `Idempotency-Key` один раз на платёж, хранит его вместе с заказом и шлёт тот же key в каждом повторе. Сервер по key возвращает первый результат.
> Цена: хранилище ключей с TTL и атомарная запись на сервере. Header пока IETF draft, а не RFC.

> [!qard]- Какие ответы имеет смысл повторять, а какие нет?
> Повторяют обрыв соединения, таймаут, 5xx, 408 и 429 — и только для idempotent-методов или запросов с idempotency key.
> 400, 401, 403, 404, 422 на тот же запрос вернутся снова.
> Повторы делают с exponential backoff и jitter и уважают `Retry-After`, иначе клиенты сами добивают сервис. «4xx не повторяем» — эмпирическое правило, не RFC.

> [!qard]- Отчёт строится 30 минут. Как спроектировать API?
> `POST /orders/exports` ставит задачу в очередь и отвечает `202 Accepted` с `Location` на status-ресурс.
> Worker делает работу в фоне, клиент опрашивает статус и по готовности получает ссылку на файл; альтернатива — webhook.
> Таймауты прокси и redeploy не убивают работу. Цена — очередь, хранилище статусов и idempotency key на запускающий POST.

## Related

- [[Networks/HttpProtocol/index|HTTP Protocol]]
- [[HTTP]]
- [[HTTP Caching]]
- [[HTTP Versions]]
- [[Idempotency]]
- [[Error Handling]]
- [[Model Binding|Model Binding and Validation]]
- [[Authentication]]
- [[CORS]]
- [[Routing]]
- [[HttpClient Factory]]
- [[Background Services]]
- [[API Versioning]]
- [[Webhooks]]
- [[REST vs gRPC vs GraphQL]]

## References

- [RFC 9110: HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html)
- [RFC 5789: PATCH Method for HTTP](https://www.rfc-editor.org/rfc/rfc5789.html)
- [RFC 6902: JSON Patch](https://www.rfc-editor.org/rfc/rfc6902.html)
- [RFC 7396: JSON Merge Patch](https://www.rfc-editor.org/rfc/rfc7396.html)
- [RFC 6585: Additional HTTP Status Codes](https://www.rfc-editor.org/rfc/rfc6585.html)
- [RFC 9457: Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457.html)
- [IETF draft: The Idempotency-Key HTTP Header Field](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/)
- [Build resilient HTTP apps (Microsoft.Extensions.Http.Resilience)](https://learn.microsoft.com/en-us/dotnet/core/resilience/http-resilience)
- [Create web APIs with ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/web-api/?view=aspnetcore-11.0)
- [TypedResults.Accepted](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.typedresults.accepted)
