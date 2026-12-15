---
publish: true
title: Output Caching
created: 2026-12-10
modified: 2026-12-15T14:56:39.837Z
published: 2026-12-15T14:56:39.837Z
tags:
  - caching
  - aspnet-core
  - performance
summary: "Output cache в ASP.NET Core: сервер хранит готовый HTTP-ответ и отдаёт его без запуска endpoint; default policy, vary-by, теги и eviction, отличие от response caching и HybridCache."
status: done
order: 11
prereqs:
  - "[[Middleware Pipeline]]"
---

> [!summary]
> Output cache хранит на сервере готовый HTTP-ответ (status, headers, body) по ключу из URL и отдаёт его следующим клиентам, не запуская endpoint и не ходя в БД.
> Что кэшировать и сколько, решает конфигурация сервера, а не заголовки клиента. Ответы залогиненным пользователям по умолчанию не кэшируются.
> Это дешёвый способ снять нагрузку с горячих публичных `GET`. Если обойти defaults для личных данных, один пользователь увидит данные другого.

## Output Cache Basics

Каталог товаров отдаёт одну и ту же страницу 2 000 раз в секунду, и каждый раз идёт в БД. Как отдать готовый ответ, не запуская endpoint?

Output cache — server-side кэш готового HTTP-ответа: status, headers и body сохраняются по ключу, который строится из запроса. Он есть в ASP.NET Core с .NET 7.

Middleware вычисляет ключ запроса и ищет его в store. Cache hit: middleware отдаёт сохранённый ответ и не вызывает следующий middleware — endpoint не выполняется. Cache miss: endpoint выполняется, ответ уходит клиенту и сохраняется для следующих запросов.

Store по умолчанию — `MemoryCache` внутри процесса: у каждого сервера свой кэш, и рестарт процесса его стирает.

Кэширование включают на каждом endpoint отдельно. `AddOutputCache` и `UseOutputCache` только делают его доступным и сами ничего не кэшируют. Ответ попадает в кэш, когда endpoint помечен `.CacheOutput()` или `[OutputCache]`, или когда задана base policy на группу endpoints.

Регистрация, named policy на пять минут и endpoint товара, который её выбирает:

```csharp
builder.Services.AddOutputCache(options =>
{
    options.AddPolicy("Catalog", policy => policy.Expire(TimeSpan.FromMinutes(5)));
});

var app = builder.Build();
app.UseOutputCache();

app.MapGet("/api/products/{id:int}", async (int id, CatalogDb db, CancellationToken ct) =>
        await db.Products.FindAsync([id], ct) is { } product
            ? Results.Ok(product)
            : Results.NotFound())
    .CacheOutput("Catalog"); // без этой строки endpoint не кэшируется
```

Hit и miss для одного запроса:

```mermaid
sequenceDiagram
    participant C as Client
    participant OC as Output cache
    participant E as Endpoint
    C->>OC: GET /api/products/42
    alt cache hit
        OC-->>C: 200 из store
    else cache miss
        OC->>E: выполнить endpoint
        E-->>OC: 200 + body
        OC->>OC: сохранить в store
        OC-->>C: 200
    end
```

Место в pipeline: `UseOutputCache` идёт после `UseCors`, после `UseAuthentication` и `UseAuthorization`, а в приложениях с controllers или Razor Pages ещё и после `UseRouting`. Если поставить его раньше auth, middleware может отдать авторизованному пользователю ответ, закэшированный для неавторизованного. Почему порядок решает, разобрано в [[Middleware Pipeline]].

## Default Policy

Почему endpoint с `.CacheOutput()` не кэшируется, когда пользователь залогинен?

Так работает default policy. Она кэширует только:

- ответы со статусом 200;
- запросы `GET` и `HEAD`;
- ответы, которые не ставят cookie;
- ответы на неаутентифицированные запросы.

Последнее правило защищает от утечки данных. Ключ по умолчанию строится из URL и не содержит пользователя. Если бы `/api/orders/my` попал в кэш, пользователь B получил бы заказы пользователя A.

Срок жизни записи по умолчанию — 60 секунд. Другой срок задают через `Expire(...)` в named policy (`AddPolicy`) или в base policy (`AddBasePolicy`).

Решает сервер: заголовки запроса клиента не переопределяют то, что настроено в output cache.

## Cache Key and Vary-By

`/products?page=2` и `/products?page=3` — это одна запись в кэше или две? А `?utm_source=...`?

По умолчанию в ключ входит весь URL: scheme, host, port, path и query string. Значит, `page=2` и `page=3` — две записи. `?utm_source=newsletter` тоже создаёт новую запись, хотя ответ тот же.

`SetVaryByQuery` сужает ключ. В нём остаются только перечисленные параметры, а остальные query string новых записей не создают.

Список каталога, где ключ зависит только от `category` и `page`:

```csharp
app.MapGet("/api/products", async (string? category, int? page, CatalogService catalog, CancellationToken ct) =>
        Results.Ok(await catalog.GetPageAsync(category, page ?? 1, ct)))
    .CacheOutput(policy => policy
        .SetVaryByQuery("category", "page")); // utm_source не создаёт новую запись
```

Ключ можно и расширить. `SetVaryByHeader("Accept-Language")` добавляет заголовок, `SetVaryByRouteValue("id")` — route value, `VaryByValue` — значение, которое вычисляет ваш код, например tenant.

Каждое vary-by делает кэш точнее, но умножает число записей и снижает hit ratio. In-memory store не растёт бесконечно: `SizeLimit` по умолчанию 100 MB, и при заполнении новые ответы не кэшируются, пока не вытеснятся старые.

## Tags and Eviction

Цену товара обновили, а каталог ещё минуту показывает старую. Как сбросить кэш сразу?

Запись уходит из кэша двумя путями: истекает её срок или код удаляет её явно (eviction). Для eviction ответы помечают тегом в policy: `.CacheOutput(p => p.SetVaryByQuery("category", "page").Tag("catalog"))`. После записи в БД код вызывает `IOutputCacheStore.EvictByTagAsync`, и все ответы с этим тегом удаляются.

Админ меняет цену и сразу сбрасывает каталог:

```csharp
app.MapPut("/api/products/{id:int}/price",
    async (int id, ChangePriceRequest request, CatalogService catalog,
           IOutputCacheStore cache, CancellationToken ct) =>
    {
        await catalog.ChangePriceAsync(id, request.NewPrice, ct);
        // Удаляет все ответы с тегом "catalog" — при in-memory store только на этом инстансе
        await cache.EvictByTagAsync("catalog", ct);
        return Results.NoContent();
    })
    .RequireAuthorization("CatalogAdmin");

public record ChangePriceRequest(decimal NewPrice);
```

In-memory store живёт в процессе, поэтому eviction доходит только до того инстанса, где её вызвали. Для нескольких инстансов есть Redis store (.NET 8+): пакет `Microsoft.AspNetCore.OutputCaching.StackExchangeRedis` и вызов `AddStackExchangeRedisOutputCache`, не `AddStackExchangeRedisCache`. Обычный `IDistributedCache` как store не рекомендуют: в нём нет атомарных операций, без которых не работают теги. Про Redis как общий store — [[Distributed Cache]].

Гранулярность тегов — тоже выбор. Один тег на весь каталог прост, но новая цена одного товара сбрасывает все страницы. Узкие теги сбрасывают меньше, но каждый write path должен знать, какие теги ему сбросить.

## Locking and Revalidation

Запись в кэше истекла, и в ту же секунду пришли 500 запросов. Сколько раз выполнится endpoint?

Если запросы пришли на один инстанс, то один раз. Resource locking включён по умолчанию: первый запрос выполняет endpoint, остальные ждут, пока он заполнит кэш. Так output cache защищает БД от cache stampede; сама проблема разобрана в [[Cache Stampede]]. Выключает locking `SetLocking(false)` в policy.

Revalidation экономит трафик. Если endpoint ставит `ETag`, клиент присылает его в `If-None-Match`, и запись свежая, сервер отвечает `304 Not Modified` без body. С `If-Modified-Since` output cache сравнивает эту дату с датой создания записи: запись создана раньше и не истекла — тоже 304. Настраивать ничего не нужно, достаточно включённого output caching. Conditional requests подробно — в [[HTTP Caching]].

## Output Cache vs Response Caching vs HybridCache

В ASP.NET Core три механизма со словом cache. Какой когда?

Response caching (`UseResponseCaching`) кэширует ответы по правилам HTTP-заголовков `Cache-Control`. Решают заголовки клиента: запрос с `no-cache` заставляет сервер сгенерировать новый ответ, и разработчик это не отключит. Кэшируются только ответы с `public` на запросы без `Authorization`.

Output cache управляется конфигурацией на сервере. Сверх этого у него есть программная инвалидация, locking, revalidation и сменный store.

HybridCache кэширует не ответ, а данные: объект из БД, который код сервиса получает через `GetOrCreateAsync`. Это библиотека .NET 9 из пакета `Microsoft.Extensions.Caching.Hybrid`, GA в марте 2025. Primary cache — память процесса, secondary cache — `IDistributedCache`, если он зарегистрирован. Подробнее — [[Hybrid Cache]].

Три механизма по пунктам:

| | Response caching | Output cache | HybridCache |
|---|---|---|---|
| Что кэширует | HTTP-ответ | HTTP-ответ | данные (объект) |
| Кто решает | `Cache-Control` ответа и запроса | конфигурация сервера | код сервиса |
| Сброс до истечения | нет | `EvictByTagAsync` | `RemoveByTagAsync`, логически |
| Locking | нет | да, по умолчанию | один вызов factory на ключ в инстансе |
| Store | только память | память; Redis (.NET 8+) | primary в памяти + secondary `IDistributedCache` |

Правило выбора:

- публичный `GET`, одинаковый для всех, — output cache;
- данные, которые нужны разным endpoints, или ответ, собранный под пользователя, — HybridCache;
- кэш в браузере или CDN — заголовки `Cache-Control`, это [[HTTP Caching]].

## Pitfalls & Trade-offs

1. **In-memory store и три пода.** Админ меняет цену, `PUT` попадает на под A. Поды B и C ещё до конца TTL отдают каталог со старой ценой, и пользователи видят две разные цены при обновлении страницы. Redis store даёт общую eviction для всех подов. Цена: hit идёт в Redis по сети.
2. **Слишком широкий ключ.** Рассылка ведёт на `/api/products?utm_source=newsletter&uid=...` с id подписчика в каждой ссылке. Без `SetVaryByQuery` каждая ссылка — отдельная запись: hit ratio около нуля, store упирается в `SizeLimit`, и полезные ответы перестают кэшироваться. Vary-by по `User-Agent` даёт то же: вариантов тысячи.
3. **Ответ зависит от того, чего нет в ключе.** API отдаёт описания товаров на языке из `Accept-Language`, а policy по этому заголовку не варьирует. Все получают язык первого запроса после истечения записи. Если так же читается tenant из заголовка, один клиент видит данные другого. Фикс: `SetVaryByHeader` или `VaryByValue`.
4. **«Кэш не работает» при проверке из браузера.** Chrome и Edge сами шлют `Cache-control: max-age=0`, и response caching на каждый такой запрос строит новый ответ. Разработчик ищет баг в настройках. Output cache этот заголовок не отключает, так что проверять его из браузера можно.
5. **Долгий TTL против свежести.** Долгий TTL — меньше запросов в БД, но данные устаревают, если хоть один write path не делает eviction. Типичный баг: цены меняет не только `PUT`, но и ночной bulk import, который про `EvictByTagAsync` не знает.

## In Production

Магазин, личный кабинет `GET /api/orders/my` медленный. Чтобы «ускорить», кто-то регистрирует свою policy: проверки на аутентификацию в ней нет, а ключ — только URL. Симптом: тикет "вижу чужие заказы".

В `CacheRequestAsync` custom policy ставит три флага: `EnableOutputCaching` включает middleware для запроса, `AllowCacheLookup` — искать ответ в кэше, `AllowCacheStorage` — сохранять его.

```csharp
// ❌ BAD: policy включает кэш для любого запроса, в том числе залогиненного
public sealed class CacheEverythingPolicy : IOutputCachePolicy
{
    public static readonly CacheEverythingPolicy Instance = new();

    ValueTask IOutputCachePolicy.CacheRequestAsync(OutputCacheContext context, CancellationToken ct)
    {
        context.EnableOutputCaching = true;
        context.AllowCacheLookup = true;  // нет проверки User.Identity.IsAuthenticated
        context.AllowCacheStorage = true; // ключ = URL: /api/orders/my у всех один
        return ValueTask.CompletedTask;
    }

    ValueTask IOutputCachePolicy.ServeFromCacheAsync(OutputCacheContext context, CancellationToken ct)
        => ValueTask.CompletedTask;

    ValueTask IOutputCachePolicy.ServeResponseAsync(OutputCacheContext context, CancellationToken ct)
        => ValueTask.CompletedTask;
}

// options.AddPolicy("Fast", CacheEverythingPolicy.Instance);
app.MapGet("/api/orders/my", (ClaimsPrincipal user, OrderService orders, CancellationToken ct) =>
        orders.GetForUserAsync(user.FindFirstValue(ClaimTypes.NameIdentifier)!, ct))
    .RequireAuthorization()
    .CacheOutput("Fast"); // первый пользователь заполнил кэш, остальные получают его заказы
```

Фикс: личный ответ не идёт в output cache. Кэшируются данные, и пользователь стоит в ключе прямо в коде запроса:

```csharp
// ✅ GOOD: endpoint без CacheOutput, кэш данных с userId в ключе
app.MapGet("/api/orders/my", async (ClaimsPrincipal user, HybridCache cache,
                                     OrderService orders, CancellationToken ct) =>
    {
        var userId = user.FindFirstValue(ClaimTypes.NameIdentifier)!;
        var myOrders = await cache.GetOrCreateAsync(
            $"orders:{userId}",
            async token => await orders.GetForUserAsync(userId, token),
            cancellationToken: ct);
        return Results.Ok(myOrders);
    })
    .RequireAuthorization();
```

Новый заказ пользователь увидит только после TTL или вызова `RemoveAsync($"orders:{userId}")` после записи заказа.

Можно оставить output cache и добавить `VaryByValue` с id пользователя. HybridCache надёжнее: пользователь виден в ключе рядом с запросом к БД. В output cache защита держится на policy, зарегистрированной в другом файле, и один забытый vary-by снова открывает утечку.

## Questions

> [!qard]- Чем output caching отличается от response caching в ASP.NET Core?
> Response caching следует HTTP-семантике: решают заголовки `Cache-Control`, и клиент с `no-cache` или `max-age=0` получает новый ответ.
> Output cache настраивается на сервере, и клиент эту настройку не переопределяет.
> Сверх этого у output cache есть теги и eviction, locking, revalidation и Redis store. Response caching живёт только в памяти.

> [!qard]- Почему ответ залогиненному пользователю по умолчанию не попадает в output cache, и что будет, если это обойти?
> Default policy не кэширует ответы на аутентифицированные запросы.
> Ключ строится из URL, пользователя в нём нет. Если кэш включить custom policy, первый пользователь заполнит запись, и все следующие получат его данные.
> Личные данные кэшируют в HybridCache с id пользователя в ключе, либо добавляют пользователя в ключ через `VaryByValue`.

> [!qard]- Как сбросить кэш каталога сразу после изменения цены, если сервис запущен в трёх подах?
> Пометить ответы каталога тегом и после записи вызвать `IOutputCacheStore.EvictByTagAsync`.
> С in-memory store eviction чистит только под, принявший запрос, поэтому нужен общий store: `AddStackExchangeRedisOutputCache` (.NET 8+).
> Плата — сетевой запрос в Redis на каждый hit. Ещё нужно, чтобы eviction вызывали все write paths, включая фоновые jobs.

> [!qard]- Что происходит, когда запись истекла и одновременно пришли сотни запросов?
> Output cache по умолчанию включает resource locking: endpoint выполняет первый запрос, остальные ждут его результат.
> Так БД получает один запрос вместо сотен, то есть нет cache stampede.
> `SetLocking(false)` убирает ожидание, но тогда все запросы одновременно пойдут в endpoint.

> [!qard]- Когда взять HybridCache, а не output cache?
> Когда кэшировать нужно данные, а не весь ответ: один объект используют разные endpoints или ответ собирается под конкретного пользователя.
> HybridCache держит primary cache в памяти и, если есть `IDistributedCache`, secondary cache. `GetOrCreateAsync` вызывает factory, только если данных нет ни там, ни там.
> Output cache выгоднее для публичного `GET`, одинакового для всех: сервер хранит готовый ответ и не собирает его заново на каждый запрос.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Middleware Pipeline]]
- [[HTTP Caching]]
- [[Hybrid Cache]]
- [[Distributed Cache]]
- [[Cache Stampede]]
- [[Cache Strategies and Invalidation]]
- [[Authentication]]

## References

- [Output caching middleware in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/caching/output) — Microsoft Learn
- [Overview of caching in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/caching/overview) — Microsoft Learn
- [Response caching middleware in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/caching/middleware) — Microsoft Learn
- [HybridCache library in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/caching/hybrid) — Microsoft Learn
- [OutputCachePolicyBuilder class](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.outputcaching.outputcachepolicybuilder) — .NET API reference
- [What's new in ASP.NET Core 8.0](https://learn.microsoft.com/en-us/aspnet/core/release-notes/aspnetcore-8.0) — Microsoft Learn
- [Hybrid Cache is now GA](https://devblogs.microsoft.com/dotnet/hybrid-cache-is-now-ga/) — .NET Blog
- [OutputCacheMiddleware.cs](https://github.com/dotnet/aspnetcore/blob/main/src/Middleware/OutputCaching/src/OutputCacheMiddleware.cs) — source code
