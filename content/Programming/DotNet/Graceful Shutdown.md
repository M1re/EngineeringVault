---
publish: true
title: Graceful Shutdown
created: 2026-12-10
modified: 2026-12-15T14:59:37.654Z
published: 2026-12-15T14:59:37.654Z
tags:
  - aspnet-core
  - hosting
  - kubernetes
  - cancellation
summary: "Как .NET-приложение останавливается по SIGTERM: перестаёт брать новую работу, дожидается текущей и успевает выйти до SIGKILL."
status: done
order: 8
prereqs:
  - "[[Generic Host]]"
  - "[[CancellationToken]]"
---

> [!summary]
> Graceful shutdown — остановка, при которой приложение перестаёт брать новую работу, доделывает текущую и выходит до того, как его убьют.
> В .NET её запускает SIGTERM: host дренирует запросы Kestrel, останавливает фоновые сервисы и укладывается в `ShutdownTimeout`.
> В Kubernetes без этого каждый деплой даёт ошибки у клиентов и оборванную работу.

## Graceful vs Hard Stop

**При каждом деплое у клиентов всплеск ошибок, а пара заказов застревает в статусе Processing. Что пошло не так?**

Graceful shutdown — остановка в четыре шага: перестать брать новую работу, доделать текущую, освободить ресурсы и выйти.

Остановку начинает сигнал. SIGTERM — вежливая просьба: процесс перехватывает его и останавливается сам. Его шлют Kubernetes при удалении pod'а и `docker stop`. Ctrl+C в консоли — SIGINT, на нём .NET запускает ту же graceful-остановку.

SIGKILL перехватить нельзя. Процесс умирает сразу: не выполнится ни `finally`, ни callback остановки. Hosting-код .NET этот сценарий не обрабатывает.

Пример на всю заметку — Orders API в Kubernetes, три реплики, rolling update. `POST /orders` сохраняет заказ и кладёт `OrderPlaced` в `Channel`. Фоновый `OrderConfirmationService` читает канал, шлёт письмо и ставит заказу отметку `ConfirmationSent`.

## Shutdown Sequence

**Что делает ASP.NET Core-приложение между получением SIGTERM и выходом из `Main`?**

Сигнал ловит `ConsoleLifetime` — стандартный `IHostLifetime`. Он вызывает `IHostApplicationLifetime.StopApplication()`, и host начинает остановку. Что такое host и как он стартует — в [[Generic Host]].

Дальше шаги идут строго по порядку:

1. Срабатывает токен `ApplicationStopping`. Остановка ждёт, пока выполнятся все его callbacks, так что долгий callback задерживает всё остальное.
2. Host вызывает `StopAsync` у hosted services в обратном порядке регистрации (если не включён `ServicesStopConcurrently`).
3. Срабатывает `ApplicationStopped`, `RunAsync` возвращается, `Main` заканчивается.

Kestrel — тоже hosted service, он живёт внутри `GenericWebHostService`. `WebApplicationBuilder` регистрирует его после твоих сервисов, поэтому останавливается он первым. HTTP-запросы дренируются раньше, чем останавливается `OrderConfirmationService`.

`StopAsync` host'а ограничен `HostOptions.ShutdownTimeout` — 30 секунд по умолчанию. Когда время вышло, host отменяет токен, переданный в `StopAsync`. По этому токену Kestrel обрывает соединения, а `BackgroundService` перестаёт ждать `ExecuteAsync`. Незаконченная работа обрывается, когда процесс выходит.

Сам host задачи не оставляет: ждёт их все. Свой `IHostedService`, который игнорирует токен, держит остановку до SIGKILL.

Порядок остановки Orders API:

```mermaid
sequenceDiagram
    participant K as Kubernetes
    participant L as ConsoleLifetime
    participant H as Host
    participant S as Kestrel
    participant O as OrderConfirmationService
    K->>L: SIGTERM
    L->>H: StopApplication()
    H->>H: callbacks ApplicationStopping
    H->>S: StopAsync (первым)
    S-->>H: запросы дренированы
    H->>O: StopAsync
    O-->>H: ExecuteAsync завершён
    H->>H: callbacks ApplicationStopped
    H-->>K: Main закончился, процесс вышел
```

## Draining Kestrel

**Запрос на оформление заказа пришёл за секунду до SIGTERM. Клиент получит ответ?**

Получит, если запрос успеет до таймаута. На остановке Kestrel закрывает порты и перестаёт принимать новые соединения. Запросы, которые уже в работе, он доделывает.

Открытые keep-alive соединения новых запросов больше не берут. По HTTP/2 и HTTP/3 клиенту уходит `GOAWAY`. По HTTP/1.1 сервер ставит в ответ `Connection: close`. Следующий запрос клиент шлёт по новому соединению, и балансировщик отправляет его на живой pod.

Когда `ShutdownTimeout` истёк, Kestrel принудительно обрывает оставшиеся соединения и запросы. Клиент получает ошибку, в логах тоже ошибки.

Отсюда следствие для запроса, который сам не заканчивается, например стрима статусов заказа. Kestrel дождётся таймаута и оборвёт его. Долгие операции должны сами слушать `ApplicationStopping`. Такой endpoint связывает `ApplicationStopping` и `HttpContext.RequestAborted` в один токен и сам завершает ответ. Как связывать токены — в [[CancellationToken]].

## Stopping Background Work

**Почему фоновый обработчик останавливается посреди заказа, а письмо уходит дважды?**

`BackgroundService.StopAsync` отменяет `stoppingToken` и ждёт завершения `ExecuteAsync`. Ждёт не дольше, чем сработает токен самого `StopAsync`, то есть `ShutdownTimeout`. Остальное про `ExecuteAsync` — в [[Background Services]].

Правило: проверять `stoppingToken` между единицами работы, а не внутри. Единица работы здесь — «отправить письмо + поставить отметку». Если отмена прилетит между этими шагами, письмо уйдёт, а отметка нет. После рестарта заказ обработают ещё раз.

Буфер `Channel` живёт в памяти процесса. На остановке writer закрывают через `TryComplete`, и `ReadAllAsync()` без токена завершится, когда дочитает оставшиеся элементы. Закрыть writer помогает `stoppingToken.Register`: callback выполнится в момент отмены.

После закрытия `TryWrite` вернёт `false`. Но Kestrel к этому моменту уже остановлен, так что запросы, которые пишут в канал, уже дренированы.

Это best effort: при SIGKILL буфер пропадает вместе с процессом. Работа, которая должна пережить рестарт, живёт в брокере или в [[Transactional Outbox]].

Тот же consumer (`OrderConfirmationService(Channel<OrderPlaced> emails, IEmailSender sender, IOrderRepository orders) : BackgroundService`) в двух вариантах:

```csharp
// ❌ BAD: токен остановки внутри единицы работы
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    await foreach (OrderPlaced order in emails.Reader.ReadAllAsync(stoppingToken))
    {
        await sender.SendOrderConfirmationAsync(order, stoppingToken);
        // SIGTERM пришёл здесь: письмо ушло, отметка падает с OperationCanceledException.
        // После рестарта заказ без отметки → второе письмо. Остаток буфера потерян.
        await orders.MarkConfirmationSentAsync(order.OrderId, stoppingToken);
    }
}

// ✅ GOOD: остановка между заказами, буфер дочитывается
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    // SIGTERM → writer закрыт: новых заказов в канале не будет
    stoppingToken.Register(() => emails.Writer.TryComplete());

    // Без токена: цикл закончится, когда буфер опустеет
    await foreach (OrderPlaced order in emails.Reader.ReadAllAsync())
    {
        // Единица работы целиком: письмо и отметка
        await sender.SendOrderConfirmationAsync(order, CancellationToken.None);
        await orders.MarkConfirmationSentAsync(order.OrderId, CancellationToken.None);
    }
}
```

## Timeout Budget

**`ShutdownTimeout` 30 секунд и `terminationGracePeriodSeconds` 30 секунд. Что не так?**

Таймеры вложены друг в друга. Grace period Kubernetes (по умолчанию 30 s) покрывает и preStop, и остановку контейнера после SIGTERM. Когда он истёк, процессы получают SIGKILL.

`ShutdownTimeout` начинает тикать после SIGTERM, а SIGTERM приходит только после preStop. С preStop 10 s и `ShutdownTimeout` 30 s host'у нужно до 40 s, а SIGKILL придёт на 30-й секунде. Даже без preStop равные таймеры не оставляют запаса на `ApplicationStopped` и выход процесса.

Правило: `preStop + ShutdownTimeout + запас < terminationGracePeriodSeconds`.

| Таймер | Где задают | По умолчанию | Когда истёк |
|---|---|---|---|
| grace period | `terminationGracePeriodSeconds` в pod spec | 30 s | SIGKILL всем процессам |
| preStop `sleep` | `lifecycle.preStop` | нет | Kubernetes шлёт SIGTERM |
| `ShutdownTimeout` | `HostOptions` в приложении | 30 s | токен `StopAsync` отменён, Kestrel обрывает соединения |

Своё число host берёт из `HostOptions`:

```csharp
// Program.cs: 20 s на остановку host'а; grace period в pod spec — 45 s
builder.Services.Configure<HostOptions>(options =>
    options.ShutdownTimeout = TimeSpan.FromSeconds(20));
```

## Kubernetes preStop

**Приложение дренирует запросы правильно, но при rolling update клиенты всё равно получают ошибки. Почему?**

Когда pod удаляют, две вещи происходят одновременно. Control plane убирает pod из EndpointSlices. Kubelet начинает остановку: запускает preStop и только после него шлёт SIGTERM процессу 1.

Ingress и kube-proxy узнают об удалении endpoint'а не мгновенно, и документация не называет величину задержки. Без preStop SIGTERM приходит сразу, Kestrel закрывает порты, а трафик на pod ещё идёт. Клиенты получают connection refused.

Фикс — preStop, который просто ждёт. Pod обслуживает запросы, пока маршруты обновляются, а SIGTERM приходит после паузы. Длину паузы подбирают под задержку своего ingress, в примере — 10 s.

Для паузы есть встроенный handler `sleep` (feature gate `PodLifecycleSleepAction`): alpha в 1.29, beta в 1.30, stable в 1.34. Альтернатива — `exec` с командой, но тогда её бинарь должен быть в образе.

Readiness probe для этого не нужна: terminating endpoint всегда `ready: false`. Пробы — в [[Health Checks]].

Гонка на rolling update и её фикс:

```mermaid
sequenceDiagram
    participant CP as Control plane
    participant IN as Ingress
    participant KL as Kubelet
    participant P as Orders API pod
    CP->>CP: убрать pod из EndpointSlice
    KL->>P: preStop sleep 10 s
    Note over IN,P: ingress ещё шлёт запросы, pod их обслуживает
    CP-->>IN: endpoints обновлены
    KL->>P: SIGTERM после preStop
    P->>P: Kestrel дренирует запросы и выходит
```

```yaml
spec:
  terminationGracePeriodSeconds: 45   # 10 preStop + 20 ShutdownTimeout + запас
  containers:
    - name: orders-api
      image: orders-api:1.4.2
      lifecycle:
        preStop:
          sleep:
            seconds: 10               # маршруты успевают обновиться до SIGTERM
```

## Pitfalls & Trade-offs

1. **Shell form `CMD` / `ENTRYPOINT`.** Docker оборачивает команду в `/bin/sh -c`, PID 1 становится shell, а он сигналы не пересылает.
   `dotnet` SIGTERM не видит, ни одна строка graceful-кода не запускается.
   Контейнер висит весь grace period (30 s в Kubernetes, 10 s у `docker stop` на Linux) и получает SIGKILL.
   Фикс — exec form или `exec` в начале shell-команды.
2. **Блокирующий код в `ApplicationStopping`.** Например, callback синхронно отправляет метрики через `.GetAwaiter().GetResult()`.
   Пока он не вернётся, host дальше не идёт, а grace period тикает.
   Kestrel и `OrderConfirmationService` получают меньше времени на дренаж.
   Долгую работу переносят в `StopAsync` своего hosted service, где есть токен с таймаутом.
3. **Trade-off: длинный grace period.** Выигрываешь время для долгих запросов и батчей.
   Платишь медленным rolling update и scale-down: зависший pod занимает ресурсы до самого SIGKILL.
   Длинную работу дешевле сделать возобновляемой с checkpoint'ами, чем растягивать таймаут.
4. **preStop через `exec` в chiseled-образе.** `command: ["sh", "-c", "sleep 10"]` работать не может: в chiseled-образах .NET нет shell.
   Hook падает, kubelet убивает контейнер и пишет событие `FailedPreStopHook`.
   Паузы нет, ошибки на деплое возвращаются. Вместо `exec` берут встроенный handler `sleep`.
5. **Trade-off: `Channel` в памяти vs брокер.** Канал быстрый и не требует инфраструктуры, дренаж закрывает обычный деплой.
   Платишь тем, что любое падение процесса, например OOMKill, теряет всё содержимое буфера.
   Брокер или outbox переживают рестарт, но это лишний компонент и доставка at-least-once: consumer обязан быть идемпотентным.

## In Production

Orders API, rolling update по трём pod'ам. Каждый pod останавливается ровно 30 секунд. У ingress на деплое всплеск ошибок, часть клиентов получает письмо-подтверждение дважды.

Причин четыре. Образ запускал приложение в shell form, и SIGTERM до .NET не доходил. preStop не было. `ShutdownTimeout` совпадал с grace period — оба 30 s. Consumer передавал `stoppingToken` в отметку «отправлено».

Первая причина объясняет ровные 30 секунд — SIGTERM не доходил, остановку делал SIGKILL:

```dockerfile
# ❌ BAD: PID 1 — /bin/sh, SIGTERM до dotnet не доходит, через grace period приходит SIGKILL
CMD dotnet Orders.Api.dll

# ✅ GOOD: exec form — dotnet сам PID 1 и получает SIGTERM
ENTRYPOINT ["dotnet", "Orders.Api.dll"]
```

Остальное — из разделов выше: preStop `sleep` 10 s, `ShutdownTimeout` 20 s, grace period 45 s, отметка с `CancellationToken.None`. После исправления pod останавливается за время дренажа, а не за весь grace period. Всплеск ошибок на деплое и повторные письма исчезают.

## Questions

> [!qard]- Что происходит в ASP.NET Core-приложении после SIGTERM?
> `ConsoleLifetime` переводит сигнал в `StopApplication()`, и host останавливается в фиксированном порядке.
> Сначала callbacks `ApplicationStopping`, затем `StopAsync` hosted services в обратном порядке регистрации: Kestrel первым, фоновые сервисы после него. В конце `ApplicationStopped`.
> Всё ограничено `ShutdownTimeout`, 30 s по умолчанию. Сервисы, которые слушают токен, по таймауту сдаются, а сервис, который его игнорирует, держит остановку.

> [!qard]- Как остановить `BackgroundService`, чтобы не потерять и не задвоить работу?
> Смотреть на `stoppingToken` только между единицами работы. Шаги внутри единицы выполнять с `CancellationToken.None`.
> In-memory буфер дочитать: по отмене закрыть writer и читать `ReadAllAsync()` без токена.
> Это best effort. Что должно пережить падение процесса, кладут в брокер или outbox, а consumer делают идемпотентным.

> [!qard]- Почему при rolling update в Kubernetes бывают ошибки, даже если приложение корректно дренирует запросы?
> Удаление pod'а из EndpointSlices и его остановка идут параллельно. Ingress ещё шлёт трафик, а Kestrel уже закрыл порты.
> Лечится preStop-паузой: SIGTERM приходит позже, когда маршруты обновились.
> Пауза удлиняет каждый деплой и тратит grace period, поэтому grace period увеличивают на её длину.

> [!qard]- Как согласовать `ShutdownTimeout` и `terminationGracePeriodSeconds`?
> Grace period — внешний таймер: внутри него preStop, потом обработка SIGTERM, потом SIGKILL.
> Значит, grace period больше суммы preStop, `ShutdownTimeout` и запаса на выход процесса: 10 + 20 + запас → 45 s.
> При равных значениях SIGKILL приходит раньше, чем host закончил дренаж.

> [!qard]- Что происходит с долгоживущими запросами при остановке и как их закрыть аккуратно?
> Kestrel не берёт новые соединения, а активные запросы ждёт до `ShutdownTimeout`, потом обрывает.
> Запрос, который сам не заканчивается, по таймауту оборвётся с ошибкой у клиента.
> Аккуратно — завершить его самому: связать `ApplicationStopping` с `RequestAborted` в один токен и закрыть ответ, когда он сработает.
> Клиенту всё равно нужен reconnect: он переподключится к другому pod'у.

## Related

- [[Programming/DotNet/index|.NET]]
- [[Generic Host]]
- [[Background Services]]
- [[CancellationToken]]
- [[Timers]]
- [[Channels]]
- [[Health Checks]]
- [[Transactional Outbox]]

## References

- [.NET Generic Host](https://learn.microsoft.com/en-us/dotnet/core/extensions/generic-host)
- [.NET Generic Host in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/generic-host)
- [Background tasks with hosted services in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/hosted-services)
- [IHostApplicationLifetime.ApplicationStopping](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.ihostapplicationlifetime.applicationstopping)
- [HostOptions.ShutdownTimeout](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.hostoptions.shutdowntimeout)
- [Host.cs (dotnet/runtime)](https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/Microsoft.Extensions.Hosting/src/Internal/Host.cs)
- [BackgroundService.cs (dotnet/runtime)](https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/Microsoft.Extensions.Hosting.Abstractions/src/BackgroundService.cs)
- [WebApplicationBuilder.cs (dotnet/aspnetcore)](https://raw.githubusercontent.com/dotnet/aspnetcore/main/src/DefaultBuilder/src/WebApplicationBuilder.cs)
- [Channels](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels)
- [Kubernetes: Pod termination](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/)
- [Kubernetes: Container Lifecycle Hooks](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)
- [KEP-3960: Sleep action for PreStop hook](https://www.kubernetes.dev/resources/keps/3960/)
- [Dockerfile reference: ENTRYPOINT / CMD](https://docs.docker.com/reference/dockerfile/)
- [docker container stop](https://docs.docker.com/reference/cli/docker/container/stop/)
- [signal(7)](https://man7.org/linux/man-pages/man7/signal.7.html)
- [Announcing .NET Chiseled Containers](https://devblogs.microsoft.com/dotnet/announcing-dotnet-chiseled-containers/)
