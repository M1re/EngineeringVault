---
publish: true
title: LINQ
created: 2026-07-09
modified: 2026-12-14T16:21:03.682Z
published: 2026-12-14T16:21:03.682Z
tags:
  - csharp
  - linq
  - deferred-execution
  - iqueryable
summary: Во что компилятор превращает LINQ-запрос, когда он выполняется, какие операторы читают источник целиком, чем IEnumerable отличается от IQueryable и как EF Core читает expression tree.
status: done
order: 19
prereqs:
  - "[[Arrays and Iterators]]"
  - "[[Extension Methods]]"
---

> [!summary]
> LINQ — набор операторов (`Where`, `Select`, `OrderBy`, …) в виде extension methods над `IEnumerable<T>` и `IQueryable<T>`. Почти все операторы, которые возвращают последовательность, отложенные: запрос выполняется при переборе, а не в строке, где его написали.
> Над `IEnumerable<T>` лямбда — delegate, и фильтр идёт в памяти. Над `IQueryable<T>` лямбда — expression tree, и provider (EF Core) переводит его в SQL. От этой разницы зависит, уйдёт фильтр в базу или вся таблица приедет в память.

## Query Syntax and Operators

Что такое LINQ, и во что компилятор превращает `from o in orders where … select …`?

LINQ (Language-Integrated Query) — набор операторов `Where`, `Select`, `GroupBy` и других. Это extension methods в двух static classes: `Enumerable` над `IEnumerable<T>` и `Queryable` над `IQueryable<T>`. Как компилятор находит их, разобрано в [[Extension Methods]].

Query syntax — только синтаксис. Компилятор переписывает его в вызовы тех же методов, и обе формы семантически одинаковы:

```csharp
var ids = from o in orders
          where o.CustomerId == customerId
          orderby o.CreatedAt
          select o.Id;
// компилятор пишет: orders.Where(o => o.CustomerId == customerId).OrderBy(o => o.CreatedAt).Select(o => o.Id)
```

В C# query syntax переводится только в `Where`, `Select`, `SelectMany`, `Join`, `GroupJoin`, `OrderBy`/`ThenBy` (и их `Descending`-варианты), `GroupBy` и `Cast`. `Count`, `First`, `Take`, `Distinct` и `ToList` вызывают как методы. Поэтому на практике пишут method syntax. Query syntax удобнее для `join`, `let` и нескольких `from`.

Операторы делятся по результату. Одни возвращают последовательность: `Where`, `Select`, `OrderBy`. Другие возвращают одно значение или готовую коллекцию: `Count`, `First`, `Sum`, `ToList`. От этого зависит, когда запрос выполняется.

## Deferred Execution

Когда на самом деле выполняется `orders.Where(o => o.Status == OrderStatus.Pending)`?

Не в этой строке. Deferred execution — отложенное выполнение: вызов оператора только строит объект-запрос, а работа идёт при переборе. `Where` проверяет аргументы и возвращает новый объект-итератор. Как устроен такой iterator, описано в [[Arrays and Iterators]].

Почти все операторы, которые возвращают `IEnumerable<T>`, отложенные. Сразу выполняют запрос `ToList`, `ToArray`, `ToDictionary`, `ToLookup`, `Count`, `Any`, `First`, `Single`, `Sum`, `Max` и цикл `foreach`.

Цепочка `Where → Select` — это вложенные enumerators. `ToList` тянет элемент из `Select`, `Select` тянет из `Where`, `Where` — из источника. Каждый элемент проходит всю цепочку, прежде чем читается следующий:

```csharp
var totals = orders
    .Where(o => { Console.WriteLine($"where #{o.Id}"); return o.Status == OrderStatus.Pending; })
    .Select(o => { Console.WriteLine($"select #{o.Id}"); return o.Total; });
// ничего не напечатано: запрос только построен

List<decimal> list = totals.ToList();
// where #1, select #1, where #2, where #3, select #3, …
// заказ #2 не Pending: Where его отбросил, до Select он не дошёл
```

```mermaid
flowchart LR
    L["ToList"] -- "MoveNext: дай следующий" --> S["Select"]
    S -- "MoveNext" --> W["Where"]
    W -- "MoveNext" --> O["orders"]
    O -- "Order" --> W
    W -- "Order, если Pending" --> S
    S -- "o.Total" --> L
```

Что из этого следует:

- каждый перебор выполняет запрос заново — ловушку двойного перебора разбирает [[Arrays and Iterators]];
- запрос видит данные источника на момент перебора, а не на момент создания;
- `null` вместо источника `Where` замечает сразу, при вызове, а исключение внутри лямбды вылетает только при переборе.

Правило: нужно несколько проходов или стабильный snapshot данных — материализуйте запрос один раз через `ToList()`.

## Streaming and Buffering

Почему `orders.Where(...).First()` останавливается на первом совпадении, а `orders.OrderBy(...).First()` читает всю последовательность?

Оба оператора отложенные. Разница в том, как они читают источник, когда перебор уже начался.

Streaming operator отдаёт результат, как только может его построить, и не читает источник целиком. Это `Where`, `Select`, `Take`, `Skip`, `Concat`, `Distinct`. Такой оператор работает и с бесконечной последовательностью, и с большим потоком строк из базы.

Non-streaming (buffering) operator сначала читает весь источник в структуру данных и только потом отдаёт первый элемент. Это сортировка и группировка: `OrderBy`, `ThenBy`, `GroupBy`, `Reverse`. У `Join` и `GroupJoin` первая (outer) последовательность идёт потоком, а вторая читается не потоково.

Отсюда цена. `OrderBy` над миллионом заказов держит миллион заказов в памяти. `Take(10)` после `OrderBy` не спасает: сортировке нужен весь источник. `ToList` тоже читает всё, но это не отложенный оператор, а материализация.

`Distinct` и `GroupBy` сравнивают элементы через `Equals`/`GetHashCode` по умолчанию или через переданный comparer. Как это работает, разобрано в [[Equality and Hashing]].

В современном .NET `OrderBy(...).First()` не сортирует, а ищет минимум за один проход. Это деталь реализации, а не гарантия, и все элементы он всё равно читает.

| Операторы | Как выполняются | Читают весь источник до первого результата? |
|---|---|---|
| `Where`, `Select`, `Take`, `Skip`, `Concat`, `Distinct` | deferred, streaming | нет |
| `OrderBy`, `ThenBy`, `GroupBy`, `Reverse` | deferred, non-streaming | да |
| `Join`, `GroupJoin` | outer — streaming, inner — non-streaming | inner — да |
| `ToList`, `ToArray`, `Sum` | immediate | да, сразу при вызове |

## IEnumerable vs IQueryable

Чем `IQueryable<T>` отличается от `IEnumerable<T>`, и где выполняется `Where`?

Частый миф: `IEnumerable<T>` — это «уже загруженные данные». Нет: оба типа отложенные. `IEnumerable<T>` — последовательность, которую перебирают в этом процессе.

`Enumerable.Where` принимает `Func<Order, bool>`. Это delegate, то есть скомпилированный код. Он выполняется в памяти, по одному элементу.

`Queryable.Where` принимает `Expression<Func<Order, bool>>`. Expression tree — лямбда, сохранённая как дерево объектов, которое можно прочитать. `Queryable.Where` предикат не выполняет. Он дописывает свой вызов в дерево запроса и передаёт дерево в `Provider.CreateQuery`.

`IQueryable<T>` наследует `IEnumerable<T>` и хранит три вещи: `Expression`, `ElementType` и `Provider`. При переборе provider выполняет всё дерево целиком: EF Core переводит его в SQL. Запросы, которые возвращают одно значение (`Count`, `First`), идут через `Provider.Execute`.

Граница — `AsEnumerable()` или `ToList()`: после них работает `Enumerable` в памяти процесса. `AsEnumerable` отдаёт строки потоком, `ToList` сначала собирает их в список. Какой `Where` вызовется, компилятор решает по статическому типу переменной. Баг с репозиторием, который вернул `IEnumerable<Order>`, разобран в [[Extension Methods]].

| | `IEnumerable<T>` | `IQueryable<T>` |
|---|---|---|
| Операторы | `Enumerable` | `Queryable` |
| Лямбда | `Func<T, bool>` — delegate | `Expression<Func<T, bool>>` — дерево |
| Где выполняется | в памяти процесса | там, куда provider переведёт запрос (EF Core — в БД) |
| Кто выполняет | код delegate | `IQueryProvider` |
| Свой метод в лямбде | просто вызывается | provider не может его перевести |
| Отложенное выполнение | да | да |

## Expression Trees

Как EF Core читает лямбду `o => o.Total > minTotal`, если это скомпилированный код?

Для EF Core это не код. Ту же лямбду, присвоенную `Expression<Func<Order, bool>>`, компилятор превращает в код, который строит дерево объектов:

```csharp
decimal minTotal = 100m;
Func<Order, bool> inMemory = o => o.Total > minTotal;           // delegate: готовый код, внутрь не заглянуть
Expression<Func<Order, bool>> forSql = o => o.Total > minTotal; // данные: узел сравнения, o.Total и minTotal
```

Provider обходит дерево узел за узлом (visitor) и строит из него SQL. Захваченную переменную `minTotal` EF Core превращает в параметр SQL, а не в литерал.

Ограничение компилятора: дерево строится только из expression lambda. Лямбда с телом `{ }` даёт ошибку CS0834, присваивание внутри — CS0832.

Ограничение provider: метод, которого provider не знает, он перевести не может. `Where(o => o.IsOverdue())` в EF Core 3.0+ бросает исключение во время выполнения. В последнем `Select` такой метод выполняется на клиенте. Подробности — в [[Entity Framework Core]].

`Compile()` превращает дерево обратно в delegate. Под Native AOT деревья не компилируются, а интерпретируются, и это медленнее. Связь с reflection — в [[Reflection]].

## LINQ Cost

LINQ медленный? Когда в hot path лучше написать `for`?

LINQ to Objects платит за удобство. Операторы вроде `Where` создают объект-итератор в куче. Лямбда с захватом переменной добавляет closure-объект. На каждый элемент идёт вызов через delegate. Подробно — в [[Lambdas and Closures]].

`static` лямбда (C# 9+) не может захватить переменную, поэтому closure-объект не создаётся.

Для бизнес-логики и запросов к БД эти аллокации — шум рядом с I/O. В hot path (миллионы элементов, вызов на каждый request) сначала профилируйте. Цикл `for` по массиву или `Span<T>` не аллоцирует.

`Count()` на `ICollection<T>` берёт готовое свойство `Count`, а ленивую последовательность перебирает целиком. `Any()` останавливается на первом элементе.

## Pitfalls & Trade-offs

1. **Захваченная переменная меняется до перебора.** Запрос использует значение на момент перебора, а не на момент создания:
   ```csharp
   decimal minTotal = 100m;
   var bigOrders = orders.Where(o => o.Total > minTotal);
   minTotal = 1_000m;
   var list = bigOrders.ToList(); // фильтр по 1 000, а не по 100
   ```
   Исправление: не меняйте переменную, которую захватил запрос, или выполните запрос до изменения. См. [[Lambdas and Closures]].

2. **`Select` ради side effects.** Документация прямо советует не вызывать в запросе методы с side effects:
   ```csharp
   var notified = orders.Select(o => { _notifier.Send(o.Id); return o; }); // ничего не отправлено
   var first = notified.ToList();  // уведомления ушли
   var again = notified.ToList();  // второй перебор: каждое уведомление ушло ещё раз
   ```
   Исправление: для действий — `foreach`, LINQ — только для запросов.

3. **`Count() > 0` вместо `Any()`.** Проверка «есть ли хоть один Pending» через `Count()` читает все заказы, даже если подошёл уже первый:
   ```csharp
   bool hasPending = orders.Where(o => o.Status == OrderStatus.Pending).Count() > 0; // ❌ все заказы
   bool hasPending2 = orders.Any(o => o.Status == OrderStatus.Pending);              // ✅ до первого Pending
   ```

4. **`FirstOrDefault` на value type.** `FirstOrDefault` на value type возвращает `default`: для `decimal` это 0, и его не отличить от «платёж на 0»:
   ```csharp
   decimal amount = payments.Where(p => p.OrderId == orderId).Select(p => p.Amount).FirstOrDefault(); // 0: платежа нет или он на 0?
   ```
   Исправление: спроецировать в nullable — `.Select(p => (decimal?)p.Amount).FirstOrDefault()` вернёт `null`, если платежа нет; или перегрузка `FirstOrDefault(source, defaultValue)` (.NET 6+).

5. **`Single` vs `First`.** `Single` бросает `InvalidOperationException`, если элементов ноль или больше одного. Чтобы убедиться, что второго нет, `Single` должен читать дальше первого совпадения. Компромисс: `Single` рано ловит битые данные (дубль заказа), но платит лишним чтением и исключением в production, когда данные грязные.

## In Production

Ночной job сверки в `OrdersApi`. Платёжный провайдер присылает файл расчётов, job сравнивает сумму платежей по каждому заказу с `Order.Total`. Сценарий для иллюстрации: около 50 000 заказов и 50 000 платежей в памяти.

Симптом: каждый `Where` сканирует весь список платежей, это около 2,5 млрд сравнений. В тестах со 100 строками job быстрый, а в production время растёт квадратично вместе с объёмом. `ToLookup` строит индекс за один проход, и поиск по ключу идёт по хешу. Для заказа без платежей lookup возвращает пустую последовательность, а не `KeyNotFoundException`.

```csharp
// ❌ BAD: для каждого заказа Where сканирует все платежи → O(n·m)
foreach (var order in orders)
{
    decimal paid = payments.Where(p => p.OrderId == order.Id).Sum(p => p.Amount);
    if (paid != order.Total) mismatches.Add(order.Id);
}

// ✅ GOOD: один проход строит lookup → O(n + m)
ILookup<int, Payment> paymentsByOrder = payments.ToLookup(p => p.OrderId);
foreach (var order in orders)
{
    decimal paid = paymentsByOrder[order.Id].Sum(p => p.Amount); // поиск по хешу вместо скана
    if (paid != order.Total) mismatches.Add(order.Id);
}
```

## Questions

> [!qard]- Что такое deferred execution в LINQ, и какие методы выполняют запрос сразу?
> Оператор вроде `Where` только строит запрос, а работа идёт при переборе. Элементы тянутся через цепочку enumerators по одному.
> Сразу выполняют `ToList`, `ToArray`, `ToDictionary`, `ToLookup` и скалярные `Count`, `Any`, `First`, `Single`, `Sum`, `Max`.
> Каждый перебор выполняет запрос заново и видит текущие данные. Нужен стабильный snapshot — `ToList()` один раз.

> [!qard]- Чем `IEnumerable<T>` отличается от `IQueryable<T>`?
> Оба отложенные. `Enumerable.Where` принимает `Func` и фильтрует в памяти процесса. `Queryable.Where` принимает `Expression<Func>` и дописывает узел в дерево.
> При переборе `IQueryable<T>` provider переводит всё дерево в запрос к источнику, EF Core — в SQL.
> Какой оператор вызовется, решает статический тип переменной. Если `DbSet` лежит в переменной типа `IEnumerable<Order>`, фильтр выполнится в памяти.

> [!qard]- Что такое streaming и buffering операторы? Почему `OrderBy` нельзя применить к бесконечной последовательности?
> Streaming (`Where`, `Select`, `Take`) отдаёт результат, не дочитав источник. Buffering (`OrderBy`, `GroupBy`, `Reverse`) сначала читает весь источник в память.
> Сортировка не знает минимум, пока не увидит все элементы, поэтому на бесконечной последовательности первый `MoveNext` не вернётся.
> Цена buffering — память под весь источник, и `Take` после `OrderBy` её не уменьшает.

> [!qard]- Что такое expression tree, и почему EF Core падает на `Where(o => o.IsOverdue())`?
> Лямбда, присвоенная `Expression<Func<...>>`, компилируется в код, который строит дерево объектов, а не в delegate. Provider обходит дерево и строит SQL.
> Свой метод `IsOverdue` provider перевести не может. С EF Core 3.0 это исключение во время выполнения везде, кроме последнего `Select`.
> Исправление: выразить условие через поля сущности или явно перейти в память через `AsEnumerable()`, понимая, что строки придут в процесс.

> [!qard]- LINQ медленный? Когда вы замените его циклом?
> Для бизнес-логики и запросов к БД цена LINQ — шум рядом с I/O. Она в объектах-итераторах, closure-объектах и вызове delegate на каждый элемент.
> В hot path на миллионах элементов профилирую и при необходимости пишу `for` по массиву или `Span<T>`.
> Чаще бьёт алгоритм: `Where` в цикле даёт O(n·m), а `ToLookup` один раз — O(n + m).

## Related

- [[Programming/CSharp/index|C#]] — все заметки темы.
- [[Arrays and Iterators]] — `yield`, iterator и двойной перебор.
- [[Extension Methods]] — как компилятор выбирает `Enumerable.Where` или `Queryable.Where`.
- [[Lambdas and Closures]] — захват переменных и closure-объекты.
- [[Equality and Hashing]] — comparers для `Distinct` и `GroupBy`.
- [[Entity Framework Core]] — что EF Core переводит в SQL и что выполняет на клиенте.
- [[Reflection]] — `Expression.Compile()` и Native AOT.
- [[Collections Internals]] — `List<T>`, `Dictionary<TKey, TValue>` и `Lookup` под капотом.
- [[Parallel Programming]] — PLINQ.
- [[Async Streams]] — `IAsyncEnumerable<T>`.

## References

- C# specification — Query expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Write LINQ queries: https://learn.microsoft.com/en-us/dotnet/csharp/linq/get-started/write-linq-queries
- Microsoft Learn — Query expression basics: https://learn.microsoft.com/en-us/dotnet/csharp/linq/get-started/query-expression-basics
- Microsoft Learn — Introduction to LINQ queries (classification by manner of execution): https://learn.microsoft.com/en-us/dotnet/csharp/linq/get-started/introduction-to-linq-queries
- dotnet/runtime — Where.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Linq/src/System/Linq/Where.cs
- dotnet/runtime — OrderedEnumerable.SpeedOpt.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Linq/src/System/Linq/OrderedEnumerable.SpeedOpt.cs
- Microsoft Learn — IQueryable<T>: https://learn.microsoft.com/en-us/dotnet/api/system.linq.iqueryable-1
- Microsoft Learn — IQueryable: https://learn.microsoft.com/en-us/dotnet/api/system.linq.iqueryable
- Microsoft Learn — IQueryProvider: https://learn.microsoft.com/en-us/dotnet/api/system.linq.iqueryprovider
- Microsoft Learn — Queryable.Where: https://learn.microsoft.com/en-us/dotnet/api/system.linq.queryable.where
- Microsoft Learn — Expression trees: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/expression-trees/
- Microsoft Learn — Expression tree restrictions (CS0832, CS0834): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/expression-tree-restrictions
- Microsoft Learn — Lambda expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions
- Microsoft Learn — Expression<TDelegate>.Compile: https://learn.microsoft.com/en-us/dotnet/api/system.linq.expressions.expression-1.compile
- Microsoft Learn — Native AOT deployment: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/
- Microsoft Learn — EF Core client vs. server evaluation: https://learn.microsoft.com/en-us/ef/core/querying/client-eval
- Microsoft Learn — EF Core efficient querying: https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying
- Microsoft Learn — Enumerable.Count: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.count
- Microsoft Learn — Enumerable.Any: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.any
- Microsoft Learn — Enumerable.Single: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.single
- Microsoft Learn — Enumerable.FirstOrDefault: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.firstordefault
- Microsoft Learn — Enumerable.ToLookup: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.tolookup
- Microsoft Learn — Lookup\<TKey,TElement>.Item: https://learn.microsoft.com/en-us/dotnet/api/system.linq.lookup-2.item
