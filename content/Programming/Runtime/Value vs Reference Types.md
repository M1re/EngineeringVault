---
publish: true
title: Value vs Reference Types
created: 2026-07-09
modified: 2026-12-16T09:25:43.383Z
published: 2026-12-16T09:25:43.383Z
tags:
  - value-types
  - reference-types
  - boxing
  - equality
summary: Как семантика копирования value и reference types влияет на аргументы методов, boxing, равенство, default, ловушки mutable struct, in и readonly struct и выбор между struct и class.
status: done
order: 1
prereqs:
  - "[[Classes and Structs]]"
---

> [!summary]
> Присваивание value type копирует все поля, а присваивание reference type копирует только ссылку на объект.
> Из этого следует, что видит вызывающий код после вызова метода, почему struct, приведённый к `object` или интерфейсу, аллоцирует в куче, как сравниваются struct, почему `default` обходит конструктор и почему mutable struct теряет изменения.
> Главное — найти баг, где метод изменил копию, и обосновать выбор между struct и class.

## Copy Semantics

Метод получил `Order` и поменял его. Почему вызывающий код видит изменение, а после `order = new Order()` внутри метода — нет?

Настоящая разница между видами типов — в копировании:

- Value type (`struct`, `enum`, `int`) при присваивании копируется целиком.
- Переменная reference type (`class`, массив, `string`) хранит ссылку. Копия переменной указывает на тот же объект.

Где лежит значение, на стеке или в куче, — деталь runtime. Она разобрана в [[Stack vs Heap]].

`Pass by value` — передача по значению: метод получает копию аргумента. В C# так по умолчанию передаётся каждый аргумент. У class значение переменной — это ссылка, поэтому метод получает свою копию ссылки на тот же объект.

```csharp
void Cancel(Order order)
{
    order.IsCancelled = true; // вызывающий видит изменение: тот же объект
    order = new Order();      // меняется только копия ссылки в методе, вызывающий держит старый объект
}
public sealed class Order { public bool IsCancelled { get; set; } }
```

С `ref` метод получает саму переменную вызывающего кода, поэтому `order = new Order()` заменит и её. `out` и `params` разобраны в [[Parameters]].

Struct-аргумент метод получает как копию всех полей, и изменения этой копии вызывающий код не видит.

Но копия поверхностная (shallow): если в struct есть поле `List<OrderLine>`, копируется только ссылка, и обе копии работают с одним списком.

`string` — reference type, но содержимое строки нельзя изменить после создания. Общий объект никто не поменяет, поэтому строка ведёт себя как значение.

## Boxing

Откуда в профайлере аллокации, если метод работает только с `int`?

`Boxing` — превращение value type в `object` или в интерфейс, который этот тип реализует. Runtime создаёт новый объект в куче и копирует в него значение. `Unboxing` — явное обратное приведение: runtime проверяет, что объект — box именно этого value type, и копирует значение обратно в переменную.

Box и исходная переменная лежат в разных местах памяти. Это две независимые копии, и изменение одной не видно в другой.

Unboxing к другому value type не работает. Если в `object` забоксен `int`, то `(short)boxed` бросит `InvalidCastException`.

Boxing дороже простого присваивания: runtime должен создать новый объект. Чем больше объектов создаётся в куче, тем чаще и дольше работает GC. Почему это стоит времени, разобрано в [[Garbage Collection]].

Где boxing прячется:

- параметр типа `object`: `string.Concat("Answer", 42, true)` боксит `42` и `true`;
- коллекция объектов: каждый `int`, добавленный в `List<object>`, боксится;
- struct, приведённый к интерфейсу.

Решение — generics. `List<int>` хранит `int` как есть, без boxing.

```csharp
// ❌ BAD: количества товаров для пакетной обработки
var quantities = new List<object>();
foreach (var line in order.Lines) quantities.Add(line.Quantity); // каждый Add боксит int

// ✅ GOOD
var quantities = new List<int>();
foreach (var line in order.Lines) quantities.Add(line.Quantity); // int хранится как есть
```

## Equality and Default Values

Почему два одинаковых `Money` равны через `Equals`, а `==` для них не компилируется?

Равенство по умолчанию зависит от вида типа:

- Экземпляры class равны, только если это один и тот же объект. Исключения — `string` и `record` (class): они сравнивают содержимое.
- Экземпляры struct равны, если у них один тип и одинаковые значения полей. Это делает `ValueType.Equals`: он вызывает `Equals` на каждом поле.
- `==` на своём struct не компилируется (ошибка CS0019), пока тип не объявит `operator ==`.

Сравнение по умолчанию у struct медленное. `Equals(object)` принимает `object`, поэтому struct-аргумент боксится. Если в struct есть ссылочные поля, CoreCLR читает поля через reflection. В `Money` есть поле `string`, так что это reflection.

Hash code по умолчанию тоже слабый: документация пишет, что он вряд ли подойдёт для ключа хэш-таблицы. Как CoreCLR сравнивает и хэширует поля, разобрано в [[Equality and Hashing]].

`Dictionary` сравнивает ключи через `EqualityComparer<TKey>.Default`. Если тип реализует `IEquatable<T>`, comparer вызывает `Equals(T)` без boxing. Иначе он уходит в `Equals(object)` и боксит ключ.

Решение: реализовать `IEquatable<T>` и переопределить `GetHashCode` (и `Equals(object)`), или объявить `record struct` (C# 10): компилятор сам генерирует `IEquatable<Money>`, `Equals(Money)`, `==`, `!=` и `GetHashCode`.

```csharp
// ❌ BAD: ключ Dictionary<MoneyMutable, decimal> боксится и сравнивается через reflection
public struct MoneyMutable { public decimal Amount; public string Currency; }

// ✅ GOOD: компилятор сгенерировал Equals(Money), ==, != и GetHashCode
public readonly record struct Money(decimal Amount, string Currency);
```

`default` — значение «все биты в нуле». У переменной class это `null`. У struct каждое поле value type получает свой default (`0`, `false`), а каждое поле-ссылка — `null`. Value type не может быть `null`, если это не `Nullable<T>` (`int?`).

`default(Money)` и элементы `new Money[3]` создаются без конструктора. Даже parameterless constructor, разрешённый для struct с C# 10, они пропускают; его вызывает только `new Money()`. Инвариант «валюта всегда задана», который проверял бы конструктор, здесь не работает. Спецификация советует проектировать struct так, чтобы нулевое состояние было допустимым.

```csharp
var prices = new Money[3];
var code = prices[0].Currency.ToUpperInvariant(); // конструктор не вызывался: Currency == null → NullReferenceException
```

## Mutable Struct Traps

Почему `lines[0].ApplyDiscount(10)` компилируется, но скидка не применяется?

```csharp
var lines = new List<OrderLine> { new OrderLine { Price = 100m } };
lines[0].ApplyDiscount(10); // ❌ метод изменил копию, в списке скидки нет

public struct OrderLine
{
    public decimal Price, DiscountPercent;
    public void ApplyDiscount(decimal percent) => DiscountPercent = percent;
}
```

Что происходит по шагам:

1. Индексатор `List<T>` — это метод, а не место в памяти. Он возвращает `T` по значению, то есть копию элемента.
2. Компилятор кладёт копию во скрытую временную переменную и вызывает `ApplyDiscount` на ней.
3. Временная переменная выбрасывается. В списке `DiscountPercent` остаётся `0`, а код компилируется без ошибки.

Прямое присваивание `lines[0].DiscountPercent = 10` компилятор ловит (ошибка CS1612). Поэтому тихий случай — именно вызов метода, который меняет поля.

Та же ловушка в других местах; массив — исключение:

- Массив отдаёт сам элемент, а не копию. `array[0].ApplyDiscount(10)` меняет элемент в массиве.
- `foreach` кладёт в переменную цикла readonly-копию элемента. Присвоить `line.DiscountPercent` нельзя (CS1654), а `line.ApplyDiscount(10)` компилируется и меняет копию.
- Приведение struct к интерфейсу — это boxing: метод, вызванный через интерфейс, меняет копию внутри box, а не исходную переменную.

Отсюда правило: делайте struct immutable, как советует Microsoft. Чтобы «изменить» такое значение, создайте новое через `with` (для struct с C# 10) и запишите его обратно.

```csharp
// ✅ GOOD: OrderLine неизменяем, новое значение записываем обратно в список
lines[0] = lines[0] with { DiscountPercent = 10 };

public readonly record struct OrderLine(decimal Price, decimal DiscountPercent);
```

## in and readonly struct

Зачем передавать struct через `in`, и почему это иногда делает код медленнее?

`PriceQuote` — четыре поля `decimal` по 16 байт, всего 64 байта. Передача по значению копирует весь экземпляр на каждый вызов. На горячем пути в цикле это заметно.

`in` (C# 7.2) передаёт readonly-ссылку на переменную вызывающего кода: копии нет, и метод не может присвоить параметру новое значение.

`Defensive copy` — защитная копия. Если struct не `readonly` и вызываемый метод не `readonly`, компилятор считает, что метод может изменить поля. Через `in`-параметр менять struct нельзя, поэтому перед каждым таким вызовом компилятор копирует struct во временную переменную и вызывает метод на копии. Итог: `in` убрал одну копию при вызове `Total`, а компилятор добавил по копии на каждый вызов метода struct.

```csharp
// ❌ BAD: PriceQuoteMutable не readonly
static decimal Total(in PriceQuoteMutable q) => q.GetTotal(); // компилятор скопировал q перед вызовом GetTotal

public struct PriceQuoteMutable
{
    public decimal Base, Tax, Shipping, Discount;
    public decimal GetTotal() => Base + Tax + Shipping - Discount;
}

// ✅ GOOD: readonly struct, тот же Total(in q) работает без копии
public readonly struct PriceQuote
{
    public readonly decimal Base, Tax, Shipping, Discount;
    public PriceQuote(decimal @base, decimal tax, decimal shipping, decimal discount)
        => (Base, Tax, Shipping, Discount) = (@base, tax, shipping, discount);
    public decimal GetTotal() => Base + Tax + Shipping - Discount;
}
```

`readonly struct` (C# 7.2): каждое поле обязано быть `readonly`, и компилятор это проверяет. Все методы, кроме конструкторов, неявно `readonly`, поэтому защитных копий нет.

Вывод: `in` окупается для struct больше ссылки, у которого вызываемые методы readonly: `readonly struct` или struct с `readonly`-методами (C# 8).

## Struct or Class

Когда вы сделаете тип struct, а не class?

Framework Design Guidelines советуют избегать struct, если у типа нет всех четырёх признаков: одно логическое значение, как `int` или `double`; экземпляр меньше 16 байт; immutable; его не придётся часто боксить. Во всех остальных случаях — class. Это редакция 2008 года, и страница сама предупреждает, что часть советов могла устареть.

`Guid` и `decimal` занимают по 16 байт и не проходят «меньше 16 байт», так что это число — ориентир, а не жёсткий предел.

Главный trade-off: struct экономит аллокацию и платит копией всех полей при каждой передаче. Class платит одной аллокацией и дальше передаётся одной ссылкой.

| | struct | class |
|---|---|---|
| Хранение | inline в контейнере: локальная переменная, элемент массива, поле объекта | объект в куче, переменная хранит ссылку |
| Присваивание | копия всех полей | копия ссылки |
| Равенство по умолчанию | по значениям полей | по identity |
| `default` и `null` | поля обнулены; `null` только через `Nullable<T>` | `null` |
| Наследование | нет, struct неявно sealed; интерфейсы можно | есть |

Struct, который часто приводят к `object` или интерфейсу, теряет выигрыш: boxing создаёт объект в куче.

В сервисе заказов `Money` — значение без identity, поэтому `readonly record struct`. `Order` — class: у заказа есть identity, и его статус меняется за время жизни.

## Pitfalls & Trade-offs

1. **Mutable struct в `readonly` поле.** `SpinLock` — mutable struct, и документация запрещает хранить его в `readonly` поле. Поле `private readonly SpinLock _stockLock;` выглядит безопасно, но каждый `Enter` и `Exit` на нём выполняется на защитной копии. Состояние блокировки в самом поле не меняется, и lock ничего не защищает. Решение: убрать `readonly`. Модификатор защищает поле от переприсваивания, но для не-readonly struct стоит копию на каждый вызов метода.
2. **Struct за интерфейсом.** Метод `Apply(IDiscount d)` получает struct через интерфейс. Вызов боксит копию: аллокация на каждый вызов, и изменение уходит в box, а не в переменную вызывающего кода. Решение: `Apply<T>(ref T d) where T : IDiscount`. Constraint убирает boxing (constrained call: метод вызывается на самой переменной), а `ref` делает изменение видимым вызывающему коду. Ещё лучше — immutable struct.

```csharp
public interface IDiscount { void MarkUsed(); }

// ❌ BAD: d — boxed копия; у вызывающего discount не помечен
static void Apply(IDiscount d) => d.MarkUsed();

// ✅ GOOD: без boxing, вызов Apply(ref discount) меняет переменную вызывающего кода
static void Apply<T>(ref T d) where T : IDiscount => d.MarkUsed();
```

## In Production

Сервис резервирования остатков хранит по `StockCounter` на каждый склад в `List<StockCounter>` и резервирует товар в цикле `foreach`. Симптом: резерв всегда 0, один и тот же товар продаётся дважды (overselling), а дашборд не показывает ни одного резерва. Причина по шагам:

1. `foreach` кладёт в `counter` копию каждого элемента.
2. `Reserve` меняет поля, и компилятор разрешает этот вызов на копии.
3. Список остаётся с нулями. Код компилируется без ошибки и не бросает исключений.

```csharp
var counters = new List<StockCounter> { new StockCounter(), new StockCounter() }; // по складу на элемент

// ❌ BAD
foreach (var counter in counters)
    counter.Reserve(5); // Reserve меняет копию; в списке остаётся 0

// ✅ GOOD: читаем элемент, меняем, записываем обратно
for (var i = 0; i < counters.Count; i++)
{
    var counter = counters[i];
    counter.Reserve(5);
    counters[i] = counter; // изменённая копия вернулась в список
}

public struct StockCounter
{
    public int Reserved;
    public void Reserve(int qty) => Reserved += qty;
}
```

Другой вариант исправления — сделать `StockCounter` class: тогда `foreach` отдаёт ссылку на тот же объект. А если объявить его `readonly struct`, такой `Reserve` не скомпилируется: readonly-метод не может присваивать поля. Баг нельзя даже написать.

## Questions

> [!qard]- Чем value type отличается от reference type, кроме места хранения?
> Главное — семантика копирования. Присваивание value type копирует все поля, присваивание reference type копирует ссылку, и обе переменные видят один объект.
> Отсюда остальное: struct по умолчанию сравнивается по полям, class по identity; `default` у struct — обнулённые поля, у class — `null`; struct нельзя наследовать. Место хранения — следствие: struct хранится inline там, где объявлен, и это деталь runtime.

> [!qard]- Метод получает `Order` и внутри делает `order = new Order()`. Что увидит вызывающий код, и что изменит `ref`?
> Вызывающий код ничего не увидит: C# передаёт аргументы по значению, а для class значение — это ссылка. Метод перезаписал свою копию ссылки.
> Изменения полей через параметр видны, потому что объект один. С `ref` метод получает саму переменную вызывающего кода, и `order = new Order()` заменит объект и у него.

> [!qard]- Что такое boxing, где он прячется и как его избежать?
> Boxing — приведение value type к `object` или к интерфейсу: runtime создаёт объект в куче и копирует в него значение. Unboxing проверяет тип box и копирует значение обратно; к чужому value type он бросает `InvalidCastException`.
> Прячется в параметрах типа `object`, в `List<object>` и других коллекциях объектов, в приведении struct к интерфейсу.
> Лечится generics: `List<int>` вместо `List<object>`, `where T : IDiscount` вместо параметра-интерфейса. Цена boxing — лишние объекты в куче и больше работы для GC.

> [!qard]- Почему mutable struct считают ошибкой дизайна?
> Изменения теряются молча: индексатор `List<T>` возвращает копию, `foreach` даёт readonly-копию, приведение к интерфейсу боксит копию, а вызов метода на `readonly` поле идёт на защитной копии. Мутирующий метод во всех случаях компилируется и меняет копию.
> Решение: immutable struct (`readonly struct`, `readonly record struct`) и `with` с записью обратно. Тогда такой баг становится ошибкой компиляции.

> [!qard]- Как struct сравниваются по умолчанию, и что нужно struct, чтобы быть быстрым ключом `Dictionary`?
> `ValueType.Equals(object)` сравнивает поля по одному: аргумент боксится, а при ссылочных полях работает reflection. `GetHashCode` по умолчанию, по документации, плохо подходит для ключа хэш-таблицы.
> `Dictionary` использует `EqualityComparer<T>.Default`, а тот вызывает `IEquatable<T>.Equals` без boxing, если тип его реализует. Поэтому нужен `IEquatable<T>` со своим `GetHashCode` или `record struct`, где компилятор генерирует оба.

> [!qard]- Что такое defensive copy, и как `readonly struct` с `in` от неё избавляют?
> Это копия struct, которую компилятор делает перед вызовом не-readonly метода через `in`-параметр или `readonly` поле. Компилятор не может доказать, что метод не меняет поля, поэтому вызывает его на копии.
> В `readonly struct` все методы неявно readonly, и копии нет. Точечно то же делает модификатор `readonly` на методе (C# 8).
> `in` экономит копирование только для struct больше ссылки и только когда вызываемые методы readonly. Иначе каждая защитная копия съедает выигрыш.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — тема целиком.
- [[Stack vs Heap]] — где хранятся struct и объекты, escape analysis.
- [[Garbage Collection]] — почему каждая аллокация, в том числе box, стоит времени.
- [[Generics]] — constraints, коллекции value types без boxing.
- [[Spans|Span and Memory]] — `ref struct`, `Span<T>`, `scoped`.
- [[Parameters]] — `ref`, `out`, `params` полностью.
- [[Equality and Hashing]] — `==` против `Equals`, контракт `GetHashCode`.
- [[Records]] — `with`, positional records, равенство records с коллекциями.
- [[Classes and Structs]] — правила объявления, конструкторы struct.
- [[Strings and StringBuilder]] — неизменяемость строк и interning.

## References

- Method parameters (C# reference): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/method-parameters
- Structs (C# language specification): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/structs
- Expressions (C# language specification): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Statements (C# language specification): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/statements
- Conversions (C# language specification): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/conversions
- Boxing and unboxing (C# programming guide): https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/boxing-and-unboxing
- Generics in .NET: https://learn.microsoft.com/en-us/dotnet/standard/generics/
- List<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1
- Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Structure types (C# reference): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct
- Value types (C# reference): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/value-types
- Built-in reference types (C# reference): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/reference-types
- Records (C# reference): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- Equality (C# fundamentals): https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/expressions/equality
- Record structs proposal (C# 10): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/record-structs.md
- Parameterless struct constructors proposal (C# 10): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/parameterless-struct-constructors.md
- The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- ValueType.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.valuetype.equals
- ValueType.GetHashCode: https://learn.microsoft.com/en-us/dotnet/api/system.valuetype.gethashcode
- IEquatable<T>: https://learn.microsoft.com/en-us/dotnet/api/system.iequatable-1
- EqualityComparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default
- Dictionary\<TKey,TValue>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2
- List<T>.Item: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.item
- CS0019: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs0019
- CS1612: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs1612
- CS1654: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs1654
- SpinLock: https://learn.microsoft.com/en-us/dotnet/api/system.threading.spinlock
- Choosing between class and struct (Framework Design Guidelines): https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/choosing-between-class-and-struct
- Performance (C# advanced topics): https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/performance/
- OpCodes.Constrained: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.emit.opcodes.constrained
- dotnet/runtime ValueType.cs: https://github.com/dotnet/runtime/blob/main/src/coreclr/System.Private.CoreLib/src/System/ValueType.cs
