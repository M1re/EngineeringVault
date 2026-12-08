---
publish: true
title: Arrays and Iterators
created: 2026-12-06
modified: 2026-12-08T14:13:58.366Z
published: 2026-12-08T14:13:58.366Z
tags:
  - csharp
  - iterators
  - collections
  - deferred-execution
summary: Массив против List<T>, во что компилируется foreach, как работают yield, finally и сгенерированная state machine, и почему проверка аргументов в итераторе срабатывает поздно.
status: done
order: 5
prereqs:
  - "[[CSharp Fundamentals]]"
  - "[[Value vs Reference Types]]"
---

> [!summary]
> Массив — один блок памяти фиксированной длины. `foreach` — синтаксис поверх `GetEnumerator`, `MoveNext` и `Dispose`. Метод с `yield return` компилятор переписывает в класс-state machine, которая выполняет тело только при переборе.
> Отсюда реальные баги: проверка аргументов срабатывает в чужом методе, `try/catch` вокруг вызова ничего не ловит, а брошенный enumerator держит файл открытым.
> Основы (`IEnumerator<T>`, как устроен iterator в общих чертах, повторный перебор) — в хабе [[CSharp Fundamentals|C# Fundamentals]]; здесь то, что спрашивают дальше.

## Arrays and List<T>

Чем `OrderLine[]` отличается от `List<OrderLine>`, и что происходит, когда `List<T>` заполнен?

Массив — reference type, наследник абстрактного `System.Array`. Длина задаётся при создании и больше не меняется. Новые элементы получают значение по умолчанию: `0` для чисел, `null` для любого reference type. Индекс за границей бросает `IndexOutOfRangeException`. Как лежат в памяти элементы-классы и элементы-struct — в [[Value vs Reference Types]].

Обращение к элементу массива — это переменная, то есть сам элемент. Поэтому `lines[0].Quantity++` меняет struct прямо внутри массива. Indexer у `List<T>` — метод. Он возвращает копию struct, и изменить поле копии компилятор не даёт: ошибка CS1612.

```csharp
public struct OrderLine { public string Sku { get; set; } public int Quantity { get; set; } public decimal UnitPrice { get; set; } }
OrderLine[] lines = new OrderLine[3]; var list = new List<OrderLine>(lines);
lines[0].Quantity++; // массив: меняем элемент прямо в массиве
list[0].Quantity++;  // List<OrderLine>: ❌ CS1612, indexer вернул копию
```

`List<T>` — это внутренний массив плюс счётчик `Count`. `Capacity` — длина внутреннего массива. Когда `Count == Capacity`, `Add` выделяет новый массив большего размера, копирует в него все элементы, а старый массив остаётся мусором для GC.

Документация обещает только «перевыделяет и копирует». В текущей реализации пустой список при первом `Add` получает ёмкость 4, а дальше ёмкость удваивается. Это деталь реализации, не контракт.

Если размер известен заранее, передайте его в конструктор: `new List<OrderDto>(orders.Length)` сразу создаёт массив нужного размера, и перевыделений нет.

Массив от 85 000 байт попадает в Large Object Heap (LOH) — отдельную кучу, которую GC собирает только вместе с generation 2. Подробнее в [[Garbage Collection]].

Что выбрать: данные фиксированного размера и горячий путь → массив; растущие данные → `List<T>`. Устройство коллекций целиком — в [[Collections Internals]].

## foreach and IEnumerator<T>

Во что компилятор превращает `foreach`, и нужен ли для него `IEnumerable<T>`?

- `IEnumerable<T>` — «умею выдать enumerator»: единственный метод `GetEnumerator()`.
- `IEnumerator<T>` — курсор. `MoveNext()` сдвигает его вперёд и возвращает `false` после последнего элемента; `Current` — текущий элемент. `Dispose()` освобождает то, что курсор держит: соединение с БД, файл.

Lowering — переписывание конструкции языка в более простой код до генерации IL. Спецификация описывает `foreach` так: взять enumerator, крутить `while (e.MoveNext())`, читать `e.Current`, и всё это внутри `try` с `finally`, который вызывает `Dispose`.

```csharp
// foreach (var order in orders) Process(order); где orders — List<Order>. Примерно это пишет компилятор:
List<Order>.Enumerator e = orders.GetEnumerator(); // struct, не интерфейс
try { while (e.MoveNext()) { var order = e.Current; Process(order); } }
finally { e.Dispose(); } // сюда приходят и break, и return, и исключение
```

`finally` выполняется при любом выходе из `try`: обычный конец, `break`, `return`, исключение. Значит, `foreach` всегда освобождает enumerator.

`foreach` работает по шаблону (pattern-based). Достаточно public метода `GetEnumerator()` без параметров, у результата которого есть `Current` и `bool MoveNext()`. Интерфейс не нужен: `Span<T>` не реализует ни одного, а `foreach` по нему работает. Компилятор сначала ищет такой метод и только потом смотрит на `IEnumerable<T>`.

Boxing — копирование struct в объект в куче при приведении к интерфейсу или `object`. `List<T>.GetEnumerator()` возвращает `List<T>.Enumerator`, а это struct. По переменной типа `List<T>` компилятор берёт этот метод, и enumerator не упаковывается: даже `Dispose` вызывается без boxing.

Тот же список за переменной `IEnumerable<T>` идёт через интерфейсный метод. Для непустого списка struct-enumerator возвращается как `IEnumerator<T>`, то есть упаковывается в кучу. Пустой список отдаёт закешированный пустой enumerator.

Для массивов спецификация разрешает компилятору реализовать `foreach` иначе, если поведение то же. Roslyn этим пользуется: когда статический тип выражения — одномерный массив, он пишет обычный цикл по индексу до `Length` без `GetEnumerator`. Массив за переменной `IEnumerable<T>` идёт обычным путём через интерфейс.

## Iterators and yield

Как отдать вызывающему коду миллион заказов из базы по одному, не собирая их в `List`?

Iterator — метод, `get` accessor или local function с `yield return` / `yield break`. Он может возвращать `IEnumerable<T>`, `IEnumerator<T>` или их non-generic версии. `async` iterator возвращает `IAsyncEnumerable<T>` или `IAsyncEnumerator<T>`, подробнее в [[Async and Await|Asynchronous Execution]].

`yield return x` кладёт `x` в `Current`, ставит метод на паузу, и `MoveNext` возвращает `true`. Следующий `MoveNext` продолжает со следующей строки. `yield break` заканчивает последовательность.

Это даёт streaming. Метод читает одну строку из `DbDataReader`, отдаёт заказ и ждёт. Следующую строку он прочитает, только когда вызывающий код попросит следующий элемент. В памяти один заказ, а не миллион. Если вызывающий код остановился рано, `Map` для остальных строк не вызывается и объекты `Order` не создаются. Сами строки `SqlDataReader.Close` всё равно дочитывает из сети, если перед этим не вызвать `SqlCommand.Cancel`.

```csharp
public IEnumerable<Order> StreamOrders(string customerId)
{
    using DbDataReader reader = ExecuteOrdersReader(customerId);
    while (reader.Read())
        yield return Map(reader); // отдали один заказ, метод на паузе до следующего MoveNext
}
foreach (var order in repo.StreamOrders(customerId))
    if (order.Status == OrderStatus.Cancelled) break; // break → Dispose → using закрывает reader
```

Когда выполняются `finally` и `using` внутри итератора:

- `yield return` ставит метод на паузу и **не** выполняет окружающие `finally`;
- тело дошло до конца или до `yield break` → `finally` выполняются;
- вызывающий код вызвал `Dispose()` у enumerator на паузе → выполняются ждущие `finally`, будто на месте паузы стоял `yield break`.

`foreach` всегда вызывает `Dispose`, поэтому `break` закрывает reader. Код, который берёт `GetEnumerator()` руками и не вызывает `Dispose`, оставляет ресурс открытым (см. In Production).

Компилятор запрещает `yield` в `finally` (CS1625), `yield return` в `try`, у которого есть `catch` (CS1626), и `yield return` в самом `catch` (CS1631). `yield return` внутри `try` с одним `finally` разрешён. Поэтому `using` в итераторе работает: он компилируется в `try/finally` без `catch`.

## The Compiler-Generated State Machine

Что компилятор на самом деле генерирует из метода с `yield return`, и где живут его локальные переменные?

Компилятор заменяет тело метода созданием объекта скрытого класса. Класс вложен в ваш тип, `private`, имя зарезервировано для компилятора. Он реализует `IEnumerable<T>`, `IEnumerator<T>`, `IEnumerator` и `IDisposable`.

Локальные переменные и параметры становятся полями этого класса. Поэтому они переживают паузу между вызовами `MoveNext`. Поле-`int` `_state` хранит место остановки, как закладка в книге. `MoveNext` начинается со `switch` по `_state` и прыгает к коду после последнего `yield return`. `Current` тоже хранится в поле: `MoveNext` заполняет его перед `return true`.

```csharp
// Исходник: IEnumerable<Order> PendingOrders(List<Order> orders)
//   { for (var i = 0; i < orders.Count; i++) if (orders[i].Status == OrderStatus.Pending) yield return orders[i]; }
// Упрощённо, не настоящий вывод компилятора; интерфейсы опущены.
private sealed class PendingOrdersIterator(List<Order> orders)
{
    private readonly List<Order> _orders = orders; // параметр стал полем
    private int _state;                            // закладка: где тело остановилось
    private int _i;                                // локальная переменная стала полем
    public Order? Current { get; private set; }
    public bool MoveNext()
    {
        switch (_state)
        {
            case 0: _i = 0; break; // первый MoveNext: _state == 0, тело с начала
            case 1: _i++; break;   // следующий MoveNext: продолжаем после yield return
        }
        for (; _i < _orders.Count; _i++)
            if (_orders[_i].Status == OrderStatus.Pending) { Current = _orders[_i]; _state = 1; return true; } // yield return: пауза
        return false;
    }
}
```

Каждый перебор получает своё состояние. Объект хранит копию аргументов со времени вызова. Обычно первый `GetEnumerator()` возвращает сам объект, а следующие — новый экземпляр, чтобы переборы не мешали друг другу. Поэтому второй `foreach` выполняет тело заново, с начала; к чему это приводит — в хабе.

Цена: вызов итератора создаёт объект класса в куче, в отличие от struct `List<T>.Enumerator`. `Reset()` у сгенерированного enumerator бросает `NotSupportedException`.

## Deferred Execution and Argument Validation

Почему `GetOrders(null)` не бросил `ArgumentNullException`, а исключение вылетело совсем в другом методе?

Что происходит по шагам:

1. Вызов iterator-метода, который возвращает `IEnumerable<T>`, не выполняет тело. Он создаёт enumerable-объект и сохраняет в нём копию аргументов.
2. `GetEnumerator()` этого объекта создаёт enumerator в состоянии «before»: ни одна строка тела ещё не выполнена.
3. Первый `MoveNext()` выполняет тело с самого начала. Его вызывает тот, кто перебирает: `foreach`, `ToList()`, JSON-сериализатор.

Значит, проверка аргументов в начале тела тоже ждёт первого `MoveNext`. Stack trace исключения указывает на код, который перебирает. Это может быть другой слой или момент, когда метод, вызвавший `GetOrders`, уже вернулся. `try/catch` вокруг самого вызова ничего не ловит (Pitfall 2).

Исправление: разделить метод на два. Public метод — обычный, не итератор: он проверяет аргументы и возвращает результат приватного итератора. Итератором может быть local function.

```csharp
// ❌ BAD: проверка — часть тела итератора
public IEnumerable<Order> GetOrders(string customerId)
{
    ArgumentNullException.ThrowIfNull(customerId); // выполнится только на первом MoveNext
    foreach (var order in StreamOrders(customerId)) yield return order;
}
var orders = repo.GetOrders(null!); // исключения нет
// ✅ GOOD: обычный метод проверяет, local function перебирает
public IEnumerable<Order> GetOrders(string customerId)
{
    ArgumentNullException.ThrowIfNull(customerId); // бросает здесь, при вызове
    return Iterate(customerId);
    IEnumerable<Order> Iterate(string id) { foreach (var order in StreamOrders(id)) yield return order; }
}
```

`ArgumentNullException.ThrowIfNull` есть с .NET 6. Так же устроены операторы LINQ в BCL: `Enumerable.Where` проверяет аргументы сразу и возвращает отдельный iterator-объект. Операторы LINQ построены на тех же итераторах; deferred execution в LINQ, streaming и buffering операторы — в [[LINQ]].

То же правило для всего тела. Поле, которое тело читает, читается в момент перебора, а не в момент вызова. Поэтому документация советует не класть в итератор посторонние side effects: перебор может случиться позже или несколько раз.

## Pitfalls & Trade-offs

1. **Удаление из `List<T>` внутри `foreach`.** Любое изменение списка делает enumerator недействительным, и следующий `MoveNext` бросает `InvalidOperationException`. Механизм: список хранит счётчик `_version`, каждое изменение его увеличивает, а `MoveNext` сравнивает его со своим. Сообщение: "Collection was modified; enumeration operation may not execute.". `Dictionary<TKey,TValue>` с .NET Core 3.0 разрешает `Remove` и `Clear` во время перебора.
   ```csharp
   foreach (var o in orders) if (o.Status == OrderStatus.Cancelled) orders.Remove(o); // ❌ InvalidOperationException
   orders.RemoveAll(o => o.Status == OrderStatus.Cancelled); // ✅ один проход O(n), вернёт число удалённых
   ```
2. **`try/catch` вокруг вызова итератора ничего не ловит.** Вызов только создаёт объект. Запрос к БД и его исключения случатся позже, в `foreach`, уже за пределами `try`.
   ```csharp
   IEnumerable<Order> orders = [];
   try { orders = repo.StreamOrders(customerId); } catch (DbException) { } // ❌ здесь нечего ловить
   foreach (var order in orders) Reconcile(order); // DbException летит отсюда
   ```
   Исправление: перебор внутри `try` или материализация (`ToList()`) внутри него.
3. **Ресурс занят на весь перебор.** Итератор держит открытый `DbDataReader` в `using`, и соединение не вернётся в пул, пока его не закроют или не освободят. Вызывающий код на каждый заказ делает медленный HTTP-запрос — соединение занято минутами. Сто таких переборов одновременно занимают весь пул SqlClient (по умолчанию 100 соединений): следующие запросы ждут и через 15 секунд падают с исключением. Компромисс: streaming экономит память и позволяет остановиться рано; платите тем, что ресурс занят столько, сколько работает самый медленный потребитель. Исправление: прочитать страницу в `ToList()` и обрабатывать уже её.
4. **Растущий `List<T>` без capacity.** Список на 1 000 000 элементов, начатый с пустого, на каждом шаге роста выделяет новый массив и копирует в него всё накопленное. Большие массивы попадают в LOH (правило 85 000 байт). Компромисс: `new List<T>(capacity)` сразу занимает память и теряет её при завышенной оценке; зато нет копий и лишних аллокаций.

## In Production

`OrdersApi` каждый день сверяет файл расчётов (settlement file) от платёжного провайдера. Первая строка файла — версия формата. Файл читает iterator `ReadLines(path)` с `using var reader = new StreamReader(path)` внутри.

Что пошло не так:

1. Чтобы проверить версию, задача читает только заголовок: берёт enumerator руками и вызывает `MoveNext()` один раз. Ни `using`, ни `Dispose`.
2. Версия незнакомая, и задача переносит файл в `rejected/` на том же диске через `File.Move`.
3. Итератор стоит на паузе после первого `yield return`, поэтому его `using` не выполнился. Никто не вызвал `Dispose`.
4. `StreamReader` держит файл открытым с `FileShare.Read`. Этот режим не разрешает другим удалять или переименовывать файл. Файл закроется, только когда кто-то вызовет `Dispose` или GC финализирует `FileStream`.
5. На Windows переименование требует delete access. Поэтому `File.Move` обычно падает с `IOException` (sharing violation): "The process cannot access the file because it is being used by another process.".

```csharp
static IEnumerable<string> ReadLines(string path)
{
    using var reader = new StreamReader(path);
    while (reader.ReadLine() is { } line) yield return line;
}
// ❌ BAD: enumerator взяли руками и бросили, файл остаётся открытым
var e = ReadLines(path).GetEnumerator();
e.MoveNext();
if (e.Current != "VERSION 2") File.Move(path, Path.Combine(rejectedDir, Path.GetFileName(path)));
// ✅ GOOD: First() берёт enumerator в using; Dispose выполняет using итератора и закрывает файл
var header = ReadLines(path).First();
if (header != "VERSION 2") File.Move(path, Path.Combine(rejectedDir, Path.GetFileName(path)));
```

Симптом: `IOException` при переносе файла. Здесь `File.Move` идёт сразу за `MoveNext`, поэтому падает обычно сразу. Файл остаётся открытым и после ошибки, и повторный перенос может то падать, то проходить: когда финализатор закроет `FileStream`, решает GC, а не программа. Перенос держим на том же диске: между дисками документация описывает другое поведение — занятый файл копируется, а исходник остаётся на месте.

Правило: кто вызвал `GetEnumerator()`, тот отвечает за `Dispose()`. Либо `using var e = ReadLines(path).GetEnumerator();`, либо `First()`, который сам берёт enumerator в `using`.

## Questions

> [!qard]- Чем массив отличается от `List<T>`, и что происходит, когда `List<T>` заполнен?
> Массив — один блок фиксированной длины, его элемент — переменная, поэтому struct в массиве меняется на месте. `List<T>` — массив плюс `Count`, его indexer возвращает копию (CS1612 для поля struct).
> Когда `Count == Capacity`, `Add` выделяет больший массив и копирует всё. Сейчас это 4, потом удвоение, но документация обещает только «перевыделяет».
> Размер известен — передайте capacity в конструктор: ни копий, ни лишних больших массивов в LOH.

> [!qard]- Во что компилятор превращает `foreach`, и нужен ли для него `IEnumerable<T>`?
> В `GetEnumerator()`, цикл `while (e.MoveNext())` с чтением `Current` и `finally`, который вызывает `Dispose`. Поэтому `break` и исключение тоже освобождают enumerator.
> Интерфейс не нужен: хватает public `GetEnumerator()`, у результата которого есть `MoveNext()` и `Current`. Так `List<T>` отдаёт struct-enumerator без boxing, а через `IEnumerable<T>` непустой список его упаковывает.
> Для статического типа-массива Roslyn пишет обычный цикл по индексу; спецификация это разрешает, но не требует.

> [!qard]- Почему нельзя удалять элементы из `List<T>` внутри `foreach`, и как это сделать правильно?
> Следующий `MoveNext` бросит `InvalidOperationException` "Collection was modified".
> Список увеличивает `_version` при каждом изменении, enumerator сравнивает его на каждом шаге.
> Правильно — `RemoveAll(predicate)`: один проход, O(n). У `Dictionary` с .NET Core 3.0 `Remove` во время перебора разрешён, но это не делает его потокобезопасным.

> [!qard]- Что компилятор генерирует из метода с `yield return`?
> Private вложенный класс, который реализует `IEnumerable<T>`, `IEnumerator<T>` и `IDisposable`. Тело метода заменяется созданием его объекта.
> Локальные переменные и параметры становятся полями, `_state` хранит место паузы, `MoveNext` — `switch` по `_state` и прыжок за последний `yield return`.
> Цена: вызов создаёт объект в куче, в отличие от struct-enumerator `List<T>`. `Reset()` бросает `NotSupportedException`.

> [!qard]- Когда выполняется `finally` внутри iterator-метода?
> Когда тело дошло до конца или до `yield break`, и когда у enumerator на паузе вызвали `Dispose()`. Сам `yield return` `finally` не запускает.
> `foreach` и `First()` вызывают `Dispose`, поэтому `using` в итераторе закрывает ресурс даже при `break`.
> Кто берёт `GetEnumerator()` руками, обязан вызвать `Dispose`, иначе ресурс ждёт финализатора, а когда тот сработает, решает GC.

> [!qard]- Почему проверка аргументов в iterator-методе не срабатывает при вызове, и как это исправить?
> Вызов только создаёт объект с копией аргументов; тело, включая проверку, начинает выполняться на первом `MoveNext`.
> Исключение вылетает у того, кто перебирает, — в другом слое или позже, и `try/catch` вокруг вызова его не ловит.
> Исправление: public метод без `yield` проверяет (`ArgumentNullException.ThrowIfNull`) и возвращает приватный итератор, например local function. Так устроены операторы LINQ в BCL.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — хаб: основы итераторов, deferred execution, повторный перебор.
- [[LINQ]] — deferred execution в LINQ, streaming и buffering операторы, `IQueryable`.
- [[Collections Internals]] — устройство `List<T>`, `Dictionary`, `HashSet`.
- [[Value vs Reference Types]] — struct против class, копирование и раскладка в памяти.
- [[Garbage Collection]] — Large Object Heap, финализация.
- [[Async and Await|Asynchronous Execution]] — `IAsyncEnumerable<T>` и `await foreach`.
- [[IDisposable and Finalizers]] — `Dispose` против финализатора, почему файл закрывается «когда-нибудь».
- [[Spans|Span and Memory]], [[Generics]], [[Parameters]].

## References

- C# language specification — Statements (`foreach`, `yield`, `try`): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/statements
- C# language specification — Classes (Iterators): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
- C# language specification — Expressions (element access): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Arrays: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/arrays
- Microsoft Learn — Iteration statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/iteration-statements
- Microsoft Learn — yield statement: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/yield
- Microsoft Learn — Iterators: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/building-software/iterators
- Microsoft Learn — Errors and warnings for iterator methods and yield return: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/iterator-yield
- Microsoft Learn — Compiler Error CS1612: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs1612
- Microsoft Learn — List<T>.Capacity: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.capacity
- Microsoft Learn — List<T>.GetEnumerator: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.getenumerator
- Microsoft Learn — IEnumerator<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.ienumerator-1
- Microsoft Learn — Boxing and unboxing: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/boxing-and-unboxing
- Microsoft Learn — The large object heap on Windows systems: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/large-object-heap
- Microsoft Learn — Dictionary\<TKey,TValue>.Remove: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2.remove
- Microsoft Learn — SQL Server connection pooling: https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql-server-connection-pooling
- Microsoft Learn — FileShare: https://learn.microsoft.com/en-us/dotnet/api/system.io.fileshare
- Microsoft Learn — CreateFileW (dwShareMode): https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew
- Microsoft Learn — File.Move: https://learn.microsoft.com/en-us/dotnet/api/system.io.file.move
- Microsoft Learn — Handling I/O errors: https://learn.microsoft.com/en-us/dotnet/standard/io/handling-io-errors
- Microsoft Learn — Finalizers: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/finalizers
- dotnet/runtime — List<T> source: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/List.cs
- dotnet/roslyn — foreach lowering: https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Lowering/LocalRewriter/LocalRewriter\_ForEachStatement.cs
- Microsoft Learn — SqlDataReader.Close: https://learn.microsoft.com/en-us/dotnet/api/microsoft.data.sqlclient.sqldatareader.close
