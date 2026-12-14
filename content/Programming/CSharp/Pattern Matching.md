---
publish: true
title: Pattern Matching
created: 2026-07-09
modified: 2026-12-14T10:44:53.323Z
published: 2026-12-14T10:44:53.323Z
tags:
  - csharp
  - pattern-matching
  - control-flow
summary: "Patterns в is и switch: declaration, constant, var, property, positional, relational, logical и list patterns, порядок arms и exhaustiveness в switch expression, closed hierarchies C# 15 и выбор между switch по типу и virtual method."
status: done
order: 20
prereqs:
  - "[[Type Conversions]]"
  - "[[Records]]"
---

> [!summary]
> Pattern matching проверяет форму значения — тип, константу, свойства, элементы списка — одним выражением в `is`, `switch` statement или switch expression. Switch expression выбирает первую совпавшую arm, а компилятор предупреждает о непокрытых входах.
> Это заменяет цепочки cast, `&&` и проверок на `null`. Но тихая arm `_` по открытой иерархии превращает новый подтип в неверные данные.

## Patterns and is

Чем `if (payment is CardPayment card)` лучше пары `as` + проверка на `null`, и что вообще в C# называется pattern?

Pattern — проверка формы значения: его типа, равенства константе, значений свойств. Patterns пишут в трёх местах: справа от `is`, в `case` у `switch` statement и в arm у switch expression.

Declaration pattern `payment is CardPayment card` за один шаг проверяет runtime type и объявляет переменную. Он заменяет идиому `as` + проверка на `null`. Компилятор знает, что внутри `if` переменная `card` уже присвоена, поэтому отдельный cast не нужен:

```csharp
// ❌ BAD: два шага; переменная видна и там, где она null
CardPayment? asCard = payment as CardPayment;
if (asCard != null && asCard.Amount > 0)
    _gateway.Charge(asCard.Last4, asCard.Amount);

// ✅ GOOD: проверка типа и переменная за один шаг
if (payment is CardPayment card && card.Amount > 0)
    _gateway.Charge(card.Last4, card.Amount); // card здесь точно не null
```

Declaration pattern не совпадает с `null` и не вызывает пользовательские операторы преобразования. Разница между `(T)`, `as` и `is` — в [[Type Conversions]].

Constant pattern сравнивает значение с константой: `status is OrderStatus.Paid`. Частный случай — `is null` и `is not null`: они никогда не вызывают пользовательский `operator ==`. Поэтому внутри своего `operator ==` на `null` проверяют именно так ([[Equality and Hashing]]).

`var` pattern совпадает всегда, в том числе с `null`; переменная получает compile-time type выражения.

| Patterns | Пример | C# |
|---|---|---|
| Pattern matching, первая версия | `payment is CardPayment card` | 7.0 |
| Switch expression, property, positional, tuple | `{ Status: OrderStatus.Paid }` | 8.0 |
| Type pattern без переменной, relational, `and` / `or` / `not`, скобки | `BankTransfer =>`, `> 1000m`, `is not null` | 9 |
| Extended property | `{ Customer.Address.Country: "DE" }` | 10 |
| List и slice | `["orders", var id, ..]` | 11 |
| Exhaustive switch по `closed` иерархии | `closed record Payment` | 15 |

## Switch Expressions

Что произойдёт, если ни одна ветка switch expression не подошла, и как компилятор помогает этого не допустить?

Switch expression — выражение, которое возвращает значение: `value switch { pattern => result, ... }`. Arms проверяются в порядке текста. Результат даёт первая arm, чей pattern совпал и чей `when` guard, если он есть, вернул `true`. Discard `_` совпадает со всем, включая `null`, и закрывает «всё остальное».

Порядок arms важен. Arm базового типа над arm подтипа делает нижнюю arm недостижимой, и это ошибка компиляции CS8510:

```csharp
decimal ProcessorFee(Payment payment) => payment switch
{
    // Payment => 0m,   // если раскомментировать, arm CardPayment ниже — ошибка CS8510
    CardPayment card => card.Amount * 0.029m, // проверяется первой
    BankTransfer => 0.50m,                    // type pattern без переменной
    _ => throw new ArgumentOutOfRangeException(nameof(payment), payment, "Unknown payment type")
};
```

Если ни одна arm не совпала, runtime бросает `SwitchExpressionException` на .NET Core 3.0+ и `InvalidOperationException` на .NET Framework.

Чтобы до этого не дошло, компилятор в большинстве случаев заранее даёт warning CS8509: switch не exhaustive, то есть покрывает не все возможные входы. Пропущенный вход — только warning, а недостижимая arm — error.

Для enum все именованные члены ещё не дают exhaustiveness: значение без имени даёт warning CS8524. Подробно — в [[Enums]].

Switch statement берут, когда ветки выполняют действия. Switch expression — когда ветки вычисляют один результат.

## Property and Positional Patterns

Как в одном условии проверить, что заказ оплачен, сумма больше 1000 и клиент из Германии, без пяти `&&` и проверок на `null`?

Property pattern `{ Status: OrderStatus.Paid }` читает свойство и сопоставляет его с вложенным pattern. Он совпадает только с не-`null` значением. Поэтому пустой `{ }` значит «что угодно, кроме `null`», а `order is { } o` ещё и объявляет переменную. `var` такой проверки не делает.

Extended property pattern (C# 10) `{ Customer.Address.Country: "DE" }` — ровно то же, что `{ Customer: { Address: { Country: "DE" } } }`. Каждый уровень должен быть не `null`, иначе match просто даёт `false`:

```csharp
if (order is { Status: OrderStatus.Paid, Total: > 1000m, Customer.Address.Country: "DE" })
{
    // order, Customer или Address == null → false, без NullReferenceException
    _fraudCheck.RequireManualReview(order);
}
```

Тип и свойства проверяются в одном pattern: `CardPayment { Amount: > 5000m }`.

Positional pattern вызывает `Deconstruct`, и порядок элементов совпадает с его параметрами. Positional records дают `Deconstruct` бесплатно ([[Records]]). Tuple pattern проверяет несколько значений сразу: `(order.Status, payment) switch { (OrderStatus.Paid, CardPayment) => ... }`.

## Relational and Logical Patterns

Как записать тариф доставки по весу посылки без лестницы `if`, и почему `status is not Cancelled or Refunded` пропускает возвраты?

Relational pattern (C# 9) сравнивает значение с константой через `<`, `<=`, `>`, `>=`. Он работает на встроенных числовых типах, включая `decimal`, на `char` и на enums. С `null` relational pattern не совпадает.

Тариф по весу: arms идут по возрастанию, поэтому дыры и пересечения видно сразу.

```csharp
decimal ShippingRate(decimal weightKg) => weightKg switch
{
    <= 0m => throw new ArgumentOutOfRangeException(nameof(weightKg)),
    < 1m  => 4.99m,  // (0; 1)
    < 5m  => 9.99m,  // [1; 5) — arm выше уже забрала всё меньше 1
    _     => 19.99m  // 5 кг и больше
};
```

Logical patterns `and`, `or`, `not` и скобки собирают patterns в одно условие. `is not null` — это `not` поверх constant pattern `null`.

Приоритет: сначала `not`, потом `and`, потом `or`; скобки меняют порядок. Поэтому `status is not Cancelled or Refunded` разбирается как `(not Cancelled) or Refunded` и для `Refunded` даёт `true`. Правильно — `is not (Cancelled or Refunded)`.

Pattern принимает только константы времени компиляции. Переменную вроде `customer.CreditLimit` туда не поставить, это ошибка CS9135. Сравнение с переменной уходит в `when`: `Order o when o.Total > customer.CreditLimit => ...`.

## List Patterns

Как разобрать сегменты пути `/orders/{id}/refund` одним pattern?

List pattern (C# 11) сопоставляет последовательность поэлементно. Элемент — любой pattern: `_` пропускает элемент, `var` захватывает его. Slice `..` совпадает с нулём и более элементов, и в одном list pattern он может быть только один.

Тип должен быть countable (`Length` или `Count`) и indexable. Массивы, `List<T>` и `string` подходят.

Разбор сегментов пути. Для list patterns компилятор не предупреждает о непокрытых входах, поэтому `_` в конце ставят сами:

```csharp
IResult Route(string[] segments) => segments switch
{
    []                           => ListOrders(),
    ["orders", var id]           => GetOrder(id),
    ["orders", var id, "refund"] => RefundOrder(id), // форма + захват id
    _                            => Results.NotFound()
};
```

## Pattern Matching vs Polymorphism

`switch` по типу платежа — это нарушение Open/Closed? Когда switch, а когда virtual method?

С virtual method легко добавить новый тип: новый класс, старый код не меняется. Новую операцию добавить трудно: метод нужен в каждом классе. Switch по типу — наоборот: новая операция — одна новая функция, новый тип — правка каждого switch.

Поведение, которое принадлежит типу и нужно везде (комиссия платежа), делают abstract или virtual member ([[Inheritance and Polymorphism]]). Операцию снаружи иерархии, о которой типы знать не должны (маппинг в DTO, HTTP status из exception, логирование), пишут через switch.

Компилятор не знает всех наследников открытой иерархии: их можно объявить в другой сборке. Поэтому switch по подтипам без `_` не exhaustive, и новый подкласс компилятор не заметит.

C# 15 (ноябрь 2026, по умолчанию для `net11.0`) добавил `closed` classes: наследовать их можно только в объявляющей сборке. Switch, покрывший всех прямых наследников, exhaustive без `_`.

Оговорки: считаются только прямые наследники, `closed` class неявно `abstract`, а при nullable входе нужна ещё arm `null`.

Один и тот же switch по одной иерархии в нескольких файлах — сигнал. Каждый новый подтип требует правки во всех этих файлах, это нарушение Open/Closed. Поведение пора перенести в тип:

```csharp
// ❌ BAD: логика по типам платежа в FeeService, такой же switch — в SettlementService
public class FeeService
{
    public decimal Fee(Payment payment) => payment switch
    {
        CardPayment card => card.Amount * 0.029m,
        BankTransfer => 0.50m,
        _ => throw new ArgumentOutOfRangeException(nameof(payment))
    };
}

// ✅ GOOD: комиссия — поведение самого типа; новый тип платежа = один новый файл
public abstract record Payment(decimal Amount)
{
    public abstract decimal Fee { get; }
}
public record CardPayment(decimal Amount, string Last4) : Payment(Amount)
{
    public override decimal Fee => Amount * 0.029m;
}
public record BankTransfer(decimal Amount, string Iban) : Payment(Amount)
{
    public override decimal Fee => 0.50m;
}
```

## Pitfalls & Trade-offs

1. **Приоритет `not` и `or`.** Условие отгрузки должно пропускать мимо склада отменённые и возвращённые заказы. Отменённые оно отсекает, а возврат уходит покупателю: деньги вернули, посылку всё равно отправили. Тест на `Cancelled` проходит, ошибку видно только по складу. Ставьте скобки вокруг `or`, как только рядом стоит `not`.
   ```csharp
   // ❌ BAD: (not Cancelled) or Refunded
   if (order.Status is not OrderStatus.Cancelled or OrderStatus.Refunded)
       _warehouse.Ship(order);

   // ✅ GOOD
   if (order.Status is not (OrderStatus.Cancelled or OrderStatus.Refunded))
       _warehouse.Ship(order);
   ```
2. **`var` пропускает `null`.** Платёж пришёл из десериализации как `null`. `case var p` совпал, и `NullReferenceException` летит уже из guard. Замена — `{ } p` или `Payment p`: оба не совпадают с `null`. Удобство `var` в том, что он захватывает значение, но цена — он ничего не проверяет.
   ```csharp
   switch (payment) // Payment? после JsonSerializer.Deserialize
   {
       case var p when p.Amount > 0:   // ❌ null проходит → NullReferenceException в guard
       // case { } p when p.Amount > 0: // ✅ null сюда не попадёт
           _ledger.Record(p);
           break;
   }
   ```
3. **Строковые константы сравниваются точно.** Constant pattern на `string` сравнивает ordinal, с учётом регистра. Провайдер начал присылать `"Card"`, и все карточные платежи тихо ушли в `_` с нулевой комиссией. Нормализуйте строку один раз на границе (`ToLowerInvariant()`) или сразу разбирайте её в enum.
   ```csharp
   decimal rate = method switch // method == "Card" из JSON провайдера
   {
       "card" => 0.029m,
       "bank" => 0.005m,
       _ => 0m // "Card" != "card" → попадаем сюда
   };
   ```
4. **Вложенные property patterns трудно отлаживать.** Выигрыш — одно декларативное условие вместо пяти `if`. Цена — один breakpoint на весь pattern: не видно, какой подпаттерн не совпал. Порядок проверки подпаттернов тоже не задан. Больше двух уровней вложенности — вынесите условие в метод с именем, например `IsEligibleForFreeShipping(order)`.

## In Production

`SettlementService` выбирает счёт главной книги через switch по типу платежа. Это операция снаружи иерархии: платёж не должен знать план счетов. Arm `_` с счётом suspense поставили «на всякий случай»:

```csharp
public string LedgerAccount(Payment payment) => payment switch
{
    CardPayment => "4010-card-clearing",
    BankTransfer => "4020-bank-clearing",
    _ => "4999-suspense" // ❌ новый WalletPayment молча попадает сюда
};
```

Команда добавляет `WalletPayment`. Компилятор молчит: `_` покрывает всё. Несколько недель кошельковые платежи уходят на счёт suspense. Финансы находят их только на месячной сверке. Симптом: неверная проводка без исключения и без строчки в логе.

Исправление на C# 15: `Payment` объявлен `closed`, а arm `_` удалена. Теперь новый наследник без своей arm даёт warning CS8509 на сборке. `payment` не nullable, поэтому arm `null` не нужна:

```csharp
public closed record Payment(decimal Amount); // closed = неявно abstract
public record CardPayment(decimal Amount, string Last4) : Payment(Amount);
public record BankTransfer(decimal Amount, string Iban) : Payment(Amount);
public record WalletPayment(decimal Amount, string WalletId) : Payment(Amount);

public string LedgerAccount(Payment payment) => payment switch
{
    CardPayment => "4010-card-clearing",
    BankTransfer => "4020-bank-clearing",
    // нет arm для WalletPayment → warning CS8509 на сборке
};
```

Чтобы warning не потерялся среди других, его делают ошибкой: `<WarningsAsErrors>$(WarningsAsErrors);CS8509</WarningsAsErrors>` в `.csproj`.

На C# до 15 тихий default заменяют исключением: `_ => throw new UnreachableException($"Unknown payment type {payment.GetType().Name}")` (.NET 7+). Рядом пишут unit test: он находит через reflection все конкретные наследники `Payment` и прогоняет каждый через `LedgerAccount`. Урок: по открытой иерархии компилятор полноту switch не проверяет, и молчаливая arm `_` превращает новый тип в неверные данные.

## Questions

> [!qard]- Какие виды patterns есть в C# и в какой версии они появились?
> Declaration и type, constant, `var`, discard, property, positional, tuple, relational, logical (`and` / `or` / `not`), list.
> Pattern matching появился в C# 7.0, switch expression с property, positional и tuple patterns — в 8.0, relational и logical — в 9, extended property — в 10, list — в 11.
> C# 15 добавил `closed` hierarchies, и switch по ним стал exhaustive без `_`. Доступный синтаксис зависит от версии языка проекта.

> [!qard]- Что будет, если ни одна arm switch expression не совпала, и как компилятор об этом предупреждает?
> Runtime бросает `SwitchExpressionException` (.NET Core 3.0+), на .NET Framework — `InvalidOperationException`.
> Заранее компилятор даёт warning CS8509, а для enum без именованного значения — CS8524. Arm, закрытая более общей arm выше, — уже error CS8510.
> Выбор для default arm: `_ => throw` честно падает на новом значении, а `_ => 0m` молча портит данные.

> [!qard]- Чем `is null` отличается от `== null`, и почему property pattern не бросает `NullReferenceException`?
> `== null` вызовет перегруженный `operator ==`, если тип его определил. `is null` его никогда не вызывает.
> Property pattern сначала проверяет, что вход не `null`, и на каждом уровне `A.B.C` делает то же самое. `null` на любом уровне даёт `false`.
> `is { } x` проверяет то же, что `is not null`, и заодно объявляет переменную.

> [!qard]- Почему `status is not Cancelled or Refunded` — баг, и как его исправить?
> `not` связывает сильнее `and`, а `and` сильнее `or`.
> Выражение читается как `(not Cancelled) or Refunded`, поэтому `Refunded` проходит проверку.
> Исправление — скобки: `is not (Cancelled or Refunded)`. Скобки стоит ставить всегда, когда `not` стоит рядом с `or`.

> [!qard]- Switch по типу или virtual method — что выбрать, и почему компилятор не замечает новый подтип?
> Virtual method — когда поведение принадлежит типу и нужно везде; новый тип тогда трогает один файл. Switch — для операций снаружи иерархии: маппинг, логирование, HTTP status.
> В открытой иерархии наследник может появиться в другой сборке, поэтому switch без `_` не exhaustive. `closed` class из C# 15 фиксирует прямых наследников, и пропуск даёт CS8509.
> Цена `closed`: наследовать можно только в своей сборке, а проверяются только прямые наследники.

## Related

- [[Programming/CSharp/index|C#]]
- [[Type Conversions]] — `(T)`, `as`, `is` и пользовательские операторы
- [[Records]] — positional records и `Deconstruct`
- [[Enums]] — CS8524 и значения без имени
- [[Equality and Hashing]] — `is null` внутри `operator ==`
- [[Inheritance and Polymorphism]] — virtual dispatch
- [[Variables and Built-in Types]] — числовые типы для relational patterns
- [[Generics]]

## References

- [Pattern matching overview — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/patterns/pattern-matching)
- [Patterns (C# reference) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/patterns)
- [Patterns — C# language specification](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/patterns)
- [switch expression — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/switch-expression)
- [Pattern matching errors and warnings — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/pattern-matching-warnings)
- [What's new in C# 15 — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-15)
- [The history of C# — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history)
- [SwitchExpressionException — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.switchexpressionexception)
- [UnreachableException — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.unreachableexception)
