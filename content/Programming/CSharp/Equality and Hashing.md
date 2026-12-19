---
publish: true
title: Equality and Hashing
created: 2026-12-06
modified: 2026-12-19T12:51:06.879Z
published: 2026-12-19T12:51:06.879Z
tags:
  - equality
  - hashing
  - collections
  - csharp
summary: "Чем `==` отличается от `Equals` и почему `GetHashCode` обязан быть согласован с `Equals`: без этого `Dictionary` и `HashSet` молча не находят равные ключи."
format: focused
status: in-progress
order: 13
---

> [!summary]
> В .NET объекты бывают равны по ссылке или по значению. `==` выбирает компилятор по объявленному типу переменной, а `Equals` — виртуальный метод, который решает в runtime. Сломанная пара `Equals` и `GetHashCode` заставляет `Dictionary` и `HashSet` молча терять равные ключи.

## Reference and Value Equality

Вопрос «равны ли два объекта» в .NET имеет два ответа. Reference equality — две переменные указывают на один и тот же объект. Value equality — у двух объектов одинаковые данные, даже если это разные объекты.

```csharp
var a = new Order(42, "Shoes"); // обычный class
var b = new Order(42, "Shoes");
Console.WriteLine(a == b);      // False: разные объекты
Console.WriteLine(a.Equals(b)); // False: Object.Equals тоже сравнивает ссылки
```

Обычный class сравнивается по ссылке и через `==`, и через `Equals`, пока автор типа не переопределит их. Другие типы ведут себя иначе:

| Тип | `==` по умолчанию | `Equals` по умолчанию |
|---|---|---|
| class | ссылки | ссылки |
| `string` | символы, с учётом регистра | символы, с учётом регистра |
| `record`, `record struct` | значения всех полей | значения всех полей |
| struct | не компилируется | значения всех полей |
| `int`, enum, tuple | значения | значения |

Отсюда главная ловушка: два «одинаковых» объекта class не равны, пока вы сами не скажете, что для этого типа значит равенство. `List.Contains`, `Distinct` и `HashSet` будут считать такие объекты разными и пропустят дубликаты.

## == vs Equals

`==` и `Equals` могут дать разный ответ на одних и тех же объектах, потому что выбираются в разное время. `==` — статический оператор: компилятор выбирает его по объявленному типу переменных. `Equals` — виртуальный метод, и какой код выполнится, решает тип самого объекта в runtime.

```csharp
string a = "A-1042";
string b = string.Concat("A-", "1042");    // другой объект, те же символы

Console.WriteLine(a == b);                 // True: string перегружает ==
Console.WriteLine((object)a == (object)b); // False: для object это сравнение ссылок
Console.WriteLine(((object)a).Equals(b));  // True: виртуальный вызов дошёл до string.Equals
```

Во втором `WriteLine` сравниваются те же два объекта, но компилятор видел `object` и подставил сравнение ссылок. Для этого не нужен явный cast: хватит переменной типа `object` или интерфейса.

С boxing происходит то же самое. `object x = 1; object y = 1;` — это два разных boxed-объекта, поэтому `x == y` даёт `false`, а `x.Equals(y)` даёт `true`.

Когда что писать:

- **`ReferenceEquals(a, b)`** — когда нужен ответ «тот же ли это объект». Тип не может его переопределить.
- **`x is null`** — для проверки на null. Она не вызывает перегруженный `==`, так что ошибка в чужой перегрузке её не сломает.

Поэтому в коде, где тип известен только как `object` или интерфейс, значения сравнивают через `Equals`, а `==` там означает «тот же объект».

## GetHashCode Contract

Если два объекта равны по `Equals`, их `GetHashCode` обязан вернуть одно и то же число. Вот что бывает, если переопределить только `Equals`:

```csharp
public sealed class Money(decimal amount, string currency)
{
    public decimal Amount => amount;
    public string Currency => currency;
    public override bool Equals(object? obj) =>
        obj is Money m && m.Amount == Amount && m.Currency == Currency;
    // GetHashCode не переопределён: hash считается от ссылки
}

var prices = new HashSet<Money> { new(10m, "EUR") };
Console.WriteLine(prices.Contains(new Money(10m, "EUR"))); // почти всегда False
```

`HashSet` и `Dictionary` не сравнивают ключ со всеми записями. Сначала по hash code они выбирают bucket — небольшую группу записей, и только внутри неё вызывают `Equals`. Два равных `Money` дали разный hash code, поэтому поиск пошёл не в тот bucket:

```mermaid
flowchart LR
    A["Money 10 EUR, объект 1"] --> H1["hash 1 404 211"] --> B2["bucket 2: запись здесь"]
    C["Money 10 EUR, объект 2"] --> H2["hash 58 723 900"] --> B5["bucket 5: пусто"]
    B5 --> R["Contains → False"]
```

`Equals` даже не вызвался: до сравнения дело не дошло. Компилятор предупреждает об этом (CS0659), но исключения в runtime не будет.

Из устройства hash-коллекций вытекают все правила для `GetHashCode`:

- **Равные объекты — одинаковый hash.** Это единственное жёсткое требование.
- **Одинаковый hash не значит равенство.** Collision — два разных объекта с одним hash code — допустима, её разбирает `Equals` внутри bucket.
- **Hash не меняется, пока объект лежит в коллекции.** Поэтому его считают из полей, которые не меняются. Если поменять такое поле у ключа после вставки, запись станет невидимой для поиска.
- **Hash хорошо разбросан.** Если все ключи дают один hash code, они ложатся в один bucket, и поиск по словарю превращается в перебор за O(n).

Сломанный контракт никогда не бросает исключений: `Contains` возвращает `false`, в `HashSet` появляются дубликаты, а словарь медленно деградирует.

### Hash Code Stability

Hash code живёт только внутри одного процесса. `HashCode` подмешивает случайное число, выбранное при старте процесса. Hash строки тоже может отличаться между запусками, версиями .NET и платформами.

Отсюда типичная поломка: сервис раскладывает заказы по четырём очередям через `customerId.GetHashCode() % 4`, где `customerId` — строка. После рестарта тот же клиент уезжает в другую очередь, и порядок обработки его заказов ломается. У `int` или `Guid` hash от запуска не зависит, но документация запрещает сохранять любой результат `GetHashCode`: его нельзя хранить в базе или класть в ключ распределённого кэша. Для этого берут явный алгоритм с фиксированным результатом, например `XxHash64` или SHA-256.

## Implementing Equality

Чтобы class сравнивался по значению, переопределяют сразу весь набор: оба `Equals`, `GetHashCode` и операторы `==` и `!=`.

```csharp
public sealed class Money(decimal amount, string currency) : IEquatable<Money>
{
    public decimal Amount => amount;
    public string Currency => currency;
    public bool Equals(Money? o) => o is not null && Amount == o.Amount && Currency == o.Currency;
    public override bool Equals(object? obj) => Equals(obj as Money);
    public override int GetHashCode() => HashCode.Combine(Amount, Currency);
    public static bool operator ==(Money? l, Money? r) => l?.Equals(r) ?? r is null; // оба null → true
    public static bool operator !=(Money? l, Money? r) => !(l == r);
}
```

Каждый кусок закрывает свой путь сравнения:

- **`Equals(Money)`** приходит из `IEquatable<T>` — интерфейса с типизированным `Equals`. Коллекции вызывают его напрямую, без приведения к `object`.
- **`Equals(object)`** нужен коду, который видит только `object`. Он просто передаёт работу типизированной версии.
- **`GetHashCode`** строится через `HashCode.Combine` — он смешивает hash codes нескольких значений в один. Берут ровно те поля, что участвуют в `Equals`.
- **`==` и `!=`** объявляют парой. Без них `Equals` сравнивает значения, а `==` по-прежнему сравнивает ссылки.

Забытый кусок даёт тип, который ведёт себя по-разному в разных местах: `Equals` говорит «равны», `==` говорит «нет», а `HashSet` хранит дубликаты. Для типа, который описывает значение (сумму, код, координату), как `Money`, проще всего написать `record`: компилятор сгенерирует весь этот набор сам.

### Equality Contract

Коллекции рассчитывают, что `Equals` ведёт себя как равенство в математике. Документация требует пять свойств, и каждое нарушение где-то стреляет:

- **Рефлексивность:** `x.Equals(x)` всегда `true`. Иначе объект нельзя найти даже в коллекции, куда его только что положили.
- **Симметричность:** `x.Equals(y)` и `y.Equals(x)` дают одинаковый ответ. Иначе результат зависит от того, с какой стороны коллекция вызвала `Equals`.
- **Транзитивность:** если `x` равен `y`, а `y` равен `z`, то `x` равен `z`. Иначе `Distinct` может вернуть разный результат для тех же данных в другом порядке.
- **Постоянство:** пока объекты не меняются, ответ не меняется. Иначе вчерашний ключ сегодня не находится.
- **Null:** `x.Equals(null)` возвращает `false` и не бросает исключение. Иначе обычная проверка `a.Equals(b)` с пустым `b` роняет код вместо ответа «нет».

Хороший пример того, как это соблюдают, — `double.NaN`. Оператор `==` следует стандарту IEEE 754, где NaN не равен ничему, даже себе. А `Equals` держит рефлексивность и считает NaN равным NaN:

```text
double.NaN == double.NaN                         False
double.NaN.Equals(double.NaN)                    True
new HashSet<double> { double.NaN }
    .Contains(double.NaN)                        True
```

Поэтому `HashSet<double>` находит NaN, а цикл со сравнением через `==` его не найдёт. Для проверки одного значения есть `double.IsNaN`.

### Equality in Class Hierarchies

Value equality в иерархии классов легко ломает симметричность. `Shape` сравнивает цвет, а наследник `Circle` ещё и радиус:

```csharp
class Shape(string color) { public string Color => color;
    public override bool Equals(object? o) => o is Shape s && s.Color == Color;
    public override int GetHashCode() => Color.GetHashCode(); }
class Circle(string color, int radius) : Shape(color) { public int Radius => radius;
    public override bool Equals(object? o) => o is Circle c && c.Color == Color && c.Radius == Radius; }

new Shape("red").Equals(new Circle("red", 5)); // True: circle — тоже Shape
new Circle("red", 5).Equals(new Shape("red")); // False: shape — не Circle
```

`HashSet.Add` вызывает `Equals` у элемента, который уже лежит в множестве, и передаёт ему новый. Hash у обоих объектов считается от цвета, так что они попадают в один bucket. Добавили сначала shape — circle не попадёт, потому что shape ответит «равны». Добавили сначала circle — в множестве окажутся оба. Результат зависит от порядка вставки.

Документация C# предлагает два выхода. Первый — сделать класс `sealed`: тогда наследников нет и проблемы нет. Второй требует трёх шагов:

- **Виртуальный типизированный `Equals`.** Каждый наследник переопределяет его и добавляет свои поля.
- **`GetType() == other.GetType()` в базовом классе.** Объекты разных runtime-типов никогда не равны.
- **`GetType()` в hash code.** Hash строится из того же, что и равенство, а тип теперь его часть.

Records делают такую проверку типа сами, поэтому для иерархий с value equality их выбирают в первую очередь.

## Struct Equality

Struct сравнивается по значению без единой строки кода, но эта бесплатная реализация медленная. Возьмём struct в роли ключа словаря:

```csharp
public readonly struct OrderKey
{
    public string Region { get; init; }
    public int Number { get; init; }
}

var stock = new Dictionary<OrderKey, int>();
stock[new OrderKey { Region = "EU", Number = 1042 }] = 3; // boxing и reflection на каждом сравнении
```

`Dictionary` сравнивает ключи через `EqualityComparer<T>.Default` — стандартный comparer, который runtime подбирает для типа. Он проверяет, реализует ли тип `IEquatable<T>`:

```mermaid
flowchart TD
    D["Dictionary с ключом OrderKey"] --> C["EqualityComparer.Default"]
    C --> Q{"реализует IEquatable?"}
    Q -->|да| T["Equals(OrderKey): без boxing"]
    Q -->|нет| O["Equals(object): boxing"]
    O --> R["reflection по всем полям"]
```

У `OrderKey` нет `IEquatable<T>`, поэтому каждое сравнение вызывает `ValueType.Equals(object)` и боксит ключ. В лучшем случае runtime сравнит байты, но поле-ссылка или `double` переводят сравнение на reflection. У `OrderKey` есть `string`, так что это reflection.

С hash code ещё хуже. В том же медленном случае `ValueType.GetHashCode` берёт только первое поле, которое не null. У `OrderKey` это `Region`, поэтому все заказы региона `"EU"` получают один hash code и ложатся в один bucket. Словарь на 100 000 таких ключей ищет перебором.

Лечится одним из двух способов:

- **`IEquatable<T>` вручную.** Реализуют `Equals(OrderKey)`, переопределяют `Equals(object)` и обязательно `GetHashCode` через `HashCode.Combine`. Без последнего hash по-прежнему берётся из одного поля.
- **`readonly record struct OrderKey(string Region, int Number)`.** Компилятор сгенерирует всё сам, включая `==`, которого у обычного struct нет.

## IEqualityComparer<T>

Иногда правило равенства задают снаружи типа: тип чужой, или в разных местах «равны» значит разное. Классический случай — логин без учёта регистра:

```csharp
var users = new Dictionary<string, User>(StringComparer.OrdinalIgnoreCase);
users["Admin"] = admin;
users.TryGetValue("ADMIN", out var user); // найдёт: регистр не важен
```

`StringComparer.OrdinalIgnoreCase` — это объект с двумя методами, `Equals(x, y)` и `GetHashCode(x)`. Такой объект называется `IEqualityComparer<T>`. Его принимают, например, конструктор `Dictionary` и LINQ-метод `Distinct`.

Свой comparer пишут, когда равенство зависит от задачи. Например, две выгрузки заказов надо склеить без дублей по номеру, а у самого `Order` равенство по ссылке:

```csharp
sealed class OrderByNumber : IEqualityComparer<Order>
{
    public bool Equals(Order? x, Order? y) => x?.Number == y?.Number;
    public int GetHashCode(Order o) => o.Number.GetHashCode();
}

var unique = feedA.Concat(feedB).Distinct(new OrderByNumber());
```

Контракт у comparer тот же, что у типа. Если `Equals` игнорирует регистр, а `GetHashCode` берёт обычный `s.GetHashCode()`, то `"Admin"` и `"admin"` попадут в разные buckets, и словарь их не сведёт.

## Entity Equality by Id

Равенство по `Id` у entity ломает hash-коллекции дважды: до сохранения и после. В сервисе заказов базовый класс `Entity` сравнивает объекты по `Id` и считает hash code от него же. Новые заказы до сохранения все имеют `Id = 0`. Код собирает их в `HashSet<Order>` перед `SaveChanges`, и из трёх заказов в множестве остаётся один: для `HashSet` они равны.

Второй удар приходит после сохранения. SQL Server присваивает заказу `Id = 42`, hash code меняется, а запись осталась в bucket от старого значения:

```mermaid
sequenceDiagram
    participant C as Код
    participant S as HashSet
    participant DB as SQL Server
    C->>S: Add(order), Id = 0
    C->>DB: SaveChanges()
    DB-->>C: order.Id = 42
    C->>S: Contains(order)
    S-->>C: false, не тот bucket
```

`Contains` с тем же самым объектом возвращает `false`. Документация EF Core прямо советует не переопределять равенство у entity. Внутри одного `DbContext` EF Core и так держит ровно один объект на каждый ключ, поэтому обычного сравнения ссылок хватает. Value equality оставляют для типов, которые описывают значение, вроде `Money` или `OrderKey`: у них нет своего номера в базе, и они не меняются.

## Key Takeaways

- Class по умолчанию сравнивается по ссылке, struct, string и records — по значению.
- `==` выбирает компилятор по объявленному типу, `Equals` — виртуальный метод. Через `object` или интерфейс `==` сравнивает ссылки.
- Равные по `Equals` объекты обязаны иметь одинаковый `GetHashCode`. Иначе `Dictionary` и `HashSet` молча не находят ключ.
- Hash code нельзя сохранять или передавать между процессами: он может меняться от запуска к запуску.
- Своё равенство — это набор: `IEquatable<T>`, `Equals(object)`, `GetHashCode` через `HashCode.Combine`, `==` и `!=`. Проще всего его даёт `record`.
- Struct без `IEquatable<T>` сравнивается с boxing и часто через reflection, а hash code берёт из одного поля.
- `IEqualityComparer<T>` задаёт правило равенства снаружи типа, например словарь без учёта регистра.
- У entity равенство по `Id` ломает hash-коллекции; EF Core советует оставлять сравнение по ссылке.

## Questions

> [!qard]- Чем `==` отличается от `Equals`?
> `==` — статический оператор, компилятор выбирает его по объявленному типу переменных. `Equals` — виртуальный метод, работает по реальному типу объекта. Поэтому две одинаковые строки, приведённые к `object`, через `==` не равны, а через `Equals` равны.

> [!qard]- Зачем переопределять `GetHashCode` вместе с `Equals`?
> Hash-коллекции сначала выбирают bucket по hash code и только в нём вызывают `Equals`. Если равные объекты дают разный hash, поиск уходит не в тот bucket и не находит ключ.

> [!qard]- Можно ли сохранить результат `GetHashCode` в базу?
> Нет. `HashCode` подмешивает случайное число, выбранное при старте процесса, а hash строки может меняться между запусками и версиями .NET. Документация запрещает сохранять любой hash code; для стабильного hash берут явный алгоритм, например `XxHash64` или SHA-256.

> [!qard]- Почему struct-ключу словаря нужен `IEquatable<T>`?
> Без него `EqualityComparer<T>.Default` вызывает `Equals(object)`: ключ боксится, а при поле-ссылке поля сравниваются через reflection. Ещё и стандартный hash code берётся из первого не-null поля, что даёт массу коллизий.

> [!qard]- Почему `NaN == NaN` даёт `false`, а `NaN.Equals(NaN)` — `true`?
> Оператор следует IEEE 754, где NaN не равен ничему. `Equals` соблюдает рефлексивность из контракта равенства, поэтому `HashSet<double>` находит NaN.

> [!qard]- Как не сломать симметричность `Equals` в иерархии классов?
> Сделать класс `sealed` или в базовом классе сравнивать `GetType()` обоих объектов и делать типизированный `Equals` виртуальным. Records делают это сами.

> [!qard]- Стоит ли переопределять `Equals` у EF-entity по `Id`?
> Обычно нет. Несохранённые entity с `Id = 0` равны между собой, а после `SaveChanges` hash code меняется и объект теряется в `HashSet`. EF Core и так держит один объект на ключ в `DbContext`.

## References

- [Equality comparisons — C# fundamentals](https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/expressions/equality)
- [Equality operators — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/equality-operators)
- [Object.GetHashCode — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.object.gethashcode)
- [String.GetHashCode — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.string.gethashcode)
- [HashCode Struct — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.hashcode)
- [IEquatable<T> — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.iequatable-1)
- [EqualityComparer<T>.Default — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default)
- [ValueType.GetHashCode — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.valuetype.gethashcode)
- [Double.Equals — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.double.equals)
- [Identity Resolution — EF Core](https://learn.microsoft.com/en-us/ef/core/change-tracking/identity-resolution)
- [dotnet/runtime: ValueType.cs](https://github.com/dotnet/runtime/blob/main/src/coreclr/System.Private.CoreLib/src/System/ValueType.cs)
- [dotnet/runtime: comutilnative.cpp](https://github.com/dotnet/runtime/blob/main/src/coreclr/vm/comutilnative.cpp)
- [dotnet/runtime: HashSet.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/HashSet.cs)
