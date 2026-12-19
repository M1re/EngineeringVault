---
publish: true
title: Value vs Reference Types
created: 2026-07-09
modified: 2026-12-19T12:20:13.064Z
published: 2026-12-19T12:20:13.064Z
tags:
  - value-types
  - reference-types
  - boxing
  - equality
summary: Struct при присваивании копируется целиком, class передаёт ссылку на тот же объект; struct в роли object или interface боксится и стоит аллокацию.
format: focused
status: in-progress
order: 1
---

> [!summary]
> Struct при присваивании копируется целиком, а class — только ссылка на тот же объект. Когда struct нужно положить в `object` или interface, runtime копирует её в кучу — это boxing, и каждый раз он стоит аллокацию.

## Copy Semantics

Разница между struct и class в том, что копируется при присваивании: всё значение или только ссылка. Возьмём одну и ту же точку в двух вариантах:

```csharp
struct PointS { public int X; }
class  PointC { public int X; }

var a = new PointS { X = 1 }; var b = a; b.X = 10; // a.X == 1
var c = new PointC { X = 1 }; var d = c; d.X = 10; // c.X == 10
```

Struct — это value type: переменная хранит само значение, поэтому `b = a` копирует все поля, и дальше `a` и `b` живут независимо. Class — это reference type: переменная хранит ссылку на объект, поэтому `d = c` копирует только ссылку, и обе переменные смотрят на один и тот же объект.

```mermaid
flowchart LR
    subgraph S["struct: две копии"]
        A["a: X = 1"]
        B["b: X = 10"]
    end
    subgraph C["class: один объект"]
        VC["c"] --> O["PointC: X = 10"]
        VD["d"] --> O
    end
```

Value types — struct и enum (`int`, `DateTime`, `Guid`), reference types — class, массивы и `string`.

На практике главное следствие такое: передали struct в метод или положили в коллекцию — дальше вы работаете с копией, и её изменения до оригинала не дойдут.

## Passing Arguments

В C# аргумент по умолчанию передаётся в метод копией, и для class это тоже так: в метод уезжает копия ссылки.

```csharp
var order = new Order { Name = "A" };

void Rename(Order order)    { order.Name = "B"; }               // вызывающий увидит "B"
void Replace(Order order)   { order = new Order { Name = "C" }; } // вызывающий ничего не заметит
void Reset(ref Order order) { order = new Order { Name = "C" }; } // переменная вызывающего теперь на новом объекте
```

`Rename` меняет объект, на который смотрят обе ссылки, поэтому изменение видно снаружи. `Replace` перенаправляет только свою копию ссылки, а переменная вызывающего по-прежнему указывает на старый объект. Поэтому точная формулировка для интервью: reference type передаётся не «по ссылке», а как ссылка по значению.

```mermaid
flowchart LR
    V["order вызывающего"] --> O1["Order: Name = 'A'"]
    P["order в Replace"] -. "до присваивания" .-> O1
    P -- "после new Order" --> O2["Order: Name = 'C'"]
```

Модификатор `ref` передаёт саму переменную вызывающего, а не её копию. Присваивание внутри `Reset` меняет то, на что указывает переменная снаружи. Для struct `ref` ещё и экономит копирование: без него метод получает копию всех полей.

Отсюда классическая ошибка — метод, который «пересоздаёт» коллекцию через `items = new List<Item>()` без `ref`. Метод работает с новым списком, а вызывающий код продолжает видеть старый.

## Boxing and Unboxing

Struct можно положить в переменную типа `object`, но для этого runtime сначала копирует значение в новый объект в куче.

```csharp
int count = 42;
object boxed = count;     // в куче появился объект с копией 42
count = 43;
int back = (int)boxed;    // 42: копия не знает об изменении
long wrong = (long)boxed; // InvalidCastException
```

Это и есть boxing: runtime выделяет в куче объект со служебным заголовком и указателем на тип и копирует туда значение. Обратная операция, unboxing, проверяет, что внутри лежит ровно этот тип, и копирует значение обратно в переменную.

```mermaid
flowchart LR
    S["count = 42"] -- "boxing: копия" --> H["куча: заголовок, тип, 42"]
    R["boxed"] --> H
    H -- "unboxing: проверка, копия" --> B["back = 42"]
```

Проверка типа при unboxing строгая. Boxed `int` нельзя сразу привести к `long`, будет `InvalidCastException`: сначала `(int)boxed`, потом обычное приведение к `long`.

Отдельный случай — `int?`, то есть `int`, который может быть `null`. Boxing пустого `int?` даёт просто `null`. А `int?` со значением 5 превращается в обычный boxed `int`: `boxed.GetType()` покажет `System.Int32`.

Каждый boxing, как правило, — новый объект для GC, и в цикле на миллион итераций это миллион объектов.

## Hidden Boxing

Явный `(object)count` в коде встречается редко: boxing прячется там, где struct передают как `object` или interface.

- **Параметры `object` и `params object[]`.** `logger.LogInformation("Order {Id} paid", orderId)` боксит `orderId` при каждом вызове. Массив аргументов собирается ещё до вызова, поэтому boxing случается, даже если уровень Information выключен. Лечит это source generator `[LoggerMessage]`: он создаёт метод логирования с типизированными параметрами.
- **Приведение к interface.** Struct, переданная в параметр типа `IComparable` или `IFormattable`, боксится на входе в метод.
- **Методы `object`, которые struct не переопределила.** Вызов `Equals`, `GetHashCode` или `ToString` без своей реализации идёт через базовый тип и боксит значение.

Лечат generic-методом с constraint вместо interface-параметра:

```csharp
string Format(IFormattable value) => value.ToString("N2", null);                   // ❌ boxing на входе
string Format<T>(T value) where T : IFormattable => value.ToString("N2", null);    // ✅ без boxing
```

Для каждого value type JIT компилирует отдельную версию generic-метода, поэтому `ToString` вызывается прямо на значении, без копии в кучу.

В коде boxing не видно, зато его видно в профайлере аллокаций. Если среди самых частых объектов в куче стоит `System.Int32` или ваша struct, значит, она где-то боксится на горячем пути.

## Equality

По умолчанию class сравнивается по ссылке, а struct — по значениям полей.

```csharp
class  KeyC { public string Region; public int Id; }
struct KeyS { public string Region; public int Id; }

new KeyC { Region = "EU", Id = 1 }.Equals(new KeyC { Region = "EU", Id = 1 }); // false: два объекта
new KeyS { Region = "EU", Id = 1 }.Equals(new KeyS { Region = "EU", Id = 1 }); // true: поля равны
```

Для struct это делает `ValueType.Equals`. Для `KeyS` со `string Region` он сравнивает поля через reflection, и это медленно. Другой ключ он принимает как `object`, поэтому этот ключ ещё и боксится.

`GetHashCode` по умолчанию у такой struct ещё хуже: он считает hash только по одному полю, здесь по `Region`. Ключи `EU/1`, `EU/2` и `EU/3` получат одинаковый hash, и поиск в `Dictionary` с такими ключами превращается в перебор.

```mermaid
flowchart LR
    K1["EU/1"] --> H["hash от 'EU'"]
    K2["EU/2"] --> H
    K3["EU/3"] --> H
    H --> B["одна цепочка: 3 ключа"]
```

У `record class` и `record struct` компилятор сам генерирует сравнение по всем полям:

| Тип | `Equals` по умолчанию | `==` по умолчанию |
|---|---|---|
| class | ссылки | ссылки |
| struct | поля, медленно | не компилируется |
| record class | поля | поля |
| record struct | поля, быстро | поля |
| string | символы | символы |

Свою struct для ключа словаря проще всего объявить так:

```csharp
public readonly record struct KeyS(string Region, int Id);
```

Компилятор сгенерирует для неё `IEquatable<KeyS>` с типизированным `Equals`, который `Dictionary` вызывает без boxing, `GetHashCode` по всем полям и `==`.

## Mutable Structs

Если поля struct можно менять, легко изменить копию вместо оригинала и потерять изменение.

```csharp
interface IAddable { void Add(int n); }
struct Position : IAddable { public int Quantity; public void Add(int n) => Quantity += n; }
class Portfolio
{
    private readonly Position _total;
    private readonly List<Position> _positions = new() { new Position() };

    void Buy() => _total.Add(1);            // компилируется, но _total.Quantity остаётся 0
    void Fix() => _positions[0].Quantity++; // ❌ CS1612: индексатор вернул копию
}
```

С `readonly` полем компилятор молчит. Он не знает, меняет ли `Add` поля, поэтому вызывает метод на временной копии `_total` — это defensive copy. Изменение уходит в копию и пропадает.

```mermaid
flowchart LR
    F["_total: Quantity = 0"] -- "defensive copy" --> C1["копия: Quantity = 0"]
    C1 -- "Add(1)" --> C2["копия: Quantity = 1"]
    C2 -. "выброшена" .-> G["_total: Quantity = 0"]
```

Индексатор `List<T>` — это метод, и он возвращает копию элемента. Компилятор видит, что изменение такой копии бессмысленно, и не пропускает код. А вот с массивом `Position[]` тот же `[0].Quantity++` работает: элемент массива — это сама переменная, а не копия.

Третье место — interface. `IAddable boxed = _positions[0];` боксит struct, и `boxed.Add(1)` меняет копию в куче, а элемент списка остаётся прежним.

Лечат это `readonly struct`: такую struct после создания менять нельзя вообще. Компилятору незачем делать defensive copy, а изменить копию по ошибке просто не получится. Новое значение создают явно:

```csharp
public readonly record struct Position(int Quantity);

var total = new Position(1);
total = total with { Quantity = 2 }; // новое значение, старое никто не менял
```

Framework Design Guidelines прямо говорят не делать изменяемые value types.

## Choosing Struct or Class

Struct выгодна для маленьких неизменяемых значений, а почти всё остальное лучше делать class.

Выигрыш struct — отсутствие отдельной аллокации. Массив из миллиона точек-struct — это один объект в куче, а миллион точек-class — миллион объектов плюс массив ссылок на них. Зато struct копируется при каждом присваивании и вызове, и чем она больше, тем дороже каждая копия.

Microsoft в Framework Design Guidelines советует struct, только если у типа все четыре признака:

| Признак | struct | class |
|---|---|---|
| Что описывает | одно значение: id, сумма, координата | сущность: заказ, клиент |
| Размер | меньше 16 байт | любой |
| Изменяемость | неизменяемый | любая |
| Работа через `object` или interface | редко | часто |

Хороший пример — типизированный id вместо голого `int`:

```csharp
public readonly record struct OrderId(int Value);
public readonly record struct CustomerId(int Value);
```

`OrderId` нельзя по ошибке передать туда, где ждут `CustomerId`, а стоит он как `int`: 4 байта без аллокации и сравнение по значению из коробки. А вот struct на 64 байта, которую передают через десяток вызовов, проигрывает class: каждый вызов копирует все поля, а class передал бы одну ссылку.

## Key Takeaways

- Struct при присваивании и передаче копируется целиком, class копирует только ссылку на тот же объект.
- Reference type передаётся в метод как ссылка по значению; подменить переменную вызывающего можно только через `ref`.
- Boxing копирует struct в новый объект в куче; unboxing проверяет точный тип и копирует обратно.
- Boxing прячется в `object` и `params object[]`, в interface-параметрах и в непереопределённых `Equals` и `GetHashCode`; лечат generic с constraint.
- `Equals` по умолчанию у struct медленный, а `GetHashCode` считает hash по одному полю; для ключа нужны `IEquatable<T>` или `record struct`.
- Индексатор, `readonly` поле и interface дают копию struct, поэтому struct делают `readonly`.
- Struct подходит для маленького неизменяемого значения, которое редко боксится; остальное — class.

## Questions

> [!qard]- Чем value type отличается от reference type?
> Переменная value type хранит само значение, и присваивание копирует все поля. Переменная reference type хранит ссылку, и присваивание копирует ссылку на тот же объект.

> [!qard]- Reference type передаётся в метод по ссылке?
> Нет, передаётся копия ссылки. Метод может менять поля объекта, но присваивание параметру не затронет переменную вызывающего; для этого нужен `ref`.

> [!qard]- Что такое boxing и чем он плох?
> Это копирование struct в новый объект в куче, когда её используют как `object` или interface. Каждый boxing — аллокация, которая нагружает GC, а изменения копии не видны оригиналу.

> [!qard]- Где boxing случается незаметно?
> В параметрах `object` и `params object[]`, например в `logger.LogInformation`, при передаче struct как interface и при вызове непереопределённых `Equals`, `GetHashCode` или `ToString`. Обходят generic-методом с constraint.

> [!qard]- Что получится при boxing `int?`?
> Пустой `int?` превратится в `null`, а со значением — в обычный boxed `int`.

> [!qard]- Почему struct без своего `Equals` — плохой ключ `Dictionary`?
> `ValueType.Equals` для struct со ссылками внутри идёт через reflection и боксит аргумент, а `GetHashCode` берёт одно поле и даёт коллизии. Нужны `IEquatable<T>` и свой `GetHashCode` или `record struct`.

> [!qard]- Почему изменяемая struct — ошибка дизайна?
> Индексатор `List<T>`, `readonly` поле и приведение к interface незаметно дают копию, и изменение уходит в неё. `readonly struct` такие ошибки исключает.

> [!qard]- Когда выбирать struct вместо class?
> Когда тип — одно маленькое неизменяемое значение, меньше 16 байт, и его редко передают как `object` или interface. Иначе class.

## References

- [Value types — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/value-types)
- [Structure types — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct)
- [Method parameters — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/method-parameters)
- [Boxing and unboxing — C# programming guide](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/boxing-and-unboxing)
- [Nullable value types — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-value-types)
- [ValueType.Equals — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.valuetype.equals)
- [ValueType.GetHashCode — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.valuetype.gethashcode)
- [dotnet/runtime: ValueType.cs](https://github.com/dotnet/runtime/blob/main/src/coreclr/System.Private.CoreLib/src/System/ValueType.cs)
- [Records — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record)
- [Compiler Error CS1612](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs1612)
- [Choosing between class and struct — Framework Design Guidelines](https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/choosing-between-class-and-struct)
- [Struct design — Framework Design Guidelines](https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/struct)
- [High-performance logging — .NET](https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/high-performance-logging)
- [Avoid memory allocations and data copies — C#](https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/performance/)
