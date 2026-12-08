---
publish: true
title: Enums
created: 2026-12-06
modified: 2026-12-08T14:13:58.366Z
published: 2026-12-08T14:13:58.366Z
tags:
  - csharp
  - enums
  - serialization
  - ef-core
summary: Что на самом деле хранится в enum, почему его номера — контракт, где TryParse, JSON и EF Core пропускают неопределённые значения, как устроены [Flags] и как хранить enum в JSON и базе данных.
status: done
order: 7
prereqs:
  - "[[CSharp Fundamentals]]"
---

> [!summary]
> Основы (именованные константы поверх `int`, `0` по умолчанию, `(OrderStatus)42` без ошибки, `Enum.IsDefined`, `[Flags]` и `ToString()`) — в hub [[CSharp Fundamentals|C# Fundamentals]].
> Эта заметка идёт глубже: что меняет базовый тип, почему номер члена — контракт, где разбор и валидация пропускают неопределённые значения, как устроены флаги и как enum живёт в JSON и в базе данных.
> Ошибки с enum редко падают с исключением: старые данные молча читаются как другой член.

## Underlying Type and Numbering

Что на самом деле хранится в поле `OrderStatus`, и когда стоит объявлять `enum OrderStatus : byte`?

В поле лежит только целое число базового типа (underlying type). Имена членов нужны компилятору и `ToString()`. Переменная enum может хранить любое значение базового типа, а не только объявленные.

Без `: type` базовый тип — `int`. Разрешены восемь целых типов: `byte`, `sbyte`, `short`, `ushort`, `int`, `uint`, `long`, `ulong`. `char` запрещён.

Design guidelines советуют оставлять `int`. Исключения: флагов больше 32, interop требует другой размер, или экземпляров очень много — большие массивы, часто создаваемый тип, массовая сериализация. Одно поле `: byte` в классе обычно ничего не экономит: managed объекты выравниваются по `DWORD` (4 байта), и выигрыш появляется, только если рядом лежат несколько маленьких полей.

Без явных значений первый член равен `0`, каждый следующий — предыдущий плюс один, в порядке объявления. Два члена могут иметь одно значение (alias). Тогда `ToString()` вернёт одно из имён, и какое именно, документация не обещает.

Неявно в enum превращается только ноль. Подходит любая целая константа со значением 0: литерал `0`, `0L`, `const int`, равный нулю. Любое другое число требует явного cast.

```csharp
const int NoStatus = 0;
OrderStatus a = 0;         // ✅ компилируется
OrderStatus b = NoStatus;  // ✅ константа, равная нулю
OrderStatus c = 1;         // ❌ не компилируется: нужен (OrderStatus)1
```

Правило существует из-за значения по умолчанию: у любого struct это все нулевые биты, то есть `(OrderStatus)0`, даже если члена с нулём нет. Зачем поэтому объявлять член `0` — в hub.

Члены enum — константы базового типа. Значение `const` компилятор берёт в момент компиляции, и чужая сборка увидит новое значение только после пересборки. Правила совместимости .NET ставят изменение значения члена enum в одно правило с изменением публичной константы. Вывод из этих правил: номер члена вписывается в код потребителя так же, как `const` (см. [[Const vs Readonly]]). Библиотека перенумеровала enum — непересобранный потребитель продолжает слать старые числа.

Поэтому контракт — число, а не имя. Если enum покидает процесс, то есть сохраняется или отправляется туда, откуда его потом прочитают (БД, JSON, очередь, другая сборка), пишите значения явно и добавляйте члены только в конец. Переименование или удаление члена и смена базового типа — тоже breaking changes по правилам совместимости.

```csharp
public enum OrderStatus
{
    // значения записаны явно: новый член добавляют только в конец
    Unknown = 0, Pending = 1, Paid = 2, Shipped = 3, Cancelled = 4,
}
```

## Parsing and Validation

Почему `Enum.TryParse<OrderStatus>("42", out var status)` возвращает `true`?

`Enum.Parse` и `Enum.TryParse` принимают три формы входа: имя члена, строку с числом и список имён или чисел через запятую. Список объединяется побитовым OR и разбирается без всякой проверки `[Flags]`. `TryParse` ведёт себя как `Parse`, только вместо исключения возвращает `false`.

Неизвестное имя даёт `false`. А строка с числом проходит, даже если члена с таким значением нет: `"42"` превращается в `(OrderStatus)42`.

Регистр по умолчанию важен: `"paid"` не найдёт `Paid`. Для этого есть перегрузка с `ignoreCase`.

Валидация поэтому идёт в два шага: `TryParse`, затем `Enum.IsDefined`. Generic-перегрузка `Enum.IsDefined<TEnum>(TEnum)` есть с .NET 5.

```csharp
// GET /orders?status=42
// ❌ BAD: "42" → true, status = (OrderStatus)42 уходит в запрос к БД
bool parsed = Enum.TryParse(query, out OrderStatus status);
// ✅ GOOD: одно значение без запятой; IsDefined отсекает число без члена
bool valid = !query.Contains(',')
    && Enum.TryParse(query, out OrderStatus filter)
    && Enum.IsDefined(filter);
```

Запятая опасна и без `[Flags]`: `"Pending,Paid"` даёт `1 | 2 = 3`, то есть `Shipped`, и `IsDefined` отвечает `true`.

`IsDefined` проверяет одно объявленное значение. Комбинация флагов, которая сама не объявлена членом, даёт `false`. Объявленная комбинация, например `All`, даёт `true`. Для флагов нужна маска (см. Pitfall 1).

Последняя линия защиты — `switch`. Switch expression, который перечисляет все именованные члены, всё равно получает warning CS8524: необработанными остаются неименованные значения вроде `(OrderStatus)42`.

```csharp
string Label(OrderStatus status) => status switch
{
    OrderStatus.Unknown => "Status unknown",
    OrderStatus.Pending => "Awaiting payment",
    OrderStatus.Paid => "Paid",
    OrderStatus.Shipped => "Shipped",
    OrderStatus.Cancelled => "Cancelled",
    _ => throw new ArgumentOutOfRangeException(nameof(status)), // без этой строки — warning CS8524
};
```

## Flags

Как хранить набор разрешённых способов оплаты мерчанта в одном поле, и что на самом деле делает атрибут `[Flags]`?

Каждый флаг — один бит, поэтому значения — степени двойки. Запись `1 << n` (единица, сдвинутая на n бит) сразу показывает номер бита. Частые комбинации можно объявить членами.

```csharp
[Flags]
public enum PaymentMethods
{
    None = 0,                            // ни одного способа
    Card = 1 << 0,                       // 1
    Wallet = 1 << 1,                     // 2
    BankTransfer = 1 << 2,               // 4
    All = Card | Wallet | BankTransfer,  // 7
}
```

```csharp
PaymentMethods methods = PaymentMethods.Card;
methods |= PaymentMethods.Wallet;                        // добавить: Card, Wallet (3)
methods &= ~PaymentMethods.Card;                         // убрать: ~ инвертирует биты, остаётся Wallet (2)
bool acceptsCard = (methods & PaymentMethods.Card) != 0; // проверить: false
```

`methods.HasFlag(flag)` проверяет `(methods & flag) == flag`: установлены все биты `flag`. Для одного бита это то же, что `!= 0`. Для `All` — нет: `HasFlag(All)` даёт `true` только когда включены все три способа.

Отсюда ловушка: `HasFlag(None)` всегда `true`. Побитовое AND с нулём всегда даёт ноль, и ноль равен `flag`. Поэтому ноль у флагов — не флаг. Guidelines: избегайте нулевого значения, если только оно не означает «все флаги сброшены», и называйте его `None`.

В `int` помещается 32 флага; если флагов больше, guidelines советуют больший базовый тип. У `long` 64 бита, значит до 64 флагов.

Что меняет сам атрибут `[Flags]`. Документированный эффект — форматирование. Без атрибута `ToString()` необъявленной комбинации печатает число `"3"`, с атрибутом — `"Card, Wallet"`. От этого зависит и строковый JSON-конвертер (см. Enums in JSON). Значение с битом, которого нет ни в одном члене, печатается целиком числом даже с `[Flags]`.

Что от атрибута не зависит: побитовые операторы, разбор списка через запятую и формула `HasFlag`. Но добавить `[Flags]` к уже опубликованному enum — breaking change по правилам совместимости .NET: вывод `ToString()` у потребителей меняется.

До .NET Core 2.1 `HasFlag` аллоцировал память на каждом вызове: 48 байт в benchmark из блога .NET. С 2.1 это JIT intrinsic: JIT генерирует тот же код, что и ручная проверка через `&`, и аллокаций 0.

## Enums in JSON

Почему API отдаёт `"status": 2`, и что сломается у мобильного клиента после переименования члена enum?

System.Text.Json по умолчанию пишет enum числом. На входе встроенный конвертер приводит JSON-число к enum без проверки `IsDefined`: `"status": 42` даёт `(OrderStatus)42` без ошибки.

`JsonStringEnumConverter` пишет и читает имена. Глобально его регистрируют через `ConfigureHttpJsonOptions` в minimal APIs или `AddControllers().AddJsonOptions(...)` для контроллеров:

```csharp
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
// без конвертера: {"status":2}
// с конвертером:  {"status":"Paid"}
```

Для одного типа — атрибут `[JsonConverter(typeof(JsonStringEnumConverter<OrderStatus>))]` на enum. Generic-форма есть с .NET 8, и только её поддерживает Native AOT. `new JsonStringEnumConverter(JsonNamingPolicy.CamelCase)` пишет `"paid"` вместо `"Paid"`.

Как ведёт себя конвертер на входе:

- имена читаются без учёта регистра;
- неизвестная строка → `JsonException`;
- число по-прежнему принимается: `allowIntegerValues` по умолчанию `true`. `"status": 42` всё так же даёт `(OrderStatus)42`;
- значение `[Flags]` пишется как `"Card, Wallet"`, через запятую и пробел.

Что получит клиент на `JsonException`, зависит от стека. Minimal APIs при ошибках binding, «например malformed JSON или ошибки преобразования типов», вне Development сразу пишут 400. В Development они бросают `BadHttpRequestException`.

В контроллерах `SystemTextJsonInputFormatter` кладёт ошибку десериализации в `ModelState`, а `[ApiController]` на невалидный `ModelState` сам отвечает 400 с `ValidationProblemDetails`.

> [!warning] Unverified
> Документация прямо не говорит, что неизвестная строка enum считается ошибкой binding в minimal APIs. Проверьте ответ тестом на своём стеке.

Число или строка в контракте:

| | Число | Строка |
|---|---|---|
| Читаемость | `2` ничего не говорит | `"Paid"` понятен без кода |
| Переименование члена | ничего не ломает | ломает: старое имя не читается |
| Перенумерация, вставка в середину | ломает молча | ничего не ломает |
| Новый член | ломает клиента, который отвергает незнакомые значения | то же |

Своё имя на проводе для одного члена задаёт `[JsonStringEnumMemberName("on-hold")]` (.NET 9+) — так можно переименовать член в C#, не меняя имя на проводе.

## Enums in the Database

Как EF Core хранит `OrderStatus` в таблице `Orders`, и почему от порядка членов enum зависят старые строки?

Тип колонки выбирает провайдер по .NET типу свойства. Провайдер Npgsql по умолчанию маппит enum в integer. Документация EF Core общий дефолт не называет: смотрите тип колонки в сгенерированной миграции.

Явно числовое хранение задаёт `HasConversion<int>()`, строковое — `HasConversion<string>()`:

```csharp
modelBuilder.Entity<Order>().Property(o => o.Status)
    .HasConversion<string>(); // в колонке 'Paid', а не 2
```

Как EF читает значения обратно:

- числовой конвертер делает простой cast без `IsDefined`. Число без члена становится неопределённым значением enum, без ошибки;
- строковый конвертер сначала пробует `Enum.TryParse` с учётом регистра, затем без учёта. Пустая строка даёт `default`. Любая другая незнакомая строка → `InvalidOperationException`.

Как выбрать:

1. Число — для больших таблиц и enum, который только растёт в конец. Контракт — номера.
2. Строка — где таблицу читают люди или её делят несколько сервисов. Контракт — имена.

Набор `[Flags]` хранят одним числом: `Card | Wallet` лежит в колонке как `3`. Строковый конвертер записал бы `v.ToString()`, то есть `"Card, Wallet"`.

## Pitfalls & Trade-offs

1. **`Enum.IsDefined` на значении `[Flags]`.** Мерчант сохраняет `Card | Wallet`. Валидатор вызывает `IsDefined`, получает `false`, и корректный запрос отклоняется с 400. При этом `All` проходит, потому что объявлен членом. Исправление — маска.
   ```csharp
   bool bad = Enum.IsDefined(methods);               // ❌ Card | Wallet → false
   bool good = (methods & ~PaymentMethods.All) == 0; // ✅ любой набор известных флагов
   ```
2. **JSON принимает неопределённые числа.** Клиент шлёт `"status": 42`. System.Text.Json приводит число к enum и без конвертера, и с `JsonStringEnumConverter`, который по умолчанию разрешает числа. `(OrderStatus)42` сохраняется в БД. Исправление: `IsDefined` в валидации или `new JsonStringEnumConverter(allowIntegerValues: false)`. Компромисс: запрет чисел защищает контракт, но ломает клиентов, которые уже шлют числа.
3. **Переименование члена при строковом хранении.** `Cancelled` → `Canceled` компилируется везде. Старые строки в БД дают `InvalidOperationException`, старый JSON с `"Cancelled"` — `JsonException`. Смена только регистра (`cancelled`) ещё читается: оба конвертера ищут имя без учёта регистра. Компромисс строкового хранения: вы получаете читаемость и свободу менять порядок, а платите тем, что имена заморожены как контракт. Оставьте старое имя или мигрируйте данные.
4. **`0` как настоящее значение.** `PaymentMethods.Card = 0`: «нет способов» и «только карта» — одно число, а `HasFlag(Card)` возвращает `true` для любого значения. То же с `OrderStatus.Pending = 0`: заказ, которому забыли выставить статус, выглядит ожидающим оплаты, потому что `default` — это `(OrderStatus)0`. Исправление: `0` — это `None` или `Unknown`.

## In Production

`OrdersApi` хранит `OrderStatus` в таблице `Orders` числом. Enum объявлен давно, без явных значений: `Unknown, Pending, Paid, Shipped, Cancelled` = 0, 1, 2, 3, 4. Разработчик добавляет `OnHold` сразу после `Paid`, «где ему место по смыслу».

```csharp
// ❌ BAD: значения не записаны, OnHold вставлен в середину
public enum OrderStatus { Unknown, Pending, Paid, OnHold, Shipped, Cancelled }
```

1. Компилятор перенумеровывает всё после точки вставки: `OnHold` = 3, `Shipped` = 4 (было 3), `Cancelled` = 5 (было 4). `Unknown`, `Pending`, `Paid` остаются 0, 1, 2.
2. Старые строки хранят старые числа. `0`, `1`, `2` читаются как раньше. `3` (был `Shipped`) теперь читается как `OnHold`. `4` (был `Cancelled`) — как `Shipped`. Числа `5` в старых строках нет.
3. Исключения нет: каждое число 0–4 — объявленный член, и ни `IsDefined`, ни чтение из БД ничего не замечают.
4. Ночная задача рассылает «ваш заказ приостановлен» по уже отправленным заказам. Отменённые заказы попадают в отчёт отгрузки.

```csharp
// ✅ GOOD: значения явные, новый член — в конце
public enum OrderStatus
{
    Unknown = 0, Pending = 1, Paid = 2, Shipped = 3, Cancelled = 4,
    OnHold = 5, // добавлен последним: старые номера не сдвигаются
}
```

Симптом: сразу после деплоя старые заказы «меняют» статус, а тесты на свежей базе зелёные. Урок: сохранённое число — контракт; пишите значения явно и добавляйте члены только в конец или храните строку (её цена — в Pitfall 3).

## Questions

> [!qard]- Что хранится в переменной enum, какие бывают базовые типы и зачем их менять?
> Только целое число базового типа; имена существуют для компилятора и `ToString()`. Переменная может хранить любое значение этого типа, не только объявленное.
> Базовый тип — один из восьми целых (`byte` … `ulong`), по умолчанию `int`, `char` нельзя.
> Меньший тип оправдан в больших массивах и при массовой сериализации или interop; больший — при флагах сверх 32. Одно поле `: byte` в классе почти ничего не экономит из-за выравнивания. Смена базового типа у опубликованного enum — breaking change.

> [!qard]- Почему `Enum.TryParse` может вернуть `true` для значения, которого нет в enum, и как правильно валидировать вход?
> `TryParse` принимает строку с числом и возвращает enum с этим числом, даже если члена нет: `"42"` → `(OrderStatus)42`. `false` бывает только для неизвестного имени.
> Правильно: `TryParse`, затем `Enum.IsDefined`. Для `[Flags]` `IsDefined` не подходит — нужна маска `(value & ~All) == 0`.
> В `switch` по enum добавляют ветку `_ => throw`: без неё даже полный список членов даёт warning CS8524.

> [!qard]- Как устроен `[Flags]` enum, и что на самом деле делает атрибут `[Flags]`?
> Каждый член — степень двойки, то есть отдельный бит; `|` добавляет, `&= ~` убирает, `&` проверяет. Ноль — только `None`: `HasFlag(None)` всегда `true`.
> Документированный эффект атрибута — форматирование: `ToString()` и строковый JSON пишут `"Card, Wallet"` вместо `3`. Операторы, разбор списка и `HasFlag` работают и без него.
> Добавить `[Flags]` к опубликованному enum — breaking change: меняется вывод у потребителей.

> [!qard]- Как System.Text.Json сериализует enum, и чем рискованны число и строка в контракте API?
> По умолчанию числом. `JsonStringEnumConverter` пишет имена, но по умолчанию всё равно принимает числа, и `42` проходит без `IsDefined`; запрет — `allowIntegerValues: false`.
> Число ломается при перенумерации, молча. Строка ломается при переименовании, с `JsonException`.
> Новый член ломает клиентов, которые отвергают незнакомые значения, в любом формате. Для Native AOT нужна generic-форма `JsonStringEnumConverter<TEnum>`.

> [!qard]- Как хранить enum в базе данных: числом или строкой, и что ломается при изменении enum?
> Число компактно, но вставка члена в середину перенумерует enum, и старые строки молча читаются как другой статус. Числовой конвертер EF делает простой cast без проверки.
> Строка (`HasConversion<string>()`) читаема и не зависит от порядка членов, но переименование члена даёт `InvalidOperationException` на старых строках.
> В обоих случаях сохранённые значения — контракт: явные номера и добавление только в конец, или замороженные имена.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — hub: enum поверх `int`, `0` по умолчанию, `Enum.IsDefined`, `[Flags]` и `ToString()`.
- [[Const vs Readonly]] — почему значения констант вписываются в код потребителя.
- [[Type Conversions]] — приведения enum ↔ `int`, unboxing.
- [[Pattern Matching]] — switch expressions и exhaustiveness.
- [[Generics]] — constraint `where T : struct, Enum`.
- [[Value vs Reference Types]] — enum как value type.

## References

- C# language specification — Enums: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/enums
- C# language specification — Conversions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/conversions
- C# language specification — Classes (constants): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
- Microsoft Learn — Enumeration types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/enum
- Microsoft Learn — const keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/const
- Microsoft Learn — System.Enum: https://learn.microsoft.com/en-us/dotnet/api/system.enum
- Microsoft Learn — Enum.ToString: https://learn.microsoft.com/en-us/dotnet/api/system.enum.tostring
- Microsoft Learn — Enum.TryParse: https://learn.microsoft.com/en-us/dotnet/api/system.enum.tryparse
- Microsoft Learn — Enum.IsDefined: https://learn.microsoft.com/en-us/dotnet/api/system.enum.isdefined
- Microsoft Learn — Enum.HasFlag: https://learn.microsoft.com/en-us/dotnet/api/system.enum.hasflag
- Microsoft Learn — FlagsAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.flagsattribute
- Microsoft Learn — Enum design guidelines: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/enum
- Microsoft Learn — Library change rules: https://learn.microsoft.com/en-us/dotnet/core/compatibility/library-change-rules
- Microsoft Learn — JsonOptions.AllowInputFormatterExceptionMessages: https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.mvc.jsonoptions.allowinputformatterexceptionmessages
- Microsoft Learn — Pattern-matching warnings (CS8509, CS8524): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/pattern-matching-warnings
- dotnet/runtime — Enum.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Enum.cs
- .NET Blog — Performance improvements in .NET Core 2.1: https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-core-2-1
- Microsoft Learn — Customize properties with System.Text.Json (enums): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/customize-properties
- Microsoft Learn — JsonStringEnumConverter: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonstringenumconverter
- Microsoft Learn — JsonStringEnumConverter<TEnum>: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonstringenumconverter-1
- dotnet/runtime — JsonStringEnumConverter.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/JsonStringEnumConverter.cs
- dotnet/runtime — EnumConverter.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Value/EnumConverter.cs
- dotnet/runtime — EnumConverterFactory.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Value/EnumConverterFactory.cs
- Microsoft Learn — Handle errors in minimal APIs: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/handle-errors
- Microsoft Learn — Create web APIs with ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/web-api/
- Microsoft Learn — Minimal API responses (ConfigureHttpJsonOptions): https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/responses
- Microsoft Learn — Format response data in ASP.NET Core Web API: https://learn.microsoft.com/en-us/aspnet/core/web-api/advanced/formatting
- Microsoft Learn — EF Core value conversions: https://learn.microsoft.com/en-us/ef/core/modeling/value-conversions
- Microsoft Learn — EF Core entity properties: https://learn.microsoft.com/en-us/ef/core/modeling/entity-properties
- Microsoft Learn — EnumToNumberConverter: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.storage.valueconversion.enumtonumberconverter-2
- dotnet/efcore — StringEnumConverter.cs: https://github.com/dotnet/efcore/blob/main/src/EFCore/Storage/ValueConversion/Internal/StringEnumConverter.cs
- Npgsql EF Core — Enum type mapping: https://www.npgsql.org/efcore/mapping/enum.html
