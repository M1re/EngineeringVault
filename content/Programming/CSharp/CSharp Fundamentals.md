---
publish: true
title: C# Fundamentals
created: 2026-12-06
modified: 2026-12-08T11:10:04.796Z
published: 2026-12-08T11:10:04.796Z
tags:
  - csharp
  - strings
  - equality
  - type-conversions
summary: "Встроенные типы и enum, приведения, строки, равенство и хеширование, параметры, свойства, итераторы и extension methods: база C#, которую спрашивают на каждом собеседовании."
status: done
order: 1
---

> [!summary]
> Этот hub собирает базу C#: встроенные типы, приведения, строки, равенство, параметры, свойства и итераторы.
> Каждая тема простая, но у каждой есть ловушка, которая в проде портит данные без исключения: `double` для денег, ключ словаря без `GetHashCode`, разбор чисел по культуре сервера.
> Важно знать не только «как писать», но и что при этом делают компилятор и runtime.

## Built-in Types and Enums

Почему десять сложений `0.1` в `double` не дают ровно `1`, и в каком типе хранить сумму заказа?

Ключевые слова встроенных типов — псевдонимы (aliases) типов .NET: `int` = `System.Int32`, `long` = `System.Int64`, `decimal` = `System.Decimal`, `string` = `System.String`. Числовые типы — value types, `string` и `object` — reference types (см. [[Value vs Reference Types]]). `var` просит компилятор вывести тип из правой части при компиляции, и переменная остаётся строго типизированной; это не `dynamic`, где операции связываются только во время выполнения.

`double` против `decimal`:

- `double` — двоичная плавающая точка по IEEE 754, 8 байт, около 15–17 значащих цифр. `0.1` в двоичном виде — бесконечная дробь, поэтому точно не хранится, и суммы «уплывают».
- `decimal` — десятичный тип: 96-битное целое, делённое на 10 в степени от 0 до 28, 16 байт, 28–29 цифр. `0.1m` хранится точно, но диапазон меньше, чем у `double`.
- Литерал без суффикса — `double`, с суффиксом `m` — `decimal`. В одном выражении их не смешать без явного приведения.
- Правило: деньги → `decimal`; измерения, статистика, ML → `double`, где скорость важнее точности.

```csharp
double sum = 0;
for (var i = 0; i < 10; i++) sum += 0.1;
Console.WriteLine(sum == 0.1 * 10); // False: sum = 0.99999999999999989
```

Переполнение. По умолчанию целочисленная арифметика идёт в `unchecked` контексте. Результат, который не влез в тип, теряет старшие биты, и большое положительное число становится отрицательным. `checked(...)` или настройка проекта `CheckForOverflowUnderflow` бросают `OverflowException`. Переполнение в константном выражении — ошибка компиляции. `decimal` бросает `OverflowException` в любом контексте.

```csharp
int unitPriceCents = 2_000_000, quantity = 1_500;
int total = unitPriceCents * quantity;         // 3 000 000 000 не влезает в int: отрицательное число
int safe = checked(unitPriceCents * quantity); // OverflowException
```

`enum` — именованные константы поверх целого типа, по умолчанию `int`. Две ловушки:

- значение по умолчанию — `0`, даже если ни один член не равен `0`. Поэтому документация советует почти всегда объявлять член со значением `0`;
- любое число базового типа приводится к enum без ошибки: `(OrderStatus)42` ничего не бросает. Проверка — `Enum.IsDefined`.

`[Flags]` — для enum, где значения комбинируются. Значения выбирает автор: степени двойки, объединение через `|`, пересечение через `&`. Документированный эффект атрибута — на `ToString()`: `PaymentMethods.Card | PaymentMethods.Wallet` печатается как `"Card, Wallet"`.

## Type Conversions

Чем `(Order)message`, `message as Order` и `message is Order order` отличаются, и что каждый делает при неверном типе?

Неявное (implicit) приведение компилятор вставляет сам, где не теряется порядок величины: `int` → `long`, `Order` → `object`. Исключение: неявные `long` → `double` и `int` → `float` могут потерять точность младших цифр. Явное (cast) обязательно, где данные могут потеряться или приведение может не сработать. Потеря тихая:

- `double` → `int` отбрасывает дробную часть (округление к нулю): `(int)19.99` = `19`;
- `long` → `int` в `unchecked` контексте оставляет только младшие 32 бита.

Для reference types важен runtime type — реальный тип объекта, а не тип переменной. Cast не меняет объект, только тип ссылки на него. Три проверки:

- `(Order)x` бросает `InvalidCastException`, если объект не `Order`;
- `x as Order` вместо исключения возвращает `null`; только для reference и nullable типов, для `int` это ошибка CS0077;
- `x is Order order` проверяет тип и объявляет переменную за один шаг. Это предпочтительная форма, подробнее в [[Pattern Matching]].

```csharp
object message = await queue.ReceiveAsync(ct);
var a = (Order)message;         // не Order → InvalidCastException
var b = message as Order;       // не Order → null
if (message is Order order) { } // проверка и переменная в одном шаге
```

Unboxing (распаковка значения из `object`) работает только в точный упакованный тип: `(long)(object)42` бросает `InvalidCastException`, в коробке лежит `int`. Сама упаковка — в [[Memory Management]].

`Convert.ToInt32(double)` округляет к ближайшему целому, а половину — к чётному (banker's rounding). Cast просто отбрасывает дробь. Поэтому `Convert.ToInt32(2.5)` = `2`, `Convert.ToInt32(19.99)` = `20`, а `(int)19.99` = `19`.

## Strings and StringBuilder

Почему сборка CSV-отчёта через `+=` в цикле на 10 000 заказов тормозит, а `StringBuilder` нет?

`string` — immutable reference type: ни один метод не меняет существующую строку, `Replace`, `ToUpper` и `+` возвращают новую. Поэтому строку безопасно делить между потоками и хранить как ключ словаря.

Что делает `+=` в цикле:

1. выделяет новую строку длиной во всю накопленную строку плюс кусок;
2. копирует в неё старое содержимое и новый кусок;
3. старая строка становится мусором для GC.

Каждая итерация копирует всё накопленное, значит объём копирования растёт квадратично от числа строк. `StringBuilder` — изменяемый буфер: куски дописываются в него, а строка создаётся один раз, в `ToString()`.

```csharp
// ❌ BAD: каждая итерация копирует весь накопленный отчёт
var csv = "";
foreach (var o in orders) csv += $"{o.Id},{o.CustomerId}\n";
// ✅ GOOD: куски дописываются в буфер, строка собирается один раз
var sb = new StringBuilder();
foreach (var o in orders) sb.Append(o.Id).Append(',').Append(o.CustomerId).Append('\n');
var report = sb.ToString();
```

`+` нормален для фиксированного числа кусков в одном выражении: в цепочке `a + b + c` содержимое копируется один раз, а литералы склеивает при компиляции. Для коллекции с разделителем есть `string.Join`.

Interning (одна общая копия для одинаковых строк) для литералов не гарантирован: компилятор C# по умолчанию помечает сборку `NoStringInterning`. На корректность это не влияет, потому что `==` у строк сравнивает содержимое.

`==` и `string.Equals(a, b)` сравнивают ordinal: посимвольно, с учётом регистра. А `ToUpper()`, `StartsWith(string)`, `CompareTo` по умолчанию берут правила текущей культуры, и в турецкой культуре дают другой результат, чем в en-US. Для кодов, SKU и ключей передавайте `StringComparison.Ordinal` или `OrdinalIgnoreCase`.

```csharp
if (sku.ToLower() == "abc-1") { }                                        // ❌ лишняя строка, зависит от культуры
if (string.Equals(sku, "ABC-1", StringComparison.OrdinalIgnoreCase)) { } // ✅
```

## Equality and Hashing

Почему `Dictionary<OrderKey, Order>` не находит заказ по ключу, который только что положили?

У класса по умолчанию и `==`, и `Equals` сравнивают ссылки: равен только тот же самый объект. По значению сравнивают `string` и `record`. Равенство struct — в [[Value vs Reference Types]].

Чем различаются `==` и `Equals`:

- `Equals` — виртуальный метод: вызывается override реального типа объекта.
- `==` — статический оператор. Если класс переопределил `Equals`, но не перегрузил `==`, то `==` всё ещё сравнивает ссылки.
- Пример: `object a = 1; object b = 1;` даёт `a == b` — `false`, это две разные коробки, а `a.Equals(b)` — `true`. Предупреждения нет: CS0252 выдаётся, когда `object` сравнивают с типом, перегрузившим `==`, например со `string`.

Как `Dictionary` и `HashSet` ищут ключ:

1. вызывают `GetHashCode` у ключа и по hash code выбирают корзину (bucket);
2. в этой корзине у каждого кандидата сначала сравнивают сохранённый hash code и только при совпадении вызывают `Equals`. Делает это `EqualityComparer<T>.Default`: он берёт типизированный `IEquatable<T>.Equals(T)`, если тип его реализует.

Отсюда контракт: объекты, равные по `Equals`, обязаны давать одинаковый `GetHashCode`. Переопределили `Equals` без `GetHashCode` — равные ключи попадают в разные корзины, и поиск молча промахивается. Компилятор выдаёт warning CS0659.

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

Самый простой правильный ключ — `record` (см. [[Records]]): компилятор генерирует `Equals`, `GetHashCode`, `==` и `!=` по всем полям. Достаточно `public sealed record OrderKey(string CustomerId, string Number);`. Вручную hash строят через `HashCode.Combine(CustomerId, Number)` из тех же полей, что и `Equals`. `HashCode` берёт случайный seed при старте процесса: результат совпадает только внутри одного запуска, поэтому hash code нельзя сохранять в БД или отдавать наружу.

## Parameters

Как `Guid.TryParse` возвращает сразу два результата, и чем `out` отличается от `ref`?

По умолчанию аргумент передаётся по значению: метод получает копию, для класса — копию ссылки. Модификаторы `ref`, `out` и `in` передают саму переменную вызывающего кода:

| | `ref` | `out` | `in` |
|---|---|---|---|
| Вызывающий инициализирует переменную | да | не обязан | да |
| Метод присваивает значение | может | обязан до возврата | не может |
| Типичный случай | обновить переменную вызывающего | `TryXxx` | большой readonly struct; для `int` выигрыша нет |

Паттерн `TryXxx`: метод возвращает `bool`, а значение отдаёт через `out`, и на плохом вводе исключения нет. `out var` объявляет переменную прямо в вызове (C# 7).

```csharp
public Order? FindOrder(string id)
{
    if (!Guid.TryParse(id, out var orderId)) // out: второй результат без исключения
        return null;                         // "abc" или null → просто false
    return _orders.TryGetValue(orderId, out var order) ? order : null;
}
```

`params` принимает любое число аргументов. Вызов в развёрнутой форме с `params` массивом создаёт неявный массив. С C# 13 `params` можно объявить на `Span<T>`, `ReadOnlySpan<T>` и других коллекциях. Span-вариант позволяет компилятору обойтись без аллокации и выигрывает при выборе перегрузки.

`async` методы и итераторы не могут иметь параметры `ref`, `out` и `in` (CS1988, CS1623). Их выполнение приостанавливается и продолжается позже, и компилятор не может гарантировать, что переменная по ссылке ещё жива. См. [[Async and Await|Asynchronous Execution]].

Значение по умолчанию у optional параметра компилятор вписывает в место вызова. Поменяли default в библиотеке — вызывающий код увидит его только после перекомпиляции, как с `const` (см. [[Const vs Readonly|const vs readonly]]).

## Properties and Access Modifiers

Зачем `Order.Status { get; private set; }`, если можно объявить public поле?

Property выглядит как поле, но это пара методов-аксессоров, которые компилируются в `get_Status` и `set_Status`. Для auto-property компилятор сам создаёт скрытое backing field.

Почему не public поле:

- в property можно позже добавить проверку или инвариант, не меняя вызывающий код;
- design guidelines .NET запрещают public и protected поля экземпляра;
- `System.Text.Json` по умолчанию не сериализует поля;
- интерфейс может объявить property, но не поле экземпляра.

Варианты setter:

- `private set` — читают все, меняет только сам класс;
- `init` (C# 9) — значение задаётся только в object initializer или конструкторе;
- `required` (C# 11) — компилятор заставляет вызывающий код задать значение в object initializer.

```csharp
public sealed class Order
{
    public required Guid Id { get; init; }
    public OrderStatus Status { get; private set; } = OrderStatus.Pending;
    public void Cancel() // инвариант в одном месте: снаружи Status не поменять
    {
        if (Status == OrderStatus.Shipped) throw new InvalidOperationException("Shipped order cannot be cancelled.");
        Status = OrderStatus.Cancelled;
    }
}
order.Status = OrderStatus.Cancelled; // ❌ CS0272: set accessor недоступен
```

Access modifiers: `public` (все), `private` (только сам тип), `protected` (тип и наследники), `internal` (текущая сборка). Два составных: `protected internal` — сборка **или** наследники, `private protected` (C# 7.2) — наследники **и** только в этой сборке. По умолчанию член класса `private`, тип верхнего уровня `internal`. `[InternalsVisibleTo]` открывает `internal` члены другой сборке, например тестовой, но не `private`.

## Iterators and Extension Methods

Почему метод с `yield return` не выполнил ни строчки, пока результат не начали перебирать?

Массив имеет фиксированную длину. `List<T>` держит элементы во внутреннем массиве и, когда тот заполнен, выделяет новый побольше и копирует старые элементы. В текущей реализации новый массив вдвое больше, но это не контракт. Подробнее в [[Arrays and Iterators]].

`IEnumerable<T>` отдаёт `IEnumerator<T>`, который выдаёт элементы по одному: `MoveNext()` переходит к следующему, `Current` возвращает текущий. `foreach` компилируется в вызовы `GetEnumerator`, `MoveNext` и `Current`.

Iterator — метод с `yield return`. Компилятор превращает его в state machine: объект, который помнит, где метод остановился. Как он работает:

1. вызов метода только создаёт объект, ни одна строка тела не выполняется;
2. каждый `MoveNext()` выполняет тело до следующего `yield return` и останавливается;
3. новый `foreach` запускает тело заново, с начала.

Это deferred execution. Значит, проверка аргументов внутри итератора тоже отложена: исключение вылетит не при вызове, а при первом переборе. А два перебора делают работу дважды.

```csharp
IEnumerable<Order> PendingOrders(IEnumerable<Order> orders)
{
    foreach (var o in orders) if (o.Status == OrderStatus.Pending) yield return o;
}
var pending = PendingOrders(allOrders); // тело ещё не выполнялось
foreach (var o in pending) { }          // теперь каждый MoveNext идёт до следующего yield return
```

Extension method — статический метод в статическом классе, у первого параметра стоит `this`. Компилятор переписывает `lines.Total()` в обычный статический вызов. Правила:

- метод виден только с `using` его namespace;
- метод самого типа с подходящей сигнатурой всегда побеждает extension;
- доступа к private членам типа нет;
- его можно вызвать на `null`: в момент вызова `NullReferenceException` нет, это статический вызов.

```csharp
public static class OrderLineExtensions
{
    public static decimal Total(this IEnumerable<OrderLine> lines) => lines.Sum(l => l.UnitPrice * l.Quantity);
}
var total = order.Lines.Total(); // компилятор пишет OrderLineExtensions.Total(order.Lines)
```

LINQ — это обе фичи вместе: extension methods на `IEnumerable<T>`, которые остаются отложенными до перебора. См. [[LINQ]]. C# 14 добавил блоки `extension` с extension properties, операторами и статическими extension members.

## Pitfalls & Trade-offs

1. **Изменяемый ключ в `HashSet` или словаре.** `GetHashCode` у `Order` считается по `Status`. Оплата меняет `Status`, и объект оказывается не в своей корзине: поиск идёт по новому hash code. `Contains` и `Remove` могут вернуть `false`, и один заказ обработают дважды. Исправление: hash только из неизменяемых полей (`Id`).
   ```csharp
   var inProgress = new HashSet<Order> { order }; // hash code по Status = Pending
   order.MarkPaid();                              // Status = Paid, hash code другой
   inProgress.Contains(order);                    // может вернуть false: ищем в другой корзине
   ```
2. **Сравнение строк без `StringComparison`.** `StartsWith("ORD")`, `ToUpper()`, `CompareTo` зависят от культуры сервера, и на ноутбуке и в контейнере результат разный. Компромисс: культурное сравнение правильно для текста, который видит и сортирует пользователь; платите тем, что результат меняется вместе с культурой. Для кодов и ключей — ordinal.
3. **Ленивая последовательность перебирается дважды.** Итератор или LINQ-запрос к БД выполняется заново на каждом `Any()`, `Count()`, `foreach`: `if (pending.Any()) Send(pending.ToList());` выполняет тело `PendingOrders` дважды. Компромисс: ленивость экономит работу и память, если перебор остановится рано; платите повтором работы на каждом проходе. Нужно несколько проходов — материализуйте один раз через `ToList()`.
4. **Enum извне не проверяют.** `(OrderStatus)dto.Status` или число из БД спокойно принимает `42`. `switch` без `default` его пропускает, и заказ зависает без статуса. Исправление: `if (!Enum.IsDefined(status)) throw ...` на границе системы или `default`, который бросает исключение.

## In Production

`OrdersApi` в фоновой задаче импортирует цены из CSV поставщика. Поставщик пишет цены в invariant-формате: `"19.90"`, с точкой.

1. На машинах разработчиков культура en-US, и `decimal.Parse("19.90")` возвращает `19.90`.
2. Задачу переносят на сервер с культурой fr-FR, где десятичный разделитель — запятая.
3. `decimal.Parse(s)` без культуры разбирает строку по правилам текущей культуры сервера.
4. Строка с точкой под fr-FR не разбирается: `Parse` бросает `FormatException`, `TryParse` возвращает `false`. Импорт падает или молча пропускает цены.

Документация описывает этот сценарий: числа, сохранённые под en-US, не читаются под fr-FR. Её правило: никогда не сохранять числа в формате конкретной культуры, иначе испорченные данные или исключение в runtime.

```csharp
// ❌ BAD: формат зависит от культуры сервера, "19.90" на fr-FR → FormatException
var price = decimal.Parse(columns[2]);
// ✅ GOOD: файл поставщика всегда в invariant-формате, культура сервера не важна
price = decimal.Parse(columns[2], CultureInfo.InvariantCulture);
```

Симптом: импорт работал на всех тестовых машинах и сломался после переезда на другой сервер. Правило: машинные данные (CSV, JSON, конфиги) разбирают и форматируют с `CultureInfo.InvariantCulture`. Культура пользователя нужна только для текста, который читает человек.

## Questions

> [!qard]- Чем `decimal` отличается от `double`, и в чём вы храните деньги?
> Деньги — в `decimal`. `double` — двоичная плавающая точка, `0.1` в ней точно не хранится, и суммы копеек уплывают.
> `decimal` — 96-битное целое и степень 10, 28–29 цифр, `0.1m` точный, при переполнении всегда `OverflowException`.
> Цена: `decimal` медленнее и с меньшим диапазоном, поэтому для измерений, статистики и ML берут `double`.

> [!qard]- Чем `(T)x` отличается от `as` и `is`?
> При неверном типе cast бросает `InvalidCastException`, `as` возвращает `null`, `is` возвращает `false`, а при успехе сразу объявляет переменную.
> Все три смотрят на runtime type объекта; `as` работает только с reference и nullable типами.
> Обычно пишут `if (x is Order order)`. Cast оставляют там, где неверный тип — баг и исключение нужно.

> [!qard]- Почему `string` immutable, и когда нужен `StringBuilder`?
> Строку нельзя изменить: `+`, `Replace`, `ToUpper` возвращают новую. Поэтому её безопасно делить между потоками и хранить как ключ.
> Цена: `+=` в цикле каждый раз копирует всю накопленную строку, работа растёт квадратично. `StringBuilder` дописывает в буфер и собирает строку один раз.
> Фиксированное число кусков в одном выражении — обычный `+` или `$"..."`; коллекция с разделителем — `string.Join`.

> [!qard]- Чем `==` отличается от `Equals`, и почему вместе с `Equals` переопределяют `GetHashCode`?
> `Equals` — виртуальный, вызывается override реального типа. `==` — статический оператор; без перегрузки он сравнивает ссылки, даже при переопределённом `Equals`.
> `Dictionary` по `GetHashCode` выбирает корзину и только в ней сравнивает `Equals`. Равные объекты с разным hash code попадают в разные корзины, и поиск молча промахивается (CS0659).
> Проще всего взять `record`, иначе `HashCode.Combine` по тем же полям. Поля ключа не должны меняться, пока объект лежит в словаре.

> [!qard]- Чем `ref` отличается от `out` и `in`?
> Все три передают переменную по ссылке. `ref`: вызывающий инициализирует, метод может изменить. `out`: инициализировать не нужно, метод обязан присвоить. `in`: метод менять не может.
> `out` — основа паттерна `TryXxx`; `in` имеет смысл для больших readonly struct, для `int` выигрыша нет.
> В `async` методах и итераторах такие параметры запрещены: метод приостанавливается, и ссылка может стать недействительной.

> [!qard]- Что делает `yield return`, и что такое deferred execution?
> Компилятор превращает метод с `yield return` в state machine. Вызов только создаёт объект; каждый `MoveNext` выполняет тело до следующего `yield return`.
> Deferred execution: работа идёт только при переборе и заново на каждом переборе. Поэтому и проверка аргументов внутри итератора сработает лишь при первом `MoveNext`.
> Плюс: можно остановиться рано и не держать всё в памяти. Минус: повторный перебор повторяет работу, поэтому для нескольких проходов делают `ToList()`.

## Related

- [[Variables and Built-in Types]] — aliases, `var`, числовые типы и диапазоны, литералы, `checked`, `Nullable<T>`.
- [[Strings and StringBuilder]] — interning, `StringComparison` и культуры, interpolation handlers, `string.Create`.
- [[Equality and Hashing]] — контракт `GetHashCode`, `IEqualityComparer<T>`, `HashCode.Combine`, как `Dictionary` использует hash.
- [[Type Conversions]] — numeric conversions, `is`/`as`, unboxing, `Convert` против cast, `Parse`/`TryParse`, пользовательские операторы.
- [[Parameters]] — `ref`, `out`, `in`, `ref readonly`, `params` collections, optional и named arguments.
- [[Properties and Access Modifiers]] — `init`, `required`, ключевое слово `field` (C# 14), уровни доступа, коллекции за property.
- [[Enums]] — базовый тип, `Enum.IsDefined`, `[Flags]`, маппинг в JSON и БД.
- [[Arrays and Iterators]] — массивы, `IEnumerator<T>`, `yield`, state machine, deferred execution.
- [[Extension Methods]] — правила разрешения, `null` receiver, блоки `extension` (C# 14).
- [[Value vs Reference Types]] — передача по значению, равенство struct, `IEquatable<T>` у struct, `in` и `readonly struct`.
- [[Memory Management]] — boxing и unboxing как аллокация.
- [[CLR Execution]] — как runtime выполняет этот код.
- [[Const vs Readonly|const vs readonly]] — inlining констант и default значений.
- [[Records]], [[Pattern Matching]], [[LINQ]], [[Async and Await|Asynchronous Execution]].

## References

- Microsoft Learn — Built-in types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/built-in-types
- Microsoft Learn — Floating-point numeric types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/floating-point-numeric-types
- Microsoft Learn — System.Double: https://learn.microsoft.com/en-us/dotnet/fundamentals/runtime-libraries/system-double
- Microsoft Learn — checked and unchecked: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/checked-and-unchecked
- Microsoft Learn — Enumeration types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/enum
- Microsoft Learn — FlagsAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.flagsattribute
- Microsoft Learn — Casting and type conversions: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/casting-and-type-conversions
- Microsoft Learn — Numeric conversions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/numeric-conversions
- Microsoft Learn — Type-testing operators and cast expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/type-testing-and-cast
- Microsoft Learn — Convert.ToInt32: https://learn.microsoft.com/en-us/dotnet/api/system.convert.toint32
- Microsoft Learn — Concatenate strings: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/strings/common-tasks/concatenate
- Microsoft Learn — StringBuilder: https://learn.microsoft.com/en-us/dotnet/api/system.text.stringbuilder
- Microsoft Learn — String.Intern: https://learn.microsoft.com/en-us/dotnet/api/system.string.intern
- Microsoft Learn — Best practices for comparing strings: https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings
- Microsoft Learn — Equality operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/equality-operators
- Microsoft Learn — Object.GetHashCode: https://learn.microsoft.com/en-us/dotnet/api/system.object.gethashcode
- Microsoft Learn — Dictionary\<TKey,TValue>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2
- Microsoft Learn — EqualityComparer<T>.Default: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- Microsoft Learn — Method parameters: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/method-parameters
- Microsoft Learn — params overloads (.NET 9 compatibility): https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/9.0/params-overloads
- Microsoft Learn — Properties: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/properties
- Microsoft Learn — Field design guidelines: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/field
- Microsoft Learn — Accessibility levels: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/accessibility-levels
- Microsoft Learn — yield statement: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/yield
- Microsoft Learn — Iterators: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/building-software/iterators
- Microsoft Learn — Extension members: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/extension-methods
- Microsoft Learn — Decimal.Parse: https://learn.microsoft.com/en-us/dotnet/api/system.decimal.parse
- Microsoft Learn — Globalization: https://learn.microsoft.com/en-us/dotnet/core/extensions/globalization
- Microsoft Learn — CultureInfo.InvariantCulture: https://learn.microsoft.com/en-us/dotnet/api/system.globalization.cultureinfo.invariantculture
