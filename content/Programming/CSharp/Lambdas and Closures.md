---
publish: true
title: Lambdas and Closures
created: 2026-12-10
modified: 2026-12-14T10:51:39.618Z
published: 2026-12-14T10:51:39.618Z
tags:
  - csharp
  - closures
  - performance
  - memory-management
summary: Во что компилятор превращает lambda, что именно она захватывает, почему for и foreach ведут себя по-разному, где lambda тихо аллоцирует и чем local function дешевле.
status: done
order: 21
prereqs:
  - "[[Delegates and Events]]"
---

> [!summary]
> Lambda — анонимная функция, которую компилятор превращает в delegate или в expression tree. Closure захватывает саму переменную, а не её значение, и переменная живёт, пока жив delegate.
> Захват стоит аллокаций в куче каждый раз, когда выполняется код, создающий lambda, поэтому на горячем пути берут `static` lambda с state аргументом или local function.

## Lambda Expressions

Что такое lambda, и во что её превращает компилятор?

Lambda — анонимная функция, которую пишут прямо в выражении: `o => o.Total > 100`. Формы две: expression lambda с одним выражением и statement lambda с блоком `{ }` и `return`.

Своего типа у lambda нет. Компилятор смотрит на целевой тип и делает из lambda либо delegate (`Func<Order, bool>`), либо expression tree (`Expression<Func<Order, bool>>`).

Delegate — ссылка на метод, её разбирает [[Delegates and Events]]. Expression tree — та же lambda в виде дерева объектов, которое EF Core переводит в SQL, см. [[LINQ]].

Если lambda ничего не захватывает, Roslyn создаёт delegate при первом использовании и потом переиспользует его. Спецификация это разрешает, но не требует: это деталь компилятора, а не гарантия языка.

С C# 10 lambda с явными типами параметров получает natural type, и её можно положить в `var`.

Одно тело, разные целевые типы:

```csharp
Func<Order, bool> isLarge = o => o.Total > 100;                  // delegate: готовый к вызову код
Expression<Func<Order, bool>> isLargeExpr = o => o.Total > 100;  // дерево объектов для EF Core
Func<Order, bool> isLargeBlock = o => { return o.Total > 100; }; // statement lambda: только delegate
var isLargeNatural = (Order o) => o.Total > 100;                 // C# 10: Func<Order, bool>
```

## Closures and Captured Variables

Lambda использует локальную переменную метода. Что она захватывает — значение или саму переменную?

Closure — lambda вместе с переменными внешнего метода, которые она использует. Такие переменные называют captured variables.

Lambda захватывает саму переменную. Метод и lambda читают и пишут одно место: если метод изменил переменную после создания lambda, lambda увидит новое значение, и наоборот.

Чтобы переменная пережила вызов метода, Roslyn кладёт её в объект скрытого класса в куче. Метод и lambda работают с полем этого объекта. Это деталь реализации, но она объясняет и время жизни, и аллокации.

Захваченная переменная живёт, пока жив delegate, а не до выхода из метода. Delegate, сохранённый в долгоживущем объекте, держит в памяти и переменную.

Lambda, которая обращается только к полям и методам экземпляра, захватывает `this`. Roslyn тогда не создаёт объект closure, аллоцируется только delegate. Как такая lambda в подписке на событие удерживает объект, разобрано в [[Memory Leaks]].

Параметры `ref`, `out` и `in` lambda захватить не может; подробности — в [[Parameters]].

Упрощённая иллюстрация: исходный метод и то, что примерно генерирует Roslyn. Имена условные, настоящие придумывает компилятор.

```csharp
// Исходный код
public List<Order> FindLarge(List<Order> orders, decimal minTotal)
{
    Func<Order, bool> isLarge = o => o.Total > minTotal;
    minTotal = 500;                          // lambda увидит 500
    return orders.Where(isLarge).ToList();
}

// Упрощённо: что делает компилятор (деталь реализации Roslyn)
sealed class FindLargeClosure
{
    public decimal minTotal;                 // захваченный параметр стал полем
    public bool IsLarge(Order o) => o.Total > minTotal;
}

public List<Order> FindLarge(List<Order> orders, decimal minTotal)
{
    var closure = new FindLargeClosure();    // аллокация 1: объект closure
    closure.minTotal = minTotal;
    Func<Order, bool> isLarge = closure.IsLarge; // аллокация 2: delegate
    closure.minTotal = 500;                  // метод пишет в то же поле, lambda увидит 500
    return orders.Where(isLarge).ToList();
}
```

## Loop Variable Capture

Цикл `for` запускает `Task` на каждый заказ, и каждая `Task` читает переменную цикла. Что она увидит?

У `for` одна переменная `i` на весь цикл: initializer выполняется один раз. Все lambda в цикле захватывают эту одну переменную. `Task.Run` выполняет работу позже, поэтому многие `Task` прочитают `i` уже после цикла, когда `i == orderIds.Length`, и получат `IndexOutOfRangeException`. Какое значение увидит каждая `Task`, зависит от момента запуска, гарантии нет.

С C# 5 `foreach` создаёт новую переменную на каждую итерацию, и каждая lambda получает свою. Цикл `for` при этом не меняли.

Исправление для `for`: скопировать значение в локальную переменную внутри тела цикла. Переменная из тела цикла создаётся заново на каждой итерации.

Рассылка уведомлений по заказам:

```csharp
for (var i = 0; i < orderIds.Length; i++)
{
    // ❌ BAD: все Task делят одну i; к запуску Task цикл часто уже закончился,
    // i == orderIds.Length → IndexOutOfRangeException
    tasks.Add(Task.Run(() => _notifications.SendAsync(orderIds[i])));
}

for (var i = 0; i < orderIds.Length; i++)
{
    var orderId = orderIds[i]; // ✅ GOOD: своя переменная на каждую итерацию
    tasks.Add(Task.Run(() => _notifications.SendAsync(orderId)));
}
```

## Hidden Allocations

Профайлер показывает аллокации в методе, где нет ни одного `new`. Откуда они?

В Roslyn lambda, которая захватывает локальную переменную или параметр, стоит две аллокации в куче: объект closure и delegate. Delegate создаётся заново при каждом вычислении такой lambda. Lambda без захвата аллоцирует только при первом использовании, а lambda с одним `this` — один delegate.

Первое средство — `static` lambda (C# 9). Ей запрещено захватывать локальные переменные, параметры и `this`, поэтому случайный захват становится ошибкой компиляции, а не аллокацией.

Второе средство — перегрузки API, которые принимают состояние аргументом. `ConcurrentDictionary.GetOrAdd(key, valueFactory, factoryArgument)` передаёт `factoryArgument` в factory. `string.Create(length, state, action)` передаёт `state` в callback; пример — в [[Strings and StringBuilder]]. Данные приходят параметром, и lambda можно сделать `static`.

С C# 11 Roslyn так же переиспользует delegate из method group на static метод, например `orders.Where(IsOverdue)`.

В .NET 10 JIT может разместить на стеке delegate, который не покидает метод, но объект closure всё равно уходит в кучу. Это оптимизация JIT, а не правило, см. [[Stack vs Heap]].

Эти приёмы окупаются на горячем пути, и только после замера аллокаций, см. [[Benchmarking]].

Кэш скидок по клиенту:

```csharp
// ❌ BAD: захват region → closure + delegate на каждом вызове, даже если ключ уже в кэше
var discount = _discounts.GetOrAdd(customerId, id => DiscountRules.Load(id, region));

// ✅ GOOD: static запрещает захват, region приходит аргументом factoryArgument
var cached = _discounts.GetOrAdd(customerId, static (id, r) => DiscountRules.Load(id, r), region);
```

## Local Functions

Чем local function отличается от lambda, и когда её выбрать?

Local function — именованный метод внутри другого метода (C# 7.0). Пока её не превратили в delegate, Roslyn кладёт захваченные переменные в struct, которую передают по ссылке, и аллокаций в куче нет. Если её передали как delegate, цена та же, что у lambda: closure и delegate.

Local function умеет рекурсию, generic-параметры и `yield return`. `static` local function (C# 8.0) запрещает захват.

| | Lambda | Local function |
|---|---|---|
| Захват | closure и delegate в куче | struct по ссылке, пока не стала delegate |
| Имя и рекурсия | нет имени | есть, рекурсия работает |
| Expression tree | expression lambda — да | — |
| Где удобна | короткое поведение как аргумент или delegate | helper с именем, несколькими statements или вызовами |

Захват без delegate:

```csharp
public decimal TotalWithDiscount(IReadOnlyList<Order> orders, decimal discount)
{
    decimal sum = 0;
    foreach (var order in orders)
        sum += Apply(order.Total);
    return sum;

    // discount захвачен через struct по ссылке: объекта closure в куче нет
    decimal Apply(decimal price) => price * (1 - discount);
}
```

## Pitfalls & Trade-offs

1. **Deferred LINQ читает изменённую переменную.** `Where` сохраняет lambda в объекте запроса, а запрос выполняется при переборе. Lambda держит переменную, поэтому перебор видит её текущее значение. Выигрыш — ленивый запрос; цена — результат зависит от того, когда его перебрали. См. [[LINQ]].
   ```csharp
   var minTotal = 100m;
   var large = orders.Where(o => o.Total > minTotal); // запрос ещё не выполнен
   minTotal = 1000m;
   var count = large.Count();                          // фильтр с 1000, а не со 100
   ```
2. **Data race на захваченной переменной.** Захваченная переменная доступна нескольким потокам одновременно. `+=` — это чтение и запись, параллельные прибавления затирают друг друга. Исправление: `Interlocked.Add`, а при большом числе элементов — перегрузка `Parallel.ForEach` с `localInit`/`localFinally`: каждая часть данных считает свою сумму, и в конце суммы складывают.
   ```csharp
   var itemCount = 0;
   Parallel.ForEach(orders, o => itemCount += o.Items.Count);                 // ❌ часть прибавлений теряется
   Parallel.ForEach(orders, o => Interlocked.Add(ref itemCount, o.Items.Count)); // ✅
   ```
3. **Одна closure на scope держит чужие данные.** Roslyn создаёт один closure-тип на lexical scope, и две lambda из одного scope могут делить один объект. Короткая lambda захватила большой список `orders`, долгоживущий callback таймера — только `customerId`. Список живёт, пока жив callback. Исправление: вынести одну из lambda в отдельный метод, чтобы у неё был свой scope.
4. **async lambda в `Action`.** `List<T>.ForEach` принимает `Action<T>`, и async lambda становится `async void`. Её нельзя дождаться, а исключение не поймать `try/catch` вокруг вызова; необработанное, оно скорее всего уронит приложение. Исправление — обычный `foreach` с `await`, см. [[Async and Await]].
   ```csharp
   orders.ForEach(async o => await _notifications.SendAsync(o));        // ❌ async void
   foreach (var order in orders) await _notifications.SendAsync(order); // ✅
   ```
5. **`static` lambda с state — не по умолчанию.** Выигрыш: ноль аллокаций на вызов и ошибка компиляции при случайном захвате. Цена: кортеж состояния и код, который читается хуже. В startup коде, `Configure` в DI и редких ветках выигрыш не виден, там обычная lambda понятнее.

## In Production

Pricing endpoint в API заказов. Скидка клиента берётся из `ConcurrentDictionary<int, decimal>`, почти каждый запрос попадает в кэш.

Симптом: dotnet-counters показывает высокий allocation rate и частые Gen0 GC. В профайлере среди главных аллокаций — closure-класс компилятора и `Func<int, decimal>`, хотя factory на попаданиях в кэш не вызывается.

Причина: lambda захватывает `region` и `this`, потому что вызывает instance-метод `LoadDiscount`. Аргументы вычисляются до вызова `GetOrAdd`, поэтому closure и delegate создаются на каждом запросе.

```csharp
public sealed class PricingService(IDiscountRepository repository)
{
    private readonly ConcurrentDictionary<int, decimal> _discounts = new();

    // ❌ BAD: closure (this + region) и delegate на каждом запросе, даже при попадании в кэш
    public decimal GetDiscount(int customerId, string region) =>
        _discounts.GetOrAdd(customerId, id => LoadDiscount(id, region));

    // ✅ GOOD: static lambda ничего не захватывает, delegate переиспользуется;
    // this и region едут в value tuple через factoryArgument
    public decimal GetDiscountNoAlloc(int customerId, string region) =>
        _discounts.GetOrAdd(
            customerId,
            static (id, state) => state.Service.LoadDiscount(id, state.Region),
            (Service: this, Region: region));

    private decimal LoadDiscount(int customerId, string region) =>
        repository.GetDiscount(customerId, region);
}
```

Исправление: перегрузка `GetOrAdd<TArg>` и `static` lambda. Попадание в кэш больше не аллоцирует ни closure, ни delegate. При гонке за один ключ factory может выполниться несколько раз, хотя в словарь попадёт одно значение, поэтому `LoadDiscount` должен быть безопасен для повтора.

## Questions

> [!qard]- Что такое closure? Lambda захватывает значение или переменную?
> Переменную: изменение с любой стороны видно другой стороне.
> Roslyn переносит захваченную переменную в объект скрытого класса, на который ссылается delegate.
> Отсюда время жизни до сборки delegate и риск удержать большой объект дольше, чем нужно.

> [!qard]- Что выведет `for` с `Task.Run(() => Console.WriteLine(i))`? А `foreach`?
> В `for` все задачи делят одну `i`. Чаще всего они печатают значение после цикла, но что увидит каждая задача, решает момент её запуска.
> В `foreach` с C# 5 у каждой итерации своя переменная, и задачи печатают свои элементы.
> Для `for` помогает `var id = i;` в теле цикла.

> [!qard]- Когда lambda аллоцирует, и как от этого избавиться?
> Без захвата — только первый раз; с одним `this` — delegate на каждое вычисление; с локальными переменными или параметрами — ещё и closure.
> Лечится `static` lambda и перегрузками со state аргументом, например `GetOrAdd<TArg>`.
> Делаю это только там, где замер показал аллокации: код со state читается хуже.

> [!qard]- Local function или lambda — в чём разница?
> Local function — именованный метод; без превращения в delegate она захватывает через struct и не трогает кучу.
> Ей доступны рекурсия, generics и `yield return`.
> Lambda удобнее для короткого поведения, которое передают в метод, а expression lambda ещё и превращается в expression tree для `IQueryable`.

> [!qard]- Чем `Func<Order, bool>` отличается от `Expression<Func<Order, bool>>` для одной и той же lambda?
> `Func` — скомпилированный код, его можно только вызвать. `Expression` — описание lambda в виде дерева, его можно разобрать.
> EF Core разбирает дерево и строит SQL. Тип выбирает перегрузка: методы `Enumerable` берут delegate, методы `Queryable` — expression tree.
> Поэтому `AsEnumerable()` перед фильтром переносит фильтрацию из базы в память.

## Related

- [[Programming/CSharp/index|C#]] — все заметки темы.
- [[Delegates and Events]] — типы delegate, `Func`/`Action`, multicast, события.
- [[Memory Leaks]] — подписки lambda на события и захват `this`.
- [[Stack vs Heap]] — escape analysis и delegate на стеке в .NET 10.
- [[Garbage Collection]] — цена аллокаций и паузы GC.
- [[LINQ]] — deferred execution и expression trees.
- [[Parameters]] — почему lambda не захватывает `ref`/`out`/`in`.
- [[Strings and StringBuilder]] — `string.Create` со `static` lambda и state.
- [[Async and Await]] — почему `async void` опасен.
- [[Benchmarking]] — как замерить аллокации.

## References

- Microsoft Learn — Lambda expressions and anonymous functions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions
- Microsoft Learn — Local functions: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/building-software/local-functions
- Microsoft Learn — The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — C# specification, Statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/statements
- C# standard (ECMA-334, v7), Expressions: https://raw.githubusercontent.com/dotnet/csharpstandard/standard-v7/standard/expressions.md
- Roslyn — Local functions feature doc: https://github.com/dotnet/roslyn/blob/main/docs/features/local-functions.md
- Microsoft Learn — ConcurrentDictionary.GetOrAdd: https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd
- Microsoft Learn — String.Create: https://learn.microsoft.com/en-us/dotnet/api/system.string.create
- Microsoft Learn — Parallel.ForEach with partition-local variables: https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/how-to-write-a-parallel-foreach-loop-with-partition-local-variables
- Microsoft Learn — Async return types: https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types
- Microsoft Learn — Deferred execution and lazy evaluation: https://learn.microsoft.com/en-us/dotnet/standard/linq/deferred-execution-lazy-evaluation
- Eric Lippert — Closing over the loop variable, part two: https://learn.microsoft.com/en-us/archive/blogs/ericlippert/closing-over-the-loop-variable-part-two
- .NET Blog — Understanding the cost of C# delegates: https://devblogs.microsoft.com/dotnet/understanding-the-cost-of-csharp-delegates/
- .NET Blog — Dissecting the local functions in C# 7: https://devblogs.microsoft.com/premier-developer/dissecting-the-local-functions-in-c-7/
- .NET Blog — Performance Improvements in .NET 10: https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-10/
- Stephen Cleary — Async/Await best practices (MSDN Magazine): https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/march/async-await-best-practices-in-asynchronous-programming
