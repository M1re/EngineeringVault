---
publish: true
title: Reflection
created: 2026-07-09
modified: 2026-12-14T10:51:34.960Z
published: 2026-12-14T10:51:34.960Z
tags:
  - reflection
  - clr
  - native-aot
summary: "Reflection в .NET: чтение metadata в runtime и его цена, BindingFlags и атрибуты, сканирование сборок, быстрый вызов через кэшированные делегаты, что ломается под trimming и Native AOT, UnsafeAccessor."
status: done
order: 11
prereqs:
  - "[[CLR and JIT]]"
---

> [!summary]
> Reflection читает metadata в runtime: какие у типа члены и атрибуты, и вызывает их, когда код знает тип только как `Type` или `MethodInfo`. На нём стоят JSON-сериализация, DI, регистрация по сборке.
> Цена: поиск по строке, boxing, ошибки только в runtime, и код, который ломается под trimming и Native AOT.

## Reflection Basics

Как `System.Text.Json` сериализует ваш `Order`, если библиотеку компилировали без него?

`Reflection` — чтение metadata в runtime: какие у типа свойства, методы, атрибуты, и вызов этих членов по имени. Metadata — таблицы типов и сигнатур в `.dll` (см. [[CLR and JIT]]). Точка входа — объект `Type`: `typeof(Order)` или `order.GetType()`.

`JsonSerializer` по умолчанию так и работает: при первой встрече с типом собирает его metadata через reflection и кэширует. ASP.NET Core тоже находит ваши контроллеры сам, через Application Parts: по умолчанию это сборка приложения и её зависимости. DI-контейнер создаёт сервисы, которые знает только как `Type`.

Чем платим:

- `GetProperty("Total")` ищет public свойство по строке и возвращает `null`, если его нет. Компилятор имя не проверяет: переименованное свойство сломается только в runtime.
- `GetValue` возвращает `object?`. Значение `decimal` упаковывается в новый объект в куче (boxing, см. [[Value vs Reference Types]]).
- Сбор metadata стоит времени и памяти.

Поэтому metadata читают один раз, а не на каждой строке:

```csharp
public sealed class OrderCsvExporter
{
    // ❌ BAD: поиск свойства по имени для каждой колонки каждой строки
    public string RowSlow(Order order, string[] columnNames) =>
        string.Join(',', columnNames.Select(name => typeof(Order).GetProperty(name)!.GetValue(order)));

    // ✅ GOOD: metadata читаем один раз при инициализации типа
    private static readonly PropertyInfo[] Columns = typeof(Order).GetProperties();

    public string Row(Order order) =>
        string.Join(',', Columns.Select(p => p.GetValue(order))); // GetValue всё ещё боксит decimal
}
```

## Type and MemberInfo

Почему `typeof(Order).GetFields(BindingFlags.NonPublic)` возвращает пустой массив, хотя у `Order` есть private поле `_status`?

Члены типа reflection возвращает объектами-описаниями: `PropertyInfo`, `FieldInfo`, `MethodInfo`, `ConstructorInfo`. Все они наследуют `MemberInfo` с общими `Name` и `DeclaringType` (тип, где член объявлен).

`typeof(Order)` принимает имя типа, а не выражение: это тип, написанный в коде. `order.GetType()` — точный тип объекта в runtime: для `DiscountedOrder` в переменной `Order order` это `DiscountedOrder`.

`BindingFlags` — фильтр поиска. Нужен хотя бы один флаг из каждой группы:

- область: `Instance` и/или `Static`;
- видимость: `Public` и/или `NonPublic`.

Если одной группы нет, поиск не вернёт ни одного члена. `BindingFlags.Default` в одиночку тоже даёт пустой массив. Перегрузки без флагов ищут только public: `GetProperties()` равен `Instance | Static | Public`, `GetFields()` возвращает все public поля.

```csharp
var none = typeof(Order).GetFields(BindingFlags.NonPublic); // пустой массив: не указан Instance или Static
var status = typeof(Order).GetField("_status", BindingFlags.Instance | BindingFlags.NonPublic); // нашли private поле
```

С базовых классов `NonPublic` возвращает только protected и internal члены, private не приходят. Поэтому `_status` из `Order` ищут на `typeof(Order)`, а не на `typeof(DiscountedOrder)`.

`Type.GetType("OrdersApi.Order")` ищет тип по строке и возвращает `null`, если не нашёл. Для типа из другой сборки нужен assembly-qualified name.

## Custom Attributes

Когда выполняется код атрибута, который висит над свойством `Order.Total`?

Атрибут — класс-наследник `System.Attribute`. Запись `[CsvColumn("total_amount")]` — вызов его конструктора, сохранённый в metadata. Позиционные аргументы идут в конструктор, именованные — в свойства или поля атрибута.

Как атрибут становится объектом:

1. Compile: компилятор пишет в сборку класс атрибута, конструктор, аргументы и член, над которым атрибут стоит. Значения аргументов вычислены при компиляции.
2. Runtime: пока атрибут не читают, его код не выполняется. Код вызывает `GetCustomAttribute<T>()`, без совпадения метод вернёт `null`.
3. Runtime вызывает сохранённый конструктор с сохранёнными аргументами. Исключение конструктора получит код, который читает атрибут.
4. Затем runtime записывает именованные аргументы в поля или свойства нового объекта.

```csharp
[AttributeUsage(AttributeTargets.Property)]
public sealed class CsvColumnAttribute(string name) : Attribute { public string Name { get; } = name; }

public class Order { [CsvColumn("total_amount")] public decimal Total { get; init; } }

string[] headers = typeof(Order).GetProperties()
    .Select(p => p.GetCustomAttribute<CsvColumnAttribute>()?.Name ?? p.Name) // здесь runtime вызывает конструктор CsvColumnAttribute
    .ToArray();
```

Чтение вызывает конструктор, поэтому атрибуты типа читают один раз и кэшируют, как `PropertyInfo[]` выше.

`[AttributeUsage]` описывает сам атрибут:

- `AttributeTargets` — где атрибут может стоять.
- `AllowMultiple` — можно ли повторить атрибут на одном члене, по умолчанию `false`. Повторяемый атрибут читают через `GetCustomAttributes`: `GetCustomAttribute<T>` при нескольких совпадениях бросает `AmbiguousMatchException`.
- `Inherited` — получают ли атрибут производные классы, по умолчанию `true`.

Атрибут сам ничего не делает: `[HttpPost]` только помечает методы контроллера, которые отвечают на POST. Поведение живёт в коде, который эти данные читает.

## Generic Types and Assembly Scanning

Как зарегистрировать в DI все реализации `IOrderHandler<TEvent>` из сборки, не перечисляя их руками?

Open (открытый) generic-тип — `typeof(IOrderHandler<>)`: параметр не подставлен, это шаблон, generic type definition. Closed (закрытый) — `IOrderHandler<OrderPlaced>`: все параметры подставлены. Создать экземпляр можно только closed-типа.

- `IsGenericType` — generic ли тип;
- `GetGenericTypeDefinition()` — `IOrderHandler<OrderPlaced>` → `IOrderHandler<>`;
- `GetGenericArguments()` — подставленные типы, здесь `[OrderPlaced]`;
- `MakeGenericType(typeof(PaymentCaptured))` — собрать `IOrderHandler<PaymentCaptured>` в runtime.

Сканирование сборки:

1. `typeof(Program).Assembly.GetTypes()` возвращает все типы сборки, включая non-public и вложенные.
2. Остаются конкретные closed-классы: не abstract, не interface и не open generic (`IsGenericTypeDefinition`).
3. У каждого класса definition интерфейсов из `GetInterfaces()` сравнивают с `IOrderHandler<>`, и пара (интерфейс, класс) идёт в DI.

```csharp
var classes = typeof(Program).Assembly.GetTypes()
    .Where(t => t is { IsAbstract: false, IsInterface: false, IsGenericTypeDefinition: false });
foreach (Type impl in classes)
    foreach (Type service in impl.GetInterfaces()
        .Where(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IOrderHandler<>))) // IOrderHandler<OrderPlaced> → IOrderHandler<>
        builder.Services.AddScoped(service, impl);
```

Trim-анализ такой код замечает: `Assembly.GetTypes()` помечен `[RequiresUnreferencedCode]`.

Часто сканирование не нужно. Open generic реализацию регистрируют одной парой: `services.AddScoped(typeof(IRepository<>), typeof(Repository<>))`, и для `IRepository<Order>` отдельная строка не нужна. Подробнее в [[Dependency Injection]].

## Invocation and Cached Delegates

Как вызывать метод, известный только как `MethodInfo`, на каждом запросе и не платить цену reflection на каждом вызове?

Базовый путь — `MethodBase.Invoke(object? obj, object?[]? parameters)`. Его сигнатура показывает, чем он платит:

- аргументы едут в массиве `object?[]`, результат — `object?`, и value type при этом упаковывается (boxing, см. [[Value vs Reference Types]]);
- неверное число аргументов даёт `TargetParameterCountException`, неверные типы — `ArgumentException`;
- исключение из самого метода приходит обёрнутым в `TargetInvocationException`.

Быстрые пути готовят вызов один раз. Результат хранят в `static readonly` поле, в static generic `SchemaCache<T>` (см. [[Static Members and Type Initialization]]) или в `ConcurrentDictionary<Type, ...>`.

- `MethodInfo.CreateDelegate<TDelegate>()` (.NET 5+) возвращает делегат на метод. Вызов делегата передаёт аргументы в метод как есть: без массива, без boxing и без обёртки исключений. Getter свойства берут через `PropertyInfo.GetMethod`.
- Expression tree строит делегат через `Compile()` в runtime, но под Native AOT он интерпретируется и работает медленнее. Подробно — в [[LINQ]].
- `MethodInvoker` (.NET 8+) быстрее `Invoke`, если его экземпляр закэширован. Аргументы идут без массива: до четырёх штук или `Span<object?>`. Цена: метод может заинлайниться и пропасть из stack trace. Для конструкторов есть `ConstructorInvoker`.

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
| source generator | типы видны при компиляции | код пишется при build → [[Source Generators]] |

## Trimming and Native AOT

Почему publish с trimming выдаёт warning IL2026 на код, который создаёт exporter по имени типа из конфигурации, хотя под `dotnet run` всё работает?

Trimming при publish удаляет код, который статический анализ (ILLink) не считает используемым. Native AOT требует trimming всегда, подробнее в [[CLR and JIT]]. Хуже всего анализ разбирает reflection, и где не может, выдаёт warning:

1. Тип, названный через `typeof`, анализ видит. Если параметр `Type` помечен `[DynamicallyAccessedMembers]` (атрибут говорит trimmer, какие члены типа сохранить), `typeof(Order)` выполняет требование автоматически.
2. `Type.GetType(config["Export:Type"])` получает имя только в runtime. Trimmer не знает, какой тип понадобится, поэтому такой код помечают `[RequiresUnreferencedCode]`.
3. Вызов такого кода получает IL2026. Сам trimming идёт только при publish, поэтому под `dotnet run` тип на месте. Warning видно и при build, если в .csproj стоит `<PublishTrimmed>true</PublishTrimmed>`.

IL3050 — warning на вызов члена с `[RequiresDynamicCode]`, например `MakeGenericType`: под Native AOT такой вызов может упасть. `PublishAot` включает этот анализ при build.

Документация задаёт порядок исправления:

1. Убрать reflection. Для exporter это `switch` по ключу из конфигурации: `"csv" => new OrderCsvExporter()`.
2. Если типы известны, добавить `[DynamicallyAccessedMembers]` на параметр `Type`.
3. Если код по-настоящему динамический, пометить его `[RequiresUnreferencedCode]`.
4. Подавить warning, только если вы уверены, что код безопасен.

Reflection убирают source generators: код пишется при build, и в runtime reflection не нужен. Цена: генератор видит только типы, известные при компиляции, а генератор `System.Text.Json` поддерживает не все настройки сериализации. Пример: `JsonSerializerContext`, ниже в Pitfalls; другие генераторы — в [[Source Generators]].

## UnsafeAccessor

Как репозиторию восстановить private поле `_status` агрегата `Order` без `GetField`?

`[UnsafeAccessor]` (.NET 8+) — атрибут на `extern static` методе. Тело метода даёт runtime.

- Для полей и методов поиск идёт только в типе первого параметра, базовые типы не просматриваются.
- Accessor поля обязан возвращать `ref`, поэтому присваивание пишет прямо в поле.
- Если члена нет, вызов бросает `MissingFieldException` или `MissingMethodException`.

```csharp
[UnsafeAccessor(UnsafeAccessorKind.Field, Name = "_status")]
private static extern ref OrderStatus StatusField(Order order);

StatusField(order) = OrderStatus.Paid; // запись прямо в private поле _status
```

Вызов типизирован: без `object` и без boxing. Но имя и тип поля runtime сверяет только при вызове: переименование `_status` даёт `MissingFieldException` в runtime.

## Pitfalls & Trade-offs

1. **Reflection-подготовка на каждом вызове.** Endpoint списка заказов на каждом запросе вызывает `typeof(Order).GetProperty(sortBy)`, а CSV-экспорт строит делегат на каждую строку. Выигрыш: код работает с именами, которых не знает при компиляции. Цена: каждый вызов заново платит за поиск и создание делегата, а опечатку в `sortBy` компилятор не поймает. Решение: готовить один раз на тип и хранить.

   ```csharp
   // ❌ BAD: новый делегат на каждую строку CSV
   decimal total = typeof(Order).GetProperty(nameof(Order.Total))!.GetMethod!
       .CreateDelegate<Func<Order, decimal>>()(order);

   // ✅ GOOD: static readonly GetTotal, созданный один раз
   decimal cachedTotal = GetTotal(order);
   ```

2. **Сканирование `AppDomain.CurrentDomain.GetAssemblies()`.** Метод возвращает сборки, уже загруженные в этот момент. Сборка загружается, только когда понадобилась. Сборка с handlers на старте может быть ещё не загружена, и её handlers молча не зарегистрируются. Решение: сканировать явные сборки, `typeof(Program).Assembly`.

3. **`ReflectionTypeLoadException` при сканировании.** Если тип ссылается на сборку, которую не найти, `GetTypes()` бросает `ReflectionTypeLoadException`. В `ex.Types` лежат загруженные типы и `null` вместо упавших, в `ex.LoaderExceptions` — причины.

4. **Native AOT и reflection-сериализация.** `JsonSerializer.Serialize(order)` без контекста идёт через reflection. С `PublishTrimmed` reflection-сериализация STJ выключена по умолчанию, и вызов бросает `InvalidOperationException` в runtime. Native AOT всегда включает trimming. Ловушка: в отладке код работает на CoreCLR, где reflection есть, и поломка видна только в AOT-сборке.

   ```csharp
   // ❌ BAD: reflection-сериализация
   string reflectionJson = JsonSerializer.Serialize(order);

   // ✅ GOOD: код сериализации Order сгенерирован при компиляции
   string generatedJson = JsonSerializer.Serialize(order, OrderJsonContext.Default.Order);

   [JsonSerializable(typeof(Order))]
   internal partial class OrderJsonContext : JsonSerializerContext { }
   ```

   Для `partial` наследника `JsonSerializerContext` генератор пишет код сериализации типов из `[JsonSerializable]`, а `OrderJsonContext.Default.Order` возвращает `JsonTypeInfo<Order>`. Подробно — в [[Source Generators]].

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

Исправление: на старте каждое правило превращается в `Action<Order>` через `CreateDelegate`. Исключение из делегата доходит до вызывающего кода так же, как при прямом вызове. Заодно исчезает массив `object?[]` на каждом запросе. Альтернатива — 5-аргументный `Invoke` с флагом: `rule.Invoke(null, BindingFlags.DoNotWrapExceptions, null, new object?[] { order }, null)`. Исключения приходят такими же, как при прямом вызове.

Правила синхронные намеренно: у `async` метода необработанное исключение записывается в возвращённый `Task`, и `Invoke` просто вернёт этот `Task`.

## Questions

> [!qard]- Почему reflection считают дорогим, и как фреймворки вроде System.Text.Json с этим живут?
> Reflection ищет члены по строковому имени, возвращает значения как `object?` (value types боксятся), а ошибку в имени компилятор не ловит.
> Сбор metadata стоит времени и памяти, поэтому `JsonSerializer` делает его один раз на тип и кэширует. В своём коде то же самое: `PropertyInfo[]` в `static readonly`, а не `GetProperty` на каждом запросе.

> [!qard]- Чем `typeof(Order)` отличается от `order.GetType()`, и почему `GetFields(BindingFlags.NonPublic)` возвращает пустой массив?
> `typeof` принимает имя типа и даёт тип, написанный в коде. `GetType()` даёт точный тип объекта в runtime: для `DiscountedOrder` в переменной `Order` это `DiscountedOrder`.
> `BindingFlags` требует флаг из обеих групп: `Instance` или `Static` плюс `Public` или `NonPublic`. Без одной группы поиск ничего не возвращает. Private члены базового класса не приходят даже с `NonPublic`, их ищут на самом базовом типе.

> [!qard]- Когда создаётся экземпляр атрибута и выполняется его конструктор?
> Не при компиляции: компилятор только сохраняет в сборке класс атрибута, конструктор и значения аргументов.
> Объект создаётся, когда код читает атрибут через `GetCustomAttribute`: runtime вызывает сохранённый конструктор и записывает именованные аргументы. Исключение конструктора получит читающий код.
> Атрибут — данные, и чтение стоит вызова конструктора. Читают его один раз на тип и кэшируют.

> [!qard]- Как вызывать метод по `MethodInfo` на каждом запросе без цены `Invoke`?
> Один раз создать быстрый вызов и закэшировать. Сигнатура известна — `CreateDelegate<T>()`, обычный делегат. Известен только `object` — скомпилированный expression tree. Сигнатура неизвестна — `MethodInvoker` (.NET 8+).
> `Invoke` каждый раз платит массивом `object?[]`, boxing и проверкой аргументов.

> [!qard]- Почему исключение из метода, вызванного через `Invoke`, не ловится `catch` по его типу?
> `Invoke` оборачивает исключение метода в `TargetInvocationException`, оригинал лежит в `InnerException`. Ошибки валидации аргументов до вызова не оборачиваются.
> Решения: закэшированный делегат из `CreateDelegate`, который пробрасывает исключение как прямой вызов, или `BindingFlags.DoNotWrapExceptions` в 5-аргументном `Invoke`.

> [!qard]- Почему reflection ломается после trimming и Native AOT, и чем его заменяют?
> Trimmer анализирует код статически и не видит тип, имя которого приходит строкой в `Type.GetType(name)`. Такие API помечены `[RequiresUnreferencedCode]` (IL2026) и `[RequiresDynamicCode]` (IL3050).
> Порядок по документации: убрать reflection, потом `[DynamicallyAccessedMembers]`, потом `[RequiresUnreferencedCode]`, подавление — в последнюю очередь.
> Замена — source generators, например `JsonSerializerContext`: код пишется при build. Цена — только типы, видимые при компиляции, и не все настройки сериализации.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — тема целиком.
- [[CLR and JIT]] — metadata, trimming, `[DynamicallyAccessedMembers]`, Native AOT подробно.
- [[Assemblies|Assemblies and Loading]] — когда загружаются сборки, как `Type.GetType` ищет тип, плагины.
- [[Value vs Reference Types]] — boxing.
- [[Source Generators]] — compile-time замена reflection, свой генератор.
- [[Dependency Injection]] — open generic регистрации, сканирование сборок.
- [[Static Members and Type Initialization]] — static generic кэш вроде `SchemaCache<T>`.
- [[LINQ]] — expression trees.

## References

- Microsoft Learn — Reflection versus source generation in System.Text.Json: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/reflection-vs-source-generation
- Microsoft Learn — Source generation in System.Text.Json: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation
- Microsoft Learn — Application Parts in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/mvc/advanced/app-parts
- Microsoft Learn — Type.GetProperty: https://learn.microsoft.com/en-us/dotnet/api/system.type.getproperty
- Microsoft Learn — PropertyInfo.GetValue: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.propertyinfo.getvalue
- Microsoft Learn — Boxing and unboxing: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/boxing-and-unboxing
- Microsoft Learn — Type-testing operators and cast expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/type-testing-and-cast
- Microsoft Learn — MemberInfo Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.memberinfo
- Microsoft Learn — Object.GetType: https://learn.microsoft.com/en-us/dotnet/api/system.object.gettype
- Microsoft Learn — BindingFlags Enum: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.bindingflags
- Microsoft Learn — Type.GetProperties: https://learn.microsoft.com/en-us/dotnet/api/system.type.getproperties
- Microsoft Learn — Type.GetFields: https://learn.microsoft.com/en-us/dotnet/api/system.type.getfields
- Microsoft Learn — Type.GetType: https://learn.microsoft.com/en-us/dotnet/api/system.type.gettype
- Microsoft Learn — Attributes and reflection (C#): https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/reflection-and-attributes/
- Microsoft Learn — Access attributes using reflection: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/reflection-and-attributes/accessing-attributes-by-using-reflection
- Microsoft Learn — Writing custom attributes: https://learn.microsoft.com/en-us/dotnet/standard/attributes/writing-custom-attributes
- C# language specification — Attributes: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/attributes
- Microsoft Learn — CustomAttributeExtensions.GetCustomAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.customattributeextensions.getcustomattribute
- Microsoft Learn — AttributeUsageAttribute Class: https://learn.microsoft.com/en-us/dotnet/api/system.attributeusageattribute
- Microsoft Learn — Reflection and generic types: https://learn.microsoft.com/en-us/dotnet/fundamentals/reflection/reflection-and-generic-types
- Microsoft Learn — Assembly.GetTypes: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.assembly.gettypes
- Microsoft Learn — AppDomain.GetAssemblies: https://learn.microsoft.com/en-us/dotnet/api/system.appdomain.getassemblies
- Microsoft Learn — Dependency injection overview: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/overview
- dotnet/runtime — ServiceCollectionServiceExtensions.cs: https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/Microsoft.Extensions.DependencyInjection.Abstractions/src/ServiceCollectionServiceExtensions.cs
- Microsoft Learn — MethodBase.Invoke: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodbase.invoke
- Microsoft Learn — TargetInvocationException Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.targetinvocationexception
- Microsoft Learn — Reflection invoke exceptions (.NET 7 breaking change): https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/7.0/reflection-invoke-exceptions
- Microsoft Learn — MethodInfo.CreateDelegate: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodinfo.createdelegate
- Microsoft Learn — PropertyInfo.GetMethod: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.propertyinfo.getmethod
- C# language specification — Delegates: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/delegates
- Microsoft Learn — MethodInvoker Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodinvoker
- Microsoft Learn — ConstructorInvoker Class: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.constructorinvoker
- Microsoft Learn — Expression<TDelegate>.Compile: https://learn.microsoft.com/en-us/dotnet/api/system.linq.expressions.expression-1.compile
- Microsoft Learn — Trimming options: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trimming-options
- Microsoft Learn — Trim self-contained deployments: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trim-self-contained
- Microsoft Learn — Native AOT deployment: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/
- Microsoft Learn — Fixing trim warnings: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/fixing-warnings
- Microsoft Learn — IL3050: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/warnings/il3050
- Microsoft Learn — UnsafeAccessorAttribute Class: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.unsafeaccessorattribute
- C# language specification — Classes (async functions): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
