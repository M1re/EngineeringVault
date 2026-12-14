---
publish: true
title: Source Generators
created: 2026-12-10
modified: 2026-12-14T11:15:01.902Z
published: 2026-12-14T11:15:01.902Z
tags:
  - source-generators
  - roslyn
  - native-aot
  - performance
summary: "Source generator — плагин Roslyn, который при build добавляет C#-код вместо runtime reflection: partial members, [LoggerMessage], [GeneratedRegex], JsonSerializerContext и свой IIncrementalGenerator с кэшируемым pipeline."
status: done
order: 24
prereqs:
  - "[[Classes and Structs]]"
  - "[[Reflection]]"
---

> [!summary]
> Source generator — плагин компилятора C#: во время build он читает код проекта и добавляет в компиляцию новые `.cs` файлы. Работу, которую раньше делал reflection в runtime, он делает при сборке, и в runtime остаётся обычный код.
> На этом построены `[LoggerMessage]`, `[GeneratedRegex]` и `JsonSerializerContext`: меньше работы при старте и совместимость с Native AOT.

## What a Source Generator Is

Чем source generator отличается от reflection, и почему `System.Text.Json`, логирование и `Regex` в .NET получили свои генераторы?

Сначала два термина. Roslyn — компилятор C#. `Compilation` — всё, что компилятор знает о проекте: синтаксические деревья и семантическая модель (типы, атрибуты, символы).

Source generator — плагин Roslyn. Во время build он читает `Compilation` и добавляет в неё новый исходный код. Править или удалять ваш код он не может, только добавлять. Исключение — interceptors (preview в C# 12, стабильны с .NET 9.0.2xx SDK): через них генератор подменяет конкретные вызовы, так работает configuration binding generator.

Генератор работает не только в `dotnet build`, но и в IDE: компиляция меняется на каждое нажатие клавиши, и генератор перезапускается вместе с ней.

```mermaid
flowchart LR
    A["OrderLog.cs (ваш код)"] --> B["Roslyn: parse + semantic model"]
    B --> C["Compilation"]
    C --> D["Source generator"]
    D -->|"добавляет OrderLog.g.cs"| E["Compilation + новые файлы"]
    E --> F["IL в сборке"]
```

Результат — обычный код в сборке. В runtime нет reflection и разбора metadata, и trimmer видит весь код. `System.Text.Json` по умолчанию использует reflection, и под Native AOT это может сломаться; генератор убирает эту зависимость. Цена — генератор видит только типы, известные при компиляции ([[Reflection]]).

| | Reflection | Source generator |
|---|---|---|
| Когда работает | в runtime, при каждом запуске | при build и в IDE |
| Что видит | любые типы, даже загруженные в runtime | только типы, известные при компиляции |
| Native AOT | может сломаться | обычный код |
| Цена | время старта и аллокации в runtime | время build, больше кода в сборке |

## Partial Members

Почему `[LoggerMessage]` метод без тела компилируется, а `public partial void Save();` без реализации — нет?

Генератор не может вписать тело в ваш метод: он только добавляет файлы. Поэтому вы объявляете `partial` член, а генератор пишет реализацию во второй части того же `partial` типа. Правила самих partial типов — в [[Classes and Structs]].

Классический partial method можно оставить без реализации, только если у него нет модификатора доступа (даже `private`), он возвращает `void`, не имеет `out` параметров и модификаторов `virtual`, `override`, `sealed`, `new`, `extern`. Тогда компилятор может удалить объявление.

C# 9 разрешил partial method с модификатором доступа и возвращаемым значением, но такой метод обязан иметь реализацию. Без неё — ошибка CS8795: «Partial member must have an implementation part because it has accessibility modifiers». Генераторам нужен именно этот вид: тело обязано прийти от генератора, и если оно не пришло, build падает.

| Версия | Что можно объявить `partial` |
|---|---|
| C# 9 (.NET 5) | методы с модификатором доступа, возвращаемым значением, `out` параметрами |
| C# 13 | properties и indexers |
| C# 14 (.NET 10) | instance constructors и events |

Реализующая часть partial property не может быть auto-property (CS9250), но может использовать `field` из C# 14.

## Built-in Generators

Какие генераторы из BCL вы используете, и зачем `[LoggerMessage]`, если есть `logger.LogInformation`?

`LogInformation` принимает `params object?[]`. Каждый вызов упаковывает value types в `object`, а каждая запись разбирает шаблон сообщения. `[LoggerMessage]` (.NET 6+) генерирует метод с типизированными параметрами: без boxing и временных аллокаций, а шаблон разбирается один раз при компиляции.

Объявление в `OrdersApi`: метод без тела, класс и метод `partial`.

```csharp
public static partial class OrderLog
{
    [LoggerMessage(Level = LogLevel.Warning, Message = "Order {OrderId} rejected: {Reason}")]
    public static partial void OrderRejected(ILogger logger, Guid orderId, string reason);
    // тела нет: его пишет source generator во второй части partial класса
}
```

Правила `[LoggerMessage]`: и класс, и метод `partial`, метод возвращает `void`, а static метод получает `ILogger` параметром. `EventId` можно не указывать, пример Learn для CA1848 его опускает. `{OrderId}` совпадает с параметром `orderId` без учёта регистра. Метод без `partial` даёт SYSLIB1010.

`[GeneratedRegex]` (.NET 7+) ставят на `partial` метод, который возвращает `Regex`, а с .NET 9 — и на partial property.

```csharp
public static partial class OrderNumberPattern
{
    [GeneratedRegex(@"^ORD-\d{4}-\d{6}$")] // ORD-2026-000123
    public static partial Regex OrderNumberRegex();
}
```

Regex разбирается и компилируется при build, а не при старте, и работает под Native AOT. Сгенерированный код можно читать и отлаживать. Член сам кэширует один экземпляр `Regex`. Цена — больше кода в сборке.

Наследник `JsonSerializerContext` для `OrderDto`:

```csharp
[JsonSerializable(typeof(OrderDto))]
internal partial class OrdersJsonContext : JsonSerializerContext { } // без partial — SYSLIB1032
```

Контекст и все его внешние типы обязаны быть `partial`, иначе SYSLIB1032. Детали — в [[JSON Serialization]]. С .NET 8 есть и configuration binding generator, его включает `EnableConfigurationBindingGenerator`.

## Viewing Generated Code

Логгер пишет не тот текст. Где посмотреть, что сгенерировал генератор?

В Visual Studio — Go To Definition на partial объявлении или Solution Explorer → Dependencies → Analyzers → генератор → файл `.g.cs`. По умолчанию вывод генератора живёт только в памяти.

Чтобы получить файлы на диске, например для diff в code review:

```xml
<PropertyGroup>
  <EmitCompilerGeneratedFiles>true</EmitCompilerGeneratedFiles>
</PropertyGroup>
```

Файлы лягут в `obj/<configuration>/<targetframework>/generated`, другой путь задаёт `CompilerGeneratedFilesOutputPath`.

Генератор, который бросил исключение, даёт предупреждение build CS8784 или CS8785, а не исключение в runtime. Его файлов в компиляции нет, и дальше идут ошибки компиляции.

## Writing an Incremental Generator

Нужен быстрый `ToStringFast()` для `OrderStatus` вместо `Enum.ToString()` в горячем пути. Как написать свой генератор, и почему не `ISourceGenerator`?

`ISourceGenerator` — первая версия API, она deprecated в пользу `IIncrementalGenerator`. В Microsoft.CodeAnalysis 4.13+ его `Initialize` и `Execute` помечены `Obsolete`. `IIncrementalGenerator` доступен с Roslyn 4.0 (VS 2022 / .NET 6 SDK).

Генератор — отдельный проект под `netstandard2.0`: так его описывает Roslyn, и это совет Learn для анализаторов. State на экземпляре генератора не хранят: его временем жизни управляет компилятор.

Проект генератора и ссылка на него из `OrdersApi`:

```xml
<!-- OrdersApi.Generators.csproj -->
<PropertyGroup>
  <TargetFramework>netstandard2.0</TargetFramework>
  <LangVersion>latest</LangVersion> <!-- record в netstandard2.0: ещё нужен свой IsExternalInit -->
</PropertyGroup>
<ItemGroup>
  <!-- версия — в Directory.Packages.props, не новее компилятора у команды (CS8032) -->
  <PackageReference Include="Microsoft.CodeAnalysis.CSharp" PrivateAssets="all" />
</ItemGroup>

<!-- OrdersApi.csproj -->
<ItemGroup>
  <ProjectReference Include="..\OrdersApi.Generators\OrdersApi.Generators.csproj"
                    OutputItemType="Analyzer" ReferenceOutputAssembly="false" />
</ItemGroup>
```

Обе metadata у `ProjectReference` задокументированы: `OutputItemType` задаёт тип item, в который попадает выход проекта, а `ReferenceOutputAssembly="false"` собирает проект первым, но не добавляет его сборку в references. Генераторы компилятор получает как analyzers (`-analyzer:`), отсюда `Analyzer`.

> [!warning] Unverified
> На проверенных для этой заметки страницах Microsoft Learn и в Roslyn cookbooks пример с этой парой атрибутов не найден: строка — общепринятая практика, а не цитата из действующей документации.

Pipeline из трёх шагов регистрируют в `Initialize`:

1. `RegisterPostInitializationOutput` добавляет marker attribute `[FastToString]`. Входов у шага нет, и его код попадает в компиляцию раньше всех остальных шагов.
2. `SyntaxProvider.ForAttributeWithMetadataName` находит enum с атрибутом. Имя атрибута — полное metadata name с суффиксом `Attribute`. Шаг превращает enum в маленькую модель: namespace, имя, члены.
3. `RegisterSourceOutput` получает модели и пишет файлы. Здесь — [[Extension Methods|extension method]] `ToStringFast()`.

Генератор целиком, комментарии отмечают три шага:

```csharp
[Generator]
public sealed class FastToStringGenerator : IIncrementalGenerator
{
    public void Initialize(IncrementalGeneratorInitializationContext context)
    {
        // Шаг 1: атрибут-маркер; пользовательский код этому шагу не нужен
        context.RegisterPostInitializationOutput(ctx => ctx.AddSource("FastToStringAttribute.g.cs",
            "namespace OrdersApi { [System.AttributeUsage(System.AttributeTargets.Enum)] " +
            "internal sealed class FastToStringAttribute : System.Attribute { } }"));

        // Шаг 2: только enum с [FastToString] → модель из строк
        IncrementalValuesProvider<EnumModel> enums = context.SyntaxProvider.ForAttributeWithMetadataName(
            "OrdersApi.FastToStringAttribute",
            predicate: (node, _) => node is EnumDeclarationSyntax,
            transform: (ctx, _) =>
            {
                var type = (INamedTypeSymbol)ctx.TargetSymbol;
                var members = type.GetMembers().OfType<IFieldSymbol>().Select(f => f.Name).ToImmutableArray();
                return new EnumModel(type.ContainingNamespace.ToDisplayString(), type.Name,
                    new EquatableArray<string>(members));
            });

        // Шаг 3: по каждой модели — файл с extension method
        context.RegisterSourceOutput(enums, (ctx, model) =>
        {
            var arms = string.Concat(model.Members.Select(m => $"{model.Name}.{m} => \"{m}\", "));
            ctx.AddSource($"{model.Namespace}.{model.Name}Extensions.g.cs",
                $"namespace {model.Namespace} {{ public static class {model.Name}Extensions {{ " +
                $"public static string ToStringFast(this {model.Name} value) => " +
                $"value switch {{ {arms}_ => value.ToString() }}; }} }}");
            // для OrderStatus: OrderStatus.Paid => "Paid", OrderStatus.Shipped => "Shipped", ...
        });
    }
}
```

## Incremental Caching

После подключения нашего генератора Visual Studio тормозит на каждое нажатие клавиши. Почему?

Pipeline перезапускается при каждом изменении компиляции, то есть пока вы печатаете. Между шагами Roslyn кэширует результат, и следующий шаг не перезапускается, пока его вход не изменится. Изменились ли они, по умолчанию решает `EqualityComparer<T>`.

Отсюда правило: модель между шагами должна сравниваться по значению, поэтому её объявляют `record` из строк и чисел. `ISymbol` никогда не равен своей копии из прошлого запуска, `SyntaxNode` — обычно тоже. Символ в модели ещё и держит в памяти старые компиляции. Массивы и `ImmutableArray<T>` сравниваются по ссылке.

Модель из шага 2, плохая и правильная:

```csharp
// ❌ BAD: новый символ на каждой правке → Equals всегда false → шаг 3 перезапускается на каждое нажатие
internal sealed record EnumModel(INamedTypeSymbol Symbol);

// ✅ GOOD: строки и обёртка с value equality → после правки в другом файле модель равна старой, шаг 3 пропущен
internal sealed record EnumModel(string Namespace, string Name, EquatableArray<string> Members);
```

`EquatableArray<T>` в Roslyn нет. Cookbook советует обернуть массив в свой тип с value equality, его пример называется `EquatableList<T>`.

Второе правило: цель ищут через `ForAttributeWithMetadataName`, а не через `CreateSyntaxProvider` с ручной проверкой атрибутов. Сначала Roslyn ищет атрибут по короткому имени только в синтаксисе, без семантической модели. Затем дешёвый `predicate` отсеивает лишние узлы. Только оставшиеся узлы проверяются семантически по полному имени.

## Pitfalls & Trade-offs

1. **Генератор не подключился.** Проект генератора подключили обычной `ProjectReference`, или сборка не создаётся: конструктор бросает исключение либо `Microsoft.CodeAnalysis` новее, чем у компилятора или Visual Studio (предупреждение CS8032). Реализации не приходят, а partial метод с модификатором доступа без реализации — это CS8795. Ошибка видна в `OrderLog.cs`, а причина — в `.csproj` или в версии пакета. Первым делом откройте Dependencies → Analyzers: есть ли там генератор.
2. **Дорогой аргумент вычисляется до вызова.** C# считает аргументы раньше, чем выполняется метод. Что бы сгенерированный метод ни делал внутри, сериализацию заказа уже оплатили.
   ```csharp
   // ❌ BAD: Serialize выполняется на каждом заказе, даже когда Debug выключен
   OrderLog.OrderPayload(_logger, JsonSerializer.Serialize(order));
   // ✅ GOOD: дорогой аргумент считаем, только если уровень включён
   if (_logger.IsEnabled(LogLevel.Debug))
       OrderLog.OrderPayload(_logger, JsonSerializer.Serialize(order));
   ```
3. **Генераторы не видят друг друга.** Все генераторы получают одну и ту же входную компиляцию и запускаются в произвольном порядке. Свойство, которое добавил ваш генератор, не увидит другой генератор, который разбирает тот же тип. Член, нужный обоим, объявляют в рукописном коде.
4. **Trade-off: время build против runtime.** Получаете: нет reflection при старте, код совместим с trimming и Native AOT, ошибки приходят при build. Платите: build дольше, IDE тормозит от неинкрементального генератора, сборка больше, видны только типы, известные при компиляции. Генератор исполняет чужой код у вас в build, поэтому берите генераторы только из доверенных источников.
5. **Trade-off: свой генератор против reflection с кэшем.** Получаете: скорость в горячем пути и Native AOT. Платите: отдельный проект под `netstandard2.0`, знание Roslyn API, тесты на сгенерированный текст. Для одного сканирования сборки при старте reflection с кэшированными делегатами дешевле в поддержке ([[Reflection]]).

## In Production

`OrdersApi`, обработчик webhook от платёжного провайдера, тысячи вызовов в секунду. В prod минимальный уровень логов — `Warning`.

```csharp
// ❌ BAD: PaymentWebhookHandler.HandleCapturedAsync
_logger.LogInformation("Payment {PaymentId} for order {OrderId} captured: {Amount}",
    paymentId, orderId, amount); // Guid, Guid, decimal → три boxing + массив object?[] на каждый вызов
```

1. `LogInformation` принимает `params object?[]`. Компилятор создаёт массив прямо в месте вызова и упаковывает в него два `Guid` и `decimal`.
2. Без проверки `IsEnabled` boxing и аллокация `object[]` происходят даже тогда, когда `Information` выключен.
3. Логгер ничего не пишет, но каждый webhook оставляет в куче четыре короткоживущих объекта: массив и три упакованных значения.

Симптом: профилировщик аллокаций показывает `object[]`, `Guid` и `decimal` из обработчика webhook, а в логах за это время ни строки `Information`. Анализатор CA1848 «Use the LoggerMessage delegates» нашёл бы этот вызов, но в .NET 10 и 11 он выключен по умолчанию.

```csharp
// ✅ GOOD: типизированные параметры, без params-массива и boxing
public static partial class PaymentLog
{
    [LoggerMessage(Level = LogLevel.Information, Message = "Payment {PaymentId} for order {OrderId} captured: {Amount}")]
    public static partial void PaymentCaptured(ILogger logger, Guid paymentId, Guid orderId, decimal amount);
}
// PaymentWebhookHandler.HandleCapturedAsync:
PaymentLog.PaymentCaptured(_logger, paymentId, orderId, amount);
```

Сгенерированный код опирается на `ILogger` и `LoggerMessage.Define` и, по словам Learn, убирает boxing, временные аллокации и копирование «to the maximum extent possible». Чтобы следующий такой вызов был виден при build, а не в профиле аллокаций, включите правило в `.editorconfig`: `dotnet_diagnostic.CA1848.severity = warning`.

## Questions

> [!qard]- Что такое source generator и чем он отличается от reflection?
> Плагин компилятора, который при build добавляет C#-код в компиляцию; ваши файлы он не правит.
> Reflection разбирает metadata в runtime на каждом запуске, а генератор делает эту работу один раз при сборке, и в сборке остаётся обычный IL, понятный trimmer и Native AOT.
> Цена: дольше build, больше кода в сборке, и генератор не знает о типах, которые появятся только в runtime, например о плагинах.

> [!qard]- Почему генераторы требуют `partial`, и что поменялось в partial members в C# 9, 13 и 14?
> Генератор умеет только добавлять файлы, поэтому реализация члена может прийти лишь во второй части того же `partial` типа.
> C# 9 разрешил partial methods с модификатором доступа и возвращаемым значением, и для них реализация обязательна (CS8795) — это гарантия, что тело даст генератор. C# 13 добавил partial properties и indexers (отсюда `[GeneratedRegex]` на property в .NET 9), C# 14 — constructors и events.
> Классический `void` partial method без модификатора по-прежнему можно не реализовывать.

> [!qard]- Зачем `[LoggerMessage]`, если есть `logger.LogInformation`?
> `LogInformation` берёт `params object?[]`: массив и boxing value types на каждый вызов, даже при выключенном уровне, плюс разбор шаблона на каждую запись.
> Сгенерированный метод принимает типизированные параметры, шаблон разобран при компиляции.
> Цена небольшая: отдельный `partial` класс с методами на каждое сообщение. В горячем пути это окупается, CA1848 стоит включить.

> [!qard]- `ISourceGenerator` или `IIncrementalGenerator`, и что делает генератор быстрым в IDE?
> Только `IIncrementalGenerator`: `ISourceGenerator` deprecated, его методы помечены `Obsolete` в новых версиях Microsoft.CodeAnalysis.
> Скорость даёт кэш pipeline: шаг повторяется, лишь когда его вход перестал быть `Equals` прошлому. Значит, модель — `record` из строк и value-equatable коллекций, без `ISymbol` и `SyntaxNode`, а цель ищется через `ForAttributeWithMetadataName`.
> Одна ссылка на символ в модели — и генератор пишет файлы на каждое нажатие клавиши.

> [!qard]- Может ли source generator изменить ваш существующий код, и как посмотреть, что он сгенерировал?
> Править ваши файлы он не может. Подменять отдельные вызовы умеют interceptors (preview в C# 12, стабильны с .NET 9.0.2xx SDK) — на них построен configuration binding generator.
> Посмотреть вывод: Go To Definition на partial члене или Dependencies → Analyzers в Visual Studio. Для CI — `EmitCompilerGeneratedFiles=true`, файлы окажутся в `obj/.../generated`.
> Упавший генератор — это предупреждение CS8785 при build и каскад ошибок про отсутствующие члены, а не исключение в runtime.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком.
- [[Classes and Structs]] — правила `partial` типов и почему `partial` не для разрезания god class.
- [[Reflection]] — runtime-сторона: trimming, IL2026/IL3050, кэшированные делегаты, UnsafeAccessor.
- [[CLR and JIT]] — Native AOT и trimming подробно.
- [[JSON Serialization]] — `JsonSerializerContext` и режимы source generation.
- [[Logging]], [[Structured Logging]] — само логирование.
- [[Extension Methods]] — то, что пишет генератор `ToStringFast()`.

## References

- dotnet/roslyn — Interceptors (feature doc): https://github.com/dotnet/roslyn/blob/main/docs/features/interceptors.md
- dotnet/roslyn — SyntaxValueProvider.ForAttributeWithMetadataName (source): https://source.dot.net/Microsoft.CodeAnalysis/SourceGeneration/Nodes/SyntaxValueProvider\_ForAttributeWithMetadataName.cs.html
- Roslyn — Source Generators Cookbook: https://github.com/dotnet/roslyn/blob/main/docs/features/source-generators.cookbook.md
- Roslyn — Incremental Generators: https://github.com/dotnet/roslyn/blob/main/docs/features/incremental-generators.md
- Roslyn — Incremental Generators Cookbook: https://github.com/dotnet/roslyn/blob/main/docs/features/incremental-generators.cookbook.md
- Roslyn source — `ForAttributeWithMetadataName`: https://source.dot.net/Microsoft.CodeAnalysis/SourceGeneration/Nodes/SyntaxValueProvider\_ForAttributeWithMetadataName.cs.html
- .NET Blog (2020) — Introducing C# Source Generators: https://devblogs.microsoft.com/dotnet/introducing-c-source-generators/
- Microsoft Learn — The .NET Compiler Platform SDK: https://learn.microsoft.com/en-us/dotnet/csharp/roslyn-sdk/
- Microsoft Learn — IIncrementalGenerator: https://learn.microsoft.com/en-us/dotnet/api/microsoft.codeanalysis.iincrementalgenerator
- Microsoft Learn — ISourceGenerator: https://learn.microsoft.com/en-us/dotnet/api/microsoft.codeanalysis.isourcegenerator
- Microsoft Learn — Source generator and analyzer errors (CS8032, CS8785, CS8850): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/source-generator-errors
- Microsoft Learn — partial member: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/partial-member
- Microsoft Learn — Partial declaration errors (CS8795, CS9250): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/partial-declarations
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — What's new in C# 14: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14
- Microsoft Learn — High-performance logging: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/high-performance-logging
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logger-message-generator
- Microsoft Learn — LoggerExtensions.LogInformation: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.logging.loggerextensions.loginformation
- Microsoft Learn — CA1848: Use the LoggerMessage delegates: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1848
- Microsoft Learn — Source generator diagnostics overview: https://learn.microsoft.com/en-us/dotnet/fundamentals/syslib-diagnostics/source-generator-overview
- Microsoft Learn — SYSLIB1010: https://learn.microsoft.com/en-us/dotnet/fundamentals/syslib-diagnostics/syslib1010
- Microsoft Learn — SYSLIB1032: https://learn.microsoft.com/en-us/dotnet/fundamentals/syslib-diagnostics/syslib1032
- Microsoft Learn — Regular expression source generators: https://learn.microsoft.com/en-us/dotnet/standard/base-types/regular-expression-source-generators
- Microsoft Learn — System.Text.Json source generation: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation
- Microsoft Learn — Configuration binding source generator: https://learn.microsoft.com/en-us/dotnet/core/extensions/configuration-generator
- Microsoft Learn — MSBuild properties (EmitCompilerGeneratedFiles): https://learn.microsoft.com/en-us/dotnet/core/project-sdk/msbuild-props
- Microsoft Learn — Common MSBuild project items (ProjectReference): https://learn.microsoft.com/en-us/visualstudio/msbuild/common-msbuild-project-items
