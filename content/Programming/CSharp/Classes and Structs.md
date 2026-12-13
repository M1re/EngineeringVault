---
publish: true
title: Classes and Structs
created: 2026-07-09
modified: 2026-12-13T14:49:53.827Z
published: 2026-12-13T14:49:53.827Z
tags:
  - csharp
  - oop
  - value-types
  - api-design
summary: Class против struct, конструкторы и primary constructors, sealed и static class, вложенные и partial типы, конструкторы struct после C# 10 и 11, readonly struct, record struct и ref struct.
status: done
order: 7
prereqs:
  - "[[Value vs Reference Types]]"
  - "[[Properties and Access Modifiers]]"
---

> [!summary]
> Как объявлять типы в C#: class против struct, конструкторы и primary constructors, `sealed` и `static class`, вложенные и `partial` типы, конструкторы struct, `readonly struct`, `record struct` и `ref struct`. Семантика копирования и boxing — в [[Value vs Reference Types]].
> Неправильно объявленный тип компилируется и ломается молча: `default` обходит конструктор, а вызов не-readonly члена идёт на копии.

## Class vs Struct

Чем class отличается от struct, и что из этого следует при объявлении типа?

class — reference type, struct — value type: struct копируется при присваивании, передаче в метод и возврате. Корень всех классов — `System.Object`; когда брать struct, копирование и boxing — в [[Value vs Reference Types]]. Из-за копирования и нулевого `default` у struct свои правила конструкторов и `readonly` — о них вторая половина заметки.

| | `class` | `struct` |
|---|---|---|
| Вид | reference type | value type |
| Что хранит переменная | ссылку на объект | сам экземпляр |
| Наследование | один прямой базовый класс | нет, неявно `sealed` |
| Интерфейсы | реализует | реализует |
| `default` | `null` | нулевые биты |

## Constructors

Два конструктора `Order` дублируют проверку аргументов, а после добавления конструктора с параметрами перестал компилироваться `new Order()`. Почему, и как вынести проверку в одно место?

Если класс не объявил ни одного конструктора, компилятор добавляет конструктор без параметров: `public`, у abstract класса `protected`. Объявили любой конструктор — этот пропадает, и `new Order()` больше не компилируется.

`: this(...)` вызывает другой конструктор того же класса, и тот выполняется до тела текущего. Так проверка аргументов живёт в одном месте:

```csharp
public sealed class Order
{
    private readonly Guid _customerId;
    private readonly string _currency;
    public Order(Guid customerId) : this(customerId, "EUR") { } // сначала выполнится конструктор ниже, с проверкой
    public Order(Guid customerId, string currency)
    {
        if (customerId == Guid.Empty) throw new ArgumentException("Customer id is required.", nameof(customerId));
        _customerId = customerId;
        _currency = currency;
    }
}
```

`: base(...)` вызывает конструктор базового класса. Без `this(...)` и `base(...)` компилятор подставляет `base()`. Порядок при `new` наследника: его инициализаторы полей → конструктор базы (её инициализаторы, потом тело) → тело конструктора наследника. Виртуальный вызов в конструкторе базы — в [[Inheritance and Polymorphism]]. У struct правила другие — ниже.

## Primary Constructors

Что компилятор делает с параметром primary constructor, и можно ли им заменить `private readonly` поле в DI?

Primary constructor (C# 12) — параметры прямо в заголовке class или struct. Они видны во всём теле типа. Что с ними делает компилятор:

- параметр не становится членом класса: снаружи его не видно, и `this.repository` не компилируется;
- если параметр используется в методе, компилятор хранит его в скрытом private поле. Это называют captured parameter. Если параметр нужен только инициализатору поля, скрытого поля нет;
- параметр не `readonly`: класс может присвоить ему новое значение; в `readonly struct` это ошибка CS9114;
- любой другой конструктор класса обязан вызвать primary constructor через `: this(...)`, иначе ошибка CS8862; так параметры присвоены в любом конструкторе;
- в `record` те же скобки создают public свойства ([[Records]]).

Типичный случай — dependency injection. Параметр заменяет пару «`private readonly` поле + конструктор». Цена: меньше кода, но без гарантии `readonly`.

```csharp
public sealed class OrderService(IOrderRepository repository)
{
    public Task<Order?> GetAsync(Guid id) => repository.FindAsync(id);    // repository захвачен в скрытое поле
    public void UseCache(IOrderRepository cached) => repository = cached; // компилируется: параметр не readonly
}
public record OrderDto(Guid Id, decimal Total); // в record те же скобки дают public init properties
```

## Class Modifiers: sealed and static

Code review: новый `public class OrderPricing`, от которого никто не наследует, и `public class OrderDates`, в котором только static методы. Что вы попросите поменять?

`OrderPricing` — пометить `sealed`: от него нельзя будет наследовать. FDG этого не требует — это практическое правило. Снять `sealed` позже ничего не ломает, потому что наследников нет, а поставить его на класс, от которого уже наследуют, — сломать их код. Моки — в [[Inheritance and Polymorphism]], devirtualization — в [[CLR and JIT]].

`OrderDates` — объявить `static class`, и правила будет держать компилятор:

- экземпляр создать нельзя, все члены только static; instance конструктор — ошибка CS0710, static конструктор разрешён;
- наследовать от static class нельзя, сам он наследует только `object` и не реализует интерфейсы.

Писать на нём `sealed` или `abstract` нельзя, но он ведёт себя так, как будто он и `sealed`, и `abstract` одновременно.

```csharp
var math = new PricingMath(); // ❌ не компилируется: экземпляр static class не создать
public static class PricingMath
{
    public static decimal RoundToCents(decimal amount) => Math.Round(amount, 2, MidpointRounding.ToEven);
}
```

Static class — для чистых функций, как `System.Math`: `PricingMath.RoundToCents` работает только со своими параметрами. Метод, который читает время, конфиг, сеть или хранит состояние, — сервис в DI за интерфейсом, иначе его не подменить в тесте (Pitfall 3).

## Nested and Partial Types

Почему `[LoggerMessage]`, `JsonSerializerContext` и `[GeneratedRegex]` требуют слово `partial`, и зачем вообще объявлять класс внутри класса?

Вложенный (nested) тип — член внешнего типа. Его доступ по умолчанию `private`, каким бы ни был внешний тип; таблица доступа — в [[Properties and Access Modifiers]]. Вложенный тип видит `private` и `protected` члены внешнего типа. Ради этого и вкладывают: `Order.Builder` пишет строки прямо в закрытый список `Order`, и наружу список не торчит.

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

`partial` тип — определение class, struct, interface или record, разрезанное на несколько частей. Компилятор собирает их в один тип по правилам:

1. Каждая часть помечена `partial`, все части доступны при компиляции и лежат в одной сборке и одном модуле.
2. Части объявлены в одном namespace или одном внешнем типе, с одинаковым доступом.
3. `abstract` или `sealed` на любой части действует на весь тип.

Зачем `partial` сегодня — source generators. Вы пишете объявление члена без тела, обычно с атрибутом, а генератор во время компиляции пишет реализацию во второй части того же типа. Без `partial` второй части не будет.

```csharp
public static partial class OrderLog
{
    [LoggerMessage(Level = LogLevel.Warning, Message = "Order {OrderId} rejected: {Reason}")]
    public static partial void OrderRejected(ILogger logger, Guid orderId, string reason);
    // тела нет: его пишет source generator во второй части partial класса
}
```

Забыли `partial` — сборка падает: ошибка компилятора или диагностика генератора (например SYSLIB1032 для `JsonSerializerContext`). Правила partial членов — в [[Source Generators]].

## Struct Rules and Constructors

`Money` — struct с конструктором, который ставит валюту `EUR`. Почему `new Money()` и `default(Money)` дают разные значения, и что изменили C# 10 и 11?

Критерии выбора struct — в [[Value vs Reference Types]]; конструкторы менялись так:

1. До C# 10 явный parameterless конструктор и инициализаторы instance полей запрещены.
2. C# 10 разрешил оба. Явный parameterless конструктор обязан быть `public` (CS8958). Struct с инициализаторами обязан объявить хотя бы один конструктор (CS8983).
3. C# 11 (auto-default structs): поля, которые конструктор не присвоил, компилятор обнуляет сам; ошибки CS0171 больше нет.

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

Напоминание из [[Value vs Reference Types]]: компилятор делает защитную копию, когда не-readonly член вызывается у struct в `in` параметре, `readonly` поле или `ref readonly` переменной. Если член `readonly` или тип — `readonly struct`, копии нет.

`readonly struct` (C# 7.2) требует, чтобы все поля были `readonly`, а все свойства — только для чтения или `init`. Тогда все instance члены, кроме конструкторов, неявно `readonly`. Поле ссылочного типа при этом можно мутировать: `List<T>` не заменить, но добавить в него элемент можно.

Если весь тип `readonly` сделать нельзя, `readonly` ставят на отдельные члены (C# 8): на метод, на свойство или индексатор целиком, на отдельный accessor.

Внутри `readonly` члена присвоить instance поле нельзя. Не-readonly член оттуда вызывается на копии, и оригинал не меняется; на такой вызов есть предупреждение CS8656.

Getter auto-property компилятор всегда считает `readonly`, даже без модификатора. Вычисляемое свойство вроде `Discount.Rate => Percent / 100m` такой гарантии не имеет — пометьте его `readonly` явно (Pitfall 1).

Правило: struct по умолчанию объявляйте `readonly struct`; если нельзя — пометьте `readonly` каждый член, который не меняет состояние.

## record struct and ref struct

`Money` — `struct` с ручным `IEquatable<Money>`, `readonly record struct` или class? И когда в прикладном коде вы объявите свой `ref struct`?

| Вид | Что даёт | Когда брать |
|---|---|---|
| `struct` | изменяемое значение | редко: изменяемый struct — источник ловушек из [[Value vs Reference Types]] |
| `readonly struct` (C# 7.2) | все члены `readonly`, защитных копий нет | маленькое неизменяемое значение со своим равенством |
| `record struct` (C# 10) | равенство по значению, позиционные свойства `get`/`set` | изменяемое значение с готовым равенством, редкий случай |
| `readonly record struct` (C# 10) | то же, позиционные свойства `get`/`init` | value object: `Money`, `OrderId` |
| `ref struct` (C# 7.2) | живёт только на стеке | тип с полем `Span<T>` / `ReadOnlySpan<T>` |

Record struct реализует `IEquatable<R>` и получает `==` и `!=`; сгенерированные `Equals` и `GetHashCode` — `readonly` члены. Остальные сгенерированные члены — в [[Records]].

Выбор для `Money` (совет заметки) — `readonly record struct Money(decimal Amount, string Currency)`. Равенство по всем полям пишет компилятор, и новое поле не выпадет из `Equals`. Ручной `IEquatable<T>` нужен, когда равенство сравнивает не все поля. Class — когда у типа есть идентичность. Контракт равенства — в [[Equality and Hashing]].

Свой `ref struct` в прикладном коде нужен, когда типу нужно поле `ref struct` типа, обычно `Span<T>` или `ReadOnlySpan<T>`. Такое поле нельзя объявить в class или обычном struct.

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

Цена — ограничения: `ref struct` нельзя положить в массив или поле класса, упаковать или захватить в lambda; полный список — в [[Spans|Span and Memory]].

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
2. **Параметр primary constructor хранится дважды.** В `OrderService` параметр `repository` инициализирует свойство `Repository` и ещё используется в `GetAsync`. Компилятор захватывает его в состояние типа, и значение может храниться дважды; на это есть warning CS9124. Получаете: нет шаблонного кода с полем. Платите: два места, где лежит одно значение. Learn советует использовать захваченный параметр напрямую, без отдельного члена.
   ```csharp
   public sealed class OrderService(IOrderRepository repository)
   {
       public IOrderRepository Repository { get; } = repository;          // ❌ BAD: вторая копия параметра → warning CS9124
       public Task<Order?> GetAsync(Guid id) => repository.FindAsync(id); // параметр захвачен в скрытое поле
       // ✅ GOOD: удалить свойство Repository — останется один источник, захваченный параметр
   }
   ```
3. **Static class с зависимостями.** `OrderDates.IsOverdue(order)` читает `DateTime.UtcNow`, а `ExchangeRates` хранит static словарь курсов. Получаете: ноль церемоний с DI. Платите: время и курсы не подменить в тесте, а словарь — общее состояние на весь процесс. Время берите из `TimeProvider` (.NET 8+) через DI ([[Static Members and Type Initialization]], [[Dependency Injection]]).
4. **`partial` прячет god class.** `OrderService` на 3000 строк разрезан на `OrderService.Payments.cs` и `OrderService.Shipping.cs`. Получаете: короткие файлы. Платите: тип остался одним, со всеми полями и зависимостями, но его размер больше не виден на review. `partial` — для сгенерированного кода, не для декомпозиции ([[Code Smells]], [[Refactoring]]).
5. **Публичные вложенные типы вместо namespace.** `OrderEndpoints.Request` и `PaymentEndpoints.Request` в стиле vertical slices. Получаете: всё про endpoint лежит в одном месте. Платите: длинное имя при каждом использовании и одинаковое короткое имя `Request` у разных типов в логах и стектрейсах. FDG и CA1034 против такой группировки: вкладывайте тип, только когда ему нужен доступ к private членам внешнего.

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

> [!qard]- Что компилятор делает с параметром primary constructor, и чем он хуже `private readonly` поля?
> Параметр — не член типа, обратиться к нему через `this` нельзя. Скрытое поле появляется, только если параметр читает какой-то член типа; инициализатору поля хватает самого параметра.
> Модификатора `readonly` нет, и класс может переприсвоить параметр. Все остальные конструкторы обязаны дойти до primary через `this(...)` (CS8862).
> Выигрыш — меньше шаблонного кода в DI-сервисах. Цена — нет гарантии неизменности, а инициализация свойства тем же параметром даёт вторую копию (CS9124).

> [!qard]- `static class` или singleton-сервис в DI — как выбираете, и почему новые классы в прикладном коде `sealed`?
> Static class — для чистых функций без зависимостей и состояния, как `System.Math`. Код со временем, конфигом, сетью или состоянием — сервис в DI: тест подставит свой `TimeProvider` или fake-репозиторий. `sealed` по умолчанию в прикладном коде — практический выбор, не правило FDG: снять его можно в любой момент, а добавить к классу с наследниками — breaking change.

> [!qard]- Что такое `partial` тип, и почему source generators (`[LoggerMessage]`, `JsonSerializerContext`) требуют `partial`?
> Один тип, собранный компилятором из нескольких файлов: части в одной сборке и модуле, в одном namespace, с одинаковым доступом. Генератор не меняет ваш файл — он добавляет вторую часть того же типа с реализацией, а это возможно только для `partial` типа и `partial` члена. Резать на `partial` рукописный god class — плохая идея: размер класса перестаёт быть виден.

> [!qard]- Что изменилось в конструкторах struct в C# 10 и 11, и чем `new Money()` отличается от `default(Money)`?
> C# 10 разрешил явный parameterless конструктор (только `public`, CS8958) и инициализаторы полей, но с инициализаторами struct обязан объявить конструктор (CS8983). C# 11 сам обнуляет поля, которые конструктор не присвоил.
> `default(Money)` и `new Money[n]` — нулевые биты без конструктора и инициализаторов. `new Money()` вызывает объявленный parameterless конструктор, а без него — синтезированный, который тоже даёт нули.
> Значит, `Money` с нулевыми полями должен быть рабочим значением, а не мусором.

> [!qard]- Что дают `readonly struct` и `readonly` члены, и когда компилятор всё равно копирует struct?
> `readonly struct` требует `readonly` поля и get-only или `init` свойства, и все его члены неявно `readonly`. Если тип целиком не может быть `readonly`, модификатор ставят на методы, свойства и отдельные accessors. Копия появляется, когда не-readonly член вызывается через `in` параметр, `readonly` поле или `ref readonly`, а также изнутри `readonly` члена (предупреждение CS8656). Неявно `readonly` только getter auto-property; вычисляемое свойство помечают явно.

> [!qard]- `struct` с ручным `IEquatable<T>`, `record struct` или `readonly record struct` — что выберете для `Money`, и почему не class?
> `readonly record struct`: неизменяемое значение, а `IEquatable<T>`, `Equals`, `GetHashCode` и `==` пишет компилятор, причём `Equals` и `GetHashCode` — `readonly` члены. Обычный `record struct` даёт изменяемые позиционные свойства, value object это не нужно. Ручной `IEquatable<T>` оправдан, если в равенстве участвует только часть полей. Class нужен сущности с идентичностью; у `Money` её нет, это значение.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком и порядок чтения.
- [[Value vs Reference Types]] — копирование, boxing, защитные копии, выбор struct или class.
- [[Inheritance and Polymorphism]] — зачем `sealed`, порядок конструкторов с `base`, моки.
- [[CLR and JIT]] — devirtualization `sealed` классов.
- [[Interfaces vs Abstract Classes]] — `abstract` класс как контракт.
- [[Records]] — сгенерированные члены, `with`, наследование records.
- [[Source Generators]] — partial члены, `[LoggerMessage]`, `[GeneratedRegex]`, диагностики генераторов.
- [[Spans|Span and Memory]], [[Stack vs Heap]] — ограничения `ref struct`, где живут struct.
- [[Static Members and Type Initialization]], [[Extension Methods]] — static конструктор, extension methods в static class.
- [[Properties and Access Modifiers]], [[Parameters]] (`in`, `ref readonly`), [[Equality and Hashing]].
- [[Dependency Injection]], [[Code Smells]], [[Refactoring]].

## References

- C# standard v7 — Classes (default constructors, constructor initializers, static classes, nested and partial types): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/classes.md
- C# language specification — Classes: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
- C# language specification — Structs: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/structs
- C# 10 proposal — Parameterless struct constructors: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/parameterless-struct-constructors.md
- C# 11 proposal — Auto-default structs: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-11.0/auto-default-structs.md
- C# 8 proposal — Readonly instance members: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-8.0/readonly-instance-members.md
- Microsoft Learn — Instance constructors: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/instance-constructors
- Microsoft Learn — Tutorial: primary constructors: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/tutorials/primary-constructors
- Microsoft Learn — Inheritance: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/object-oriented/inheritance
- Microsoft Learn — Structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- Microsoft Learn — ref structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/ref-struct
- Microsoft Learn — Static classes and static class members: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/static-classes-and-static-class-members
- Microsoft Learn — sealed: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/sealed
- Microsoft Learn — Nested types: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/nested-types
- Microsoft Learn — Partial classes and members: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/partial-classes-and-methods
- Microsoft Learn — partial type: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/partial-type
- Microsoft Learn — partial member: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/partial-member
- Microsoft Learn — What's new in C# 14: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Constructor errors (CS0710, CS8862, CS8958, CS8982, CS8983, CS9114, CS9124): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/constructor-errors
- Microsoft Learn — Feature version errors (CS0171): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/feature-version-errors
- Roslyn — ErrorCode.cs (CS8656): https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Errors/ErrorCode.cs
- Framework Design Guidelines (2008) — Static Class Design: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/static-class
- Framework Design Guidelines (2008) — Nested Types: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/nested-types
- Microsoft Learn — CA1034: Nested types should not be visible: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1034
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/source-generation
- Microsoft Learn — System.Text.Json source generation: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/source-generation
- Microsoft Learn — Regular expression source generators: https://learn.microsoft.com/en-us/dotnet/standard/base-types/regular-expression-source-generators
- Microsoft Learn — Source generator diagnostics (SYSLIB1032): https://learn.microsoft.com/en-us/dotnet/fundamentals/syslib-diagnostics/source-generator-overview
- Microsoft Learn — TimeProvider: https://learn.microsoft.com/en-us/dotnet/api/system.timeprovider
- Microsoft Learn — CollectionExtensions.GetValueOrDefault: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.collectionextensions.getvalueordefault
