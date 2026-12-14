---
publish: true
title: CLR and JIT
created: 2026-07-09
modified: 2026-12-14T16:21:52.950Z
published: 2026-12-14T16:21:52.950Z
tags:
  - clr
  - jit
  - native-aot
  - trimming
summary: "Как .NET превращает IL в машинный код: JIT и tiered compilation, inlining и devirtualization, ReadyToRun и Native AOT, и как подготовить код к trimming."
status: done
order: 8
prereqs:
  - "[[Inheritance and Polymorphism]]"
---

> [!summary]
> Компилятор C# пишет в `.dll` не машинный код, а IL. Машинный код создаёт JIT внутри CLR при первом вызове метода, а горячие методы позже перекомпилирует с оптимизациями.
> Это объясняет медленные первые запросы после деплоя, пользу `sealed`, выбор между ReadyToRun и Native AOT и сервис, который работает на JIT и ломается после Native AOT.

## IL and the JIT

Что происходит между `dotnet build` и моментом, когда процессор выполняет ваш метод?

- `IL` (Intermediate Language, в документации CIL) — набор инструкций, не привязанный к процессору. Его пишет компилятор C#.
- `Metadata` — описания типов, сигнатур членов и ссылок на чужие члены. IL и metadata вместе лежат в `.dll`.
- `CLR` (Common Language Runtime) — runtime: загружает `.dll`, выполняет его и даёт коду сервисы, например [[Garbage Collection|garbage collection]].
- `JIT` (just-in-time compiler) — компилятор внутри CLR, а не сам CLR. Он превращает IL в машинный код во время работы приложения.

Как метод получает машинный код:

1. Build: компилятор C# пишет IL и metadata в `.dll`. Машинного кода там нет.
2. Загрузка типа: loader CLR прикрепляет к каждому методу типа stub.
3. Первый вызов метода попадает в stub. Stub передаёт управление JIT.
4. JIT компилирует IL метода в машинный код и переписывает stub: теперь stub указывает на готовый код.
5. Следующие вызовы идут сразу в машинный код. Он хранится в памяти этого процесса.

Метод, который ни разу не вызвали, не компилируется вовсе.

Почему не компилировать сразу в машинный код? Один `.dll` запускается на любой архитектуре, для которой у CLR есть JIT. Цена — первый вызов каждого метода ждёт JIT, и старт медленнее.

## Tiered Compilation

Почему первые запросы после деплоя медленнее, а через минуту тот же сервис отвечает быстрее?

Оптимизированный код долго компилировать, а большинство методов на старте вызываются считанные разы. Поэтому runtime компилирует метод дважды: сначала быстро, потом хорошо. Так по умолчанию с .NET Core 3.0.

- Tier 0 — код, который можно получить быстрее всего: quick JIT без оптимизаций или готовый код ReadyToRun.
- Tier 1 — оптимизированный код. Его в фоне создаёт optimizing JIT.

Перевод с Tier 0 на Tier 1 по design doc рантайма (не гарантия версии):

1. На старте runtime заводит таймер на 100 ms. Каждая новая Tier 0 компиляция сбрасывает его. Пока таймер не истёк, вызовы не считаются.
2. После паузы call counter считает вызовы Tier 0 методов.
3. Метод, вызванный примерно 30 раз, идёт на перекомпиляцию.
4. Фоновый поток компилирует Tier 1 версию, и runtime делает её активной.

Долгий цикл, например ночной `ReconciliationJob` по миллиону заказов, вызывается один раз, и счётчик вызовов его не поймает. OSR (on-stack replacement) переключает такой метод на оптимизированный код прямо посреди выполнения. Переключение идёт в patchpoint, обычно на переходе к следующей итерации цикла. OSR включён по умолчанию с .NET 7.

Dynamic PGO (profile-guided optimization, по умолчанию с .NET 8) добавляет в Tier 0 код счётчики реальных типов и веток, и Tier 1 оптимизируется под самые частые из них.

Одна настройка задаётся в трёх местах. MSBuild property важнее `runtimeconfig.json`, а начиная с .NET 9 переменная окружения важнее обоих:

```xml
<!-- 1. MSBuild property в OrdersApi.csproj -->
<TieredCompilation>false</TieredCompilation>
<!-- 2. runtimeconfig.json, configProperties: "System.Runtime.TieredCompilation": false -->
<!-- 3. переменная окружения: DOTNET_TieredCompilation=0 -->
```

| Настройка (MSBuild) | По умолчанию | Если выключить |
|---|---|---|
| `TieredCompilation` | вкл. с .NET Core 3.0 | каждый метод компилируется одним способом, с упором на steady-state, а не на старт |
| `TieredCompilationQuickJitForLoops` | вкл. с .NET 7, вместе с OSR | методы с циклами не проходят Tier 0, как до .NET 7 |
| `TieredPGO` | вкл. с .NET 8 | Tier 0 не инструментируется, Tier 1 строится без профиля |

`MethodImplOptions.AggressiveOptimization` пропускает Tier 0. Метод теряет Dynamic PGO и оптимизации на основе инициализированных классов (см. [[Static Members and Type Initialization]]), а документация называет атрибут rarely appropriate.

## Inlining and Devirtualization

Почему `sealed` на классе может ускорить код, хотя в логике ничего не поменялось?

`Inlining` — JIT подставляет тело маленького метода в вызывающий код вместо инструкции `call`. Выигрыш двойной: нет цены вызова, и оптимизации вызывающего метода видят тело. Например, escape analysis считает объект, переданный в метод, который JIT не заинлайнил, «убегающим», и такой объект не попадёт на стек, см. [[Stack vs Heap]].

Вот что inlining делает с циклом:

```csharp
public record OrderLine(decimal Price, int Quantity) { public decimal Total => Price * Quantity; }

public static class PricingEngine
{
    public static decimal Sum(List<OrderLine> lines)
    {
        decimal sum = 0;
        foreach (var line in lines) sum += line.Total;
        return sum; // если JIT заинлайнил get_Total, цикл делает то же, что sum += line.Price * line.Quantity
    }
}
```

Что мешает inlining:

- Virtual или interface-вызов, который JIT не смог девиртуализировать: он остаётся вызовом и блокирует inlining и stack allocation.
- Большое тело: JIT не инлайнит методы больше определённого размера.
- Обработка исключений. С .NET 10 методы с `try/finally` инлайниться могут, а `try/catch` по-прежнему мешает инлайнингу.

`Devirtualization` — JIT заменяет virtual-вызов прямым, когда знает точный тип объекта, и прямой вызов можно ещё и заинлайнить. У `sealed` класса наследников нет, поэтому тип известен. Про обычный класс JIT не может предположить, что наследников нет.

Одно слово `sealed` делает вызов прямым:

```csharp
public abstract class DiscountPolicy { public abstract decimal Apply(decimal total); }
// было: public class PercentDiscount : DiscountPolicy
public sealed class PercentDiscount(decimal percent) : DiscountPolicy
{
    public override decimal Apply(decimal total) => total * (1 - percent / 100m);
}

public static class Checkout
{
    // стало sealed: наследников нет → прямой вызов, его можно заинлайнить
    public static decimal Pay(PercentDiscount discount, decimal total) => discount.Apply(total);
}
```

Если тип неизвестен (вызов через `DiscountPolicy`), Dynamic PGO знает самый частый тип. Тогда JIT делает guarded devirtualization (GDV): проверка на этот тип, внутри неё прямой заинлайненный вызов, для остальных типов обычный virtual-вызов.

## ReadyToRun and Native AOT

Как сократить холодный старт сервиса в Kubernetes или в serverless-функции, и почему R2R-код медленнее JIT-кода?

`Cold start` — время от запуска процесса до первого обслуженного запроса, включая работу JIT. ReadyToRun и Native AOT переносят компиляцию в `dotnet publish`.

`ReadyToRun` (R2R) — форма AOT-компиляции (ahead-of-time, до запуска): publish кладёт машинный код в `.dll` рядом с IL.

- Быстрее первый вызов любого кода, например первый запрос к Web API.
- JIT не исчезает. Он работает, например, для generic-типов из других сборок и для методов, созданных через reflection.
- Сборка обычно вырастает в 2–3 раза. Маленькому приложению R2R почти ничего не даёт: библиотеки runtime уже скомпилированы в R2R.

R2R-код не инлайнит методы через границу version bubble — набора сборок, которые обновляют вместе. Иначе патч runtime поменял бы метод framework, а заинлайненная в ваш код копия осталась бы старой. Исключение — методы с `NonVersionableAttribute`. Поэтому R2R-код оптимизирован хуже JIT-кода, и tiered compilation заменяет горячие R2R-методы JIT-кодом. Generic из framework над вашим struct (`List<OrderId>`, см. [[Generics]]) R2R часто вовсе не компилирует, его делает JIT.

`Native AOT` компилирует всё приложение при publish в один native файл.

- В runtime нет ни JIT, ни IL, а установленный .NET runtime на машине не нужен.
- Trimming обязателен.
- Нельзя загружать сборки динамически (`Assembly.LoadFile`) и генерировать код (`System.Reflection.Emit`).
- Один build — один RID (runtime identifier: OS и CPU). Собрать под другую OS нельзя, между x64 и arm64 — можно при установленном native toolchain.
- Несовместимый код бросает исключение в runtime. Publish проверяет проект с зависимостями и предупреждает о каждом таком месте.

ASP.NET Core поддерживает Native AOT с .NET 8, но не MVC.

| | JIT (по умолчанию) | ReadyToRun | Native AOT |
|---|---|---|---|
| Что в поставке | IL + metadata | IL + машинный код | один native файл |
| Старт | JIT на первом вызове каждого метода | меньше работы JIT | без JIT |
| После прогрева | Tier 1 и Dynamic PGO | горячие методы перекомпилирует JIT | код из publish, JIT нет |
| Reflection, загрузка сборок | без ограничений | без ограничений | только то, что видно при компиляции; без загрузки сборок и `Emit` |
| Размер | базовый | в 2–3 раза больше | один self-contained файл |
| Свойство MSBuild | — | `PublishReadyToRun` | `PublishAot` |

Режим включает одно свойство в `.csproj`:

```xml
<PropertyGroup>
  <!-- R2R работает только при publish под конкретный RID -->
  <RuntimeIdentifier>linux-x64</RuntimeIdentifier>

  <!-- Вариант 1: ReadyToRun — машинный код рядом с IL, JIT остаётся -->
  <PublishReadyToRun>true</PublishReadyToRun>

  <!-- Вариант 2, вместо первого: Native AOT. Включает и анализ несовместимого кода при сборке -->
  <!-- <PublishAot>true</PublishAot> -->
</PropertyGroup>
```

## Trimming and AOT Compatibility

Как узнать до деплоя, что сервис или библиотека сломается после trimming или Native AOT?

`Trimming` (`PublishTrimmed`) удаляет из publish код, которым никто не пользуется. Trimmer анализирует код статически и не видит тип, имя которого приходит строкой в runtime.

Где анализ не справляется, SDK выдаёт trim warning: поведение может измениться или приложение упадёт. Цель — ноль trim warnings. Главные коды:

- IL2026 — вызван член с `[RequiresUnreferencedCode]`.
- IL3050 — вызван член с `[RequiresDynamicCode]`: под Native AOT он может бросить исключение. Пример — `Type.MakeGenericType`: native-кода для этой инстанциации может не быть, ведь Native AOT генерирует инстанциации заранее.
- IL2057 — в `Type.GetType(string)` передана не константа, и trimmer может удалить тип.

`[RequiresUnreferencedCode]` и `[RequiresDynamicCode]` на методе передают warning его вызывающим, вплоть до публичного API. `[DynamicallyAccessedMembers]` на `Type`-параметре говорит trimmer, какие члены переданных типов сохранить:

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

Библиотека: `<IsAotCompatible>true</IsAotCompatible>` включает `IsTrimmable` и analyzers; AOT-анализу нужен `net8.0` или новее. Приложение: `PublishAot` включает анализ при build.

## Pitfalls & Trade-offs

1. **`AggressiveOptimization` «для скорости».** Разработчик не хочет, чтобы горячий `PricingEngine.ApplyDiscount` тратил время в Tier 0. Метод компилируется один раз, без инструментации, и JIT не узнаёт, какой `DiscountPolicy` встречается чаще. Выигрыш: нет фазы Tier 0 для одного метода. Цена: нет GDV по профилю, возможен рост памяти. Решение: убрать атрибут и сравнить оба варианта в [[Benchmarking|бенчмарке]].

   ```csharp
   [MethodImpl(MethodImplOptions.AggressiveOptimization)] // ❌ без tiering: нет Tier 0 и нет Dynamic PGO для этого метода
   public static decimal ApplyDiscount(Order order, DiscountPolicy policy) => policy.Apply(order.Total);
   ```

2. **Выключить tiered compilation, чтобы ускорить первые запросы.** Медленного Tier 0 кода больше нет, но каждый метод на старте компилируется сразу с упором на steady-state. Профиля для Dynamic PGO тоже нет, поэтому steady-state после такого изменения надо перемерить. Выигрыш: нет Tier 0. Цена: старт и, возможно, steady-state. Лучше: ReadyToRun и прогрев до readiness probe.

   ```dockerfile
   # ❌ «чтобы первые запросы не шли через медленный Tier 0»; с .NET 9 env var перекрывает csproj и runtimeconfig.json
   ENV DOTNET_TieredCompilation=0
   ```

3. **Замер сразу после старта.** Разработчик оборачивает первый вызов `CalculateDiscount` в `Stopwatch` и получает цифру хуже реальной. В неё вошли работа JIT и неоптимизированный Tier 0 код. Решение: сначала прогреть метод, потом мерить, см. [[Benchmarking]].

   ```csharp
   var sw = Stopwatch.StartNew();
   var discount = pricing.CalculateDiscount(order); // ❌ в замер вошли JIT и Tier 0 код
   sw.Stop();
   ```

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

Вторая часть исправления — CI. Trim warnings — обычные warnings сборки, поэтому `TreatWarningsAsErrors` или `WarningsAsErrors` со списком IL-кодов заставят IL2057 ронять сборку, а не уходить в лог.

## Questions

> [!qard]- Что такое JIT, и почему .NET не компилирует код сразу в машинный?
> JIT — компилятор внутри CLR (не сам CLR), который превращает IL в машинный код во время работы, при первом вызове метода.
> Loader вешает на метод stub. Первый вызов через stub попадает в JIT, JIT компилирует метод и переписывает stub на готовый код. Следующие вызовы идут сразу в машинный код.
> Выигрыш: один `.dll` работает на любой архитектуре, где у CLR есть JIT. Цена: время компиляции на старте. Если старт критичен, есть ReadyToRun и Native AOT.

> [!qard]- Что такое tiered compilation, и почему сервис ускоряется через какое-то время после старта?
> Runtime сначала компилирует метод быстро и без оптимизаций (Tier 0), а горячий метод позже перекомпилирует с оптимизациями (Tier 1). Это включено по умолчанию с .NET Core 3.0.
> По design doc после ~30 вызовов фоновый поток компилирует Tier 1 версию и делает её активной. Долгий цикл переключает OSR (.NET 7+), а Dynamic PGO (по умолчанию с .NET 8) строит Tier 1 под реально встречающиеся типы.
> Трогать настройки tiering или ставить `AggressiveOptimization` стоит только после замера: без Tier 0 метод теряет Dynamic PGO.

> [!qard]- Что такое inlining, и почему `sealed` может ускорить код?
> Inlining — JIT подставляет тело маленького метода вместо вызова: пропадает цена вызова, а оптимизации вызывающего кода, например escape analysis, видят тело.
> Virtual-вызов не заинлайнить, пока JIT не знает точный тип. У `sealed` класса наследников нет, поэтому вызов становится прямым, и JIT может его заинлайнить.
> Если тип неизвестен, выручает GDV по профилю Dynamic PGO. Мешают ещё большой размер и `try/catch` (с .NET 10 `try/finally` уже не мешает).

> [!qard]- Чем ReadyToRun отличается от Native AOT, и почему R2R-код медленнее JIT-кода?
> R2R кладёт машинный код рядом с IL, и JIT остаётся. Native AOT собирает один native файл без JIT и IL, с обязательным trimming и без `Assembly.LoadFile` и `Reflection.Emit`.
> R2R-код не инлайнит методы через границу version bubble (кроме `NonVersionableAttribute`), поэтому он оптимизирован хуже JIT-кода, и горячие R2R-методы tiered compilation заменяет JIT-кодом. Generics из framework над вашими struct R2R часто вовсе не компилирует.
> R2R — настройка publish, которую проверяют замером. Native AOT выбирают для сервиса на Minimal APIs или gRPC с большим числом инстансов, если все зависимости его поддерживают.

> [!qard]- Как подготовить сервис или библиотеку к trimming и Native AOT?
> Читать trim и AOT warnings (IL2026, IL3050, IL2057) как будущие runtime-ошибки: цель — ноль warnings.
> Сначала убрать reflection (регистрация при компиляции, source generators из [[Reflection]]), потом `DynamicallyAccessedMembers`, потом `RequiresUnreferencedCode` / `RequiresDynamicCode`.
> Библиотеке — `IsAotCompatible`: он включает analyzers и `IsTrimmable`. В CI warnings должны ронять сборку.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — тема целиком.
- [[Inheritance and Polymorphism]] — virtual-вызовы, которые JIT девиртуализирует.
- [[Generics]] — инстанциации над struct, R2R и Native AOT.
- [[Stack vs Heap]] — escape analysis, который зависит от inlining.
- [[Garbage Collection]] — главный сервис CLR после JIT.
- [[Reflection]] — reflection и source generators вместо него под Native AOT.
- [[Assemblies|Assemblies and Loading]] — как CLR находит и загружает сборки.
- [[Static Members and Type Initialization]] — инициализированные классы и `beforefieldinit`.
- [[Benchmarking]] — как мерить после прогрева.
- [[Runtime Host]] — что запускается до `Main`: host, `runtimeconfig.json`, roll-forward.

## References

- Microsoft Learn — Trimming options: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trimming-options
- Microsoft Learn — Cross-compilation (Native AOT): https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/cross-compile
- Microsoft Learn — Managed execution process: https://learn.microsoft.com/en-us/dotnet/standard/managed-execution-process
- dotnet/runtime — Method descriptor (Book of the Runtime): https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/method-descriptor.md
- Microsoft Learn — Runtime configuration options: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/
- Microsoft Learn — Runtime configuration options for compilation: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/compilation
- Microsoft Learn — MSBuild properties for Microsoft.NET.Sdk: https://learn.microsoft.com/en-us/dotnet/core/project-sdk/msbuild-props
- Microsoft Learn — MethodImplOptions: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.methodimploptions
- Microsoft Learn — What's new in .NET Core 3.0: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-core-3-0
- Microsoft Learn — What's new in .NET 7: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-7
- Microsoft Learn — What's new in the .NET 8 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-8/runtime
- Microsoft Learn — What's new in the .NET 10 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/runtime
- dotnet/runtime — Tiered compilation design: https://github.com/dotnet/runtime/blob/main/docs/design/features/tiered-compilation.md
- dotnet/runtime — On-stack replacement design: https://github.com/dotnet/runtime/blob/main/docs/design/features/OnStackReplacement.md
- .NET Blog — Performance improvements in .NET 7: https://devblogs.microsoft.com/dotnet/performance\_improvements\_in\_net\_7/
- .NET Blog — Performance improvements in .NET 8: https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-8/
- .NET Blog — Performance improvements in .NET 10: https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-10/
- dotnet/runtime — ReadyToRun overview (Book of the Runtime): https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/readytorun-overview.md
- Microsoft Learn — ReadyToRun deployment overview: https://learn.microsoft.com/en-us/dotnet/core/deploying/ready-to-run
- Microsoft Learn — Native AOT deployment: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/
- Microsoft Learn — Cross-compilation with Native AOT: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/cross-compile
- Microsoft Learn — ASP.NET Core support for Native AOT: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/native-aot
- Microsoft Learn — Trimming concepts: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trimming-concepts
- Microsoft Learn — Fixing trim warnings: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/fixing-warnings
- Microsoft Learn — Prepare .NET libraries for trimming: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/prepare-libraries-for-trimming
- Microsoft Learn — IL2057: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trim-warnings/il2057
- Microsoft Learn — IL2067: https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/trim-warnings/il2067
- Microsoft Learn — IL3050: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/warnings/il3050
- Microsoft Learn — Type.GetType: https://learn.microsoft.com/en-us/dotnet/api/system.type.gettype
- BenchmarkDotNet — How it works: https://benchmarkdotnet.org/articles/guides/how-it-works.html
