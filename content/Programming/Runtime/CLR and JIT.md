---
publish: true
title: CLR and JIT
created: 2026-07-09
modified: 2026-12-08T14:13:58.370Z
published: 2026-12-08T14:13:58.370Z
tags:
  - clr
  - jit
  - native-aot
  - trimming
summary: Что происходит до Main (host, runtimeconfig.json, roll-forward), как JIT встраивает и девиртуализирует вызовы, какие настройки tiering трогают в проде, почему ReadyToRun-код медленнее и как подготовить код к trimming и Native AOT.
status: done
order: 9
prereqs:
  - "[[CLR Execution]]"
---

> [!summary]
> До `Main` native host выбирает версию runtime по `runtimeconfig.json`, а после старта JIT решает, какие вызовы встроить и как компилировать каждый метод. Это объясняет падение пода до первой строки кода, пользу `sealed`, цену `AggressiveOptimization` и сервис, который работает на JIT и ломается после Native AOT.

Основы (IL, первый вызов через stub, Tier 0 / Tier 1, ReadyToRun и Native AOT, `PublishReadyToRun` / `PublishAot`) — в хабе [[CLR Execution]]. Здесь то, что спрашивают дальше.

## Host and Startup

Что запускается раньше вашего `Main`, и почему контейнер падает с «You must install or update .NET» ещё до первой строки кода?

Ваш `.dll` сам не запускается. Его запускает `host` — native-программа, которая находит runtime и стартует его.

- `dotnet` — общий host, его ещё называют muxer: `dotnet OrdersApi.dll`.
- `apphost` — исполняемый файл самого приложения: `OrdersApi.exe` на Windows, `OrdersApi` на Linux. SDK создаёт его по умолчанию (`UseAppHost=true`), и документация советует запускать через него.

Что происходит до `Main`:

1. `dotnet` или apphost находит библиотеку `hostfxr` и передаёт ей управление.
2. `hostfxr` читает `OrdersApi.runtimeconfig.json`: какой shared framework и какая минимальная версия нужны приложению.
3. `hostfxr` выбирает установленную версию framework по правилу roll-forward. Подходящей нет — приложение не запускается, первая строка ошибки: «You must install or update .NET to run this application.»
4. `hostfxr` загружает `hostpolicy`. Тот читает `.deps.json` и строит список путей к сборкам (TPA), см. [[Assemblies|Assemblies and Loading]].
5. `hostpolicy` загружает и инициализирует CLR (`coreclr`) и запускает приложение. Только теперь JIT компилирует `Main`.

SDK генерирует `runtimeconfig.json` при build. Пример из документации, сокращённый:

```json
{
  "runtimeOptions": {
    "tfm": "net8.0",
    "framework": { "name": "Microsoft.NETCore.App", "version": "8.0.0" }
  }
}
```

`"version": "8.0.0"` — минимальная версия, а не точная. ASP.NET Core-приложению нужен ещё framework `Microsoft.AspNetCore.App`: ASP.NET Core Runtime состоит из него и `Microsoft.NETCore.App`.

| | Framework-dependent | Self-contained (и Native AOT) |
|---|---|---|
| Что в поставке | код приложения и зависимости | то же плюс сам .NET runtime |
| Что нужно на машине | установленный подходящий runtime | ничего |
| Размер | маленький | больше |
| Патчи runtime | берёт последний security patch на машине | только новым релизом приложения |

`Roll-forward` — правило, по которому host выбирает версию, если запрошенной точно нет. По умолчанию это `Minor`:

- Есть запрошенная major.minor — host берёт её последний установленный patch.
- Её нет — host берёт следующий minor и его последний patch. Пример из документации: приложение просит `8.0.0`, установлены `8.2.0`, `8.2.3`, `8.4.5`, `9.0.0`, `9.0.6`, `9.7.8` — выбран `8.2.3`.
- Более низкую версию host не берёт никогда. Другой major по умолчанию тоже не берёт: будет ошибка.

Другие значения: `LatestPatch` (не меняет minor), `LatestMinor`, `Major` (следующий major, если нужного нет), `LatestMajor` (самый новый major, даже если нужный есть), `Disable` (только точная версия, документация советует его лишь для тестов).

Где задать: `<RollForward>` в csproj (SDK копирует его в `rollForward` в runtimeconfig.json), переменная `DOTNET_ROLL_FORWARD` (переопределяет файл), параметр `--roll-forward` (переопределяет всё).

## Inlining and Devirtualization

Почему `sealed` на классе может ускорить код, хотя в логике ничего не поменялось?

`Inlining` — JIT подставляет тело маленького метода в вызывающий код вместо инструкции `call`. Выигрыш двойной: нет цены вызова, и оптимизации вызывающего метода видят тело. Например, escape analysis считает объект, переданный в не встроенный метод, «убегающим», и такой объект не попадёт на стек, см. [[Stack vs Heap]].

```csharp
public record OrderLine(decimal Price, int Quantity) { public decimal Total => Price * Quantity; }

public static class PricingEngine
{
    public static decimal Sum(List<OrderLine> lines)
    {
        decimal sum = 0;
        foreach (var line in lines) sum += line.Total;
        return sum; // если JIT встроил get_Total, цикл делает то же, что sum += line.Price * line.Quantity
    }
}
```

Что мешает inlining:

- Virtual или interface-вызов, который JIT не смог девиртуализировать: он остаётся вызовом и блокирует inlining и stack allocation.
- Большое тело: JIT не рассматривает методы больше определённого размера. В .NET 10 для горячих вызовов с профилем этот порог выше.
- Обработка исключений. До .NET 10 методы с `try/catch` или `try/finally` не встраивались. В .NET 10 методы с `try/finally` встраиваться могут, а `try/catch` всё ещё проблема.

`MethodImplOptions.AggressiveInlining` — просьба «встроить, если возможно», а не гарантия; лишнее использование может замедлить код, поэтому меряйте. `MethodImplOptions.NoInlining` запрещает inlining.

`Devirtualization` — JIT заменяет virtual-вызов прямым, когда точно знает тип объекта, и прямой вызов можно ещё и встроить. JIT знает тип, когда класс `sealed` или когда видно, где объект создан. Про не-sealed класс JIT не может предположить, что наследников нет.

```csharp
public abstract class DiscountPolicy { public abstract decimal Apply(decimal total); }
// было: public class PercentDiscount : DiscountPolicy
public sealed class PercentDiscount(decimal percent) : DiscountPolicy
{
    public override decimal Apply(decimal total) => total * (1 - percent / 100m);
}

public static class Checkout
{
    // стало sealed: наследников нет → прямой вызов, его можно встроить
    public static decimal Pay(PercentDiscount discount, decimal total) => discount.Apply(total);
}
```

`sealed` ещё удешевляет проверки типа: `is` и cast сравнивают только сам тип, без иерархии, а запись в массив не требует проверки ковариантности. С .NET 8 `is T[]` для sealed `T` JIT проверяет без вызова helper-функции. Кандидатов находит analyzer CA1852 «Seal internal types» (с .NET 7): `internal`-типы без наследников, не помеченные `sealed`. По умолчанию он выключен.

Если тип статически неизвестен (вызов через `DiscountPolicy`), Dynamic PGO (profile-guided optimization: Tier 0 код считает, какие типы реально приходят, и Tier 1 компилируется по этому профилю) даёт guarded devirtualization (GDV). JIT вставляет проверку на самый частый тип, внутри неё прямой встроенный вызов, а для остальных типов оставляет обычный virtual-вызов.

## Tiering Settings

Какие настройки JIT меняют в проде, и что будет, если просто выключить tiered compilation?

Одна и та же настройка задаётся в трёх местах. MSBuild property важнее `runtimeconfig.json`, а начиная с .NET 9 переменная окружения важнее обоих.

```xml
<!-- 1. MSBuild property в OrdersApi.csproj -->
<TieredCompilation>false</TieredCompilation>
<!-- 2. runtimeconfig.json, configProperties: "System.Runtime.TieredCompilation": false -->
<!-- 3. переменная окружения: DOTNET_TieredCompilation=0 -->
```

| Настройка (MSBuild) | По умолчанию | Если выключить |
|---|---|---|
| `TieredCompilation` | вкл. с .NET Core 3.0 | каждый метод компилируется одним способом, с упором на steady-state, а не на старт |
| `TieredCompilationQuickJit` | вкл. с .NET Core 3.0 | в tiering участвует только ReadyToRun (R2R) код; метод без R2R компилируется так, будто tiering выключен |
| `TieredCompilationQuickJitForLoops` | вкл. с .NET 7, вместе с OSR (On-Stack Replacement, см. ниже), на x64 и Arm64 | методы с циклами не проходят Tier 0, как до .NET 7 |
| `TieredPGO` | вкл. с .NET 8 | Tier 0 не инструментируется, Tier 1 строится без профиля |

- Зачем нужен OSR: до .NET 7 tiering не применялся к методам с циклами. Долгий цикл мог застрять в медленном Tier 0 коде, а счётчик вызовов его не поймает: метод вызван один раз.
- Как работает OSR: метод с циклом стартует в Tier 0, а runtime переключает его на оптимизированный код в patchpoint — чаще всего это переход к следующей итерации цикла.
- Где OSR заметен: ночной `ReconciliationJob`, где проход по миллиону заказов — один цикл в одном методе.

`[MethodImpl(MethodImplOptions.AggressiveOptimization)]` — метод сразу компилируется оптимизированным и пропускает первый tier. Документация называет атрибут rarely appropriate. Метод теряет Dynamic PGO и оптимизации на основе уже инициализированных классов (чей static-конструктор уже выполнился). Атрибут может и увеличить расход памяти, поэтому любую настройку tiering меняют только после замера.

## ReadyToRun Compilation

Почему код из ReadyToRun медленнее того, что JIT создаёт сам, и что с этим делает composite?

`PublishReadyToRun` с .NET 6 запускает компилятор `crossgen2`. `Version bubble` — набор сборок, которые обновляют только вместе. Внутри bubble inlining разрешён, через границу — нет. По умолчанию bubble в R2R — одна сборка.

Почему так: если встроить в ваш R2R-код метод из framework, патч runtime поменяет этот метод, а встроенная копия останется старой. Поэтому вызовы в framework остаются вызовами. Исключение — методы с `NonVersionableAttribute`: владелец библиотеки отказался менять их тело.

Ещё одна дыра: generic-типы из другой сборки над вашими struct, например `List<OrderId>`, где `List<T>` лежит в framework, а `OrderId` — `struct` в вашей сборке. Для reference types runtime использует один общий код на все инстанциации, а для каждого value type нужен свой. Документация называет их среди причин, по которым JIT работает и при R2R. Итог: R2R-код оптимизирован хуже JIT-кода, и tiered compilation заменяет часто вызываемые R2R-методы на JIT-код, который видит загруженные зависимости и реальный CPU.

`Composite` R2R (`PublishReadyToRunComposite`) компилирует набор сборок вместе: больше оптимизаций и больше заранее скомпилированных методов. Это даёт inlining через границы сборок и код для generic-инстанциаций. Цена: компиляция и приложение заметно больше, только self-contained (иначе свойство игнорируется), а сборки поставляются только вместе. С .NET 7 composite включён по умолчанию для self-contained single-file publish с R2R.

## Trimming and AOT Compatibility

Как узнать до деплоя, что сервис или библиотека сломается после trimming или Native AOT?

`Trimming` (`PublishTrimmed`) удаляет из publish код, которым никто не пользуется. Инструмент — ILLink; под Native AOT trimming обязателен. Trimmer делает статический анализ от `Main` по вызовам и не видит тип, имя которого приходит строкой в runtime.

Где анализ не справляется, trimmer выдаёт warning. Warning означает возможную смену поведения или crash после trimming. Документация: приложение с trimming не должно выдавать trim warnings, а если они есть, его нужно тщательно протестировать. Главные коды:

- IL2026 — вызван член с `[RequiresUnreferencedCode]`; после trimming функциональность может сломаться.
- IL3050 — вызван член с `[RequiresDynamicCode]`; под Native AOT вызов может бросить исключение: генерировать native-код в runtime нельзя.
- IL2057 — в `Type.GetType(string)` передана не константа. Если тип больше нигде не используется, trimmer может его удалить.
- IL2067 — `Type`-параметр без аннотации передан туда, где она требуется, например в `Activator.CreateInstance(Type)`.

Атрибуты, которыми вы отвечаете анализатору:

- `[RequiresUnreferencedCode("...")]` на методе передаёт warning его вызывающим.
- `[RequiresDynamicCode("...")]` — то же для кода, которому нужна генерация кода в runtime.
- `[DynamicallyAccessedMembers(...)]` на `Type`-параметре, поле или возвращаемом значении говорит trimmer, какие члены переданных типов сохранить. Trimmer проверяет этот контракт у вызывающих.

```csharp
using System.Diagnostics.CodeAnalysis;
public static class GatewayFactory
{
    // ❌ BAD: Create(Type gatewayType) без атрибута → IL2067: trimmer не знает, конструктор какого типа сохранить
    // ✅ GOOD: trimmer сохранит конструктор у каждого типа, который сюда передают
    public static IPaymentGateway Create(
        [DynamicallyAccessedMembers(DynamicallyAccessedMemberTypes.PublicParameterlessConstructor)] Type gatewayType) =>
        (IPaymentGateway)Activator.CreateInstance(gatewayType)!;
}
```

Порядок исправлений из документации: убрать reflection, потом `DynamicallyAccessedMembers`, потом `RequiresUnreferencedCode`; подавлять warning — последний вариант.

Библиотека: `<IsAotCompatible>true</IsAotCompatible>` включает `IsTrimmable`, trim-, AOT- и single-file-analyzer; для AOT-анализа нужен минимум `net8.0`. Приложение: `PublishAot` уже включает анализ при build.

## Pitfalls & Trade-offs

1. **`AggressiveOptimization` «для скорости».** Разработчик не хочет, чтобы горячий `PricingEngine.ApplyDiscount` тратил время в Tier 0. Метод компилируется один раз, без инструментации, и Dynamic PGO не узнаёт, какой `DiscountPolicy` встречается чаще. Выигрыш: нет фазы Tier 0 для одного метода. Цена: нет Dynamic PGO и оптимизаций на основе инициализированных классов, возможен рост памяти. Решение: убрать атрибут и мерить в BenchmarkDotNet.

   ```csharp
   [MethodImpl(MethodImplOptions.AggressiveOptimization)] // ❌ без tiering: нет Tier 0 и нет Dynamic PGO для этого метода
   public static decimal ApplyDiscount(Order order, DiscountPolicy policy) => policy.Apply(order.Total);
   ```

2. **Выключить tiered compilation, чтобы ускорить первые запросы.** Без tiering каждый метод компилируется одним способом, с упором на steady-state, а не на старт. Dynamic PGO построен на инструментации Tier 0, поэтому steady-state после такого изменения тоже надо перемерить. Выигрыш: нет медленного Tier 0 кода. Цена: старт. Лучше: ReadyToRun и прогрев до readiness probe, см. [[CLR Execution]].

   ```dockerfile
   # ❌ «чтобы первые запросы не шли через медленный Tier 0»; с .NET 9 env var перекрывает csproj и runtimeconfig.json
   ENV DOTNET_TieredCompilation=0
   ```

3. **Образ с другим major runtime.** Общий Dockerfile перевели на базовый образ `aspnet:9.0`, а `OrdersApi` всё ещё собран под `net8.0`. Host печатает «You must install or update .NET to run this application.», а в списке найденных frameworks только 9.0.x. По умолчанию нужен тот же major. Kubernetes перезапускает упавший контейнер с растущей задержкой (10s, 20s, 40s… до 5 минут), под висит в `CrashLoopBackOff`. `RollForward=LatestMajor` «чинит» запуск на runtime 9, где приложение не тестировали, и поведение может измениться. Выигрыш: под стартует. Цена: непроверенный runtime в проде. Решение: тег образа совпадает с TFM приложения (тег содержит TFM) или self-contained publish.

## In Production

`OrdersApi` переводят на Native AOT ради быстрого старта подов. Платёжный провайдер выбирается по имени типа из конфигурации, а `StripeGateway` больше нигде в коде не упоминается.

1. Локально и в unit-тестах приложение работает на обычном CLR с JIT, и всё проходит.
2. `dotnet publish` печатает IL2057. CI не считает warnings ошибками, их никто не читает.
3. Trimmer не находит статических ссылок на `StripeGateway` и может удалить тип.
4. Если типа нет, `Type.GetType` возвращает `null` (он не бросает исключение), и код ниже бросает `InvalidOperationException` ещё при старте. Процесс завершается до `app.Run()`, под уходит в `CrashLoopBackOff`, а тот же коммит на JIT работает.

```csharp
// ❌ BAD: тип по строке из конфигурации — trimmer его не видит (IL2057)
string typeName = builder.Configuration["Payments:GatewayType"]!; // "OrdersApi.Payments.StripeGateway"
Type gatewayType = Type.GetType(typeName)
    ?? throw new InvalidOperationException($"Payment gateway type '{typeName}' not found");
builder.Services.AddSingleton((IPaymentGateway)Activator.CreateInstance(gatewayType)!);
```

```csharp
// ✅ GOOD: типы видны при компиляции: trimmer их сохранит
IPaymentGateway gateway = builder.Configuration["Payments:Gateway"] switch
{
    "Stripe" => new StripeGateway(),
    "Adyen" => new AdyenGateway(),
    var name => throw new InvalidOperationException($"Unknown payment gateway '{name}'")
};
builder.Services.AddSingleton(gateway);
```

Вторая часть исправления — CI. Trim warnings подчиняются обычным свойствам MSBuild: `TreatWarningsAsErrors` или `WarningsAsErrors` со списком IL-кодов. Один рекомендованный способ документация не называет; важно, чтобы IL2057 ронял сборку.

## Questions

> [!qard]- Что происходит до вызова `Main`: что делают `dotnet`, apphost и `runtimeconfig.json`?
> `dotnet` или apphost находит `hostfxr`. `hostfxr` читает `runtimeconfig.json` и выбирает версию framework по roll-forward (по умолчанию `Minor`: последний patch запрошенной major.minor, а если её нет — следующий minor; чужой major не берётся, и приложение не запускается). Затем `hostpolicy` читает `.deps.json` и загружает `coreclr`, и только потом JIT компилирует `Main`.
> Framework-dependent маленький и получает security patches с машины, но требует runtime в образе. Self-contained ничего не требует, зато runtime обновляется только новым релизом.

> [!qard]- Что такое inlining, и почему `sealed` может ускорить код?
> Inlining — JIT подставляет тело маленького метода вместо вызова: пропадает цена вызова, а оптимизации вызывающего кода, например escape analysis, видят тело. Virtual-вызов не встроить, пока JIT не знает точный тип; у `sealed` класса наследников нет, поэтому вызов прямой и встраиваемый, а проверки типа дешевле.
> Если тип неизвестен, Dynamic PGO даёт GDV: проверка на частый тип, внутри прямой вызов, иначе обычный virtual. Мешают ещё большой размер и `try/catch` (с .NET 10 `try/finally` уже не мешает).

> [!qard]- Какие настройки tiered compilation вы бы трогали, и почему не стоит ставить `AggressiveOptimization` везде?
> Обычно никакие: по умолчанию включены tiering, quick JIT, quick JIT для циклов с OSR и Dynamic PGO, и менять их стоит только после замера. Настройка задаётся MSBuild property, ключом в `runtimeconfig.json` или переменной `DOTNET_*`; MSBuild важнее файла, а с .NET 9 переменная окружения важнее обоих.
> `AggressiveOptimization` пропускает Tier 0, и метод теряет Dynamic PGO и оптимизации на основе инициализированных классов. Документация называет атрибут rarely appropriate.

> [!qard]- Почему ReadyToRun-код медленнее кода от JIT?
> R2R-код не встраивает методы из других сборок: version bubble по умолчанию — одна сборка, а framework может обновиться патчем отдельно (исключение — `NonVersionableAttribute`). Generic из framework над вашими struct (`List<OrderId>`) часто остаётся JIT-у, а горячие R2R-методы tiered compilation заменяет JIT-кодом, который видит реальный CPU.
> Composite R2R компилирует сборки вместе и даёт больше оптимизаций. Цена: долгий build, большой размер, только self-contained и поставка всех сборок вместе.

> [!qard]- Как подготовить сервис или библиотеку к trimming и Native AOT?
> Читать trim и AOT warnings (IL2026, IL3050, IL2057, IL2067) как будущие runtime-ошибки: цель — ноль warnings, а если они есть, тщательно тестировать trimmed-сборку. Сначала убрать reflection (регистрация при компиляции, source generators из [[CLR Execution]]), потом `DynamicallyAccessedMembers`, потом `RequiresUnreferencedCode` / `RequiresDynamicCode`.
> Библиотеке — `IsAotCompatible`: он включает analyzers и `IsTrimmable`. В CI — `TreatWarningsAsErrors` или `WarningsAsErrors` с IL-кодами.

## Related

- [[CLR Execution]] — хаб: IL, первый вызов, Tier 0 / Tier 1, ReadyToRun и Native AOT.
- [[Stack vs Heap]] — escape analysis и кадры стека, которые зависят от inlining.
- [[Assemblies|Assemblies and Loading]] — `.deps.json`, probing, `AssemblyLoadContext`.
- [[Reflection]] — reflection, `UnsafeAccessor`, source generators.
- [[Static Members and Type Initialization]] — инициализированные классы и `beforefieldinit`.
- [[Garbage Collection]] — GC-настройки в `runtimeconfig.json`.

## References

- dotnet/runtime — Host components: https://github.com/dotnet/runtime/blob/main/docs/design/features/host-components.md
- dotnet/runtime — Framework version resolution: https://github.com/dotnet/runtime/blob/main/docs/design/features/framework-version-resolution.md
- Microsoft Learn — .NET application publishing overview: https://learn.microsoft.com/en-us/dotnet/core/deploying/
- Microsoft Learn — MSBuild properties for Microsoft.NET.Sdk: https://learn.microsoft.com/en-us/dotnet/core/project-sdk/msbuild-props
- Microsoft Learn — Troubleshoot app launch failures: https://learn.microsoft.com/en-us/dotnet/core/runtime-discovery/troubleshoot-app-launch
- Microsoft Learn — Select the .NET version to use: https://learn.microsoft.com/en-us/dotnet/core/versions/selection
- Microsoft Learn — Runtime configuration options: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/
- Microsoft Learn — Runtime configuration options for compilation: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/compilation
- Microsoft Learn — .NET container images: https://learn.microsoft.com/en-us/dotnet/core/docker/container-images
- Kubernetes — Pod lifecycle: https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/
- Microsoft Learn — MethodImplOptions: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.methodimploptions
- Microsoft Learn — What's new in the .NET 10 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/runtime
- Microsoft Learn — What's new in the .NET 8 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-8/runtime
- Microsoft Learn — What's new in .NET Core 3.0: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-core-3-0
- .NET Blog — Performance improvements in RyuJIT in .NET Core and .NET Framework: https://devblogs.microsoft.com/dotnet/performance-improvements-in-ryujit-in-net-core-and-net-framework/
- .NET Blog — Performance improvements in .NET 7: https://devblogs.microsoft.com/dotnet/performance\_improvements\_in\_net\_7/
- .NET Blog — Performance improvements in .NET 8: https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-8/
- .NET Blog — Performance improvements in .NET 10: https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-10/
- dotnet/runtime — Shared generics design: https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/shared-generics.md
- dotnet/runtime — Issue 49944, analyzer to seal internal types: https://github.com/dotnet/runtime/issues/49944
- Microsoft Learn — CA1852: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1852
- dotnet/runtime — clrconfigvalues.h: https://github.com/dotnet/runtime/blob/main/src/coreclr/inc/clrconfigvalues.h
- dotnet/runtime — Tiered compilation design: https://github.com/dotnet/runtime/blob/main/docs/design/features/tiered-compilation.md
- dotnet/runtime — On-stack replacement design: https://github.com/dotnet/runtime/blob/main/docs/design/features/OnStackReplacement.md
- dotnet/runtime — ReadyToRun overview (Book of the Runtime): https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/readytorun-overview.md
- .NET Blog — Conversation about crossgen2: https://devblogs.microsoft.com/dotnet/conversation-about-crossgen2/
- Microsoft Learn — ReadyToRun deployment overview: https://learn.microsoft.com/en-us/dotnet/core/deploying/ready-to-run
- Microsoft Learn — Trimming concepts: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trimming-concepts
- Microsoft Learn — Trimming options: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trimming-options
- Microsoft Learn — Trim self-contained deployments: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trim-self-contained
- Microsoft Learn — Fixing trim warnings: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/fixing-warnings
- Microsoft Learn — Prepare .NET libraries for trimming: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/prepare-libraries-for-trimming
- Microsoft Learn — IL2057: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trim-warnings/il2057
- Microsoft Learn — IL2067: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trim-warnings/il2067
- Microsoft Learn — IL3050: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/warnings/il3050
- Microsoft Learn — Native AOT deployment: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/
- Microsoft Learn — Type.GetType: https://learn.microsoft.com/en-us/dotnet/api/system.type.gettype
- dotnet/runtime — Activator.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Activator.cs
