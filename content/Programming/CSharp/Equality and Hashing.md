---
publish: true
title: Equality and Hashing
created: 2026-12-06
modified: 2026-12-13T14:49:53.829Z
published: 2026-12-13T14:49:53.829Z
tags:
  - equality
  - hashing
  - collections
  - csharp
summary: "`==` против `Equals`, контракт Equals и GetHashCode, полная реализация равенства, как `Dictionary` ищет ключ и `IEqualityComparer<T>`."
status: done
order: 13
prereqs:
  - "[[Value vs Reference Types]]"
---

> [!summary]
> `==` у класса сравнивает ссылки, `Equals` — то, что переопределил тип. `Equals` и `GetHashCode` — контракт, на котором держатся `Dictionary`, `HashSet` и LINQ. Несимметричный `Equals`, плохой hash или несогласованный comparer не бросают исключений: коллекция молча теряет ключи или превращает O(1) в O(n).

## == vs Equals

Чем `==` отличается от `Equals`, и что сравнивает класс по умолчанию?

У класса по умолчанию и `==`, и `Equals` сравнивают ссылки: равен только тот же самый объект. По значению сравнивают `string` и `record`. Равенство struct — в [[Value vs Reference Types]].

- `Equals` — виртуальный метод: вызывается override реального типа объекта.
- `==` — статический оператор: компилятор выбирает его по compile-time типам операндов. Класс переопределил `Equals`, но не перегрузил `==` — `==` всё ещё сравнивает ссылки.
- `Object.ReferenceEquals(a, b)` проверяет identity — один ли это объект — и перегрузки `==` не видит.

Пример: две единицы, упакованные в `object` (boxing), — два разных объекта в куче. `a == b` сравнивает ссылки и даёт `false`, а `a.Equals(b)` вызывает `Int32.Equals` и даёт `true`.

```csharp
object a = 1; object b = 1;     // две разные коробки с int внутри
Console.WriteLine(a == b);      // False: сравниваются ссылки на коробки
Console.WriteLine(a.Equals(b)); // True: Int32.Equals сравнивает значения
```

Когда `object` сравнивают со `string`, компилятор предупреждает о сравнении ссылок: CS0252, если `object` слева (приведите левую часть к `string`), CS0253, если справа. Оба — warnings level 2.

## Hash Contract

Почему `Dictionary<OrderKey, Order>` не находит заказ по ключу, который только что положили?

`Dictionary` ищет ключ в два шага:

1. Вызывает `GetHashCode` у ключа и по hash code выбирает корзину (bucket).
2. В корзине у каждой записи сначала сравнивает сохранённый hash code и только при совпадении вызывает `Equals`. По умолчанию сравнивает `EqualityComparer<TKey>.Default`: он берёт `IEquatable<T>.Equals(T)`, если тип его реализует, иначе override `Object.Equals`.

Отсюда контракт `Object.GetHashCode`:

1. Равные по `Equals` объекты дают один hash code; неравные могут совпасть, это collision.
2. Hash code не меняется, пока не меняется состояние, от которого зависит `Equals`. Гарантия действует только в пределах одного запуска.
3. Поэтому его не сохраняют в БД, не сериализуют и не передают в другой процесс.

Переопределили `Equals` без `GetHashCode` — нарушено правило 1: равные ключи попадают в разные корзины, и поиск молча промахивается. Компилятор выдаёт warning CS0659, level 3.

```csharp
// ❌ BAD: Equals по полям, GetHashCode по ссылке (warning CS0659)
public sealed class OrderKey(string customerId, string number)
{
    public string CustomerId => customerId;
    public string Number => number;
    public override bool Equals(object? obj) => obj is OrderKey k && k.CustomerId == CustomerId && k.Number == Number;
}
cache[new OrderKey("C-7", "1001")] = order;
cache.ContainsKey(new OrderKey("C-7", "1001")); // почти всегда false: hash code другой, до Equals дело не доходит
```

`return 0;` из `GetHashCode` контракт не нарушает, и ключ по-прежнему найдётся. Но все ключи лягут в одну корзину, и каждый поиск пройдёт по всем записям с `Equals`: O(n) вместо O(1).

Самый простой правильный ключ — `record`. Компилятор генерирует `Equals`, `GetHashCode`, `==` и `!=` по всем полям, включая backing fields auto-property и поля базового record, и сравнивает ещё runtime type через `EqualityContract`. Свои `GetHashCode` и `Equals(OrderKey?)` объявить можно (лучше оба сразу), `==`, `!=` и `Equals(object)` — нет. Подробнее в [[Records]].

```csharp
public sealed record OrderKey(string CustomerId, string Number); // все члены равенства генерирует компилятор
```

## Equals Contract

Почему `order.Equals(discounted)` возвращает `true`, а `discounted.Equals(order)` — `false`, и чем это грозит `Dictionary`?

Контракт `Equals` для ненулевых `x`, `y`, `z`: reflexive, symmetric, transitive, consistent; `x.Equals(null)` — `false`, и сам `Equals` не бросает исключений.

Как наследование ломает симметрию. `Order.Equals` проверяет `obj is Order`, и наследник `DiscountedOrder` эту проверку проходит. `DiscountedOrder.Equals` проверяет `obj is DiscountedOrder`, и обычный `Order` её не проходит. В одну сторону объекты равны, в другую — нет.

```csharp
// в классе Order (DiscountedOrder GetHashCode не переопределяет — warning CS0659 игнорируем ради примера; hash у обоих по Number):
public override bool Equals(object? obj) => obj is Order o && o.Number == Number;
public override int GetHashCode() => Number.GetHashCode();
// в классе DiscountedOrder : Order:
public override bool Equals(object? obj) => obj is DiscountedOrder d && base.Equals(d) && d.Discount == Discount;
order.Equals(discounted); // true: DiscountedOrder проходит проверку is Order
discounted.Equals(order); // false: Order не DiscountedOrder
```

В текущей реализации `Dictionary` вызывает `Equals` в одну сторону — сохранённый ключ слева, искомый справа, и документация этот порядок не обещает. Ответ `ContainsKey` зависит от того, кого положили первым.

Три исправления:

- `sealed` класс: наследников нет, compile-time и runtime типы совпадают, проверка типа не нужна.
- Проверка `GetType() == other.GetType()` в базовом `Equals`: объекты разных runtime-типов не равны, а `GetHashCode` хеширует `GetType()` вместе с полями. Цена: `DiscountedOrder` с теми же данными больше не равен `Order`.
- `record`: сгенерированный `Equals` сравнивает runtime type через `EqualityContract`, и симметрия соблюдается сама.

## Implementing Equality

Какие члены нужно написать, чтобы `OrderKey` правильно работал и в `==`, и в `Dictionary`, и почему `operator ==` может уронить процесс?

Члены пишут набором:

- `Equals(OrderKey?)` из `IEquatable<OrderKey>` — сравнение без boxing; его берёт `EqualityComparer<T>.Default`.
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

Исправление — `a is null`, как в `OrderKey` выше: компилятор гарантирует, что `is null` не вызывает пользовательский `==`.

Когда перегружать `==` у класса: тип с семантикой значения перегружает, изменяемый reference type — нет. От `==` у класса разработчик ждёт сравнения ссылок.

Правило: ключ пишут как `sealed record`, и компилятор генерирует все члены. Вручную — когда тип наследует от класса, который не record, или record не подходит по другой причине.

## Hash Fields and HashCode

Из каких полей строить `GetHashCode`, и почему hash строки другой при каждом запуске?

Из правила 1 контракта следует: hash можно строить из части полей `Equals`, но не из полей, которых `Equals` не сравнивает. Иначе равные объекты получат разный hash. Компромисс: меньше полей — дешевле hash, но больше collisions.

`HashCode.Combine` принимает от одного до восьми значений. Для большего числа значений или коллекции создают экземпляр `HashCode`: `Add` на каждое значение, затем один вызов `ToHashCode()`. Порядок значений важен: XOR даёт одинаковый hash для `(5, 8)` и `(8, 5)`, а `HashCode.Combine` учитывает порядок.

```csharp
public override int GetHashCode() // OrderLinesKey: ключ из строк заказа
{
    var hash = new HashCode();
    foreach (var line in Lines) hash.Add(line.Sku);
    return hash.ToHashCode();
}
```

`string.GetHashCode()` может давать разный hash одной строки между версиями, платформами и запусками. В текущей реализации seed случайный на каждый процесс (алгоритм Marvin), и заранее подобрать коллизии нельзя. `Dictionary<string, …>` в текущей реализации начинает с более быстрого нерандомизированного hash и переключается на Marvin, когда цепочка набирает больше коллизий, чем порог `HashCollisionThreshold` в исходниках runtime.

У `HashCode` seed тоже случайный: результат детерминирован только внутри процесса ОС.

## Inside Dictionary

Как `Dictionary<OrderKey, Order>` устроен внутри, и когда поиск по ключу перестаёт быть O(1)?

Устройство в текущей реализации:

- `int[] _buckets` — для каждой корзины номер первой записи её цепочки (1-based).
- `Entry[] _entries` — сами записи: `hashCode`, `next`, `key`, `value`.
- `next` — индекс следующей записи той же корзины, `-1` — конец цепочки. Это separate chaining: ключи одной корзины связаны в список, а не ищут свободное место в массиве.

Поиск по шагам:

1. `GetHashCode` вызывается один раз, через comparer.
2. Индекс корзины = hash mod `_buckets.Length`.
3. Из корзины берётся первая запись цепочки.
4. У записи сначала сравнивается сохранённый `hashCode`, и только при совпадении вызывается `Equals`.
5. Нет совпадения — переход по `next`. Поиск заканчивается на совпадении или на `next == -1`.

Документация называет поиск по ключу «very fast, close to O(1)». O(n) он становится, когда большая доля ключей даёт одинаковый hash и цепочка растёт.

Resize: когда `_entries` заполнен, текущая реализация берёт простое число не меньше удвоенного `Count` и раскладывает записи по сохранённому `hashCode`, не вызывая `GetHashCode` заново. Документация оценивает такой `Add` в O(n). Когда размер известен заранее, передают `capacity`, и промежуточных resize нет.

```csharp
var cache = new Dictionary<OrderKey, Order>(capacity: orders.Count); // без промежуточных resize и перераскладки по корзинам
```

`HashSet<T>` устроен так же, только без value; детали — в [[Collections Internals]].

## IEqualityComparer<T>

Как сделать `Dictionary<string, Customer>`, где `"c-7"` и `"C-7"` — один ключ, не меняя `string`?

`IEqualityComparer<T>` — равенство, заданное снаружи типа: коллекция сравнивает им вместо равенства самого типа. Два метода: `bool Equals(T? x, T? y)` и `int GetHashCode(T obj)`, контракт тот же.

Он нужен, когда тип не ваш (`string`, DTO из библиотеки), когда одному типу нужно разное равенство в разных местах и когда entity сохраняет равенство по ссылке, а сравнить по данным нужно в одном месте.

Куда передаётся:

- конструкторы `Dictionary` и `HashSet`; property `Dictionary.Comparer` возвращает его, по умолчанию `EqualityComparer<T>.Default`;
- перегрузки LINQ: `Distinct`, `Contains`, `GroupBy`, `ToDictionary`, `ToHashSet`; `DistinctBy` (.NET 6+) берёт key selector, когда хватает ключа.

Готовые comparers:

- `StringComparer.OrdinalIgnoreCase` сравнивает так, будто обе строки переведены в верхний регистр по invariant culture. Он для кодов, идентификаторов и путей. Культуры — в [[Strings and StringBuilder]].
- `EqualityComparer<T>.Create(equals, getHashCode)` (.NET 8+) собирает comparer из lambda. Без `getHashCode` его `GetHashCode` бросает `NotSupportedException`.

Частая ошибка — нормализовать ключ при каждом обращении вместо comparer в конструкторе:

```csharp
var customer = _customers[code.ToUpperInvariant()]; // ❌ BAD: новая строка, если в code есть строчные буквы, и каждый вызов должен помнить про регистр
var customers = new Dictionary<string, Customer>(StringComparer.OrdinalIgnoreCase); // ✅ GOOD: "c-7" и "C-7" — один ключ
```

## Pitfalls & Trade-offs

1. **Изменяемый ключ в `HashSet` или `Dictionary`.** `GetHashCode` у `Order` считается по `Status`. Оплата меняет `Status`: объект лежит в корзине старого hash, поиск идёт по новому, и заказ «теряется» в hash-таблице. Один заказ обработают дважды. Исправление: не хешировать поля, которые меняются, пока объект лежит в коллекции. Entity оставляет равенство по ссылке, а множество строят по стабильному значению: `OrderKey` или `HashSet<int>` уже сохранённых `Id`.
   ```csharp
   var inProgress = new HashSet<Order> { order }; // hash code по Status = Pending
   order.MarkPaid();                              // Status = Paid, hash code другой
   inProgress.Contains(order);                    // может вернуть false: ищем в другой корзине
   ```
2. **Comparer, у которого `Equals` и `GetHashCode` не согласованы.** `Equals` игнорирует регистр, `GetHashCode` нет. Равные ключи попадают в разные корзины: в `HashSet` появляются дубликаты, `Dictionary` промахивается. Исправление: hash от того же comparer, `StringComparer.OrdinalIgnoreCase.GetHashCode(c.Code)`.
   ```csharp
   var byCode = EqualityComparer<Customer>.Create((x, y) => string.Equals(x?.Code, y?.Code, StringComparison.OrdinalIgnoreCase),
       c => c.Code.GetHashCode()); // ❌ "c-7" и "C-7" равны, но hash разный
   ```
3. **Слишком мало полей в hash.** `OrderKey` хеширует только `CustomerId`: 50 000 заказов крупного клиента лягут в одну цепочку, и поиск его заказов замедлится до O(n). Исправление: все поля `Equals`.
4. **`GetHashCode` как стабильное число.** События заказов раскладывают по 4 partitions через hash строки `CustomerId`. Два экземпляра сервиса посчитают для одного клиента разный hash, отправят его события в разные partitions, и порядок событий сломается. Вдобавок `Math.Abs(int.MinValue)` бросает `OverflowException`. Исправление: маршрутизировать по самому ключу или по hash с фиксированным алгоритмом и seed, например `XxHash3` из пакета `System.IO.Hashing` (seed по умолчанию 0). Явной гарантии стабильности между версиями пакета его страница не даёт.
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

> [!qard]- Чем `==` отличается от `Equals`, и почему вместе с `Equals` переопределяют `GetHashCode`?
> `Equals` — виртуальный, вызывается override реального типа. `==` — статический оператор; без перегрузки он сравнивает ссылки, даже при переопределённом `Equals`.
> `Dictionary` по `GetHashCode` выбирает корзину и только в ней сравнивает `Equals`. Равные объекты с разным hash code попадают в разные корзины, и поиск молча промахивается (CS0659).
> Проще всего взять `record`, иначе `HashCode.Combine` по тем же полям. Поля ключа не должны меняться, пока объект лежит в словаре.

> [!qard]- Какие правила у контракта `Equals`, и как наследование ломает симметрию?
> Reflexive, symmetric, transitive, consistent, `x.Equals(null) == false`; исключений `Equals` не бросает.
> Базовый `Equals` с `obj is Order` пропускает наследника, а `Equals` наследника базу не пропускает. Коллекция сравнивает в одну сторону, и `Contains` зависит от порядка вставки.
> Исправление: `sealed`, или проверка `GetType() == other.GetType()` и `GetType()` в hash. Цена проверки: наследник с теми же данными не равен базе. Record делает это сам через `EqualityContract`.

> [!qard]- Что нужно реализовать, чтобы класс корректно сравнивался по значению?
> `IEquatable<T>.Equals(T?)`, `Equals(object?)`, который делегирует в него, `GetHashCode` из тех же полей и, если нужно, `==` и `!=` парой поверх `Equals`. Пропуски ловят CS0659, CS0660, CS0661.
> Внутри `operator ==` проверка на null — только `is null`: `a == null` вызывает тот же оператор, рекурсия даёт `StackOverflowException`, и процесс падает без возможности поймать исключение.
> На практике пишут `sealed record`. Руками — когда тип наследует от класса, который не record. У изменяемого класса `==` не перегружают.

> [!qard]- Как `Dictionary` устроен внутри, и что будет, если `GetHashCode` возвращает константу?
> В текущей реализации это массив корзин `_buckets` и массив записей `_entries`. Запись хранит `hashCode`, `key`, `value` и `next` — индекс следующей записи той же корзины.
> Поиск: hash один раз, корзина = hash mod длина, проход по цепочке, сравнение сохранённого hash, затем `Equals`.
> Константный hash контракт не нарушает, ключи находятся. Но все ключи в одной цепочке, и каждый поиск становится O(n).

> [!qard]- Когда нужен `IEqualityComparer<T>`, а не override `Equals`?
> Когда тип не ваш (`string`), когда одному типу нужно разное равенство в разных местах и когда entity должна сохранить равенство по ссылке.
> Comparer передают в конструктор `Dictionary`/`HashSet` или в LINQ. Его `Equals` и `GetHashCode` обязаны быть согласованы, иначе равные ключи попадут в разные корзины.
> Для строк без учёта регистра берут готовый `StringComparer.OrdinalIgnoreCase`. Если хватает ключа, проще `DistinctBy`.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком и порядок чтения.
- [[Value vs Reference Types]] — равенство struct, `ValueType.Equals`, `IEquatable<T>` у struct.
- [[Records]] — `EqualityContract`, `with`, равенство record с коллекциями.
- [[Type Conversions]] — boxing и приведение `object` к нужному типу.
- [[Collections Internals]] — устройство `HashSet<T>`, resize, free list, таблица простых чисел, `FastMod`, `ConcurrentDictionary`.
- [[Hash Tables]] — теория: open addressing, load factor.
- [[Strings and StringBuilder]] — `StringComparison` и культуры.
- [[LINQ]] — `Distinct`, `GroupBy`, `DistinctBy`.

## References

- Microsoft Learn — Object.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.object.equals
- Microsoft Learn — Equality operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/equality-operators
- Microsoft Learn — C# spec, Expressions (binary operator overload resolution): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Int32.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.int32.equals
- Microsoft Learn — Compiler warning CS0252: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0252
- Microsoft Learn — Compiler warning CS0253: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0253
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- C# 9 records proposal: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-9.0/records.md
- Microsoft Learn — Errors and warnings for overloaded operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/overloaded-operator-errors
- dotnet/roslyn — ErrorFacts.cs (warning levels): https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Errors/ErrorFacts.cs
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
