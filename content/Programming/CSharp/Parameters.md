---
publish: true
title: Parameters
created: 2026-12-06
modified: 2026-12-13T14:49:53.826Z
published: 2026-12-13T14:49:53.826Z
tags:
  - csharp
  - parameters
  - api-design
  - performance
summary: Чем по умолчанию передаётся аргумент, что компилятор проверяет у ref и out, чем in отличается от ref readonly, что он пишет на месте вызова params и optional аргументов, и почему новый optional параметр ломает уже собранных потребителей библиотеки.
status: done
order: 5
prereqs:
  - "[[Value vs Reference Types]]"
---

> [!summary]
> По умолчанию C# передаёт в метод копию аргумента. `ref`, `out`, `in` и `ref readonly` передают саму переменную, и компилятор проверяет договор на обоих концах вызова.
> `params` и optional аргументы компилятор раскрывает на месте вызова, поэтому новый optional параметр ломает уже собранных потребителей библиотеки.

## Argument Passing

Как `Guid.TryParse` возвращает сразу два результата, и чем `out` отличается от `ref`?

По умолчанию аргумент передаётся по значению: метод получает копию, для класса — копию ссылки. Что из этого следует для struct и class, разобрано в [[Value vs Reference Types]].

Модификаторы `ref`, `out` и `in` передают саму переменную вызывающего кода:

| | `ref` | `out` | `in` |
|---|---|---|---|
| Вызывающий инициализирует переменную | да | не обязан | да |
| Метод присваивает значение | может | обязан до возврата | не может |
| Типичный случай | обновить переменную вызывающего | `TryXxx` | большой readonly struct; для `int` выигрыша нет |

Модификатор пишут и в месте вызова: `ref x` или `out x`. Так видно, что метод может поменять переменную вызывающего.

Паттерн `TryXxx`: метод возвращает `bool`, а значение отдаёт через `out`, и на плохом вводе исключения нет. `out var` объявляет переменную прямо в вызове (C# 7.0).

```csharp
public Order? FindOrder(string id)
{
    if (!Guid.TryParse(id, out var orderId)) // out: второй результат без исключения
        return null;                         // "abc" или null → просто false
    return _orders.TryGetValue(orderId, out var order) ? order : null;
}
```

## ref and out

Почему `out` переменную можно не инициализировать, а `ref` нельзя, и что именно проверяет компилятор?

Definite assignment — правило компилятора: переменную нельзя читать, пока ей точно что-то не присвоили на всех путях выполнения. `ref` и `out` — два разных договора по этому правилу.

`out`:

- вызывающий код не обязан инициализировать переменную, а после вызова она считается присвоенной;
- внутри метода `out` параметр считается неприсвоенным: читать его до присваивания нельзя;
- метод обязан присвоить его на каждом пути возврата, иначе ошибка CS0177.

`ref`:

- вызывающий обязан инициализировать переменную, иначе CS0165;
- метод может читать параметр и может записать новое значение, но писать не обязан.

```csharp
public bool TryReserve(string sku, int qty, out Guid reservationId)
{
    if (_available[sku] < qty)
        return false;                // ❌ CS0177: reservationId не присвоен на этом пути
    reservationId = Guid.NewGuid();
    return true;
}
if (orders.TryReserve("SKU-1", 2, out var id)) { } // id заранее не объявляли
```

Перегрузка по значению против модификатора допустима: `M(int)` + `M(ref int)` или `M(int)` + `M(in int)`. Две перегрузки, которые отличаются только модификатором (`ref`, `out`, `in`, `ref readonly`), не компилируются.

Discard `out _` пишут, когда второй результат не нужен: `int.TryParse(text, out _)` проверяет только формат.

Lambda, anonymous method, query expression и local function не могут захватить `ref`, `out` или `in` параметр метода: ошибка CS1628. Переписать lambda в local function тоже не спасает.

Исправление — копия в локальную переменную:

```csharp
public void AddLinesTotal(ref decimal total)
{
    _lines.ForEach(l => total += l.Price); // ❌ CS1628: lambda захватывает ref параметр
    var sum = total;                       // ✅ копия в локальную переменную
    _lines.ForEach(l => sum += l.Price);
    total = sum;                           // результат пишем обратно через ref
}
```

`async` методы и итераторы не могут иметь параметры `ref`, `out` и `in`: ошибки CS1988 и CS1623. Причины:

- async метод может приостановиться на `await` и продолжиться на другом потоке, поэтому компилятор не может гарантировать, что переменная по ссылке ещё действительна;
- итератор — state machine, которая замирает на каждом `yield return`, и та же гарантия теряется на этих паузах.

C# 13 разрешил в таких методах `ref` locals и `unsafe`, но не через `await` / `yield return`; параметры `ref`, `out`, `in` по-прежнему запрещены.

Два значения из async метода возвращают через value tuple:

```csharp
public async Task<(bool Found, string? PromoCode)> TryGetPromoCodeAsync(Guid customerId, CancellationToken ct)
{
    var customer = await _customers.FindAsync(customerId, ct);
    return customer is null ? (false, null) : (true, customer.PromoCode); // null — клиент есть, промокода нет
}
var (found, promo) = await customers.TryGetPromoCodeAsync(customerId, ct); // замена out в async коде
```

| | `bool` + `out` | `(bool Found, string? PromoCode)` | `Order?` |
|---|---|---|---|
| В `async` | нельзя | можно | можно |
| Когда брать | синхронный `TryXxx` | «не найдено» нужно отличать от значения `null` | `null` однозначно значит «нет» |

## in and ref readonly

Почему вызов метода с `in` параметром компилируется без `in`, и зачем в C# 12 добавили ещё и `ref readonly`?

Когда `in` окупается (большой `readonly struct`, копия struct перед вызовом не-readonly метода), разобрано в [[Value vs Reference Types]]. Для одного `int` выигрыша нет: он не больше ссылки.

`in` обязателен в объявлении, но в месте вызова его можно не писать. Что передаётся, зависит от аргумента:

- переменная — ссылка на неё (если нет конкурирующей by-value перегрузки);
- литерал, property, аргумент с неявным преобразованием — компилятор создаёт временную переменную и передаёт ссылку на неё;
- результат вызова метода — тоже не переменная, поэтому тоже временная копия.

```csharp
decimal Total(in PriceQuote quote) => quote.Net + quote.Tax;

var quote = LoadQuote();
Total(quote);       // переменная: передаётся ссылка, модификатор не нужен
Total(in quote);    // то же самое, но явно
Total(LoadQuote()); // компилятор скопировал результат во временную переменную и передал ссылку на неё
```

Если рядом есть `Total(PriceQuote)` и `Total(in PriceQuote)`, вызов без модификатора выбирает by-value версию. `in` перегрузку выбирает только явный `in`.

`ref readonly` появился в C# 12 (.NET 8 SDK). Метод так же не может присвоить параметр. Разница — в договоре с вызывающим: API требует ссылку на переменную, а не значение.

Правила на месте вызова:

1. аргумент передают с `in` или с `ref`; без модификатора — предупреждение, не ошибка;
2. не переменная (константа, результат метода, property) — предупреждение;
3. `readonly` переменную передают только с `in`, `ref` на ней — ошибка.

```csharp
decimal Total(ref readonly PriceQuote quote) => quote.Net + quote.Tax;

Total(ref quote);   // ✅
Total(in quote);    // ✅
Total(quote);       // warning: аргумент нужно передать с ref или in
Total(LoadQuote()); // warning: аргумент не переменная, ссылаться не на что
```

Зачем это нужно. API, который сохраняет или возвращает ссылку из параметра, не должен принимать временные значения. Документация советует: если API требует передачу по ссылке, берите `ref readonly`, а не `in`. Если ссылка нужна только ради скорости, хватает `in`.

Миграция существующего API:

- `ref` → `ref readonly`: старые вызовы с `ref` компилируются, но для virtual методов это binary breaking change — уже собранный потребитель перестаёт работать без перекомпиляции;
- `in` → `ref readonly`: правила совместимости .NET это запрещают. Вызовы без `in` получают новое предупреждение, и с warnings-as-errors сборка потребителя падает.

## params Collections

Что компилятор пишет на месте вызова `order.AddTags("vip", "express")`, и что изменилось в C# 13?

`params` у последнего параметра позволяет передать переменное число аргументов: через запятую или готовой коллекцией. Такой параметр бывает только последним, и в методе он один.

Normal form — вызывающий сам передал коллекцию одним аргументом. Expanded form — перечислил элементы через запятую. Компилятор сначала пробует normal form, и только если она не подходит — expanded.

- Expanded form с `params T[]` создаёт массив из аргументов и передаёт его.
- Ноль аргументов — передаётся пустая коллекция. Новая она или уже существующая, язык не обещает. Сегодняшний Roslyn вне expression trees подставляет `Array.Empty<T>()`.
- Normal form передаёт коллекцию как обычный параметр. `AddTags(null)` даёт методу `tags == null`, а не массив с одним `null`.

```csharp
public void AddTags(params string[] tags) { /* ... */ }

order.AddTags("vip", "express"); // компилятор: order.AddTags(new string[] { "vip", "express" })
order.AddTags();                 // пустой массив; сейчас Roslyn пишет Array.Empty<string>()
order.AddTags(null);             // normal form: tags == null
```

До C# 13 `params` принимал только одномерный массив. C# 13 разрешил `Span<T>` и `ReadOnlySpan<T>`, интерфейсы коллекций (`IEnumerable<T>`, `IReadOnlyList<T>` и другие), class или struct, который реализует `IEnumerable<T>` и имеет конструктор без параметров и метод `Add`, например `List<T>`, и типы с атрибутом `[CollectionBuilder]`, который указывает фабричный метод коллекции.

`params ReadOnlySpan<T>` позволяет компилятору обойтись без массива в куче на месте вызова. Это разрешение, а не гарантия.

```csharp
public void AddTags(params ReadOnlySpan<string> tags) { /* ... */ }

order.AddTags("vip", "express"); // вызов тот же; компилятору разрешено не создавать массив в куче
```

Если подходят и `params T[]`, и `params` span перегрузка, overload resolution выбирает span. .NET 9 добавил такие перегрузки в BCL: `String.Join`, `String.Concat`, `String.Format`, `Path.Combine`, `Task.WhenAll` и другие. Пересобрали проект на .NET 9 — те же вызовы в expanded form идут в span перегрузку.

Ломается `Expression<...>` lambda. Expression tree не может содержать `ref struct`, и сборка падает с CS8640 и CS9226. Исправление — явный массив, тогда выбирается перегрузка с `params` массивом.

```csharp
Expression<Func<string, string, string>> fullName = (first, last) => string.Join(" ", first, last);
// ❌ .NET 9: CS8640, CS9226 — выбрана перегрузка Join(string, ReadOnlySpan<string>)
Expression<Func<string, string, string>> fixedName = (first, last) => string.Join(" ", new[] { first, last });
// ✅ явный массив: перегрузка Join(string, params string[])
```

## Optional and Named Arguments

Почему вызов `GetOrdersAsync(customerId, true, false)` считают плохим кодом, и что компилятор делает с опущенным аргументом?

Default у optional параметра — константное выражение, `new S()` или `default(S)` для value type `S`, либо литерал `default`. Отсюда идиома `CancellationToken ct = default`. Optional параметры стоят после обязательных, а `CancellationToken` по соглашению последний (правило CA1068).

Опущенные значения компилятор вписывает в вызывающий код:

```csharp
public Task<IReadOnlyList<Order>> GetOrdersAsync(Guid customerId, bool includeCancelled = false,
    bool includeArchived = false, int pageSize = 50, CancellationToken ct = default) { /* ... */ }

await queries.GetOrdersAsync(customerId, true, false);            // ❌ что значат true и false?
await queries.GetOrdersAsync(customerId, includeCancelled: true); // ✅
// компилятор пишет: GetOrdersAsync(customerId, true, false, 50, default)
```

Литералы `false`, `50` и `default` лежат в скомпилированном коде вызывающего, а не в библиотеке. Поменяли default в библиотеке — уже собранный вызывающий код передаёт старое значение, пока его не перекомпилируют. Так же ведёт себя `const`, см. [[Const vs Readonly]].

Named arguments:

- порядок любой;
- можно пропустить средние optional параметры: `GetOrdersAsync(id, pageSize: 20)`. Пустые запятые вместо пропуска не поддерживаются.

При выборе перегрузки компилятор сравнивает конверсии только у явно переданных аргументов, а при равенстве побеждает кандидат, где не пришлось подставлять опущенные optional аргументы.

Default берётся из сигнатуры, которую видит компилятор: через класс — из класса, через интерфейс — из интерфейса.

Имя параметра — часть публичного API. Переименование, даже смена регистра, ломает компиляцию вызовов с named arguments и late binding через `dynamic`.

## Pitfalls & Trade-offs

1. **Разные defaults в интерфейсе и реализации.** Default выбирается по типу переменной, а не по реальному объекту. Через DI код видит `IOrderNotifier`, и SMS уходит. Unit-тест создаёт класс напрямую, и SMS нет. Исправление: defaults только в интерфейсе, в реализации параметр без default. Для explicit interface implementation компилятор сам предупреждает, что default бессмыслен.
   ```csharp
   public interface IOrderNotifier { Task NotifyAsync(Order order, bool sendSms = true); }
   public sealed class SmsOrderNotifier : IOrderNotifier
   {
       public Task NotifyAsync(Order order, bool sendSms = false) { /* ... */ }
   }
   await ((IOrderNotifier)notifier).NotifyAsync(order); // sendSms = true
   await notifier.NotifyAsync(order);                   // notifier типа SmsOrderNotifier: sendSms = false
   ```
2. **Значение `out` после `false`.** `TryParse` на плохом вводе записывает в `out` ноль, а `out var` из условия `if` виден и после `if`. `false` залогировали, но не вышли из метода — резерв на ноль штук без ошибки. Правило: читать `out` только в ветке `true`.
   ```csharp
   if (!int.TryParse(query["qty"], out var qty))
       _logger.LogWarning("Bad qty {Qty}", query["qty"]); // залогировали, но не вышли
   Reserve(sku, qty);                                     // ❌ qty виден после if: "abc" → 0, резерв на 0 штук
   ```
3. **Массив value types вместо `object[]`.** `int[]` не приводится к `object[]`: array covariance требует reference conversion, а `int` → `object` — это boxing. Метод с одним `params object[]` получает весь `int[]` первым и единственным элементом. У `string.Format` есть отдельная перегрузка `Format(String, Object)`, и компилятор выбирает её: весь массив — один аргумент, и строка с `{1}` бросает `FormatException`. `string[]` приводится к `object[]`, и каждый элемент становится своим аргументом.
   ```csharp
   int[] ids = [1001, 1002];
   string.Format("{0}-{1}", ids);                          // ❌ Format(String, Object) → FormatException
   string.Format("{0}-{1}", ids.Cast<object>().ToArray()); // ✅ object[]: два аргумента
   ```
4. **Optional параметры против перегрузок в публичной библиотеке.** Optional параметры дают одну сигнатуру вместо нескольких перегрузок. Платите тем, что default вписан в код потребителя, а новый параметр ломает уже собранных потребителей. Внутри приложения всё пересобирается вместе, там optional удобнее. В NuGet-библиотеке надёжнее перегрузки.
5. **Позиционные `bool`.** `GetOrdersAsync(id, true, false, 20)`: перепутали два флага, и компилятор молчит, типы те же. Named arguments это лечат. Платите тем, что имя параметра становится контрактом, и его переименование ломает такие вызовы. При трёх-четырёх флагах лучше options record.

## In Production

Общая NuGet-библиотека `Orders.Client` с методом `PlaceOrderAsync(Order order)`. В версии 2.1 в метод добавили `CancellationToken ct = default`.

1. `OrdersApi` пересобрали с 2.1. Исходники вызова не менялись, всё работает: компилятор подставил `default`.
2. `OrdersApi` также использует NuGet пакет `Billing.Integration`, собранный против `Orders.Client` 2.0. В приложении одна копия `Orders.Client` — 2.1, и код `Billing.Integration` работает с ней без перекомпиляции.
3. В скомпилированном вызове записан метод `PlaceOrderAsync(Order)`. В 2.1 такого метода нет, есть `PlaceOrderAsync(Order, CancellationToken)`.
4. Когда выполняется код, вызывающий старую сигнатуру, runtime бросает `MissingMethodException`.

```csharp
// ❌ BAD (2.1): старая сигнатура исчезла, сборки, собранные против 2.0, её не найдут
public Task PlaceOrderAsync(Order order, CancellationToken ct = default) { /* ... */ }

// ✅ GOOD (2.1): старая сигнатура осталась и вызывает новую
public Task PlaceOrderAsync(Order order) => PlaceOrderAsync(order, CancellationToken.None);
public Task PlaceOrderAsync(Order order, CancellationToken ct) { /* ... */ }
```

Так советует документация: при смене сигнатуры добавить перегрузку и вызывать из старой новую.

Симптом: исходники компилируются, тесты зелёные, а падает только ранее собранный потребитель на проде. Урок: новый параметр, даже optional, — source compatible, но binary breaking change.

## Questions

> [!qard]- Чем отличаются `ref`, `out` и `in`, и можно ли перегрузить метод только по модификатору?
> Все три передают переменную вызывающего, а не копию. `ref` требует инициализации, и метод вправе её перезаписать; `out` инициализации не требует, но метод обязан присвоить значение на каждом пути (CS0177); `in` требует инициализации и запрещает запись.
> Компилятор проверяет эти правила definite assignment и в методе, и в месте вызова. `in` берут ради большого readonly struct.
> `M(ref int)` + `M(out int)` или `M(ref int)` + `M(in int)` не компилируются, а `M(int)` + `M(in int)` допустимо.

> [!qard]- Почему у `async` метода и итератора нельзя `out`, и как вернуть из async метода два значения?
> Это ошибки CS1988 для async и CS1623 для итераторов.
> Метод с `await` может продолжиться позже и на другом потоке, итератор останавливается на `yield return`. Пока метод стоит на паузе, никто не гарантирует, что переменная вызывающего, на которую указывает ссылка, ещё жива. C# 13 этот запрет для параметров не снял.
> Два значения возвращают как `Task<(bool Found, string? PromoCode)>` и деконструируют. Если `null` однозначно значит «не найдено», хватает `Task<Order?>`.

> [!qard]- Когда `in` ускоряет код, а когда нет, и зачем в C# 12 появился `ref readonly`?
> `in` экономит копирование большого `readonly struct`; для `int` выигрыша нет. В месте вызова `in` необязателен: литерал, property или результат метода компилятор молча копирует во временную переменную.
> `ref readonly` так же запрещает запись, но требует переменную: без `ref` / `in` или с не-переменной будет предупреждение. Его берут для API, которым нужна настоящая ссылка.
> Перевод `ref` → `ref readonly` старые вызовы не ломает, но для virtual методов это binary breaking change. Перевод `in` → `ref readonly` правила .NET запрещают.

> [!qard]- Что компилятор пишет на месте вызова `params` метода, и что дали params collections в C# 13?
> В expanded form с `params T[]` компилятор создаёт массив из аргументов. Без аргументов — пустая коллекция; новая ли она, язык не обещает, сегодняшний Roslyn подставляет `Array.Empty<T>()`.
> C# 13 разрешил `params` на `Span<T>`, `ReadOnlySpan<T>`, интерфейсах коллекций и типах вроде `List<T>`. Span позволяет компилятору обойтись без массива в куче и выигрывает overload resolution.
> Цена: на .NET 9 span перегрузки BCL ломают сборку внутри `Expression<...>` lambda (CS8640, CS9226); лечится явным массивом.

> [!qard]- Почему добавить optional параметр в публичный метод библиотеки — breaking change?
> Default вписывается в код вызывающего, а скомпилированный вызов ссылается на точную сигнатуру метода.
> После добавления параметра старой сигнатуры нет, и код, собранный против старой версии, получает `MissingMethodException`. По исходникам изменение совместимо, по бинарям — нет.
> Правильно: оставить старую перегрузку, которая вызывает новую. Внутри приложения optional удобны, в публичной библиотеке надёжнее перегрузки.

> [!qard]- Интерфейс объявил `sendSms = true`, реализация `sendSms = false`. Какое значение получит метод?
> Зависит от типа переменной в месте вызова: через интерфейс — `true`, через класс — `false`.
> Компилятор берёт default из сигнатуры статического типа и вписывает его в вызов; реальный объект не важен.
> Поэтому default объявляют в одном месте — в интерфейсе, а в реализации параметр оставляют без него.

## Related

- [[Programming/CSharp/index|C#]] — все заметки темы.
- [[Value vs Reference Types]] — передача по значению, defensive copy, `readonly struct`, когда `in` окупается.
- [[Classes and Structs]] — `readonly struct` и readonly members.
- [[Spans|Span and Memory]] — `ref` returns, `ref` locals, `scoped`, `ref struct`.
- [[Const vs Readonly]] — тот же механизм inlining, что у default значений.
- [[Async and Await|Asynchronous Execution]] — почему async методу нельзя `ref` и `out`.
- [[Arrays and Iterators]] — `yield` и почему итератору нельзя `ref` параметры.
- [[Lambdas and Closures]] — захват переменных и CS1628.
- [[Type Conversions]] — `Parse` и `TryParse` на плохом вводе.
- [[Extension Methods]] — параметр `this`.

## References

- Microsoft Learn — Method parameters: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/method-parameters
- Microsoft Learn — C# specification, Variables: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/variables
- Microsoft Learn — C# specification, Expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- Microsoft Learn — Errors and warnings for ref modifiers: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/ref-modifiers-errors
- Microsoft Learn — Errors and warnings for async and await: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors
- Microsoft Learn — yield statement: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/yield
- Microsoft Learn — The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Overload resolution errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/overload-resolution
- dotnet/roslyn — CSharpResources.resx (CS1628 message): https://raw.githubusercontent.com/dotnet/roslyn/main/src/Compilers/CSharp/Portable/CSharpResources.resx
- dotnet/csharplang — ref readonly parameters (C# 12): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-12.0/ref-readonly-parameters.md
- dotnet/csharplang — params collections (C# 13): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-13.0/params-collections.md
- dotnet/csharplang — ref and unsafe in iterators and async (C# 13): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-13.0/ref-unsafe-in-iterators-async.md
- Microsoft Learn — params overloads (.NET 9 compatibility): https://learn.microsoft.com/en-us/dotnet/core/compatibility/core-libraries/9.0/params-overloads
- Microsoft Learn — Named and optional arguments: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/named-and-optional-arguments
- Microsoft Learn — Change rules for compatibility: https://learn.microsoft.com/en-us/dotnet/core/compatibility/library-change-rules
- Microsoft Learn — Versioning in C#: https://learn.microsoft.com/en-us/dotnet/csharp/versioning
- Microsoft Learn — Breaking changes (library guidance): https://learn.microsoft.com/en-us/dotnet/standard/library-guidance/breaking-changes
- Microsoft Learn — String.Format: https://learn.microsoft.com/en-us/dotnet/api/system.string.format
- Microsoft Learn — Int32.TryParse: https://learn.microsoft.com/en-us/dotnet/api/system.int32.tryparse
- Microsoft Learn — CA1068: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1068
- Eric Lippert — Optional argument corner cases, part one: https://learn.microsoft.com/en-us/archive/blogs/ericlippert/optional-argument-corner-cases-part-one
- Eric Lippert — Optional argument corner cases, part four: https://learn.microsoft.com/en-us/archive/blogs/ericlippert/optional-argument-corner-cases-part-four
