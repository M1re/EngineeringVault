---
publish: true
title: Reflection
created: 2026-07-09
modified: 2026-12-08T14:13:58.371Z
published: 2026-12-08T14:13:58.371Z
tags:
  - reflection
  - clr
  - native-aot
summary: "Reflection в .NET после основ: BindingFlags, атрибуты, generic-типы и сканирование сборок, быстрый вызов через кэшированные делегаты, trimming, Native AOT, source generators и UnsafeAccessor."
status: done
order: 12
prereqs:
  - "[[CLR Execution]]"
---

> [!summary]
> Reflection читает metadata в runtime и вызывает члены, которые код знает только как `Type` или `MethodInfo`. Дальше основ важны три вещи: как искать члены и атрибуты, как вызывать их быстро и что ломается под trimming и Native AOT.
> На этом стоят регистрация DI по сборке, CSV-экспорт, правила валидации. Ошибки здесь видны только в runtime или после publish.

Основы (`Type`, `GetProperty`/`GetValue`, кэширование metadata, JSON source generation) — в хабе [[CLR Execution]].

## Type and MemberInfo

Почему `typeof(Order).GetFields(BindingFlags.NonPublic)` возвращает пустой массив, хотя у `Order` есть private поле `_status`?

Члены типа reflection возвращает объектами-описаниями: `PropertyInfo`, `FieldInfo`, `MethodInfo`, `ConstructorInfo`. Методы и конструкторы наследуют `MethodBase`, а все они и сам `Type` наследуют абстрактный класс `MemberInfo`. В `MemberInfo` то, что есть у любого члена: `Name`, `DeclaringType` (тип, где член объявлен), `CustomAttributes`.

`typeof(Order)` принимает имя типа, а не выражение: это тип, написанный в коде. `order.GetType()` — точный тип объекта в runtime: для `DiscountedOrder` в переменной `Order order` это `DiscountedOrder`.

`BindingFlags` — фильтр поиска. Нужен хотя бы один флаг из каждой группы:

- область: `Instance` и/или `Static`;
- видимость: `Public` и/или `NonPublic`.

Если одной группы нет, поиск не вернёт ни одного члена. Перегрузки без флагов ищут `Instance | Static | Public`.

```csharp
var none = typeof(Order).GetFields(BindingFlags.NonPublic); // пустой массив: не указан Instance или Static
var status = typeof(Order).GetField("_status", BindingFlags.Instance | BindingFlags.NonPublic); // нашли private поле
```

`NonPublic` находит private, internal и protected члены. С базовых классов приходят только protected и internal, private члены базового класса не возвращаются. Поэтому `typeof(DiscountedOrder)` не покажет `_status` из `Order`: искать его нужно на `typeof(Order)`.

Имя члена лучше брать через `nameof`: `GetProperty(nameof(Order.Total))`. Компилятор проверяет `nameof`, и переименование свойства ломает сборку, а не прод.

`Type.GetType("OrdersApi.Order")` ищет тип по строке и возвращает `null`, если не нашёл. Имя с namespace он ищет сначала в вызывающей сборке, потом в CoreLib. Для типа из другой сборки нужен assembly-qualified name: имя типа вместе с именем сборки.

## Custom Attributes

Когда выполняется код атрибута, который висит над свойством `Order.Total`?

Атрибут — класс-наследник `System.Attribute`. Запись `[CsvColumn("total_amount")]` — вызов его конструктора, сохранённый в metadata. Позиционные аргументы идут в конструктор, именованные — в свойства или поля атрибута.

Как атрибут становится объектом:

1. Compile: компилятор пишет в сборку класс атрибута, конструктор, аргументы и член, над которым атрибут стоит. Значения аргументов вычислены при компиляции.
2. Runtime: код вызывает `GetCustomAttribute<T>()`. Метод возвращает найденный атрибут или `null`.
3. Runtime вызывает сохранённый конструктор атрибута с сохранёнными позиционными аргументами. Здесь и работает код конструктора. Его исключение получит код, который читает атрибут.
4. Затем runtime записывает именованные аргументы в поля или свойства нового объекта.

```csharp
[AttributeUsage(AttributeTargets.Property)]
public sealed class CsvColumnAttribute(string name) : Attribute { public string Name { get; } = name; }

public class Order { [CsvColumn("total_amount")] public decimal Total { get; init; } }

string[] headers = typeof(Order).GetProperties()
    .Select(p => p.GetCustomAttribute<CsvColumnAttribute>()?.Name ?? p.Name) // здесь runtime вызывает конструктор CsvColumnAttribute
    .ToArray();
```

Каждое чтение заново проходит шаги 2–4, включая вызов конструктора. Поэтому атрибуты типа читают один раз и кэшируют, как `PropertyInfo[]` в хабе.

Параметр атрибута может быть только `bool`, целым или floating-point числом (`int`, `long`, `double` и т. п., но не `decimal`), `char`, `string`, `object`, `System.Type`, enum или одномерным массивом из них. `DateTime` в этом списке нет: параметр типа `DateTime` у атрибута недопустим.

`[AttributeUsage]` описывает сам атрибут:

- `AttributeTargets` — где атрибут может стоять. Значения комбинируют через `|`.
- `AllowMultiple` — можно ли повторить атрибут на одном члене, по умолчанию `false`. Повторяемый атрибут читают через `GetCustomAttributes`: `GetCustomAttribute<T>` при нескольких совпадениях бросает `AmbiguousMatchException`.
- `Inherited` — получают ли атрибут производные классы и переопределённые члены, по умолчанию `true`.

Атрибут сам ничего не делает. ASP.NET Core, например, предлагает пометить `[HttpPost]` методы контроллера, которые отвечают на POST. Атрибут — это данные, а поведение живёт в коде, который эти данные читает.

## Generic Types and Assembly Scanning

Как зарегистрировать в DI все реализации `IOrderHandler<TEvent>` из сборки, не перечисляя их руками?

Open (открытый) generic-тип — `typeof(IOrderHandler<>)`: параметр не подставлен, это шаблон, generic type definition. Closed (закрытый) — `IOrderHandler<OrderPlaced>`: все параметры подставлены. Создать экземпляр можно только closed-типа.

- `IsGenericType` — generic ли тип;
- `GetGenericTypeDefinition()` — из `IOrderHandler<OrderPlaced>` получить `IOrderHandler<>`;
- `GetGenericArguments()` — подставленные типы, здесь `[OrderPlaced]`;
- `MakeGenericType(typeof(PaymentCaptured))` — из `IOrderHandler<>` собрать `IOrderHandler<PaymentCaptured>` в runtime.

Сканирование сборки:

1. `typeof(Program).Assembly.GetTypes()` возвращает все типы сборки, включая non-public и вложенные. `GetExportedTypes()` вернул бы только видимые снаружи.
2. Остаются конкретные closed-классы: не abstract, не interface и не open generic (`IsGenericTypeDefinition`). Open generic реализацию регистрируют отдельно парой `typeof(...<>)`.
3. У каждого класса `GetInterfaces()` даёт все его интерфейсы. Их definition сравнивают с `IOrderHandler<>`.
4. Пара (интерфейс, класс) идёт в DI.

```csharp
var classes = typeof(Program).Assembly.GetTypes()
    .Where(t => t is { IsAbstract: false, IsInterface: false, IsGenericTypeDefinition: false });
foreach (Type impl in classes)
    foreach (Type service in impl.GetInterfaces()
        .Where(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IOrderHandler<>))) // IOrderHandler<OrderPlaced> → IOrderHandler<>
        builder.Services.AddScoped(service, impl);
```

Руками это обычно не пишут: Scrutor добавляет к `Microsoft.Extensions.DependencyInjection` сканирование через `Scan(...)` и `FromAssemblyOf<T>()`.

Trim-анализ такой код замечает: `Assembly.GetTypes()` помечен `[RequiresUnreferencedCode]`.

Часто сканирование не нужно. Встроенный DI-контейнер разрешает `ILogger<TCategoryName>` через open generic тип, без регистрации каждого closed-типа. Фреймворк регистрирует его парой `typeof(ILogger<>)`, `typeof(Logger<>)`. Та же форма — `services.AddScoped(typeof(IRepository<>), typeof(Repository<>))`, и для `IRepository<Order>` отдельная строка не нужна. Подробнее в [[Dependency Injection]].

## Invocation and Cached Delegates

Как вызывать метод, известный только как `MethodInfo`, на каждом запросе и не платить цену reflection на каждом вызове?

Базовый путь — `MethodBase.Invoke(object? obj, object?[]? parameters)`. Его сигнатура показывает, чем он платит:

- параметры и результат типизированы как `object`. Аргументы едут в массиве `object?[]`, а value type, приведённый к `object`, упаковывается (boxing, см. [[Memory Management]]);
- неверное число аргументов даёт `TargetParameterCountException`, неверные типы — `ArgumentException`. Компилятор этого не проверяет;
- исключение из самого метода приходит обёрнутым в `TargetInvocationException`.

Быстрые пути ниже готовят вызов один раз. Результат хранят: в `static readonly` поле, в static generic классе вроде `SchemaCache<T>` из хаба или в `ConcurrentDictionary<Type, ...>`.

- `MethodInfo.CreateDelegate<TDelegate>()` (.NET 5+) возвращает делегат на метод. Вызов делегата передаёт аргументы в метод как есть: без массива `object?[]`, без boxing и без обёртки исключений. Getter свойства берут через `PropertyInfo.GetMethod`.
- Expression tree: `Expression.Lambda<Func<object, object?>>(...).Compile()` строит делегат в runtime. Под Native AOT expressions всегда интерпретируются, а это медленнее скомпилированного кода. Подробно — в [[LINQ]].
- `MethodInvoker` (.NET 8+) быстрее `Invoke(object, object[])`, если его экземпляр закэширован. Создаётся через `MethodInvoker.Create(method)`. Аргументы идут без массива: `Invoke(obj)` плюс до четырёх аргументов или `Span<object?>`. Цена: метод может не попасть в stack trace из-за inlining. Для конструкторов есть `ConstructorInvoker`.

Getter `Order.Total` как делегат. Для instance-метода первый параметр делегата — объект, на котором метод вызывают:

```csharp
private static readonly Func<Order, decimal> GetTotal = typeof(Order)
    .GetProperty(nameof(Order.Total))!.GetMethod!
    .CreateDelegate<Func<Order, decimal>>();

decimal total = GetTotal(order); // обычный вызов делегата: без object[] и без boxing
```

| | Когда подходит | Что делается один раз |
|---|---|---|
| `Invoke` | редкие вызовы, например на старте | ничего |
| `CreateDelegate` | сигнатура известна при компиляции | создание делегата |
| `Expression.Compile` | код знает только `object` | построение и компиляция дерева |
| `MethodInvoker` (.NET 8+) | сигнатура неизвестна, вызовов много | `MethodInvoker.Create` |
| source generator | типы видны при компиляции | генерация кода при build |

## Trimming, Native AOT and Source Generators

Почему publish с trimming выдаёт warning IL2026 на код, который создаёт exporter по имени типа из конфигурации, хотя под `dotnet run` всё работает?

Напоминание из хаба: trimming при publish удаляет код, который статический анализ trimmer (ILLink) не считает используемым. Как это задевает reflection:

1. При включённом trimming .NET SDK статически анализирует код и ищет паттерны, несовместимые с trimming.
2. Тип, названный через `typeof`, анализ видит. Если параметр `Type` помечен `[DynamicallyAccessedMembers]` (атрибут говорит trimmer, какие члены типа сохранить), то `typeof(Order)` в нём выполняет требование автоматически.
3. `Type.GetType(config["Export:Type"])` получает имя только в runtime. Trimmer не может знать, какой тип понадобится.
4. Такой код помечают `[RequiresUnreferencedCode]`, и его вызов получает IL2026. Сам trimming идёт только при publish, поэтому под `dotnet run` тип на месте и всё работает. Warning же видно и при build, если `<PublishTrimmed>true</PublishTrimmed>` стоит в .csproj: свойство включает trim-анализ при build.

Второй warning — IL3050: вызов члена с `[RequiresDynamicCode]` при `PublishAot=true` может бросить исключение в runtime. Пример из документации — `MakeGenericType` с типом, неизвестным при компиляции. `PublishAot` включает этот анализ уже при build и в редакторе, а в библиотеке trim- и AOT-анализаторы включает `IsAotCompatible=true`. Оба warning стоит считать ошибками.

Документация задаёт порядок исправления:

1. Убрать reflection. Для exporter это `switch` по ключу из конфигурации: `"csv" => new OrderCsvExporter()`.
2. Если типы известны, добавить `[DynamicallyAccessedMembers]` на параметр `Type`. Детали — в [[CLR and JIT]].
3. Если код по-настоящему динамический, пометить его `[RequiresUnreferencedCode]`.
4. Подавить warning, только если вы уверены, что код безопасен.

Source generator — плагин компилятора. Во время build он читает компиляцию и добавляет в неё новый C#-код. В runtime вместо reflection работает обычный сгенерированный код. Примеры из .NET: `JsonSerializerContext` (хаб), `[GeneratedRegex]` (.NET 7+), `[LoggerMessage]` для логирования и configuration binding source generator.

Цена видна на Regex: нет разбора и компиляции regex в runtime, trimming работает лучше, но в сборку попадает больше кода. Общее ограничение: генератор видит только типы, известные при компиляции. Свой генератор — тема [[Source Generators]].

### UnsafeAccessor

Как репозиторию восстановить private поле `_status` агрегата `Order` без `GetField`? `UnsafeAccessor` (.NET 8+) — атрибут на `extern static` методе. Тело метода даёт runtime: находит поле или метод по имени и передаёт вызов туда.

- Поиск идёт только в типе первого параметра, базовые типы не просматриваются. Для instance-члена первый аргумент работает как `this`.
- Accessor поля обязан возвращать `ref` — ссылку на само поле, поэтому присваивание пишет прямо в поле.
- Если поля с таким именем нет, вызов бросает `MissingFieldException` или `MissingMethodException`.

```csharp
[UnsafeAccessor(UnsafeAccessorKind.Field, Name = "_status")]
private static extern ref OrderStatus StatusField(Order order);

StatusField(order) = OrderStatus.Paid; // запись прямо в private поле _status
```

Выигрыш: сигнатура проверяется компилятором, поле приходит как типизированный `ref`, без `object` и boxing. Цена: имя члена — строка, и переименование `_status` ломает код только в runtime (`MissingFieldException`); член ищется только на точном типе.

## Pitfalls & Trade-offs

1. **Делегат на каждый вызов.** Код вызывает `CreateDelegate` или `Expression.Compile()` внутри метода, который экспортирует одну строку. Теперь каждая строка заново строит делегат. Выигрыш делегата — быстрый вызов после создания. Цена — само создание, и оно оплачивается один раз, только если делегат закэширован. Решение: строить один раз на тип и хранить.

   ```csharp
   // ❌ BAD: новый делегат на каждую строку CSV
   decimal total = typeof(Order).GetProperty(nameof(Order.Total))!.GetMethod!
       .CreateDelegate<Func<Order, decimal>>()(order);

   // ✅ GOOD: static readonly GetTotal, созданный один раз
   decimal cachedTotal = GetTotal(order);
   ```

2. **Сканирование `AppDomain.CurrentDomain.GetAssemblies()`.** Метод возвращает только сборки, уже загруженные в этот момент. Сборка загружается, только когда понадобилась. Сборка с handlers на старте может быть ещё не загружена, и её handlers молча не зарегистрируются. Решение: сканировать явные сборки, `typeof(Program).Assembly`.

3. **`ReflectionTypeLoadException` при сканировании.** Если тип ссылается на сборку, которую не найти, `GetTypes()` бросает `ReflectionTypeLoadException`. В `ex.Types` лежат загруженные типы и `null` вместо упавших, в `ex.LoaderExceptions` — причины.

## In Production

`OrdersApi` проверяет заказ правилами. Правило — синхронный static метод в `OrderRules` с атрибутом `[OrderRule]`. На старте сервис собирает их через `GetMethods()` и `GetCustomAttribute<OrderRuleAttribute>()`. Endpoint ловит `OrderValidationException` и возвращает 400 с текстом правила.

1. На каждом запросе правило вызывается через `rule.Invoke(null, new object?[] { order })`.
2. Правило `MaxOrderTotal` бросает `OrderValidationException`.
3. `Invoke` оборачивает его в `TargetInvocationException`.
4. `catch (OrderValidationException)` не совпадает с типом обёртки. Global handler отвечает 500.

Симптом: клиент получает 500 вместо 400 с понятной ошибкой, алерт на 5xx срабатывает на обычный невалидный ввод. В логах `TargetInvocationException`, настоящая ошибка — только в `InnerException`, а его показывает не каждый инструмент. Unit-тесты, которые вызывают правила напрямую, проходят.

```csharp
public sealed class OrderValidator
{
    private static readonly MethodInfo[] RuleMethods = typeof(OrderRules)
        .GetMethods(BindingFlags.Public | BindingFlags.Static)
        .Where(m => m.GetCustomAttribute<OrderRuleAttribute>() is not null).ToArray();

    // ❌ BAD: исключение правила приходит как TargetInvocationException
    public void ValidateSlow(Order order) { foreach (MethodInfo rule in RuleMethods) rule.Invoke(null, new object?[] { order }); }

    // ✅ GOOD: делегаты созданы один раз; OrderValidationException долетает как есть
    private static readonly Action<Order>[] Rules =
        RuleMethods.Select(m => m.CreateDelegate<Action<Order>>()).ToArray();

    public void Validate(Order order) { foreach (Action<Order> rule in Rules) rule(order); }
}
```

Исправление: на старте каждое правило превращается в `Action<Order>` через `CreateDelegate`. Исключение из делегата доходит до вызывающего кода так же, как при прямом вызове. Заодно исчезает массив `object?[]` на каждом запросе. Альтернатива в современном .NET (не в .NET Framework) — 5-аргументный `Invoke` с флагом: `rule.Invoke(null, BindingFlags.DoNotWrapExceptions, null, new object?[] { order }, null)`. Исключения приходят такими же, как при прямом вызове.

Правила синхронные намеренно: у `async` метода необработанное исключение записывается в возвращённый `Task`, и `Invoke` просто вернёт этот `Task`.

## Questions

> [!qard]- Чем `typeof(Order)` отличается от `order.GetType()`, и почему `GetFields(BindingFlags.NonPublic)` возвращает пустой массив?
> `typeof` принимает имя типа и даёт тип, написанный в коде. `GetType()` даёт точный тип объекта в runtime: для `DiscountedOrder` в переменной `Order` это `DiscountedOrder`.
> `BindingFlags` требует флаг из обеих групп: `Instance` или `Static` плюс `Public` или `NonPublic`. Без одной группы поиск ничего не возвращает. Private члены базового класса не приходят даже с `NonPublic`, их ищут на самом базовом типе.

> [!qard]- Когда создаётся экземпляр атрибута и выполняется его конструктор?
> Не при компиляции: компилятор только сохраняет в сборке класс атрибута, конструктор и значения аргументов.
> Объект создаётся, когда код читает атрибут через `GetCustomAttribute`: runtime вызывает сохранённый конструктор и записывает именованные аргументы. Исключение конструктора получит читающий код.
> Атрибут — данные. Читают его один раз на тип и кэшируют: каждое чтение снова вызывает конструктор.

> [!qard]- Как вызывать метод по `MethodInfo` на каждом запросе без цены `Invoke`?
> Один раз создать быстрый вызов и закэшировать. Сигнатура известна — `CreateDelegate<T>()`, обычный делегат. Известен только `object` — скомпилированный expression tree. Сигнатура неизвестна — `MethodInvoker` (.NET 8+).
> Под Native AOT expression trees интерпретируются и работают медленнее; там лучше source generator.

> [!qard]- Почему исключение из метода, вызванного через `Invoke`, не ловится `catch` по его типу?
> `Invoke` оборачивает исключение метода в `TargetInvocationException`, оригинал лежит в `InnerException`. Ошибки валидации аргументов до вызова не оборачиваются.
> Решения: закэшированный делегат из `CreateDelegate`, который пробрасывает исключение как прямой вызов, или `BindingFlags.DoNotWrapExceptions` в современном .NET.

> [!qard]- Почему reflection ломается после trimming и Native AOT, и чем его заменяют?
> Trimmer анализирует код статически и не видит тип, имя которого приходит строкой в `Type.GetType(name)`. Такие API помечены `[RequiresUnreferencedCode]` (IL2026) и `[RequiresDynamicCode]` (IL3050).
> Порядок по документации: убрать reflection, потом `[DynamicallyAccessedMembers]`, потом `[RequiresUnreferencedCode]`, подавление — в последнюю очередь.
> Замена — source generators: код пишется при build. Цена — больше кода в сборке и только типы, видимые при компиляции.

## Related

- [[CLR Execution]] — хаб: основы reflection, кэширование metadata, JSON source generation, Native AOT.
- [[Memory Management]] — boxing и куча.
- [[CLR and JIT]] — trimming, `[DynamicallyAccessedMembers]`, Native AOT подробно.
- [[Assemblies|Assemblies and Loading]] — когда загружаются сборки, `MetadataLoadContext`, плагины.
- [[Dependency Injection]] — open generic регистрации, сканирование сборок.
- [[Static Members and Type Initialization]] — static generic кэш вроде `SchemaCache<T>`.
- [[LINQ]] — expression trees.
- [[Source Generators]] — как написать свой генератор.

## References

- Microsoft Learn — Trimming options: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trimming-options
- Microsoft Learn — Type-testing operators and cast expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/type-testing-and-cast
- Microsoft Learn — MemberInfo Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.memberinfo
- Microsoft Learn — MethodBase Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodbase
- Microsoft Learn — Object.GetType: https://learn.microsoft.com/en-us/dotnet/api/system.object.gettype
- Microsoft Learn — BindingFlags Enum: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.bindingflags
- Microsoft Learn — Type.GetProperties: https://learn.microsoft.com/en-us/dotnet/api/system.type.getproperties
- Microsoft Learn — Type.GetFields: https://learn.microsoft.com/en-us/dotnet/api/system.type.getfields
- Microsoft Learn — Type.GetType: https://learn.microsoft.com/en-us/dotnet/api/system.type.gettype
- Microsoft Learn — Attributes and reflection (C#): https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/reflection-and-attributes/
- C# language specification — Attributes: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/attributes
- Microsoft Learn — CustomAttributeExtensions.GetCustomAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.customattributeextensions.getcustomattribute
- Microsoft Learn — AttributeUsageAttribute Class: https://learn.microsoft.com/en-us/dotnet/api/system.attributeusageattribute
- Microsoft Learn — Retrieving information stored in attributes: https://learn.microsoft.com/en-us/dotnet/standard/attributes/retrieving-information-stored-in-attributes
- Microsoft Learn — Reflection and generic types: https://learn.microsoft.com/en-us/dotnet/fundamentals/reflection/reflection-and-generic-types
- Microsoft Learn — Assembly.GetTypes: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.assembly.gettypes
- Microsoft Learn — AppDomain.GetAssemblies: https://learn.microsoft.com/en-us/dotnet/api/system.appdomain.getassemblies
- Microsoft Learn — Assemblies in .NET: https://learn.microsoft.com/en-us/dotnet/standard/assembly/
- Microsoft Learn — Dependency injection overview: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/overview
- dotnet/runtime — ServiceCollectionServiceExtensions.cs: https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/Microsoft.Extensions.DependencyInjection.Abstractions/src/ServiceCollectionServiceExtensions.cs
- dotnet/runtime — LoggingServiceCollectionExtensions.cs: https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/Microsoft.Extensions.Logging/src/LoggingServiceCollectionExtensions.cs
- Scrutor README: https://github.com/khellang/Scrutor
- Microsoft Learn — MethodBase.Invoke: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodbase.invoke
- Microsoft Learn — TargetInvocationException Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.targetinvocationexception
- Microsoft Learn — Reflection invoke exceptions (.NET 7 breaking change): https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/7.0/reflection-invoke-exceptions
- Microsoft Learn — MethodInfo.CreateDelegate: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodinfo.createdelegate
- Microsoft Learn — PropertyInfo.GetMethod: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.propertyinfo.getmethod
- C# language specification — Delegates: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/delegates
- Microsoft Learn — MethodInvoker Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodinvoker
- Microsoft Learn — ConstructorInvoker Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.constructorinvoker
- Microsoft Learn — Expression<TDelegate>.Compile: https://learn.microsoft.com/en-us/dotnet/api/system.linq.expressions.expression-1.compile
- Microsoft Learn — Native AOT deployment: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/
- Microsoft Learn — Fixing trim warnings: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/fixing-warnings
- Microsoft Learn — IL3050: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/warnings/il3050
- Microsoft Learn — Regular expression source generators: https://learn.microsoft.com/en-us/dotnet/standard/base-types/regular-expression-source-generators
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/source-generation
- Microsoft Learn — The .NET Compiler Platform SDK (Roslyn): https://learn.microsoft.com/en-us/dotnet/csharp/roslyn-sdk/
- Microsoft Learn — UnsafeAccessorAttribute Class: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.unsafeaccessorattribute
- C# language specification — Classes (async functions): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
