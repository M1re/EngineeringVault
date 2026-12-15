---
publish: true
title: Health Checks
created: 2026-12-10
modified: 2026-12-15T14:58:34.656Z
published: 2026-12-15T14:58:34.656Z
tags:
  - health-checks
  - kubernetes
  - aspnet-core
  - observability
summary: Health check — HTTP endpoint, по коду ответа которого Kubernetes решает, рестартовать под или убрать его из трафика; liveness проверяет только сам процесс, readiness — готовность принимать запросы, startup — конец прогрева.
status: done
order: 7
prereqs:
  - "[[Generic Host]]"
---

> [!summary]
> Health check — HTTP endpoint, который опрашивают Kubernetes и load balancer: по его status code они решают, рестартовать инстанс или слать ему трафик. В ASP.NET Core это `AddHealthChecks()` и `MapHealthChecks()`, а теги разводят один набор проверок по liveness, readiness и startup.
> Главная ошибка — проверка базы в liveness: база падает, kubelet рестартует все поды разом, и outage растягивается.

## Health Check Endpoint

**Как Kubernetes или load balancer узнаёт, что инстанс Orders API жив и может принимать трафик?**

Он регулярно дёргает отдельный HTTP endpoint и смотрит на status code, а не на данные. Этот endpoint и называют health check. По провалу оркестратор рестартует контейнер, а load balancer уводит трафик на здоровый инстанс.

Хватает двух вызовов: `AddHealthChecks()` регистрирует сервисы проверок, `MapHealthChecks()` создаёт endpoint.

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddHealthChecks();   // HealthCheckService + список проверок (пока пустой)

var app = builder.Build();
app.MapHealthChecks("/health");       // GET /health → 200 "Healthy"
app.Run();
```

`MapHealthChecks` — обычный endpoint в routing. Он матчится вместе с остальными endpoint-ами и возвращает `IEndpointConventionBuilder`, поэтому к нему применяются authorization и другие conventions.

Каждая проверка возвращает `HealthStatus`: `Healthy`, `Degraded` или `Unhealthy`. Итог endpoint-а — худший результат среди его проверок. По умолчанию `Healthy` и `Degraded` дают 200, `Unhealthy` — 503.

В теле лежит итоговый статус plain text-ом, а кэширование ответа middleware запрещает заголовками `Cache-Control`, `Expires` и `Pragma`.

Без зарегистрированных проверок endpoint отвечает `Healthy`. Такой ответ доказывает одно: процесс запущен и Kestrel обрабатывает запросы.

## Liveness, Readiness, Startup

**Чем liveness отличается от readiness?**

Это разные вопросы к поду, и у ответа «нет» разные последствия.

- **Liveness** — «процесс не завис?». После нескольких провалов подряд kubelet убивает контейнер, и тот перезапускается по `restartPolicy`.
- **Readiness** — «можно слать трафик прямо сейчас?». При провале IP пода убирают из EndpointSlices всех его Service-ов. Контейнер продолжает работать, kubelet продолжает его опрашивать. Readiness работает всё время жизни контейнера, а не только на старте.
- **Startup** — «старт закончен?». Пока startup probe не прошёл, liveness и readiness не запускаются. Провалился сверх порога — контейнер убивают и рестартуют.

| Probe | Вопрос | При провале | Что проверять |
|---|---|---|---|
| Liveness | Процесс отвечает? | рестарт контейнера | ничего внешнего |
| Readiness | Можно слать трафик? | под выходит из Service, без рестарта | критичные зависимости пода: `OrdersDbContext` |
| Startup | Прогрев закончен? | рестарт контейнера | флаг прогрева кэша каталога |

Поэтому probes смотрят на разные endpoint-ы. Один endpoint на все probes смешивает «перезапусти меня» и «не шли мне трафик».

## Custom Health Check

**Как Orders API проверяет кэш каталога, PostgreSQL и платёжного провайдера?**

Проверка — класс с интерфейсом `IHealthCheck`. Его метод `CheckHealthAsync(HealthCheckContext, CancellationToken)` возвращает `HealthCheckResult`. Фабрики `Unhealthy` и `Degraded` принимают описание, исключение и данные, а `Healthy` — только описание и данные.

Кэш каталога прогревает `CatalogCacheWarmupService` на старте. Проверка читает флаг, который сервис выставляет в конце прогрева:

```csharp
public sealed class CatalogCacheWarmupCheck : IHealthCheck
{
    private volatile bool _isWarmedUp;
    public bool IsWarmedUp { get => _isWarmedUp; set => _isWarmedUp = value; }

    public Task<HealthCheckResult> CheckHealthAsync(
        HealthCheckContext context, CancellationToken cancellationToken = default)
        => Task.FromResult(_isWarmedUp
            ? HealthCheckResult.Healthy("catalog cache is warm")
            // Пока прогрев идёт: Unhealthy → 503 → один провал из failureThreshold; kubelet спросит снова
            : HealthCheckResult.Unhealthy("catalog cache is warming up"));
}

public sealed class CatalogCacheWarmupService(CatalogCache cache, CatalogCacheWarmupCheck check)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await cache.LoadAsync(stoppingToken);   // на большом каталоге это долго
        check.IsWarmedUp = true;                // следующий запрос startup probe получит 200
    }
}

// Program.cs: hosted service и проверка должны видеть один экземпляр
builder.Services.AddSingleton<CatalogCacheWarmupCheck>();
builder.Services.AddHostedService<CatalogCacheWarmupService>();
builder.Services.AddHealthChecks()
    .AddCheck<CatalogCacheWarmupCheck>("catalog-warmup", tags: ["startup"]);
```

`AddCheck<T>` берёт экземпляр из DI, если тип там зарегистрирован. Иначе он создаёт новый экземпляр на каждый запуск проверки. Поэтому проверка с флагом зарегистрирована как singleton. Lifetimes разобраны в [[Dependency Injection]].

Для базы свой класс не нужен: `AddDbContextCheck<OrdersDbContext>()` из пакета `Microsoft.Extensions.Diagnostics.HealthChecks.EntityFrameworkCore` вызывает `CanConnectAsync`. Для Redis и RabbitMQ есть community-пакеты `AspNetCore.HealthChecks.*`, Microsoft их не поддерживает.

Платёжный провайдер не нужен для чтения заказов, поэтому его сбой — `Degraded`. Статус провала задаёт параметр `failureStatus` в `AddCheck<T>`. Он действует, только если проверка бросила исключение или вернула `context.Registration.FailureStatus`. Явный `HealthCheckResult.Unhealthy(...)` он не меняет:

```csharp
public sealed class PaymentGatewayHealthCheck(PaymentGatewayClient payments) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(
        HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        if (await payments.PingAsync(cancellationToken))   // свой метод typed client-а
            return HealthCheckResult.Healthy();

        // Не Unhealthy(...): статус берётся из регистрации, там Degraded
        return new HealthCheckResult(context.Registration.FailureStatus, "payment gateway is not responding");
    }
}

builder.Services.AddHealthChecks()
    .AddCheck<PaymentGatewayHealthCheck>("payment-gateway",
        failureStatus: HealthStatus.Degraded, tags: ["ready"]);
```

Исключение внутри проверки не превращается в 500. В отчёт попадает `FailureStatus` регистрации, а описанием становится сообщение исключения.

Проверки одного endpoint-а выполняются параллельно, и по умолчанию таймаута нет (`InfiniteTimeSpan`). Endpoint отвечает не быстрее самой медленной проверки, а у Kubernetes probe по умолчанию всего 1 секунда на ответ. Поэтому проверкам с внешним вызовом задают `timeout` в `AddCheck`: по его истечении проверка получает `FailureStatus`.

## Tags and Filtering

**Как из одного набора проверок сделать `/health/live`, `/health/ready` и `/health/startup`?**

Тег вешают при регистрации: `tags: ["ready"]`. Endpoint выбирает свои проверки через `HealthCheckOptions.Predicate` типа `Func<HealthCheckRegistration, bool>`. Без predicate endpoint запускает все проверки. Теги регистрации лежат в `ISet<string> Tags`.

Liveness не запускает ни одной проверки и отвечает `Healthy` на каждый запрос, пока процесс их обрабатывает:

```csharp
builder.Services.AddHealthChecks()
    .AddDbContextCheck<OrdersDbContext>(tags: ["ready"])
    .AddCheck<CatalogCacheWarmupCheck>("catalog-warmup", tags: ["startup"]);

app.MapHealthChecks("/health/live", new HealthCheckOptions
{
    Predicate = _ => false                        // ни одной проверки: 200, пока процесс отвечает
});
app.MapHealthChecks("/health/ready", new HealthCheckOptions
{
    Predicate = r => r.Tags.Contains("ready")     // база и платёжный провайдер
});
app.MapHealthChecks("/health/startup", new HealthCheckOptions
{
    Predicate = r => r.Tags.Contains("startup")   // только флаг прогрева
});
```

`ResultStatusCodes` меняет соответствие статуса и HTTP-кода. `ResponseWriter` заменяет тело, например на JSON с результатом каждой проверки. Такой подробный endpoint вешают на отдельный порт через `RequireHost("*:8081")`; Kestrel должен слушать 8081, например `ASPNETCORE_HTTP_PORTS=8080;8081`. Host header клиент может подделать, поэтому добавляют ещё `RequireAuthorization()`.

## What Not to Check in Liveness

**Почему проверка базы в liveness может уронить весь Orders API?**

Допустим, primary PostgreSQL переключается на реплику 30 секунд. Проверка базы падает во всех подах одновременно, и kubelet рестартует каждый под. Поды стартуют холодными, заново греют кэш каталога и разом открывают соединения к только что поднявшейся базе. Outage длится дольше самого failover. Рестарт не чинит зависимость.

Правило: liveness проверяет только то, что чинится рестартом, то есть сам процесс. Зависший процесс виден и на пустом `/health/live`: при [[Thread Pool Starvation]] endpoint не успевает ответить за `timeoutSeconds`. Локальный deadlock в одном handler-е пустой liveness не ловит.

У readiness своя цена. Если все поды зависят от одной базы, при её сбое все они станут unready, у Service не останется ни одного endpoint-а, и ingress отдаёт свою ошибку. На мой взгляд, разумный компромисс: в readiness класть то, без чего именно этот под не обслужит запрос, а общий сбой показывать через `Degraded` и алерт.

Медленный старт закрывают startup probe-ом, а не длинным `initialDelaySeconds` у liveness. Тогда у liveness остаются короткие настройки, а долгий прогрев не вызывает цикл рестартов.

## Kubernetes Probes

**Как kubelet использует эти endpoint-ы и что значат `periodSeconds` и `failureThreshold`?**

`httpGet` probe делает GET на path и port контейнера. Код от 200 до 399 — успех, любой другой — провал. Значит, 503 от `Unhealthy` проваливает probe, а 200 от `Degraded` нет.

Defaults: `periodSeconds` 10, `timeoutSeconds` 1, `failureThreshold` 3, `successThreshold` 1, `initialDelaySeconds` 0. Kubernetes считает probe проваленным после `failureThreshold` неудач подряд. Бюджет startup probe — `failureThreshold × periodSeconds`: 30 × 10 дают прогреву каталога до 300 секунд.

Три probes в Deployment смотрят на три path-а из Tags and Filtering:

```yaml
containers:
  - name: orders-api
    image: registry.example.com/orders-api:1.4.2
    ports:
      - containerPort: 8080
    startupProbe:
      httpGet:
        path: /health/startup   # прогрев кэша каталога
        port: 8080
      periodSeconds: 10
      failureThreshold: 30      # до 300 s на старт
    livenessProbe:
      httpGet:
        path: /health/live      # без проверок зависимостей
        port: 8080
    readinessProbe:
      httpGet:
        path: /health/ready     # OrdersDbContext + payment gateway
        port: 8080
```

Что происходит при провале каждого probe:

```mermaid
sequenceDiagram
    participant K as kubelet
    participant P as orders-api pod
    participant E as EndpointSlice controller
    K->>P: GET /health/live
    P-->>K: timeout ×3 подряд
    K->>P: kill + restart container
    K->>P: GET /health/ready
    P-->>K: 503 ×3 подряд
    K->>K: Pod condition Ready=false
    E->>E: убирает IP пода из EndpointSlices Service-ов
    Note over P: контейнер работает, kubelet продолжает probes
```

Что происходит с readiness при остановке пода, разобрано в [[Graceful Shutdown]]. Exec, tcp и grpc probes и их настройка — в [[Health Probes]].

## Pitfalls & Trade-offs

1. **Fallback policy закрывает probe.** `FallbackPolicy = RequireAuthenticatedUser` действует на любой endpoint без authorization metadata, и health endpoint тоже. kubelet не шлёт токен, его запрос отклоняется, и под никогда не становится ready. Решение — явно открыть probe endpoints:
   ```csharp
   app.MapHealthChecks("/health/ready", readyOptions).AllowAnonymous();
   ```
   Альтернатива — `ShortCircuit()`: endpoint отвечает сразу после routing, без authentication и authorization middleware. Подробнее о fallback policy — в [[Authorization]].
2. **Дорогие проверки под нагрузкой probes.** Каждый запрос к endpoint-у запускает все его проверки, таймера нет. kubelet опрашивает readiness 20 подов раз в 10 секунд, и каждый опрос шлёт запрос в PostgreSQL. Тяжёлый `SELECT` не укладывается в секунду, и probe проваливается без настоящего сбоя. Обычно хватает успешного соединения. Если кэшировать результат проверки, база отдохнёт, но статус будет отставать на время жизни кэша.
3. **Подробности на публичном endpoint-е.** JSON writer отдаёт описание каждой проверки, а после исключения это текст исключения. В нём бывает имя хоста базы. Через ingress это видит любой. Публичный path отдаёт только код, JSON живёт на внутреннем порту.
4. **`Degraded` оставляет под в трафике.** Readiness с `Degraded` отвечает 200, и probe проходит. Если degraded значит «не слать трафик», это задают явно:
   ```csharp
   ResultStatusCodes =
   {
       [HealthStatus.Healthy] = StatusCodes.Status200OK,
       [HealthStatus.Degraded] = StatusCodes.Status503ServiceUnavailable,
       [HealthStatus.Unhealthy] = StatusCodes.Status503ServiceUnavailable
   }
   ```
   Строгая readiness даёт меньше плохих ответов клиентам, но при частичном сбое из ротации выходит больше подов.
5. **Readiness, которая мигает.** Команда думает, что readiness проверяется один раз на старте, и кладёт туда нестабильную зависимость. Сеть до провайдера моргает, и под то и дело выпадает из Service. Лечат `failureThreshold` или `successThreshold` выше 1 (для readiness это разрешено, для liveness и startup — нет), либо убирают проверку из readiness.

## In Production

Orders API в Kubernetes: несколько подов, PostgreSQL, платёжный провайдер, кэш каталога. Liveness и readiness смотрели на один `/health` с проверкой базы. Сценарий: failover PostgreSQL на ~30 секунд. Все поды трижды проваливают liveness и рестартуют, потом пару минут греют каталог и бьют соединениями в базу. Вместо ~30 секунд сбоя — несколько минут ошибок от ingress на всё. Симптом: `RESTARTS` растёт у всех подов в одну и ту же минуту, а в логах нет ни одного unhandled exception.

```csharp
// ❌ BAD: проверка базы решает, рестартовать ли под
builder.Services.AddHealthChecks()
    .AddDbContextCheck<OrdersDbContext>();
app.MapHealthChecks("/health");   // Deployment: livenessProbe и readinessProbe → /health

// ✅ GOOD: база только в readiness, провайдер как Degraded, прогрев в startup
builder.Services.AddHealthChecks()
    .AddDbContextCheck<OrdersDbContext>(tags: ["ready"])
    .AddCheck<PaymentGatewayHealthCheck>("payment-gateway",
        failureStatus: HealthStatus.Degraded, tags: ["ready"], timeout: TimeSpan.FromMilliseconds(500))
    .AddCheck<CatalogCacheWarmupCheck>("catalog-warmup", tags: ["startup"]);

app.MapHealthChecks("/health/live", new HealthCheckOptions { Predicate = _ => false });
app.MapHealthChecks("/health/ready", new HealthCheckOptions { Predicate = r => r.Tags.Contains("ready") });
app.MapHealthChecks("/health/startup", new HealthCheckOptions { Predicate = r => r.Tags.Contains("startup") });
// Deployment: livenessProbe → /health/live, readinessProbe → /health/ready, startupProbe → /health/startup
```

С таким разделением failover базы выводит поды из Service, но не рестартует их. Кэш каталога остаётся тёплым, и холодного старта с штормом соединений нет. Во время failover у Service нет ни одного пода, и ingress ~30 секунд отдаёт ошибки. Это осознанная цена: 30 секунд вместо нескольких минут.

## Questions

> [!qard]- Чем liveness отличается от readiness и что делает Kubernetes при провале каждой?
> Liveness спрашивает, жив ли процесс; провал ведёт к рестарту контейнера.
> Readiness спрашивает, можно ли слать трафик; провал убирает под из Service, контейнер работает дальше.
> Отсюда и содержимое: в liveness только сам процесс, в readiness — зависимости, без которых под бесполезен.

> [!qard]- Стоит ли проверять базу данных в liveness probe? Почему?
> Нет. Рестарт пода базу не починит.
> Зато при сбое базы liveness проваливается у всех подов одновременно, и kubelet рестартует весь сервис: холодный старт и шторм соединений продлевают outage.
> Базу проверяют в readiness, и то с оглядкой: общий сбой может оставить Service вообще без подов.

> [!qard]- Как в ASP.NET Core сделать отдельные endpoint-ы для liveness и readiness?
> Повесить теги на регистрации проверок и вызвать `MapHealthChecks` дважды с разным `Predicate`.
> Для liveness `Predicate = _ => false`: ни одной проверки, 200, пока процесс отвечает.
> Для readiness `r => r.Tags.Contains("ready")`. Детальный JSON выносят на внутренний порт.

> [!qard]- Зачем нужен startup probe, если есть `initialDelaySeconds`?
> `initialDelaySeconds` — фиксированная пауза: короткая не спасает медленный старт, длинная задерживает обнаружение зависания.
> Startup probe отключает liveness и readiness до первого успеха и даёт старту бюджет `failureThreshold × periodSeconds`.
> Liveness после старта остаётся с короткими настройками.

> [!qard]- Что вернёт health endpoint, если одна проверка `Degraded`, а остальные `Healthy`, и как это повлияет на трафик?
> Итоговый статус — худший, то есть `Degraded`, и по умолчанию это 200.
> Kubernetes считает 200 успехом, так что под остаётся в Service.
> Если degraded должен выводить под из трафика, `Degraded` мапят на 503 через `ResultStatusCodes`; цена — больше подов вне ротации при частичных сбоях.

## Related

- [[Programming/DotNet/index|.NET]]
- [[Generic Host]]
- [[Graceful Shutdown]]
- [[Health Probes]]
- [[Dependency Injection]]
- [[Background Services]]
- [[Authorization]]
- [[Routing]]
- [[Middleware Pipeline]]
- [[Thread Pool Starvation]]

## References

- [Health checks in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/health-checks)
- [HealthCheckResult — .NET API reference](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.diagnostics.healthchecks.healthcheckresult)
- [HealthChecksBuilderAddCheckExtensions.AddCheck — .NET API reference](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.healthchecksbuilderaddcheckextensions.addcheck)
- [EntityFrameworkCoreHealthChecksBuilderExtensions.AddDbContextCheck — .NET API reference](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.entityframeworkcorehealthchecksbuilderextensions.adddbcontextcheck)
- [DefaultHealthCheckService.cs — dotnet/aspnetcore source](https://github.com/dotnet/dotnet/blob/main/src/aspnetcore/src/HealthChecks/HealthChecks/src/DefaultHealthCheckService.cs)
- [Liveness, Readiness, and Startup Probes — Kubernetes](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/)
- [Configure Liveness, Readiness and Startup Probes — Kubernetes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)
- [Pod Lifecycle — Kubernetes](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
- [Policy-based authorization in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/authorization/policies)
