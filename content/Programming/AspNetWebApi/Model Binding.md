---
publish: true
title: Model Binding and Validation
created: 2026-07-09
modified: 2026-12-15T15:04:14.387Z
published: 2026-12-15T15:04:14.387Z
tags:
  - aspnet-core
  - model-binding
  - validation
  - api-design
summary: Как ASP.NET Core превращает HTTP-запрос в параметры action и handler-а, кто и когда проверяет их, и что получает клиент на невалидный вход в контроллерах и в minimal APIs.
status: done
order: 4
prereqs:
  - "[[Minimal APIs]]"
---

> [!summary]
> Model binding собирает параметры из route, query, headers и body, validation проверяет их по атрибутам, а в контроллерах ошибки обеих попадают в один `ModelState`. Контроллер с `[ApiController]` сам отвечает 400, minimal APIs до .NET 10 не проверяют атрибуты вовсе.
> Смена стиля endpoint-а меняет контракт ошибок: тот же битый JSON даёт 400 с полем в одном стеке и пустой 400 в другом.

## Binding Sources

**Откуда ASP.NET Core берёт значение для `int id`, `string? status` и `CreateOrderRequest request`, и почему `[FromBody]` у action бывает только один?**

Model binding — шаг до вызова action или handler-а. Он берёт строки из запроса (route values, query string, headers, form, body) и превращает их в .NET-параметры.

Источник задают атрибутом: `[FromRoute]`, `[FromQuery]`, `[FromHeader]`, `[FromBody]`, `[FromForm]`, `[FromServices]`. В minimal APIs есть ещё `[AsParameters]` (.NET 7+): он собирает параметры в один тип: каждое свойство биндится по тем же правилам, что параметр handler-а; рекурсивного binding вложенных объектов нет.

Без атрибута источник выводится, это inference. В контроллерах inference включает `[ApiController]`. Minimal APIs проверяют правила по порядку: атрибут, special types, `BindAsync`, `TryParse`, DI, body.

| Source | Attribute | Inference в `[ApiController]` | Inference в minimal APIs |
|---|---|---|---|
| Route | `[FromRoute]` | имя совпало с параметром template | `string` или тип с `TryParse`, имя есть в template |
| Query | `[FromQuery]` | все остальные параметры | `string` или тип с `TryParse`, имени нет в template |
| Header | `[FromHeader]` | только атрибутом | только атрибутом |
| Body | `[FromBody]` | complex type не из DI; simple type никогда | всё, что не подошло выше |
| Form | `[FromForm]` | `IFormFile`, `IFormFileCollection` | `IFormFile`, `IFormFileCollection`, `IFormCollection` |
| DI | `[FromServices]` | complex type, зарегистрированный в DI | тип, зарегистрированный в DI |
| Special types | — | `CancellationToken`, `IFormCollection` не идут в body | `HttpContext`, `HttpRequest`, `ClaimsPrincipal`, `CancellationToken` |

Body — поток. В контроллерах его читает input formatter, выбранный по `Content-Type`, и второй раз прочитать поток нельзя. Поэтому body-параметр один: если в action их два, ASP.NET Core бросает исключение. В minimal APIs body всегда читает System.Text.Json, менять можно только его options; настройка — в [[JSON Serialization]].

В minimal API каждый параметр получает источник без единого атрибута:

```csharp
app.MapGet("/orders/{id:int}", async (
        int id,                 // route: имя есть в template
        string? status,         // query: ?status=Paid
        IOrderService orders,   // DI: тип зарегистрирован в контейнере
        CancellationToken ct)   // special type: HttpContext.RequestAborted
    => TypedResults.Ok(await orders.GetAsync(id, status, ct)));

public interface IOrderService
{
    Task<OrderDto?> GetAsync(int id, string? status, CancellationToken ct);
    Task<int> CreateAsync(CreateOrderRequest request, CancellationToken ct);
}

public record OrderDto(int Id, string Status);
```

## Custom Types

**Как принять `OrderId` из route как strongly-typed id, а не голый `Guid`?**

Дать типу статический `TryParse`. Minimal APIs ищут его для route, query и header, контроллеры биндят через `IParsable<T>.TryParse`. `false` из `TryParse` в minimal API даёт 400, в контроллере — ошибку в ModelState. Типу, которому нужен весь запрос, minimal APIs дают `BindAsync(HttpContext)`.

Constraint — не binding. `abc` не проходит `{id:int}`, маршрут не совпадает, и клиент получает 404, а не 400. Подробнее — [[Routing]].

Binding вызывает именно `TryParse`:

```csharp
public readonly record struct OrderId(Guid Value) : IParsable<OrderId>
{
    // false → 400 в minimal API, ошибка в ModelState в контроллере
    public static bool TryParse(string? s, IFormatProvider? provider, out OrderId result)
    {
        var ok = Guid.TryParse(s, provider, out var guid);
        result = new OrderId(guid);
        return ok;
    }

    public static OrderId Parse(string s, IFormatProvider? provider) =>
        TryParse(s, provider, out var id) ? id : throw new FormatException("Invalid order id.");
}
```

## ModelState and \[ApiController]

**Клиент прислал `"quantity": "abc"`. Почему action с `[ApiController]` даже не вызывается, а без атрибута вызывается?**

`ModelState` — словарь «ключ поля → ошибки». В него пишут две подсистемы: binding, когда не смог сконвертировать значение, и validation, когда не прошло правило. Обе работают до вызова action.

Без `[ApiController]` action вызывается всегда. При ошибке binding параметр `null` или default, при ошибке validation он заполнен, но невалиден. Проверить `ModelState.IsValid` должен ваш код.

С `[ApiController]` перед action работает action filter `ModelStateInvalidFilter`. Невалидный ModelState — и клиент получает 400 с телом `ValidationProblemDetails`, а action не вызывается. Ошибки лежат в `errors` по ключу поля.

Свой формат ответа задают через `ApiBehaviorOptions.InvalidModelStateResponseFactory`. `SuppressModelStateInvalidFilter = true` выключает автоматический 400.

`[ApiController]` заодно делает attribute routing обязательным: через conventional routes его actions недоступны.

`[FromBody]` стоит явно: без `[ApiController]` inference нет, и без атрибута body не читается.

```csharp
[ApiController] // ✅ GOOD: ModelStateInvalidFilter вернёт 400 до вызова Create
                // ❌ без этой строки Create вызывается с невалидным ModelState, request = null (битый JSON) или невалидный
[Route("orders")]
public class OrdersController(IOrderService orders) : ControllerBase
{
    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateOrderRequest request, CancellationToken ct)
        => Ok(await orders.CreateAsync(request, ct)); // с [ApiController] сюда доходит только валидный request
}
```

Путь запроса в контроллере:

```mermaid
flowchart LR
    R[Request] --> B[Model binding]
    B --> MS[(ModelState)]
    B --> V[Validation]
    V --> MS
    MS --> F{"[ApiController]:<br/>ModelState.IsValid?"}
    F -- нет --> E[400 ValidationProblemDetails]
    F -- да --> A[Action]
```

## Data Annotations

**`[Range]` на `Quantity` — это валидация входа. А «товар есть на складе» — тоже?**

Data Annotations — атрибуты из `System.ComponentModel.DataAnnotations`: `[Required]`, `[Range]`, `[StringLength]`, `[EmailAddress]`, `[RegularExpression]`, `[EnumDataType]`. Своё правило — наследник `ValidationAttribute` с override `IsValid`. Правило на весь объект — `IValidatableObject.Validate`.

MVC запускает validation после binding и обходит граф объекта: вложенные объекты и коллекции.

С `<Nullable>enable</Nullable>` MVC считает non-nullable reference свойство обязательным, будто на нём `[Required(AllowEmptyStrings = true)]`. Почему так — в [[Nullable Reference Types]].

Атрибуты проверяют форму входа: формат, диапазон, обязательность. Правило, которому нужно состояние системы, живёт в application или domain слое: товар на складе, клиент существует, заказ не закрыт. Атрибут для этого плохое место: в .NET 10 `IsValid` синхронный.

Модель проверяет только форму; `Validate` — правило на несколько полей, и запускается он, только если атрибуты свойств прошли:

```csharp
public sealed class CreateOrderRequest : IValidatableObject
{
    [Required] public string? CustomerId { get; init; }
    [Required, StringLength(3, MinimumLength = 3)] public string? Currency { get; init; } // "EUR"
    [EnumDataType(typeof(OrderStatus))] public OrderStatus? Status { get; init; }
    [Required] public List<OrderItem>? Items { get; init; }

    public IEnumerable<ValidationResult> Validate(ValidationContext context)
    {
        if (Items is null) yield break;
        if (Items.Count > 50)
            yield return new ValidationResult("Не больше 50 позиций в заказе.", [nameof(Items)]);
        if (Items.Select(i => i.Sku).Distinct().Count() != Items.Count)
            yield return new ValidationResult("Sku в заказе не должен повторяться.", [nameof(Items)]);
    }
}

public sealed class OrderItem
{
    [Required] public string? Sku { get; init; }
    [Range(1, 1000)] public int Quantity { get; init; }
}

public enum OrderStatus { Unknown = 0, Pending = 1, Paid = 2, Shipped = 3, Cancelled = 4 }
```

## Validation in Minimal APIs

**Почему `[Range(1, 1000)]` на `Quantity` в minimal API до .NET 10 молча ничего не делал?**

Встроенной валидации в minimal APIs до .NET 10 не было. Binding работал, атрибуты никто не читал. Команды писали endpoint filter, часто с FluentValidation, или проверяли вручную; как устроены фильтры — в [[Filters]].

В .NET 10 её включает `builder.Services.AddValidation()`. Source generator при сборке находит типы параметров в сигнатурах handler-ов и генерирует metadata. Runtime проверяет query, header и body по Data Annotations и при ошибке отвечает 400 с деталями, handler не вызывается. Как и MVC, валидация заходит во вложенные объекты и коллекции, ключ ошибки — путь вроде `Items[0].Quantity`.

Два ограничения .NET 10. Nullable value type параметр вроде `int? page` не валидируется. Metadata генерируется только в сборке, где вызван `AddValidation`, поэтому сборке с DTO нужен свой extension-метод с `AddValidation`. Без metadata нет ни валидации, ни исключения, ни записи в лог.

Валидацию включает одна строка, а `.DisableValidation()` выключает её на endpoint-е:

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddValidation(); // generator нашёл CreateOrderRequest в сигнатуре handler-а

var app = builder.Build();
app.MapPost("/orders", (CreateOrderRequest request) => TypedResults.Ok());         // невалидный → 400
app.MapPost("/orders/import", (CreateOrderRequest request) => TypedResults.Ok())
   .DisableValidation();                                                            // проверок нет
app.Run();
```

## Data Annotations vs FluentValidation

**Почему в половине проектов валидация на FluentValidation, а не на атрибутах?**

FluentValidation выносит правила в отдельный класс `AbstractValidator<CreateOrderRequest>`. Его легко покрыть unit-тестом, в нём есть условные правила (`When`), async-правила и зависимости из DI. Data Annotations встроены и запускаются сами.

Автоматическую интеграцию FluentValidation в MVC pipeline авторы больше не рекомендуют для новых проектов. Она работает только с контроллерами и Razor Pages. Pipeline не асинхронный: async validator с auto-validation бросает исключение в runtime. Поэтому validator инжектят и вызывают явно или из одного filter-а.

| Критерий | Data Annotations | FluentValidation |
|---|---|---|
| Настройка | встроены | пакет и регистрация validator-ов |
| Автозапуск | контроллеры; minimal APIs с .NET 10 | auto-validation только в MVC и не рекомендуется |
| Async | в .NET 10 нет; async API появляется в документации .NET 11 | async-правила при явном вызове |
| Правило на несколько полей | `IValidatableObject` | обычное правило в validator-е |
| Зависимости | сервис из `ValidationContext` | constructor injection |
| Тесты | через модель или интеграционный тест | unit-тест класса validator-а |

## Malformed JSON

**Мобильный клиент прислал `"status": "Delivered"`, а такого члена в `OrderStatus` нет. Что он получит: 400 с описанием поля, пустой 400 или 500?**

Body разбирает System.Text.Json до validation. С `JsonStringEnumConverter` неизвестная строка → `JsonException`, как в [[Enums]]. Дальше всё решает стек.

Контроллеры. `SystemTextJsonInputFormatter` ловит `JsonException`, пишет его в лог на уровне Debug и кладёт ошибку в ModelState под ключом `jsonException.Path`, например `$.status`. С `[ApiController]` клиент получает 400 `ValidationProblemDetails`, без него action вызывается с невалидным ModelState.

Minimal APIs. Ошибка deserialization даёт 400. Endpoint filters при этом не запускаются: framework отвечает раньше. У такого 400 нет тела. В Development `ThrowOnBadRequest` включён, и вместо ответа летит `BadHttpRequestException` на developer exception page. Тело ответу дают `AddProblemDetails()` и `UseStatusCodePages()` вместе; формат — в [[Error Handling]].

`"status": 42` — вообще не ошибка binding. Конвертер по умолчанию принимает числа, и `(OrderStatus)42` попадает в модель. Поймает его только validation: `[EnumDataType(typeof(OrderStatus))]` проверяет `Enum.IsDefined`.

Контроллер с `[ApiController]` на `"Delivered"` отвечает так (`type`, `title` и `traceId` — по умолчанию, текст ошибки опущен):

```json
{
  "type": "https://tools.ietf.org/html/rfc9110#section-15.5.1",
  "title": "One or more validation errors occurred.",
  "status": 400,
  "errors": {
    "$.status": ["..."]
  },
  "traceId": "..."
}
```

| Stack | `"status": "Delivered"` | `"status": 42` |
|---|---|---|
| Controller с `[ApiController]` | 400 `ValidationProblemDetails`, ключ `$.status` | 400 от `[EnumDataType]` |
| Controller без `[ApiController]` | action вызван, ModelState невалиден | action вызван, ModelState невалиден |
| Minimal API, .NET 8/9 | 400 без тела | `(OrderStatus)42` доходит до handler-а |
| Minimal API, .NET 10 + `AddValidation()` | 400 без тела | 400 от `[EnumDataType]` |

## Pitfalls & Trade-offs

1. **`[Required]` на value type.** Клиент не прислал `quantity`, в модели остался `0`, а `0` — не `null`, так что `[Required]` проходит всегда. Склад получает заказ на ноль единиц. Исправление: `int?` с `[Required]` или `[Range(1, 1000)]`.
   ```csharp
   [Required] public int Quantity { get; init; }  // ❌ нет "quantity" → 0, ошибки нет
   [Required] public int? Quantity { get; init; } // ✅ нет "quantity" → null → ошибка в ModelState
   ```
2. **NRT включили в живом API.** После `<Nullable>enable</Nullable>` поле `string Comment` в `CreateOrderRequest` стало обязательным. Клиенты, которые не шлют `comment`, после релиза получают 400. Выигрыш: контракт совпадает с типами. Цена: breaking change для клиентов. Опциональные поля помечают `string?`, или правило выключают через `SuppressImplicitRequiredAttributeForNonNullableReferenceTypes`.
3. **`SuppressModelStateInvalidFilter` ради своего формата ошибок.** Команда хотела свой JSON для 400 и выключила filter. Теперь `IsValid` проверяет каждый action, и один забытый `if` пускает заказ с `Quantity = -5` в базу. Тот же формат даёт `InvalidModelStateResponseFactory`, и проверка остаётся одной на все actions.
4. **Запрос к базе из validator-а.** `[CustomerExists]` берёт `DbContext` из `ValidationContext` и вызывает `.Result` на async-запросе, потому что `IsValid` синхронный. Под нагрузкой это блокирует потоки пула: см. [[Thread Pool Starvation]]. FluentValidation с `MustAsync` решает это, но такой validator вызывают явно: с auto-validation он падает.
5. **Детали `JsonException` в публичном 400.** `JsonOptions.AllowInputFormatterExceptionMessages` по умолчанию `true`, и сообщение System.Text.Json уходит клиенту через ModelState. Разработчику клиента это помогает найти поле, но наружу видны детали ваших моделей. С `false` клиент получает общее сообщение.

## In Production

`OrdersApi` переносит `POST /orders` из контроллера в minimal API на .NET 8, чтобы убрать boilerplate. `CreateOrderRequest` не меняли, `[Range(1, 1000)]` на `Quantity` остался.

Симптомы после деплоя:

1. В базе появились заказы с `quantity: 0` и `-5`, отчёт по возвратам ушёл в минус.
2. Мобильная команда заводит тикеты «400 без тела» на `"status": "Delivered"`. Старый API отдавал `errors["$.status"]`.

Причина: minimal APIs до .NET 10 не запускают Data Annotations, а 400 на битый JSON уходит без тела. Validation endpoint filter на .NET 8/9 закрыл бы только первый симптом: на битом JSON filters не запускаются.

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddValidation();     // ✅ .NET 10: [Range] снова проверяется до handler-а
builder.Services.AddProblemDetails(); // ✅ формат тела для ошибок

var app = builder.Build();
app.UseStatusCodePages();             // ✅ пустой 400 от битого JSON получает ProblemDetails-тело

// ❌ BAD было: только этот MapPost на .NET 8 — Quantity = 0 сохранялся, битый JSON давал пустой 400
app.MapPost("/orders", async (CreateOrderRequest request, IOrderService orders, CancellationToken ct) =>
    TypedResults.Ok(await orders.CreateAsync(request, ct)));
app.Run();
```

Фикс требует апгрейда на .NET 10; битый JSON теперь даёт ProblemDetails, но без `errors` по полю — контракт всё ещё отличается от контроллера. Контрактный тест, который шлёт невалидные body и проверяет статус и тело ответа, ловит это до релиза.

## Questions

> [!qard]- Откуда ASP.NET Core берёт значения параметров, и как работает inference источников?
> Из route, query, headers, form, body и DI; источник задаёт атрибут `[From*]` или inference.
> В `[ApiController]` complex type идёт из body (из DI — в services), имя из template — из route, остальное — из query. Minimal APIs идут по порядку: special types, `BindAsync`, `TryParse`, DI, body.
> Body читается один раз, поэтому body-параметр один; header без атрибута не биндится нигде.

> [!qard]- Что происходит с невалидным запросом в контроллере с `[ApiController]` и без него?
> С атрибутом `ModelStateInvalidFilter` отвечает 400 `ValidationProblemDetails`, action не вызывается.
> Без атрибута action вызывается: ошибки лежат в `ModelState`. При ошибке binding параметр `null` или default, при ошибке validation он заполнен, но невалиден.
> Формат меняют через `InvalidModelStateResponseFactory`; выключать filter дорого: проверку `IsValid` придётся повторять в каждом action.

> [!qard]- Как валидировать запрос в minimal APIs до .NET 10 и начиная с .NET 10?
> До .NET 10 атрибуты не проверяются: нужен endpoint filter или явный вызов validator-а.
> С .NET 10 `AddValidation()`: source generator строит metadata по сигнатурам handler-ов, runtime отвечает 400 до handler-а.
> Подвох: типы из другой сборки без своего `AddValidation` молча не проверяются, и `int?` параметры тоже.

> [!qard]- Data Annotations или FluentValidation, и где должна жить бизнес-валидация?
> Data Annotations — встроенные проверки формы, которые запускаются сами. FluentValidation — правила в тестируемом классе, с условиями и async.
> Auto-validation FluentValidation только для MVC и без async, поэтому validator вызывают явно.
> Правила про состояние системы (склад, существование клиента) — в handler-е или domain слое, а не в атрибуте.

> [!qard]- Клиент прислал неизвестное значение enum строкой и числом. Что он получит в контроллере и в minimal API?
> Строка: `JsonException`. Контроллер с `[ApiController]` отдаёт 400 с ключом `$.status`, minimal API — 400 без тела, если нет `AddProblemDetails()` и `UseStatusCodePages()`.
> Число: ошибки нет, конвертер принимает `42`, и `(OrderStatus)42` попадает в модель.
> Его ловит только `[EnumDataType]` или `Enum.IsDefined`, то есть validation, которая в minimal API есть с .NET 10.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]]
- [[Minimal APIs]]
- [[JSON Serialization]]
- [[Error Handling]]
- [[Filters]]
- [[Routing]]
- [[Enums]]
- [[Nullable Reference Types]]
- [[Thread Pool Starvation]]
- [[HTTP Semantics]]

## References

- [Create web APIs with ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/web-api/?view=aspnetcore-10.0)
- [Model Binding in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/mvc/models/model-binding?view=aspnetcore-10.0)
- [Model validation in ASP.NET Core MVC — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/mvc/models/validation?view=aspnetcore-10.0)
- [Parameter binding in Minimal API apps — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/parameter-binding?view=aspnetcore-10.0)
- [Validation in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/validation?view=aspnetcore-10.0)
- [Minimal APIs quick reference — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis?view=aspnetcore-10.0)
- [Create responses in Minimal API applications — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/responses?view=aspnetcore-10.0)
- [Filters in Minimal API apps — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/min-api-filters?view=aspnetcore-10.0)
- [Routing in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/routing?view=aspnetcore-10.0)
- [Handle errors in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0)
- [JsonOptions.AllowInputFormatterExceptionMessages — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.mvc.jsonoptions.allowinputformatterexceptionmessages?view=aspnetcore-10.0)
- [AsParametersAttribute — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.asparametersattribute?view=aspnetcore-10.0)
- [JsonStringEnumConverter — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonstringenumconverter?view=net-10.0)
- [EnumConverter.cs — dotnet/runtime](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Value/EnumConverter.cs)
- [EnumDataTypeAttribute.cs — dotnet/runtime](https://github.com/dotnet/runtime/blob/main/src/libraries/System.ComponentModel.Annotations/src/System/ComponentModel/DataAnnotations/EnumDataTypeAttribute.cs)
- [ProblemDetailsDefaults.cs — dotnet/aspnetcore](https://github.com/dotnet/aspnetcore/blob/release/8.0/src/Shared/ProblemDetails/ProblemDetailsDefaults.cs)
- [SystemTextJsonInputFormatter.cs — dotnet/aspnetcore](https://github.com/dotnet/aspnetcore/blob/main/src/Mvc/Mvc.Core/src/Formatters/SystemTextJsonInputFormatter.cs)
- [ASP.NET Core — FluentValidation documentation](https://docs.fluentvalidation.net/en/latest/aspnet.html)
