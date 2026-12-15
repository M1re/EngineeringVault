---
publish: true
title: JSON Serialization
created: 2026-12-15
modified: 2026-12-15T15:02:14.271Z
published: 2026-12-15T15:02:14.271Z
tags:
  - system-text-json
  - serialization
  - aspnet-core
  - api-design
summary: "System.Text.Json в ASP.NET Core: web defaults и где их настраивать, records и constructor binding, сопоставление имён, строгая десериализация через Respect*-флаги, полиморфизм с discriminator и source generation для Native AOT."
status: done
order: 5
prereqs:
  - "[[Records]]"
  - "[[Minimal APIs]]"
---

> [!summary]
> System.Text.Json (STJ) — сериализатор, через который ASP.NET Core читает и пишет JSON. API работает с web defaults (camelCase, имена без учёта регистра), а проверки `null` и обязательных полей включаются только явно.
> Большинство багов JSON-контракта — молча потерянные данные: опечатка клиента, поля наследника, разные options у minimal APIs и контроллеров.

## System.Text.Json vs Newtonsoft

Почему ASP.NET Core по умолчанию использует System.Text.Json, и когда команда остаётся на Newtonsoft.Json?

STJ входит в shared framework начиная с .NET Core 3.0, и стандартные JSON-форматтеры ASP.NET Core работают на нём. Его дизайн ставит скорость и мало аллокаций выше богатого набора фич; встроенная поддержка UTF-8 ускоряет чтение и запись JSON в самой частой кодировке веба.

Аналога `TypeNameHandling.All` в STJ нет намеренно: JSON, который сам называет свой тип, — частый источник уязвимостей.

Newtonsoft подключают в контроллерах: пакет `Microsoft.AspNetCore.Mvc.NewtonsoftJson` и вызов `AddControllers().AddNewtonsoftJson()`. На нём остаются, когда код держится на атрибутах Newtonsoft (`[JsonProperty]`), своих настройках или фичах, которых нет в STJ. Цена — два сериализатора с разными правилами в одном сервисе.

| | System.Text.Json | Newtonsoft.Json |
|---|---|---|
| Приоритет дизайна | скорость, мало аллокаций | богатый набор фич |
| Регистр имён при чтении | с учётом регистра; в ASP.NET Core — без | без учёта регистра |
| Комментарии, trailing commas | исключение по умолчанию | — |
| Полиморфизм | discriminator, только объявленные наследники (.NET 7+) | `TypeNameHandling`: имя .NET-типа в JSON |
| В ASP.NET Core | форматтеры по умолчанию, minimal APIs | `AddNewtonsoftJson()` для контроллеров |

## Web Defaults and Options

Почему `JsonSerializer.Serialize(payment)` в тесте даёт `"PaymentId"`, а API отдаёт `"paymentId"`?

`JsonSerializerOptions` — набор правил сериализации. `new JsonSerializerOptions()` даёт general defaults: имена как в C# (PascalCase) и сравнение имён с учётом регистра.

ASP.NET Core стартует с `JsonSerializerDefaults.Web`. Web defaults меняют ровно три настройки: camelCase-имена, сравнение имён без учёта регистра и чтение чисел из строк (`AllowReadingFromString`). Те же web defaults используют extension-методы `HttpClient`: `GetFromJsonAsync`, `PostAsJsonAsync`.

Тест и API расходятся, потому что тест вызывает сериализатор с general defaults:

```csharp
var payment = new PaymentResponse(Guid.NewGuid(), PaymentStatus.Paid);

JsonSerializer.Serialize(payment);
// {"PaymentId":"…","Status":1}       ← general defaults

JsonSerializer.Serialize(payment, JsonSerializerOptions.Web);
// {"paymentId":"…","status":1}       ← как отдаёт API
```

Options настраивают в двух местах. Minimal APIs читают `Microsoft.AspNetCore.Http.Json.JsonOptions`, его настраивает `ConfigureHttpJsonOptions`. Контроллеры читают `Microsoft.AspNetCore.Mvc.JsonOptions`, его настраивает `AddControllers().AddJsonOptions(...)`. Это два разных класса options, и оба стартуют с web defaults:

```csharp
// minimal APIs → Microsoft.AspNetCore.Http.Json.JsonOptions
builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.WriteIndented = true);

// контроллеры → Microsoft.AspNetCore.Mvc.JsonOptions
builder.Services.AddControllers().AddJsonOptions(o =>
    o.JsonSerializerOptions.WriteIndented = true);
// разные классы JsonOptions: каждый стек читает свой
```

Свой код (outbox, кэш, очередь) вызывает `JsonSerializer` сам. Ему нужны те же правила, что у HTTP, иначе формат в очереди и в API разный. Берите `JsonSerializerOptions.Web` (.NET 9+) или один раз созданный `new JsonSerializerOptions(JsonSerializerDefaults.Web)`.

## Records and Constructor Binding

У positional record нет setter. Как System.Text.Json его создаёт, и что будет, если поля нет в JSON?

Что такое positional record — в [[Records]]. STJ создаёт positional record через конструктор. Если у класса единственный конструктор с параметрами, STJ вызывает его; при нескольких нужный помечают `[JsonConstructor]`. Без атрибута public конструктор без параметров побеждает всегда, если он есть. У positional `record struct` есть ещё конструктор без параметров, и без `[JsonConstructor]` STJ возьмёт его.

Параметр находит значение в два шага. Сначала имя параметра сопоставляется с именем C#-свойства без учёта регистра, и типы обязаны совпадать. Потом свойство получает JSON-имя из naming policy или `[JsonPropertyName]`; на сопоставление параметра атрибут не влияет.

Атрибут для свойства на позиционном параметре ставят с target `property:` — он вешает атрибут на сгенерированное свойство:

```csharp
public record OrderDto([property: JsonPropertyName("order_id")] Guid Id, decimal Total);
// JSON "order_id" → свойство Id → параметр конструктора Id
```

Отсутствующее в JSON поле получает default: нет `"total"` — значит `Total = 0m`. Ошибку вместо default даёт `RespectRequiredConstructorParameters` (.NET 9+); цена — клиент, который не шлёт поле, начнёт получать 400.

Свойства с `init` STJ заполняет как обычные settable-свойства. В private setter STJ пишет только с `[JsonInclude]`, подробнее — [[Properties and Access Modifiers]].

## Names on the Wire

Клиент прислал `customer_email`, а свойство называется `CustomerEmail`. Почему поле молча пустое, и как это увидеть?

Naming policy задаёт JSON-имена сразу для всех свойств, в обе стороны. Кроме `CamelCase` есть `SnakeCaseLower`, `SnakeCaseUpper`, `KebabCaseLower` и `KebabCaseUpper` (.NET 8+). `[JsonPropertyName]` на свойстве важнее policy.

Web defaults ищут `customerEmail` без учёта регистра, но `customer_email` — другое имя. JSON-свойство без пары в типе STJ по умолчанию просто пропускает. Опечатка клиента не даёт ошибки, значение теряется.

`JsonUnmappedMemberHandling.Disallow` (.NET 8+) превращает такое свойство в `JsonException`. Его ставят глобально через `UnmappedMemberHandling` в options или атрибутом `[JsonUnmappedMemberHandling]` на типе.

Enum в JSON (числом или строкой, `JsonStringEnumConverter`) разобран в [[Enums]].

## Strict Deserialization

Record объявлен с `string CustomerEmail` без `?`. Почему STJ всё равно кладёт туда `null`, и как вернуть клиенту 400?

Nullable-аннотации и обязательность параметров конструктора STJ по умолчанию не проверяет. Обе проверки — opt-in флаги (.NET 9+), выключенные, чтобы не сломать существующие приложения.

`RespectNullableAnnotations` бросает `JsonException` на явный `null` в non-nullable свойстве или параметре конструктора. Отсутствующее поле этот флаг не ловит. Не проверяются top-level тип, элементы коллекций и generic-члены.

`RespectRequiredConstructorParameters` бросает `JsonException`, если в JSON нет параметра конструктора без default-значения. Для обычных свойств то же делают `required` или `[JsonRequired]` (.NET 7+).

Microsoft настоятельно советует включать оба флага в новых приложениях:

```csharp
builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.RespectNullableAnnotations = true;           // "customerEmail": null → JsonException
    o.SerializerOptions.RespectRequiredConstructorParameters = true; // нет "amount" → JsonException
});
```

`JsonSerializerOptions.Strict` (.NET 10) включает оба флага и запрещает неизвестные и повторяющиеся свойства. Имена он сравнивает с учётом регистра, в отличие от web defaults. Как `JsonException` становится ответом клиенту — [[Model Binding]]; NRE в handler — [[Nullable Reference Types]].

## Polymorphism

Endpoint возвращает `PaymentMethod`, а на самом деле там `CardPayment`. Почему в JSON нет `last4`?

Без настройки STJ пишет контракт объявленного типа. `PaymentMethod` не знает про `Last4`, и поле наследника пропадает. Обратно такой JSON тоже читается как базовый тип. Полиморфизм работает, только когда объявлен базовый тип: в generic-аргументе, типе свойства или элементе коллекции.

Чинят атрибутами на базовом типе (.NET 7+). `[JsonDerivedType]` объявляет наследника и его discriminator — метку типа в JSON. STJ пишет её в свойство `$type`, а при чтении по ней создаёт нужного наследника. `TypeDiscriminatorPropertyName` меняет имя свойства:

```csharp
[JsonPolymorphic(TypeDiscriminatorPropertyName = "type")]
[JsonDerivedType(typeof(CardPayment), "card")]
[JsonDerivedType(typeof(BankTransferPayment), "bank_transfer")]
public abstract record PaymentMethod;

public sealed record CardPayment(string Last4) : PaymentMethod;
public sealed record BankTransferPayment(string Iban) : PaymentMethod;

// {"type":"card","last4":"4242"} ↔ new CardPayment("4242")
```

STJ знает только объявленных наследников. Необъявленный наследник при сериализации по умолчанию даёт `NotSupportedException`. При чтении с `IgnoreUnrecognizedTypeDiscriminators = false` неизвестный discriminator проваливает десериализацию, с `true` STJ откатывается к контракту базового типа. Клиент выбирает метку из списка, а не произвольный .NET-тип. При чтении `$type` по умолчанию должен стоять первым в объекте; fast-path source generation такой полиморфизм не поддерживает, только metadata-режим.

## Source Generation

Почему minimal API под Native AOT падает на сериализации, и что даёт `JsonSerializerContext` без AOT?

По умолчанию STJ собирает metadata типа через reflection при первой сериализации: getters, setters, конструктор, атрибуты. Native AOT не поддерживает часть этих reflection API, поэтому STJ без доработки там ломается.

`JsonSerializerContext` переносит сбор metadata на build. Вы пишете partial-класс с `[JsonSerializable(typeof(...))]`, генератор дописывает остальное. Как устроен генератор — [[Source Generators]].

Контекст платёжного API и его подключение в minimal APIs:

```csharp
[JsonSerializable(typeof(CreatePaymentRequest))]
[JsonSerializable(typeof(PaymentResponse))]
internal partial class PaymentsJsonContext : JsonSerializerContext { }

builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.TypeInfoResolverChain.Insert(0, PaymentsJsonContext.Default));
```

`Insert(0, ...)` ставит контекст первым: resolvers опрашиваются по порядку, побеждает первый непустой ответ.

По умолчанию генератор делает и metadata, и fast path; fast path не умеет десериализацию.

Шаблон `webapiaot` (только minimal APIs, `CreateSlimBuilder()`) сразу включает source generation. Под AOT каждый тип из body запроса и ответа обязан быть в контексте. MSBuild-свойство `JsonSerializerIsReflectionEnabledByDefault=false` превращает случайный reflection в `InvalidOperationException`. Без AOT контекст ускоряет старт: в тестах Microsoft — до 40% и больше.

## Pitfalls & Trade-offs

1. **`new JsonSerializerOptions` на каждый вызов.** Каждый экземпляр держит свой кэш metadata, и новый экземпляр строит converters заново. В outbox-цикле это CPU и аллокации на каждом сообщении. Copy constructor кэш не копирует.
   ```csharp
   // ❌ BAD: новый кэш metadata на каждое событие
   var json = JsonSerializer.Serialize(evt, new JsonSerializerOptions(JsonSerializerDefaults.Web));
   // ✅ GOOD: один экземпляр на сервис
   private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
   ```
   Цена: после первого использования экземпляр неизменяемый, setter бросает `InvalidOperationException`. Зато его безопасно делить между потоками.

2. **EF Core entity прямо в ответе.** Цикл `Order → Customer → Orders → Order` уводит сериализацию вглубь, и после 64 уровней STJ бросает `JsonException`. Без цикла наружу уходят поля, которые клиент видеть не должен. `ReferenceHandler.IgnoreCycles` пишет на месте цикла `null`: исключения нет, данные теряются молча, лишние поля остаются. Fix — отдельный DTO record: выигрываете явный контракт, платите маппингом entity → DTO.

3. **Неизвестные поля молча теряются.** Клиент прислал `"amout": 100`, и `Amount` остаётся `0m` — платёж создан с нулевой суммой. `Disallow` ловит опечатку, но ломает forward compatibility: новый клиент с новым полем получает ошибку от старого сервера. Обычный выбор: строго для входящих команд, терпимо для чужих событий, которые сервис только читает.

4. **Newtonsoft `TypeNameHandling` на недоверенном входе.** С любым значением, кроме `None`, атакующий подставляет в JSON неожиданный тип с вредными побочными эффектами, вплоть до выполнения команд ОС. Анализатор CA2326 это ловит, но по умолчанию выключен. Замена при миграции — discriminator-полиморфизм STJ; цена — каждого нового наследника надо объявить атрибутом.

5. **`long` ID в JavaScript-клиенте.** `Number` в JS точно хранит целые только до 2^53 − 1. Больший `long` фронтенд молча округлит и пошлёт обратно другой ID. Fix — ID строкой: `JsonNumberHandling.WriteAsString` или `string` в контракте. Цена: контракт меняется для всех клиентов, а числа в кавычках JSON-спецификация не описывает, и не каждый парсер их примет.

## In Production

`OrdersApi` переносит endpoints из контроллеров в minimal APIs. `JsonStringEnumConverter` был добавлен только в `AddJsonOptions`. Новый `GET /orders/{id}` на minimal API отдаёт `"status": 1` вместо `"status": "Paid"`. Minimal APIs читают другой класс options, конвертера там нет, и enum уходит числом — так STJ пишет enum по умолчанию.

Фронтенд не узнаёт статус, и заказы на витрине висят «в обработке». Тесты контроллеров при этом зелёные.

```csharp
// ❌ BAD: конвертер есть только у контроллеров
builder.Services.AddControllers().AddJsonOptions(o =>
    o.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter()));

// ✅ GOOD: одни правила для обоих стеков
static void ConfigureJson(JsonSerializerOptions options) =>
    options.Converters.Add(new JsonStringEnumConverter());

builder.Services.ConfigureHttpJsonOptions(o => ConfigureJson(o.SerializerOptions));
builder.Services.AddControllers().AddJsonOptions(o => ConfigureJson(o.JsonSerializerOptions));
```

Вторая защита — contract test: он вызывает каждый endpoint и сверяет реальный JSON с ожидаемым. Расхождение двух стеков тогда видно в CI, а не у партнёра.

## Questions

> [!qard]- Чем System.Text.Json отличается от Newtonsoft.Json, и когда оставить Newtonsoft?
> STJ встроен в .NET и стоит за форматтерами ASP.NET Core по умолчанию.
> Он жертвует фичами ради скорости и памяти и строже к входу: регистр имён, комментарии, trailing commas.
> Newtonsoft оставляют, если код держится на его атрибутах, настройках или фичах. Цена — два набора правил в одном сервисе.

> [!qard]- Что такое web defaults, и почему один объект сериализуется по-разному в тесте и в API?
> Web defaults — три отличия от general defaults: camelCase, имена без учёта регистра, числа из строк.
> ASP.NET Core стартует с них, а `JsonSerializer.Serialize` без options — нет.
> Minimal APIs настраивают через `ConfigureHttpJsonOptions`, контроллеры — через `AddJsonOptions`: это разные классы `JsonOptions`.
> Свой код берёт `JsonSerializerOptions.Web` (.NET 9+).

> [!qard]- Как STJ десериализует positional record, и что будет с полем, которого нет в JSON?
> Через конструктор: единственный с параметрами или помеченный `[JsonConstructor]`.
> Параметр находит свойство по имени без учёта регистра, свойство — JSON-имя по policy или атрибуту.
> Пропущенное поле получает default. `RespectRequiredConstructorParameters` превращает его в `JsonException`; цена — старые клиенты без поля начнут получать ошибку.

> [!qard]- Почему в ответе пропали поля наследника, и как это исправить?
> STJ пишет контракт объявленного типа, а не runtime-типа.
> Fix — `[JsonPolymorphic]` и `[JsonDerivedType]` с discriminator на базовом типе (.NET 7+).
> Цена: каждого наследника объявляют явно, `$type` по умолчанию должен идти первым свойством, а fast-path source generation такой полиморфизм не поддерживает.

> [!qard]- Зачем `JsonSerializerContext`, если приложение не собирается в Native AOT?
> Он переносит сбор metadata из runtime в build: первый запрос не платит за reflection, старт быстрее.
> Регистрируют его в `TypeInfoResolverChain`.
> Цена: каждый тип из body и ответа нужно держать в контексте, иначе нужен reflection fallback, а под AOT его нет.

## Related

- [[Programming/AspNetWebApi/index|ASP.NET Web API]] — тема целиком и порядок чтения.
- [[Records]] — что такое positional record и `record struct`.
- [[Enums]] — enum в JSON: `JsonStringEnumConverter`, числа вне `IsDefined`, переименование членов.
- [[Nullable Reference Types]] — `"customerEmail": null` в non-nullable свойстве и NRE в handler.
- [[Properties and Access Modifiers]] — `[JsonInclude]`, private setter, `required`.
- [[Model Binding]] — что получает клиент после `JsonException`.
- [[Minimal APIs]] — minimal APIs vs контроллеры, AOT.
- [[Source Generators]] — как работает генератор, `partial`.
- [[Inheritance and Polymorphism]] — иерархии типов.

## References

- Microsoft Learn — System.Text.Json overview: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/overview
- Microsoft Learn — Migrate from Newtonsoft.Json to System.Text.Json: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/migrate-from-newtonsoft
- Microsoft Learn — Format response data in ASP.NET Core Web API: https://learn.microsoft.com/en-us/aspnet/core/web-api/advanced/formatting?view=aspnetcore-10.0
- Microsoft Learn — Instantiate JsonSerializerOptions instances: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/configure-options
- Microsoft Learn — HttpClient JSON extensions: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/httpclient-extensions
- Microsoft Learn — Create responses in Minimal API applications: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/responses?view=aspnetcore-10.0
- API reference — ConfigureHttpJsonOptions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.httpjsonserviceextensions.configurehttpjsonoptions
- API reference — Microsoft.AspNetCore.Http.Json.JsonOptions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.http.json.jsonoptions
- API reference — AddJsonOptions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.mvccoremvcbuilderextensions.addjsonoptions
- Microsoft Learn — Use immutable types and properties: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/immutability
- Microsoft Learn — Attributes (general): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/attributes/general
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- Microsoft Learn — Structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct
- Microsoft Learn — Customize property names and values: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/customize-properties
- Microsoft Learn — Handle overflow JSON or missing members: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/missing-members
- Microsoft Learn — Required properties: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/required-properties
- Microsoft Learn — Respect nullable annotations: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/nullable-annotations
- Microsoft Learn — What's new in .NET 10 libraries: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/libraries
- API reference — JsonSerializerOptions.Strict: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonserializeroptions.strict
- Microsoft Learn — Serialize properties of derived classes (polymorphism): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/polymorphism
- API reference — JsonPolymorphicAttribute.IgnoreUnrecognizedTypeDiscriminators: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonpolymorphicattribute.ignoreunrecognizedtypediscriminators
- Microsoft Learn — Reflection vs. source generation: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/reflection-vs-source-generation
- Microsoft Learn — How to use source generation in System.Text.Json: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation
- Microsoft Learn — Source-generation modes: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation-modes
- Microsoft Learn — ASP.NET Core support for Native AOT: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/native-aot?view=aspnetcore-10.0
- API reference — JsonSerializerOptions.MaxDepth: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonserializeroptions.maxdepth
- Microsoft Learn — Preserve references and handle circular references: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/preserve-references
- API reference — JsonNumberHandling: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonnumberhandling
- Code analysis — CA2326: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2326
- MDN — Number.MAX\_SAFE\_INTEGER: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global\_Objects/Number/MAX\_SAFE\_INTEGER
