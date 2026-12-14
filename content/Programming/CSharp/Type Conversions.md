---
publish: true
title: Type Conversions
created: 2026-12-06
modified: 2026-12-14T16:20:54.806Z
published: 2026-12-14T16:20:54.806Z
tags:
  - csharp
  - type-conversions
  - parsing
  - boxing
summary: Неявные и явные приведения, cast, as и is, unboxing значений из БД и JSON, Parse, TryParse и Convert, культура при разборе и пользовательские операторы преобразования, и где каждый из них ломается.
status: done
order: 2
prereqs:
  - "[[Variables and Built-in Types]]"
  - "[[Value vs Reference Types]]"
---

> [!summary]
> Что делают implicit и explicit приведения, чем отличаются `(T)`, `as` и `is`, почему значения из БД и JSON не распаковываются, как `Parse`, `TryParse` и `Convert` ведут себя на плохом вводе и чужой культуре и как писать свои операторы преобразования.
> Ошибки приведения редко видны в тестах: они появляются после смены платформы, базы данных или формата входа.

## Implicit and Explicit Conversions

Когда компилятор приводит тип сам, а когда требует cast, и что теряется молча?

Неявное (implicit) приведение компилятор вставляет сам: `int` → `long`, `Order` → `object`. Оно никогда не бросает исключение и не теряет информацию. Оговорка: `int` или `long` → `float` и `long` → `double` могут потерять точность младших цифр, но не порядок величины: `double` хранит целые точно только до 2^53, поэтому большой `long` меняется уже при неявном приведении. Приведение в более широкий тип называют widening, в более узкий — narrowing.

Явное приведение (cast) обязательно там, где данные могут потеряться или приведение может не сработать. Потеря тихая:

- `double` → `int` отбрасывает дробную часть (округление к нулю): `(int)19.99` = `19`;
- `long` → `int` в `unchecked` контексте оставляет только младшие 32 бита.

`Convert.ToInt32(double)` округляет к ближайшему целому, а половину — к чётному (banker's rounding). Cast просто отбрасывает дробь:

```csharp
double convertedPrice = 19.99;                 // цена после пересчёта по курсу
int cut = (int)convertedPrice;                 // 19: дробь отброшена
int rounded = Convert.ToInt32(convertedPrice); // 20: ближайшее целое; Convert.ToInt32(2.5) → 2
```

Округление денег (`Math.Round`, `MidpointRounding`) — в [[Variables and Built-in Types]].

## Numeric Conversions

Что вернёт `(int)` от `double`, который не влезает в `int`, и почему с `decimal` тот же код бросает исключение?

`double` или `float` → целое. Дробная часть отбрасывается, округление идёт к нулю. Если результат не влезает в целевой тип, всё решает контекст:

- `checked` — `OverflowException`, в том числе для NaN и бесконечности;
- `unchecked` (по умолчанию для неконстантных выражений, если в проекте не включён `CheckForOverflowUnderflow`) — спецификация обещает только «неопределённое значение целевого типа».

Какое число получится на деле, зависит от платформы и версии. .NET 9+ на x86/x64 прижимает значение к границе типа (saturation): `int.MaxValue` или `int.MinValue`, NaN → `0`. До .NET 9 x86/x64 давал `int.MinValue` для любого значения вне диапазона, а Arm64 уже тогда давал другой результат.

Вывод: результат `unchecked` cast вне диапазона нельзя считать переносимым. Нужен предсказуемый результат — пишите `checked`, проверяйте диапазон до cast или считайте деньги в `decimal`.

`decimal` → целое ведёт себя иначе. Дробь тоже отбрасывается к нулю, но вне диапазона всегда летит `OverflowException`, есть `checked` или нет.

```csharp
double convertedTotal = 3e9;           // сумма после пересчёта по курсу, не влезает в int
int a = (int)convertedTotal;           // unchecked: значение не определено спецификацией
int b = checked((int)convertedTotal);  // OverflowException
decimal orderTotal = 3_000_000_000m;
int c = (int)orderTotal;               // OverflowException без всякого checked
```

## Casts and Type Tests

Почему `(message as Order).Total` падает с `NullReferenceException` где-то далеко, а `(Order)message` сразу говорит, в чём ошибка?

Для reference types важен runtime type — реальный тип объекта, а не тип переменной. Cast не меняет объект, меняется только тип ссылки, через которую код к нему обращается. Upcast — приведение к базовому классу или интерфейсу. Он неявный и всегда успешен.
Downcast — приведение к наследнику. Runtime проверяет реальный тип объекта: если объект `null` или его тип приводится к целевому, cast успешен, иначе `InvalidCastException`.

| Ситуация | `(T)x` | `x as T` | `x is T` |
|---|---|---|---|
| Объект другого типа | `InvalidCastException` | `null` | `false` |
| `x == null` | `null`, без исключения | `null` | `false` |
| Value type как цель | любой, через unboxing в точный тип | только nullable: `x as int?`; `x as int` — ошибка CS0077 | boxing и unboxing учитывает, numeric conversions нет: boxed `int` `is long` → `false` |
| User-defined operator | вызывается | игнорируется | игнорируется |

`x is Order order` проверяет тип и объявляет переменную за один шаг. Эта форма pattern matching появилась в C# 7.0 и сегодня предпочтительна; подробнее в [[Pattern Matching]].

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

`as` и `is` делают чужой тип обычной веткой, но там, где чужого типа быть не должно, теряется понятная ошибка.

Cast между несвязанными классами, например `(Order)refund`, не компилируется: ошибка CS0030 «Cannot convert type». `InvalidCastException` возможен, только когда статический тип допускает приведение: `object`, базовый класс, интерфейс.

## Unboxing in Practice

Почему `(long)reader["Quantity"]` бросает `InvalidCastException`, хотя число спокойно влезает в `long`?

Boxing — копирование value type в новый объект в managed heap, чтобы значение можно было держать как `object`. Цена этой аллокации — в [[Value vs Reference Types]].

Unboxing — извлечение value type из `object`. Runtime проверяет, что в коробке лежит ровно целевой тип, и только потом копирует значение. Это проверка типа, а не числовое приведение: `(long)(object)42` бросает `InvalidCastException`, потому что в коробке лежит `int`.

Откуда `object` берётся в обычном backend коде:

- indexer `DbDataReader` возвращает значение колонки как `object`;
- `ExecuteScalar` возвращает `object?`: `null`, если результата нет, и `DBNull.Value` для SQL `NULL`;
- System.Text.Json при десериализации в `object` (в том числе значения `Dictionary<string, object>`) кладёт туда `JsonElement` — struct-обёртку над фрагментом JSON, а не число или строку.

```csharp
object qty = reader["Quantity"];   // колонка int: в коробке int, а не long
long a = (long)qty;                // ❌ InvalidCastException: unboxing только в точный тип
long b = (long)(int)qty;           // ✅ unboxing в int, затем widening в long
long c = Convert.ToInt64(qty);     // ✅ читает любое забоксенное число через IConvertible
```

`IConvertible` — интерфейс с методами `ToInt32`, `ToInt64` и т.д., его реализуют все встроенные числовые типы, `string`, `DateTime` и `DBNull`. `Convert.ToInt64(object)` вызывает `IConvertible.ToInt64` того типа, что лежит в коробке, поэтому точный тип знать не нужно.

Typed `reader.GetFieldValue<T>(i)` тоже есть, но допустимые `T` задаёт провайдер. SqlClient не конвертирует числа: `GetFieldValue<long>` на колонке `int` бросает `InvalidCastException`.

`Nullable<T>` распаковывается так: boxed `int` → `int?` работает, а `null` → `int?` даёт `null`. Но SQL `NULL` приходит из ADO.NET не как `null`, а как `DBNull.Value` — отдельный singleton-объект. Поэтому `(int?)reader["DiscountPercent"]` на `NULL` бросает `InvalidCastException`.

```csharp
int? discount = (int?)reader["DiscountPercent"];  // ❌ NULL из БД — это DBNull.Value
int col = reader.GetOrdinal("DiscountPercent");
int? safeDiscount = reader.IsDBNull(col) ? null : reader.GetFieldValue<int>(col); // ✅
```

`IsDBNull` проверяет колонку до typed чтения. `Convert` от `NULL` не спасает: `Convert.ToInt32(DBNull.Value)` тоже бросает `InvalidCastException`.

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

`NumberStyles` — флаги, которые говорят парсеру, какие символы допустимы: знак, пробелы, разделители, экспонента. У `int.Parse` по умолчанию `Integer`: только цифры, пробелы по краям и знак впереди. Поэтому `"1,000"` даёт `FormatException`.

Без `IFormatProvider` и `Parse`, и `TryParse` берут правила формата чисел текущей культуры (`NumberFormatInfo`). Машинные данные (CSV, JSON, query string, конфиги) разбирают и форматируют с `CultureInfo.InvariantCulture`, а культуру пользователя берут только для текста, который читает человек.

Полная перегрузка задаёт и стиль, и культуру явно:

```csharp
// ?minTotal=19.90 — машинный формат, культура сервера не должна влиять
if (!decimal.TryParse(request.Query["minTotal"], NumberStyles.Number,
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

Оператор выбирает компилятор по статическим типам. Он ищет операторы в типе выражения, его базовых классах и в целевом типе, но не в типе объекта внутри коробки. В `(Guid)(object)orderId` это `object` и `Guid`, и оператор `OrderId` не рассматривается. `object` → `Guid` — это unboxing, а в коробке лежит `OrderId`, поэтому `InvalidCastException`.

```csharp
object boxed = orderId;
Guid ok = orderId;       // ✅ компилятор вставил вызов implicit operator
Guid g = (Guid)boxed;    // ❌ InvalidCastException: оператор не вызывается, это unboxing
```

`as` и `is` пользовательские операторы тоже не вызывают.

Ограничения, которые спрашивают:

- нельзя объявить приведение в интерфейс или из интерфейса;
- в `object` и из `object`, между базовым классом и наследником — тоже нельзя: там уже есть встроенное приведение;
- одно приведение использует не больше одного пользовательского оператора.

## Pitfalls & Trade-offs

1. **Расширение слишком поздно.** Умножение идёт в `int`, переполняется, и только потом результат расширяется до `long`. Тип операции компилятор выбирает по операндам, а не по переменной слева. В `unchecked` старшие биты молча отбрасываются, исключения нет. Исправление — привести один операнд до операции.
   ```csharp
   int unitPriceCents = 2_000_000, quantity = 1_500;
   long bad = unitPriceCents * quantity;         // ❌ умножение в int: отрицательное число
   long good = (long)unitPriceCents * quantity;  // ✅ операция в long: 3 000 000 000
   ```
2. **Разбор по культуре сервера.** Фоновая задача `OrdersApi` импортирует цены из CSV поставщика, где они записаны с точкой: `"19.90"`. На машинах разработчиков с en-US импорт работает. После переезда на сервер с fr-FR `decimal.Parse(s)` бросает `FormatException`, а вариант с `TryParse` молча пропускает цены. Компромисс: текущая культура верна для того, что пользователь вводит и читает; платите тем, что машинный ввод меняет смысл от сервера к серверу.
   ```csharp
   // ❌ BAD: формат зависит от культуры сервера, "19.90" на fr-FR → FormatException
   var price = decimal.Parse(columns[2]);
   // ✅ GOOD: файл поставщика всегда в invariant-формате, культура сервера не важна
   price = decimal.Parse(columns[2], CultureInfo.InvariantCulture);
   ```
3. **`Dictionary<string, object>` из JSON.** Webhook платёжного провайдера десериализуют в словарь, и в значениях лежат `JsonElement`. Исправление: typed DTO или `JsonElement.GetInt32()`.
   ```csharp
   var payload = JsonSerializer.Deserialize<Dictionary<string, object>>(body)!;
   var bad = (int)payload["quantity"];                       // ❌ InvalidCastException: в коробке JsonElement
   var good = ((JsonElement)payload["quantity"]).GetInt32(); // ✅
   ```
4. **Implicit оператор у `Money`.** В `record struct Money(decimal Amount, string Currency)` объявили `implicit operator decimal(Money m) => m.Amount`. Теперь `decimal sum = usdTotal + eurFee;` компилируется: обе суммы молча становятся `decimal`, и доллары складываются с евро. Компромисс: меньше шума в вызывающем коде против тихих приведений там, где их не ждали. Сделайте оператор `explicit` или замените его методом `ToDecimal()`.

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
// ✅ GOOD: Convert читает любое забоксенное число через IConvertible
open = Convert.ToInt32(await cmd.ExecuteScalarAsync(ct));
```

`Convert.ToInt32(object)` вызывает `IConvertible` типа в коробке. Он бросает `OverflowException` при выходе за диапазон и `InvalidCastException`, если тип в коробке не реализует `IConvertible`.

Симптом: сразу после деплоя миграции endpoint отвечает HTTP 500, а тесты против SQL Server зелёные. Урок: значение из `object` распаковывают в тот тип, который выбрал провайдер, а не в тот, который вы ожидали.

## Questions

> [!qard]- Чем `(T)x` отличается от `as` и `is`?
> При неверном типе cast бросает `InvalidCastException`, `as` возвращает `null`, `is` возвращает `false`, а при успехе сразу объявляет переменную.
> Все три смотрят на runtime type объекта; `as` работает только с reference и nullable типами.
> Обычно пишут `if (x is Order order)`. Cast оставляют там, где неверный тип — баг и исключение нужно.

> [!qard]- Что вернёт `(int)` от `double`, который не влезает в `int`, и чем это отличается от `decimal`?
> В `unchecked` контексте спецификация говорит: неопределённое значение. В `checked` — `OverflowException`, и для NaN тоже.
> .NET 9+ на x86/x64 прижимает значение к `int.MinValue` / `int.MaxValue`, но раньше результат был другим, поэтому на конкретное число полагаться нельзя.
> `decimal` → `int` вне диапазона бросает `OverflowException` всегда, независимо от `checked`. Для денег это плюс: ошибка видна сразу.

> [!qard]- Почему `(long)reader["Quantity"]` бросает `InvalidCastException`, и как это исправить?
> Indexer возвращает `object`, в коробке лежит `int`. Unboxing сверяет точный тип, числа он не конвертирует, поэтому в `long` распаковать нельзя.
> Исправления: `(long)(int)value` или `Convert.ToInt64(value)` через `IConvertible`.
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

- [[Programming/CSharp/index|C#]] — тема C#: порядок чтения заметок.
- [[Variables and Built-in Types]] — числовые типы, `checked`, `Math.Round` и округление денег.
- [[Value vs Reference Types]] — boxing и unboxing как копия в куче.
- [[Pattern Matching]] — type patterns, `is not`, `switch` по типу.
- [[Generics]] — variance и `ArrayTypeMismatchException`.
- [[Enums]] — `Enum.Parse`, приведения enum ↔ int.
- [[Strings and StringBuilder]] — культуры и форматирование.
- [[Records]] — `record struct` для value objects вроде `OrderId`.
- [[Exceptions]] — когда исключение ловят, а когда устраняют причину.

## References

- dotnet/SqlClient — SqlDataReader.cs: https://github.com/dotnet/SqlClient/blob/main/src/Microsoft.Data.SqlClient/src/Microsoft/Data/SqlClient/SqlDataReader.cs
- Microsoft Learn — SqlDataReader.GetFieldValue: https://learn.microsoft.com/en-us/dotnet/api/microsoft.data.sqlclient.sqldatareader.getfieldvalue
- Microsoft Learn — Numeric conversions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/numeric-conversions
- C# language specification — Conversions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/conversions
- C# language specification — Types (floating-point types): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/types
- C# language specification — Expressions (binary numeric promotion): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Floating point-to-integer conversions are saturating (.NET 9): https://learn.microsoft.com/en-us/dotnet/core/compatibility/jit/9.0/fp-to-integer
- Microsoft Learn — checked and unchecked statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/checked-and-unchecked
- Microsoft Learn — Decimal explicit operators: https://learn.microsoft.com/en-us/dotnet/api/system.decimal.op\_explicit
- Microsoft Learn — Type-testing operators and cast expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/type-testing-and-cast
- Microsoft Learn — The history of C# (C# 7.0, pattern matching): https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Casting and type conversions: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/casting-and-type-conversions
- Microsoft Learn — Compiler error CS0030: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0030
- Microsoft Learn — Compiler error CS0077: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0077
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
- Microsoft Learn — CultureInfo.InvariantCulture: https://learn.microsoft.com/en-us/dotnet/api/system.globalization.cultureinfo.invariantculture
- Microsoft Learn — User-defined explicit and implicit conversion operators: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/user-defined-conversion-operators
- Microsoft Learn — COUNT (Transact-SQL): https://learn.microsoft.com/en-us/sql/t-sql/functions/count-transact-sql
- Microsoft Learn — SQL Server data type mappings: https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql-server-data-type-mappings
- PostgreSQL — Aggregate functions: https://www.postgresql.org/docs/current/functions-aggregate.html
- Npgsql — Basic type mapping: https://www.npgsql.org/doc/types/basic.html
