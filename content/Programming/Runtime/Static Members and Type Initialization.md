---
publish: true
title: Static Members and Type Initialization
created: 2026-12-06
modified: 2026-12-08T14:13:58.371Z
published: 2026-12-08T14:13:58.371Z
tags:
  - clr
  - type-initialization
  - singleton
  - thread-safety
summary: Когда runtime инициализирует static-поля, что меняет флаг beforefieldinit, в каком порядке идут инициализаторы и конструкторы, как сделать потокобезопасный singleton и почему static-конструктор может повесить сервис.
status: done
order: 11
prereqs:
  - "[[CLR Execution]]"
  - "[[Multithreading]]"
---

> [!summary]
> Основу разбирает [[CLR Execution]]: static-конструктор выполняется один раз, под блокировкой своего типа, а после исключения тип остаётся сломанным до перезапуска процесса.
> Эта заметка идёт глубже: когда именно runtime инициализирует тип, в каком порядке идут инициализаторы и конструкторы, как написать singleton на `Lazy<T>`, чем ломается `[ThreadStatic]` и как static-конструктор вешает сервис без единого `lock`.
> Такие баги проявляются только на первом запросе или только под нагрузкой.

## Timing and beforefieldinit

Static-класс без static-конструктора: в какой момент выполнится инициализатор его поля?

Runtime инициализирует тип один раз, до первого использования (см. [[CLR Execution]]). Но «до первого использования» бывает двух видов. Какой из них сработает, решает одно: есть ли у типа явный static-конструктор.

`beforefieldinit` — флаг в IL-описании типа. Компилятор C# ставит его, когда все static-поля инициализированы при объявлении, а явного static-конструктора нет. Флаг разрешает runtime выполнить инициализацию в любой момент до первого обращения к static **полю**.

- **Есть явный static-конструктор, флага нет.** Такую семантику называют precise, точной. Инициализацию запускает создание первого экземпляра или первое обращение к **любому** static-члену, в том числе к static-методу.
- **Static-конструктора нет, флаг есть.** Инициализаторы выполняются до первого использования static-поля, а точный момент выбирает реализация. Вызов static-метода или конструктора экземпляра инициализацию не гарантирует. Поэтому код не должен зависеть от точного момента инициализации.

```csharp
VatRules.Describe(); // поле не трогаем: инициализация VatRules не обязана выполниться
FeeRules.Describe(); // явный static-конструктор: FeeRules инициализируется до этого вызова

public static class VatRules // IL: .class ... beforefieldinit VatRules
{
    public static readonly decimal Rate = 0.20m;
    public static string Describe() => "VAT";
}

public static class FeeRules // IL: .class ... FeeRules — флага beforefieldinit больше нет
{
    public static readonly decimal Rate = 1.50m;
    static FeeRules() { } // пустой, но меняет момент инициализации
    public static string Describe() => "Service fee";
}
```

Зачем нужен флаг. С явным static-конструктором JIT добавляет в каждый static-метод и конструктор экземпляра проверку «static-конструктор уже выполнен?». С `beforefieldinit` эти проверки чаще всего не добавляются. Поэтому документация говорит, что явный static-конструктор ограничивает оптимизации runtime.

Пустой static-конструктор — классический приём для singleton, который держит дорогой ресурс. Без него runtime вправе создать ресурс в любой момент до первого обращения к полю, даже если этот код потом не понадобится. С ним ресурс создаётся только при первом обращении к классу.

## Initialization Order

В каком порядке выполнятся static и instance инициализаторы и конструкторы при `new` наследника?

Внутри одного типа static-поля сначала получают значения по умолчанию, а потом инициализаторы выполняются в порядке текста. Поэтому поле, которое читает поле, объявленное ниже, видит `0` или `null` (Pitfall 1).

Возьмём `new PaymentOrder()`, где `PaymentOrder : Order`, и у обоих классов есть static-конструктор. Static-часть каждый тип проходит отдельно, по своему триггеру:

1. `new PaymentOrder()` запускает инициализацию `PaymentOrder`: его static field initializers, сразу за ними его static-конструктор.
2. Инициализация `PaymentOrder` не запускает инициализацию `Order`: по правилам CLI инициализатор типа не вызывает инициализатор базового типа. Static-конструкторы не наследуются.
3. `Order` инициализируется по своему триггеру. При точной семантике это первый вызов любого метода `Order`, здесь — вызов базового конструктора через `base()`.

Документация C# прямо говорит, что порядок static-конструкторов в иерархии «isn't specified». Поэтому код не должен зависеть от того, чей static-конструктор выполнится первым.

Потом instance-часть. Instance field initializers — присваивания, которые выполняются в порядке текста сразу на входе в конструктор, до неявного вызова конструктора базового класса. Поэтому initializers `PaymentOrder` выполняются раньше любого кода `Order`. Затем вызов `base()` входит в конструктор `Order`, там то же правило: его initializers, потом его тело. Последним выполняется тело конструктора `PaymentOrder`.

```csharp
var order = new PaymentOrder(); // печатает строки в порядке номеров 1–4

public class Order
{
    private readonly string _audit = InitLog.Write("2. Order: field initializer");
    public Order() => InitLog.Write("3. Order: ctor body");
}

public sealed class PaymentOrder : Order
{
    private readonly string _paymentAudit = InitLog.Write("1. PaymentOrder: field initializer"); // до base()
    public PaymentOrder() => InitLog.Write("4. PaymentOrder: ctor body");
}

public static class InitLog { public static string Write(string step) { Console.WriteLine(step); return step; } }
```

Цикл между двумя типами на одном потоке не вешает программу. Пример из спецификации C#: static-конструктор класса `A` пишет `X = B.Y + 1`, а у класса `B` есть initializer `Y = A.X + 1` и пустой static-конструктор:

1. `Main` объявлен в `B`, а у `B` явный static-конструктор, поэтому вызов `Main` сначала инициализирует `B`: выполняется initializer `B.Y`. Он читает `A.X`, и это запускает static-конструктор `A`.
2. Static-конструктор `A` читает `B.Y`, которое ещё равно `0`, и записывает `X = 1`.
3. Initializer `B.Y` получает `Y = 2`. Программа печатает `X = 1, Y = 2`, без исключения: `A` просто увидел `B.Y` в значении по умолчанию.

## Lazy Initialization and Singletons

Как написать потокобезопасный singleton в C#, и зачем там `Lazy<T>`?

`Singleton` — класс, у которого на весь процесс ровно один экземпляр. Здесь речь о самом паттерне в языке. В ASP.NET Core обычно не пишут static-singleton, а регистрируют сервис через `AddSingleton`: документация советует singleton-сервисы вместо static-состояния. Подробнее в [[Dependency Injection]].

| Вариант | Thread-safe | Ленивый | Чем платим |
|---|---|---|---|
| `s_instance ??= new()` | нет | да | два потока создают два объекта |
| `lock` с двойной проверкой (double-checked locking): проверить `null`, взять `lock`, проверить ещё раз | да | да | ручной код; документация советует `Lazy<T>` вместо самописной ленивой инициализации |
| `static readonly Instance = new()` | да, через блокировку инициализации типа | с `beforefieldinit` момент выбирает runtime; с пустым static-конструктором точно | исключение в конструкторе даёт `TypeInitializationException` |
| `Lazy<T>` | да, по умолчанию | да, при первом `.Value` | исключение фабрики кэшируется |

`Lazy<T>` принимает фабрику `Func<T>` и вызывает её при первом чтении `.Value`. Режим задаёт `LazyThreadSafetyMode`:

- `ExecutionAndPublication` — блокировка гарантирует, что фабрику выполнит только один поток. Это режим по умолчанию, в том числе для `new Lazy<T>(Func<T>)`.
- `PublicationOnly` — фабрику могут выполнить несколько потоков сразу. Значение задаёт тот, кто закончил первым, остальные созданные объекты выбрасываются.
- `None` — без потокобезопасности: при доступе из нескольких потоков поведение не определено.

Как это ломается. В режиме `ExecutionAndPublication` с фабрикой исключение из фабрики кэшируется, и каждый следующий `.Value` бросает его снова. Это тот же «сломан до перезапуска», что и у `TypeInitializationException`. `PublicationOnly` исключения не кэширует: следующий `.Value` снова запускает фабрику. Кэш через `Lazy<T>` в `ConcurrentDictionary` разобран в [[Multithreading]].

```csharp
public sealed class OrderNumberGenerator
{
    // ❌ BAD: два запроса одновременно видят null и создают два генератора: номера заказов повторяются
    private static OrderNumberGenerator? s_unsafeInstance;
    public static OrderNumberGenerator UnsafeInstance => s_unsafeInstance ??= new();

    // ✅ GOOD: фабрику выполнит только один поток, при первом .Value
    private static readonly Lazy<OrderNumberGenerator> s_instance = new(() => new OrderNumberGenerator());
    public static OrderNumberGenerator Instance => s_instance.Value;
    private OrderNumberGenerator() { }
}
```

## Thread-Local Statics

Как дать каждому потоку свою копию static поля, и почему `[ThreadStatic]` с инициализатором ломается?

`[ThreadStatic]` — атрибут на static-поле. У каждого потока своя копия поля, и потоки читают и пишут её независимо.

Как ломается инициализатор:

1. У поля есть initializer: `[ThreadStatic] private static StringBuilder? t_buffer = new();`
2. Initializer — часть инициализации типа. Она выполняется один раз и поэтому затрагивает только один поток.
3. `StringBuilder` получает только поток, который выполнил инициализацию типа. На остальных потоках поле равно `null`, и первый `t_buffer.Append(...)` бросает `NullReferenceException`.

Документация прямо говорит: не задавайте начальное значение полям с `[ThreadStatic]`. Исправлений два. Первое: проверять поле при каждом использовании, `t_buffer ??= new()`. Второе: `ThreadLocal<T>` с фабрикой. Фабрика выполняется отдельно на каждом потоке, который читает `.Value`.

```csharp
public static class InvoiceFormatter
{
    // ❌ BAD: инициализатор выполнится только на потоке, который инициализировал тип; на остальных null
    [ThreadStatic] private static StringBuilder? t_buffer = new();

    // ✅ GOOD: фабрика выполнится отдельно на каждом потоке, который читает .Value
    private static readonly ThreadLocal<StringBuilder> s_buffer = new(() => new StringBuilder());
    public static string FormatLine(string sku, int quantity, decimal price) =>
        s_buffer.Value.Clear().Append(sku).Append(" x ").Append(quantity).Append(" = ").Append(quantity * price).ToString();
}
```

В веб-сервисе значение привязано к потоку, а не к запросу. ASP.NET Core выполняет код приложения на обычных потоках Thread Pool. Значит, то, что запрос записал в `[ThreadStatic]` поле, остаётся на потоке и после конца запроса, а после `await` сам запрос может продолжиться на другом потоке и своего значения не увидеть. Для данных одного запроса есть `AsyncLocal<T>`: его значение переходит через `await` вместе с асинхронным вызовом, а не остаётся на потоке (см. [[Threads and the Thread Pool]]).

Где `[ThreadStatic]` и `ThreadLocal<T>` уместны: кэш вспомогательного объекта, который нельзя делить между потоками, как `StringBuilder` выше. Для случайных чисел такой кэш не нужен: `Random.Shared` (.NET 6+) потокобезопасен и работает с любого потока.

## Deadlocks in Type Initialization

Почему сервис зависает на первом запросе, если в коде нет ни одного `lock`?

`Deadlock` — взаимная блокировка: два потока ждут друг друга, и оба висят навсегда. Runtime вызывает static-конструктор внутри блокировки, своей для каждого типа. Назовём её init lock. Поток, который выполняет static-конструктор, держит её, и другой поток, которому нужна инициализация этого типа, упирается в тот же init lock.

Как получается deadlock:

1. Поток A первым обращается к `CurrencyRates` и начинает static-конструктор. Init lock типа у потока A.
2. Static-конструктор блокирует поток A и ждёт работу на другом потоке: `Task.Wait()` или `.GetAwaiter().GetResult()`.
3. Эта работа выполняется на потоке B и обращается к static-члену `CurrencyRates`. С явным static-конструктором для этого нужна инициализация типа, даже если член — static-метод. Поток B ждёт init lock, который держит поток A.
4. Поток A ждёт задачу потока B, поток B ждёт init lock потока A. Исключения нет, запрос просто висит.

Спецификация CLI, в цитате .NET Blog, говорит: инициализация типа сама по себе deadlock не создаёт, если код из инициализатора не вызывает блокирующих операций. Отсюда правило документации: не блокируйте текущий поток в static-конструкторах и инициализаторах. Нельзя ждать задачи, потоки, wait handles и events, брать блокировки и запускать блокирующие параллельные операции вроде `Parallel.For`, `Parallel.Invoke` и PLINQ.

## Pitfalls & Trade-offs

1. **Поле читает поле, объявленное ниже.** Initializers выполняются в порядке текста, а до них все static-поля равны значениям по умолчанию. Исключения нет: `VatOn100` тихо получает `0`. Решение: переставить поля или считать значение в одном месте.

   ```csharp
   public static readonly decimal VatOn100 = 100m * Rate; // ❌ Rate здесь ещё 0, VatOn100 == 0
   public static readonly decimal Rate = 0.20m;
   ```

2. **Static-конструктор «просто для логирования».** Пустой или логирующий static-конструктор убирает `beforefieldinit`. Теперь инициализацию запускает любое обращение к static-члену, а JIT добавляет проверки инициализации в static-методы и конструкторы. Выигрыш: момент инициализации точный и предсказуемый. Цена: runtime меньше может оптимизировать.

3. **`Lazy<T>` как «защита» от сбоев инициализации.** Курсы валют грузятся в `Lazy<T>` с фабрикой в режиме по умолчанию. Один неудачный вызов API курсов кэширует исключение, и `.Value` бросает его до перезапуска. `PublicationOnly` даёт повтор на следующем `.Value`. Цена: фабрику могут выполнить несколько потоков параллельно, поэтому её двойной запуск должен быть безопасен.

4. **`[ThreadStatic]` состояние между запросами.** Middleware кладёт id клиента в `[ThreadStatic]` поле, чтобы писать его в логи. Значение привязано к потоку, а не к запросу. Запрос, который пропустил запись в поле, пишет в логи id клиента из прошлого запроса на этом потоке. Решение: передавать id явно или через scoped-сервис DI.

## In Production

`OrdersApi` пересчитывает платежи в EUR. Static-класс `CurrencyRates` синхронно грузит курсы в static-конструкторе, а после `await` вызывает свой static-метод `Normalize`.

```csharp
public static class CurrencyRates
{
    private static readonly Dictionary<string, decimal> s_rates;
    // ❌ BAD: поток держит init lock типа и ждёт задачу, которой нужен тот же init lock
    static CurrencyRates() => s_rates = LoadAsync().GetAwaiter().GetResult();
    public static decimal ToEur(string currency, decimal amount) => amount * s_rates[Normalize(currency)];
    public static string Normalize(string code) => code.Trim().ToUpperInvariant();

    private static async Task<Dictionary<string, decimal>> LoadAsync() =>
        (await new RatesApiClient().GetRatesAsync()) // HTTP-запрос к API курсов
            .ToDictionary(p => Normalize(p.Key), p => p.Value); // продолжение ждёт init lock
}
```

1. Первый платёж обращается к `CurrencyRates`. Его поток берёт init lock типа и блокируется на `GetResult()`.
2. Приходит ответ API курсов. В ASP.NET Core нет `SynchronizationContext`, поэтому продолжение `LoadAsync` не отправляется в заблокированный поток. Его выполняет другой поток пула.
3. Продолжение вызывает `Normalize`. У типа явный static-конструктор, поэтому даже вызов static-метода требует инициализации. Поток пула ждёт init lock потока платежа.
4. Поток платежа ждёт задачу, поток пула ждёт init lock. Каждый следующий платёж тоже обращается к `CurrencyRates` и тоже встаёт в ожидание.

Симптом: платежи висят до таймаута клиента, в логах ни одного исключения. Каждый новый платёж блокирует ещё один поток пула, а много заблокированных потоков ведут к thread pool starvation: пулу не хватает свободных потоков, и тормозят все endpoints. В дампе `dotnet-dump analyze` команда `clrstack -all` показывает managed-стек каждого потока, и по нему видно, где поток заблокирован.

Исправление: никакого I/O в static-инициализации. `CurrencyRates` становится singleton-сервисом: DI вызывает его фабрику, как и static-конструктор, один раз и на одном потоке. DI не создаёт сервисы асинхронно, поэтому сервис получают синхронно и потом вызывают его `LoadAsync`. Это делается один раз в `Program.cs`, до `app.Run()`, и сбой загрузки виден при деплое, а не на платежах.

```csharp
public sealed class CurrencyRates(RatesApiClient api)
{
    private Dictionary<string, decimal> _rates = new();
    public async Task LoadAsync() =>
        _rates = (await api.GetRatesAsync()).ToDictionary(p => Normalize(p.Key), p => p.Value);
    public decimal ToEur(string currency, decimal amount) => amount * _rates[Normalize(currency)];
    private static string Normalize(string code) => code.Trim().ToUpperInvariant();
}

// Program.cs
builder.Services.AddSingleton<RatesApiClient>();
builder.Services.AddSingleton<CurrencyRates>();
var app = builder.Build();
await app.Services.GetRequiredService<CurrencyRates>().LoadAsync(); // ✅ ошибка загрузки роняет старт, а не платежи
app.Run();
```

## Questions

> [!qard]- Что такое `beforefieldinit`, и когда выполнится инициализатор static поля, если static-конструктора нет?
> Это флаг типа в IL. Компилятор C# ставит его, когда static-поля инициализированы при объявлении, а явного static-конструктора нет.
> С флагом runtime может выполнить инициализацию в любой момент до первого обращения к static-полю; вызов static-метода её не гарантирует. Без флага (есть явный static-конструктор) инициализацию запускает первый экземпляр или первое обращение к любому static-члену.
> Флаг позволяет JIT не вставлять проверку инициализации в каждый метод. Пустой static-конструктор даёт точный момент инициализации ценой этих оптимизаций.

> [!qard]- В каком порядке выполняются static и instance инициализаторы и конструкторы при создании объекта наследника?
> Static-часть у каждого типа своя: initializers типа выполняются сразу перед его static-конструктором, а инициализация наследника не запускает инициализацию базового типа. Порядок static-конструкторов в иерархии документация называет неспецифицированным, поэтому на него не опираются.
> Потом instance-часть: field initializers наследника выполняются на входе в его конструктор, до вызова `base()`. Затем initializers и тело базового конструктора, и в конце тело конструктора наследника.
> Ловушка: field initializer наследника выполняется раньше любого кода базового класса.

> [!qard]- Как реализовать потокобезопасный singleton в C#, и какие у вариантов недостатки?
> Проще всего `static readonly Instance = new()` или `Lazy<T>`. В ASP.NET Core вместо этого обычно регистрируют сервис через `AddSingleton`.
> `static readonly` потокобезопасен за счёт блокировки инициализации типа, но с `beforefieldinit` момент создания выбирает runtime. `Lazy<T>` создаёт объект при первом `.Value`, и в режиме по умолчанию фабрику выполняет только один поток. Ручной `??=` не потокобезопасен.
> Цена `Lazy<T>` по умолчанию: исключение фабрики кэшируется навсегда. `PublicationOnly` даёт повтор, но фабрика может выполниться несколько раз параллельно.

> [!qard]- Может ли static-конструктор привести к deadlock? Как это происходит и как избежать?
> Да. Runtime выполняет static-конструктор под блокировкой своего типа.
> Если static-конструктор синхронно ждёт задачу (`.GetAwaiter().GetResult()`), а код задачи на другом потоке обращается к тому же типу, этот поток ждёт блокировку инициализации. Потоки ждут друг друга, исключения нет, запросы висят.
> Правило документации: не блокировать поток в static-конструкторах и инициализаторах. I/O переносят в singleton-сервис, который загружается асинхронно при старте.

## Related

- [[CLR Execution]] — хаб: static-конструктор, `TypeInitializationException`, `beforefieldinit` коротко.
- [[Dependency Injection]] — singleton-сервисы вместо static-состояния.
- [[Multithreading]] — синхронизация общего состояния, `Lazy<T>` в `ConcurrentDictionary`.
- [[Threads and the Thread Pool]] — как пул переиспользует потоки.
- [[SynchronizationContext and ConfigureAwait]] — продолжения после `await`, `AsyncLocal<T>`.
- [[Const vs Readonly|const vs readonly]] — `static readonly` против `const`.
- [[Memory Leaks]] — static-поля как GC roots.

## References

- Microsoft Learn — Static constructors: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-constructors
- Microsoft Learn — CA1810: Initialize reference type static fields inline: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1810
- C# standard (v7) — Classes: https://raw.githubusercontent.com/dotnet/csharpstandard/standard-v7/standard/classes.md
- Microsoft Learn archive — JIT compiler and type constructors (.cctors): https://learn.microsoft.com/en-us/archive/blogs/davidnotario/jit-compiler-and-type-constructors-cctors
- dotnet/runtime — issue 13036: https://github.com/dotnet/runtime/issues/13036
- Microsoft Learn — Lazy initialization: https://learn.microsoft.com/en-us/dotnet/framework/performance/lazy-initialization
- Microsoft Learn — LazyThreadSafetyMode: https://learn.microsoft.com/en-us/dotnet/api/system.threading.lazythreadsafetymode
- Microsoft Learn — Dependency injection guidelines: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines
- Microsoft Learn — ThreadStaticAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.threadstaticattribute
- Microsoft Learn — ThreadLocal<T>: https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadlocal-1
- Microsoft Learn — Random.Shared: https://learn.microsoft.com/en-us/dotnet/api/system.random.shared
- Microsoft Learn — ASP.NET Core best practices: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices
- .NET Blog — ConfigureAwait FAQ: https://devblogs.microsoft.com/dotnet/configureawait-faq/
- .NET Blog — Static constructor deadlocks: https://devblogs.microsoft.com/dotnet/static-constructor-deadlocks/
- Microsoft Learn — WebApplication.Services: https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.builder.webapplication.services
- Microsoft Learn — dotnet-dump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-dump
