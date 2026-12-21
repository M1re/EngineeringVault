---
publish: true
title: Dependency Injection
created: 2026-07-09
modified: 2026-12-21T14:03:56.023Z
published: 2026-12-21T14:03:56.023Z
tags:
  - dependency-injection
  - aspnet-core
  - service-lifetime
summary: "Класс перечисляет зависимости в конструкторе, а контейнер создаёт их сам и решает, сколько живёт каждый объект: transient, scoped или singleton. Главная ошибка — singleton, который держит scoped-сервис."
format: focused
status: done
order: 2
---

> [!summary]
> Класс не создаёт свои зависимости сам, а перечисляет их в конструкторе. Контейнер вызывает конструкторы за него и решает, сколько живёт каждый объект: до конца запроса, всё время работы приложения или одно использование. Большинство ошибок здесь — долгоживущий объект, который держит короткоживущий.

## Constructor Injection

Класс не создаёт свои зависимости сам, а перечисляет их в конструкторе. Разница видна на одном сервисе заказов:

```csharp
public sealed class OrderService          // ❌ сам создаёт репозиторий
{
    private readonly SqlOrderRepository _orders = new("Server=db01;Database=Shop");
}

public sealed class OrderService(IOrderRepository orders)  // ✅ получает готовый
{
    public Task<Order?> FindAsync(int id) => orders.FindAsync(id);
}
```

В первом варианте `OrderService` намертво привязан к SQL Server и к одной строке подключения. Во втором он знает только интерфейс, а готовый объект ему передают снаружи. Этот приём и называется dependency injection: зависимость приходит в класс через конструктор, а не создаётся внутри.

Отсюда две практические выгоды. Реализацию меняют в одном месте, там, где собирается приложение, а не в каждом классе. А в unit-тесте в конструктор передают fake-репозиторий со списком в памяти, и тест проходит без базы.

## Service Container

Кто-то должен вызвать все конструкторы в правильном порядке, и в .NET это делает один объект. Ему заранее сообщают, какой класс создавать для какого типа:

```csharp
builder.Services.AddDbContext<AppDbContext>(o => o.UseSqlServer(connectionString));
builder.Services.AddScoped<IOrderRepository, SqlOrderRepository>();
builder.Services.AddScoped<OrderService>();
```

Вторая строка говорит: кто попросит `IOrderRepository`, получит `SqlOrderRepository`. Третья регистрирует `OrderService` под его собственным типом, без интерфейса. Слово Scoped в названии метода задаёт срок жизни объекта, о нём ниже. Каждая такая строка называется регистрацией, а объект, который по ним создаёт сервисы, — container.

Когда кому-то нужен `OrderService`, контейнер смотрит на его конструктор и видит там `IOrderRepository`. Тогда он идёт к конструктору `SqlOrderRepository` и так доходит до класса, которому ничего не нужно. Создаёт он в обратном порядке, с конца цепочки. Номера на схеме показывают этот порядок:

```mermaid
flowchart LR
    S["3. OrderService"] -->|"нужен"| R["2. SqlOrderRepository"]
    R -->|"нужен"| D["1. AppDbContext"]
```

### Missing Registration

Контейнер знает только то, что зарегистрировано. Если забыть строку с `IOrderRepository`, создать `OrderService` он не сможет и бросит исключение с текстом вида `Unable to resolve service for type 'IOrderRepository' while attempting to activate 'OrderService'`.

Важно, когда именно это случится. В Development по умолчанию включена проверка `ValidateOnBuild`, и работает она при `builder.Build()`. Контейнер смотрит на конструкторы зарегистрированных классов и проверяет, что их параметры есть из чего создать. Сами объекты он при этом не создаёт.

Поэтому в Development приложение с забытой регистрацией не стартует. В Production проверка по умолчанию выключена, и ошибка всплывёт только на первом запросе, которому понадобился `OrderService`.

## Service Lifetimes

У каждой регистрации записано, как долго контейнер держит созданный объект. В одном HTTP-запросе работают `OrderService` и `InvoiceService`, и оба просят в конструкторе `AppDbContext`. Получат они один объект или два?

Ответ зависит от срока жизни, с которым зарегистрирован `AppDbContext`. Он называется lifetime, и вариантов три:

- **Transient.** Контейнер создаёт новый объект каждый раз, когда его кто-то просит. Два сервиса получат два разных объекта.
- **Scoped.** Объект один на весь HTTP-запрос: оба сервиса получат один и тот же. Следующий запрос получит новый.
- **Singleton.** Объект один на всё приложение. Контейнер создаёт его при первом обращении и держит до остановки.

Lifetime задаёт имя метода регистрации: `AddTransient`, `AddScoped` или `AddSingleton`. Вот какой по счёту объект получит каждый сервис в двух запросах подряд:

```text
             запрос 1                        запрос 2
             OrderService   InvoiceService   OrderService
transient    №1             №2               №3
scoped       №1             №1               №2
singleton    №1             №1               №1
```

Выбирают lifetime по тому, что объект хранит внутри. Данные одного запроса — это scoped: `AppDbContext` или текущий пользователь. Данные, общие для всех запросов, — singleton, например кэш тарифов. Лёгкий сервис без состояния регистрируют как transient. `AddDbContext` делает `DbContext` scoped именно поэтому: он хранит загруженные сущности одного запроса и не рассчитан на несколько потоков сразу.

А вот singleton одновременно используют все запросы, значит, все потоки. Поэтому он обязан быть thread-safe: обычный `Dictionary` внутри кэша под параллельной записью может повредиться, и там нужен `ConcurrentDictionary` или `lock`.

Ошибка с lifetime обычно выглядит так: либо данные одного запроса вдруг видны в другом, либо на каждый запрос создаётся тяжёлый объект, который мог быть общим.

## Request Scope

Объекты, которые нужны на один HTTP-запрос, кто-то должен создать в его начале и закрыть в конце. В запросе `POST /orders` работают `OrderService` и `InvoiceService`, оба просят `AppDbContext`. Вот что с ним происходит:

```mermaid
sequenceDiagram
    participant A as ASP.NET Core
    participant S as scope запроса
    participant D as AppDbContext №1
    A->>S: пришёл POST /orders
    S->>D: создаёт для OrderService
    S->>D: тот же для InvoiceService
    A->>S: ответ отправлен
    S->>D: Dispose
```

Участник посередине называется scope. Это маленький дочерний контейнер, который ASP.NET Core создаёт на каждый запрос. Он запоминает scoped-объекты, которые создал, отдаёт их повторно всем, кто попросит в этом же запросе, а в конце запроса вызывает у них `Dispose`. Поэтому «scoped» на практике и значит «один на запрос».

Отсюда правило: объекты из контейнера вручную не закрывают. Scoped и transient закрываются вместе со своим scope, а singleton — при остановке приложения. Если обернуть полученный `AppDbContext` в `using`, второй сервис в этом же запросе получит уже закрытый context.

Сервис можно взять и напрямую из `app.Services`, без scope. Тогда закрыть его некому до остановки приложения. Это касается даже transient: если он реализует `IDisposable`, контейнер держит на него ссылку, чтобы потом закрыть. Отсюда утечка памяти, когда такие объекты в цикле берут из `app.Services`.

## Captive Dependencies

Кэш тарифов зарегистрирован как singleton, и ему нужна база, поэтому в конструктор попал `AppDbContext`:

```csharp
builder.Services.AddSingleton<TariffCache>();

public sealed class TariffCache(AppDbContext db) // ❌ scoped внутри singleton
{
    public Task<List<Tariff>> LoadAsync() => db.Tariffs.ToListAsync();
}
```

`TariffCache` создаётся один раз, значит, и его конструктор вызывается один раз. Тот `AppDbContext`, который в него передали, остаётся в поле навсегда:

```mermaid
flowchart LR
    R1["запрос 1"] --> T["TariffCache, один"]
    R2["запрос 2"] --> T
    R3["запрос 3"] --> T
    T --> D["AppDbContext №1, один на всех"]
```

Это называется captive dependency: объект с коротким сроком жизни попал в плен к долгоживущему и живёт столько же. Scoped-сервис фактически стал singleton.

С `DbContext` это ломается двумя способами:

- **Один context на все потоки.** Параллельные запросы работают с ним одновременно. EF Core часто замечает это и бросает `InvalidOperationException` с текстом `A second operation was started on this context instance`. Но замечает он не всегда, и тогда данные могут испортиться без ошибки.
- **Устаревшие данные.** Context помнит сущности, которые уже загрузил, и отдаёт их такими, какими они были. Следующие HTTP-запросы получают их и не видят изменений в базе.

Общее правило короткое. Singleton не берёт в конструктор scoped-сервис. Transient он взять может, но этот объект останется с ним навсегда. Scoped и transient берут что угодно.

### Scope Validation

Ловит ошибку проверка `ValidateScopes`. Когда она включена, контейнер отказывается создавать такой singleton, и в тексте исключения будет `Cannot consume scoped service 'AppDbContext' from singleton 'TariffCache'`. Transient внутри singleton проверка не трогает.

`ValidateScopes` и `ValidateOnBuild` по умолчанию включены только в Development. Поэтому там приложение падает ещё на старте. В Production тот же код молча работает с одним context на всех.

### Fixing the Singleton

Чинят саму зависимость. Первый вариант: `TariffCache` хранит только готовые данные, а загружает их scoped-сервис. Второй: singleton берёт в конструктор `IServiceScopeFactory` и открывает короткий scope на каждую загрузку.

```csharp
public sealed class TariffCache(IServiceScopeFactory scopes)
{
    public async Task<List<Tariff>> LoadAsync()
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Tariffs.ToListAsync(); // context закроется вместе со scope
    }
}
```

## Multiple Registrations

На один интерфейс можно зарегистрировать несколько реализаций, и контейнер не считает это ошибкой. Например, уведомления о заказе уходят и письмом, и по SMS:

```csharp
builder.Services.AddScoped<INotifier, EmailNotifier>();
builder.Services.AddScoped<INotifier, SmsNotifier>();
```

Что получит класс, зависит от того, как он попросил:

- **`INotifier` в конструкторе** — приходит последняя регистрация, здесь `SmsNotifier`. Первая никуда не делась, но класс, который просит один `INotifier`, её не получит.
- **`IEnumerable<INotifier>` в конструкторе** — приходят все реализации в порядке регистрации. Так делают, когда нужно вызвать каждую: отправить и письмо, и SMS.

Если нужна одна конкретная реализация, а не последняя и не все, каждой дают имя:

```csharp
builder.Services.AddKeyedScoped<INotifier, EmailNotifier>("email");
builder.Services.AddKeyedScoped<INotifier, SmsNotifier>("sms");

public sealed class OrderService([FromKeyedServices("sms")] INotifier notifier);
```

Это keyed services, они появились в .NET 8: регистрация хранится под ключом, а атрибут `[FromKeyedServices]` на параметре говорит, какую взять.

На практике правило «последняя побеждает» работает в обе стороны. В интеграционных тестах им пользуются специально: регистрируют fake после настоящей реализации, и приложение получает fake. А в обычном коде вторая строка `AddScoped` для того же интерфейса, добавленная где-то в extension-методе, тихо подменяет первую, и никакой ошибки при старте не будет.

Защита от такой подмены — `TryAddScoped` вместо `AddScoped`. Он добавляет регистрацию, только если для этого интерфейса ещё ничего нет. Так пишут библиотеки, чтобы не подменить реализацию, которую приложение уже зарегистрировало.

## Service Locator

Зависимость можно не объявлять в конструкторе, а достать из контейнера прямо в методе. Для этого класс берёт в конструктор сам контейнер:

```csharp
public sealed class OrderService(IServiceProvider services)
{
    public Task<Order?> FindAsync(int id)
    {
        var orders = services.GetRequiredService<IOrderRepository>(); // ❌
        return orders.FindAsync(id);
    }
}
```

Этот приём называется service locator: класс сам ищет свои зависимости в контейнере, а не получает их готовыми. Код работает, но теряет всё, ради чего нужен constructor injection.

- **Зависимости не видны.** По конструктору видно только `IServiceProvider`. Чтобы узнать, что классу на самом деле нужно, приходится читать все его методы.
- **Тест усложняется.** Вместо одного fake-репозитория в конструкторе тесту нужно собрать контейнер с нужными регистрациями.
- **Ошибка приходит поздно.** `ValidateOnBuild` смотрит только на конструкторы и не видит вызовов `GetRequiredService` внутри методов. Забытая регистрация всплывёт, только когда выполнится эта строка.

Запрет не абсолютный. Обращаться к контейнеру напрямую нормально в двух местах:

- **Код, который собирает приложение.** В регистрации с фабрикой `AddSingleton(sp => new TariffCache(...))` параметр `sp` и есть контейнер.
- **Singleton, которому нужен scoped-сервис.** Он открывает scope через `IServiceScopeFactory` и берёт сервис из него, потому что через конструктор получить его нельзя.

В обычном классе с бизнес-логикой `IServiceProvider` в конструкторе — сигнал, что зависимости стоит объявить явно.

## Key Takeaways

- Класс перечисляет зависимости в конструкторе, а создаёт и передаёт их контейнер по регистрациям.
- Transient создаётся на каждое обращение, scoped — один на запрос, singleton — один на приложение.
- Singleton используют все потоки сразу, поэтому он обязан быть thread-safe.
- ASP.NET Core создаёт scope на каждый запрос и в конце сам вызывает `Dispose` у его объектов.
- Scoped-сервис в конструкторе singleton становится captive dependency и живёт до остановки приложения.
- Забытую регистрацию ловит `ValidateOnBuild`, а scoped в singleton — `ValidateScopes`; по умолчанию обе включены только в Development.
- При нескольких регистрациях одного интерфейса приходит последняя, `IEnumerable<T>` отдаёт все, keyed services выбирают по ключу.
- `IServiceProvider` в конструкторе обычного класса прячет зависимости и откладывает ошибку до вызова метода.

## Questions

> [!qard]- Зачем нужен dependency injection, если можно написать `new`?
> С `new` класс привязан к конкретной реализации и её настройкам. Когда зависимость приходит через конструктор, реализацию меняют в одном месте, а в тесте передают fake.

> [!qard]- Чем отличаются transient, scoped и singleton?
> Transient — новый объект на каждое обращение к контейнеру. Scoped — один объект на scope, в ASP.NET Core это один HTTP-запрос. Singleton — один объект на всё приложение.

> [!qard]- Что будет, если singleton возьмёт в конструктор `DbContext`?
> Получится captive dependency: один context останется в singleton навсегда и будет общим для всех запросов и потоков. В Development `ValidateScopes` не даст приложению стартовать, в Production по умолчанию код молча работает.

> [!qard]- Как singleton может правильно работать со scoped-сервисом?
> Взять в конструктор `IServiceScopeFactory`, на каждую операцию открывать scope через `CreateScope()` и брать сервис из него. Вместе со scope закроется и сервис.

> [!qard]- Кто вызывает `Dispose` у сервисов из контейнера?
> Контейнер: scoped и transient закрываются вместе со своим scope, singleton — при остановке приложения. Вручную их не закрывают.

> [!qard]- Когда обнаружится, что зависимость забыли зарегистрировать?
> В Development — при `builder.Build()`, потому что там включена `ValidateOnBuild`. В Production по умолчанию — на первом запросе, которому понадобился этот сервис.

> [!qard]- Что вернёт контейнер, если на интерфейс зарегистрированы две реализации?
> Классу, который просит один сервис, — последнюю зарегистрированную. `IEnumerable<T>` вернёт обе в порядке регистрации, а keyed services позволяют выбрать конкретную по ключу.

> [!qard]- Чем плох service locator?
> Зависимости класса не видны по конструктору, тесту приходится собирать контейнер, а забытая регистрация всплывает только при вызове метода: `ValidateOnBuild` такие обращения не видит.

## References

- [Dependency injection in .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/overview)
- [Service lifetimes — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/service-lifetimes)
- [Service registration — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/service-registration)
- [Dependency injection guidelines — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines)
- [Dependency injection in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/dependency-injection)
- [ServiceProviderOptions Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.serviceprovideroptions)
- [DbContext Lifetime, Configuration, and Initialization — Microsoft Learn](https://learn.microsoft.com/en-us/ef/core/dbcontext-configuration/)
