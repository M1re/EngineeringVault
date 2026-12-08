---
publish: true
title: Variables and Built-in Types
created: 2026-12-06
modified: 2026-12-08T14:13:58.365Z
published: 2026-12-08T14:13:58.365Z
tags:
  - csharp
  - numeric-types
  - nullable
  - overflow
summary: "var и тип литерала, диапазоны числовых типов, область действия checked, NaN и округление decimal, Nullable<T> и lifted-операторы: детали встроенных типов, на которых тихо ломаются суммы и проценты."
status: done
order: 2
prereqs:
  - "[[CSharp Fundamentals]]"
---

> [!summary]
> У встроенных типов C# неочевидные правила: тип литерала выбирает компилятор, `checked` действует только на текст внутри блока, `Math.Round` по умолчанию округляет половину к чётному, а `<`, `>`, `<=`, `>=` с пустым `int?` дают `false`.
> Нарушение этих правил обычно не бросает исключение. Ошибка видна как неверная сумма, ноль в процентах или цент в сверке.

Основы (псевдонимы, `double` против `decimal`, базовый `checked`) — в хабе [[CSharp Fundamentals|C# Fundamentals]]. Здесь то, что спрашивают дальше.

## Aliases and var

Есть ли разница между `int` и `Int32`, и когда `var` делает код хуже?

Разницы нет. `int` — псевдоним `System.Int32`, оба имени объявляют переменную одного и того же типа. Выбор — вопрос стиля. Правило IDE0049 по умолчанию предпочитает ключевое слово, но срабатывает только в IDE, не при сборке.

Локальная переменная и поле начинаются по-разному:

- поле класса и static поле сразу получают значение по умолчанию своего типа (`0`, `null`, `false`);
- локальная переменная начинается неприсвоенной. Читать её можно только после definite assignment: компилятор должен увидеть присваивание на каждом пути выполнения до чтения. Иначе ошибка CS0165, даже если на практике этот путь никогда не выполнится.

`var` просит компилятор взять тип инициализатора при компиляции. Переменная остаётся строго типизированной. Поэтому без инициализатора `var` не работает: `var total;` и `var total = null;` не компилируются, у `null` нет типа.

`var` берёт точный тип правой части. `var orders = new List<Order>()` — это `List<Order>`, а не `IList<Order>`. `var quantity = 3` — это `int`. Тип решает литерал, и здесь легко ошибиться:

```csharp
// ❌ BAD: var discount = 0; — это int, не decimal
var discount = 0;
discount += line.UnitPrice * 0.1m; // не компилируется: decimal не приводится к int неявно

// ✅ GOOD: тип задан литералом или явно
var discountM = 0m;
decimal discountTotal = 0;
```

`+=` сам вставляет приведение к типу слева, только если правая часть неявно приводится к этому типу. `decimal` к `int` неявно не приводится, поэтому это ошибка компиляции.

Target-typed `new()` (C# 9) убирает повтор с другой стороны: тип пишут слева, а справа только `new(...)`: `Order order = new(orderId);`. С `var` так нельзя, компилятору неоткуда взять тип.

Правило: `var` — когда тип виден справа, как в `var order = new Order(orderId);`. Явный тип — когда не виден: из `var total = CalculateTotal(order);` читатель не узнает, `decimal` это или `double`. Документация советует `var` только там, где он нужен или упрощает чтение.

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

Суффикс сужает список:

- `U` — первый подходящий из `uint`, `ulong`;
- `L` — первый подходящий из `long`, `ulong`. Строчное `l` компилируется с warning: его путают с `1`;
- `UL` — всегда `ulong`.

Вещественный литерал без суффикса — `double`. Суффикс `f` даёт `float`, `m` — `decimal`. Неявного приведения `double` → `decimal` нет, поэтому `19.90` нельзя присвоить `decimal`:

```csharp
var a = 2_000_000_000;       // int
var b = 3_000_000_000;       // uint: в int не влезает, uint идёт раньше long
decimal price = 19.90;       // ❌ CS0664: 19.90 — литерал double
decimal fixedPrice = 19.90m; // ✅ суффикс m
```

Арифметика на `byte` и `short` идёт в `int`. `byte + byte` имеет тип `int`. `byte total = a + b;` без cast — ошибка CS0266. А `a += b` компилируется: compound assignment сам вставляет cast к `byte`, и `200 + 100` молча даёт `44` (в checked — `OverflowException`).

Целочисленное деление отбрасывает дробь к нулю: `7 / 2 == 3`, `-7 / 2 == -3`. Целочисленное деление на ноль всегда бросает `DivideByZeroException`.

## Overflow and checked

Почему `checked` вокруг вызова метода не поймал переполнение внутри этого метода?

Checked context — участок кода, где переполнение целочисленной арифметики и преобразований бросает `OverflowException`. В unchecked context результат молча теряет старшие биты.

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

Константные выражения компилятор проверяет независимо от этого свойства. `int.MaxValue + 1` в константе — ошибка компиляции CS0220. `unchecked(int.MaxValue + 1)` её разрешает.

Где какой режим. `unchecked` — где wrap-around (переход через максимум в минимум) задуман: hash, контрольные суммы. `checked` — где неверное число хуже исключения: деньги, количества, размеры, посчитанные из пользовательского ввода.

Контекст влияет не на все типы:

- `float` и `double` не бросают никогда. Переполнение даёт `PositiveInfinity` или `NegativeInfinity`.
- `decimal` бросает `OverflowException` в любом контексте.
- Cast `double` → `int` подчиняется контексту. В checked значение вне диапазона бросает `OverflowException`. В unchecked на x86/x64 с .NET 9 результат насыщается: значение больше `int.MaxValue` становится `int.MaxValue`, `NaN` становится `0`.

`Enumerable.Sum` для `int` и `long` бросает `OverflowException`, если сумма не влезает в тип. Контекст вызывающего кода на это не влияет: в текущей реализации сложение стоит в `checked` блоке внутри самого `Sum`, а контекст действует по тексту.

## Floating Point and decimal Rounding

Почему `Math.Round(2.5)` даёт `2`, и как округлять деньги?

Хаб показал, почему `0.1` в `double` неточно. Следствие: после вычислений `==` на `double` ненадёжен. Документация `System.Double` сравнивает `.1 * 10` и десять сложений `.1`: получается `1` и `0.99999999999999989`. Сравнивайте с допуском: `Math.Abs(actual - expected) < 1e-9`, где допуск выбирают под задачу.

`double` не бросает исключение и при делении на ноль. `1.0 / 0` даёт `PositiveInfinity`, `-1.0 / 0` — `NegativeInfinity`, `0.0 / 0` — `NaN` (not a number).

`NaN` не равен ничему, даже себе: `==`, `<`, `>`, `<=`, `>=` с `NaN` дают `false`. Проверка — `double.IsNaN(x)`.

`decimal` точен только для десятичных дробей. `1/3` в нём тоже бесконечная дробь, и деление округляет. Пример из документации: `decimal c = 1 / 3.0m; decimal d = 3 * c;` даёт `0.9999999999999999999999999999`, и `d == 1.0m` — `false`.

`decimal` хранит scale — число цифр после точки — и поэтому помнит конечные нули. На значение и сравнение они не влияют: `1.10m == 1.1m` — `true`. Разница может проявиться в `ToString` с подходящим форматом.

Теперь округление. Midpoint — значение ровно посередине между двумя кандидатами, как `2.5` при округлении до целого. `Math.Round` без параметра режима округляет midpoint к чётному: `MidpointRounding.ToEven`, он же banker's rounding. Поэтому `Math.Round(2.5)` = `2`.

Режим меняет результат только в midpoint. Пример из документации: `3.45m` до одного знака с `ToEven` даёт `3.4`, с `AwayFromZero` — `3.5`.

`ToEven` не ошибка. Документация называет его стандартом финансовых и статистических операций: при многих округлениях он не копит смещение в одну сторону. `AwayFromZero` она называет самой известной формой округления.

Правило для денег: держите их в `decimal` и всегда передавайте `MidpointRounding` явно — тот режим, который требует договор или система, с которой вы сверяетесь.

## Nullable<T>

Как хранить скидку, которой может не быть, если `int` не бывает `null`?

`int?` — это `Nullable<int>`, struct: значение плюс признак «есть значение». Как любой struct, он живёт там, где его контейнер. Поле `int? DiscountPercent` в классе `Order` лежит внутри объекта в куче. Типичный источник — nullable колонка БД `discount_percent`.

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
if (order.DiscountPercent is > 50)
    RequireManagerApproval(order);
else if (order.DiscountPercent is int percent)
    total -= total * percent / 100m;
```

Relational pattern `is > 50` (C# 9) для `null` тоже даёт `false`, как и lifted `>`: сам он `null` не отсекает. Защищает вторая ветка: `is int percent` для `null` не совпадает и сразу даёт значение без `.Value`. Если «скидки нет» действительно значит `0`, проще `order.DiscountPercent ?? 0`.

Boxing (упаковка в `object`) у `int?` особый. Пустой `int?` упаковывается в `null` ссылку. Непустой — в упакованный `int`, а не в `Nullable<int>`, поэтому `GetType()` возвращает `System.Int32`. Стоимость упаковки — в [[Memory Management]].

`int?` и `string?` — разные механизмы. `int?` — отдельный runtime тип `Nullable<int>`. `string?` — только аннотация для компилятора, в runtime это тот же `string`. Подробнее в [[Nullable Reference Types]].

## Pitfalls & Trade-offs

1. **Целочисленное деление в процентах.** `ShippedCount / TotalCount` — деление `int` на `int`, дробь отбрасывается к нулю. Дашборд показывает 0 %, пока не отгружен весь заказ. Исправление: сделать один операнд `double` или `decimal` до деления.
   ```csharp
   var progress = order.ShippedCount / order.TotalCount * 100;        // ❌ 3 / 4 == 0, значит 0 %
   var progressFixed = 100.0 * order.ShippedCount / order.TotalCount; // ✅ 75
   ```
2. **`==` на `double` и `NaN`.** Посчитанный вес или ставка через `==` почти никогда не равны ожидаемому значению. Хуже `NaN`: среднее время доставки за день без заказов — `0.0 / 0` — даёт `NaN` без исключения. Проверка `avgHours > slaHours` с `NaN` всегда `false`, и алерт молчит. Исправление: допуск при сравнении, `double.IsNaN` на границе расчёта, `decimal` для денег.
   ```csharp
   Console.WriteLine(double.NaN == double.NaN); // False
   ```
3. **Сравнение nullable в ветвлении.** Для `null` и `DiscountPercent > 50`, и `DiscountPercent <= 50` дают `false`. Заказ без скидки молча уходит в `else`. Исправление: сначала решить, что значит `null`, и обработать его отдельно (`is int percent`, `?? 0`).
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

> [!qard]- Чем `int` отличается от `Int32`, и когда вы не пишете `var`?
> Ничем: `int` — псевдоним `System.Int32`, это один тип. Ключевое слово — стиль, IDE0049 его предпочитает.
> `var` берёт точный тип инициализатора при компиляции. Поэтому `var discount = 0` — это `int`, и прибавить к нему `decimal` не выйдет.
> Явный тип пишу, когда справа тип не виден (`CalculateTotal(order)`) или когда литерал дал бы не тот тип.

> [!qard]- Что вернёт `int.MaxValue + 1`, и как сделать, чтобы это стало исключением?
> Как константа это ошибка компиляции CS0220. В рантайме по умолчанию unchecked: старшие биты теряются, и сумма переходит через максимум в минимум.
> `checked { }` или `CheckForOverflowUnderflow=true` дают `OverflowException`. Но `checked` действует только на текст внутри блока: вызванный метод живёт в своём контексте.
> `decimal` бросает всегда, `double` не бросает никогда и уходит в `Infinity`. Цена включения на весь проект: wrap-around в hash придётся обернуть в `unchecked`.

> [!qard]- Как `Math.Round` округляет по умолчанию, и как округлять деньги?
> По умолчанию `MidpointRounding.ToEven`: половина идёт к чётному, `Math.Round(2.5)` = `2`.
> Документация называет это стандартом финансовых операций: при многих округлениях ошибка не копится в одну сторону.
> Для денег — `decimal` и всегда явный `MidpointRounding`, тот же, что в договоре или системе сверки. Последнюю часть при делении суммы считаю остатком.

> [!qard]- Как устроен `int?`, и что будет при `.Value` у пустого значения?
> `int?` — это `Nullable<int>`, struct со значением и признаком `HasValue`. `.Value` у пустого бросает `InvalidOperationException`; безопасно — `GetValueOrDefault()` или `??`.
> При boxing пустой `int?` становится `null` ссылкой, а непустой — упакованным `int`, не `Nullable<int>`.
> `string?` устроен иначе: это аннотация компилятора, в runtime тот же `string`.

> [!qard]- Почему для `int?` и для `double.NaN` выражения `a < b` и `a >= b` могут быть оба `false`?
> Для `int?` сравнения `<`, `>`, `<=`, `>=` с `null` по правилу lifted operators дают `false`. Для `double` любое сравнение с `NaN` даёт `false`, даже `NaN == NaN`.
> Поэтому `else` после `if (a > b)` ловит не только «меньше или равно», но и `null` или `NaN`.
> Исправление: сначала проверить `HasValue` или `double.IsNaN`, либо разбирать значение pattern-ом `is int percent`: для `null` он не совпадает, и пустое значение не попадёт в ветку с расчётом.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — хаб: псевдонимы, `double` против `decimal`, базовый `checked`.
- [[Value vs Reference Types]] — где живёт struct, `default`.
- [[Memory Management]] — boxing и его стоимость.
- [[Nullable Reference Types]] — `string?` и flow analysis.
- [[Type Conversions]] — numeric conversions, `Convert` против cast, `Parse`/`TryParse`.
- [[Strings and StringBuilder]] — `char` и строковые литералы.
- [[Const vs Readonly]] — константы и inlining.
- [[Enums]] — базовый тип enum.
- [[Pattern Matching]] — relational patterns.
- [[Generics]] — generic math и `checked` операторы.

## References

- Microsoft Learn — Integral numeric types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/integral-numeric-types
- Microsoft Learn — Floating-point numeric types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/floating-point-numeric-types
- Microsoft Learn — IDE0049: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/style-rules/ide0049
- Microsoft Learn — C# spec, Variables: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/variables
- Microsoft Learn — CS0165: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs0165
- Microsoft Learn — Implicitly typed local variables: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/implicitly-typed-local-variables
- Microsoft Learn — Declaration statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/declarations
- Microsoft Learn — new operator: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/new-operator
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — CS0664: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0664
- Microsoft Learn — CS0266: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs0266
- Microsoft Learn — C# spec, Expressions (compound assignment): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Arithmetic operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/arithmetic-operators
- Microsoft Learn — checked and unchecked: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/checked-and-unchecked
- Microsoft Learn — Compiler options, CheckForOverflowUnderflow: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-options/language
- Microsoft Learn — Floating point-to-integer conversions are saturating (.NET 9): https://learn.microsoft.com/en-us/dotnet/core/compatibility/jit/9.0/fp-to-integer
- Microsoft Learn — Enumerable.Sum: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.sum
- dotnet/runtime — Sum.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Linq/src/System/Linq/Sum.cs
- Microsoft Learn — Comparison operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/comparison-operators
- Microsoft Learn — System.Double: https://learn.microsoft.com/en-us/dotnet/fundamentals/runtime-libraries/system-double
- Microsoft Learn — System.Decimal: https://learn.microsoft.com/en-us/dotnet/api/system.decimal
- Microsoft Learn — Math.Round: https://learn.microsoft.com/en-us/dotnet/api/system.math.round
- Microsoft Learn — MidpointRounding: https://learn.microsoft.com/en-us/dotnet/api/system.midpointrounding
- Microsoft Learn — Nullable value types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-value-types
- Microsoft Learn — Nullable reference types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-reference-types
- Microsoft Learn — Patterns: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/patterns
