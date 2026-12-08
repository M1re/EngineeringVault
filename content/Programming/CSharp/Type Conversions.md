---
publish: true
title: Type Conversions
created: 2026-12-06
modified: 2026-12-08T14:13:58.365Z
published: 2026-12-08T14:13:58.365Z
tags:
  - csharp
  - type-conversions
  - parsing
  - boxing
summary: Что на самом деле делают числовые приведения, cast, as и is, unboxing значений из БД и JSON, Parse, TryParse и Convert и пользовательские операторы преобразования, и где каждый из них ломается.
status: done
order: 3
prereqs:
  - "[[CSharp Fundamentals]]"
  - "[[Variables and Built-in Types]]"
---

> [!summary]
> Основы (implicit и explicit, `(T)` / `as` / `is`, unboxing в точный тип, разбор с `InvariantCulture`) — в hub [[CSharp Fundamentals|C# Fundamentals]].
> Эта заметка идёт глубже: что возвращает cast вне диапазона, почему значения из БД и JSON не распаковываются, как `Parse`, `TryParse` и `Convert` ведут себя на плохом вводе и как писать свои операторы преобразования.
> Ошибки приведения редко видны в тестах: они появляются после смены платформы, базы данных или формата входа.

## Numeric Conversions

Что вернёт `(int)` от `double`, который не влезает в `int`, и почему с `decimal` тот же код бросает исключение?

Widening conversion — приведение в более широкий тип, например `int` → `long`. Компилятор делает его неявно. Narrowing — приведение в более узкий тип, его пишут явным cast.

`double` или `float` → целое. Дробная часть отбрасывается, округление идёт к нулю. Если результат не влезает в целевой тип, всё решает контекст:

- `checked` — `OverflowException`, в том числе для NaN и бесконечности;
- `unchecked` (по умолчанию для неконстантных выражений) — спецификация обещает только «неопределённое значение целевого типа».

Какое число получится на деле, зависит от платформы и версии:

- .NET 9+ на x86/x64 — saturation: значение прижимается к границе типа. Больше максимума → `int.MaxValue`, меньше минимума → `int.MinValue`, NaN → `0`. Это касается `int`, `long`, `uint`, `ulong`.
- До .NET 9 на x86/x64 любое значение вне диапазона давало `int.MinValue`. Arm64 уже тогда давал другой результат.
- `sbyte`, `byte`, `short`, `ushort` и `char` насыщаются только с .NET 11, на CoreCLR и Native AOT, но не на Mono.

Вывод: результат `unchecked` cast вне диапазона нельзя считать переносимым. Нужен предсказуемый результат — пишите `checked` или проверяйте диапазон до cast.

`decimal` → целое ведёт себя иначе. Дробь тоже отбрасывается к нулю, но вне диапазона всегда летит `OverflowException`, есть `checked` или нет. Округление денег (`Math.Round`, `MidpointRounding`) — в [[Variables and Built-in Types]].

```csharp
double convertedTotal = 3e9;           // сумма после пересчёта по курсу, не влезает в int
int a = (int)convertedTotal;           // unchecked: значение не определено спецификацией
int b = checked((int)convertedTotal);  // OverflowException
decimal orderTotal = 3_000_000_000m;
int c = (int)orderTotal;               // OverflowException без всякого checked
```

Между `double` и `decimal` неявных приведений нет. `double` → `decimal` бросает `OverflowException` на NaN, бесконечности и слишком большом числе, а слишком маленькое число становится `0`. Обратное приведение, `decimal` → `double`, никогда не бросает, но может потерять цифры.

Ещё одна ловушка — тип выражения. Компилятор выбирает тип операции по операндам, а не по переменной слева. В `long totalCents = unitPriceCents * quantity` оба операнда `int`, поэтому умножение идёт в `int`, и только готовый результат расширяется до `long`. Если произведение не влезло в `int`, переполнение уже случилось (Pitfall 1).

## Casts and Type Tests

Почему `(message as Order).Total` падает с `NullReferenceException` где-то далеко, а `(Order)message` сразу говорит, в чём ошибка?

Reference cast не меняет объект. Меняется только тип ссылки, через которую код к нему обращается. Upcast — приведение к базовому классу или интерфейсу. Он неявный и всегда успешен.
Downcast — приведение к наследнику. Runtime проверяет реальный тип объекта: если объект `null` или его тип приводится к целевому, cast успешен, иначе `InvalidCastException`.

| Ситуация | `(Order)x` | `x as Order` | `x is Order` |
|---|---|---|---|
| Объект другого типа | `InvalidCastException` | `null` | `false` |
| `x == null` | `null`, без исключения | `null` | `false` |
| Value type как цель | любой, через unboxing в точный тип | только nullable: `x as int?` | boxing и unboxing учитывает, numeric conversions нет: boxed `int` `is long` → `false` |
| User-defined operator | вызывается | игнорируется | игнорируется |

`as` без проверки на `null` прячет ошибку. `InvalidCastException` от cast называет оба типа: «Unable to cast object of type 'X' to type 'Y'.». После `as` остаётся только `null`, и `NullReferenceException` вылетает там, где этот `null` впервые используют.

```csharp
// ❌ BAD: в очереди лежал PaymentRefunded; as вернул null, тип потерян
var total = (message as Order).Total;  // NullReferenceException
// ✅ GOOD: исключение сразу называет реальный тип
var order = (Order)message;
// InvalidCastException: Unable to cast object of type 'OrdersApi.Messages.PaymentRefunded'
// to type 'OrdersApi.Messages.Order'.
```

Как выбрать:

1. Неверный тип — нормальный случай (в одной очереди разные сообщения) → `message is Order order` или `as` с проверкой на `null`.
2. Неверный тип — баг → cast. `InvalidCastException` — ошибка разработчика: её не ловят в `try/catch`, а устраняют причину.

Многие невозможные cast отсекает компилятор: если explicit conversion из типа выражения в целевой тип нет, это ошибка CS0030 «Cannot convert type», например `int` в пользовательский класс.

Между классами explicit reference conversion есть только от базового к наследнику и от `object` к любому reference type. Поэтому `(Order)refund` для несвязанных классов не компилируется, а `InvalidCastException` возможен, когда статический тип допускает приведение: `object`, базовый класс, интерфейс.

## Unboxing in Practice

Почему `(long)reader["Quantity"]` бросает `InvalidCastException`, хотя число спокойно влезает в `long`?

Unboxing — извлечение value type из `object`. Runtime проверяет, что в коробке лежит ровно целевой тип, и только потом копирует значение. Это проверка типа, а не числовое приведение: `int` в коробке не распаковывается в `long` (см. hub).

Откуда `object` берётся в обычном backend коде:

- indexer `DbDataReader` возвращает значение колонки как `object`;
- `ExecuteScalar` возвращает `object?`: `null`, если результата нет, и `DBNull.Value` для SQL `NULL`;
- System.Text.Json при десериализации в `object` (в том числе значения `Dictionary<string, object>`) кладёт туда `JsonElement` — struct-обёртку над фрагментом JSON, а не число или строку.

```csharp
object qty = reader["Quantity"];   // колонка int: в коробке int, а не long
long a = (long)qty;                // ❌ InvalidCastException: unboxing только в точный тип
long b = (long)(int)qty;           // ✅ unboxing в int, затем widening в long
long c = Convert.ToInt64(qty);     // ✅ читает любое упакованное число через IConvertible
```

SqlClient отдаёт колонку `int` как boxed `int`. `(long)(int)qty` работает, потому что unboxing идёт в точный тип, а `int` → `long` — обычный widening. `IConvertible` — интерфейс с методами `ToInt32`, `ToInt64` и т.д., его реализуют все встроенные числовые типы, `string`, `DateTime` и `DBNull`. `Convert.ToInt64(object)` вызывает `IConvertible.ToInt64` того типа, что лежит в коробке, поэтому точный тип знать не нужно. Третий путь — typed API `reader.GetFieldValue<T>(i)`, но допустимые `T` задаёт провайдер. SqlClient требует точный тип колонки: на колонке `int` вызов `GetFieldValue<long>` бросает `InvalidCastException`. Npgsql читает `integer` и как `long`.

`Nullable<T>` распаковывается так: boxed `int` → `int?` работает, а `null` → `int?` даёт `null`. Но SQL `NULL` приходит из ADO.NET не как `null`, а как `DBNull.Value` — отдельный singleton-объект. Поэтому `(int?)reader["DiscountPercent"]` на `NULL` бросает `InvalidCastException`.

```csharp
int? discount = (int?)reader["DiscountPercent"];  // ❌ NULL из БД — это DBNull.Value
int col = reader.GetOrdinal("DiscountPercent");
int? safeDiscount = reader.IsDBNull(col) ? null : reader.GetFieldValue<int>(col); // ✅
```

`IsDBNull` проверяет колонку до typed чтения. `Convert` от `NULL` не спасает: `Convert.ToInt32(DBNull.Value)` тоже бросает `InvalidCastException`.

С JSON та же история. В `Dictionary<string, object>` после System.Text.Json лежит `JsonElement`, а не число, поэтому `(int)payload["quantity"]` бросает `InvalidCastException` (Pitfall 3).

## Parse, TryParse and Convert

Чем `int.Parse`, `int.TryParse` и `Convert.ToInt32` отличаются на `null`, `""` и `"abc"`?

| Вход | `int.Parse(s)` | `int.TryParse(s, out x)` | `Convert.ToInt32(s)` |
|---|---|---|---|
| `null` | `ArgumentNullException` | `false`, `x = 0` | `0` |
| `""` | `FormatException` | `false` | `FormatException` |
| `"abc"` | `FormatException` | `false` | `FormatException` |
| `"99999999999"` | `OverflowException` | `false` | `OverflowException` |
| `"1,000"` | `FormatException` | `false` | `FormatException` |

`Convert.ToInt32((string)null)` возвращает `0`. Поле `quantity` не пришло, и заказ молча получает количество `0` вместо ошибки.

Когда что брать:

1. `TryParse` — для входа извне: query string, CSV, заголовки. Плохой ввод там — нормальный случай, а `TryParse` избавляет от обработки исключений.
2. `Parse` — когда плохой ввод означает баг, и исключение должно остановить работу.
3. `Convert` — когда источник `object` из коробки (см. Unboxing in Practice), а не строка.

`NumberStyles` — флаги, которые говорят парсеру, какие символы допустимы: знак, пробелы, разделители, экспонента. Значение по умолчанию у типов разное:

- `int.Parse` — `Integer`: только цифры, пробелы по краям и знак впереди. Поэтому `"1,000"` даёт `FormatException`.
- `decimal.Parse` — `Number`: пробелы и разделители тысяч разрешены, символ валюты нет.
- `double.Parse` — `Float | AllowThousands`.

Без `IFormatProvider` и `Parse`, и `TryParse` берут `NumberFormatInfo` текущей культуры. Почему это ломает импорт — в hub. Полная перегрузка задаёт и стиль, и культуру явно:

```csharp
// ?minTotal=19.90 — машинный формат, культура сервера не должна влиять
if (!decimal.TryParse(query["minTotal"], NumberStyles.Number,
        CultureInfo.InvariantCulture, out var minTotal))
    return Results.BadRequest("minTotal must be a number like 19.90");
```

Правило симметрии: если число уходит обратно в строку (ссылка, файл, кеш), форматируйте его той же invariant культурой: `minTotal.ToString(CultureInfo.InvariantCulture)`.

## User-Defined Conversions

Как сделать, чтобы `OrderId` приводился к `Guid` без `.Value`, и когда оператор обязан быть `explicit`?

Оператор объявляют как `public static implicit operator` или `public static explicit operator`. Объявить его можно только в исходном или целевом типе.

Правило из документации: встроенные implicit conversions никогда не бросают, и пользовательские должны вести себя так же. Если приведение может бросить исключение или потерять информацию, оно `explicit`. `OrderId` → `Guid` ничего не теряет, значит implicit. `Guid` → `OrderId` проверяет `Guid.Empty` и может бросить, значит explicit.

```csharp
public readonly record struct OrderId(Guid Value)
{
    public static implicit operator Guid(OrderId id) => id.Value; // не бросает, не теряет данные
    public static explicit operator OrderId(Guid value) =>         // проверяет вход, может бросить
        value == Guid.Empty ? throw new ArgumentException("Empty order id.", nameof(value)) : new OrderId(value);
}
```

Оператор выбирает компилятор по статическим типам. Он ищет операторы только в типе выражения и в целевом типе. В `(Guid)(object)orderId` это `object` и `Guid`, и оператор `OrderId` не рассматривается. `object` → `Guid` — это unboxing, а в коробке лежит `OrderId`, поэтому `InvalidCastException`.

```csharp
object boxed = orderId;
Guid ok = orderId;       // ✅ компилятор вставил вызов implicit operator
Guid g = (Guid)boxed;    // ❌ InvalidCastException: оператор не вызывается, это unboxing
```

`as` и `is` пользовательские операторы тоже не вызывают.

Ограничения, которые спрашивают:

- нельзя объявить приведение в интерфейс или из интерфейса: спецификация запрещает это явно;
- в `object` и из `object`, между базовым классом и наследником — тоже нельзя, потому что там уже есть встроенное приведение;
- одно приведение использует не больше одного пользовательского оператора, со стандартным приведением до него и после.

Компромисс: implicit оператор убирает `.Value` из вызывающего кода. Цена: компилятор вставляет его везде, где типы подходят, и не предупреждает (Pitfall 4).

## Pitfalls & Trade-offs

1. **Расширение слишком поздно.** Умножение идёт в `int`, переполняется, и только потом результат расширяется до `long`. В `unchecked` старшие биты молча отбрасываются, исключения нет. Исправление — привести один операнд до операции.
   ```csharp
   int unitPriceCents = 2_000_000, quantity = 1_500;
   long bad = unitPriceCents * quantity;         // ❌ умножение в int: отрицательное число
   long good = (long)unitPriceCents * quantity;  // ✅ операция в long: 3 000 000 000
   ```
2. **`as` без проверки на `null`.** Обработчик очереди пишет `var order = message as Order;` и передаёт `order` дальше. Пришёл `PaymentRefunded`, и `NullReferenceException` вылетает тремя вызовами позже, уже без имени реального типа. Компромисс: `as` и `is` позволяют обработать чужой тип как обычную ветку без исключения. Платите тем, что теряете понятную ошибку там, где чужого типа быть не должно.
3. **`Dictionary<string, object>` из JSON.** Webhook платёжного провайдера десериализуют в словарь, и в значениях лежат `JsonElement`. Исправление: typed DTO или `JsonElement.GetInt32()`.
   ```csharp
   var payload = JsonSerializer.Deserialize<Dictionary<string, object>>(body)!;
   var bad = (int)payload["quantity"];                       // ❌ InvalidCastException: в коробке JsonElement
   var good = ((JsonElement)payload["quantity"]).GetInt32(); // ✅
   ```
4. **Implicit оператор у `Money`.** В `record struct Money(decimal Amount, string Currency)` объявили `implicit operator decimal(Money m) => m.Amount`. Теперь `decimal sum = usdTotal + eurFee;` компилируется: обе суммы молча становятся `decimal`, и доллары складываются с евро. Это нарушает правило: implicit conversion не должна терять информацию. Компромисс: меньше шума в вызывающем коде против тихих приведений там, где их не ждали. Сделайте оператор `explicit` или замените его методом `ToDecimal()`.
5. **`double` вне диапазона → `int`.** Пересчёт по курсу дал огромное число или NaN, и `(int)` молча вернул мусор или границу типа. Какое именно число, зависит от платформы и версии .NET. Исправление: `checked`, проверка диапазона до cast или расчёт денег сразу в `decimal`, где выход за диапазон всегда бросает.

## In Production

`OrdersApi` считает открытые заказы клиента через `ExecuteScalarAsync` и приводит результат к `int`.

1. На SQL Server `COUNT(*)` возвращает `int`. SqlClient отдаёт его как boxed `int`, и `(int)` распаковывает без ошибок.
2. Сервис переезжает на PostgreSQL. Там `count(*)` возвращает `bigint`.
3. Npgsql по умолчанию отдаёт `bigint` как `long`, и именно этот тип возвращает `ExecuteScalar`.
4. `(int)` на boxed `long` — это unboxing не в тот тип, поэтому `InvalidCastException` на каждом вызове.

```csharp
cmd.CommandText = "SELECT COUNT(*) FROM orders WHERE customer_id = @customerId AND status = 'Open'";
// ❌ BAD: SQL Server вернул boxed int, PostgreSQL — boxed long → InvalidCastException
var open = (int)await cmd.ExecuteScalarAsync(ct);
// ✅ GOOD: Convert читает любое упакованное число через IConvertible
open = Convert.ToInt32(await cmd.ExecuteScalarAsync(ct));
```

`Convert.ToInt32(object)` вызывает `IConvertible` типа в коробке и бросает `OverflowException` только при выходе за диапазон. Другой вариант — typed чтение через `GetFieldValue<T>`.

Симптом: сразу после деплоя миграции endpoint отвечает HTTP 500, а тесты против SQL Server зелёные. Урок: значение из `object` распаковывают в тот тип, который выбрал провайдер, а не в тот, который вы ожидали.

## Questions

> [!qard]- Что вернёт `(int)` от `double`, который не влезает в `int`, и чем это отличается от `decimal`?
> В `unchecked` контексте спецификация говорит: неопределённое значение. В `checked` — `OverflowException`, и для NaN тоже.
> На деле .NET 9+ на x86/x64 прижимает значение к `int.MinValue` / `int.MaxValue`, NaN даёт `0`; раньше x86/x64 давал `int.MinValue`, Arm64 — другое. Поэтому полагаться на конкретное число нельзя.
> `decimal` → `int` вне диапазона бросает `OverflowException` всегда, независимо от `checked`. Для денег это плюс: ошибка видна сразу.

> [!qard]- Почему `(long)reader["Quantity"]` бросает `InvalidCastException`, и как это исправить?
> Indexer возвращает `object`, в коробке лежит `int`. Unboxing — проверка точного типа, а не числовое приведение, поэтому в `long` распаковать нельзя.
> Исправления: `(long)(int)value` или `Convert.ToInt64(value)` через `IConvertible`. Typed `GetFieldValue<T>` зависит от провайдера: SqlClient принимает только точный тип колонки.
> Отдельно — SQL `NULL`: это `DBNull.Value`, а не `null`, поэтому и `(int?)`, и `Convert` бросают. Сначала `IsDBNull`.

> [!qard]- Чем отличаются `int.Parse`, `int.TryParse` и `Convert.ToInt32`, и когда что использовать?
> На плохом вводе `Parse` бросает (`ArgumentNullException`, `FormatException`, `OverflowException`), `TryParse` возвращает `false`, `Convert.ToInt32(string)` бросает как `Parse`, но для `null` возвращает `0`.
> `TryParse` — для внешнего ввода: не нужна обработка исключений. `Parse` — когда плохой ввод означает баг. `Convert` — для значений из `object`.
> Все три без `IFormatProvider` берут текущую культуру, поэтому для машинных данных передают `CultureInfo.InvariantCulture`.

> [!qard]- Почему `long total = priceCents * quantity` может дать отрицательное число?
> Тип операции выбирается по операндам. Оба `int`, поэтому умножение идёт в `int` и переполняется до того, как результат расширится до `long`.
> В `unchecked` контексте старшие биты молча отбрасываются, исключения нет.
> Исправление: `(long)priceCents * quantity` — тогда вся операция идёт в `long`. Для проверки переполнения есть `checked`.

> [!qard]- Когда пользовательский оператор преобразования делают `implicit`, а когда `explicit`, и вызывают ли его `as` / `is`?
> Implicit — только если приведение никогда не бросает и не теряет информацию: `OrderId` → `Guid`. Иначе explicit: `Guid` → `OrderId` с проверкой `Guid.Empty`.
> Оператор выбирает компилятор по статическим типам. `as` и `is` его игнорируют, а `(Guid)(object)orderId` — это unboxing и `InvalidCastException`.
> Цена implicit: компилятор вставляет его везде без предупреждения; implicit `Money` → `decimal` молча теряет валюту.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — hub: implicit и explicit, `(T)` / `as` / `is`, unboxing, культура при разборе.
- [[Variables and Built-in Types]] — числовые типы, `checked`, `Math.Round` и округление денег.
- [[Memory Management]] — boxing и unboxing как аллокация.
- [[Pattern Matching]] — type patterns, `is not`, `switch` по типу.
- [[Generics]] — variance и `ArrayTypeMismatchException`.
- [[Enums]] — `Enum.Parse`, приведения enum ↔ int.
- [[Strings and StringBuilder]] — культуры и форматирование.
- [[Records]] — `record struct` для value objects вроде `OrderId`.
- [[Exceptions]] — когда исключение ловят, а когда устраняют причину.

## References

- dotnet/SqlClient — SqlDataReader.cs: https://github.com/dotnet/SqlClient/blob/main/src/Microsoft.Data.SqlClient/src/Microsoft/Data/SqlClient/SqlDataReader.cs
- Microsoft Learn — Numeric conversions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/numeric-conversions
- C# language specification — Conversions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/conversions
- C# language specification — Expressions (binary numeric promotion): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Floating point-to-integer conversions are saturating (.NET 9): https://learn.microsoft.com/en-us/dotnet/core/compatibility/jit/9.0/fp-to-integer
- Microsoft Learn — checked and unchecked statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/checked-and-unchecked
- Microsoft Learn — Decimal explicit operators: https://learn.microsoft.com/en-us/dotnet/api/system.decimal.op\_explicit
- Microsoft Learn — Type-testing operators and cast expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/type-testing-and-cast
- Microsoft Learn — Casting and type conversions: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/casting-and-type-conversions
- Microsoft Learn — Compiler error CS0030: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0030
- Microsoft Learn — InvalidCastException: https://learn.microsoft.com/en-us/dotnet/api/system.invalidcastexception
- Microsoft Learn — Boxing and unboxing: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/boxing-and-unboxing
- Microsoft Learn — Nullable value types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-value-types
- Microsoft Learn — DBNull: https://learn.microsoft.com/en-us/dotnet/api/system.dbnull
- Microsoft Learn — DbDataReader (Item, IsDBNull, GetFieldValue): https://learn.microsoft.com/en-us/dotnet/api/system.data.common.dbdatareader
- Microsoft Learn — DbCommand.ExecuteScalar: https://learn.microsoft.com/en-us/dotnet/api/system.data.common.dbcommand.executescalar
- Microsoft Learn — Convert.ToInt32: https://learn.microsoft.com/en-us/dotnet/api/system.convert.toint32
- Microsoft Learn — Convert.ToInt64: https://learn.microsoft.com/en-us/dotnet/api/system.convert.toint64
- Microsoft Learn — Migrate from Newtonsoft.Json to System.Text.Json: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/migrate-from-newtonsoft
- Microsoft Learn — JsonElement.GetInt32: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonelement.getint32
- Microsoft Learn — Int32.Parse: https://learn.microsoft.com/en-us/dotnet/api/system.int32.parse
- Microsoft Learn — Int32.TryParse: https://learn.microsoft.com/en-us/dotnet/api/system.int32.tryparse
- Microsoft Learn — Decimal.Parse: https://learn.microsoft.com/en-us/dotnet/api/system.decimal.parse
- Microsoft Learn — Decimal.TryParse: https://learn.microsoft.com/en-us/dotnet/api/system.decimal.tryparse
- Microsoft Learn — Double.Parse: https://learn.microsoft.com/en-us/dotnet/api/system.double.parse
- Microsoft Learn — Parsing numeric strings: https://learn.microsoft.com/en-us/dotnet/standard/base-types/parsing-numeric
- Microsoft Learn — Globalization: https://learn.microsoft.com/en-us/dotnet/core/extensions/globalization
- Microsoft Learn — User-defined explicit and implicit conversion operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/user-defined-conversion-operators
- Microsoft Learn — COUNT (Transact-SQL): https://learn.microsoft.com/en-us/sql/t-sql/functions/count-transact-sql
- Microsoft Learn — SQL Server data type mappings: https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql-server-data-type-mappings
- PostgreSQL — Aggregate functions: https://www.postgresql.org/docs/current/functions-aggregate.html
- Npgsql — Basic type mapping: https://www.npgsql.org/doc/types/basic.html
