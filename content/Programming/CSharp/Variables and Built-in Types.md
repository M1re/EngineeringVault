---
publish: true
title: Variables and Built-in Types
created: 2026-12-06
modified: 2026-12-13T14:51:12.165Z
published: 2026-12-13T14:51:12.165Z
tags:
  - csharp
  - numeric-types
  - nullable
  - overflow
summary: "Псевдонимы и `var`, числовые типы и литералы, `double` против `decimal`, переполнение и `checked`, округление денег, `Nullable<T>`: встроенные типы C# и места, где они тихо портят суммы."
status: done
order: 1
prereqs:
  - "[[Value vs Reference Types]]"
---

> [!summary]
> Встроенные типы C# — псевдонимы типов .NET; деньги хранят в `decimal`, потому что `double` двоичный и `0.1` в нём неточно.
> У этих типов неочевидные правила: тип литерала выбирает компилятор, `checked` действует только на текст внутри блока, `Math.Round` по умолчанию округляет половину к чётному, а `<`, `>`, `<=`, `>=` с пустым `int?` дают `false`.
> Нарушение этих правил обычно не бросает исключение. Ошибка видна как неверная сумма, ноль в процентах или цент в сверке.

## Aliases and var

Есть ли разница между `int` и `Int32`, и чем `var` отличается от `dynamic`?

Разницы нет. Почти все ключевые слова встроенных типов — псевдонимы (aliases) типов .NET: `int` = `System.Int32`, `long` = `System.Int64`, `decimal` = `System.Decimal`, `string` = `System.String`. Оба имени объявляют один и тот же тип. Выбор — вопрос стиля; соглашения документации предпочитают ключевое слово.

Числовые типы — value types, `string` и `object` — reference types (см. [[Value vs Reference Types]]).

`var` просит компилятор вывести тип из инициализатора, и переменная остаётся строго типизированной. Поэтому без инициализатора `var` не работает: `var total;` и `var total = null;` не компилируются, у `null` нет типа. `dynamic` устроен иначе: компилятор не проверяет вызов: метод ищется только во время выполнения. Опечатка в имени метода у `dynamic` — не ошибка компиляции, а исключение в runtime.

Поле класса сразу получает значение по умолчанию своего типа: `0`, `null`, `false`. Локальную переменную компилятор не даст прочитать, пока не увидит присваивание на каждом пути выполнения, иначе ошибка CS0165.

`var` берёт точный тип правой части: `var orders = new List<Order>()` — это `List<Order>`, а не `IList<Order>`. Тип решает литерал, и здесь легко ошибиться:

```csharp
// ❌ BAD: var discount = 0; — это int, не decimal
var discount = 0;
discount += line.UnitPrice * 0.1m; // не компилируется: decimal не приводится к int неявно

// ✅ GOOD: тип задан литералом или явно
var discountM = 0m;           // суффикс m — литерал decimal
decimal discountTotal = 0;
```

Target-typed `new()` (C# 9) убирает повтор с другой стороны: тип пишут слева, а справа только `new(...)`, как в `Order order = new(orderId);`.

Правило: `var` — когда тип виден справа: `new`, явный cast или литерал. Из `var total = CalculateTotal(order);` читатель не узнает, `decimal` это или `double`. Документация советует ограничивать `var` случаями, где он нужен или упрощает чтение.

## Numeric Types and Literals

Какой тип у литерала `3_000_000_000`, и почему `decimal price = 19.90;` не компилируется?

| Тип | Размер | Диапазон или точность |
|---|---|---|
| `byte` | 1 байт | 0..255 |
| `short` | 2 байта | −32 768..32 767 |
| `int` | 4 байта | −2 147 483 648..2 147 483 647, около ±2.1 млрд |
| `long` | 8 байт | около ±9.22·10^18 |
| `uint` / `ulong` | 4 / 8 байт | от 0 до 4 294 967 295 / около 1.8·10^19 |
| `float` | 4 байта | ~6–9 значащих цифр |
| `double` | 8 байт | ~15–17 значащих цифр |
| `decimal` | 16 байт | 28–29 значащих цифр |

Целый литерал без суффикса получает первый тип из списка `int`, `uint`, `long`, `ulong`, в который влезает значение. `3_000_000_000` не влезает в `int`, но влезает в `uint`, поэтому он `uint`, а не `long`.

Суффикс сужает список: `U` — `uint` или `ulong`, `L` — `long` или `ulong`, `UL` — всегда `ulong`. Строчное `l` даёт warning CS0078: его путают с `1`.

Вещественный литерал без суффикса — `double`. Суффикс `f` даёт `float`, `m` — `decimal`. Неявного приведения `double` → `decimal` нет, поэтому `19.90` нельзя присвоить `decimal`:

```csharp
var a = 2_000_000_000;       // int
var b = 3_000_000_000;       // uint: в int не влезает, uint идёт раньше long
decimal price = 19.90;       // ❌ CS0664: 19.90 — литерал double
decimal fixedPrice = 19.90m; // ✅ суффикс m
```

Арифметика на `byte` и `short` идёт в `int`: `byte + byte` имеет тип `int`, поэтому `byte total = a + b;` без cast не компилируется. Для `byte a = 200, b = 100;` запись `a += b` сама вставляет cast к `byte`: 300 не влезает, остаётся 300 − 256 = `44`.

Целочисленное деление отбрасывает дробь к нулю: `7 / 2 == 3`, `-7 / 2 == -3`. Деление целого числа на ноль всегда бросает `DivideByZeroException`.

## double vs decimal

Почему десять сложений `0.1` в `double` не дают ровно `1`, и в каком типе хранить сумму заказа?

- `double` — двоичная плавающая точка по IEEE 754, 8 байт, около 15–17 значащих цифр. `0.1` в двоичном виде — бесконечная дробь, поэтому точно не хранится. Десять сложений `0.1` дают `0.99999999999999989`.
- `decimal` — 96-битное целое, делённое на 10 в степени от 0 до 28: 16 байт, 28–29 цифр. `0.1m` хранится точно, но диапазон намного меньше, чем у `double`.
- `double` и `decimal` нельзя смешать в одном выражении без явного приведения.
- Правило: деньги → `decimal`. Измерения и статистика → `double`. ML часто берёт `float` ради памяти: 4 байта против 16.

Следствие для кода: после вычислений `==` на `double` ненадёжен. Пример из документации:

```csharp
double rate = 0.1;
double tripled = 3 * rate;
Console.WriteLine(tripled == 0.3); // False
```

Сравнивайте с допуском: `Math.Abs(actual - expected) < 1e-9`, где допуск выбирают под задачу.

`double` не бросает исключение и при делении на ноль. `1.0 / 0` даёт `PositiveInfinity`, `-1.0 / 0` — `NegativeInfinity`, `0.0 / 0` — `NaN` (not a number).

`NaN` не равен ничему, даже себе: `==`, `<`, `>`, `<=`, `>=` с `NaN` дают `false`. Проверка — `double.IsNaN(x)`.

`decimal` точен только для десятичных дробей: `1 / 3.0m`, умноженное на `3`, даёт `0.9999999999999999999999999999`.

## Overflow and checked

Что вернёт `int.MaxValue + 1` в рантайме, и почему `checked` вокруг вызова метода не поймал переполнение внутри него?

По умолчанию неконстантная целочисленная арифметика идёт в unchecked context. Результат, который не влез в тип, теряет старшие биты: сложение переходит через максимум в минимум, большое положительное число становится отрицательным. В checked context — `checked(...)`, `checked { }` — то же переполнение бросает `OverflowException`:

```csharp
int unitPriceCents = 2_000_000, quantity = 1_500;
int total = unitPriceCents * quantity;         // 3 000 000 000 не влезло в int: total = −1 294 967 296
int safe = checked(unitPriceCents * quantity); // OverflowException
```

Контекст действует по тексту. `checked { }` и `checked(...)` проверяют только операции, написанные внутри блока или скобок. Метод, вызванный из блока, выполняется в своём контексте, по умолчанию unchecked:

```csharp
int totalCents;
checked
{
    // исключения нет: 5 000 000 000 не влезло в int, но умножение написано вне блока
    totalCents = LineTotalCents(5_000_000, 1_000);
}

static int LineTotalCents(int unitPriceCents, int quantity)
    => unitPriceCents * quantity; // контекст по умолчанию: переполнение тихое
```

Если выражение аргумента посчитать прямо внутри блока, переполнение в нём бросит исключение: оно написано внутри `checked`.

Контекст по умолчанию для всего проекта задаёт свойство MSBuild. Его значение по умолчанию `false`, то есть unchecked:

```xml
<PropertyGroup>
  <CheckForOverflowUnderflow>true</CheckForOverflowUnderflow>
</PropertyGroup>
```

После этого `unchecked { }` локально возвращает тихое переполнение там, где оно задумано.

Константные выражения компилятор проверяет всегда: `int.MaxValue + 1` в константе — ошибка компиляции CS0220, а `unchecked(int.MaxValue + 1)` её разрешает.

Где какой режим. `unchecked` — где wrap-around (переход через максимум в минимум) задуман: hash, контрольные суммы. `checked` — где неверное число хуже исключения: деньги, количества, размеры, посчитанные из пользовательского ввода.

Контекст влияет не на все типы. `float` и `double` не бросают никогда: переполнение даёт `PositiveInfinity` или `NegativeInfinity`. `decimal` бросает `OverflowException` в любом контексте. Cast `double` → `int` подчиняется контексту, подробности в [[Type Conversions]].

`Enumerable.Sum` для `int` и `long` бросает `OverflowException` даже без `checked` в вызывающем коде. С .NET 8 `Sum` может складывать элементы в другом порядке, поэтому на необычных данных, бросит ли он, зависит от этого порядка.

## Midpoint Rounding

Почему `Math.Round(2.5)` даёт `2`, и как округлять деньги?

Midpoint — значение ровно посередине между двумя кандидатами, как `2.5` при округлении до целого. `Math.Round` без параметра режима округляет midpoint к чётному: `MidpointRounding.ToEven`, он же banker's rounding. Поэтому `Math.Round(2.5)` = `2`.

Режим меняет результат только в midpoint. Пример из документации: `3.45m` до одного знака с `ToEven` даёт `3.4`, с `AwayFromZero` — `3.5`.

`ToEven` не ошибка. Документация называет его стандартом финансовых и статистических операций: при многих округлениях он не копит смещение в одну сторону.

Правило для денег: держите их в `decimal` и всегда передавайте `MidpointRounding` явно — тот режим, который требует договор или система, с которой вы сверяетесь.

## Nullable<T>

Как хранить скидку, которой может не быть, если `int` не бывает `null`?

`int?` — это `Nullable<int>`, struct с двумя главными членами: `HasValue` и `Value`. Типичный источник — nullable колонка БД `discount_percent`.

API:

- `HasValue` — есть ли значение;
- `Value` — значение, а у пустого бросает `InvalidOperationException`;
- `GetValueOrDefault()` — значение или `default` базового типа (`0` для `int`);
- `order.DiscountPercent ?? 0` — значение или указанный fallback.

Lifted operators — обычные операторы `int`, «поднятые» на `int?`. Арифметика с `null` даёт `null`: `null + 5` — `null`. Сравнения `<`, `>`, `<=`, `>=` с `null` дают `false`. Значит, `a > b` и `a <= b` могут оба быть `false`. `==` считает два `null` равными.

```csharp
// ❌ BAD: null > 50 → false, заказ без скидки попал в ветку «скидка ≤ 50»
if (order.DiscountPercent > 50)
    RequireManagerApproval(order);
else
    total -= total * order.DiscountPercent.Value / 100m; // null → InvalidOperationException

// ✅ GOOD: null обработан отдельно
if (order.DiscountPercent > 50)
    RequireManagerApproval(order);
else if (order.DiscountPercent is int percent)
    total -= total * percent / 100m;
```

Защищает `is int percent`: для `null` он не совпадает и сразу даёт значение без `.Value`.

Boxing (упаковка в `object`) у `int?` особый. Пустой `int?` упаковывается в `null` ссылку. Непустой — в упакованный `int`, а не в `Nullable<int>`, поэтому `GetType()` возвращает `System.Int32`. Стоимость упаковки — в [[Value vs Reference Types]].

`int?` и `string?` — разные механизмы. `int?` — runtime struct `Nullable<int>`. `string?` — только аннотация для компилятора, в runtime это тот же `string`. Подробнее в [[Nullable Reference Types]].

## Pitfalls & Trade-offs

1. **Целочисленное деление в процентах.** `ShippedCount / TotalCount` — деление `int` на `int`. Дашборд показывает 0 %, пока не отгружен весь заказ. Исправление: сделать один операнд `double` или `decimal` до деления.
   ```csharp
   var progress = order.ShippedCount / order.TotalCount * 100;        // ❌ 3 / 4 == 0, значит 0 %
   var progressFixed = 100.0 * order.ShippedCount / order.TotalCount; // ✅ 75
   ```
2. **`==` на `double` и `NaN`.** Посчитанный вес или ставка через `==` почти никогда не совпадают с ожидаемым значением. Хуже `NaN`: среднее время доставки за день без заказов — `0.0 / 0` — тихо становится `NaN`. Проверка `avgHours > slaHours` с `NaN` всегда `false`, и алерт молчит. Исправление: допуск при сравнении и `double.IsNaN` на границе расчёта.
   ```csharp
   Console.WriteLine(double.NaN == double.NaN); // False
   ```
3. **Сравнение nullable в ветвлении.** Заказ без скидки молча уходит в `else`, а код там рассчитан на число и падает на `.Value`. Исправление: сначала решить, что значит `null`, и обработать его отдельно (`is int percent`, `?? 0`).
4. **`checked` на весь проект: компромисс.** Выигрыш: переполнение становится `OverflowException`, а не неверным числом в БД. Цена: проверка включается для всех неконстантных целочисленных операций проекта, и код, который рассчитывает на wrap-around (hash, контрольные суммы), начнёт бросать исключения, пока его не обернут в `unchecked`. Сколько проверка стоит на горячем пути, документация не говорит: измеряйте на своём коде. Вариант: включить только в Debug и тестах. Цена: в Release то же переполнение снова тихое.

## In Production

`OrdersApi` делит возврат между двумя способами оплаты: половина на карту, половина на кошелёк. Договор с платёжным партнёром задаёт правило этой системы: часть на карту округляется половиной от нуля (`AwayFromZero`), часть на кошелёк — остаток до полной суммы.

Что происходит при возврате `10.25`:

1. `refund.Amount * 0.5m` = `5.125`. В `decimal` это точный midpoint.
2. Код вызывает `Math.Round(x, 2)` без режима. По умолчанию это `ToEven`, и `5.125` → `5.12`.
3. Часть на кошелёк считается так же: снова `5.12`. Клиенту вернули `10.24`, один цент потерян.
4. Партнёр по договору ждёт на карту `5.13`. Ночная сверка находит расхождение.

```csharp
// ❌ BAD: режим по умолчанию (ToEven) не совпадает с договором, части считаются независимо
decimal cardPart = Math.Round(refund.Amount * 0.5m, 2);   // 5.12
decimal walletPart = Math.Round(refund.Amount * 0.5m, 2); // 5.12, в сумме 10.24
```

```csharp
// ✅ GOOD: режим из договора передан явно, часть на кошелёк — остаток
decimal cardPart = Math.Round(refund.Amount * 0.5m, 2, MidpointRounding.AwayFromZero); // 5.13
decimal walletPart = refund.Amount - cardPart;                                          // 5.12, в сумме 10.25
```

Ошибка не в `ToEven`, а в расхождении: код молча берёт режим по умолчанию, а правило этой системы другое. Исключения нет. Тесты на круглых суммах вроде `10.00` проходят: там нет midpoint. Симптом — отчёт ночной сверки с расхождениями в один цент.

Правило: одна политика округления, переданная явно и совпадающая с системой, с которой сверяетесь. Последнюю часть считайте остатком, тогда части всегда дают полную сумму.

## Questions

> [!qard]- Чем `int` отличается от `Int32`, чем `var` отличается от `dynamic`, и когда вы не пишете `var`?
> Ничем: `int` — псевдоним `System.Int32`, это один тип. Ключевое слово — стиль, его предпочитают соглашения документации.
> С `var` компилятор выводит тип из инициализатора, переменная строго типизирована. `dynamic` связывает операции в runtime: неверный вызов всплывёт исключением, а не ошибкой компиляции.
> Явный тип пишу, когда справа тип не виден (`CalculateTotal(order)`) или когда литерал дал бы не тот тип: `var discount = 0` — это `int`.

> [!qard]- Чем `decimal` отличается от `double`, и в чём вы храните деньги?
> Деньги — в `decimal`. `double` — двоичная плавающая точка, `0.1` в ней точно не хранится, и суммы копеек уплывают.
> `decimal` — 96-битное целое и степень 10, 28–29 цифр, `0.1m` точный, при переполнении всегда `OverflowException`.
> Цена: `decimal` занимает 16 байт и уже по диапазону; скорость важна только в тяжёлых вычислениях. Измерения и статистику держат в `double`, а ML часто берёт `float` ради памяти.

> [!qard]- Что вернёт `int.MaxValue + 1`, и как сделать, чтобы это стало исключением?
> Как константа это ошибка компиляции CS0220. В рантайме по умолчанию unchecked: старшие биты теряются, и сумма переходит через максимум в минимум.
> `checked { }` или `CheckForOverflowUnderflow=true` дают `OverflowException`. Но `checked` действует только на текст внутри блока: вызванный метод живёт в своём контексте.
> `decimal` бросает всегда, `double` не бросает никогда и уходит в `Infinity`. Цена включения на весь проект: wrap-around в hash придётся обернуть в `unchecked`.

> [!qard]- Как `Math.Round` округляет по умолчанию, и как округлять деньги?
> По умолчанию `MidpointRounding.ToEven`: половина идёт к чётному, `Math.Round(2.5)` = `2`.
> Документация называет это стандартом финансовых операций: при многих округлениях ошибка не копится в одну сторону.
> Для денег — `decimal` и всегда явный `MidpointRounding`, тот же, что в договоре или системе сверки. Последнюю часть при делении суммы считаю остатком.

> [!qard]- Как устроен `int?`, и что будет при `.Value` у пустого значения?
> `int?` — это `Nullable<int>`, struct с членами `HasValue` и `Value`. `.Value` у пустого бросает `InvalidOperationException`; безопасно — `GetValueOrDefault()` или `??`.
> При boxing пустой `int?` становится `null` ссылкой, а непустой — упакованным `int`, не `Nullable<int>`.
> `string?` устроен иначе: это аннотация компилятора, в runtime тот же `string`.

> [!qard]- Почему для `int?` и для `double.NaN` выражения `a < b` и `a >= b` могут быть оба `false`?
> Для `int?` сравнения `<`, `>`, `<=`, `>=` с `null` по правилу lifted operators дают `false`. Для `double` любое сравнение с `NaN` даёт `false`, даже `NaN == NaN`.
> Поэтому `else` после `if (a > b)` ловит не только «меньше или равно», но и `null` или `NaN`.
> Исправление: сначала проверить `HasValue` или `double.IsNaN`, либо разбирать значение pattern-ом `is int percent`: для `null` он не совпадает, и пустое значение не попадёт в ветку с расчётом.

## Related

- [[Programming/CSharp/index|C#]] — тема.
- [[Value vs Reference Types]] — struct, `default`, boxing и его стоимость.
- [[Nullable Reference Types]] — `string?` и flow analysis.
- [[Type Conversions]] — numeric conversions, cast `double` → `int` и saturation, `Convert` против cast, `Parse`/`TryParse`.
- [[Strings and StringBuilder]] — `char` и строковые литералы.
- [[Const vs Readonly]] — константы и inlining.
- [[Enums]] — базовый тип enum.
- [[Pattern Matching]] — relational patterns.
- [[Generics]] — generic math и `checked` операторы.

## References

- Microsoft Learn — Built-in types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/built-in-types
- Microsoft Learn — Using type dynamic: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/interop/using-type-dynamic
- Microsoft Learn — C# coding conventions: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/coding-style/coding-conventions
- Microsoft Learn — Integral numeric types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/integral-numeric-types
- Microsoft Learn — Floating-point numeric types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/floating-point-numeric-types
- Microsoft Learn — C# spec, Variables: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/variables
- Microsoft Learn — CS0165: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs0165
- Microsoft Learn — Implicitly typed local variables: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/implicitly-typed-local-variables
- Microsoft Learn — Declaration statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/declarations
- Microsoft Learn — new operator: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/new-operator
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — CS0078: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0078
- Microsoft Learn — CS0664: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0664
- Microsoft Learn — Arithmetic operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/arithmetic-operators
- Microsoft Learn — checked and unchecked: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/checked-and-unchecked
- Microsoft Learn — CS0220 (overloaded operator errors): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/overloaded-operator-errors
- Microsoft Learn — Compiler options, CheckForOverflowUnderflow: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-options/language
- Microsoft Learn — Enumerable.Sum: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.sum
- Microsoft Learn — Enumerable.Sum vectorization (.NET 8 breaking change): https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/8.0/enumerable-sum
- Microsoft Learn — System.Double: https://learn.microsoft.com/en-us/dotnet/api/system.double
- Microsoft Learn — Double.NaN: https://learn.microsoft.com/en-us/dotnet/api/system.double.nan
- Microsoft Learn — System.Decimal: https://learn.microsoft.com/en-us/dotnet/api/system.decimal
- Microsoft Learn — Math.Round: https://learn.microsoft.com/en-us/dotnet/api/system.math.round
- Microsoft Learn — MidpointRounding: https://learn.microsoft.com/en-us/dotnet/api/system.midpointrounding
- Microsoft Learn — Nullable value types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-value-types
- Microsoft Learn — Nullable<T>: https://learn.microsoft.com/en-us/dotnet/api/system.nullable-1
- Microsoft Learn — Nullable reference types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-reference-types
- Microsoft Learn — Patterns: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/patterns
