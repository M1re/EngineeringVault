---
publish: true
title: Enums
created: 2026-12-06
modified: 2026-12-13T14:49:53.827Z
published: 2026-12-13T14:49:53.827Z
tags:
  - csharp
  - enums
  - serialization
  - ef-core
summary: "Enum — именованные константы поверх целого числа: что лежит в поле, почему `0` и номера членов — контракт, где TryParse, JSON и EF Core пропускают неопределённые значения, как устроены [Flags] и как хранить enum в JSON и базе."
status: done
order: 6
prereqs:
  - "[[Variables and Built-in Types]]"
---

> [!summary]
> Enum — именованные константы поверх целого типа (по умолчанию `int`). В поле лежит только число: `default` — это `0`, а `(OrderStatus)42` проходит без ошибки.
> Опасность в том, что номер или имя члена становится контрактом, как только enum покидает процесс: БД, JSON, другая сборка.
> Ошибки с enum редко падают с исключением: старые данные молча читаются как другой член.

## Underlying Type and Default Value

Что на самом деле хранится в поле `OrderStatus`, и когда стоит объявлять `enum OrderStatus : byte`?

`enum` — именованные константы поверх целого типа, по умолчанию `int`. В поле лежит только целое число базового типа (underlying type). Имена членов нужны компилятору и `ToString()`. Переменная enum может хранить любое значение базового типа, а не только объявленные.

Разрешены восемь целых типов: `byte`, `sbyte`, `short`, `ushort`, `int`, `uint`, `long`, `ulong`. `char` запрещён.

Design guidelines советуют оставлять `int`. Меньший тип оправдан, когда экземпляров очень много: большие массивы, часто создаваемый тип, массовая сериализация. Другой размер нужен и для interop. Больший тип — когда флагов больше 32; у `long` 64 бита, значит до 64 флагов.

Без явных значений первый член равен `0`, каждый следующий — предыдущий плюс один, в порядке объявления. Два члена могут иметь одно значение (alias). Тогда `ToString()` вернёт одно из имён, и какое именно, документация не обещает.

Неявно в enum превращается только ноль: литерал `0` и `const`, равный нулю. Любое другое число требует явного cast.

```csharp
const int NoStatus = 0;
OrderStatus a = 0;         // ✅ компилируется
OrderStatus b = NoStatus;  // ✅ константа, равная нулю
OrderStatus c = 1;         // ❌ не компилируется: нужен (OrderStatus)1
```

Правило существует из-за значения по умолчанию: у любого struct это все нулевые биты. `default(OrderStatus)` — это `(OrderStatus)0`, даже если члена с нулём нет. Значит, и поле, которому ничего не присвоили, содержит `(OrderStatus)0` (см. [[Value vs Reference Types]]). Поэтому документация советует почти всегда объявлять член со значением `0`. Guidelines предлагают назвать его вроде `None`; в этой заметке это `Unknown`.

Член enum — константа: компилятор вписывает его число прямо в код потребителя, как `const` (см. [[Const vs Readonly]]). Библиотека перенумеровала enum — непересобранный потребитель продолжает слать старые числа. Поэтому правила совместимости .NET запрещают менять значение члена так же, как значение публичной константы.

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

Любое число базового типа приводится к enum явным cast без ошибки: `(OrderStatus)dto.Status` или число из БД спокойно дают `(OrderStatus)42`. Разбор строки ведёт себя так же.

`Enum.Parse` и `Enum.TryParse` принимают три формы входа: имя члена, строку с числом и список имён или чисел через запятую. Список объединяется побитовым OR и разбирается без всякой проверки `[Flags]`. `TryParse` ведёт себя как `Parse`, только вместо исключения возвращает `false`.

Неизвестное имя даёт `false`. А строка с числом проходит, даже если члена с таким значением нет: `"42"` превращается в `(OrderStatus)42`.

Регистр по умолчанию важен: `"paid"` не найдёт `Paid`. Для этого есть перегрузка с `ignoreCase`.

Запятая опасна и без `[Flags]`: `"Pending,Paid"` даёт `1 | 2 = 3`, то есть `Shipped`, и `IsDefined` отвечает `true`. Поэтому валидация — три проверки: нет запятой, `TryParse`, `Enum.IsDefined`. Generic-перегрузка `Enum.IsDefined<TEnum>(TEnum)` есть с .NET 5.

```csharp
// GET /orders?status=42
// ❌ BAD: "42" → true, status = (OrderStatus)42 уходит в запрос к БД
bool parsed = Enum.TryParse(query, out OrderStatus status);
// ✅ GOOD: одно значение без запятой; IsDefined отсекает число без члена
bool valid = query is not null && !query.Contains(',') // число вроде "2" проходит, если член с ним есть
    && Enum.TryParse(query, out OrderStatus filter)
    && Enum.IsDefined(filter);
```

`IsDefined` проверяет одно объявленное значение. Комбинация флагов, которая сама не объявлена членом, даёт `false`. Объявленная комбинация, например `All`, даёт `true`. Для флагов нужна маска (см. Pitfall 1).

Последняя линия защиты — `switch`. Switch expression, который перечисляет все именованные члены, всё равно получает warning CS8524: необработанными остаются неименованные значения вроде `(OrderStatus)42` (см. [[Pattern Matching]]).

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

Что меняет сам атрибут `[Flags]`. Документированный эффект — форматирование. Без атрибута `ToString()` необъявленной комбинации печатает число `"3"`, с атрибутом — `"Card, Wallet"`. От этого зависит и строковый JSON-конвертер (см. Enums in JSON). Значение с битом, которого нет ни в одном члене, печатается целиком числом даже с `[Flags]`.

Что от атрибута не зависит: побитовые операторы, разбор списка через запятую и формула `HasFlag`. Добавить `[Flags]` к уже опубликованному enum — breaking change по правилам совместимости .NET; причина — у потребителей меняется вывод `ToString()`.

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

Что клиент получит на `JsonException` (обычно 400), решает стек — см. [[Model Binding]].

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
2. **Неопределённые числа извне.** `(OrderStatus)dto.Status`, число из БД и JSON `"status": 42` (даже с `JsonStringEnumConverter`) принимают `42`. Заказ сохраняется с `(OrderStatus)42` и зависает без статуса: ни один обработчик его не узнаёт. Исправление: `Enum.IsDefined` на границе системы или `new JsonStringEnumConverter(allowIntegerValues: false)`. Компромисс: запрет чисел защищает контракт, но ломает клиентов, которые уже шлют числа.
3. **Переименование члена при строковом хранении.** `Cancelled` → `Canceled` компилируется везде. Старые строки в БД дают `InvalidOperationException`, старый JSON с `"Cancelled"` — `JsonException`. Смена только регистра (`cancelled`) ещё читается: оба конвертера ищут имя без учёта регистра. Компромисс строкового хранения: вы получаете читаемость и свободу менять порядок, а платите тем, что имена заморожены как контракт. Оставьте старое имя или мигрируйте данные.
4. **`0` как настоящее значение.** `PaymentMethods.Card = 0`: «нет способов» и «только карта» — одно число, а `HasFlag(Card)` возвращает `true` для любого значения. То же с `OrderStatus.Pending = 0`: заказ, которому забыли выставить статус, выглядит ожидающим оплаты. Исправление: `0` — это `None` или `Unknown`.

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
> Базовый тип — один из восьми целых (`byte` … `ulong`), по умолчанию `int`, `char` нельзя. `default` — это `0` даже без такого члена, поэтому член `0` объявляют сами: `Unknown` или `None`.
> Меньший тип оправдан в больших массивах и при массовой сериализации или interop; больший — при флагах сверх 32. Смена базового типа у опубликованного enum — breaking change.

> [!qard]- Почему `Enum.TryParse` может вернуть `true` для значения, которого нет в enum, и как правильно валидировать вход?
> `TryParse` принимает строку с числом и возвращает enum с этим числом, даже если члена нет: `"42"` → `(OrderStatus)42`. `false` бывает только для неизвестного имени.
> Правильно: проверить, что запятой нет, затем `TryParse` и `Enum.IsDefined`. Для `[Flags]` `IsDefined` не подходит — нужна маска `(value & ~All) == 0`.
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

- [[Programming/CSharp/index|C#]] — тема.
- [[Variables and Built-in Types]] — целые типы, на которых стоит enum.
- [[Const vs Readonly]] — почему значения констант вписываются в код потребителя.
- [[Type Conversions]] — приведения enum ↔ `int`, unboxing.
- [[Pattern Matching]] — switch expressions и exhaustiveness.
- [[Generics]] — constraint `where T : struct, Enum`.
- [[Value vs Reference Types]] — enum как value type, значение по умолчанию.
- [[Model Binding]] — как ошибка десериализации enum превращается в 400.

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
- Microsoft Learn — Pattern-matching warnings (CS8509, CS8524): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/pattern-matching-warnings
- dotnet/runtime — Enum.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Enum.cs
- Microsoft Learn — Customize properties with System.Text.Json (enums): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/customize-properties
- Microsoft Learn — JsonStringEnumConverter: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonstringenumconverter
- Microsoft Learn — JsonStringEnumConverter<TEnum>: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonstringenumconverter-1
- dotnet/runtime — JsonStringEnumConverter.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/JsonStringEnumConverter.cs
- dotnet/runtime — EnumConverter.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Value/EnumConverter.cs
- dotnet/runtime — EnumConverterFactory.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Converters/Value/EnumConverterFactory.cs
- Microsoft Learn — Minimal API responses (ConfigureHttpJsonOptions): https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/responses
- Microsoft Learn — Format response data in ASP.NET Core Web API: https://learn.microsoft.com/en-us/aspnet/core/web-api/advanced/formatting
- Microsoft Learn — EF Core value conversions: https://learn.microsoft.com/en-us/ef/core/modeling/value-conversions
- Microsoft Learn — EF Core entity properties: https://learn.microsoft.com/en-us/ef/core/modeling/entity-properties
- Microsoft Learn — EnumToNumberConverter: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.storage.valueconversion.enumtonumberconverter-2
- dotnet/efcore — StringEnumConverter.cs: https://github.com/dotnet/efcore/blob/main/src/EFCore/Storage/ValueConversion/Internal/StringEnumConverter.cs
- Npgsql EF Core — Enum type mapping: https://www.npgsql.org/efcore/mapping/enum.html
