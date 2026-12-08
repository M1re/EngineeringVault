---
publish: true
title: Records
created: 2026-07-09
modified: 2026-12-08T14:13:58.368Z
published: 2026-12-08T14:13:58.368Z
tags:
  - csharp
  - immutability
  - equality
  - serialization
summary: "Как records устроены внутри: скрытые члены EqualityContract, PrintMembers, clone-метод и copy constructor, равенство при наследовании и с коллекциями, механика with, что можно переопределить и где records ломаются в JSON, EF Core и логах."
status: done
order: 14
prereqs:
  - "[[CSharp Type System]]"
  - "[[Classes and Structs]]"
---

> [!summary]
> Основы (что генерирует компилятор, positional records, `init` против read-write у `record struct`, поверхностный `with`, формат `ToString`) — в hub [[CSharp Type System|C# Type System]]. `record struct` как value object — в [[Classes and Structs]]. Эта заметка — про то, как records устроены внутри: скрытые члены, равенство при наследовании, механика `with`, что можно переопределить и где records ломаются в DTO, JSON и EF Core.
> Record выглядит как «класс с бесплатным равенством», а ломается тихо: `with` обходит проверки конструктора, список сравнивается по ссылке, `ToString` пишет номер карты в лог.

## Synthesized Members

Что компилятор на самом деле пишет за одной строкой `public record PaymentReceipt(Guid PaymentId, decimal Amount);`? Назовите члены, которых нет в IntelliSense.

Публичная часть (`Equals`, `GetHashCode`, `==`, `ToString`, `Deconstruct`, `init` свойства) — в hub. Здесь скрытая часть и то, кто кого вызывает.

Synthesized member — член, который пишет компилятор, а не вы. Unspeakable name — имя вроде `<Clone>$`: оно валидно в IL, но не в C#, поэтому вызвать такой метод из своего кода нельзя.

Скрытых членов у `record class` четыре:

- `EqualityContract` — свойство типа `Type`, возвращает `typeof(R)`. Через него методы равенства сравнивают runtime type объектов. В обычном record оно `protected virtual`, в наследнике `protected override`, в `sealed` record без базы — `private`.
- `PrintMembers(StringBuilder builder)` — возвращает `bool` и дописывает в builder пары `Prop = value`. Модификаторы те же, что у `EqualityContract`. Сгенерированный `ToString` пишет имя типа и `" { "`, вызывает `PrintMembers` и закрывает `}`; record без членов печатается как `R { }`.
- Clone-метод — public, без параметров, с зарезервированным именем `<Clone>$`. Он virtual, если record не `sealed` и не abstract; в наследнике он override базового. Тело — вызов copy constructor.
- Copy constructor `R(R original)` — `protected`, в `sealed` record `private`. Сначала он вызывает copy constructor базы, потом копирует все instance поля record: явные и backing fields авто-свойств.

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

Правило замены: если вы объявили метод с той же сигнатурой и его разрешено объявлять явно, компилятор свой не генерирует. Clone-метод объявить или переопределить нельзя, а член с именем `Clone` в record — ошибка CS8859. У `record struct` clone-метода и copy constructor нет: значение копируется при присваивании.

## Value Equality and Inheritance

`PaymentReceipt` и `CardReceipt : PaymentReceipt` с одинаковыми `PaymentId` и `Amount`. `receipt == cardReceipt` — true или false? А два `OrderSnapshot` с одинаковыми строками заказа?

Сгенерированный `Equals(R? other)` возвращает `true`, только если выполнено всё:

1. `other` не `null`;
2. каждое instance поле, объявленное в этом record (не унаследованное), равно полю `other` по `EqualityComparer<TField>.Default.Equals`;
3. если есть базовый record — `base.Equals(other)` (невиртуальный вызов); если базы нет — `EqualityContract == other.EqualityContract`.

Проверки ссылок в `Equals` нет. Она стоит в `==`: `(object)left == right || (left?.Equals(right) ?? false)`, а `!=` — его отрицание. `Equals(object)` вызывает `Equals(other as R)`.

Почему base не равен derived. Цепочка `base.Equals` доходит до корневого record, а там шаг 3 сравнивает `EqualityContract`: `typeof(PaymentReceipt)` против `typeof(CardReceipt)`. Важен runtime type объекта, а не тип переменной.

```csharp
public record CardReceipt(Guid PaymentId, decimal Amount, string CardLast4) : PaymentReceipt(PaymentId, Amount);

var paymentId = Guid.NewGuid();
PaymentReceipt a = new PaymentReceipt(paymentId, 10m);
PaymentReceipt b = new CardReceipt(paymentId, 10m, "4242");
Console.WriteLine(a == b); // False: EqualityContract — PaymentReceipt против CardReceipt
Console.WriteLine(b == new CardReceipt(paymentId, 10m, "4242")); // True: тип переменной не важен
```

Обратное сравнение `b.Equals(a)` тоже даёт `false`. Наследник получает `public sealed override bool Equals(PaymentReceipt? other)`, который идёт в `Equals((object?)other)`, а тот — в `Equals(other as CardReceipt)`, то есть в `null`. Так record держит симметрию, которую ручной `obj is Order` ломал (разбор в [[Equality and Hashing]]).

Сравниваются поля, а не свойства: все объявленные поля, включая private, и backing fields авто-свойств, в наследнике — поля базы и наследника. Вычисляемое свойство `=> Price * Quantity` поля не имеет и в равенстве не участвует. `GetHashCode` комбинирует hash каждого не унаследованного поля с `base.GetHashCode()`, а в корневом record — с hash `EqualityContract`.

Поле-коллекция сравнивается её собственным равенством. `EqualityComparer<T>.Default` берёт `IEquatable<T>` или override `Object.Equals`:

- `List<T>` не переопределяет `Equals` — сравнение по ссылке;
- `ImmutableList<T>` тоже не переопределяет `Equals` и не реализует `IEquatable<T>` — по ссылке;
- `ImmutableArray<T>` реализует `IEquatable<ImmutableArray<T>>`, но сравнивает ссылки на внутренний массив.

Поэтому два `OrderSnapshot` с одинаковыми строками не равны, и hub-фикс shallow copy через `ImmutableList<T>` равенство не чинит. Код — Pitfall 2.

Record наследуется только от record или `object`, а класс от record наследоваться не может (CS8864, CS8865).

## with Expression Mechanics

`PaymentReceipt receipt = new CardReceipt(...)`. Какой тип у `receipt with { Amount = -5m }`, и выполнится ли проверка `Amount >= 0` из конструктора?

`with` у `record class` выполняется в три шага:

1. Вызывается clone-метод `<Clone>$`. Он virtual, поэтому копия получает runtime type операнда — `CardReceipt`, хотя переменная `PaymentReceipt`.
2. `<Clone>$` вызывает copy constructor: поля копируются один в один.
3. На копии выполняются присваивания из `{ … }` в порядке записи, через `init` или `set` accessors. Задать можно только свойства compile-time type, а явно объявленное свойство — только если у него есть `init` или `set`.

```csharp
PaymentReceipt receipt = new CardReceipt(paymentId, 10m, "4242");
var refund = receipt with { Amount = -5m };
// 1. receipt.<Clone>$() — виртуальный вызов, выполняется версия CardReceipt
// 2. copy constructor CardReceipt копирует все поля, включая CardLast4
// 3. на копии вызывается init accessor Amount
Console.WriteLine(refund.GetType().Name); // CardReceipt
```

Следствие 1: обычный конструктор не вызывается. Проверки в primary constructor или в теле другого конструктора для копии не выполняются. Как это ломает данные — Pitfall 1.

Следствие 2: свойство, вычисленное при создании, после `with` остаётся старым. В positional `OrderLine(decimal Price, int Quantity)` свойство `public decimal Total { get; } = Price * Quantity;` после `line with { Quantity = 3 }` хранит прежнюю сумму. Microsoft советует вычислять такие свойства при доступе: `public decimal Total => Price * Quantity;`.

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

В не-`sealed` record такой конструктор `public` или `protected` (иначе CS8878), а в наследнике он обязан вызвать copy constructor базы через `: base(original)` (иначе CS8868). Цена: каждое `with` теперь копирует весь список.

У struct (включая `record struct`) и у anonymous types `with` работает с C# 10: значение копируется, потом выполняются присваивания, clone-метода нет. Свою семантику копирования для struct задать нельзя.

## Customizing a Record

Code review: `OrderKey` должен сравнивать номер заказа без учёта регистра, а `ChargeCommand` — не печатать номер карты. Что в record можно переопределить, а что компилятор запретит?

1. `Equals(R? other)` можно объявить самому, и компилятор возьмёт ваш. В не-`sealed` record он обязан быть overridable, иначе ошибка CS8872 «must allow overriding because the containing record is not sealed».
2. Объявили `Equals(R?)` — объявите и `GetHashCode`, иначе warning CS8851 «defines 'Equals' but not 'GetHashCode'».
3. `Equals(object)`, `Equals(Base?)` в наследнике, `==` и `!=` объявить нельзя — ошибка компиляции.
4. `EqualityContract` объявить явно можно, но на практике его не трогают.
5. `ToString` можно написать самому, в том числе `sealed override` (C# 10). Тогда наследники свой `ToString` не генерируют, но `PrintMembers` у них по-прежнему есть.
6. `PrintMembers` — точка, чтобы скрыть или замаскировать свойство и сохранить формат. Сигнатура зависит от вида record: `protected virtual bool PrintMembers(StringBuilder builder)` в не-`sealed` record без базы, `protected override` у наследника, `private bool` в `sealed` record без базы. Сгенерированный `PrintMembers` наследника вызывает базовый.
7. Позиционное свойство можно объявить явно с тем же именем. Тогда компилятор не генерирует своё, а вы обязаны инициализировать его из параметра: `public string Number { get; init; } = Number;`.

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

Когда не мучить record (совет заметки): если равенство считается не по всем полям или не так, как у полей, честнее class с ручным `IEquatable<T>` ([[Equality and Hashing]]). Record со своим `Equals` теряет главное — равенство, которое пишет и поддерживает компилятор.

## Records as DTOs, Messages and Entities

Можно ли сделать EF Core entity record'ом, и как System.Text.Json создаёт positional record, у которого нет setter?

Records уместны там, где данные пересекают границу или служат значением: DTO запросов и ответов, сообщения и события в очереди, value objects, ключи кэша, результаты проекций `Select(o => new OrderSummary(o.Id, o.Total))`.

System.Text.Json (STJ) поддерживает records в обе стороны. Если у класса единственный конструктор с параметрами, STJ вызывает его; при нескольких конструкторах нужный помечают `[JsonConstructor]`. Параметры сопоставляются со свойствами по имени и типу без учёта регистра. Параметр совпадает с именем самого свойства, даже если `[JsonPropertyName]` переименовал JSON-поле.

Атрибут для свойства на позиционном параметре ставят с target `property:`. `[JsonPropertyName]` объявлен только для свойств и полей.

```csharp
public record OrderDto([property: JsonPropertyName("order_id")] Guid Id, decimal Total);
// JSON "order_id" → свойство Id → параметр конструктора Id
```

Отсутствующее в JSON поле получает значение по умолчанию, если не включён `RespectRequiredConstructorParameters` (.NET 9+). Чем это кончается — In Production в hub.

EF Core. Microsoft прямо пишет: EF Core полагается на reference equality, чтобы на одну сущность был один экземпляр, поэтому records и record structs не подходят как entity types. EF Core сравнивает экземпляры entity по ссылке, даже если `Equals` переопределён. `DbContext` отслеживает только один экземпляр на значение ключа.

`with` создаёт новый объект с тем же ключом. Если `Order` — record и уже отслеживается, `db.Update(order with { Status = OrderStatus.Paid })` бросает `InvalidOperationException`: «The instance of entity type 'Order' cannot be tracked because another instance with the same key value … is already being tracked». Само значение ключа в сообщении появляется только с `EnableSensitiveDataLogging`.

Records в EF Core всё же уместны в двух местах: DTO из проекций и complex types (EF Core 8+). Complex type не имеет identity и сравнивается по значению; он может быть `record` или `record struct`.

Правило: entity — class с identity; всё, что пересекает границу (HTTP, очередь), — record.

## Pitfalls & Trade-offs

1. **`with` обходит проверки конструктора.** `OrderLine` проверяет `quantity > 0` в конструкторе, а `Quantity` — `init` свойство. `line with { Quantity = 0 }` вызывает copy constructor и init accessor, но не ваш конструктор. Невалидная строка заказа создана, исключения нет. Исправление: убрать `init`, тогда `with` это свойство не изменит, а код с ним не скомпилируется. Новое количество идёт через метод, который вызывает конструктор. Платите тем, что для `Quantity` нет ни `with`, ни positional syntax.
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
2. **Коллекция внутри record сравнивается по ссылке.** `OrderSnapshot(Guid OrderId, List<OrderLine> Lines)` служит ключом кэша для дедупликации событий. Два снимка с одинаковыми строками не равны, и кэш не срабатывает ни разу. `ImmutableList<T>` и `ImmutableArray<T>` не помогают. Исправление: свой `Equals` с `SequenceEqual` и `GetHashCode` по элементам (правила 1–2 в Customizing) или ключ из скалярных полей. Получаете правильное равенство, платите проходом по всему списку в каждом `Equals` и `GetHashCode`.
   ```csharp
   var first = new OrderSnapshot(orderId, [new OrderLine(10m, 1)]);
   var second = new OrderSnapshot(orderId, [new OrderLine(10m, 1)]);
   Console.WriteLine(first == second); // False: два разных List<OrderLine>
   ```
3. **Изменяемый record как ключ.** У `record` с `{ get; set; }` свойство можно изменить после `Add` в `HashSet` или `Dictionary`: в коллекции лежит ссылка на тот же объект. Hash складывается из всех полей, поэтому он тоже изменится. Чем это кончается для поиска — в [[Equality and Hashing]]. `record struct` так не ломается: `Add` кладёт в коллекцию копию значения. Правило: ключ — record с `init` или `readonly record struct`.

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

Рекомендация заметки: не держать PAN в команде вообще (токен платёжного провайдера) и логировать поля. Свой `PrintMembers` — страховка только для текста сообщения: что структурированный провайдер сохранит из самого объекта, он не контролирует.

## Questions

> [!qard]- Что компилятор генерирует для `record class` помимо `Equals` и `ToString`?
> `EqualityContract` возвращает `typeof(R)`, через него `Equals` сравнивает runtime type. `PrintMembers(StringBuilder)` пишет пары `Prop = value` для `ToString`. Clone-метод `<Clone>$` вызывает copy constructor, а тот копирует все instance поля. `EqualityContract` и `PrintMembers` — `protected virtual` (в наследнике `protected override`), copy constructor — `protected`; в `sealed` record без базы все три `private`. Свой член с той же сигнатурой заменяет сгенерированный, а clone-метод заменить нельзя.

> [!qard]- Равны ли `PaymentReceipt` и `CardReceipt` с одинаковыми значениями, и как record обеспечивает симметрию `Equals`?
> Нет. `Equals` наследника сравнивает свои поля и вызывает `base.Equals`, а корневой record сравнивает `EqualityContract`: `PaymentReceipt` против `CardReceipt`. В обратную сторону `sealed override Equals(PaymentReceipt?)` у наследника идёт в `Equals(other as CardReceipt)` и получает `null`. Важен runtime type, а не тип переменной. Цена: два record разных типов с одинаковыми данными никогда не равны, даже через переменную базового типа.

> [!qard]- Что происходит при `with`, вызывается ли конструктор, и какой тип у копии, если переменная базового типа?
> Вызывается виртуальный `<Clone>$`, он вызывает copy constructor, потом на копии выполняются `init`/`set` accessors из `{ … }`. Обычный конструктор не вызывается, поэтому его проверки не выполняются. Копия имеет runtime type операнда, например `CardReceipt`. Задать можно только свойства compile-time type, а свойство, вычисленное при создании, останется старым.

> [!qard]- Две `record` с одинаковыми элементами в `List<T>` — равны? Как это исправить и сколько это стоит?
> Нет. Поле сравнивается через `EqualityComparer<T>.Default`, а `List<T>` не переопределяет `Equals`, то есть сравнение идёт по ссылке. `ImmutableList<T>` тоже по ссылке, `ImmutableArray<T>` сравнивает ссылки на массив. Исправление — свой `Equals(R?)` с `SequenceEqual` и `GetHashCode` по элементам. Цена — проход по коллекции в каждом сравнении и hash, плюс этот код теперь поддерживаете вы.

> [!qard]- Что в record можно переопределить, а что компилятор запрещает?
> Можно: `Equals(R?)` (в не-`sealed` record — virtual, иначе CS8872), `GetHashCode` (без него — warning CS8851), `ToString` (с C# 10 — и `sealed override`), `PrintMembers` с точной сигнатурой, copy constructor, позиционное свойство с тем же именем. Нельзя: `Equals(object)`, `Equals(Base?)` в наследнике, `==`, `!=`, член с именем `Clone`. Если равенство нужно «не по всем полям», честнее class с `IEquatable<T>`.

> [!qard]- Почему records не подходят как entity в EF Core, и где они уместны?
> EF Core полагается на reference equality: один экземпляр на сущность, и `DbContext` отслеживает один экземпляр на ключ. `with` создаёт второй объект с тем же ключом, и `Update` бросает `InvalidOperationException`. Records уместны как DTO, сообщения, value objects, проекции и complex types (EF Core 8+). STJ создаёт positional record через его конструктор, атрибуты ставят с `property:`.

## Related

- [[CSharp Type System|C# Type System]] — hub: члены record, positional records, поверхностный `with`, формат `ToString`, JSON null в In Production.
- [[Classes and Structs]] — `record struct` и `readonly record struct` как value object.
- [[Equality and Hashing]] — контракт `Equals` / `GetHashCode`, изменяемый ключ в `HashSet`.
- [[Inheritance and Polymorphism]] — `PaymentReceipt` / `CardReceipt` и covariant return types.
- [[Properties and Access Modifiers]] — `init`, `required`, ключевое слово `field`.
- [[Value vs Reference Types]] — равенство struct по умолчанию и boxing.
- [[Pattern Matching]] — positional patterns и `Deconstruct`.

## References

- C# 9 proposal — Records: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-9.0/records.md
- C# 10 proposal — Record structs: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/record-structs.md
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- Microsoft Learn — with expression: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/with-expression
- Microsoft Learn — Constructor errors (CS8867, CS8868, CS8878, CS8910): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/constructor-errors
- Microsoft Learn — The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Roslyn source — ErrorCode.cs: https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Errors/ErrorCode.cs
- Roslyn source — CSharpResources.resx: https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/CSharpResources.resx
- Roslyn source — WellKnownMemberNames.cs: https://github.com/dotnet/roslyn/blob/main/src/Compilers/Core/Portable/Symbols/WellKnownMemberNames.cs
- Microsoft Learn — EqualityComparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default
- Microsoft Learn — List<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1
- Microsoft Learn — ImmutableList<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutablelist-1
- .NET runtime source — ImmutableArray<T>: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Collections.Immutable/src/System/Collections/Immutable/ImmutableArray\_1.Minimal.cs
- Microsoft Learn — Use immutable types and properties (System.Text.Json): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/immutability
- Microsoft Learn — Customize property names (System.Text.Json): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/customize-properties
- .NET runtime source — JsonPropertyNameAttribute: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Attributes/JsonPropertyNameAttribute.cs
- Microsoft Learn — JsonSerializerOptions.RespectRequiredConstructorParameters: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonserializeroptions.respectrequiredconstructorparameters
- Microsoft Learn — Attributes (general): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/attributes/general
- Microsoft Learn — EF Core identity resolution: https://learn.microsoft.com/en-us/ef/core/change-tracking/identity-resolution
- EF Core source — CoreStrings.resx: https://github.com/dotnet/efcore/blob/main/src/EFCore/Properties/CoreStrings.resx
- Microsoft Learn — EF Core complex types: https://learn.microsoft.com/en-us/ef/core/modeling/complex-types
- .NET runtime source — LogValuesFormatter: https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Logging.Abstractions/src/LogValuesFormatter.cs
- .NET runtime source — FormattedLogValues: https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Logging.Abstractions/src/FormattedLogValues.cs
- Microsoft Learn — Logging in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/overview
- Microsoft Learn — Composite formatting: https://learn.microsoft.com/en-us/dotnet/standard/base-types/composite-formatting
- Microsoft Learn — What's new in EF Core 8 (complex types): https://learn.microsoft.com/en-us/ef/core/what-is-new/ef-core-8.0/whatsnew
