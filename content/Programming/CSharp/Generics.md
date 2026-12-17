---
publish: true
title: Generics
created: 2026-07-09
modified: 2026-12-17T20:32:42.933Z
published: 2026-12-17T20:32:42.933Z
tags:
  - csharp
  - generics
  - variance
  - equality
summary: Generics дают один код для любого типа с проверкой типов при компиляции и без boxing; в runtime JIT строит свой машинный код для каждого value type и один общий для reference types.
format: focused
status: done
order: 16
---

> [!summary]
> Generics позволяют написать класс или метод один раз для любого типа: компилятор проверяет типы, а `int` в `List<int>` не боксится. В runtime `List<int>` и `List<string>` — разные типы. Для каждого value type JIT строит свой машинный код, для всех reference types — один общий.

## Generics vs Object

Generics решают простую задачу: написать коллекцию или метод один раз для любого типа и не потерять при этом проверку типов. До них универсальный код мог работать только с `object`. Так устроен старый `ArrayList`: в него можно положить что угодно, и в этом вся проблема.

```csharp
var old = new ArrayList();
old.Add(42);                         // int боксится: в куче появляется объект
old.Add("42");                       // компилятор не против
int sum = (int)old[0] + (int)old[1]; // InvalidCastException в runtime

var list = new List<int>();
list.Add(42);                        // без boxing: число ложится в массив
list.Add("42");                      // ошибка компиляции
```

`List<T>` объявляет вместо конкретного типа type parameter — `T`. Вызывающий код подставляет type argument: в `List<int>` это `int`, и для компилятора это уже список именно чисел. Ошибка с `"42"` ловится при сборке, а чтение `list[0]` не требует cast.

Вторая разница — в памяти. `ArrayList` хранит ссылки, поэтому каждое число живёт в куче отдельным объектом. `List<int>` хранит сами числа подряд в своём массиве:

```text
ArrayList   массив ссылок
            ┌─────┐
            │ ref ┼──--> box: int 1
            │ ref ┼──--> box: int 2
            │ ref ┼──--> box: int 3
            └─────┘

List<int>   массив int
            ┌───┬───┬───┐
            │ 1 │ 2 │ 3 │
            └───┴───┴───┘
```

На практике `ArrayList`, `Hashtable` и другие non-generic коллекции в новом коде не нужны: миллион чисел в `List<int>` — это один массив, а в `ArrayList` — ещё миллион мелких объектов, которые потом разбирает GC.

## Code Sharing and Specialization

В .NET generic-тип не исчезает после компиляции: `List<int>` и `List<string>` и в runtime остаются разными типами. IL у `List<T>` один, а машинный код JIT строит при первом использовании конкретного типа. Правило простое: каждый value type получает свой машинный код, а все reference types делят одно тело. Возьмём четыре списка в одном сервисе:

```mermaid
flowchart LR
    IL["IL: List#lt;T#gt;.Add"] --> A["List#lt;int#gt;"] --> X1["копирует 4 байта"]
    IL --> B["List#lt;long#gt;"] --> X2["копирует 8 байт"]
    IL --> C["List#lt;string#gt;"] --> X3["копирует адрес"]
    IL --> D["List#lt;Order#gt;"] --> X3
```

Для каждого value type JIT компилирует отдельное тело метода. `int` и `long` разного размера, поэтому и код, который их копирует и сравнивает, разный. Зато в нём нет ни boxing, ни cast.

Для reference types JIT компилирует одно тело на всех. Любая ссылка — это адрес одного размера, поэтому `Add` для `string` и для `Order` выглядит одинаково. В профайлере или отладчике такой код подписан `__Canon`: это имя стоит на месте любого reference type.

Этим .NET отличается от Java, где generics стираются при компиляции — это называют type erasure. Там `List<Integer>` хранит boxed числа, а в runtime остаётся просто `List`. В .NET `typeof(T)` внутри метода возвращает реальный тип.

Отсюда цена на практике. Новый класс в роли type argument не получает своей копии кода: код у reference types общий. А каждый новый struct в роли аргумента — это ещё одна компиляция JIT и ещё один кусок машинного кода, и всё это добавляет работы при прогреве.

## Constraints

Внутри generic-метода про `T` известно только одно: это какой-то `object`. Поэтому вызвать у него можно только методы `object`:

```csharp
static T Max<T>(T a, T b) => a.CompareTo(b) >= 0 ? a : b;  // ❌ у T нет CompareTo

static T Max<T>(T a, T b) where T : IComparable<T>
    => a.CompareTo(b) >= 0 ? a : b;                         // ✅
```

Запись `where T : IComparable<T>` — это constraint, обещание, что любой type argument реализует `IComparable<T>`. Компилятор проверяет его на стороне вызова: `Max(order1, order2)` не скомпилируется, если `Order` не реализует `IComparable<Order>`. Взамен компилятор разрешает вызывать методы интерфейса внутри метода.

| Constraint | Какой тип можно подставить | Что это даёт внутри |
|---|---|---|
| `where T : class` | только reference type | `null`, оператор `as` |
| `where T : struct` | только non-nullable value type | `T?` означает `Nullable<T>` |
| `where T : new()` | тип с public конструктором без параметров | `new T()` |
| `where T : Order` | `Order` или наследник | члены `Order` |
| `where T : IComparable<T>` | тип, который реализует интерфейс | методы интерфейса |
| `where T : unmanaged` | struct без ссылок внутри | `sizeof(T)` в unsafe-коде |

Interface constraint важен ещё и для скорости, когда в метод приходит struct:

```csharp
static void Close(IDisposable resource) => resource.Dispose();                // struct боксится
static void Close<T>(T resource) where T : IDisposable => resource.Dispose(); // без boxing
```

В первом методе struct превращается в объект в куче, иначе её не передать как интерфейс. Во втором JIT компилирует отдельный код для этой struct и вызывает `Dispose` напрямую. Поэтому в горячем коде, куда приходят struct, интерфейс берут через constraint, а не типом параметра.

## Comparing Values of T

Сравнить два значения `T` через `==` компилятор не даст. Вот простой поиск по массиву:

```csharp
static int IndexOf<T>(T[] items, T value)
{
    for (int i = 0; i < items.Length; i++)
        if (items[i] == value) return i; // ❌ CS0019: == нельзя применить к T
    return -1;
}
```

Оператор `==` выбирается при компиляции, а про `T` неизвестно, есть ли у него свой `==`. А вот проверка `value == null` компилируется и для `T` без constraints. Для `int` и других struct, кроме `Nullable<T>`, она всегда `false`.

Вариант `items[i].Equals(value)` компилируется, но про `T` компилятор знает только `Equals(object)` и всегда вызывает его. Поэтому struct в `value` боксится на каждой итерации, даже если она реализует `IEquatable<T>`.

Правильный путь — `EqualityComparer<T>.Default.Equals(items[i], value)`. `EqualityComparer<T>.Default` — готовый компаратор, который runtime один раз подбирает под конкретный `T`:

```mermaid
flowchart TD
    D["EqualityComparer.Default"] --> Q{"есть IEquatable#lt;T#gt;?"}
    Q -- да --> E1["Equals(T), без boxing"]
    Q -- нет --> E2["Equals(object)"] --> B["boxing у struct"]
```

Для `string`, enum и `Nullable<T>` у runtime есть свои отдельные компараторы. Этим же компаратором пользуются `List<T>.Contains`, `Dictionary` и `HashSet`, если свой не передан. Поэтому свой struct, который кладут в коллекции, реализует `IEquatable<T>`: иначе каждое сравнение в поиске боксит.

### Reference Equality under class

При `where T : class` оператор `==` компилируется, но сравнивает только ссылки. Даже для `string`, у которой есть свой `==`, внутри generic-метода сработает сравнение адресов:

```csharp
static bool Same<T>(T a, T b) where T : class => a == b;

var x = "order-42";
var y = string.Concat("order-", "42"); // та же строка, но новый объект
Console.WriteLine(x == y);     // True
Console.WriteLine(Same(x, y)); // False
```

Компилятор знает про `T` только то, что это ссылка, и подставляет единственный `==`, который подходит любой ссылке. Для сравнения по значению всё равно нужен `EqualityComparer<T>.Default`.

## Variance

`IEnumerable<string>` можно отдать туда, где ждут `IEnumerable<object>`, а `List<string>` туда, где ждут `List<object>`, — нельзя:

```csharp
IEnumerable<object> items = new List<string> { "a" }; // ✅
List<object> list = new List<string> { "a" };         // ❌ ошибка компиляции
list.Add(42); // если бы прошло, в списке строк оказалось бы число
```

Разница в том, что `IEnumerable<T>` только отдаёт `T` наружу, а `List<T>` ещё и принимает его в `Add`. Отдать строку как `object` безопасно, а принять `object` в список строк — нет. Интерфейс объявляет это словами `out` и `in`:

- **Covariance, `out T`.** `T` только возвращается, поэтому тип с более конкретным аргументом подходит туда, где ждут более общий. Так объявлены `IEnumerable<out T>` и `IReadOnlyList<out T>`.
- **Contravariance, `in T`.** `T` только принимается, и направление обратное: `IComparer<object>` подходит туда, где ждут `IComparer<string>`. Кто умеет сравнивать любые объекты, сравнит и строки. Так объявлены `IComparer<in T>` и `IEqualityComparer<in T>`.

```mermaid
flowchart LR
    A["IEnumerable#lt;string#gt;"] -- "out ✅" --> B["IEnumerable#lt;object#gt;"]
    C["IComparer#lt;object#gt;"] -- "in ✅" --> D["IComparer#lt;string#gt;"]
    E["List#lt;string#gt;"] -. "❌ класс" .-> F["List#lt;object#gt;"]
    G["IEnumerable#lt;int#gt;"] -. "❌ value type" .-> H["IEnumerable#lt;object#gt;"]
```

У variance два ограничения. Она работает только у интерфейсов и делегатов, а классы вроде `List<T>` всегда invariant — аргумент у них не заменяется вообще. И она работает только для reference types. Поэтому `IEnumerable<int>` не станет `IEnumerable<object>`. Variance отдаёт ту же ссылку под другим типом, а для `int` пришлось бы создать новый boxed объект.

### Array Covariance

Массивы reference types ковариантны со времён первого .NET, но без защиты компилятора:

```csharp
object[] items = new string[2];
items[0] = 42; // ❌ компилируется, а в runtime ArrayTypeMismatchException
```

Чтобы это поймать, runtime проверяет тип при записи элемента в массив reference types. Эту проверку оплачивает и корректный код. Обычно же нужно другое: отдать список строк как список объектов, и чтобы при этом не было записи, которая может упасть. Поэтому из API отдают `IReadOnlyList<T>`: он ковариантен безопасно, потому что записать в него нечего.

## Static Fields per Closed Type

Static field в generic-классе не один на все `T`, а свой для каждого набора аргументов. Возьмём счётчик:

```csharp
static class Counter<T> { public static int Count; }

Counter<Order>.Count++;
Counter<Order>.Count++;
Counter<Customer>.Count++;
```

| Тип | `Count` |
|---|---|
| `Counter<Order>` | 2 |
| `Counter<Customer>` | 1 |
| `Counter<int>` | 0 |

`Counter<Order>` и `Counter<Customer>` — разные closed generic types, то есть generic-типы с уже подставленными аргументами. У каждого свои static fields и свой static constructor, который runtime вызывает отдельно для каждого. Это верно и для reference types: машинный код у `Counter<Order>` и `Counter<Customer>` общий, а поля всё равно раздельные.

На этом строят самый быстрый кэш по типу: значение для `T` лежит в static field и считается один раз, без словаря и без lock. Так устроены `EqualityComparer<T>.Default` и `Array.Empty<T>()`:

```csharp
static class ColumnCache<T>
{
    public static readonly string[] Names =
        typeof(T).GetProperties().Select(p => p.Name).ToArray(); // reflection один раз на тип
}

var columns = ColumnCache<Order>.Names; // дальше просто чтение поля
```

Runtime гарантирует, что инициализация static fields типа отработает один раз, даже если первый доступ придёт из многих потоков сразу.

Обратная сторона — «общее» состояние в generic базовом классе на деле не общее. Если в `Repository<T>` объявить `private static readonly SemaphoreSlim _gate`, чтобы пускать к базе по одному, то `Repository<Order>` и `Repository<Customer>` получат по своему семафору и войдут одновременно. Состояние, которое должно быть одно на всех, выносят в non-generic класс.

## Key Takeaways

- Generics дают проверку типов при компиляции и убирают boxing и cast, которые были у `object` и `ArrayList`.
- В runtime generic-типы реальные: для каждого value type JIT строит свой код, для всех reference types — один общий с `__Canon`.
- Каждый новый struct в роли type argument — это ещё одна компиляция JIT.
- Constraint обещает компилятору свойства `T` и открывает их внутри метода. Interface constraint вызывает метод на struct без boxing.
- `==` для `T` без constraints не компилируется, а при `where T : class` сравнивает ссылки. Значения сравнивают через `EqualityComparer<T>.Default`.
- `out T` — covariance, `in T` — contravariance. Работают только у интерфейсов и делегатов и только для reference types.
- Массивы ковариантны без проверки компилятора и падают с `ArrayTypeMismatchException`.
- Static fields у каждого closed generic type свои: это быстрый кэш по типу и ловушка для «общего» lock.

## Questions

> [!qard]- Что дают generics по сравнению с `object`?
> Проверку типов при компиляции и отсутствие cast. Для value types ещё и отсутствие boxing: `List<int>` хранит числа прямо в массиве.

> [!qard]- Один ли машинный код у `List<int>` и `List<string>`?
> Нет. Для каждого value type JIT компилирует отдельный код, а все reference types делят один общий, поэтому `List<string>` и `List<Order>` используют одно тело.

> [!qard]- Чем generics в .NET отличаются от Java?
> В Java аргументы стираются при компиляции, и в runtime остаётся просто `List`. В .NET `List<int>` и `List<string>` — разные типы в runtime, и `typeof(T)` возвращает реальный тип.

> [!qard]- Почему метод с `where T : IDisposable` не боксит struct, а метод с параметром `IDisposable` боксит?
> Чтобы передать struct как интерфейс, runtime копирует её в объект в куче, то есть боксит. С constraint JIT компилирует отдельный код под эту struct и вызывает метод напрямую.

> [!qard]- Как правильно сравнить два значения `T`?
> Через `EqualityComparer<T>.Default.Equals(a, b)`: для типа с `IEquatable<T>` он вызывает `Equals(T)` без boxing. `==` для `T` без constraints не компилируется, а при `where T : class` сравнивает ссылки.

> [!qard]- Почему `List<string>` нельзя присвоить в `List<object>`, а `IEnumerable<string>` в `IEnumerable<object>` можно?
> `List<T>` принимает `T` в `Add`, и через `List<object>` в список строк можно было бы положить число. `IEnumerable<out T>` только отдаёт `T`, поэтому он ковариантен.

> [!qard]- Чем опасна ковариантность массивов?
> `object[] a = new string[1]` компилируется, а запись `a[0] = 42` падает с `ArrayTypeMismatchException`. Runtime проверяет тип при каждой записи в такой массив.

> [!qard]- Сколько копий static field у `Counter<T>`?
> По одной на каждый closed generic type: у `Counter<Order>` и `Counter<Customer>` поля разные. На этом строят кэш по типу, но «общий» lock в generic-классе так разделяется по `T`.

## References

- [Generics in .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/generics/)
- [Generics in the runtime — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/generics-in-the-run-time)
- [Constraints on type parameters — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/constraints-on-type-parameters)
- [Covariance and contravariance in generics — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/generics/covariance-and-contravariance)
- [EqualityComparer<T>.Default — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default)
- [ArrayTypeMismatchException — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.arraytypemismatchexception)
- [C# specification: Classes, static fields in generic classes — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes)
- [dotnet/runtime: Shared generics design (Book of the Runtime)](https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/shared-generics.md)
