---
publish: true
title: Configuration and Options
created: 2026-07-09
modified: 2026-12-15T14:59:38.995Z
published: 2026-12-15T14:59:38.995Z
tags:
  - configuration
  - options-pattern
  - aspnet-core
summary: IConfiguration собирает ключи из нескольких provider-ов, и для одного ключа побеждает provider, добавленный последним; Options pattern биндит секцию на класс, IOptions, IOptionsSnapshot и IOptionsMonitor отличаются lifetime и reload, а ValidateOnStart роняет приложение с плохой конфигурацией на старте.
status: done
order: 3
prereqs:
  - "[[Dependency Injection]]"
---

> [!summary]
> `IConfiguration` — плоский словарь строк, собранный из нескольких provider-ов: JSON-файлы, environment variables, user secrets, command line. Для одного ключа побеждает provider, добавленный последним.
> Options pattern биндит секцию на класс и отдаёт его через `IOptions<T>`, `IOptionsSnapshot<T>` или `IOptionsMonitor<T>`. Без валидации на старте опечатка в ключе всплывает только на первом платеже в проде.

## Configuration Sources

**Откуда `OrderService` берёт строку подключения и ключ платёжного шлюза, и что такое `IConfiguration`?**

`IConfiguration` даёт один общий вид на данные из нескольких источников — provider-ов: JSON-файлов, environment variables, user secrets, command line, Azure Key Vault. Код читает ключи, а не файлы, и не знает, откуда пришло значение.

Иерархию задаёт `:` в ключе: вложенный JSON-объект превращается в ключ `Payments:TimeoutSeconds`. Ключи регистронезависимы: `payments:timeoutseconds` — тот же ключ. Каждое значение — строка; в `int` или `TimeSpan` её превращают при чтении или при binding.

Читают через индексатор `configuration["Payments:TimeoutSeconds"]`, `GetSection("Payments")` или `GetValue<int>(...)`. `GetConnectionString("Shop")` — сокращение для `GetSection("ConnectionStrings")["Shop"]`.

`:` в имени environment variable работает не на всех платформах: Bash его не поддерживает. Поэтому пишут `__`, и при чтении конфигурации .NET заменяет его на `:`. Так Kubernetes и Docker передают настройки в контейнер.

Один и тот же ключ в JSON, в виде ключа конфигурации и в виде environment variable:

```json
// appsettings.json
{
  "ConnectionStrings": { "Shop": "Host=db;Database=shop" },
  "Payments": {
    "BaseUrl": "https://api.payments.example",
    "TimeoutSeconds": 30   // ключ Payments:TimeoutSeconds
  }
  // Payments:ApiKey в файле нет: под получает его как env var Payments__ApiKey
}
```

## Override Order

**`Payments:TimeoutSeconds` задан и в `appsettings.json`, и в environment variable пода. Какое значение получит приложение?**

Значение из environment variable. Если ключ задан в нескольких provider-ах, побеждает provider, добавленный последним, а каждый `Add*` ставит provider в конец списка. Слияние идёт по ключу, а не по файлу: ключ, которого нет в позднем provider-е, берётся из раннего.

`WebApplication.CreateBuilder` добавляет provider-ы в таком порядке, от слабого к сильному:

1. `appsettings.json`;
2. `appsettings.{Environment}.json`;
3. user secrets — только в environment `Development`;
4. environment variables без префикса `ASPNETCORE_` или `DOTNET_`;
5. аргументы command line.

У `Host.CreateApplicationBuilder` порядок тот же. Environment выбирает, какой `appsettings.{Environment}.json` читать, и включает user secrets; откуда он берётся, разобрано в [[Generic Host]].

Отсюда главное следствие: один образ работает во всех окружениях. Под меняет один ключ через environment variable, без пересборки. Provider, добавленный после стандартных, например `builder.Configuration.AddAzureKeyVault(...)`, перекрывает их все.

User secrets — JSON-файл в профиле пользователя, вне репозитория. Он не шифруется и нужен только для разработки. Секреты в проде приходят из environment variables или из vault-provider-а: см. [[Secrets Management]]. Key Vault provider по умолчанию читает секреты один раз и держит их до рестарта; для ротации задают `ReloadInterval`.

```mermaid
flowchart LR
    A["appsettings.json<br/>TimeoutSeconds: 30"] --> B["appsettings.Production.json<br/>ключа нет"]
    B --> C["user secrets<br/>только Development"]
    C --> D["environment variables<br/>Payments__TimeoutSeconds=10"]
    D --> E["command line<br/>ключа нет"]
    E --> R(["Payments:TimeoutSeconds = 10"])
```

## Options Pattern

**Зачем `IOptions<PaymentOptions>`, если можно прочитать `configuration["Payments:ApiKey"]` прямо в сервисе?**

Сырой `IConfiguration`, который читают по всему коду, плохо масштабируется. Options pattern биндит секцию на обычный класс: `PaymentOptions` получает значения секции `Payments`, а сервис принимает `IOptions<PaymentOptions>`.

Что это даёт:

- типы вместо строковых ключей, разбросанных по коду;
- сервис зависит только от тех настроек, которые использует;
- unit-тесту хватает `Options.Create(new PaymentOptions { ... })`, конфигурация не нужна.

Binder сопоставляет ключи секции с public-свойствами класса и конвертирует строки. Свойство без ключа сохраняет значение по умолчанию. Ключ без свойства молча игнорируется. Поэтому опечатка в ключе не роняет приложение, а оставляет `ApiKey = null`.

Секция → класс → конструктор сервиса. Имя секции лежит константой в классе, чтобы не плодить вторую строку:

```csharp
// Program.cs
builder.Services.AddOptions<PaymentOptions>()
    .Bind(builder.Configuration.GetSection(PaymentOptions.SectionName));

// PaymentOptions.cs
public sealed class PaymentOptions
{
    public const string SectionName = "Payments";
    public string BaseUrl { get; set; } = "";
    public string? ApiKey { get; set; }
    public int TimeoutSeconds { get; set; } = 30;
}

// PaymentGatewayClient.cs
public sealed class PaymentGatewayClient(HttpClient http, IOptions<PaymentOptions> options)
{
    public Task<HttpResponseMessage> ChargeAsync(ChargeRequest request, CancellationToken ct) =>
        http.PostAsJsonAsync($"{options.Value.BaseUrl}/charges", request, ct);
}
```

## IOptions vs IOptionsSnapshot vs IOptionsMonitor

**Чем отличаются `IOptions`, `IOptionsSnapshot` и `IOptionsMonitor`, и какой из них можно внедрить в singleton?**

| Интерфейс | Lifetime | Когда строится значение | Видит reload | Named options |
|---|---|---|---|---|
| `IOptions<T>` | Singleton | один раз, при первом `.Value` | нет | нет |
| `IOptionsSnapshot<T>` | Scoped | один раз на scope, в вебе — на HTTP-запрос | со следующего запроса | да, `Get(name)` |
| `IOptionsMonitor<T>` | Singleton | `CurrentValue` кэшируется и пересчитывается после изменения | да, плюс callback `OnChange` | да, `Get(name)` |

Выбор:

- конфигурация не меняется до рестарта — `IOptions<T>`;
- scoped-сервису нужно одно значение на весь запрос — `IOptionsSnapshot<T>`;
- singleton или `BackgroundService` должен видеть новые значения — `IOptionsMonitor<T>`.

`IOptionsSnapshot<T>` зарегистрирован как Scoped, поэтому в singleton его внедрить нельзя. Это captive dependency, подробно — в [[Dependency Injection]].

Named options — несколько конфигураций одного типа: `Configure<PaymentOptions>("Stripe", section)` и `monitor.Get("Stripe")`; имена чувствительны к регистру.

## Validation

**В ключе опечатка. Приложение стартовало, health check зелёный, а первый платёж упал через час. Как упасть на старте?**

По умолчанию валидация ленивая. Она запускается, когда код впервые обращается к значению options, и бросает `OptionsValidationException` прямо там, внутри запроса. До первого платежа ошибку никто не видит.

Проверки задают тремя способами:

- атрибуты data annotations на классе (`[Required]`, `[Range]`, `[Url]`) плюс `ValidateDataAnnotations()`;
- лямбда `Validate(o => o.TimeoutSeconds > 0, "TimeoutSeconds must be positive")`;
- класс, реализующий `IValidateOptions<T>`.

`ValidateOnStart()` переносит проверку со времени выполнения на старт. Проверка идёт при старте host-а, до запуска hosted services, и ошибка прерывает старт. Под с плохой конфигурацией падает сразу, а не на первом платеже. `AddOptionsWithValidateOnStart<T>()` — короткая форма, которая сама вызывает `ValidateOnStart`.

Data annotations не проверяют вложенные объекты. Вложенный объект проверяется, только если свойство помечено `[ValidateObjectMembers]`, элементы коллекции — `[ValidateEnumeratedItems]`.

Одна и та же регистрация без проверки и с проверкой на старте:

```csharp
// ❌ BAD: опечатка в имени секции → ApiKey == null, упадёт на первом платеже
builder.Services.Configure<PaymentOptions>(builder.Configuration.GetSection("Payment"));

// ✅ GOOD: [Required] на ApiKey, [Url] на BaseUrl, [Range(1, 120)] на TimeoutSeconds
builder.Services.AddOptions<PaymentOptions>()
    .Bind(builder.Configuration.GetSection(PaymentOptions.SectionName))
    .ValidateDataAnnotations()
    .ValidateOnStart();   // ошибка здесь → host не стартует
```

Source-generated validator пишет те же проверки при компиляции, без reflection, и совместим с AOT. Он включён по умолчанию с `Microsoft.Extensions.Options` 8+, а `ValidateDataAnnotations()` с ним не нужен:

```csharp
[OptionsValidator]
public partial class PaymentOptionsValidator : IValidateOptions<PaymentOptions> { }

builder.Services.AddSingleton<IValidateOptions<PaymentOptions>, PaymentOptionsValidator>();
```

## Reload

**Поменяли `appsettings.json` на сервере или обновили ConfigMap. Подхватит ли приложение новые значения без рестарта?**

Стандартный builder подключает `appsettings.json` и `appsettings.{Environment}.json` с `reloadOnChange: true`, и правка вступает в силу сразу после сохранения файла. Уведомления об изменениях умеют только файловые provider-ы: JSON, XML, INI, KeyPerFile, user secrets. ConfigMap, переданный в под как environment variables, обновится только после рестарта пода.

Новое значение из файла видят не все:

- `IOptionsMonitor<T>` — при следующем `CurrentValue`, плюс вызывает `OnChange`;
- `IOptionsSnapshot<T>` — со следующего запроса;
- `IOptions<T>` — никогда.

ConfigMap, смонтированный как volume, обновляется в поде с задержкой до kubelet sync period. Через `subPath` обновления не приходят вообще. В Docker и на сетевых дисках уведомления об изменениях файла могут не приходить; `DOTNET_USE_POLLING_FILE_WATCHER=true` включает опрос.

`ValidateOnStart` проверяет конфигурацию только на старте. Значение, пришедшее через reload, он не проверяет.

`OutboxPublisher` — singleton, поэтому берёт `IOptionsMonitor`. Вся разница в том, где читается `CurrentValue`:

```csharp
// ❌ BAD: BatchSize прочитан один раз при создании, reload потерян
public sealed class OutboxPublisher(IOptionsMonitor<OutboxOptions> monitor, IOutboxStore store)
    : BackgroundService
{
    private readonly int _batchSize = monitor.CurrentValue.BatchSize;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            await store.PublishPendingAsync(_batchSize, stoppingToken);   // всегда старое значение
            await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken);
        }
    }
}

// ✅ GOOD: CurrentValue читается на каждый батч
public sealed class OutboxPublisher(IOptionsMonitor<OutboxOptions> monitor, IOutboxStore store)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            int batchSize = monitor.CurrentValue.BatchSize;   // одно значение на весь батч
            await store.PublishPendingAsync(batchSize, stoppingToken);
            await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken);
        }
    }
}
```

## Pitfalls & Trade-offs

1. **Массивы сливаются по индексу.** В `appsettings.json` `AllowedCurrencies` — `["USD", "EUR", "GBP"]`, в `appsettings.Production.json` — `["USD"]`.
   Массив хранится как ключи `AllowedCurrencies:0`, `:1`, `:2`, и Production-файл перекрывает только `:0`.
   В проде у магазина три валюты вместо одной.
   Решение: одинаковые индексы во всех источниках или список одной строкой через разделитель.

2. **Секреты в `appsettings.json` в git.** Файл с ключом шлюза закоммитили один раз — ключ остаётся в истории, даже если строку удалили.
   Environment variables тоже лежат открытым текстом: их прочитает любой, кто получил доступ к машине или процессу.
   Ключ после утечки остаётся только ротировать.

3. **Ждут reload, а сервис держит `IOptions<T>`.** Админ поднял `BatchSize` в ConfigMap, файл в поде обновился, а `OutboxPublisher` работает со старым лимитом до рестарта.
   Ни ошибки, ни строки в логе: никто не замечает, что правка не применилась.
   Команде стоит явно договориться, какие настройки меняются на лету, и проверять это тестом.

4. **Reload переносит ошибки конфигурации в runtime.** Выигрыш: настройка меняется без рестарта.
   Цена: плохое значение попадает в работающее приложение в обход деплоя, ревью и проверки на старте.
   Поэтому многие команды считают конфигурацию неизменяемой: любая правка — это новый деплой.

5. **`IOptionsMonitor` против `IOptionsSnapshot`.** Monitor даёт свежие значения, но значение может смениться посреди операции.
   Snapshot даёт одно значение на запрос, но в каждом новом scope заново делает binding и валидацию, даже если конфигурация не менялась.
   Если это заметно по latency, Learn советует захватить `CurrentValue` один раз в начале scope, например в middleware.

## In Production

**Платёжный сервис в Kubernetes, опечатка в манифесте.** В манифесте написали `Payments_ApiKey` с одним подчёркиванием. Разделителем иерархии в именах environment variables документирован только `__`, а `Payments_ApiKey` — не `Payments__ApiKey`. Ключ `Payments:ApiKey` остаётся незаданным, binder оставляет `ApiKey = null`. Поды стартуют, readiness зелёный, а каждый платёж получает 401 от шлюза. Узнают об этом от клиентов.

```yaml
env:
  - name: Payments_ApiKey     # ❌ BAD: ключ Payments:ApiKey не появится
    valueFrom: { secretKeyRef: { name: payments, key: api-key } }
  - name: Payments__ApiKey    # ✅ GOOD: __ становится :
    valueFrom: { secretKeyRef: { name: payments, key: api-key } }
```

Исправление в два шага: `__` в манифесте и проверка на старте, чтобы следующая опечатка не дошла до клиентов:

```csharp
builder.Services.AddOptions<PaymentOptions>()
    .Bind(builder.Configuration.GetSection(PaymentOptions.SectionName))
    .ValidateDataAnnotations()   // [Required] на ApiKey
    .ValidateOnStart();          // ключа нет → под падает при старте
```

Теперь под с опечаткой падает при старте и уходит в CrashLoopBackOff. Новая версия не становится ready, rolling update не идёт дальше, а трафик обслуживают старые поды. Чем падение на старте отличается от readiness, разобрано в [[Health Checks]]; как поды останавливаются, когда rollout идёт штатно, — в [[Graceful Shutdown]].

## Questions

> [!qard]- В каком порядке ASP.NET Core читает источники конфигурации, и кто побеждает при конфликте?
> Побеждает provider, добавленный последним. От сильного к слабому: command line, environment variables, user secrets (только Development), `appsettings.{Environment}.json`, `appsettings.json`.
> Слияние идёт по отдельным ключам, поэтому слабый слой отдаёт всё, что сильный не задал.
> Порядок вызовов `Add*` в `Program.cs` и есть приоритет: Key Vault, добавленный в конце, перекроет даже command line.

> [!qard]- Зачем Options pattern вместо чтения `IConfiguration` напрямую?
> Класс с типами вместо строковых ключей по всему коду; Learn называет это предпочтительным способом.
> Каждый сервис зависит только от своей секции, и настройки разных частей не связаны.
> Тест создаёт options через `Options.Create(...)`, без JSON. Цена: класс и регистрация на каждую секцию, а опечатку в ключе без валидации binder не заметит.

> [!qard]- Чем отличаются `IOptions`, `IOptionsSnapshot` и `IOptionsMonitor`? Что внедрить в singleton?
> `IOptions` и `IOptionsMonitor` — singleton-ы, `IOptionsSnapshot` — scoped.
> Первый фиксирует значение навсегда, второй строит его заново в каждом запросе, третий кэширует и пересчитывает после изменения файла.
> В singleton — `IOptions`, если reload не нужен, иначе `IOptionsMonitor`; Snapshot туда не внедрится.

> [!qard]- Как сделать, чтобы неверная конфигурация роняла приложение на старте, а не на первом запросе?
> Без настройки валидаторы срабатывают при первом обращении к значению, то есть уже в запросе.
> `ValidateOnStart()` или `AddOptionsWithValidateOnStart<T>()` проверяют options при старте host-а. `ValidateOnStart` проверяет только старт: значение, пришедшее через reload, он не проверяет.
> Для trimming и AOT — `[OptionsValidator]`: проверки генерируются при компиляции.

> [!qard]- Где хранить секреты локально и в проде?
> Локально — user secrets: JSON в профиле пользователя, вне репозитория, но без шифрования.
> В проде — environment variables из secret store или vault-provider, например `AddAzureKeyVault`. В `appsettings.json` в git — никогда.
> Key Vault provider по умолчанию кэширует секреты на всё время жизни приложения, так что ротация требует `ReloadInterval` или рестарта.

> [!qard]- Как поменять настройку без рестарта, и что при этом не обновится?
> Поправить `appsettings*.json`: стандартный builder подключает их с `reloadOnChange: true`.
> Не обновятся environment variables (уведомления об изменениях есть только у файловых provider-ов; ConfigMap как env vars требует рестарта пода), ConfigMap через `subPath`, код на `IOptions<T>` и копия `CurrentValue` в поле.
> Многие команды всё равно меняют конфигурацию деплоем: он проходит ревью и валидацию на старте.

## Related

- [[Programming/DotNet/index|.NET]]
- [[Dependency Injection]]
- [[Generic Host]]
- [[Health Checks]]
- [[Graceful Shutdown]]
- [[Background Services]]
- [[Secrets Management]]

## References

- [Configuration in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/configuration/)
- [Configuration in .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/configuration)
- [Configuration providers in .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/configuration-providers)
- [Options pattern in .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/options)
- [Compile-time options validation source generation — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/options-validation-generator)
- [Safe storage of app secrets in development — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/app-secrets)
- [Azure Key Vault configuration provider — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/security/key-vault-configuration)
- [ConfigMaps — Kubernetes documentation](https://kubernetes.io/docs/concepts/configuration/configmap/)
- [OptionsMonitor.cs — dotnet/runtime](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Options/src/OptionsMonitor.cs)
- [Host.cs — dotnet/runtime](https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Hosting/src/Internal/Host.cs)
