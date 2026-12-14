---
publish: true
title: Records
created: 2026-07-09
modified: 2026-12-14T16:20:54.805Z
published: 2026-12-14T16:20:54.805Z
tags:
  - csharp
  - immutability
  - equality
  - serialization
summary: Что компилятор генерирует для record, record против record struct, равенство при наследовании и с коллекциями, механика with и поверхностная копия, что можно переопределить и где records ломаются в JSON, EF Core и логах.
status: done
order: 12
prereqs:
  - "[[Classes and Structs]]"
  - "[[Equality and Hashing]]"
  - "[[Properties and Access Modifiers]]"
---

> [!summary]
> `record` — тип, для которого компилятор пишет равенство по значению, `ToString`, `Deconstruct` и копирование через `with`.
> Record выглядит как «класс с бесплатным равенством», а ломается тихо: `with` обходит проверки конструктора, список сравнивается по ссылке, `ToString` пишет номер карты в лог.

## Record Basics

Что компилятор генерирует для `record`, и почему `with` не делает глубокую копию?

`record` (C# 9) — тип, для которого компилятор генерирует равенство по значению и ещё несколько членов:

- `Equals(object)`, `Equals(R?)` из `IEquatable<R>`, `GetHashCode`, `==` и `!=` — сравнение по значениям полей (у positional record — backing fields его свойств). Контракт этих методов — в [[Equality and Hashing]];
- `ToString()` в формате `OrderDto { Id = ..., Total = 10 }`;
- метод копирования для `with` и `Deconstruct` для positional-параметров.

В positional record `record OrderDto(Guid Id, decimal Total)` каждый параметр становится public свойством. Можно ли его менять, зависит от вида record:

- `record` / `record class` — reference type, свойства `init`;
- `record struct` (C# 10) — value type, свойства read-write; как value object он разобран в [[Classes and Structs]];
- `readonly record struct` — value type, свойства `init`.

Всё это компилятор пишет за одну строку объявления:

```csharp
public record OrderDto(Guid Id, decimal Total);

var a = new OrderDto(orderId, 10m);
var b = new OrderDto(orderId, 10m);
Console.WriteLine(a == b);              // True: сравниваются значения полей, а не ссылки
Console.WriteLine(a);                   // OrderDto { Id = 6f1c..., Total = 10 }
var discounted = a with { Total = 9m }; // новый объект, a не изменился
var (id, total) = a;                    // Deconstruct: id = orderId, total = 10
```

`with` создаёт копию и меняет в ней указанные свойства. Копия поверхностная (shallow): если свойство ссылается на `List<OrderLine>`, оригинал и копия держат один и тот же список. Чем это опасно — Pitfall 2.

Поэтому `init` свойства record дают только shallow immutability: ссылку заменить нельзя, а список за ней менять можно. Полная неизменяемость — неизменяемый тип на каждом уровне: `ImmutableList<T>`, элементы которого тоже records с `init`. Общее правило для `readonly` и `init` — в [[Const vs Readonly]].

## Synthesized Members

Что компилятор на самом деле пишет за одной строкой `public record PaymentReceipt(Guid PaymentId, decimal Amount);`? Назовите члены, которых нет в объявлении.

Synthesized member — член, который пишет компилятор, а не вы. Unspeakable name — имя вроде `<Clone>$`: оно валидно в IL, но не в C#, поэтому вызвать такой метод из своего кода нельзя.

Скрытых членов у `record class` четыре:

- `EqualityContract` возвращает `typeof(R)`; через него равенство сравнивает runtime type объектов.
- `PrintMembers(StringBuilder)` дописывает в builder пары `Prop = value`, а `ToString` оборачивает их в `R { … }`.
- Clone-метод `<Clone>$` — virtual, его тело вызывает copy constructor.
- Copy constructor `R(R original)` копирует все instance поля: явные и backing fields авто-свойств.

```csharp
// Псевдо-C#: имя <Clone>$ валидно только в IL, так не скомпилировать
public record PaymentReceipt(Guid PaymentId, decimal Amount)
{
    protected virtual Type EqualityContract => typeof(PaymentReceipt);
    protected virtual bool PrintMembers(StringBuilder builder) { /* "PaymentId = ..., Amount = ..." */ return true; }
    public virtual PaymentReceipt <Clone>$() => new PaymentReceipt(this); // with вызывает это, а не ваш конструктор
    protected PaymentReceipt(PaymentReceipt original) { /* копирует все instance поля, включая private */ }
}
```

Свой член с той же сигнатурой заменяет сгенерированный, если его разрешено объявлять явно. Clone-метод заменить нельзя. `record struct` копируется присваиванием: copy constructor для него не генерируется, а если написать его самому, `with` его не вызовет.

## Value Equality and Inheritance

`PaymentReceipt` и `CardReceipt : PaymentReceipt` с одинаковыми `PaymentId` и `Amount`. `receipt == cardReceipt` — true или false? А два `OrderSnapshot` с одинаковыми строками заказа?

Сгенерированный `Equals(R? other)` возвращает `true`, только если выполнено всё:

1. `other` не `null`;
2. если есть базовый record — `base.Equals(other)` (невиртуальный вызов); если базы нет — `EqualityContract == other.EqualityContract`;
3. каждое instance поле, объявленное в этом record (не унаследованное), равно полю `other` по `EqualityComparer<TField>.Default.Equals`.

Почему base не равен derived. Цепочка `base.Equals` доходит до корневого record, а там шаг 3 сравнивает `EqualityContract`: `typeof(PaymentReceipt)` против `typeof(CardReceipt)`. Важен runtime type объекта, а не тип переменной.

```csharp
public record CardReceipt(Guid PaymentId, decimal Amount, string CardLast4) : PaymentReceipt(PaymentId, Amount);

var paymentId = Guid.NewGuid();
PaymentReceipt a = new PaymentReceipt(paymentId, 10m);
PaymentReceipt b = new CardReceipt(paymentId, 10m, "4242");
Console.WriteLine(a == b); // False: EqualityContract — PaymentReceipt против CardReceipt
Console.WriteLine(b == new CardReceipt(paymentId, 10m, "4242")); // True: тип переменной не важен
```

`b.Equals(a)` тоже `false`, поэтому равенство симметрично, а ручной `obj is Order` симметрию ломал (пример — в [[Equality and Hashing]]).

Сравниваются поля, а не свойства: все объявленные поля, включая private, и backing fields авто-свойств. Вычисляемое свойство `=> Price * Quantity` поля не имеет и в равенстве не участвует.

Поле-коллекция сравнивается её собственным равенством. `EqualityComparer<T>.Default` берёт `IEquatable<T>` или override `Object.Equals`:

- `List<T>` не переопределяет `Equals` — сравнение по ссылке;
- `ImmutableList<T>` тоже не переопределяет `Equals` и не реализует `IEquatable<T>` — по ссылке;
- `ImmutableArray<T>` реализует `IEquatable<ImmutableArray<T>>`, но сравнивает ссылки на внутренний массив.

Поэтому два `OrderSnapshot` с одинаковыми строками не равны, а `ImmutableList<T>` из Pitfall 2 равенство не чинит. Код — Pitfall 3.

Record наследуется только от record или `object`, а класс от record наследоваться не может.

## with Expression Mechanics

`PaymentReceipt receipt = new CardReceipt(...)`. Какой тип у `receipt with { Amount = -5m }`, и выполнится ли проверка `Amount >= 0` из конструктора?

`with` у `record class` выполняется в три шага:

1. Вызывается clone-метод `<Clone>$`. Он virtual, поэтому копия получает runtime type операнда — `CardReceipt`, хотя переменная `PaymentReceipt`.
2. `<Clone>$` вызывает copy constructor: поля копируются как есть, поэтому ссылка на список общая — отсюда shallow copy.
3. На копии выполняются присваивания из `{ … }` в порядке записи, через `init` или `set` accessors. Задать можно только свойства compile-time type, а явно объявленное свойство — только если у него есть `init` или `set`.

```csharp
PaymentReceipt receipt = new CardReceipt(paymentId, 10m, "4242");
var refund = receipt with { Amount = -5m };
// 1. receipt.<Clone>$() — виртуальный вызов, выполняется версия CardReceipt
// 2. copy constructor CardReceipt копирует все поля, включая CardLast4
// 3. на копии вызывается init accessor Amount
Console.WriteLine(refund.GetType().Name); // CardReceipt
```

Следствие 1: в этих трёх шагах нет ни primary constructor, ни другого вашего конструктора. Поэтому их проверки для копии не выполняются. Как это ломает данные — Pitfall 1.

Следствие 2: свойство, вычисленное при создании, после `with` остаётся старым. В positional `OrderLine(decimal Price, int Quantity)` свойство `Total { get; } = Price * Quantity` после `line with { Quantity = 3 }` хранит прежнюю сумму. Вычисляйте его при доступе: `Total => Price * Quantity`.

Свой copy constructor — способ сделать глубокую копию; тогда компилятор свой не генерирует:

```csharp
public record OrderSnapshot(Guid OrderId, List<OrderLine> Lines)
{
    protected OrderSnapshot(OrderSnapshot original)
    {
        OrderId = original.OrderId;
        Lines = new List<OrderLine>(original.Lines); // каждая копия через with получает свой список
    }
}
```

В наследнике такой конструктор обязан вызвать `: base(original)`. Цена: каждое `with` теперь копирует весь список.

## Customizing a Record

Code review: `OrderKey` должен сравнивать номер заказа без учёта регистра, а `ChargeCommand` — не печатать номер карты. Что в record можно переопределить, а что компилятор запретит?

1. `Equals(R? other)` можно объявить самому, и компилятор возьмёт ваш. В не-`sealed` record он обязан быть virtual.
2. Объявили `Equals(R?)` — объявите и `GetHashCode`, иначе warning CS8851.
3. `Equals(object)`, `==` и `!=` объявить нельзя — ошибка компиляции.
4. `ToString` или `PrintMembers` можно написать самому, чтобы скрыть свойство и сохранить формат. Сигнатура `PrintMembers` зависит от вида record; в `sealed` record без базы это `private bool PrintMembers(StringBuilder builder)`.

```csharp
public sealed record OrderKey(string CustomerId, string Number)
{
    // ваш метод заменяет сгенерированный; == вызывает его. sealed record → не virtual
    public bool Equals(OrderKey? other) =>
        other is not null
        && CustomerId == other.CustomerId
        && StringComparer.OrdinalIgnoreCase.Equals(Number, other.Number);
    // без него — warning CS8851; hash обязан игнорировать регистр так же, как Equals
    public override int GetHashCode() =>
        HashCode.Combine(CustomerId, StringComparer.OrdinalIgnoreCase.GetHashCode(Number));
}
```

Когда record не подходит: если равенство считается не по всем полям или не так, как у полей, честнее class с ручным `IEquatable<T>` ([[Equality and Hashing]]). Record со своим `Equals` теряет главное — равенство, которое пишет и поддерживает компилятор.

## Records as DTOs, Messages and Entities

Можно ли сделать EF Core entity record'ом, и как System.Text.Json создаёт positional record, у которого нет setter?

Records задуманы для неизменяемых данных. Они уместны там, где данные пересекают границу или служат значением: DTO запросов и ответов, сообщения и события в очереди, value objects, ключи кэша, проекции `Select(o => new OrderSummary(o.Id, o.Total))`. Сущность с identity и меняющимся состоянием остаётся классом.

System.Text.Json (STJ) создаёт positional record через конструктор. Если у класса единственный конструктор с параметрами, STJ вызывает его; при нескольких нужный помечают `[JsonConstructor]`. У positional `record struct` есть ещё конструктор без параметров, и без `[JsonConstructor]` STJ возьмёт его.

Атрибут для свойства на позиционном параметре ставят с target `property:`:

```csharp
public record OrderDto([property: JsonPropertyName("order_id")] Guid Id, decimal Total);
// JSON "order_id" → свойство Id → параметр конструктора Id
```

Отсутствующее в JSON поле получает default, если не включён `RespectRequiredConstructorParameters` (.NET 9+). Явный `null` в non-nullable свойстве разобран в [[Nullable Reference Types]], сопоставление имён параметров — в [[JSON Serialization]].

EF Core. Microsoft прямо пишет: EF Core полагается на reference equality, чтобы на одну сущность был один экземпляр, поэтому records и record structs не подходят как entity types. `DbContext` отслеживает только один экземпляр на значение ключа.

`with` создаёт новый объект с тем же ключом. Если `Order` — record и уже отслеживается, `db.Update(order with { Status = OrderStatus.Paid })` бросает `InvalidOperationException`: «The instance of entity type 'Order' cannot be tracked because another instance with the same key value … is already being tracked».

Records в EF Core всё же уместны в двух местах: DTO из проекций и complex types (EF Core 8+). Complex type не имеет identity и сравнивается по значению; он может быть `record` или `record struct`.

Правило: entity — class с identity; всё, что пересекает границу (HTTP, очередь), — record.

## Pitfalls & Trade-offs

1. **`with` обходит проверки конструктора.** `OrderLine` проверяет `quantity > 0` в конструкторе, а `Quantity` — `init` свойство. `line with { Quantity = 0 }` создаёт невалидную строку заказа без исключения. Исправление: убрать `init`, тогда такой `with` не скомпилируется, а новое количество идёт через метод, который вызывает конструктор. Платите тем, что для `Quantity` нет ни `with`, ни positional syntax.
   ```csharp
   public sealed record OrderLine
   {
       public OrderLine(decimal price, int quantity)
       {
           if (quantity <= 0) throw new ArgumentOutOfRangeException(nameof(quantity));
           (Price, Quantity) = (price, quantity);
       }
       public decimal Price { get; }
       public int Quantity { get; init; } // ❌ line with { Quantity = 0 }: конструктор не вызван, исключения нет
       // ✅ public int Quantity { get; } — line with { Quantity = 0 } не скомпилируется
       public OrderLine WithQuantity(int quantity) => new(Price, quantity); // ✅ проверка в конструкторе выполнится
   }
   ```
2. **`with` копирует поверхностно.** Snapshot заказа для аудита сделали через `with`, и он делит список `Lines` с живым заказом. Следующее изменение заказа переписывает «историю». Исправление: ссылочным свойствам — неизменяемые типы ([[Immutable Collections]]), где `Add` возвращает новый список и не трогает старый, или свой copy constructor. Компромисс: shallow copy дешёвая, а платите общим изменяемым состоянием.
   ```csharp
   public record OrderSnapshot(Guid OrderId, List<OrderLine> Lines);
   var audit = current with { };
   current.Lines.Add(extraLine); // ❌ audit.Lines тоже изменился: список один на двоих
   public record OrderSnapshot(Guid OrderId, ImmutableList<OrderLine> Lines); // ✅ Add возвращает новый список
   ```
3. **Коллекция внутри record сравнивается по ссылке.** `OrderSnapshot` служит ключом кэша для дедупликации событий. Snapshot-ы с одинаковыми строками для кэша — разные ключи, и он не срабатывает ни разу. Исправление: свой `Equals` с `SequenceEqual` и `GetHashCode` по элементам или ключ из скалярных полей. Получаете правильное равенство, платите проходом по всему списку в каждом `Equals` и `GetHashCode`.
   ```csharp
   var first = new OrderSnapshot(orderId, [new OrderLine(10m, 1)]);
   var second = new OrderSnapshot(orderId, [new OrderLine(10m, 1)]);
   Console.WriteLine(first == second); // False: два разных List<OrderLine>
   ```
4. **Изменяемый record как ключ.** `record` с `{ get; set; }` можно изменить после `Add` в `HashSet`: в коллекции лежит ссылка на тот же объект, и его hash меняется вместе с полями. Чем это кончается для поиска — в [[Equality and Hashing]]. `record struct` так не ломается: `Add` кладёт копию значения. Правило: ключ — record с `init` или `readonly record struct`.

## In Production

`OrdersApi`, `PaymentService`. Команда списания логируется целиком:

```csharp
// ❌ BAD: весь record в лог
public sealed record ChargeCommand(Guid OrderId, decimal Amount, string CardNumber, string CustomerEmail);
_logger.LogInformation("Charging {Command}", command);
// сообщение: Charging ChargeCommand { OrderId = ..., Amount = ..., CardNumber = <полный номер>, CustomerEmail = ... }
```

Как номер карты попадает в текст лога:

1. `LogInformation` форматирует сообщение через `LogValuesFormatter`. Он сам обрабатывает только `null` и не-строковые `IEnumerable`, остальные объекты передаёт в `string.Format` без изменений.
2. `string.Format` вызывает у record без `IFormattable` обычный `ToString()`.
3. Сгенерированный `ToString` печатает все public свойства. Номер карты и email уходят в текст сообщения. Структурированный провайдер получает ещё и сам объект `command`; как он его сохранит, зависит от провайдера.

Симптом: аудит PCI DSS или сканер логов находит полные номера карт в логах за месяцы. Ротация логов не стирает копии, уже ушедшие в систему сбора. Это инцидент с данными держателей карт, а код ни разу не упал.

```csharp
// ✅ GOOD (основное): PAN в команде нет, в лог идут конкретные поля
public sealed record ChargeCommand(Guid OrderId, decimal Amount, string PaymentToken);
_logger.LogInformation("Charging order {OrderId} for {Amount}", command.OrderId, command.Amount);

// ✅ GOOD (страховка, если PAN в команде остаётся): sealed record без базы → private bool PrintMembers
public sealed record CardChargeCommand(Guid OrderId, decimal Amount, string CardNumber, string CustomerEmail)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append($"OrderId = {OrderId}, Amount = {Amount}, CardNumber = ****{CardNumber[^4..]}"); // email не печатаем
        return true;
    }
}
```

Свой `PrintMembers` чинит только текст сообщения; что структурированный провайдер сохранит из объекта, он не контролирует.

## Questions

> [!qard]- Что компилятор генерирует для `record`, и чем `record` отличается от `record struct`?
> Публично: равенство по значению (`Equals`, `IEquatable<R>`, `GetHashCode`, `==`, `!=`), `ToString` со свойствами, копирование для `with` и `Deconstruct` для positional-параметров.
> Скрыто: `EqualityContract` для сравнения runtime type, `PrintMembers` для `ToString`, clone-метод `<Clone>$` и copy constructor для `with`.
> `record` — reference type с `init` свойствами. `record struct` — value type с read-write свойствами; `readonly record struct` делает их `init`.
> `with` копирует поверхностно, поэтому ссылочным свойствам records дают неизменяемые типы.

> [!qard]- Равны ли `PaymentReceipt` и `CardReceipt` с одинаковыми значениями?
> Нет. `Equals` наследника сравнивает свои поля и вызывает `base.Equals`, а корневой record сравнивает `EqualityContract`: `PaymentReceipt` против `CardReceipt`.
> Важен runtime type, а не тип переменной, и в обратную сторону результат тот же, так что симметрия сохраняется.
> Цена: два record разных типов с одинаковыми данными никогда не равны, даже через переменную базового типа.

> [!qard]- Что происходит при `with`, вызывается ли конструктор, и какой тип у копии, если переменная базового типа?
> Вызывается виртуальный `<Clone>$`, он вызывает copy constructor, потом на копии выполняются `init`/`set` accessors из `{ … }`.
> Вашего конструктора в этой цепочке нет, поэтому его проверки не выполняются. Копия имеет runtime type операнда, например `CardReceipt`.
> Задать можно только свойства compile-time type, а свойство, вычисленное при создании, останется старым.

> [!qard]- Две `record` с одинаковыми элементами в `List<T>` — равны? Как это исправить и сколько это стоит?
> Нет. Поле сравнивается через `EqualityComparer<T>.Default`, а `List<T>` не переопределяет `Equals`, то есть сравнение идёт по ссылке. `ImmutableList<T>` тоже по ссылке, `ImmutableArray<T>` сравнивает ссылки на массив.
> Исправление — свой `Equals(R?)` с `SequenceEqual` и `GetHashCode` по элементам. Цена — проход по коллекции в каждом сравнении и hash, плюс этот код теперь поддерживаете вы.

> [!qard]- Что в record можно переопределить, а что компилятор запрещает?
> Можно: `Equals(R?)` (в не-`sealed` record — virtual), `GetHashCode` (без него — warning CS8851), `ToString`, `PrintMembers` с точной сигнатурой, свой copy constructor.
> Нельзя: `Equals(object)`, `==`, `!=` и clone-метод.
> Если равенство нужно «не по всем полям», честнее class с `IEquatable<T>`.

> [!qard]- Почему records не подходят как entity в EF Core, и где они уместны?
> EF Core полагается на reference equality: один экземпляр на сущность, и `DbContext` отслеживает один экземпляр на ключ. `with` создаёт второй объект с тем же ключом, и `Update` бросает `InvalidOperationException`.
> Records уместны как DTO, сообщения, value objects, проекции и complex types (EF Core 8+). STJ создаёт positional record через его конструктор, атрибуты ставят с `property:`.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком и порядок чтения.
- [[Classes and Structs]] — `record struct` и `readonly record struct` как value object.
- [[Equality and Hashing]] — контракт `Equals` / `GetHashCode`, изменяемый ключ в `HashSet`.
- [[Const vs Readonly]] — инструменты неизменяемости, `readonly` замораживает ссылку, а не объект.
- [[Immutable Collections]] — `ImmutableList<T>` для ссылочных свойств records.
- [[Nullable Reference Types]] — JSON `null` в record и `RespectNullableAnnotations`.
- [[JSON Serialization]] — System.Text.Json: конструктор, сопоставление имён параметров.
- [[Inheritance and Polymorphism]] — `PaymentReceipt` / `CardReceipt` и covariant return types.
- [[Properties and Access Modifiers]] — `init`, `required`, ключевое слово `field`.
- [[Value vs Reference Types]] — равенство struct по умолчанию и boxing.
- [[Pattern Matching]] — positional patterns и `Deconstruct`.

## References

- C# 9 proposal — Records: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-9.0/records.md
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- Microsoft Learn — with expression: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/with-expression
- Microsoft Learn — The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Record declaration errors (CS8851): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/record-declaration-errors
- Roslyn source — ErrorCode.cs (`WRN_RecordEqualsWithoutGetHashCode = 8851`): https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Errors/ErrorCode.cs
- Roslyn source — WellKnownMemberNames.cs: https://github.com/dotnet/roslyn/blob/main/src/Compilers/Core/Portable/Symbols/WellKnownMemberNames.cs
- Microsoft Learn — EqualityComparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default
- Microsoft Learn — List<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1
- Microsoft Learn — ImmutableList<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutablelist-1
- Microsoft Learn — ImmutableList<T>.Add: https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutablelist-1.add
- .NET runtime source — ImmutableArray<T>: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Collections.Immutable/src/System/Collections/Immutable/ImmutableArray\_1.Minimal.cs
- Microsoft Learn — Use immutable types and properties (System.Text.Json): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/immutability
- Microsoft Learn — Require properties for deserialization (System.Text.Json): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/required-properties
- Microsoft Learn — Customize property names (System.Text.Json): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/customize-properties
- .NET runtime source — JsonPropertyNameAttribute: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Attributes/JsonPropertyNameAttribute.cs
- Microsoft Learn — JsonSerializerOptions.RespectRequiredConstructorParameters: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonserializeroptions.respectrequiredconstructorparameters
- Microsoft Learn — Attributes (general): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/attributes/general
- Microsoft Learn — EF Core identity resolution: https://learn.microsoft.com/en-us/ef/core/change-tracking/identity-resolution
- EF Core source — CoreStrings.resx: https://github.com/dotnet/efcore/blob/main/src/EFCore/Properties/CoreStrings.resx
- Microsoft Learn — EF Core complex types: https://learn.microsoft.com/en-us/ef/core/modeling/complex-types
- Microsoft Learn — What's new in EF Core 8 (complex types): https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-8.0/whatsnew
- .NET runtime source — LogValuesFormatter: https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Logging.Abstractions/src/LogValuesFormatter.cs
- .NET runtime source — FormattedLogValues: https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Logging.Abstractions/src/FormattedLogValues.cs
- Microsoft Learn — Logging in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/overview
- Microsoft Learn — Composite formatting: https://learn.microsoft.com/en-us/dotnet/standard/base-types/composite-formatting
