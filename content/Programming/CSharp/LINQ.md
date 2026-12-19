---
publish: true
title: LINQ
created: 2026-07-09
modified: 2026-12-19T12:49:27.215Z
published: 2026-12-19T12:49:27.215Z
tags:
  - csharp
  - linq
  - deferred-execution
  - iqueryable
summary: "LINQ описывает запрос и выполняет его только при переборе: над IEnumerable — циклом в процессе, над IQueryable — в базе через SQL. Где отработает фильтр, решает тип переменной."
format: focused
status: in-progress
order: 19
---

> [!summary]
> LINQ-запрос — это описание, а не готовый результат: он выполняется только тогда, когда его начинают перебирать. Над `IEnumerable` запрос работает циклом в вашем процессе, над `IQueryable` превращается в SQL. Поэтому тип переменной решает, где отработает фильтр, а повторный перебор выполняет запрос заново.

## Query Syntax and Method Syntax

LINQ-запрос можно записать двумя способами, но компилятор всё равно превращает его в одни и те же вызовы методов.

```csharp
var ids = from o in orders
          where o.Total > 100
          orderby o.CreatedAt
          select o.Id;

var ids2 = orders.Where(o => o.Total > 100)
                 .OrderBy(o => o.CreatedAt)
                 .Select(o => o.Id);
```

Первая запись — query syntax, вторая — method syntax. Компилятор переписывает первую во вторую, поэтому две формы ведут себя одинаково.

Выбирают по читаемости. У методов, которые сразу выполняют запрос и возвращают итог, ключевых слов нет, поэтому их дописывают вызовом: `(from o in orders where o.Total > 100 select o).Count()`. Зато запрос с `join` или несколькими `from` в query syntax читается проще, чем та же цепочка методов.

## Deferred Execution

Строка с `Where` ничего не фильтрует: она только описывает, что сделать, когда кто-то начнёт читать результат.

```csharp
var totals = new List<decimal> { 50m, 150m, 300m };
var big = totals.Where(t => t > 100); // ничего не выполнено
totals.Add(500m);

foreach (var t in big)
    Console.WriteLine(t);             // 150, 300, 500
```

`Where` вернул не список, а объект-запрос, который запомнил источник и lambda. Это deferred execution — запрос выполняется в момент перебора, а не в момент объявления. Поэтому 500, добавленное уже после строки с `Where`, попало в результат.

```mermaid
sequenceDiagram
    participant C as Код
    participant Q as Запрос Where
    participant L as List totals
    C->>Q: totals.Where(t > 100)
    Note over Q: запомнил источник и lambda
    C->>L: Add(500)
    C->>Q: foreach просит элемент
    Q->>L: читает 50, 150
    Q-->>C: 150
    Q->>L: читает 300, 500
    Q-->>C: 300, 500
```

Противоположность — immediate execution. `ToList`, `ToArray`, `Count`, `First` и `Sum` перебирают источник сразу и возвращают готовый результат. Нужны данные на текущий момент, а не на момент будущего перебора, — вызовите `ToList()`.

Отсюда неожиданное место для исключений. Если lambda внутри `Where` бросит `NullReferenceException`, `try/catch` вокруг строки с `Where` его не поймает: исключение вылетит позже, в `foreach` или `ToList`. Аргументы при этом проверяются сразу: если источник равен `null`, `Where` бросит `ArgumentNullException` на месте.

## Iterator Pipeline

Запрос из нескольких операторов не строит промежуточных списков: элементы проходят через него по одному.

```csharp
// orders: A 50, B 150, C 300, D 80, E 500
var ids = orders.Where(o => o.Total > 100)
                .Select(o => o.Id)
                .Take(2)
                .ToList(); // ["B", "C"]
```

Каждый оператор возвращает объект, который хранит ссылку на предыдущий. Получается цепочка iterator-ов — pipeline. `ToList` просит у `Take` следующий элемент, `Take` просит у `Select`, тот у `Where`, а `Where` читает список, пока не найдёт подходящий заказ.

```mermaid
sequenceDiagram
    participant L as ToList
    participant T as Take 2
    participant S as Select Id
    participant W as Where Total > 100
    L->>T: следующий?
    T->>S: следующий?
    S->>W: следующий?
    Note over W: читает A ✗, B ✓
    W-->>S: заказ B
    S-->>T: 'B'
    T-->>L: 'B'
    L->>T: следующий?
    T->>S: следующий?
    S->>W: следующий?
    Note over W: читает C ✓
    W-->>S: заказ C
    S-->>T: 'C'
    T-->>L: 'C', стоп
    Note over W: D, E не прочитаны
```

После второго элемента `Take` останавливается и больше ничего не просит, поэтому заказы D и E так и не прочитаны. На этом держится работа с огромными и даже бесконечными источниками: файл, который читается построчно через `File.ReadLines`, проходит через `Where` и `Select`, не загружаясь в память целиком.

За удобство платите объектами и вызовами. Обычно каждый оператор — отдельный объект в куче, а каждый элемент на каждом шаге проходит через вызов делегата. В обычном коде это незаметно, а на горячем пути, который крутится миллионы раз в секунду, простой цикл `for` без аллокаций выигрывает. Решают это бенчмарком, а не на глаз.

## Streaming and Non-Streaming Operators

Не все отложенные операторы одинаково ленивы: сортировке и группировке нужен весь источник, прежде чем отдать первый элемент.

```csharp
// orders: A 50, B 150, C 300, D 80, E 500
var cheapest = orders.OrderBy(o => o.Total).Take(1).ToList(); // [A]
```

`Take(1)` просит всего один элемент, но `OrderBy` не знает, какой заказ самый дешёвый, пока не увидит все. Поэтому при первом же запросе элемента он читает все пять заказов и только потом отдаёт A.

```mermaid
sequenceDiagram
    participant T as Take 1
    participant O as OrderBy Total
    participant S as orders
    T->>O: следующий?
    O->>S: читает A, B, C, D, E
    Note over O: все пять в памяти
    O-->>T: A
```

Так работают non-streaming операторы: они откладывают выполнение, но при первом запрошенном элементе читают весь источник в свою структуру данных. Streaming-операторы, наоборот, обрабатывают каждый элемент сразу, как прочитали, и отдают его дальше.

| Как выполняется | Что делает | Операторы |
|---|---|---|
| Streaming | отдаёт элементы по ходу чтения | `Where`, `Select`, `SelectMany`, `Take`, `Skip`, `Distinct`, `Concat` |
| Non-streaming | при первом запрошенном элементе читает весь источник | `OrderBy`, `ThenBy`, `GroupBy`, `Reverse` |

`Distinct` при этом streaming, но запоминает все уже виденные значения, так что память растёт вместе с их числом.

На практике это вопрос памяти. `OrderBy` над файлом на десятки гигабайт, читаемым через `File.ReadLines`, загрузит его весь, а над бесконечным генератором не вернёт ни одного элемента, пока не кончится память.

## Multiple Enumeration

Метод получает `IEnumerable<Order>`, сначала печатает `Count()`, потом перебирает в `foreach`. Если на вход пришёл не список, а запрос, он выполнится дважды.

```csharp
IEnumerable<Order> orders = File.ReadLines("orders.csv").Select(Order.Parse);

Console.WriteLine($"Всего: {orders.Count()}"); // чтение файла №1
foreach (var order in orders)                  // чтение файла №2, Parse ещё раз
    Ship(order);
```

Каждый перебор запускает весь pipeline с начала, потому что запрос не хранит результат. Последствия зависят от источника:

- **Двойная работа.** Файл читается и разбирается дважды, запрос к базе уходит дважды.
- **Разные данные.** Между проходами файл или таблица могли измениться, и в логе окажется одно число, а отправлено другое количество заказов.
- **Разные объекты.** Если `Parse` создаёт заказ с `Guid.NewGuid()`, каждый проход даёт новые Id, и код, запомнивший заказы из первого прохода, не найдёт их во втором.

Лечат материализацией — превращением запроса в готовую коллекцию одним вызовом: `var list = orders.ToList();`. Дальше `Count` берётся из свойства списка, а перебор ничего не перечитывает. Если методу нужно несколько проходов, пусть он сразу принимает `IReadOnlyList<T>` или `IReadOnlyCollection<T>`: тип сам говорит, что данные уже в памяти. Найти такие места помогает анализатор CA1851, но по умолчанию он выключен.

## IEnumerable vs IQueryable

Один и тот же `Where` над списком и над таблицей EF Core выполняется в разных местах: первый — в вашем процессе, второй — в базе.

```csharp
List<Order> cached = LoadFromCache();
var a = cached.Where(o => o.CustomerId == 42); // Enumerable.Where: цикл в процессе

IQueryable<Order> table = db.Orders;
var b = table.Where(o => o.CustomerId == 42);  // Queryable.Where: станет SQL
// SELECT ... FROM Orders WHERE CustomerId = 42
```

`Enumerable.Where` принимает `Func<Order, bool>` — скомпилированный делегат, который вызывается для каждого элемента. `Queryable.Where` принимает `Expression<Func<Order, bool>>`, и для такого параметра компилятор превращает lambda не в код, а в данные. Это expression tree — дерево объектов, которое описывает `o.CustomerId == 42`:

```mermaid
flowchart TD
    E["Equal"] --> P["Property CustomerId"]
    E --> C["Constant 42"]
    P --> O["Parameter o"]
```

Вот что получает provider: не код, а дерево, которое можно обойти. `IQueryable<T>` хранит это дерево и query provider — объект, который умеет дерево выполнить. Каждый оператор только достраивает дерево. Когда запрос начинают перебирать, provider EF Core обходит его целиком и переводит в один SQL: `WHERE CustomerId = 42`.

`IQueryable<T>` наследует `IEnumerable<T>`, поэтому у него доступны оба набора методов. Какой вызвать, компилятор решает по статическому типу переменной: для `IQueryable<T>` он выберет `Queryable.Where`. Стоит переменной оказаться типа `IEnumerable<T>` — и тот же `Where` уйдёт в `Enumerable`, то есть в память.

Обратная сторона — provider переводит в SQL только то, что знает, а не всё, что умеет C#.

## Client Evaluation

Client evaluation — часть запроса выполняется в приложении, а не в базе. Чаще всего это случается незаметно: репозиторий возвращает `IEnumerable<Order>`, а вызывающий код дописывает фильтр. Выглядит безобидно, но в базу уходит запрос без `WHERE`.

```csharp
public IEnumerable<Order> GetAll() => _db.Orders;

var mine = repo.GetAll().Where(o => o.CustomerId == 42).ToList();
// SQL: SELECT ... FROM Orders   ← без WHERE, вся таблица
```

Метод вернул таблицу `_db.Orders`, но под типом `IEnumerable<Order>`. Поэтому `Where` выбран из `Enumerable`: EF Core получает запрос без фильтра, приложение читает миллион строк, и уже C# отбрасывает все, кроме трёх.

```mermaid
flowchart LR
    DB[("Orders: 1 000 000 строк")] -->|"SELECT без WHERE"| APP["память процесса"]
    APP -->|"Enumerable.Where"| R["3 заказа"]
```

Тот же эффект даёт `AsEnumerable()` посреди запроса: всё до него уходит в SQL, всё после работает в памяти. Иногда так делают намеренно, когда строк мало или оператор не переводится в SQL.

Сам EF Core переносить фильтр в память не станет. С версии 3.0 он бросает `InvalidOperationException` с текстом «could not be translated», если встретил непереводимый метод в `Where`, `OrderBy` или другом месте запроса. Метод над данными строки EF Core вызовет в приложении только в финальном `Select`: там он сначала читает строки, а потом вызывает метод над ними.

Поэтому метод, после которого вызывающий код ещё фильтрует, возвращает `IQueryable<T>` или сам принимает фильтр. Метод, который отдаёт готовые данные, возвращает материализованный список. В логах SQL ошибка видна сразу: запрос без `WHERE` и время ответа, которое растёт вместе с таблицей.

## First, Single and Any

Методы, которые достают один элемент, отличаются тем, сколько элементов они читают и когда бросают исключение.

| Метод | Нет элементов | Несколько элементов | Сколько читает |
|---|---|---|---|
| `First` | `InvalidOperationException` | первый | до первого совпадения |
| `FirstOrDefault` | `default` | первый | до первого совпадения |
| `Single` | `InvalidOperationException` | `InvalidOperationException` | до второго совпадения или до конца |
| `SingleOrDefault` | `default` | `InvalidOperationException` | до второго совпадения или до конца |

`Single` проверяет, что такой элемент ровно один. Найти первый ему мало, нужно ещё убедиться, что второго нет, поэтому на списке с одним совпадением он проходит до конца. EF Core для `Single` просит у базы две строки (`TOP(2)`), а для `First` — одну (`TOP(1)`).

Выбирают по смыслу. Поиск по уникальному ключу, где дубликат означает испорченные данные, — `Single`: он упадёт громко, а не вернёт случайную из двух строк. «Любой подходящий» или «самый свежий после сортировки» — `First`.

Похожая разница у проверки наличия. `Count() > 0` над ленивым запросом перебирает его весь ради числа. `Any()` останавливается на первом же элементе. Над `List<T>` разницы почти нет: `Count()` возьмёт готовое свойство `Count`.

В EF Core `Any()` становится `EXISTS`, а `Count()` — `COUNT(*)`, который считает все подходящие строки.

## Key Takeaways

- Query syntax компилятор переписывает в вызовы методов, поэтому два стиля ведут себя одинаково.
- Запрос выполняется при переборе, а не при объявлении; `ToList`, `Count`, `First` выполняют его сразу.
- Исключение из lambda вылетает в `foreach` или `ToList`, а не на строке с `Where`.
- Операторы тянут элементы по одному через pipeline: `Take` останавливает чтение источника.
- `OrderBy`, `GroupBy` и `Reverse` при первом элементе читают весь источник.
- Каждый перебор запроса выполняет его заново; нужен повторный доступ — материализуйте через `ToList`.
- Статический тип решает, где отработает фильтр: `IEnumerable` — в процессе, `IQueryable` — в SQL.
- `Single` доказывает уникальность и читает дальше первого совпадения; для проверки наличия — `Any()`, а не `Count() > 0`.

## Questions

> [!qard]- Что такое deferred execution в LINQ?
> Операторы вроде `Where` и `Select` только описывают запрос и возвращают объект, который запомнил источник и lambda. Работа идёт при переборе, поэтому результат отражает источник на момент `foreach` или `ToList`.

> [!qard]- Где вылетит исключение, брошенное lambda внутри `Where`?
> При переборе: в `foreach`, `ToList` или другом методе, который читает запрос. `try/catch` вокруг строки с `Where` его не поймает.

> [!qard]- Почему `Where(...).Take(2)` над огромным источником работает быстро?
> Операторы тянут элементы по одному, и `Take` после второго элемента перестаёт просить следующие. Остаток источника не читается.

> [!qard]- Какие операторы LINQ читают весь источник, даже если нужен один элемент?
> Non-streaming: `OrderBy`, `ThenBy`, `GroupBy`, `Reverse`. При первом запрошенном элементе они загружают весь источник в свою структуру и только потом отдают элементы.

> [!qard]- Что плохого в том, чтобы вызвать `Count()` и потом `foreach` у одного `IEnumerable`?
> Если это запрос, он выполнится дважды: двойная работа, возможно разные данные и новые объекты на каждом проходе. Лечат одним `ToList()`.

> [!qard]- Чем `IEnumerable<T>` отличается от `IQueryable<T>`?
> Методы `Enumerable` принимают делегаты и выполняются циклом в процессе. Методы `Queryable` принимают expression tree, а provider переводит его, например, в SQL. Какой набор вызовется, решает статический тип переменной.

> [!qard]- Почему репозиторий, возвращающий таблицу EF Core как `IEnumerable<Order>`, может прочитать всю таблицу?
> Дальнейший `Where` выбирается из `Enumerable` и выполняется в памяти. В SQL уходит запрос без `WHERE`, и фильтр работает уже над всеми строками.

> [!qard]- Что делает EF Core с методом, который нельзя перевести в SQL?
> С версии 3.0 бросает `InvalidOperationException`. Метод над данными строки он вызывает в приложении только в финальном `Select`.

> [!qard]- Чем `Single` отличается от `First`?
> `First` берёт первое совпадение. `Single` бросает исключение, если совпадений нет или их больше одного, поэтому читает дальше первого; в SQL это `TOP(2)` вместо `TOP(1)`.

## References

- [Introduction to LINQ Queries — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/linq/get-started/introduction-to-linq-queries)
- [Standard query operators overview — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/linq/standard-query-operators/)
- [Query syntax and method syntax in LINQ — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/linq/get-started/write-linq-queries)
- [IQueryable<T> Interface — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.linq.iqueryable-1)
- [Expression trees — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/expression-trees/)
- [Client vs. Server Evaluation — EF Core](https://learn.microsoft.com/en-us/ef/core/querying/client-eval)
- [Enumerable.Single — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.single)
- [CA1851: Possible multiple enumerations of IEnumerable collection](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1851)
- [dotnet/runtime: System.Linq source](https://github.com/dotnet/runtime/tree/main/src/libraries/System.Linq/src/System/Linq)
