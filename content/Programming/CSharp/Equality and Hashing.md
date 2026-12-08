---
publish: true
title: Equality and Hashing
created: 2026-12-06
modified: 2026-12-08T14:13:58.368Z
published: 2026-12-08T14:13:58.368Z
tags:
  - equality
  - hashing
  - collections
  - csharp
summary: "Контракт Equals и GetHashCode, полная реализация равенства, устройство Dictionary внутри и IEqualityComparer<T>: что спрашивают о равенстве после основ."
status: done
order: 15
prereqs:
  - "[[CSharp Fundamentals]]"
  - "[[Value vs Reference Types]]"
---

> [!summary]
> `Equals` и `GetHashCode` — контракт, на котором держатся `Dictionary`, `HashSet` и LINQ. Несимметричный `Equals`, плохой hash или несогласованный comparer не бросают исключений: коллекция молча теряет ключи или превращает O(1) в O(n).

Основы (`==` против `Equals`, контракт «равные → один hash code», `record` как ключ) — в хабе [[CSharp Fundamentals|C# Fundamentals]]. Равенство struct — в [[Value vs Reference Types]]. Здесь то, что спрашивают дальше.

## Equals Contract

Почему `order.Equals(discounted)` возвращает `true`, а `discounted.Equals(order)` — `false`, и чем это грозит `HashSet`?

Документация `Object.Equals(Object)` перечисляет шесть утверждений, верных для любой реализации (`x`, `y`, `z` не `null`):

1. reflexive: `x.Equals(x)` — `true`;
2. symmetric: `x.Equals(y)` возвращает то же, что `y.Equals(x)`;
3. `x.Equals(y)` — `true`, если оба `NaN`;
4. transitive: из `x.Equals(y)` и `y.Equals(z)` следует `x.Equals(z)`;
5. consistent: повторные вызовы дают тот же ответ, пока объекты не меняются;
6. `x.Equals(null)` — `false`. Исключений `Equals` не бросает вообще.

Как наследование ломает симметрию. `Order.Equals` проверяет `obj is Order`, и наследник `DiscountedOrder` эту проверку проходит. `DiscountedOrder.Equals` проверяет `obj is DiscountedOrder`, и обычный `Order` её не проходит. В одну сторону объекты равны, в другую — нет.

```csharp
// в классе Order (DiscountedOrder GetHashCode не переопределяет, hash у обоих по Number):
public override bool Equals(object? obj) => obj is Order o && o.Number == Number;
public override int GetHashCode() => Number.GetHashCode();
// в классе DiscountedOrder : Order:
public override bool Equals(object? obj) => obj is DiscountedOrder d && base.Equals(d) && d.Discount == Discount;
order.Equals(discounted); // true: DiscountedOrder проходит проверку is Order
discounted.Equals(order); // false: Order не DiscountedOrder
```

Чем это грозит `HashSet`. В текущей реализации `HashSet` и `Dictionary` вызывают `Equals` в одну сторону: сохранённый элемент слева, искомый справа. Документация этот порядок не обещает. Значит, `HashSet<Order>` с `order` внутри на `Contains(discounted)` ответит `true`, а с `discounted` внутри на `Contains(order)` — `false`. Ответ зависит от того, кого положили первым.

Три исправления:

- `sealed` класс. Наследников нет, compile-time и runtime типы совпадают, проверка типа не нужна. Самый простой путь.
- Иерархия с проверкой типа. `Equals(Order?)` делают `virtual`, чтобы наследник добавил свои поля. В базе первой идёт проверка `GetType() == other.GetType()`: объекты разных runtime-типов никогда не равны, и `GetHashCode` хеширует `GetType()` вместе с полями. Цена: `DiscountedOrder` с теми же данными больше не равен `Order`.
- `record`. Компилятор добавляет property `EqualityContract`, который возвращает `Type` record. Сгенерированный `Equals` сравнивает runtime type через него и поля, поэтому симметрия и транзитивность соблюдаются сами. Подробнее в [[Records]].

## Implementing Equality

Какие члены нужно написать, чтобы `OrderKey` правильно работал и в `==`, и в `Dictionary`, и почему `operator ==` может уронить процесс?

Члены пишут набором:

- `Equals(OrderKey?)` из `IEquatable<OrderKey>` — типизированное сравнение без boxing. Его выбирает `EqualityComparer<T>.Default`, а через него `Dictionary` и `HashSet`.
- `override Equals(object?)` — делегирует в типизированный метод.
- `override GetHashCode()` — из тех же полей, что и `Equals`.
- `operator ==` и `operator !=` — только парой, иначе ошибка CS0216. Оба делегируют в `Equals`.

Забытый член ловят warnings: CS0659 — `Equals` без `GetHashCode`, CS0660 — `==` без override `Equals`, CS0661 — `==` без override `GetHashCode`. CS0660 важен: LINQ и коллекции вызывают `Equals`, а не ваш оператор.

```csharp
public sealed class OrderKey(string customerId, string number) : IEquatable<OrderKey>
{
    public string CustomerId => customerId;
    public string Number => number;
    public bool Equals(OrderKey? other) => other is not null && CustomerId == other.CustomerId && Number == other.Number;
    public override bool Equals(object? obj) => Equals(obj as OrderKey);
    public override int GetHashCode() => HashCode.Combine(CustomerId, Number);
    public static bool operator ==(OrderKey? a, OrderKey? b) => a is null ? b is null : a.Equals(b); // is null не вызывает наш оператор ==
    public static bool operator !=(OrderKey? a, OrderKey? b) => !(a == b);
}
```

Как `operator ==` роняет процесс:

1. Внутри оператора пишут `a == null`.
2. `a == null` — это вызов того же `operator ==(OrderKey?, OrderKey?)`.
3. Оператор снова вызывает себя, и так до переполнения стека.
4. `StackOverflowException` не ловится `try`/`catch`, и по умолчанию процесс завершается.

```csharp
public static bool operator ==(OrderKey? a, OrderKey? b)
    => a == null ? b is null : a.Equals(b); // ❌ a == null снова вызывает этот же оператор → StackOverflowException
```

Исправление — `a is null`, как в `OrderKey` выше: компилятор гарантирует, что `is null` не вызывает пользовательский `==`. Identity («это один и тот же объект») у типа с перегруженным `==` проверяют через `Object.ReferenceEquals(a, b)`.

Когда перегружать `==` у класса. Документация `Object.Equals`: большинство reference types `==` не перегружают, даже если переопределили `Equals`; тип с семантикой значения обязан. Design guidelines против перегрузки у изменяемых reference types: от `==` у класса разработчик ждёт сравнения ссылок.

Правило: ключ пишут как `sealed record`, и компилятор генерирует все члены. Вручную — когда тип наследует от класса, который не record, или record не подходит по другой причине.

## GetHashCode and HashCode

Можно ли вернуть из `GetHashCode` константу, и что тогда станет со скоростью `Dictionary`?

Контракт из документации `Object.GetHashCode`:

1. Равные по `Equals` объекты возвращают один hash code.
2. Неравные объекты могут совпасть по hash code. Такое совпадение называют collision.
3. Hash code не меняется, пока не меняется состояние, от которого зависит `Equals`, и только в пределах одного запуска. Поэтому ключ не меняют, пока он лежит в `Dictionary`.
4. Hash code — не постоянное значение. Его не сохраняют в БД, не сериализуют и не передают в другой процесс. Реализация по умолчанию может отличаться между реализациями .NET и платформами.

`return 0;` контракт не нарушает: правило 1 выполнено, правило 2 разрешает совпадения. Значит, поиск по-прежнему найдёт ключ. Но все ключи попадут в одну корзину, и каждый поиск пройдёт по всем записям, вызывая `Equals`. Документация: с плохим hash поиск идёт за O(n), а не за O(1).

Какие поля брать. Из правила 1 следует: hash можно строить из части полей `Equals`, но не из полей, которых `Equals` не сравнивает. Иначе равные объекты получат разный hash. Компромисс: меньше полей — дешевле hash, но больше collisions.

`HashCode.Combine` принимает от одного до восьми значений. Для большего числа значений или коллекции создают экземпляр `HashCode`: `Add` на каждое значение, затем один вызов `ToHashCode()`. Порядок значений важен: XOR даёт одинаковый hash для `(5, 8)` и `(8, 5)`, а `HashCode.Combine` — разный.

```csharp
public override int GetHashCode() // OrderLinesKey: ключ из строк заказа
{
    var hash = new HashCode();
    foreach (var line in Lines) hash.Add(line.Sku);
    return hash.ToHashCode();
}
```

`string.GetHashCode()`. Документация обещает немногое: hash одной строки может отличаться между версиями и платформами .NET и даже между двумя запусками программы. В текущей реализации seed случайный на каждый процесс (алгоритм Marvin). Зачем: документация `GetHashCode` предупреждает, что атакующий, который управляет вводом, может подобрать ключи с одинаковым hash. Со случайным seed такие строки нельзя подобрать заранее, и `Dictionary` с ключами из запроса не деградирует до O(n). У `HashCode` случайный seed документирован: результат детерминирован только внутри одного процесса ОС.

## Inside Dictionary

Как `Dictionary<OrderKey, Order>` устроен внутри, и когда поиск по ключу перестаёт быть O(1)?

Устройство в текущей реализации:

- `int[] _buckets` — для каждой корзины номер первой записи её цепочки (1-based).
- `Entry[] _entries` — сами записи. В `Entry` лежат `hashCode`, `next`, `key` и `value`.
- `next` — индекс следующей записи той же корзины, `-1` — конец цепочки. Это separate chaining (раздельные цепочки): ключи одной корзины не ищут свободное место в массиве, а связываются в список.

Поиск в текущей реализации, по шагам:

1. `GetHashCode` вызывается один раз, через comparer.
2. Индекс корзины = hash mod `_buckets.Length`.
3. Из корзины берётся первая запись цепочки.
4. У записи сначала сравнивается сохранённый `hashCode`, и только при совпадении вызывается `Equals`.
5. Нет совпадения — переход по `next`. Поиск заканчивается на совпадении или на `next == -1`.

Документация называет поиск по ключу «very fast, close to O(1)». O(n) он становится, когда большая доля ключей даёт одинаковый hash и цепочка растёт.

Resize в текущей реализации:

1. `_entries` заполнен, а нужно вставить ещё одну запись.
2. Новый размер — простое число не меньше удвоенного `Count`, из внутренней таблицы простых чисел.
3. Каждая запись раскладывается по новым корзинам по сохранённому `hashCode`. `GetHashCode` заново не вызывается.

Документация: если ёмкость приходится увеличивать, `Add` становится O(n). Когда размер известен заранее, передают `capacity`, и промежуточных resize нет.

```csharp
var cache = new Dictionary<OrderKey, Order>(capacity: orders.Count); // без промежуточных resize и перераскладки по корзинам
```

`HashSet<T>` устроен так же, только без value: `_buckets`, `_entries` и записи с `HashCode`, `Next`, `Value`. Free list при `Remove`, таблица простых чисел и `FastMod` — в [[Collections Internals]].

## IEqualityComparer<T>

Как сделать `Dictionary<string, Customer>`, где `"c-7"` и `"C-7"` — один ключ, не меняя `string`?

`IEqualityComparer<T>` — равенство, заданное снаружи типа. Его передают коллекции, и она сравнивает им вместо равенства самого типа. Два метода: `bool Equals(T? x, T? y)` и `int GetHashCode(T obj)`. Контракт тот же: если `Equals(x, y)` — `true`, hash codes обязаны совпасть.

Он нужен, когда тип не ваш (`string`, DTO из библиотеки), когда одному типу нужно разное равенство в разных местах и когда entity сохраняет равенство по ссылке, а сравнить по данным нужно в одном месте.

Куда передаётся:

- конструкторы `Dictionary` и `HashSet`; property `Dictionary.Comparer` возвращает его, по умолчанию это `EqualityComparer<T>.Default`;
- перегрузки LINQ: `Distinct`, `Contains`, `GroupBy`, `ToDictionary`, `ToHashSet`;
- `DistinctBy` (.NET 6+) принимает key selector, когда достаточно сравнить по ключу.

Готовые comparers:

- `StringComparer.OrdinalIgnoreCase` сравнивает так, будто обе строки переведены в верхний регистр по invariant culture. Он для кодов, идентификаторов и путей. Культуры — в разделе Strings хаба [[CSharp Fundamentals|C# Fundamentals]].
- `EqualityComparer<T>.Create(equals, getHashCode)` (.NET 8+) собирает comparer из lambda. Без `getHashCode` его `GetHashCode` бросает `NotSupportedException`.

Без comparer работает `EqualityComparer<T>.Default`: если `T` не реализует `IEquatable<T>`, он вызывает override `Object.Equals` и `Object.GetHashCode`. Свой comparer документация советует наследовать от `EqualityComparer<T>`, а не реализовывать интерфейс напрямую.

```csharp
var customer = _customers[code.ToUpperInvariant()]; // ❌ BAD: новая строка, если в code есть строчные буквы, и каждый вызов должен помнить про регистр
var customers = new Dictionary<string, Customer>(StringComparer.OrdinalIgnoreCase); // ✅ GOOD: "c-7" и "C-7" — один ключ
```

## Pitfalls & Trade-offs

1. **Comparer, у которого `Equals` и `GetHashCode` не согласованы.** `Equals` игнорирует регистр, `GetHashCode` нет. Равные ключи попадают в разные корзины: в `HashSet` появляются дубликаты, `Dictionary` промахивается. Исправление: hash от того же comparer, `StringComparer.OrdinalIgnoreCase.GetHashCode(c.Code)`.
   ```csharp
   var byCode = EqualityComparer<Customer>.Create((x, y) => string.Equals(x?.Code, y?.Code, StringComparison.OrdinalIgnoreCase),
       c => c.Code.GetHashCode()); // ❌ "c-7" и "C-7" равны, но hash разный
   ```
2. **Слишком мало полей в hash.** `OrderKey` хеширует только `CustomerId`. Это законно, но 50 000 заказов крупного клиента лягут в одну цепочку, и поиск его заказов замедлится до O(n). Выигрыш — дешёвый hash, цена — collisions. Исправление: все поля `Equals`.
3. **`GetHashCode` как стабильное число.** События заказов раскладывают по 4 partitions через hash строки `CustomerId`. В текущей реализации у каждого процесса свой seed, документация допускает разные значения между запусками. Два экземпляра сервиса отправят одного клиента в разные partitions, и порядок его событий сломается. Вдобавок `Math.Abs(int.MinValue)` бросает `OverflowException`. Исправление: маршрутизировать по самому ключу или по hash с фиксированным алгоритмом и seed, например `XxHash3` из пакета `System.IO.Hashing` (seed по умолчанию 0). Явной гарантии стабильности между версиями пакета его страница не даёт.
   ```csharp
   var partition = Math.Abs(evt.CustomerId.GetHashCode()) % 4; // ❌ CustomerId — string: в другом процессе другой номер
   ```

## In Production

`OrdersApi` импортирует заказы поставщика из CSV. `Order` — entity EF Core с ключом `int Id`, который генерирует база. Разработчик переопределил `Equals` и `GetHashCode` по `Id` «для DDD». Перед сохранением импорт убирает дубликаты строк через `HashSet<Order>`.

Как это ломается:

1. Приложение `Id` не задаёт: по соглашению EF Core значение `int` ключа генерируется при вставке.
2. Дедупликация идёт до `AddRange` и `SaveChanges`, поэтому у каждого нового `Order` `Id` равен `0`, значению по умолчанию для `int`.
3. Все новые заказы равны по `Equals` и дают один hash code, поэтому `HashSet.Add` возвращает `false` для каждого заказа после первого. Исключения нет.
4. Импорт 500 строк сохраняет 1 заказ. Job отчитывается об успехе, в БД появляется один заказ вместо 500, партнёры звонят в поддержку.

```csharp
// ❌ BAD: равенство entity по Id
public class Order
{
    public int Id { get; set; }
    public required string CustomerId { get; set; }
    public required string Number { get; set; }
    public override bool Equals(object? obj) => obj is Order o && o.Id == Id;
    public override int GetHashCode() => Id.GetHashCode();
}
var unique = new HashSet<Order>(rows.Select(ParseOrder)); // у всех новых заказов Id == 0 → один элемент
var deduped = rows.Select(ParseOrder).DistinctBy(o => (o.CustomerId, o.Number)); // ✅ GOOD: Order без двух override, дубликаты по номеру поставщика
```

Исправление: entity оставляет равенство по ссылке. EF Core и так сравнивает entity по ссылке, даже при переопределённом `Equals`, и документация советует равенство entity не переопределять.

Единственное место, где override влияет на EF Core, — collection navigations: они могут использовать переопределённое равенство. Если override всё же оставили, navigation создают как `new HashSet<Order>(ReferenceEqualityComparer.Instance)` (.NET 5+).

## Questions

> [!qard]- Какие правила у контракта `Equals`, и как наследование ломает симметрию?
> Документация `Object.Equals` требует reflexive, symmetric, transitive, consistent, `x.Equals(null) == false` и правило для `NaN`. `Equals` не бросает исключений.
> Базовый `Equals` с `obj is Order` пропускает наследника, а `Equals` наследника базу не пропускает. Коллекция сравнивает в одну сторону, и `Contains` зависит от порядка вставки.
> Исправление: `sealed`, или `virtual` typed `Equals` с проверкой `GetType() == other.GetType()` и `GetType()` в hash. Цена проверки: наследник с теми же данными не равен базе. Record делает это сам через `EqualityContract`.

> [!qard]- Что нужно реализовать, чтобы класс корректно сравнивался по значению?
> `IEquatable<T>.Equals(T?)`, `Equals(object?)`, который делегирует в него, `GetHashCode` из тех же полей и, если нужно, `==` и `!=` парой поверх `Equals`. Пропуски ловят CS0659, CS0660, CS0661.
> Внутри `operator ==` проверка на null — только `is null`: `a == null` вызывает тот же оператор, рекурсия даёт `StackOverflowException`, и процесс падает без возможности поймать исключение.
> На практике пишут `sealed record`. Руками — когда тип наследует от класса, который не record. У изменяемого класса `==` не перегружают.

> [!qard]- Как `Dictionary` устроен внутри, и что будет, если `GetHashCode` возвращает константу?
> В текущей реализации это массив корзин `_buckets` и массив записей `_entries`. Запись хранит `hashCode`, `key`, `value` и `next` — индекс следующей записи той же корзины.
> Поиск: hash один раз, корзина = hash mod длина, проход по цепочке, сравнение сохранённого hash, затем `Equals`. Resize берёт простое число не меньше удвоенного `Count` и раскладывает записи по сохранённым hash; документация оценивает такой `Add` в O(n).
> Константный hash контракт не нарушает, ключи находятся. Но все ключи в одной цепочке, и каждый поиск становится O(n).

> [!qard]- Когда нужен `IEqualityComparer<T>`, а не override `Equals`?
> Когда тип не ваш (`string`), когда одному типу нужно разное равенство в разных местах и когда entity должна сохранить равенство по ссылке.
> Comparer передают в конструктор `Dictionary`/`HashSet` или в LINQ. Его `Equals` и `GetHashCode` обязаны быть согласованы, иначе равные ключи попадут в разные корзины.
> Для строк без учёта регистра берут готовый `StringComparer.OrdinalIgnoreCase`. Если хватает ключа, проще `DistinctBy`.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — hub: `==` против `Equals`, контракт hash, `record` как ключ, изменяемый ключ.
- [[Value vs Reference Types]] — равенство struct, `ValueType.Equals`, `IEquatable<T>` у struct.
- [[Records]] — `EqualityContract`, `with`, равенство record с коллекциями.
- [[Collections Internals]] — free list, таблица простых чисел, `FastMod`, `ConcurrentDictionary`.
- [[Hash Tables]] — теория: open addressing, load factor.
- [[Strings and StringBuilder]] — `StringComparison` и культуры.
- [[LINQ]] — `Distinct`, `GroupBy`, `DistinctBy`.

## References

- Microsoft Learn — Object.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.object.equals
- Microsoft Learn — Equality operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/equality-operators
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- C# 9 records proposal: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-9.0/records.md
- Microsoft Learn — Errors and warnings for overloaded operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/overloaded-operator-errors
- Microsoft Learn — Pattern matching (`is null`): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/patterns
- Microsoft Learn — StackOverflowException: https://learn.microsoft.com/en-us/dotnet/api/system.stackoverflowexception
- Microsoft Learn — Equality operators (design guidelines): https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/equality-operators
- Microsoft Learn — Object.GetHashCode: https://learn.microsoft.com/en-us/dotnet/api/system.object.gethashcode
- Microsoft Learn — HashCode: https://learn.microsoft.com/en-us/dotnet/api/system.hashcode
- Microsoft Learn — String.GetHashCode: https://learn.microsoft.com/en-us/dotnet/api/system.string.gethashcode
- Microsoft Learn — Math.Abs: https://learn.microsoft.com/en-us/dotnet/api/system.math.abs
- Microsoft Learn — XxHash3: https://learn.microsoft.com/en-us/dotnet/api/system.io.hashing.xxhash3
- Microsoft Learn — Dictionary\<TKey,TValue>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2
- Microsoft Learn — Dictionary.Add: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2.add
- Microsoft Learn — Dictionary constructors: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2.-ctor
- Microsoft Learn — HashSet<T>.Add: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.hashset-1.add
- dotnet/runtime — Dictionary.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/Dictionary.cs
- dotnet/runtime — HashHelpers.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/Common/src/System/Collections/HashHelpers.cs
- dotnet/runtime — HashSet.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/HashSet.cs
- dotnet/runtime — Marvin.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Marvin.cs
- Microsoft Learn — IEqualityComparer<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.iequalitycomparer-1
- Microsoft Learn — EqualityComparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default
- Microsoft Learn — EqualityComparer<T>.Create: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.create
- Microsoft Learn — ReferenceEqualityComparer: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.referenceequalitycomparer
- Microsoft Learn — StringComparer.OrdinalIgnoreCase: https://learn.microsoft.com/en-us/dotnet/api/system.stringcomparer.ordinalignorecase
- Microsoft Learn — Enumerable.DistinctBy: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.distinctby
- Microsoft Learn — EF Core identity resolution: https://learn.microsoft.com/en-us/ef/core/change-tracking/identity-resolution
- Microsoft Learn — EF Core change detection (proxies): https://learn.microsoft.com/en-us/ef/core/change-tracking/change-detection
- Microsoft Learn — EF Core generated values: https://learn.microsoft.com/en-us/ef/core/modeling/generated-properties
