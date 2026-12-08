---
publish: true
title: Classes and Structs
created: 2026-07-09
modified: 2026-12-08T14:13:58.367Z
published: 2026-12-08T14:13:58.367Z
tags:
  - csharp
  - oop
  - value-types
  - api-design
summary: "Как объявлять типы в C#: sealed и static class, вложенные и partial типы, конструкторы struct после C# 10 и 11, readonly struct и readonly члены, record struct и ref struct."
status: done
order: 8
prereqs:
  - "[[CSharp Type System]]"
  - "[[Value vs Reference Types]]"
---

> [!summary]
> Основы (class против struct, конструкторы класса, primary constructors, `static class`) — в hub [[CSharp Type System|C# Type System]]. Семантика копирования, boxing, выбор между struct и class и защитные копии — в [[Value vs Reference Types]]. Эта заметка — про объявление типов: модификаторы класса, вложенные и `partial` типы, конструкторы struct после C# 10/11, `readonly` члены, `record struct` и `ref struct`.
> Неправильно объявленный тип компилируется и ломается молча: `default` обходит конструктор, а вызов не-readonly члена идёт на копии.

## Class Modifiers: sealed and static

Code review: новый `public class OrderPricing`, от которого никто не наследует, и `public class OrderDates`, в котором только static методы. Что вы попросите поменять?

`OrderPricing` — пометить `sealed`: модификатор запрещает другим классам наследовать от этого класса. «`sealed` по умолчанию в прикладном коде» — совет этой заметки, а не FDG. Логика простая: снять `sealed` позже ничего не ломает, потому что наследников нет, а поставить его на класс, от которого уже наследуют, — сломать их код. Подробно, с моками и devirtualization, — в [[Inheritance and Polymorphism]].

`OrderDates` — объявить `static class`, и правила будет держать компилятор:

- экземпляр создать нельзя, все члены только static; instance конструктор — ошибка CS0710, static конструктор разрешён;
- наследовать от static class нельзя, сам он наследует только `object` и не реализует интерфейсы;
- его нельзя использовать как тип члена или как generic type argument.

Писать на нём `sealed` или `abstract` нельзя, но он ведёт себя так, как будто он и `sealed`, и `abstract` одновременно.

```csharp
var math = new PricingMath(); // ❌ не компилируется: экземпляр static class не создать
public static class PricingMath
{
    public static decimal RoundToCents(decimal amount) => Math.Round(amount, 2, MidpointRounding.ToEven);
}
```

Static class — контейнер для методов, которые работают только со своими параметрами и не трогают поля; пример из BCL — `System.Math`. FDG (2008) советуют использовать static классы редко и не превращать их в свалку разных методов.

Отсюда выбор между static class и сервисом в DI. `PricingMath.RoundToCents` — чистая функция без зависимостей, ей место в static class. Метод, который читает время, конфиг, сеть или хранит состояние, — сервис за интерфейсом, иначе его не подменить в тесте (Pitfall 3).

Extension methods живут только в static class — правила контейнера в [[Extension Methods]]. Static конструктор и порядок инициализации — в [[Static Members and Type Initialization]], `abstract` класс — в [[Interfaces vs Abstract Classes]].

## Nested and Partial Types

Почему `JsonSerializerContext` и `[GeneratedRegex]` требуют слово `partial`, и зачем вообще объявлять класс внутри класса?

Вложенный (nested) тип — член внешнего типа. Его доступ по умолчанию `private`, каким бы ни был внешний тип; таблица доступа — в [[Properties and Access Modifiers]]. Главное: вложенный тип видит `private` и `protected` члены внешнего типа. Ради этого и вкладывают: `Order.Builder` пишет строки прямо в закрытый список `Order`, и наружу список не торчит.

```csharp
public sealed class Order
{
    private readonly List<OrderLine> _lines = [];
    private Order() { }
    public sealed class Builder
    {
        private readonly Order _order = new(); // private конструктор Order доступен вложенному типу
        public Builder AddLine(OrderLine line) { _order._lines.Add(line); return this; } // и private поле тоже
        public Order Build() => _order;
    }
}
```

FDG (редакция 2008 года; страница сама предупреждает, что может устареть) советуют вкладывать тип, когда нужна семантика доступа к членам внешнего. Публичные вложенные типы как группировку вместо namespace — не использовать; публично видимых вложенных типов — избегать; тип, который будут создавать или упоминать снаружи, — не вкладывать. Типичный пример из FDG — enumerator коллекции. Наш `Order.Builder` формально нарушает последнее правило: его создаёт клиент. CA1034 ловит публично видимые вложенные типы, но builder pattern считает исключением (и в .NET 10 и 11 правило выключено по умолчанию): доступ к private конструктору `Order` стоит длинного имени.

`partial` тип — определение class, struct, interface или record, разрезанное на несколько частей. Компилятор собирает их в один тип по правилам:

1. Каждая часть помечена `partial`, все части доступны при компиляции и лежат в одной сборке и одном модуле.
2. Части объявлены в одном namespace или одном внешнем типе, с одинаковым доступом.
3. `abstract` или `sealed` на любой части действует на весь тип.
4. Базовый класс, если его указали несколько частей, должен совпадать; интерфейсы и атрибуты всех частей объединяются.

Partial method можно оставить без реализации, только если у него нет модификатора доступа (даже `private`), он возвращает `void`, не имеет `out` параметров и модификаторов `virtual`, `override`, `sealed`, `new`, `extern`. Тогда компилятор удаляет и метод, и все его вызовы. С C# 9 partial method может иметь модификатор доступа и возвращать значение, но реализация для него обязательна. C# 13 добавил partial properties и indexers, C# 14 (.NET 10) — partial instance constructors и events.

Зачем `partial` сегодня — source generators. Вы пишете объявление члена, обычно с атрибутом, а генератор во время компиляции пишет реализацию во второй части того же типа. Без `partial` второй части не будет.

```csharp
public static partial class OrderLog
{
    [LoggerMessage(Level = LogLevel.Warning, Message = "Order {OrderId} rejected: {Reason}")]
    public static partial void OrderRejected(ILogger logger, Guid orderId, string reason);
    // тела нет: его пишет source generator во второй части partial класса
}
```

У `[LoggerMessage]` и класс, и метод `partial`, метод возвращает `void`, а static метод получает `ILogger` параметром. `EventId` не обязателен, а `{OrderId}` совпадает с параметром `orderId` без учёта регистра. Метод без `partial` — диагностика SYSLIB1010. Наследник `JsonSerializerContext` (.NET 6+) без `partial` даёт SYSLIB1032. `[GeneratedRegex]` (.NET 7+) ставят на `partial` метод, который возвращает `Regex`, а с .NET 9 — и на partial property.

## Struct Rules and Constructors

`Money` — struct с конструктором, который ставит валюту `EUR`. Почему `new Money()` и `default(Money)` дают разные значения, и что изменили C# 10 и 11?

Когда вообще брать struct — критерии FDG и таблица в [[Value vs Reference Types]]. Здесь — что компилятор разрешает при объявлении. Struct не может наследовать от class или struct и быть базой, но интерфейсы реализует; finalizer в нём объявить нельзя. Его члены не бывают `protected`, `private protected`, `protected internal`, `abstract` или `virtual`, а `override` разрешён только для методов `System.ValueType`.

Как менялись конструкторы:

1. До C# 10 явный parameterless конструктор — ошибка CS0568, инициализатор instance поля — CS0573.
2. C# 10 снял оба запрета из пункта 1. Явный parameterless конструктор обязан быть `public`, иначе CS8958. Struct с инициализаторами обязан объявить хотя бы один конструктор, иначе CS8983; подойдёт пустой `public S() { }` или конструктор с параметрами.
3. До C# 11 каждый конструктор обязан присвоить все поля (CS0171) и не может трогать `this` раньше (CS0188). Обходной путь — `: this()`, который сначала обнуляет поля.
4. C# 11 (auto-default structs): поля, которые конструктор не присвоил, компилятор обнуляет сам, ошибки больше нет. Старые проверки можно вернуть как предупреждения CS9018–CS9022 и поднять до ошибок.

Любой явно объявленный конструктор, с параметрами или без (если у struct нет primary constructor), выполняет все инициализаторы полей. А `default(S)` и элементы `new S[n]` — это нулевые биты: ни конструктор, ни инициализаторы не выполняются. `new S()` с объявленным parameterless конструктором — нулевые биты, потом инициализаторы, потом конструктор.

```csharp
var created = new Money();   // Currency == "EUR": вызван объявленный конструктор
var zeroed = default(Money); // Currency == null: default конструктор не вызывает
var batch = new Money[2];    // в обоих элементах Currency == null
public struct Money
{
    public decimal Amount { get; }
    public string Currency { get; }
    public Money() => Currency = "EUR";
}
```

`Amount` конструктор не присваивает: с C# 11 компилятор обнуляет его сам, до C# 11 это была бы ошибка.

Самый неожиданный случай — parameterless конструктор не объявлен. Пусть у `Money` инициализатор `Currency { get; } = "EUR"` и только конструктор `Money(decimal amount)`. Тогда `new Money()` вызывает синтезированный parameterless конструктор: он возвращает нули, а инициализаторы игнорирует. Стандарт сам называет это «may be surprising».

Вывод: конструктор struct не защищает инвариант. Нулевое состояние должно быть допустимым — подробно в [[Value vs Reference Types]].

## readonly struct and readonly Members

`Discount` нельзя сделать `readonly struct`: у него есть метод, который меняет поле. Как всё равно передавать его через `in` без защитных копий?

Напоминание из [[Value vs Reference Types]]: компилятор делает защитную копию, когда не-readonly член вызывается у struct в `in` параметре, `readonly` поле или `ref readonly` переменной. Если член `readonly` или тип — `readonly struct`, копии нет. Ниже — как это объявить.

`readonly struct` (C# 7.2) требует, чтобы все поля были `readonly`, а все свойства, включая auto-properties, — только для чтения или `init`. Тогда все instance члены, кроме конструкторов, неявно `readonly`. Поле ссылочного типа при этом можно мутировать: `List<T>` не заменить, но добавить в него элемент можно.

Если весь тип `readonly` сделать нельзя, `readonly` ставят на отдельные члены (C# 8): на метод (включая override методов `System.Object`), на свойство или индексатор целиком, на отдельный accessor `readonly get`. На static члены, кроме static полей, и на конструкторы `readonly` не ставится.

Внутри `readonly` члена присвоить instance поле нельзя. Вызвать не-readonly член можно, но компилятор вызовет его на копии, и оригинал не изменится. На такой вызов есть предупреждение CS8656: «Call to non-readonly member '{0}' from a 'readonly' member results in an implicit copy of '{1}'».

Getter auto-property компилятор всегда считает `readonly`, даже без модификатора. Для вычисляемого свойства (`public decimal Rate => Percent / 100m;`) такой гарантии нет — пометьте его `readonly` явно. Это самое частое место, где копия появляется незаметно (Pitfall 1).

Правило: struct по умолчанию объявляйте `readonly struct`; если нельзя — пометьте `readonly` каждый член, который не меняет состояние. Параметры `in` и `ref readonly` — в [[Parameters]].

## record struct and ref struct

`Money` — `struct` с ручным `IEquatable<Money>`, `readonly record struct` или class? И когда в прикладном коде вы объявите свой `ref struct`?

| Вид | Что даёт | Когда брать |
|---|---|---|
| `struct` | изменяемое значение | редко: изменяемый struct — источник ловушек из [[Value vs Reference Types]] |
| `readonly struct` (C# 7.2) | все члены `readonly`, защитных копий нет | маленькое неизменяемое значение со своим равенством |
| `record struct` (C# 10) | равенство по значению, позиционные свойства `get`/`set` | изменяемое значение с готовым равенством, редкий случай |
| `readonly record struct` (C# 10) | то же, позиционные свойства `get`/`init` | value object: `Money`, `OrderId` |
| `ref struct` (C# 7.2) | живёт только на стеке | тип с полем `Span<T>` / `ReadOnlySpan<T>` |

Record struct реализует `IEquatable<R>` и получает `==` и `!=`; сгенерированные `Equals` и `GetHashCode` — `readonly` члены. Полный список сгенерированных членов — в hub и в [[Records]]. `with` — не причина брать record: с C# 10 он работает на любом struct.

Выбор для `Money` (совет заметки) — `readonly record struct Money(decimal Amount, string Currency)`. Равенство по всем полям пишет компилятор, и новое поле не выпадет из `Equals`. Ручной `IEquatable<T>` нужен, когда равенство сравнивает не все поля. Class — когда у типа есть идентичность. Контракт равенства — в [[Equality and Hashing]].

`readonly ref struct` объявляют обоими модификаторами, `readonly` перед `ref`; так объявлен сам `Span<T>`. Свой `ref struct` в прикладном коде нужен, когда типу нужно поле `ref struct` типа, обычно `Span<T>` или `ReadOnlySpan<T>`. Такое поле нельзя объявить в class или обычном struct.

```csharp
public ref struct OrderCsvReader
{
    private ReadOnlySpan<char> _remaining; // поле-span: допустимо только в ref struct
    public OrderCsvReader(ReadOnlySpan<char> csv) => _remaining = csv;
    public bool TryReadLine(out ReadOnlySpan<char> line)
    {
        if (_remaining.IsEmpty) { line = default; return false; }
        var end = _remaining.IndexOf('\n');
        line = end < 0 ? _remaining : _remaining[..end];
        _remaining = end < 0 ? ReadOnlySpan<char>.Empty : _remaining[(end + 1)..];
        return true;
    }
}
```

Цена — ограничения. `ref struct` нельзя положить в массив или поле класса, упаковать или захватить в lambda; с C# 13 он разрешён в async методе, но не в одном блоке с `await`. Record struct не может быть `ref struct`. Полный список — в [[Spans|Span and Memory]] и [[Memory Management]].

## Pitfalls & Trade-offs

1. **Вычисляемое свойство в не-readonly struct.** `Discount` меняет поле в `Increase`, поэтому `readonly struct` он быть не может. Его передают как `in Discount` в горячий цикл расчёта цен. `Rate` объявлен без `readonly`, поэтому каждый `discount.Rate` идёт на защитной копии (механизм — в [[Value vs Reference Types]]). Исправление — `readonly` на самом свойстве.
   ```csharp
   static decimal ApplyDiscount(decimal price, in Discount discount) => price * (1 - discount.Rate);
   public struct Discount
   {
       public decimal Percent;
       public void Increase(decimal points) => Percent += points; // меняет поле: readonly struct невозможен
       public decimal Rate => Percent / 100m;                     // ❌ BAD: через in — вызов на копии
       // public readonly decimal Rate => Percent / 100m;        // ✅ GOOD: readonly член, копии нет
   }
   ```
2. **Публичные вложенные типы вместо namespace.** `OrderEndpoints.Request` и `PaymentEndpoints.Request` в стиле vertical slices. Получаете: всё, что относится к endpoint, лежит в одном месте. Платите: длинное имя `OrderEndpoints.Request` в каждом месте использования, а в логах и стектрейсах — разные типы с одинаковым коротким именем `Request`. FDG (2008) и CA1034 против такой группировки. Правило заметки: вкладывайте тип, когда ему нужен доступ к private членам внешнего, иначе — отдельный тип в namespace.
3. **Static class с зависимостями.** `OrderDates.IsOverdue(order)` читает `DateTime.UtcNow`, а `ExchangeRates` хранит static словарь курсов. Получаете: ноль церемоний с DI. Платите: время и курсы не подменить в тесте, а словарь — общее состояние на весь процесс. Правило: static class — только для чистых функций, время — из `TimeProvider` (.NET 8+) через DI, в тестах — `FakeTimeProvider`. Подробнее — [[Static Members and Type Initialization]], [[Dependency Injection]].
4. **`partial` прячет god class.** `OrderService` на 3000 строк разрезан на `OrderService.Payments.cs` и `OrderService.Shipping.cs`. Получаете: короткие файлы. Платите: тип остался одним, со всеми полями и зависимостями, но его размер больше не виден на review. `partial` — для сгенерированного кода, не для декомпозиции ([[Code Smells]], [[Refactoring]]).

## In Production

`OrdersApi`, сервис платежей. Настройки ретраев по провайдерам лежат в `IReadOnlyDictionary<string, RetrySettings>`. `RetrySettings` — struct с инициализаторами (C# 10); он компилируется, потому что пустой `public RetrySettings() { }` закрывает CS8983.

```csharp
// ❌ BAD: значения по умолчанию живут только в инициализаторах
public struct RetrySettings
{
    public int MaxAttempts { get; init; } = 3;
    public TimeSpan Delay { get; init; } = TimeSpan.FromSeconds(1);
    public RetrySettings() { }
}
// PaymentService.ChargeAsync(Payment payment, string provider, CancellationToken ct):
var settings = _retryByProvider.GetValueOrDefault(provider);       // ключа нет → default(RetrySettings)
for (var attempt = 1; attempt <= settings.MaxAttempts; attempt++) // MaxAttempts == 0: ни одной итерации
{
    if (await _gateway.TryChargeAsync(payment, ct)) return PaymentResult.Succeeded;
    await Task.Delay(settings.Delay, ct);
}
return PaymentResult.RetriesExhausted;
```

1. Подключают нового провайдера, а в словарь настроек его не добавляют.
2. `GetValueOrDefault` для отсутствующего ключа возвращает `default(TValue)`. Для struct это нулевые биты: ни конструктор, ни инициализаторы не выполняются, `MaxAttempts == 0`.
3. Цикл не делает ни одной попытки, и метод сразу возвращает `RetriesExhausted`.

Симптом: все платежи нового провайдера падают с «retries exhausted», а в логах исходящих HTTP-вызовов к нему — ноль запросов. Тесты зелёные: они создавали настройки через `new RetrySettings()`, а явный конструктор выполняет инициализаторы.

```csharp
// ✅ GOOD: настройки — class, отсутствие ключа — явная ошибка
public sealed record RetrySettings
{
    public int MaxAttempts { get; init; } = 3;
    public TimeSpan Delay { get; init; } = TimeSpan.FromSeconds(1);
}
// PaymentService.ChargeAsync:
if (!_retryByProvider.TryGetValue(provider, out var settings))
    throw new InvalidOperationException($"No retry settings for payment provider '{provider}'");
```

`RetrySettings` маленький (`int` + `TimeSpan`), но struct здесь ничего не даёт: настройки не создаются миллионами в горячем цикле, а `default` молча превращается в «ноль попыток». Class с `TryGetValue` падает сразу и называет провайдера. Если struct менять нельзя, минимальная правка — перегрузка `GetValueOrDefault(provider, new RetrySettings())`: она вернёт переданное значение, а `new` выполнит инициализаторы.

## Questions

> [!qard]- Что изменилось в конструкторах struct в C# 10 и 11, и чем `new Money()` отличается от `default(Money)`?
> C# 10 разрешил явный parameterless конструктор (только `public`, иначе CS8958) и инициализаторы полей; struct с инициализаторами обязан объявить конструктор (CS8983). C# 11 обнуляет поля, которые конструктор не присвоил, вместо ошибки CS0171. `default(Money)` и `new Money[n]` дают нулевые биты без конструктора и инициализаторов. `new Money()` вызывает объявленный parameterless конструктор, а если его нет — синтезированный, который возвращает нули и игнорирует инициализаторы. Поэтому нулевое состояние struct должно быть допустимым.

> [!qard]- Что дают `readonly struct` и `readonly` члены, и когда компилятор всё равно копирует struct?
> `readonly struct` требует `readonly` поля и get-only или `init` свойства, и все его члены неявно `readonly`. Если тип целиком не может быть `readonly`, модификатор ставят на методы, свойства и отдельные accessors. Копия появляется, когда не-readonly член вызывается через `in` параметр, `readonly` поле или `ref readonly`, а также изнутри `readonly` члена (предупреждение CS8656). Неявно `readonly` только getter auto-property; вычисляемое свойство помечают явно.

> [!qard]- `struct` с ручным `IEquatable<T>`, `record struct` или `readonly record struct` — что выберете для `Money`, и почему не class?
> `readonly record struct`: неизменяемое значение, а `IEquatable<T>`, `Equals`, `GetHashCode` и `==` пишет компилятор, причём `Equals` и `GetHashCode` — `readonly` члены. Обычный `record struct` даёт изменяемые позиционные свойства, value object это не нужно. Ручной `IEquatable<T>` — когда равенство сравнивает не все поля. Class — когда у типа есть идентичность; у `Money` её нет, это значение.

> [!qard]- Что такое `ref struct`, и в каком случае вы объявите свой?
> Тип, который живёт только на стеке: его нельзя положить в массив или поле класса, упаковать или захватить в lambda; с C# 13 он разрешён в async методе, но не в одном блоке с `await`. Свой `ref struct` объявляют, когда типу нужно поле `Span<T>` или `ReadOnlySpan<T>`, например парсер поверх входного буфера. Цена — эти ограничения переходят на весь код, который использует этот тип, поэтому в прикладном коде такой тип — редкость.

> [!qard]- `static class` или singleton-сервис в DI — как выбираете, и почему новые классы в прикладном коде `sealed`?
> Static class — для чистых функций без зависимостей и состояния, как `System.Math`. Всё, что читает время, конфиг или сеть или хранит состояние, — сервис за интерфейсом, иначе его не подменить в тесте; время — через `TimeProvider`. `sealed` по умолчанию в прикладном коде — практический выбор, не правило FDG: снять `sealed` потом ничего не ломает, а поставить его на класс с наследниками — ломает.

> [!qard]- Что такое `partial` тип, и почему source generators (`[LoggerMessage]`, `JsonSerializerContext`) требуют `partial`?
> Один тип в нескольких частях: одна сборка и модуль, один namespace, одинаковый доступ; `abstract` или `sealed` на любой части действует на весь тип. Генератор не меняет ваш файл — он добавляет вторую часть того же типа с реализацией, а это возможно только для `partial` типа и `partial` члена. Без `partial` — диагностика: SYSLIB1010 у `[LoggerMessage]`, SYSLIB1032 у `JsonSerializerContext`. Резать на `partial` рукописный god class — плохая идея: размер класса перестаёт быть виден.

## Related

- [[CSharp Type System|C# Type System]] — hub: class против struct, конструкторы класса, primary constructors, records.
- [[Value vs Reference Types]] — копирование, boxing, защитные копии, выбор struct или class.
- [[Inheritance and Polymorphism]] — зачем `sealed`, моки и devirtualization.
- [[Interfaces vs Abstract Classes]] — `abstract` класс как контракт.
- [[Records]] — сгенерированные члены, `with`, наследование records.
- [[Spans|Span and Memory]], [[Memory Management]], [[Stack vs Heap]] — ограничения `ref struct`, где живут struct.
- [[Static Members and Type Initialization]], [[Extension Methods]], [[Properties and Access Modifiers]], [[Parameters]], [[Equality and Hashing]].
- [[Dependency Injection]], [[Code Smells]], [[Refactoring]].

## References

- C# standard v7 — Classes (static classes, nested types, partial types): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/classes.md
- C# language specification — Structs: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/structs
- C# 10 proposal — Parameterless struct constructors: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/parameterless-struct-constructors.md
- C# 11 proposal — Auto-default structs: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-11.0/auto-default-structs.md
- C# 8 proposal — Readonly instance members: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-8.0/readonly-instance-members.md
- Microsoft Learn — Structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct
- Microsoft Learn — ref structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/ref-struct
- Microsoft Learn — Static classes and static class members: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-classes-and-static-class-members
- Microsoft Learn — sealed: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/sealed
- Microsoft Learn — Nested types: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/nested-types
- Microsoft Learn — Partial classes and members: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/partial-classes-and-methods
- Microsoft Learn — partial type: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/partial-type
- Microsoft Learn — partial member: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/partial-member
- Microsoft Learn — What's new in C# 14: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Constructor errors (CS0568, CS0573, CS0710, CS8958, CS8983, CS9019, CS9022): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/constructor-errors
- Microsoft Learn — Feature version errors (CS0171, CS0188): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/feature-version-errors
- Roslyn — ErrorCode.cs (CS8656): https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Errors/ErrorCode.cs
- Framework Design Guidelines (2008) — Static Class Design: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/static-class
- Framework Design Guidelines (2008) — Nested Types: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/nested-types
- Microsoft Learn — CA1034: Nested types should not be visible: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1034
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/source-generation
- Microsoft Learn — LoggerMessageAttribute: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.logging.loggermessageattribute
- Microsoft Learn — Source generator diagnostics (SYSLIB1010, SYSLIB1032): https://learn.microsoft.com/en-us/dotnet/fundamentals/syslib-diagnostics/source-generator-overview
- Microsoft Learn — System.Text.Json source generation: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation
- Microsoft Learn — Regular expression source generators: https://learn.microsoft.com/en-us/dotnet/standard/base-types/regular-expression-source-generators
- Microsoft Learn — TimeProvider: https://learn.microsoft.com/en-us/dotnet/api/system.timeprovider
- Microsoft Learn — CollectionExtensions.GetValueOrDefault: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.collectionextensions.getvalueordefault
