---
publish: true
title: CLR Execution
created: 2026-12-06
modified: 2026-12-08T11:10:04.813Z
published: 2026-12-08T11:10:04.813Z
tags:
  - clr
  - jit
  - native-aot
  - reflection
summary: "Как .NET выполняет код: IL и JIT, tiered compilation, ReadyToRun и Native AOT, загрузка сборок, reflection и инициализация static-типов, и где это ломается в проде."
status: done
order: 8
---

> [!summary]
> Компилятор C# пишет в `.dll` не машинный код, а IL. Машинный код создаёт JIT внутри CLR при первом вызове метода, а горячие методы позже перекомпилирует с оптимизациями.
> От этого зависят холодный старт, скорость первых запросов, ошибки загрузки сборок и цена reflection.
> Главные вопросы: почему сервис ускоряется после деплоя, когда выбирать Native AOT и почему ошибка в static-инициализаторе ломает фичу до перезапуска.

## IL and the JIT

Что происходит между `dotnet build` и моментом, когда процессор выполняет ваш метод?

- `IL` (Intermediate Language, в документации CIL) — набор инструкций, не привязанный к процессору. Его пишет компилятор C#.
- `Metadata` — таблицы в том же файле: определения типов, сигнатуры членов, ссылки на чужие члены. IL и metadata лежат в одном файле — это и есть `.dll`.
- `CLR` (Common Language Runtime) — runtime, который загружает этот файл и выполняет его. Во время работы он даёт коду garbage collection, interop с unmanaged-кодом и другие сервисы. GC разобран в [[Memory Management]].
- `JIT` (just-in-time compiler) — часть CLR, которая превращает IL в машинный код для текущего CPU прямо во время работы приложения.

Как метод получает машинный код:

1. Build: компилятор C# пишет IL и metadata в `.dll`. Машинного кода там нет; исключение — ReadyToRun.
2. Загрузка типа: loader CLR прикрепляет к каждому методу типа stub (заглушку).
3. Первый вызов метода попадает в stub. Stub передаёт управление JIT.
4. JIT компилирует IL метода в машинный код и переписывает stub: теперь stub указывает на готовый код.
5. Следующие вызовы идут сразу в машинный код. Он хранится в памяти этого процесса.

Метод, который ни разу не вызвали, не компилируется вовсе.

```csharp
public static class OrderMath
{
    // В .dll лежат IL и metadata этого метода, машинного кода нет.
    // Машинный код JIT создаст при первом вызове TotalQuantity.
    public static int TotalQuantity(int quantity, int packs) => quantity * packs;
}
```

Почему не компилировать сразу в машинный код? Один и тот же `.dll` запускается на любой архитектуре, для которой у CLR есть JIT. Цена — время компиляции: первый вызов каждого метода ждёт JIT, и это замедляет старт.

## Tiered Compilation

Почему первые запросы после деплоя медленнее, а через минуту тот же сервис отвечает быстрее?

Хорошо оптимизированный код долго компилировать. А большинство методов на старте вызываются считанные разы. Поэтому runtime компилирует метод дважды: сначала быстро, потом хорошо. Tiered compilation включена по умолчанию с .NET Core 3.0.

- Tier 0 — код, который можно получить быстрее всего: quick JIT без оптимизаций или готовый код ReadyToRun. Такой код может занимать больше стека, больше аллоцировать и работать медленнее.
- Tier 1 — оптимизированный код. Его в фоне создаёт optimizing JIT.

Кто переводит метод с Tier 0 на Tier 1:

1. На старте runtime заводит таймер на 100 ms. Каждая новая Tier 0 компиляция сбрасывает его.
2. Когда таймер истёк без новых компиляций, включается call counter: runtime считает вызовы Tier 0 методов.
3. Метод, вызванный не меньше 30 раз, идёт на перекомпиляцию. Это порог из design doc рантайма; для конкретной версии .NET документация число не закрепляет.
4. Фоновый поток компилирует Tier 1 версию, и runtime делает её активной. Пока она компилируется, вызовы идут в Tier 0 код.

Метод с долгим циклом могут вызвать один раз, и счётчик вызовов тут не поможет. Для этого есть OSR (on-stack replacement, .NET 7+): runtime подменяет код метода прямо во время выполнения, и долгий метод переходит на оптимизированную версию на середине. Переключение происходит в patchpoints, чаще всего там, где цикл переходит к следующей итерации.

Dynamic PGO (profile-guided optimization) включён по умолчанию с .NET 8. PGO — оптимизация под типы и пути кода, которые реально встречаются чаще всего. Во время Tier 0 runtime добавляет в код instrumentation — счётчики, которые записывают, какие типы и ветки реально встречаются. Optimizing JIT строит Tier 1 по этому профилю. Пример — guarded devirtualization (GDV): вызов через интерфейс становится прямым вызовом самого частого типа, и JIT может его ещё и inline-ить (подставить тело метода в место вызова).

## ReadyToRun and Native AOT

Как сократить холодный старт сервиса в Kubernetes или в serverless-функции?

`Cold start` — время от запуска процесса до первого обслуженного запроса. Работа JIT входит в это время. Оба способа ниже переносят компиляцию из runtime в `dotnet publish`.

`ReadyToRun` (R2R) — форма AOT-компиляции (ahead-of-time, до запуска). Publish заранее компилирует методы в машинный код и кладёт его в `.dll` рядом с IL.

- JIT на старте делает меньше работы, и первый вызов Web API отвечает быстрее.
- JIT при этом не исчезает. Он всё равно работает, например для generics из других сборок и для методов, созданных через reflection.
- R2R код оптимизирован хуже JIT-кода, поэтому tiered compilation заменяет часто вызываемые R2R методы на JIT-код.
- Сборка обычно вырастает в 2–3 раза. Больший файл может дольше читаться с диска и увеличить working set (память процесса в RAM).
- Маленькому приложению R2R почти ничего не даёт: библиотеки runtime уже скомпилированы в R2R.

`Native AOT` компилирует всё приложение при publish в один native исполняемый файл.

- В runtime нет ни JIT, ни IL.
- Старт быстрее, памяти обычно нужно меньше, установленный .NET runtime на машине не нужен.
- Trimming включён всегда. Trimming удаляет из публикации код, до которого компилятор не может дойти. Поэтому неограниченный reflection в runtime невозможен.
- Нельзя загружать сборки динамически (`Assembly.LoadFile`) и генерировать код (`System.Reflection.Emit`).
- Один build — один RID. Linux-бинарь на Windows не собрать: publish идёт на той OS, под которую собираете.
- Несовместимые возможности отключены и бросают исключение в runtime. Analyzer показывает такой код при сборке, а publish проверяет всё приложение вместе с NuGet-пакетами.

ASP.NET Core поддерживает Native AOT с .NET 8. По текущей таблице совместимости gRPC поддержан, Minimal APIs и SignalR поддержаны частично, MVC и Blazor Server не поддержаны. Поэтому шаблон Web API (Native AOT) использует только Minimal APIs. Native AOT в EF Core документация называет highly experimental и не годным для production.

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
  <!-- R2R работает только при publish под конкретный RID (runtime identifier: OS и CPU) -->
  <RuntimeIdentifier>linux-x64</RuntimeIdentifier>

  <!-- Вариант 1: ReadyToRun — машинный код рядом с IL, JIT остаётся -->
  <PublishReadyToRun>true</PublishReadyToRun>

  <!-- Вариант 2, вместо первого: Native AOT. Включает и анализ несовместимого кода при сборке -->
  <!-- <PublishAot>true</PublishAot> -->
</PropertyGroup>
```

## Assemblies and Loading

Почему сервис стартует нормально, а ошибка «Could not load file or assembly» появляется, только когда пользователь впервые нажимает «Экспорт»?

`Assembly` (сборка) — единица деплоя и версионирования, файл `.dll` или `.exe`. Внутри IL, metadata и manifest. Manifest хранит identity сборки и список сборок, на которые она ссылается. Identity — это имя, версия, culture и strong name (public key). Имя файла в неё не входит.

Когда сборка загружается:

1. На старте должны быть только сборки, которые приложение вызывает сразу.
2. Когда код использует тип из другой сборки, компилятор записывает ссылку на эту сборку.
3. Runtime загружает такую сборку, когда она понадобилась. Точный момент не определён и зависит от оптимизаций (например, inlining) и от версии runtime.
4. Если файла нет, загрузка падает с «Could not load file or assembly». Если загрузку вызвал static-инициализатор, вызывающий код получит `TypeInitializationException` с `FileNotFoundException` внутри.

Типичная картина: в publish не попал `ClosedXML.dll` (библиотека для Excel-экспорта). Сервис стартует, а ошибка появляется на первом экспорте. Гарантии нет: из-за неопределённого момента загрузки она может всплыть и раньше.

GAC (общего кэша сборок из .NET Framework) в .NET нет; где host ищет файлы, разобрано в [[Assemblies|Assemblies and Loading]].

Конфликт версий. NuGet оставляет в проекте одну версию каждого пакета. Сценариев два:

- Прямая зависимость проекта понижает пакет ниже версии, которая нужна другой библиотеке. NuGet выдаёт NU1605 «Detected package downgrade», .NET SDK считает его ошибкой, и сборка падает.
- Выбрана более новая версия, а в ней убрали метод, который вызывает другая библиотека. Сборка проходит, а в runtime летит `MissingMethodException`. Момент тоже не определён: исключение может прийти ещё до начала метода, который ссылается на пропавший.

`AssemblyLoadContext` (ALC) — контекст загрузки сборок. Отдельный контекст позволяет плагину принести свою версию зависимости. Сборки в collectible контексте можно выгрузить. AppDomain для изоляции в .NET нет: domain один на процесс, а `AppDomain.CreateDomain` бросает `PlatformNotSupportedException`. Подробности в [[Assemblies|Assemblies and Loading]].

## Reflection

Как `System.Text.Json` сериализует ваш `Order`, если библиотеку компилировали без него?

`Reflection` — чтение metadata в runtime: какие у типа свойства, методы, атрибуты, и вызов этих членов по имени. Точка входа — объект `Type`: `typeof(Order)` или `order.GetType()`.

`JsonSerializer` по умолчанию так и работает: при первой встрече с типом собирает его metadata через reflection и кэширует. ASP.NET Core тоже находит ваши контроллеры сам, через Application Parts: по умолчанию это сборка приложения и её зависимости. DI-контейнер создаёт сервисы, которые знает только как `Type`.

Чем платим:

- `GetProperty("Total")` ищет свойство по строке и возвращает `null`, если его нет. Компилятор имя не проверяет: переименованное свойство сломается только в runtime.
- `GetValue` возвращает `object?`. Значение `decimal` упаковывается в объект в куче (boxing, см. [[Memory Management]]).
- Сбор metadata стоит времени и памяти.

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

Source generators генерируют код при компиляции, например код сериализации в `System.Text.Json`. Они заменяют reflection там, где Native AOT его не поддерживает.

## Static Members and Type Initialization

Когда выполняется static-конструктор и что будет, если он бросит исключение?

Static поле существует в одном экземпляре на тип, а не на объект. У generic-типа — по одному на каждый закрытый тип: `SchemaCache<Order>` и `SchemaCache<Payment>` хранят разные поля.

Static-конструктор:

- runtime вызывает его не больше одного раза;
- автоматически, до создания первого экземпляра или первого обращения к static-члену; точный момент код не выбирает;
- вызов идёт под блокировкой, своей для каждого типа: второй поток ждёт, пока первый закончит, и lock в теле не нужен; поэтому в static-конструкторе не блокируют поток — риск deadlock под этой блокировкой;
- static field initializers выполняются в порядке текста, сразу перед телом static-конструктора.

Что будет при исключении:

1. Static-конструктор или field initializer бросает исключение.
2. Вызывающий код получает `TypeInitializationException`. Настоящая причина лежит в `InnerException`.
3. Runtime больше не вызывает static-конструктор. Тип остаётся неинициализированным, и создать его экземпляр нельзя.
4. В .NET один app domain на процесс, поэтому это состояние держится до перезапуска процесса.

Документация советует не ловить `TypeInitializationException` в `try/catch`, а найти и убрать причину. Обычно это изменение окружения приложения.

```csharp
var orderColumns = SchemaCache<Order>.Properties;     // два разных поля,
var paymentColumns = SchemaCache<Payment>.Properties; // каждое заполнено один раз

public static class SchemaCache<T>
{
    public static readonly PropertyInfo[] Properties = typeof(T).GetProperties();
}
```

Для `static readonly Uri BaseUrl = new(...)` компилятор сам генерирует static-конструктор (`.cctor`) и помечает тип `beforefieldinit`: runtime может выполнить initializer в любой момент до первого обращения к static полю. Явный `static PaymentGateway() { }` убирает этот флаг: initializers выполняются ровно перед ним, но runtime меньше может оптимизировать. Поэтому без нужды явный static-конструктор не пишут.

## Pitfalls & Trade-offs

1. **Замер сразу после старта.** Разработчик оборачивает первый вызов `CalculateDiscount` в `Stopwatch`. Первый вызов включает JIT-компиляцию, а Tier 0 код ещё и медленнее оптимизированного. Решение: BenchmarkDotNet, который сначала прогревает метод, а потом измеряет.

   ```csharp
   var sw = Stopwatch.StartNew();
   var discount = pricing.CalculateDiscount(order); // ❌ в замер вошли JIT и Tier 0 код
   sw.Stop();
   ```

2. **Native AOT и reflection-код.** Без изменений `System.Text.Json` сериализует через reflection, а Native AOT reflection не поддерживает. При trimming reflection-сериализация отключена по умолчанию, и вызов бросает `InvalidOperationException` в runtime. Ловушка: при отладке код работает на обычном CLR, где reflection есть, и поломка видна только в AOT-сборке.

   ```csharp
   // ❌ BAD: reflection-сериализация
   string reflectionJson = JsonSerializer.Serialize(order);

   // ✅ GOOD: код сериализации Order сгенерирован при компиляции
   string generatedJson = JsonSerializer.Serialize(order, OrderJsonContext.Default.Order);

   [JsonSerializable(typeof(Order))]
   internal partial class OrderJsonContext : JsonSerializerContext { }
   ```

   `JsonSerializerContext` — базовый класс: для его наследника source generator пишет код сериализации типов из `[JsonSerializable]`. `OrderJsonContext.Default.Order` возвращает `JsonTypeInfo<Order>`.

3. **Reflection на горячем пути.** Endpoint списка заказов принимает `sortBy` и на каждом запросе вызывает `typeof(Order).GetProperty(sortBy)`. Выигрыш: код работает с именами, которых не знает при компиляции. Цена: каждый запрос заново платит за поиск по имени, а опечатку компилятор не поймает. Решение: прочитать metadata один раз в `static readonly` или сгенерировать код при компиляции.

4. **Изменяемое static-состояние.** Static поле одно на процесс, поэтому его делят все запросы. `readonly` защищает только ссылку, а сам словарь меняется. `Dictionary` выдерживает параллельное чтение, но для записи из нескольких потоков нужна своя синхронизация. Решение: `ConcurrentDictionary` или singleton-сервис вместо static-состояния. Потоки разобраны в [[Multithreading]].

   ```csharp
   private static readonly Dictionary<string, decimal> DiscountByCustomer = new(); // ❌ пишут все запросы сразу
   ```

## In Production

Сервис заказов `OrdersApi` работает в Kubernetes. Static класс `PaymentGateway` берёт адрес платёжного API из static поля, которое читает переменную окружения.

1. Новое окружение задеплоили без переменной `PAYMENT_API_URL`.
2. Под стартует и проходит readiness probe: обычно `PaymentGateway` до первого платежа никто не трогает. Без явного static-конструктора спецификация разрешает выполнить initializer и раньше, так что это типичный, а не гарантированный порядок.
3. Первый платёж обращается к `PaymentGateway`. `Environment.GetEnvironmentVariable` возвращает `null`, и `new Uri(null)` бросает `ArgumentNullException`. Платёж получает `TypeInitializationException`.
4. Runtime больше не вызывает инициализацию `PaymentGateway`, тип остаётся неинициализированным до перезапуска процесса. Платежи падают, остальные endpoints работают.

Симптом: endpoint оплаты отвечает 500 на каждый запрос, а заказы без оплаты проходят. В логах `TypeInitializationException`, а причина, `ArgumentNullException`, видна только в `InnerException`.

```csharp
public static class PaymentGateway
{
    // ❌ BAD: переменной нет → null → ArgumentNullException → TypeInitializationException
    private static readonly Uri BaseUrl = new(Environment.GetEnvironmentVariable("PAYMENT_API_URL")!);

    public static Uri ChargeUrl(Guid orderId) => new(BaseUrl, $"charges/{orderId}");
}
```

Исправление: адрес приходит через options и проверяется на старте хоста. Привязываются только публичные свойства с get и set, не поля. `IOptions<PaymentOptions>` — сервис из DI; его `.Value` возвращает объект, заполненный из конфигурации.

```csharp
// Program.cs
builder.Services.AddOptions<PaymentOptions>()
    .Bind(builder.Configuration.GetSection("Payment")) // ключ конфигурации Payment:BaseUrl
    .ValidateDataAnnotations()
    .ValidateOnStart(); // ✅ пустой адрес роняет старт хоста, а не каждый платёж
builder.Services.AddSingleton<PaymentGateway>(); // вызывающий код получает gateway через DI

// PaymentOptions.cs
public sealed class PaymentOptions
{
    [Required, Url] // Url отсекает строку, которая не является адресом
    public string BaseUrl { get; set; } = string.Empty;
}

// PaymentGateway.cs
public sealed class PaymentGateway(IOptions<PaymentOptions> options)
{
    private readonly Uri _baseUrl = new(options.Value.BaseUrl);
    public Uri ChargeUrl(Guid orderId) => new(_baseUrl, $"charges/{orderId}");
}
```

Без `ValidateOnStart` проверка options выполняется при первом обращении к значению, то есть снова на первом платеже. С `ValidateOnStart` проверка идёт при старте хоста, и старт падает с `OptionsValidationException`. Ошибка конфигурации видна при деплое, а не на платежах клиентов. `ValidateDataAnnotations` web-приложения на `Microsoft.NET.Sdk.Web` получают без отдельного пакета.

## Questions

> [!qard]- Что такое JIT, и почему .NET не компилирует код сразу в машинный?
> JIT — часть CLR, которая компилирует IL в машинный код во время работы, при первом вызове метода.
> Loader вешает на метод stub. Первый вызов через stub попадает в JIT, JIT компилирует метод и переписывает stub на готовый код. Следующие вызовы идут сразу в машинный код.
> Выигрыш: один `.dll` работает на любой архитектуре, где у CLR есть JIT. Цена: время компиляции на старте. Если старт критичен, есть ReadyToRun и Native AOT.

> [!qard]- Что такое tiered compilation, и почему сервис ускоряется через какое-то время после старта?
> Runtime сначала компилирует метод быстро и без оптимизаций (Tier 0), а горячий метод позже перекомпилирует с оптимизациями (Tier 1). Это включено по умолчанию с .NET Core 3.0.
> Runtime считает вызовы Tier 0 методов. По design doc после 30 вызовов фоновый поток компилирует Tier 1 версию и делает её активной. Долгий цикл переключает OSR (.NET 7+), а Dynamic PGO (по умолчанию с .NET 8) оптимизирует под реально встречающиеся типы.
> Следствие: мерить производительность можно только после прогрева, например в BenchmarkDotNet.

> [!qard]- Чем ReadyToRun отличается от Native AOT, и когда вы выберете каждый?
> R2R кладёт машинный код рядом с IL. JIT остаётся: горячие методы он перекомпилирует, а часть кода всё равно компилирует на ходу. Native AOT собирает один native файл без JIT и IL.
> R2R ускоряет старт, но сборки вырастают в 2–3 раза, а маленькому приложению он почти ничего не даёт. Native AOT даёт быстрый старт и меньше памяти, но требует trimming, запрещает динамическую загрузку и `Reflection.Emit`, а MVC в ASP.NET Core не поддерживает.
> R2R — настройка publish, которую проверяют замером. Native AOT выбирают для сервиса на Minimal APIs или gRPC с большим числом инстансов, если все зависимости его поддерживают.

> [!qard]- Почему reflection считают дорогим, и как фреймворки вроде System.Text.Json с этим живут?
> Reflection ищет члены по строковому имени, возвращает значения как `object?` (value types боксятся), а ошибку в имени компилятор не ловит.
> Сбор metadata стоит времени и памяти, поэтому `JsonSerializer` делает его один раз на тип и кэширует. В своём коде то же самое: `PropertyInfo[]` в `static readonly`, а не `GetProperty` на каждом запросе.
> Под Native AOT reflection ограничен, и его заменяют source generators: `JsonSerializerContext` с `[JsonSerializable]` генерирует код сериализации при компиляции.

> [!qard]- Когда выполняется static-конструктор, и что будет, если он бросит исключение?
> Runtime вызывает его автоматически, не больше одного раза, до первого экземпляра или первого обращения к static-члену. Вызов идёт под блокировкой типа, поэтому он thread-safe. Field initializers выполняются в порядке текста перед его телом.
> Если он бросит исключение, вызывающий код получит `TypeInitializationException` с причиной в `InnerException`. Runtime больше не вызывает static-конструктор, и тип остаётся неинициализированным до перезапуска процесса.
> Поэтому конфигурацию не читают в static-инициализаторах: её берут через options с `ValidateOnStart`, чтобы ошибка уронила старт хоста, а не фичу в рантайме.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — раздел с sub-notes этого хаба.
- [[Memory Management]] — соседний хаб: стек и куча, boxing, GC, `IDisposable`, spans.
- [[CLR and JIT]] — как JIT компилирует метод, tiers и их настройки, OSR, Dynamic PGO, ReadyToRun и Native AOT подробно, trimming.
- [[Assemblies|Assemblies and Loading]] — identity сборки, `.deps.json` и probing, конфликты версий, `AssemblyLoadContext`, плагины и выгрузка.
- [[Reflection]] — `Type`, `MemberInfo`, атрибуты, цена reflection, кэшированные делегаты, `UnsafeAccessor`, source generators.
- [[Static Members and Type Initialization]] — static-конструкторы, `beforefieldinit`, порядок инициализации, `TypeInitializationException`, `[ThreadStatic]`.
- [[Const vs Readonly|const vs readonly]] — `static readonly` против `const`.
- [[Multithreading]] — синхронизация общего состояния.

## References

- Microsoft Learn — Managed execution process: https://learn.microsoft.com/en-us/dotnet/standard/managed-execution-process
- dotnet/runtime — Method descriptor (Book of the Runtime): https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/method-descriptor.md
- Microsoft Learn — Runtime configuration options for compilation: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/compilation
- dotnet/runtime — Tiered compilation design: https://github.com/dotnet/runtime/blob/main/docs/design/features/tiered-compilation.md
- dotnet/runtime — On-stack replacement design: https://github.com/dotnet/runtime/blob/main/docs/design/features/OnStackReplacement.md
- Microsoft Learn — What's new in .NET 7: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-7
- Microsoft Learn — What's new in the .NET 8 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-8/runtime
- .NET Blog — Performance improvements in .NET 8: https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-8/
- BenchmarkDotNet — How it works: https://benchmarkdotnet.org/articles/guides/how-it-works.html
- Microsoft Learn — ReadyToRun deployment overview: https://learn.microsoft.com/en-us/dotnet/core/deploying/ready-to-run
- Microsoft Learn — Native AOT deployment: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/
- Microsoft Learn — Cross-compilation with Native AOT: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/cross-compile
- Microsoft Learn — ASP.NET Core support for Native AOT: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/native-aot
- Microsoft Learn — EF Core NativeAOT and precompiled queries: https://learn.microsoft.com/en-us/ef/core/performance/nativeaot-and-precompiled-queries
- Microsoft Learn — Source generation in System.Text.Json: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation
- Microsoft Learn — Reflection versus source generation in System.Text.Json: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/reflection-vs-source-generation
- Microsoft Learn — Assemblies in .NET: https://learn.microsoft.com/en-us/dotnet/standard/assembly/
- Microsoft Learn — Assembly names: https://learn.microsoft.com/en-us/dotnet/standard/assembly/names
- Microsoft Learn — Managed assembly loading algorithm: https://learn.microsoft.com/en-us/dotnet/core/dependency-loading/loading-managed
- Microsoft Learn — Default probing: https://learn.microsoft.com/en-us/dotnet/core/dependency-loading/default-probing
- Microsoft Learn — About AssemblyLoadContext: https://learn.microsoft.com/en-us/dotnet/core/dependency-loading/understanding-assemblyloadcontext
- Microsoft Learn — Assembly unloadability: https://learn.microsoft.com/en-us/dotnet/standard/assembly/unloadability
- Microsoft Learn — .NET Framework technologies unavailable on .NET: https://learn.microsoft.com/en-us/dotnet/core/porting/net-framework-tech-unavailable
- Microsoft Learn — SYSLIB0005: https://learn.microsoft.com/en-us/dotnet/fundamentals/syslib-diagnostics/syslib0005
- Microsoft Learn — NuGet dependency resolution: https://learn.microsoft.com/en-us/nuget/concepts/dependency-resolution
- Microsoft Learn — NuGet warning NU1605: https://learn.microsoft.com/en-us/nuget/reference/errors-and-warnings/nu1605
- Microsoft Learn — MissingMethodException: https://learn.microsoft.com/en-us/dotnet/api/system.missingmethodexception
- Microsoft Learn — Type.GetProperties: https://learn.microsoft.com/en-us/dotnet/api/system.type.getproperties
- Microsoft Learn — Type.GetProperty: https://learn.microsoft.com/en-us/dotnet/api/system.type.getproperty
- Microsoft Learn — PropertyInfo.GetValue: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.propertyinfo.getvalue
- Microsoft Learn — Application Parts in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/mvc/advanced/app-parts
- Microsoft Learn — Static constructors: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-constructors
- C# standard — Classes (static field initialization): https://raw.githubusercontent.com/dotnet/csharpstandard/standard-v7/standard/classes.md
- Microsoft Learn — C# language specification, Classes: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
- Microsoft Learn — TypeInitializationException: https://learn.microsoft.com/en-us/dotnet/api/system.typeinitializationexception
- Microsoft Learn — Dictionary\<TKey,TValue>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2
- Microsoft Learn — Dependency injection guidelines: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines
- Microsoft Learn — Environment.GetEnvironmentVariable: https://learn.microsoft.com/en-us/dotnet/api/system.environment.getenvironmentvariable
- Microsoft Learn — Uri constructor: https://learn.microsoft.com/en-us/dotnet/api/system.uri.-ctor
- Microsoft Learn — Options pattern in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/configuration/options
- Microsoft Learn — Options pattern in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/options
- Microsoft Learn — IStartupValidator.Validate: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.options.istartupvalidator.validate
- Microsoft Learn — OptionsBuilderExtensions.ValidateOnStart: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.optionsbuilderextensions.validateonstart
