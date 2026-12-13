---
publish: true
title: Generics
created: 2026-07-09
modified: 2026-12-13T14:51:01.550Z
published: 2026-12-13T14:51:01.550Z
tags:
  - csharp
  - generics
  - variance
  - equality
summary: Зачем generics вместо `object`, как компилятор выводит `T`, что дают constraints, как сравнивать значения `T`, covariance и contravariance и как на статике per closed type строят кэш.
status: done
order: 16
prereqs:
  - "[[Value vs Reference Types]]"
  - "[[Interfaces vs Abstract Classes]]"
---

> [!summary]
> Generics — типы и методы с параметром типа: компилятор проверяет типы, value types не упаковываются, runtime знает реальный `T`.
> Generic код компилируется для любого `T`, а ломается на конкретном: `==` сравнивает ссылки, а «общая» статика оказывается отдельной на каждый тип.

## Why Generics

Чем `List<Order>` лучше `ArrayList`, и что runtime знает о `T` — как в Java, ничего?

Generic тип или метод принимает тип как параметр: в `List<T>` вместо `T` подставляется `Order`. Что это даёт по сравнению с `ArrayList` и `object`:

- компилятор проверяет типы, и не нужны приведения в runtime с риском `InvalidCastException`;
- generic коллекции не упаковывают value types: `List<int>` хранит числа без boxing, см. [[Value vs Reference Types]].

В .NET нет type erasure, как в Java: runtime знает реальный `T`, его видно через `typeof(T)` и reflection.

Параметр типа у метода свой на каждый вызов. Параметр типа у класса один на экземпляр и на всё его состояние. Правило: если `T` нужен одной операции, пишут generic метод в обычном классе; если от `T` зависят поля, нужен generic тип.

## Type Inference

Почему `orders.MaxBy(o => o.Total)` компилируется без угловых скобок, а `JsonSerializer.Deserialize(json)` требует `<Order>`?

Type inference — компилятор сам подбирает аргументы типа по аргументам вызова, чтобы вы не писали `<Order>`. Из типа каждого аргумента он берёт кандидатов для `T` в типе соответствующего параметра. Потом фиксирует каждый `T`: выбирает один тип среди кандидатов. Нет кандидатов — вывод не удался.

Поэтому `T`, который стоит только в типе результата, вывести не из чего: аргументы не дают ему ни одного кандидата.

```csharp
string json = """{"Total":120.5}""";
var guess = Deserialize(json);        // ❌ ошибка компиляции: T есть только в типе результата
var order = Deserialize<Order>(json); // ✅ аргумент типа указан явно

static T Deserialize<T>(string json) => JsonSerializer.Deserialize<T>(json)!;
public sealed record Order(Guid Id, decimal Total);
```

Lambda выводится в два шага. Сначала фиксируются параметры типа, которые ни от чего не зависят: `TSource = Order` из `orders`. Потом компилятор знает тип параметра lambda и выводит `TKey` из её тела. У extension метода receiver участвует как первый аргумент, см. [[Extension Methods]].

```csharp
var top = orders.MaxBy(o => o.Total); // TSource = Order из orders, затем TKey = decimal из тела lambda
```

## Constraints

Зачем `where T : Entity`, что именно разрешает `new()`, и можно ли перегрузить `Save<T>` только по constraint?

Constraint (ограничение) сужает, какой `T` можно подставить. Без constraint компилятор знает о `T` только члены `object`. С constraint он разрешает члены указанного типа.

Репозиторий ищет по `Id`, потому что любой `T` — наследник `Entity`:

```csharp
public abstract class Entity { public Guid Id { get; init; } }
public sealed class InMemoryRepository<T> where T : Entity
{
    private readonly List<T> _items = [];
    public T? Find(Guid id) => _items.FirstOrDefault(e => e.Id == id); // e.Id доступен благодаря where T : Entity
}
```

Порядок записи фиксирован. Первым идёт одно из `struct`, `class`, `class?`, `notnull`, `unmanaged` или базовый класс, но не оба сразу. Исключение — `Enum`: `struct, Enum` разрешено, см. ниже. Дальше интерфейсы, потом `new()`, в самом конце `allows ref struct`.

| Constraint | Что можно делать с `T` внутри | Что нельзя подставить |
|---|---|---|
| `class` / `class?` | `as`, присвоить `null` (без constraint нельзя, только `default`) | value types. `class` в nullable context ждёт non-nullable тип; `Order?` даёт warning, не ошибку. `class?` принимает и `Order?` |
| `struct` | `T?` означает `Nullable<T>`; `new T()` доступен, `struct` уже включает `new()` | reference types и `int?`: nullable value type не проходит |
| `notnull` | ничего нового внутри; это обещание для nullable анализа | nullable типы, но нарушение — warning и только в nullable context |
| `unmanaged` | `sizeof(T)` и указатель на `T` в `unsafe` коде | struct, у которого на любом уровне вложенности есть reference поле. Включает `struct`, вместе с `struct` и `new()` не пишется |
| `new()` | `new T()` | abstract тип и тип без public конструктора без параметров |
| базовый класс / interface | члены этого типа | типы, которые от него не наследуют. `static abstract` члены — в [[Generic Math]] |
| `Enum` / `Delegate` | API `System.Enum` / `System.Delegate` | не-enum и не-delegate типы; но сам абстрактный `System.Enum` проходит |
| `allows ref struct` | принимает `Span<T>` и другие `ref struct`; зато `T` нельзя боксить и класть в `static` поле | ничего: это anti-constraint, он расширяет набор аргументов. С `class` не сочетается |
| `where T : U` | `T` как `U` | `T`, который не равен `U` и не наследует от него |

`new()` не позволяет передать аргументы конструктора. Если `Order` нужно создать с `customerId`, метод принимает фабрику `Func<Guid, T>` вместо `new()`. Roslyn всегда компилирует `new T()` в `Activator.CreateInstance<T>()`, и для struct тоже: у struct может быть свой конструктор без параметров, и его нужно вызвать.

`where T : Enum` пропускает и сам `System.Enum`: base class constraint допускает и сам базовый класс, и его потомков. `System.Enum` объявлен как класс, поэтому `struct, Enum` его отсекает и оставляет только настоящие enum.

```csharp
var status = ParseStatus<OrderStatus>("paid"); // OrderStatus.Paid
// ParseStatus<Order>("paid");                  // ❌ ошибка компиляции: Order не struct и не Enum

static TEnum ParseStatus<TEnum>(string value) where TEnum : struct, Enum =>
    Enum.Parse<TEnum>(value, ignoreCase: true);

public enum OrderStatus { Pending, Paid, Shipped }
```

Constraints не входят в сигнатуру метода. Поэтому `Save<T>(T item) where T : class` и `Save<T>(T item) where T : struct` в одном классе — ошибка компиляции. При выборе перегрузки constraints работают: с C# 7.3 кандидат, чьи аргументы типа не проходят constraints, выбывает из набора.

## Equality and default in Generic Code

В generic `IdempotencyCache<TKey>` нужно сравнить два ключа. `a == b` не компилируется, `a.Equals(b)` для struct идёт через `object`. Как правильно?

`default(T)` даёт `null` для reference type и значение со всеми полями по умолчанию для value type: `0` для `int`, `Guid.Empty` для `Guid`. Trade-off: проверка «значение не задано» через `default` для `int` ловит и настоящий `0`.

`==` для неограниченного `T` не компилируется: компилятор не знает, есть ли у аргумента такой оператор. Исключение — сравнение с `null`. Оно разрешено, а для value type аргумента всегда даёт `false`.

`where T : class` открывает `==`, но это сравнение ссылок. Даже у `string`, где `operator ==` перегружен, внутри generic кода сравнится identity. Причина: компилятор знает о `T` только «это reference type» и берёт `==`, общий для всех reference types.

Правильный путь — `EqualityComparer<T>.Default.Equals(a, b)`. Если `T` реализует `IEquatable<T>`, comparer вызывает типизированный `Equals(T)`, иначе override `Object.Equals`. Порядок выбора и свой `IEqualityComparer<T>` — в [[Equality and Hashing]].

```csharp
static bool SameKey<TKey>(TKey a, TKey b) => EqualityComparer<TKey>.Default.Equals(a, b);
// TKey = OrderId (readonly record struct, IEquatable<OrderId>) → Equals(OrderId)
// TKey = string → string.Equals: сравнение содержимого, а не ссылок
```

Публичный API лучше принимает `IEqualityComparer<T>?` и при `null` берёт `Default`. Так делает `Dictionary<TKey, TValue>`.

## Variance

Почему `List<Order>` нельзя передать туда, где ждут `List<object>`, а `IEnumerable<object>` можно?

Variance отвечает, можно ли подставить generic одного типа туда, где ждут generic другого. Generic variance появилась в C# 4:

- covariance (`out T`): последовательность `Order` можно использовать как последовательность `object`, потому что `T` только отдаётся наружу;
- contravariance (`in T`): обработчик `object` можно использовать как обработчик `Order`, потому что `T` только принимается.

`List<T>` invariant: он и читает, и пишет `T`. Если бы `List<Order>` был `List<object>`, в него можно было бы добавить `Customer`. Массивы ковариантны без этой защиты: каждую запись в массив reference types runtime проверяет при выполнении, см. [[Arrays and Iterators]].

Какие присваивания компилируются:

```csharp
IEnumerable<object> items = new List<Order>(); // ✅ IEnumerable<out T> ковариантен
Action<object> logAny = o => Console.WriteLine(o);
Action<Order> logOrder = logAny;               // ✅ Action<in T> контравариантен
List<object> list = new List<Order>();         // ❌ не компилируется: List<T> invariant
IEnumerable<object> ids = new List<int>();     // ❌ не компилируется: variance только для reference types
object[] orders = new Order[1];                // ✅ массивы ковариантны
orders[0] = new Customer();                    // компилируется, в runtime ArrayTypeMismatchException
```

Свой variant тип подчиняется трём правилам.

**Позиции.** `out T` стоит только в output позициях: тип результата метода или делегата. `in T` — только в input позициях: параметры. Нарушение — ошибка компиляции. Если бы `IOrderSource<out T>` принимал `T`, через переменную `IOrderSource<object>` в источник заказов попал бы `Customer`.

```csharp
IOrderHandler<OrderPlaced> handler = new AuditHandler(); // ✅ in TEvent: обработчик любого события годится для OrderPlaced
await handler.HandleAsync(new OrderPlaced(Guid.NewGuid()));

public interface IOrderHandler<in TEvent> { Task HandleAsync(TEvent orderEvent); }
public sealed class AuditHandler : IOrderHandler<OrderEvent>
{
    public Task HandleAsync(OrderEvent orderEvent) => Task.CompletedTask;
}
public abstract record OrderEvent(Guid OrderId);
public sealed record OrderPlaced(Guid OrderId) : OrderEvent(OrderId);
// public interface IOrderSource<out T> { void Add(T item); } // ❌ ошибка компиляции: out T в параметре
```

**Только reference types.** `IEnumerable<int>` не становится `IEnumerable<object>`. Reference conversion не создаёт объект, а только меняет статический тип ссылки. `int` → `object` — boxing, он создаёт новый объект.

**Только интерфейсы и делегаты**. `class Repository<out T>` не компилируется. Поэтому API отдают `IReadOnlyList<T>` или `IEnumerable<T>`, а не `List<T>`: вызывающий код получает covariance без усилий. Подробнее у делегатов — в [[Delegates and Events]].

## Generics at Runtime and Per-Type Caching

Как сделать кэш метаданных для `Order`, `Payment`, `Refund` без `ConcurrentDictionary<Type, …>`, и почему у `List<OrderId>` над своим struct свой код, а `List<Order>` делит код с `List<Payment>`?

`typeof(List<>)` — open generic type (generic type definition), `List<Order>` — closed. Экземпляр можно создать только у closed типа. API для перехода между ними — в [[Reflection]], регистрация open generic — в [[Dependency Injection]].

Runtime создаёт отдельную специализированную версию для каждого value type аргумента. Все reference type аргументы делят одну версию, потому что все ссылки одного размера. Значит, у `List<OrderId>` над вашим struct свой код: без boxing, но это ещё одна версия типа. Как это влияет на JIT и ReadyToRun — в [[CLR and JIT]].

Статика при этом не общая: у каждого закрытого типа свой набор static полей. Static constructor закрытого типа runtime выполняет не больше одного раза; в .NET (Core) это значит один раз за процесс.

На этом строят кэш на тип. Static generic класс — это словарь, где ключ — `T`, а поиск сделал runtime:

```csharp
string[] orderColumns = SchemaCache<Order>.Columns;     // не позже этой строки: инициализация SchemaCache<Order>, reflection по Order
string[] sameColumns = SchemaCache<Order>.Columns;      // просто чтение поля, reflection больше нет
string[] paymentColumns = SchemaCache<Payment>.Columns; // другой закрытый тип — своя инициализация

public static class SchemaCache<T>
{
    public static readonly string[] Columns = typeof(T).GetProperties().Select(p => p.Name).ToArray();
}
public sealed class Order { public Guid Id { get; init; } public decimal Total { get; init; } }
public sealed class Payment { public Guid Id { get; init; } public decimal Amount { get; init; } }
```

Поле `Columns` заполняется при инициализации закрытого типа, один раз на каждый `T`. Без static constructor runtime может инициализировать тип раньше первого обращения; подробнее — в [[Static Members and Type Initialization]]. Доступ — чтение static поля, без поиска по словарю. BCL использует тот же приём: в CoreCLR `EqualityComparer<T>.Default` — static auto-property, которое заполняет `Create()`, один comparer на `T`.

## Pitfalls & Trade-offs

1. **Статика в generic типе не общая.** `RateLimiter<TClient>` держит `static readonly SemaphoreSlim` на 10 мест, чтобы не превысить лимит провайдера. У `RateLimiter<CardClient>` и `RateLimiter<WalletClient>` свои семафоры, и провайдер получает 10 запросов на каждый закрытый тип. Так же `lock` по `static readonly object` в `Repository<T>` не мешает `Repository<Order>` и `Repository<Payment>` работать параллельно. Исправление: общее состояние — в non-generic классе, в generic типе остаётся только то, что честно зависит от `T`.
   ```csharp
   public sealed class RateLimiter<TClient>
   {
       private static readonly SemaphoreSlim Gate = new(10); // ❌ свой Gate у каждого закрытого RateLimiter<TClient>
   }
   public static class ProviderLimits
   {
       public static readonly SemaphoreSlim Gate = new(10);  // ✅ один семафор на процесс
   }
   ```
2. **Кэш через static generic класс.** Получаете чтение поля вместо поиска в словаре. Платите тремя вещами:
   - запись живёт до перезапуска процесса, из кода её не выгрузить;
   - ключ — только тип, известный при компиляции. Для `Type` из runtime нужен `MakeGenericType` или обычный словарь, а под Native AOT `typeof(SchemaCache<>).MakeGenericType(runtimeType)` даёт warning IL3050 при публикации;
   - если инициализатор `SchemaCache<Refund>` бросил исключение, каждое обращение к `SchemaCache<Refund>` даёт `TypeInitializationException` до перезапуска процесса. `SchemaCache<Order>` продолжает работать: каждый закрытый тип инициализируется отдельно.
3. **Generic над value types.** Получаете `Dictionary<OrderId, Order>` без boxing ключей. Платите отдельной версией кода на каждый struct аргумент, а под Native AOT инстанциация, которую компилятор не увидел, в runtime может быть недоступна ([[CLR and JIT]]).
4. **Комбинирование variant делегатов.** Variance разрешает присвоить `Action<OrderEvent>` переменной `Action<OrderPlaced>`, но `Delegate.Combine` и `+=` требуют точного совпадения типов. Компилятор пропускает код, а в runtime летит `ArgumentException`.
   ```csharp
   Action<OrderEvent> audit = e => Console.WriteLine($"audit {e.OrderId}");
   Action<OrderPlaced> notify = e => Console.WriteLine($"placed {e.OrderId}");
   notify += audit; // ❌ компилируется через variance, в runtime ArgumentException: типы делегатов разные
   ```

## In Production

`OrdersApi`, `PaymentService`, идемпотентность `POST /payments`. Клиент шлёт заголовок `Idempotency-Key`, повтор с тем же ключом не должен списать деньги второй раз. Helper написали generic, «для любых ключей»:

```csharp
// ❌ BAD
public sealed class IdempotencyCache<TKey> where TKey : class
{
    private readonly List<TKey> _recent = [];
    public bool IsDuplicate(TKey key) => _recent.Any(k => k == key); // для TKey : class это сравнение ссылок
    public void Remember(TKey key) => _recent.Add(key);
}
```

Как ломается:

1. `TKey = string`. Каждый запрос приносит ключ новой строкой, разобранной из HTTP-запроса. Две строки с одинаковым текстом — разные объекты.
2. `==` внутри generic кода выбран при компиляции по constraint `class`. Это сравнение ссылок, `string.operator ==` не вызывается.
3. Клиент не дождался ответа и повторил `POST /payments` с тем же ключом. `IsDuplicate` вернул `false`, платёж списан дважды.

Unit-тест передавал одинаковые литералы `"key-1"` из одной сборки. По спецификации такие литералы — один экземпляр строки, поэтому тест проходил. Симптом в production: двойные списания и жалобы клиентов, код ни разу не упал.

```csharp
// ✅ GOOD: равенство через comparer, поиск за O(1), безопасно при параллельных запросах
public sealed class IdempotencyCache<TKey>(IEqualityComparer<TKey>? comparer = null) where TKey : notnull
{
    private readonly ConcurrentDictionary<TKey, byte> _seen = new(comparer ?? EqualityComparer<TKey>.Default);
    public bool TryRemember(TKey key) => _seen.TryAdd(key, 0); // false — ключ уже был, это повтор
}
```

Для `string` `EqualityComparer<string>.Default` сравнивает содержимое. Constraint `class` убран: он давал только ложный `==`; `notnull` требует `ConcurrentDictionary`. Второй баг BAD-версии — гонка: два параллельных повтора проходят `IsDuplicate` до `Remember`, а `List<T>` не потокобезопасен. `TryAdd` проверяет и запоминает ключ одной атомарной операцией. Правило: в generic коде `==` на `T` не пишут, равенство идёт через comparer.

В проде ключи хранят с TTL в общем хранилище (Redis, unique index в БД); пример показывает только равенство ключей.

## Questions

> [!qard]- Зачем generics вместо `object`, и чем generics в .NET отличаются от Java?
> Компилятор проверяет типы: нет приведений и `InvalidCastException` в runtime. Generic коллекции хранят value types без boxing.
> Generics в .NET не стираются: runtime знает реальный `T`, `typeof(T)` и reflection его видят. Цена: у каждого value type аргумента своя версия кода.

> [!qard]- Почему компилятор выводит `T` в `orders.MaxBy(o => o.Total)`, но не в `Deserialize<T>(json)`?
> Вывод идёт от аргументов: каждый аргумент даёт кандидатов для `T` в типе своего параметра, потом компилятор фиксирует `T` из кандидатов.
> У `Deserialize` `T` есть только в результате, кандидатов нет — ошибка компиляции, пишут `<Order>`. В `MaxBy` сначала фиксируется `TSource = Order` из receiver, потом из тела lambda выводится `TKey`.

> [!qard]- Что разрешает внутри метода каждый из `new()`, `struct`, `class`, `unmanaged`, `notnull`, `Enum`? Можно ли перегрузить метод только по constraint?
> Без constraint доступны только члены `object`. `new()` — `new T()` без аргументов (Roslyn вызывает `Activator.CreateInstance<T>()`). `struct` — `T?` как `Nullable<T>`. `class` — `as` и `null`, но `==` сравнивает ссылки. `unmanaged` — `sizeof(T)` и указатели. `notnull` даёт только warnings. `Enum` без `struct` пропускает сам `System.Enum`.
> Перегрузить только по constraint нельзя: constraints не входят в сигнатуру. С C# 7.3 кандидат с невыполненными constraints выбывает из overload resolution.

> [!qard]- Как сравнить два значения `T` в generic коде, и почему `==` при `where T : class` опасен?
> Через `EqualityComparer<T>.Default.Equals(a, b)` или принятый в конструкторе `IEqualityComparer<T>?`, как у `Dictionary`. Без constraint `==` не компилируется. С `class` компилируется, но оператор выбран при компиляции для любого reference type, поэтому это сравнение ссылок даже для `string`. Две одинаковые строки из разных запросов окажутся «разными» ключами.

> [!qard]- Что такое covariance и contravariance, и почему `List<string>` нельзя присвоить в `List<object>`?
> Covariance (`out T`): `IEnumerable<string>` работает как `IEnumerable<object>`, `T` только отдаётся. Contravariance (`in T`): `Action<object>` работает как `Action<string>`, `T` только принимается.
> Только у generic интерфейсов и делегатов и только для reference type аргументов: `int` → `object` — boxing, а не reference conversion. `List<T>` и читает, и пишет `T`, иначе в `List<string>` попал бы `Order`.
> Массивы ковариантны без этой защиты: ошибка всплывает в runtime как `ArrayTypeMismatchException`.

> [!qard]- Как runtime исполняет `List<int>`, `List<OrderId>` и `List<Order>`, и как на статике per closed type строят кэш? Чем за это платят?
> Для каждого value type аргумента — своя специализированная версия, все reference types делят одну. Но статика своя у каждого закрытого типа: `Repository<Order>` и `Repository<Payment>` делят код, а не static поля.
> Поэтому `SchemaCache<T>` со `static readonly` полем — кэш без словаря: runtime инициализирует каждый закрытый тип не больше одного раза. Так устроен `EqualityComparer<T>.Default` в CoreCLR.
> Цена: ключ только тип времени компиляции, запись живёт до перезапуска процесса, сбой инициализатора ломает этот закрытый тип до перезапуска.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком.
- [[Generic Math]] — `static abstract` члены, `INumber<T>`, `IParsable<T>`.
- [[Interfaces vs Abstract Classes]] — interface как constraint.
- [[Value vs Reference Types]] — boxing, constrained call без boxing.
- [[Equality and Hashing]] — как `EqualityComparer<T>.Default` выбирает `Equals`, свой `IEqualityComparer<T>`.
- [[Arrays and Iterators]] — ковариантность массивов.
- [[Static Members and Type Initialization]] — когда выполняется инициализатор типа, `beforefieldinit`, `TypeInitializationException`.
- [[Reflection]] — `GetGenericTypeDefinition`, `MakeGenericType`, IL3050.
- [[Dependency Injection]] — регистрация open generic.
- [[Extension Methods]] — receiver как первый аргумент при выводе типов.
- [[Spans]] — `ref struct` и `allows ref struct`.
- [[CLR and JIT]] — инстанциации над struct, ReadyToRun и Native AOT.
- [[Delegates and Events]] — основы делегатов и variance у делегатов.
- [[Nullable Reference Types]] — `class?`, `notnull` и `T?` в nullable context.

## References

- Microsoft Learn — Generic types (C# fundamentals): https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/types/generics
- Microsoft Learn — Generics in .NET: https://learn.microsoft.com/en-us/dotnet/standard/generics/
- Microsoft Learn — Generic methods: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/generic-methods
- Microsoft Learn — C# specification, Expressions (type inference): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Enumerable.MaxBy: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.maxby
- Microsoft Learn — Constraints on type parameters: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/constraints-on-type-parameters
- Microsoft Learn — where (generic type constraint): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/where-generic-type-constraint
- C# standard — Basic concepts (signatures): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/basic-concepts.md
- csharplang proposal — Improved overload candidates (C# 7.3): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-7.3/improved-overload-candidates.md
- Roslyn source — LocalRewriter\_ObjectCreationExpression.cs: https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Lowering/LocalRewriter/LocalRewriter\_ObjectCreationExpression.cs
- csharplang proposal — Parameterless struct constructors (C# 10): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/parameterless-struct-constructors.md
- Microsoft Learn — Default values of C# types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/default-values
- Microsoft Learn — EqualityComparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default
- C# standard — Lexical structure (string literals): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/lexical-structure.md
- Microsoft Learn — String.Intern: https://learn.microsoft.com/en-us/dotnet/api/system.string.intern
- Microsoft Learn — The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Covariance and contravariance in generics: https://learn.microsoft.com/en-us/dotnet/standard/generics/covariance-and-contravariance
- Microsoft Learn — Variance in generic interfaces: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/concepts/covariance-contravariance/variance-in-generic-interfaces
- C# standard — Interfaces (variance safety, variance conversion): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/interfaces.md
- Microsoft Learn — C# specification, Arrays (array covariance): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/arrays
- Microsoft Learn — Delegate.Combine: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.combine
- Microsoft Learn — Generics in the runtime: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/generics-in-the-run-time
- Microsoft Learn — Reflection and generic types: https://learn.microsoft.com/en-us/dotnet/fundamentals/reflection/reflection-and-generic-types
- Microsoft Learn — static modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/static
- C# standard — Classes (static fields, static constructors): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/classes.md
- Microsoft Learn — .NET Framework technologies unavailable on .NET (app domains): https://learn.microsoft.com/en-us/dotnet/core/porting/net-framework-tech-unavailable
- Microsoft Learn — Static constructors: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-constructors
- Microsoft Learn — TypeInitializationException: https://learn.microsoft.com/en-us/dotnet/api/system.typeinitializationexception
- .NET runtime source — EqualityComparer.CoreCLR.cs: https://github.com/dotnet/runtime/blob/main/src/coreclr/System.Private.CoreLib/src/System/Collections/Generic/EqualityComparer.CoreCLR.cs
- Microsoft Learn — IL3050: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/warnings/il3050
- Microsoft Learn — Intrinsic APIs marked RequiresDynamicCode: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/intrinsic-requiresdynamiccode-apis
