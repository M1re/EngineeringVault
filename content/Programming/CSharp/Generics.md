---
publish: true
title: Generics
created: 2026-07-09
modified: 2026-12-08T14:13:58.368Z
published: 2026-12-08T14:13:58.368Z
tags:
  - csharp
  - generics
  - equality
summary: "Что спрашивают о generics после основ: как компилятор выводит аргументы типа, что разрешает каждый constraint, как сравнивать значения T, как объявить свой variant интерфейс и как на статике per closed type строят кэш."
status: done
order: 18
prereqs:
  - "[[CSharp Type System]]"
  - "[[Interfaces vs Abstract Classes]]"
---

> [!summary]
> Основы (зачем generics, список constraints, общий код для reference types и отдельный для value types, статика у каждого закрытого типа, variance на `IEnumerable<T>` / `Action<T>`, `List<T>` invariant, массивы) — в hub [[CSharp Type System|C# Type System]]. Generic math и `static abstract` — в [[Interfaces vs Abstract Classes]]. Constrained call без boxing — в [[Value vs Reference Types]]. Эта заметка — про то, что спрашивают после основ: как компилятор выводит `T`, что разрешает каждый constraint, как сравнивать `T`, как объявить свой variant интерфейс и как на generics строят кэш.
> Generic код компилируется для любого `T`, а ломается на конкретном: `==` сравнивает ссылки, а «общая» статика оказывается отдельной на каждый тип.

## Generic Methods and Type Inference

Почему `orders.MaxBy(o => o.Total)` компилируется без угловых скобок, а `JsonSerializer.Deserialize(json)` требует `<Order>`?

Сначала выбор между generic методом и generic типом. Параметр типа у метода свой на каждый вызов. Параметр типа у класса один на экземпляр и на всё его состояние. Правило: если `T` нужен одной операции, пишут generic метод в обычном классе; если от `T` зависят поля, нужен generic тип.

Type inference — компилятор сам подбирает аргументы типа по аргументам вызова, чтобы вы не писали `<Order>`. Он смотрит только на типы аргументов метода. Не участвуют:

- тип возвращаемого значения: если `T` стоит только в результате, вывести его не из чего;
- constraints: у `Process<TList, TItem>(TList list) where TList : IEnumerable<TItem>` для `TList` кандидат есть, для `TItem` — ни одного, и вывод падает целиком (CS0411).

Когда вывод не удался, компилятор выдаёт CS0411: «The type arguments for method … cannot be inferred from the usage».

```csharp
string json = """{"Total":120.5}""";
var guess = Deserialize(json);        // ❌ CS0411: T есть только в типе результата
var order = Deserialize<Order>(json); // ✅ аргумент типа указан явно

static T Deserialize<T>(string json) => JsonSerializer.Deserialize<T>(json)!;
public sealed record Order(Guid Id, decimal Total);
```

Четыре правила generics:

1. **Всё или ничего.** Либо компилятор выводит все аргументы типа, либо вы пишете все. Указать `<Order>` и оставить второй аргумент на вывод нельзя. До C# 15 включительно это не менялось.
2. **Несколько кандидатов на один `T`.** `Pick(priorityOrder, order)` даёт два кандидата: `PriorityOrder` и `Order`. Компилятор берёт тот, к которому неявно приводятся все остальные, то есть `T = Order`. Общую базу, которой нет среди кандидатов, он не придумывает; нет подходящего кандидата — вывод не удался.
3. **Lambda выводится в два шага.** Сначала фиксируются параметры типа, которые ни от чего не зависят: `TSource = Order` из `orders`. Потом компилятор знает тип параметра lambda и выводит `TKey` из её тела. У extension метода receiver участвует как первый аргумент, см. [[Extension Methods]].
   `var top = orders.MaxBy(o => o.Total); // TSource = Order из orders, затем TKey = decimal из тела lambda`
4. **Конструктор не выводит аргументы типа.** `new KeyValuePair(orderId, order)` не компилируется, поэтому в BCL есть non-generic static классы `KeyValuePair` и `Tuple` с generic методом `Create`: `KeyValuePair.Create(orderId, order)` выводит оба аргумента типа, потому что у метода вывод работает. До C# 15 включительно это так; в csharplang есть предложение вывода для конструкторов.

Вывод выполняется до overload resolution. Перегрузка, для которой вывод не удался, просто не участвует в выборе.

## Constraints in Depth

Что именно разрешает `where T : new()`, чем `where T : struct` отличается от `unmanaged`, и можно ли сделать две перегрузки `Save<T>`, которые различаются только constraint?

Список constraints и порядок записи — в hub. Здесь — что каждый constraint открывает внутри метода и что он запрещает подставить снаружи.

| Constraint | Что можно делать с `T` внутри | Что нельзя подставить |
|---|---|---|
| `class` / `class?` | `as`, присвоить `null` (без constraint нельзя, только `default`) | value types. `class` в nullable context ждёт non-nullable тип; `Order?` даёт warning, не ошибку. `class?` принимает и `Order?` |
| `struct` | `T?` означает `Nullable<T>`; `new T()` доступен, `struct` уже включает `new()` | reference types и `int?`: nullable value type не проходит |
| `notnull` | ничего нового внутри; это обещание для nullable анализа | nullable типы, но нарушение — warning и только в nullable context |
| `unmanaged` | `sizeof(T)` и указатель на `T` в `unsafe` коде | struct, у которого на любом уровне вложенности есть reference поле. Включает `struct`, вместе с `struct` и `new()` не пишется |
| `new()` | `new T()` | abstract тип и тип без public конструктора без параметров |
| базовый класс / interface | члены этого типа | типы, которые от него не наследуют. Interface со `static abstract` членами — в [[Interfaces vs Abstract Classes]] |
| `Enum` / `Delegate` (C# 7.3) | API `System.Enum` / `System.Delegate` | не-enum и не-delegate типы; но сам абстрактный `System.Enum` проходит |
| `allows ref struct` (C# 13) | принимает `Span<T>` и другие `ref struct`; зато `T` нельзя боксить и класть в `static` поле | ничего: это anti-constraint, он расширяет набор аргументов. С `class` не сочетается |
| `where T : U` | `T` как `U` | `T`, который не равен `U` и не наследует от него |

Три детали из таблицы, на которых проверяют.

`new()` не позволяет передать аргументы конструктора. Если `Order` нужно создать с `customerId`, метод принимает фабрику `Func<Guid, T>` вместо `new()`. В текущей реализации Roslyn `new T()` компилируется в вызов `Activator.CreateInstance<T>()`, даже для struct: компилятор не знает, объявлен ли у struct свой конструктор без параметров.

`where T : Enum` пропускает и сам `System.Enum`: base class constraint допускает и потомков, и сам базовый класс. `System.Enum` объявлен как класс, поэтому `struct, Enum` его отсекает и оставляет только настоящие enum.

```csharp
var status = ParseStatus<OrderStatus>("paid"); // OrderStatus.Paid
// ParseStatus<Order>("paid");                  // ❌ ошибка компиляции: Order не struct и не Enum

static TEnum ParseStatus<TEnum>(string value) where TEnum : struct, Enum =>
    Enum.Parse<TEnum>(value, ignoreCase: true);

public enum OrderStatus { Pending, Paid, Shipped }
```

У самого `Enum.Parse<TEnum>` constraint только `struct`, поэтому `Enum.Parse<Guid>` компилируется и падает в runtime с `ArgumentException`. Ваш `struct, Enum` ловит ту же ошибку при компиляции.

Constraints не входят в сигнатуру метода. Две перегрузки `Save<T>(T item) where T : class` и `Save<T>(T item) where T : struct` имеют одну сигнатуру — это ошибка компиляции. С C# 7.3 constraints работают при выборе перегрузки по-другому: кандидат, чьи аргументы типа не проходят constraints, выбрасывается из набора кандидатов.

## Equality and default in Generic Code

В generic `IdempotencyCache<TKey>` нужно сравнить два ключа. `a == b` не компилируется, `a.Equals(b)` для struct идёт через `object`. Как правильно?

`default(T)` даёт `null` для reference type и значение со всеми полями по умолчанию для value type: `0` для `int`, `Guid.Empty` для `Guid`. Литерал `default` даёт то же значение для выведенного типа. Trade-off: проверка «значение не задано» через `default` для `int` ловит и настоящий `0`.

`==` для неограниченного `T` не компилируется: компилятор не знает, есть ли у аргумента такой оператор. Исключение — сравнение с `null`. Оно разрешено, а для value type аргумента всегда даёт `false`.

`where T : class` открывает `==`, но это сравнение ссылок. Даже у `string`, где `operator ==` перегружен, внутри generic кода сравнится identity. Причина: оператор выбирается при компиляции. Компилятор знает о `T` только «это reference type» и берёт `==`, общий для всех reference types. Как это ломает платежи — в In Production.

Правильный путь — `EqualityComparer<T>.Default.Equals(a, b)`. Если `T` реализует `IEquatable<T>`, comparer вызывает типизированный `Equals(T)`, иначе override `Object.Equals`. Порядок выбора и свой `IEqualityComparer<T>` — в [[Equality and Hashing]].

```csharp
static bool SameKey<TKey>(TKey a, TKey b) => EqualityComparer<TKey>.Default.Equals(a, b);
// TKey = OrderId (readonly record struct, IEquatable<OrderId>) → Equals(OrderId)
// TKey = string → string.Equals: сравнение содержимого, а не ссылок
```

Для публичного API лучше принять `IEqualityComparer<T>?` и при `null` взять `Default`. Так делает `Dictionary<TKey, TValue>`. Для сортировки есть пара `Comparer<T>.Default`: он берёт `IComparable<T>`, а без него — non-generic `IComparable`.

Альтернатива — `where T : IEquatable<T>` и прямой `a.Equals(b)`. Для struct это constrained call без boxing, механика — в [[Value vs Reference Types]].

## Declaring Variance

Почему компилятор не даёт объявить `interface IOrderSource<out T> { void Add(T item); }`, и почему обработчик `IOrderHandler<OrderEvent>` можно передать туда, где ждут `IOrderHandler<OrderPlaced>`?

Что такое covariance и contravariance и стандартные примеры — в hub. Здесь — как объявить свой variant тип и почему правила такие.

**Правило 1: позиции.** `out T` стоит только в output позициях: тип результата метода, тип результата делегата. `in T` стоит только в input позициях: параметры. Нарушение — ошибка компиляции CS1961. Почему: если бы `IOrderSource<out T>` принимал `T`, через переменную `IOrderSource<object>` в источник заказов попал бы `Customer`. Это тот же аргумент, по которому `List<T>` invariant.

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
// public interface IOrderSource<out T> { void Add(T item); } // ❌ CS1961: out T в параметре
```

Позиции вкладываются. `out T` может стоять в параметре, если это параметр `Action<T>`: `interface IOrderFeed<out T> { void Subscribe(Action<T> handler); }` компилируется. Contravariant параметр делегата переворачивает позицию, и `T` снова выходит наружу: лента отдаёт `T` в handler.

**Правило 2: только reference types.** Variance — это reference conversion между generic типами. Спецификация разрешает её, только если между аргументами типа есть неявное reference или identity conversion. Для `int` → `object` такого нет, поэтому `IEnumerable<int>` не становится `IEnumerable<object>`. Наше прочтение спецификации: `int` → `object` — это boxing, он создаёт новый объект. Reference conversion объект не создаёт и не меняет, он только меняет статический тип ссылки.

**Правило 3: только интерфейсы и делегаты.** `class Repository<out T>` — ошибка CS1960. Поэтому API отдают `IReadOnlyList<T>` или `IEnumerable<T>`, а не `List<T>`: вызывающий код получает covariance без усилий.

Contravariance на практике — один обработчик или comparer базового типа обслуживает всех наследников. `IComparer<in T>` и `IEqualityComparer<in T>` contravariant. Comparer для `OrderEvent` сортирует и `List<OrderPlaced>`, и смешанный список событий.

Делегаты объявляют variance так же: `public delegate TResult Map<in TSource, out TResult>(TSource source);`. Конверсия между разными закрытыми generic делегатами требует явных `in` / `out` и появилась в C# 4. Привязка метода к делегату (method group) допускает variance для любых делегатов, и generic, и обычных.

## Generics at Runtime and Per-Type Caching

Как сделать кэш метаданных для `Order`, `Payment`, `Refund` без `ConcurrentDictionary<Type, …>` и без `lock`, и почему у `List<OrderId>` над своим struct свой код, а `List<Order>` делит код с `List<Payment>`?

`typeof(List<>)` — open generic type (generic type definition), `List<Order>` — closed. Экземпляр можно создать только у closed типа. API для перехода между ними и сканирование сборок — в [[Reflection]], регистрация open generic — в [[Dependency Injection]].

Runtime создаёт отдельную специализированную версию для каждого value type аргумента. Все reference type аргументы делят одну версию: ссылки одного размера. Значит, у `List<OrderId>` и у `Dictionary<OrderId, Order>` над вашим struct свой код: без boxing, но это ещё одна версия типа, которую надо создать. Как это влияет на JIT и ReadyToRun — в [[CLR and JIT]].

Статика в hub описана одной фразой: у каждого закрытого типа свой набор static полей. Из этого следует больше. Static constructor generic класса выполняется один раз для каждого закрытого типа. Runtime вызывает его не больше одного раза за процесс, под блокировкой своего закрытого типа, поэтому lock в теле не нужен.

На этом строят кэш на тип. Static generic класс — это словарь, где ключ — `T`, а поиск сделал runtime:

```csharp
string[] orderColumns = SchemaCache<Order>.Columns;     // инициализация SchemaCache<Order>: reflection по Order
string[] sameColumns = SchemaCache<Order>.Columns;      // просто чтение поля, reflection больше нет
string[] paymentColumns = SchemaCache<Payment>.Columns; // другой закрытый тип — своя инициализация

public static class SchemaCache<T>
{
    public static readonly string[] Columns = typeof(T).GetProperties().Select(p => p.Name).ToArray();
}
public sealed class Order { public Guid Id { get; init; } public decimal Total { get; init; } }
public sealed class Payment { public Guid Id { get; init; } public decimal Amount { get; init; } }
```

Поле `Columns` заполняется один раз на каждый закрытый тип, до первого чтения. Потокобезопасность даёт инициализация типа: runtime выполняет её один раз. Точный момент запуска без static constructor (`beforefieldinit`) — в [[Static Members and Type Initialization]]. Доступ — чтение static поля, без поиска по словарю и без `lock`.

Static constructor такого класса — ещё и место для проверок `T`, которые constraint выразить не может. Например, `SchemaCache<T>` может бросить исключение, если у `T` нет свойства `Id`.

BCL использует тот же приём. В текущей реализации `Array.Empty<T>()` возвращает `EmptyArray<T>.Value` — `static readonly` поле вложенного static generic класса, один пустой массив на `T`. В CoreCLR `EqualityComparer<T>.Default` — static auto-property, которое заполняет `Create()`, один comparer на `T`.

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
2. **Кэш через static generic класс.** Получаете чтение поля вместо поиска в словаре и потокобезопасную инициализацию без `lock`. Платите тремя вещами. Запись живёт до перезапуска процесса, из кода её не выгрузить. Ключ — только тип, известный при компиляции; для `Type` из runtime нужен `MakeGenericType` или обычный словарь, а под Native AOT `MakeGenericType` даёт предупреждение IL3050 при публикации. Если инициализатор `SchemaCache<Refund>` бросил исключение, runtime его больше не запускает, и каждое обращение к `SchemaCache<Refund>` даёт `TypeInitializationException` до перезапуска процесса. `SchemaCache<Order>` при этом продолжает работать: это следствие того, что каждый закрытый тип инициализируется отдельно, а не отдельная гарантия в документации.
3. **Generic над value types.** Получаете `Dictionary<OrderId, Order>` без boxing ключей. Платите отдельной версией кода на каждый struct аргумент. Под Native AOT инстанциация, которую компилятор не увидел, в runtime может быть недоступна. Цена на старте — в [[CLR and JIT]].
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

Для `string` `EqualityComparer<string>.Default` сравнивает содержимое. Constraint `class` убран: он ничего не давал, кроме ложного `==`; `notnull` нужен, потому что его требует `ConcurrentDictionary`. Второй баг BAD-версии — гонка: два параллельных повтора оба проходят `IsDuplicate` до `Remember`, а `List<T>` не потокобезопасен. `TryAdd` проверяет и запоминает ключ одной атомарной операцией. Правило: в generic коде `==` на `T` не пишут, равенство идёт через comparer.

## Questions

> [!qard]- Почему компилятор выводит `T` в `orders.MaxBy(o => o.Total)`, но не в `Deserialize<T>(json)`? Что не участвует в выводе типов?
> Вывод идёт только по типам аргументов метода. У `Deserialize` `T` есть только в результате — CS0411. В `MaxBy` сначала фиксируется `TSource = Order` из receiver, потом из тела lambda выводится `TKey`. Не участвуют тип результата и constraints. Указать часть аргументов типа нельзя: либо все выводятся, либо все пишутся. Конструкторы generic типов не выводят аргументы, отсюда фабрики `KeyValuePair.Create` и `Tuple.Create`.

> [!qard]- Что разрешает внутри метода каждый из `new()`, `struct`, `class`, `unmanaged`, `notnull`, `Enum`? Можно ли перегрузить метод только по constraint?
> `new()` — `new T()` без аргументов (Roslyn сейчас вызывает `Activator.CreateInstance<T>()`). `struct` — `T?` как `Nullable<T>`. `class` — `as` и `null`, а `==` сравнивает ссылки. `unmanaged` — `sizeof(T)` и указатели. `notnull` ничего не открывает и даёт только warnings. `Enum` без `struct` пропускает сам `System.Enum`, поэтому пишут `struct, Enum`. Перегрузить только по constraint нельзя: constraints не входят в сигнатуру. С C# 7.3 кандидат с невыполненными constraints просто выбывает из overload resolution.

> [!qard]- Как сравнить два значения `T` в generic коде, и почему `==` при `where T : class` опасен?
> Через `EqualityComparer<T>.Default.Equals(a, b)` или принятый в конструкторе `IEqualityComparer<T>?`, как у `Dictionary`. Без constraint `==` не компилируется. С `class` компилируется, но оператор выбран при компиляции для любого reference type, поэтому это сравнение ссылок даже для `string`. Две одинаковые строки из разных запросов окажутся «разными» ключами.

> [!qard]- Почему `out T` нельзя использовать в параметре метода, а variance не работает для `IEnumerable<int>` → `IEnumerable<object>`?
> Через `IOrderSource<object>` в источник `Order` можно было бы передать `Customer`, поэтому компилятор даёт CS1961. Variance — это reference conversion: спецификация требует неявного reference или identity conversion между аргументами. `int` → `object` — boxing, новый объект, такой конверсии нет. Свой variant тип можно объявить только у интерфейса или делегата.

> [!qard]- Как runtime создаёт код для `List<int>`, `List<OrderId>` и `List<Order>`, и как на статике per closed type строят кэш? Чем за это платят?
> Для каждого value type аргумента — своя специализированная версия, все reference types делят одну. Статика и static constructor — свои у каждого закрытого типа, инициализация потокобезопасна. Поэтому `SchemaCache<T>` с `static readonly` полем — кэш без словаря и `lock`, так в текущей реализации устроены `Array.Empty<T>()` и `EqualityComparer<T>.Default` (CoreCLR). Цена: ключ только тип времени компиляции, запись живёт до перезапуска процесса, сбой инициализатора ломает этот закрытый тип до перезапуска.

> [!qard]- Чем generic метод отличается от generic типа, и что такое open и closed generic type (`typeof(IRepository<>)` в DI)?
> У метода `T` свой на каждый вызов, у типа — один на экземпляр и его поля. Если `T` нужен одной операции, хватит generic метода. `typeof(IRepository<>)` — open type, определение без аргументов; `IRepository<Order>` — closed, экземпляр есть только у него. DI регистрирует open generic и сам закрывает его под запрошенный `T`.

## Related

- [[CSharp Type System|C# Type System]] — hub: зачем generics, список constraints, статика per closed type, основы variance, ковариантность массивов.
- [[Interfaces vs Abstract Classes]] — `static abstract` члены и generic math.
- [[Value vs Reference Types]] — constrained call и boxing через интерфейс.
- [[Equality and Hashing]] — как `EqualityComparer<T>.Default` выбирает `Equals`, свой `IEqualityComparer<T>`.
- [[Static Members and Type Initialization]] — когда выполняется инициализатор типа, `beforefieldinit`, `TypeInitializationException`.
- [[Reflection]] — `GetGenericTypeDefinition`, `MakeGenericType`, IL3050.
- [[Dependency Injection]] — регистрация open generic.
- [[Extension Methods]] — receiver как первый аргумент при выводе типов.
- [[Spans]] — `ref struct` и `allows ref struct`.
- [[CLR and JIT]] — инстанциации над struct, ReadyToRun и Native AOT.
- [[Delegates and Events]] — основы делегатов.
- [[Nullable Reference Types]] — `class?`, `notnull` и `T?` в nullable context.

## References

- Microsoft Learn — Generic methods: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/generic-methods
- Microsoft Learn — Generic type parameter errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/generic-type-parameters-errors
- C# standard — Expressions (type inference, overload resolution): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/expressions.md
- Microsoft Learn — C# specification, Method invocations: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Enumerable.MaxBy: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.maxby
- csharplang proposal — Inference for constructor calls: https://github.com/dotnet/csharplang/blob/main/proposals/inference-for-constructor-calls.md
- csharplang discussion — Feature focus in the C# 16 cycle: https://github.com/dotnet/csharplang/discussions/10276
- Microsoft Learn — The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- csharplang — Language version history: https://github.com/dotnet/csharplang/blob/main/Language-Version-History.md
- Microsoft Learn — Constraints on type parameters: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/constraints-on-type-parameters
- Microsoft Learn — where (generic type constraint): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/where-generic-type-constraint
- Microsoft Learn — Enum.Parse: https://learn.microsoft.com/en-us/dotnet/api/system.enum.parse
- C# standard — Basic concepts (signatures): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/basic-concepts.md
- csharplang proposal — Improved overload candidates (C# 7.3): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-7.3/improved-overload-candidates.md
- Roslyn source — LocalRewriter\_ObjectCreationExpression.cs: https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Lowering/LocalRewriter/LocalRewriter\_ObjectCreationExpression.cs
- csharplang proposal — Parameterless struct constructors (C# 10): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/parameterless-struct-constructors.md
- Microsoft Learn — Default values of C# types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/default-values
- Microsoft Learn — EqualityComparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default
- Microsoft Learn — Comparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.comparer-1.default
- C# standard — Lexical structure (string literals): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/lexical-structure.md
- Microsoft Learn — String.Intern: https://learn.microsoft.com/en-us/dotnet/api/system.string.intern
- Microsoft Learn — Covariance and contravariance in generics: https://learn.microsoft.com/en-us/dotnet/standard/generics/covariance-and-contravariance
- Microsoft Learn — Variance in delegates: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/concepts/covariance-contravariance/variance-in-delegates
- C# standard — Interfaces (variance safety, variance conversion): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/interfaces.md
- Microsoft Learn — Delegate.Combine: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.combine
- Microsoft Learn — Generics in the runtime: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/generics-in-the-run-time
- Microsoft Learn — Reflection and generic types: https://learn.microsoft.com/en-us/dotnet/fundamentals/reflection/reflection-and-generic-types
- Microsoft Learn — static modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/static
- C# standard — Classes (static fields, static constructors): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/classes.md
- Microsoft Learn — Static constructors: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-constructors
- Microsoft Learn — TypeInitializationException: https://learn.microsoft.com/en-us/dotnet/api/system.typeinitializationexception
- .NET runtime source — Array.cs (EmptyArray<T>): https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Array.cs
- .NET runtime source — EqualityComparer.CoreCLR.cs: https://github.com/dotnet/runtime/blob/main/src/coreclr/System.Private.CoreLib/src/System/Collections/Generic/EqualityComparer.CoreCLR.cs
- Microsoft Learn — IL3050: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/warnings/il3050
