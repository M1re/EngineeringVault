---
publish: true
title: Strings and StringBuilder
created: 2026-12-06
modified: 2026-12-08T14:13:58.366Z
published: 2026-12-08T14:13:58.366Z
tags:
  - csharp
  - strings
  - globalization
  - performance
summary: Как строка лежит в памяти, когда помогает interning, какой StringComparison выбрать, что компилятор делает из $"..." и как собрать строку за одну аллокацию через string.Create.
status: done
order: 4
prereqs:
  - "[[CSharp Fundamentals]]"
---

> [!summary]
> Строка в .NET — это последовательность UTF-16 `char`, а не видимых символов, поэтому `Length` и обрезка по индексу врут на emoji.
> Сравнение строк бывает ordinal и культурным, и культурное меняет результат вместе с культурой сервера и версией ICU.
> Важно знать, во что компилятор превращает `$"..."`, когда `StringBuilder` действительно нужен и как собрать строку без лишних копий.

Основы (immutability, `+=` в цикле, `StringBuilder` против `+`, ordinal `==`, культура в `Parse`) — в хабе [[CSharp Fundamentals|C# Fundamentals]]. Здесь то, что спрашивают дальше.

## String in Memory and Interning

Две строки `"PAID"` пришли из БД: `==` даёт `true`, а `ReferenceEquals` даёт `false`. Почему, и что меняет `string.Intern`?

Строка хранит последовательность 16-битных значений `char`. .NET кодирует текст в UTF-16, и один `char` — это один code unit: 16-битная единица кодировки. `Length` возвращает число `char`, а не число символов на экране.

Символы вне BMP (Basic Multilingual Plane, `U+0000..U+FFFF`) лежат в диапазоне `U+10000..U+10FFFF`. Туда попадают и emoji. Такой символ занимает два `char`: high surrogate и сразу за ним low surrogate. Эта пара называется surrogate pair.

```csharp
Console.WriteLine("🐂".Length); // 2: один emoji, два char (surrogate pair)
```

Теперь interning. CLR держит intern pool: таблицу, где для каждого уникального значения хранится одна ссылка.

- `string.Intern(s)` ищет в pool равную строку. Нашёл — возвращает её. Не нашёл — добавляет ссылку на `s` и возвращает её.
- `string.IsInterned(s)` возвращает ссылку из pool или `null`.

Строки, собранные во время работы, — отдельные объекты, даже с одинаковым содержимым. После `Intern` обеих они становятся одной ссылкой.

```csharp
string status1 = reader1.GetString(0), status2 = reader2.GetString(0); // оба "PAID" из БД
Console.WriteLine(status1 == status2);                                  // True: содержимое
Console.WriteLine(ReferenceEquals(status1, status2));                   // False: два объекта
Console.WriteLine(ReferenceEquals(string.Intern(status1), string.Intern(status2))); // True: одна копия из pool
```

Даже литералы не обязаны попасть в pool: компилятор C# помечает сборку `NoStringInterning`, а `Intern` не гарантирует ссылку, равную литералу. Поэтому строки сравнивают через `==` или `Equals` со `StringComparison`, никогда через `ReferenceEquals`.

Когда interning окупается: миллионы строк заказов держат в памяти несколько статусов и кодов валют. Вместо миллиона копий `"PAID"` остаётся одна. Цена:

- память интернированных строк, скорее всего, не освободится до завершения CLR;
- строку всё равно нужно сначала создать, то есть аллокация уже случилась.

## StringComparison and Cultures

Какой `StringComparison` выбрать для SKU, для заголовка HTTP и для сортировки имён клиентов в UI?

`StringComparison` задаёт правила сравнения. Шесть значений в трёх группах:

- `Ordinal`, `OrdinalIgnoreCase` — сравнивают коды `char`, без языковых правил;
- `CurrentCulture`, `CurrentCultureIgnoreCase` — по правилам `CultureInfo.CurrentCulture`, культуры текущего потока;
- `InvariantCulture`, `InvariantCultureIgnoreCase` — по языковым правилам фиксированной invariant culture, одинаковой на любом сервере.

| Данные | Сравнение | Почему |
|---|---|---|
| SKU, внутренние ID с учётом регистра | `Ordinal` | идентификатор, байты должны совпасть точно |
| Заголовки HTTP, пути к файлам, переменные окружения | `OrdinalIgnoreCase` | идентификатор, регистр не важен |
| Имена клиентов, которые видит и сортирует пользователь | `CurrentCulture` | нужны языковые правила пользователя |
| Сохранённые данные с фиксированным порядком сортировки | `InvariantCulture` | редкий случай: порядок одинаков в любой культуре |

Документация называет ordinal безопасным выбором по умолчанию: он и предсказуем, и быстрее.

Ключ без учёта регистра задают comparer'ом, а не `ToUpper()` на каждом ключе. `StringComparer` реализует `IEqualityComparer<string>` и `IComparer<string>`, его принимают коллекции. `StringComparer.OrdinalIgnoreCase` сравнивает символы так, будто оба приведены к верхнему регистру по invariant culture.

```csharp
// ❌ BAD: новая строка на каждый lookup и правила текущей культуры: под tr-TR "indigo".ToUpper() даёт "İNDİGO" (U+0130)
decimal rate = _rates[currency.ToUpper()];
// ✅ GOOD: comparer сравнивает без учёта регистра, новой строки нет
_rates = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase) { ["USD"] = 1.0m };
rate = _rates["usd"]; // найдёт "USD"
```

Если строку всё-таки нужно нормализовать, документация советует `ToUpperInvariant`, а не `ToLowerInvariant`.

Почему один и тот же код даёт разный результат на разных машинах? Культурное сравнение делает библиотека глобализации. ICU (International Components for Unicode) — такая библиотека, NLS (National Language Support) — встроенный API Windows.

- До .NET 5: на Unix уже был ICU, на Windows — NLS.
- .NET 5 и новее на Windows 10 May 2019 Update и новее используют ICU. Если ICU не загрузился, .NET откатывается на NLS.
- .NET 7 и новее грузит ICU на Windows client 10 1703+ и Windows Server 2019+.

ICU и NLS реализуют разную логику. Результат культурного сравнения может меняться между версиями .NET и ОС. А `IndexOf(string)` без `StringComparison` как раз культурный; `IndexOf(char)` и `Contains` — ordinal.

Invariant globalization mode (`InvariantGlobalization` в проекте или `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1`) запускает приложение без культурных данных. ICU не загружается, используются встроенные данные invariant culture.

Вызовы без явного `StringComparison` находят анализаторы. По умолчанию они выключены; документация включает их как ошибки сборки двумя свойствами проекта: `<AnalysisMode>All</AnalysisMode>` и `<WarningsAsErrors>$(WarningsAsErrors);CA1307;CA1309;CA1310</WarningsAsErrors>`:

- CA1307 — любой вызов перегрузки без параметра `StringComparison`;
- CA1309 — неязыковое сравнение, где не указан `Ordinal` или `OrdinalIgnoreCase`;
- CA1310 — только методы, которые по умолчанию культурные (меньше шума, чем CA1307).

## StringBuilder Capacity and Append

Когда `StringBuilder` не быстрее обычной конкатенации, и что ему стоит задать заранее?

`Length` — сколько `char` в builder сейчас. `Capacity` — сколько `char` помещается в уже выделенную память, по умолчанию 16.

В исходниках runtime `StringBuilder` — связный список chunk'ов (блоков `char[]`). Когда `Append` не помещается в текущий chunk:

1. builder выделяет новый chunk длиной примерно с текущий `Length`, но не больше 8000 `char`;
2. старый chunk становится предыдущим звеном списка, его символы не копируются;
3. новые символы пишутся в новый chunk.

Документация упрощает это до «`Capacity` удваивается»: так и есть, пока chunk меньше 8000 `char`. Дальше `Capacity` растёт на 8000 за раз. CSV на 10 000 заказов с такого старта выделяет десятки chunk'ов, а `ToString()` копирует их все в одну строку.

Если размер примерно известен, задайте его в конструкторе: `new StringBuilder(capacity)`. Превысите оценку — builder просто выделит ещё память. Финальный `ToString()` всё равно создаёт строку один раз.

```csharp
var sb = new StringBuilder(capacity: orders.Count * 48); // 48 — оценка длины строки CSV
foreach (var o in orders)
    sb.Append($"{o.Id};{o.Sku};{o.Quantity}\n"); // .NET 6+: идёт через AppendInterpolatedStringHandler
```

Что ещё полезно знать про `Append`:

- есть перегрузки для чисел. `Append(decimal)` форматирует значение по текущей культуре, для своего формата есть `AppendFormat`.

Когда `StringBuilder` проигрывает:

- фиксированное число кусков в одном выражении: обычный `+` или `$"..."`, компилятор может объединить конкатенации в одну операцию;
- коллекция с разделителем: `string.Join`;
- точная длина известна заранее: `string.Create` (ниже).

## Interpolated String Handlers

Что компилятор делает из `$"Order {order.Id}: {order.Total}"`, и в какой культуре напечатается сумма?

Interpolated string handlers появились в C# 10, и runtime .NET 6 использует их ради производительности. Handler — это тип, который компилятор заполняет по кускам: текст отдельно, значения отдельно. Строку типа `string` обрабатывает `DefaultInterpolatedStringHandler`, это `ref struct`.

Что генерирует компилятор, по порядку:

1. создаёт handler и передаёт `literalLength` (общая длина текста) и `formattedCount` (число подстановок);
2. для каждого куска текста вызывает `AppendLiteral`;
3. для каждой подстановки вызывает generic `AppendFormatted<T>`, в порядке исходника;
4. `ToStringAndClear()` отдаёт собранную строку и очищает handler.

Выигрыш против `string.Format`: тот принимает `object`, и `decimal` пришлось бы упаковать (boxing — копия value type в куче), а `AppendFormatted<T>` получает значение как `T`. В исходниках runtime handler арендует буфер из `ArrayPool<char>.Shared` и возвращает его в `ToStringAndClear()`.

```csharp
// string line = $"Order {order.Id}: {order.Total}"; компилятор генерирует примерно это:
var handler = new DefaultInterpolatedStringHandler(literalLength: 8, formattedCount: 2); // "Order " (6) + ": " (2)
handler.AppendLiteral("Order ");
handler.AppendFormatted(order.Id);
handler.AppendLiteral(": ");
handler.AppendFormatted(order.Total); // AppendFormatted<decimal>
string line = handler.ToStringAndClear();
```

Культура. По умолчанию интерполированная строка форматирует значения по `CultureInfo.CurrentCulture`. Под nl-NL десятичный разделитель — запятая. Запрос к платёжному провайдеру уйдёт с `19,90` вместо `19.90`.

```csharp
var body = $"amount={order.Total}";                                  // ❌ nl-NL: "amount=19,90"
body = string.Create(CultureInfo.InvariantCulture, $"amount={order.Total}"); // ✅ всегда "amount=19.90"
```

`string.Create(IFormatProvider, ...)` есть с .NET 6. В .NET 5 и более ранних версиях — `FormattableString.Invariant($"...")`.

Кто ещё принимает handler:

- `StringBuilder.Append` (см. выше);
- `Debug.Assert(condition, $"...")` (.NET 6+) вычисляет подстановки, только если сообщение нужно, то есть когда условие ложно;
- свой handler библиотека объявляет атрибутом `[InterpolatedStringHandler]`;
- `ILogger.LogInformation` handler не принимает, см. Pitfall 1.

## string.Create and Span Formatting

Как собрать маскированный номер карты `************4242` за одну аллокацию, без `StringBuilder` и `Substring`?

`string.Create(length, state, action)` создаёт строку заданной длины и сразу заполняет её через callback (.NET Core 2.1+). Callback получает память новой строки как `Span<char>` и пишет прямо в неё. Промежуточного буфера нет.

```csharp
string masked = string.Create(card.Length, card, static (span, c) => // строка нужной длины выделена один раз
{
    span.Fill('*');                                // пишем прямо в память новой строки
    c.AsSpan(c.Length - 4).CopyTo(span[^4..]);     // последние 4 цифры поверх звёздочек
});
```

Правила:

1. Длина известна до записи: строка не растёт.
2. Callback заполняет каждый элемент. Начальное содержимое span не определено, и незаполненные места дадут случайные символы.
3. Данные передают через `state`, а lambda помечают `static`. `static` lambda не может захватить локальные переменные или `this`, поэтому closure-объект не создаётся.

Соседние span API (подробнее в [[Spans|Span and Memory]]):

- `ISpanFormattable.TryFormat` (.NET 6+) пишет число в `Span<char>`, его реализуют `int` и `decimal`;
- `string.Create(provider, initialBuffer, $"...")` принимает буфер как временное место для форматирования, например `stackalloc`;
- сравнение span'ов тоже принимает `StringComparison`: `span.Equals("PAID", StringComparison.OrdinalIgnoreCase)`.

Компромисс: на горячем пути вы убираете лишние аллокации, но код становится сложнее. Сначала измерьте через BenchmarkDotNet с `[MemoryDiagnoser]`.

## Pitfalls & Trade-offs

1. **Интерполяция в вызове логгера.** `LogInformation` принимает `string? message` — шаблон сообщения — и `params object?[] args`. Перегрузки с handler нет. Значит, `$"..."` собран в готовую строку ещё до вызова, всю работу делает вызывающий код. Вторая потеря: structured logging хранит каждый placeholder как отдельное поле, по которому ищут в системе логов. Интерполяция теряет связь между именем placeholder и значением. Анализатор CA2254 предупреждает об этом, по умолчанию как suggestion.
   ```csharp
   _logger.LogInformation($"Order {orderId} paid");       // ❌ строка собрана до вызова, поля OrderId в логе нет
   _logger.LogInformation("Order {OrderId} paid", orderId); // ✅ шаблон + аргумент: OrderId — отдельное поле
   ```
   Для горячих путей есть source generator `[LoggerMessage]`: он генерирует реализацию `partial` метода и убирает boxing и временные аллокации, насколько возможно. Подробнее в [[Logging]].

2. **`string.Intern` на пользовательском вводе.** Номера заказов или email клиентов интернируют «ради экономии памяти». Каждое уникальное значение остаётся в pool, и эта память, скорее всего, не освободится до завершения CLR. Память растёт с трафиком. Компромисс: выигрываете одну копию повторяющихся значений; платите памятью, которая не возвращается, и поиском в pool на каждый вызов. Исправление: интернировать только маленький закрытый набор (статусы, коды валют) или дедуплицировать через `Dictionary<string, string>`, который живёт только на время импорта. См. [[Memory Leaks]].

3. **Обрезка по `Length`.** Колонка `CustomerName` в БД — 50 символов, код режет `name[..50]`. Если на границе стоит emoji, срез разрежет surrogate pair, и в строке останется одинокий surrogate: некорректный UTF-16. При кодировании в байты `Encoding` по умолчанию подставит replacement character, и в БД ляжет мусор вместо половины emoji.
   ```csharp
   var stored = name.Length > 50 ? name[..50] : name; // ❌ может разрезать surrogate pair
   ```
   Исправление: если `char.IsHighSurrogate(name[49])`, резать по 49. Или считать text elements (то, что пользователь видит как один символ) через `StringInfo`.

## In Production

`OrdersApi` импортирует выгрузку поставщика с полями фиксированной ширины. Пустое место в поле поставщик заполняет символом `\0`. Парсер обрезает каждое поле по первому `\0`.

1. Сервис работает на .NET Core 3.1 на Windows Server. Культурный поиск идёт через NLS, и `IndexOf("\0")` находит `\0`: в документированном примере `"Hel\0lo".IndexOf("\0")` возвращает `3`. Импорт годами работает.
2. Сервис обновляют до .NET 8 на Windows Server 2019+. .NET 7 и новее грузит там ICU, и культурный поиск теперь идёт через ICU.
3. `IndexOf(string)` без `StringComparison` — культурный. В том же документированном примере под ICU он возвращает `0` вместо `3`.
4. `end = 0`, и каждое поле становится `""`. SKU и суммы пустые, строки не проходят валидацию. Симптом: импорт молча загружает 0 заказов, исключения нет, файл поставщика не менялся.

```csharp
// ❌ BAD: культурный поиск; под ICU, как в примере "Hel\0lo" из документации, результат 0 вместо 3
int end = field.IndexOf("\0");
if (end >= 0) field = field[..end]; // end = 0 → field = ""
// ✅ GOOD: перегрузка с char — ordinal, находит '\0' на всех версиях .NET
end = field.IndexOf('\0'); // или field.IndexOf("\0", StringComparison.Ordinal)
```

Исправление — ordinal поиск: перегрузка с `char` или `StringComparison.Ordinal`. Остальные такие вызовы в коде находят CA1307 и CA1309.

Переключатель `System.Globalization.UseNls` возвращает Windows-приложение на NLS. Это откат поведения, а не исправление: код по-прежнему зависит от того, какая библиотека глобализации загружена.

## Questions

> [!qard]- Что такое string interning, гарантирован ли он для литералов, и когда вызывать `string.Intern` самому?
> CLR держит intern pool: одна ссылка на каждое уникальное значение. `Intern` возвращает ссылку из pool и добавляет строку, если её там нет; `IsInterned` возвращает ссылку или `null`.
> Для литералов interning не гарантирован: компилятор C# помечает сборку `NoStringInterning`. Поэтому строки сравнивают через `==` или `Equals`, никогда через `ReferenceEquals`.
> Вызывать самому стоит для маленького набора значений, которые повторяются миллионы раз. Цена: память pool, скорее всего, не освободится до завершения CLR, а строку всё равно сначала создают.

> [!qard]- Какой `StringComparison` вы выберете для SKU, заголовков HTTP и сортировки имён клиентов, и почему не `ToLower()`?
> SKU — `Ordinal`, заголовки HTTP — `OrdinalIgnoreCase`, имена клиентов в UI — `CurrentCulture`. Ordinal сравнивает коды `char`, культурное — по языковым правилам.
> `ToLower()` создаёт новую строку и берёт текущую культуру: под tr-TR `i` и `I` ведут себя иначе. Для словаря — `StringComparer.OrdinalIgnoreCase`.
> Культурное сравнение правильно для текста людей, но его результат меняется между NLS и ICU, версиями .NET и ОС.

> [!qard]- Что компилятор делает с `$"..."` начиная с C# 10, и в какой культуре форматируется число?
> Строку типа `string` обрабатывает `DefaultInterpolatedStringHandler`: конструктор с `literalLength` и `formattedCount`, затем `AppendLiteral` и generic `AppendFormatted<T>` в порядке исходника, в конце `ToStringAndClear()`.
> Числа форматируются по `CultureInfo.CurrentCulture`. Для машинных данных — `string.Create(CultureInfo.InvariantCulture, $"...")` (.NET 6+) или `FormattableString.Invariant`.
> Handler принимают и другие API: `StringBuilder.Append` и `Debug.Assert`, который строит сообщение только при ложном условии.

> [!qard]- Почему в `_logger.LogInformation` не передают `$"..."`?
> `LogInformation` принимает строку-шаблон и `params object?[]`, перегрузки с handler нет. Интерполированная строка собрана ещё до вызова.
> Главная потеря — структура: шаблон `"Order {OrderId} paid"` даёт отдельное поле `OrderId` для поиска, а интерполяция теряет связь имени и значения. Об этом предупреждает CA2254.
> Правильно: шаблон с аргументами, а на горячих путях — source generator `[LoggerMessage]`.

> [!qard]- Когда `string.Create` лучше `StringBuilder`, и когда `StringBuilder` хуже обычного `+`?
> `string.Create` — когда точная длина известна заранее: одна аллокация, callback пишет прямо в память строки и обязан заполнить каждый элемент.
> `StringBuilder` — когда длина неизвестна и кусков много. Задайте `capacity`, иначе он стартует с 16 символов и по мере роста добавляет chunk'и, которые `ToString()` потом склеивает.
> Для фиксированного числа кусков в одном выражении — `+` или `$"..."`, для коллекции с разделителем — `string.Join`. Цена `string.Create` — более сложный код, поэтому сначала измеряют.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — hub: immutability, `+=` в цикле, ordinal `==`, культура в `Parse`.
- [[Spans|Span and Memory]] — `Span<T>`, парсинг без аллокаций, BenchmarkDotNet.
- [[Equality and Hashing]] — `IEqualityComparer<T>` и как словарь использует comparer.
- [[Memory Leaks]] — память, которую GC не может вернуть.
- [[Logging]] — structured logging и `[LoggerMessage]`.
- [[Text Encoding]] — UTF-8 и UTF-16, `Encoding`, BOM.
- [[Variables and Built-in Types]] — строковые литералы, raw и UTF-8 literals.

## References

- dotnet/runtime — StringBuilder.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Text/StringBuilder.cs
- dotnet/runtime — DefaultInterpolatedStringHandler.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/DefaultInterpolatedStringHandler.cs
- Microsoft Learn — Character encoding in .NET: https://learn.microsoft.com/en-us/dotnet/standard/base-types/character-encoding-introduction
- Microsoft Learn — String.Intern: https://learn.microsoft.com/en-us/dotnet/api/system.string.intern
- Microsoft Learn — StringInfo.LengthInTextElements: https://learn.microsoft.com/en-us/dotnet/api/system.globalization.stringinfo.lengthintextelements
- Microsoft Learn — Best practices for comparing strings: https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-strings
- Microsoft Learn — String.ToUpper: https://learn.microsoft.com/en-us/dotnet/api/system.string.toupper
- Microsoft Learn — StringComparer: https://learn.microsoft.com/en-us/dotnet/api/system.stringcomparer
- Microsoft Learn — StringComparer.OrdinalIgnoreCase: https://learn.microsoft.com/en-us/dotnet/api/system.stringcomparer.ordinalignorecase
- Microsoft Learn — Dictionary\<TKey,TValue> constructors: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2.-ctor
- Microsoft Learn — .NET globalization and ICU: https://learn.microsoft.com/en-us/dotnet/core/extensions/globalization-icu
- Microsoft Learn — Breaking change: globalization APIs use ICU on Windows: https://learn.microsoft.com/en-us/dotnet/core/compatibility/globalization/5.0/icu-globalization-api
- Microsoft Learn — Runtime configuration options for globalization: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/globalization
- Microsoft Learn — CA1307: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1307
- Microsoft Learn — CA1309: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1309
- Microsoft Learn — StringBuilder: https://learn.microsoft.com/en-us/dotnet/api/system.text.stringbuilder
- Microsoft Learn — StringBuilder constructors: https://learn.microsoft.com/en-us/dotnet/api/system.text.stringbuilder.-ctor
- Microsoft Learn — StringBuilder.Append: https://learn.microsoft.com/en-us/dotnet/api/system.text.stringbuilder.append
- Microsoft Learn — StringBuilder.AppendInterpolatedStringHandler: https://learn.microsoft.com/en-us/dotnet/api/system.text.stringbuilder.appendinterpolatedstringhandler
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — String interpolation: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/tokens/interpolated
- Microsoft Learn — Interpolated string handler tutorial: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/performance/interpolated-string-handler
- Microsoft Learn — DefaultInterpolatedStringHandler: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.defaultinterpolatedstringhandler
- Microsoft Learn — FormattableString.Invariant: https://learn.microsoft.com/en-us/dotnet/api/system.formattablestring.invariant
- Microsoft Learn — Debug.Assert: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.debug.assert
- Microsoft Learn — String.Create: https://learn.microsoft.com/en-us/dotnet/api/system.string.create
- Microsoft Learn — Lambda expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions
- Microsoft Learn — MemoryExtensions.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.memoryextensions.equals
- Microsoft Learn — ISpanFormattable: https://learn.microsoft.com/en-us/dotnet/api/system.ispanformattable
- Microsoft Learn — LoggerExtensions.LogInformation: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.logging.loggerextensions.loginformation
- Microsoft Learn — CA2254: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2254
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/source-generation
