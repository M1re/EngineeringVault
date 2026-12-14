---
publish: true
title: Strings and StringBuilder
created: 2026-12-06
modified: 2026-12-14T16:30:47.541Z
published: 2026-12-14T16:30:47.541Z
tags:
  - csharp
  - strings
  - globalization
  - performance
summary: Почему `string` immutable и чем плох `+=` в цикле, когда нужен StringBuilder, как работает interning, какой StringComparison выбрать, что компилятор делает из $"..." и как собрать строку за одну аллокацию через string.Create.
status: done
order: 3
prereqs:
  - "[[Value vs Reference Types]]"
---

> [!summary]
> `string` — immutable: каждая «изменяющая» операция создаёт новую строку, поэтому `+=` в цикле копирует всё накопленное, а `StringBuilder` собирает строку один раз.
> Строка в .NET — это последовательность UTF-16 `char`, а не видимых символов, поэтому `Length` и обрезка по индексу врут на emoji.
> Сравнение и форматирование по умолчанию часто культурные: результат меняется вместе с культурой сервера и версией ICU, в том числе внутри `$"..."`.

## String Immutability and Concatenation

Почему сборка CSV-отчёта через `+=` в цикле на 10 000 заказов тормозит, а `StringBuilder` нет?

`string` — immutable reference type: символы созданной строки изменить нельзя. `Replace`, `ToUpper` и `+` возвращают новую строку, а исходная остаётся прежней. Поэтому строку безопасно делить между методами и потоками.

Что делает `+=` в цикле:

1. выделяет новую строку длиной во всю накопленную строку плюс кусок;
2. копирует в неё старое содержимое и новый кусок;
3. старая строка становится мусором для GC.

Каждый `+=` создаёт новую строку и копирует в неё всё накопленное. `StringBuilder` — изменяемый буфер: куски дописываются в него, а строка создаётся один раз, в `ToString()`.

```csharp
// ❌ BAD: каждая итерация копирует весь накопленный отчёт
var csv = "";
foreach (var o in orders) csv += $"{o.Id},{o.CustomerId}\n";
// ✅ GOOD: куски дописываются в буфер, строка собирается один раз
var sb = new StringBuilder();
foreach (var o in orders) sb.Append(o.Id).Append(',').Append(o.CustomerId).Append('\n');
var report = sb.ToString();
```

`StringBuilder` нужен, когда кусков много или их число неизвестно заранее. В остальных случаях:

- фиксированное число кусков — `+` или `$"..."`: в цепочке `a + b + c` содержимое копируется один раз, а литералы и константы компилятор склеивает при компиляции;
- коллекция с разделителем — `string.Join`;
- точная длина известна заранее — `string.Create` (ниже).

## StringBuilder Capacity and Append

Что `StringBuilder` стоит задать заранее, и что происходит, когда буфер кончился?

`Length` — сколько `char` в builder сейчас. `Capacity` — сколько `char` помещается в уже выделенную память, по умолчанию 16.

Внутри `StringBuilder` — связный список chunk'ов, блоков `char[]`. Когда текущий chunk заполнен, builder добавляет новый и не копирует уже записанные символы; в исходниках runtime chunk'и, которые builder добавляет сам, не больше 8000 `char`, но это деталь реализации, а не контракт. `ToString()` один раз копирует все chunk'и в одну строку.

Если размер примерно известен, задайте его в конструкторе: `new StringBuilder(capacity)`. Без неё builder выделяет цепочку растущих chunk'ов, начиная с 16 `char`; с ней — один буфер нужного размера. Превысите оценку — builder просто выделит ещё память.

```csharp
var sb = new StringBuilder(capacity: orders.Count * 48); // 48 — оценка длины строки CSV
foreach (var o in orders)
    sb.Append($"{o.Id},{o.Sku},{o.Quantity}\n"); // .NET 6+: идёт через AppendInterpolatedStringHandler
```

## UTF-16 and Surrogate Pairs

Почему `"🐂".Length` равен 2, и чем это опасно при обрезке?

Строка хранит последовательность 16-битных значений `char`. .NET кодирует текст в UTF-16, и один `char` — это один code unit: 16-битная единица кодировки. `Length` возвращает число `char`, а не число символов на экране.

Символы вне BMP (Basic Multilingual Plane, `U+0000..U+FFFF`) лежат в диапазоне `U+10000..U+10FFFF`. Туда попадают и emoji. Такой символ занимает два `char`: high surrogate и сразу за ним low surrogate. Эта пара называется surrogate pair.

```csharp
Console.WriteLine("🐂".Length); // 2: один emoji, два char (surrogate pair)
```

## String Interning

Две строки `"PAID"` пришли из БД: `==` даёт `true`, а `ReferenceEquals` даёт `false`. Почему, и что меняет `string.Intern`?

CLR держит intern pool: таблицу, где для каждого уникального значения хранится одна ссылка.

- `string.Intern(s)` ищет в pool равную строку. Нашёл — возвращает её. Не нашёл — добавляет ссылку на `s` и возвращает её.
- `string.IsInterned(s)` возвращает ссылку из pool или `null`.

Строки, собранные во время работы, — отдельные объекты, даже с одинаковым содержимым. `Intern` для двух равных строк возвращает одну и ту же ссылку.

```csharp
string status1 = reader1.GetString(0), status2 = reader2.GetString(0); // оба "PAID" из БД
Console.WriteLine(status1 == status2);                                  // True: содержимое
Console.WriteLine(ReferenceEquals(status1, status2));                   // False: два объекта
Console.WriteLine(ReferenceEquals(string.Intern(status1), string.Intern(status2))); // True: одна копия из pool
```

Даже литералы не обязаны попасть в pool: компилятор C# по умолчанию помечает сборку `NoStringInterning`, а `Intern` не гарантирует ссылку, равную литералу. `==` у строк сравнивает содержимое, а не ссылки, поэтому на результат `==` это не влияет. Сравнивайте строки через `==` или `Equals` со `StringComparison`, а не через `ReferenceEquals`.

Interning окупается, когда миллионы заказов в памяти держат несколько статусов и кодов валют: вместо миллиона копий `"PAID"` остаётся одна. Цена: память pool, скорее всего, не освободится до завершения CLR, а строку всё равно сначала создают, то есть аллокация уже случилась.

## StringComparison and Cultures

Какой `StringComparison` выбрать для SKU, для заголовка HTTP и для сортировки имён клиентов в UI?

`==` и `string.Equals(a, b)` сравнивают ordinal: посимвольно, с учётом регистра. А `ToUpper()`, `StartsWith(string)` и `CompareTo` по умолчанию берут правила текущей культуры, и в турецкой культуре дают другой результат, чем в en-US.

```csharp
if (sku.ToLower() == "abc-1") { }                                        // ❌ лишняя строка, зависит от культуры
if (string.Equals(sku, "ABC-1", StringComparison.OrdinalIgnoreCase)) { } // ✅
```

`StringComparison` задаёт правила сравнения. Шесть значений в трёх группах:

- `Ordinal`, `OrdinalIgnoreCase` — сравнивают коды `char`, без языковых правил;
- `CurrentCulture`, `CurrentCultureIgnoreCase` — по правилам `CultureInfo.CurrentCulture`, культуры текущего потока;
- `InvariantCulture`, `InvariantCultureIgnoreCase` — по языковым правилам фиксированной invariant culture, одинаковой на любом сервере.

| Данные | Сравнение | Почему |
|---|---|---|
| SKU, внутренние ID с учётом регистра | `Ordinal` | идентификатор, коды `char` должны совпасть точно |
| Заголовки HTTP, пути к файлам, переменные окружения | `OrdinalIgnoreCase` | идентификатор, регистр не важен |
| Имена клиентов, которые видит и сортирует пользователь | `CurrentCulture` | нужны языковые правила пользователя |
| Сохранённые данные с фиксированным порядком сортировки | `InvariantCulture` | редкий случай: порядок одинаков в любой культуре |

Документация называет ordinal безопасным выбором по умолчанию: он и предсказуем, и быстрее.

Ключ без учёта регистра задают comparer'ом, а не `ToUpper()` на каждом ключе. `StringComparer` реализует `IEqualityComparer<string>` и `IComparer<string>`, его принимают коллекции. `StringComparer.OrdinalIgnoreCase` сравнивает символы так, будто оба приведены к верхнему регистру по invariant culture.

```csharp
// ❌ BAD: новая строка на каждый lookup и правила текущей культуры: под tr-TR "inr".ToUpper() даёт "İNR" (U+0130) → KeyNotFoundException
decimal rate = _rates[currency.ToUpper()];
// ✅ GOOD: comparer сравнивает без учёта регистра, новой строки нет
_rates = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase) { ["USD"] = 1.0m };
rate = _rates["usd"]; // найдёт "USD"
```

Если строку всё-таки нужно нормализовать, документация советует `ToUpperInvariant`, а не `ToLowerInvariant`.

Почему один и тот же код даёт разный результат на разных машинах? Культурное сравнение делает библиотека глобализации: ICU (International Components for Unicode) или NLS (National Language Support, встроенный API Windows). До .NET 5 Windows использовал NLS, а .NET 5+ на Windows грузит ICU и откатывается на NLS, если ICU недоступен. ICU и NLS реализуют разную логику, поэтому результат культурного сравнения может меняться между версиями .NET и ОС.

`IndexOf(string)` без `StringComparison` как раз культурный, а `IndexOf(char)` и `Contains` — ordinal.

## Interpolated String Handlers

Что компилятор делает из `$"Order {order.Id}: {order.Total}"`, и в какой культуре напечатается сумма?

Interpolated string handlers появились в C# 10, и runtime .NET 6 использует их ради производительности. Handler — это тип, который компилятор заполняет по кускам: текст отдельно, значения отдельно. Строку типа `string` обрабатывает `DefaultInterpolatedStringHandler`, это `ref struct`.

Что генерирует компилятор, по порядку:

1. создаёт handler и передаёт `literalLength` (общая длина текста) и `formattedCount` (число подстановок);
2. идёт по строке слева направо: кусок текста → `AppendLiteral`, подстановка → generic `AppendFormatted<T>`;
3. `ToStringAndClear()` отдаёт собранную строку и очищает handler.

Выигрыш против `string.Format`: тот принимает `object`, и `decimal` пришлось бы забоксить (boxing — копия value type в куче), а `AppendFormatted<T>` получает значение как `T`. Буфер handler в исходниках runtime арендует из `ArrayPool<char>.Shared`.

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

Перегрузки с handler есть у `StringBuilder.Append` и `Debug.Assert` (.NET 6+). `Debug.Assert` вычисляет подстановки, только если условие ложно. Свой handler объявляют атрибутом `[InterpolatedStringHandler]`, а `ILogger.LogInformation` handler не принимает (Pitfall 1).

## string.Create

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

Форматирование чисел прямо в `Span<char>` и сравнение span'ов со `StringComparison` — в [[Spans|Span and Memory]].

Компромисс: на горячем пути вы убираете лишние аллокации, но код становится сложнее. Сначала измерьте через BenchmarkDotNet с `[MemoryDiagnoser]`, см. [[Benchmarking]].

## Pitfalls & Trade-offs

1. **Интерполяция в вызове логгера.** `LogInformation` принимает `string? message` — шаблон сообщения — и `params object?[] args`. Перегрузки с handler нет. Значит, `$"..."` собран в готовую строку ещё до вызова, строка форматируется и выделяется, даже если уровень Information выключен и сообщение никуда не попадёт. Вторая потеря: structured logging хранит каждый placeholder как отдельное поле, по которому ищут в системе логов. Интерполяция теряет связь между именем placeholder и значением. Анализатор CA2254 предупреждает об этом, по умолчанию как suggestion.
   ```csharp
   _logger.LogInformation($"Order {orderId} paid");       // ❌ строка собрана до вызова, поля OrderId в логе нет
   _logger.LogInformation("Order {OrderId} paid", orderId); // ✅ шаблон + аргумент: OrderId — отдельное поле
   ```
   Для горячих путей есть source generator `[LoggerMessage]`: см. [[Logging]] и [[Source Generators]].

2. **`string.Intern` на пользовательском вводе.** Номера заказов или email клиентов интернируют «ради экономии памяти». Каждое уникальное значение остаётся в pool, и память процесса растёт вместе с трафиком. Компромисс: выигрываете одну копию повторяющихся значений; платите памятью, которая не возвращается, и поиском в pool на каждый вызов. Исправление: интернировать только маленький закрытый набор (статусы, коды валют) или дедуплицировать через `Dictionary<string, string>`, который живёт только на время импорта. См. [[Memory Leaks]].

3. **Обрезка по `Length`.** Колонка `CustomerName` в БД — 50 символов, код режет `name[..50]`. Если на границе стоит emoji, `name[..50]` разрежет surrogate pair, и в строке останется одинокий surrogate: некорректный UTF-16. При кодировании в байты `Encoding` по умолчанию подставит replacement character, и в БД ляжет мусор вместо половины emoji.
   ```csharp
   var stored = name.Length > 50 ? name[..50] : name; // ❌ может разрезать surrogate pair
   ```
   Исправление: если `char.IsHighSurrogate(name[49])`, резать по 49. Или считать text elements (то, что пользователь видит как один символ) через `StringInfo`.

## In Production

`OrdersApi` импортирует выгрузку поставщика с полями фиксированной ширины. Пустое место в поле поставщик заполняет символом `\0`. Парсер обрезает каждое поле по первому `\0`.

1. Сервис работает на .NET Core 3.1 на Windows Server. Культурный поиск идёт через NLS, и `IndexOf("\0")` находит `\0`: в документированном примере `"Hel\0lo".IndexOf("\0")` возвращает `3`. Импорт годами работает.
2. Сервис обновляют до .NET 8 на Windows Server 2019+. .NET 7 и новее грузит там ICU, и культурный поиск теперь идёт через ICU.
3. `IndexOf(string)` без `StringComparison` — культурный. ICU считает `\0` символом с нулевым весом, и в том же документированном примере возвращает `0` вместо `3`.
4. `end = 0`, и каждое поле становится `""`. SKU и суммы пустые, строки не проходят валидацию. Симптом: импорт молча загружает 0 заказов, исключения нет, файл поставщика не менялся.

```csharp
// ❌ BAD: культурный поиск; под ICU, как в примере "Hel\0lo" из документации, результат 0 вместо 3
int end = field.IndexOf("\0");
if (end >= 0) field = field[..end]; // end = 0 → field = ""
// ✅ GOOD: перегрузка с char — ordinal, находит '\0' на всех версиях .NET
end = field.IndexOf('\0'); // или field.IndexOf("\0", StringComparison.Ordinal)
```

Исправление — ordinal поиск: перегрузка с `char` или `StringComparison.Ordinal`. Остальные вызовы, где сравнение не указано или не ordinal, находят анализаторы CA1307 и CA1309.

Переключатель `System.Globalization.UseNls` или переменная окружения `DOTNET_SYSTEM_GLOBALIZATION_USENLS=true` возвращает Windows-приложение на NLS; в .NET 9+ переменная окружения важнее значения из проекта. Это откат поведения, а не исправление: код по-прежнему зависит от того, какая библиотека глобализации загружена.

## Questions

> [!qard]- Почему `string` immutable, и когда нужен `StringBuilder`?
> Строку нельзя изменить: `+`, `Replace`, `ToUpper` возвращают новую. Поэтому её безопасно делить между методами и потоками.
> Цена: каждый `+=` в цикле создаёт новую строку и копирует в неё всё накопленное. `StringBuilder` дописывает в буфер и собирает строку один раз.
> Фиксированное число кусков в одном выражении — обычный `+` или `$"..."`; коллекция с разделителем — `string.Join`.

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

> [!qard]- Когда `string.Create` лучше `StringBuilder`?
> `string.Create` — когда точная длина известна заранее: одна аллокация, callback пишет прямо в память строки и обязан заполнить каждый элемент.
> `StringBuilder` — когда длина неизвестна и кусков много. Задайте `capacity`, иначе он стартует с 16 символов и по мере роста добавляет chunk'и, которые `ToString()` потом склеивает.
> Цена `string.Create` — более сложный код, поэтому сначала измеряют.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком.
- [[Value vs Reference Types]] — почему immutable reference type ведёт себя как значение.
- [[Spans|Span and Memory]] — `Span<T>`, форматирование в `Span<char>`, сравнение span'ов.
- [[Globalization and ICU]] — NLS и ICU, invariant globalization mode, `UseNls`.
- [[Text Encoding]] — UTF-8 и UTF-16, `Encoding`, BOM.
- [[Equality and Hashing]] — `IEqualityComparer<T>` и как словарь использует comparer.
- [[Memory Leaks]] — память, которую GC не может вернуть.
- [[Logging]] — structured logging и `[LoggerMessage]`.
- [[Source Generators]] — как `[LoggerMessage]` генерирует код логирования.
- [[Type Conversions]] — `Parse` и `TryParse` с культурой.
- [[Variables and Built-in Types]] — строковые литералы, raw и UTF-8 literals.
- [[Benchmarking]] — BenchmarkDotNet и `[MemoryDiagnoser]`.

## References

- Microsoft Learn — Strings (C# fundamentals): https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/strings/
- Microsoft Learn — Concatenate strings: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/strings/common-tasks/concatenate
- Microsoft Learn — Using the StringBuilder class: https://learn.microsoft.com/en-us/dotnet/standard/base-types/stringbuilder
- Microsoft Learn — String concatenation (Performance Insights): https://learn.microsoft.com/en-us/visualstudio/profiling/perf-insights-string-concatenation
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
- Microsoft Learn — LoggerExtensions.LogInformation: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.logging.loggerextensions.loginformation
- Microsoft Learn — CA2254: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2254
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/source-generation
