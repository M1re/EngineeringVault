---
publish: true
title: Delegates and Events
created: 2026-07-09
modified: 2026-12-14T16:30:47.444Z
published: 2026-12-14T16:30:47.444Z
tags:
  - csharp
  - delegates
  - events
  - variance
summary: Делегат — типобезопасная ссылка на метод с invocation list, event закрывает её от чужого кода; как работают multicast-вызов, исключения в обработчиках, variance и почему C# event в backend синхронен и живёт внутри запроса.
status: done
order: 17
prereqs:
  - "[[Classes and Structs]]"
  - "[[Interfaces vs Abstract Classes]]"
---

> [!summary]
> Delegate — объект, который хранит ссылку на метод (и объект, на котором его вызвать) и список таких ссылок. `event` — пара accessors `add`/`remove` над private полем-делегатом: снаружи можно только подписаться и отписаться.
> Обработчики события выполняются синхронно, по очереди, на потоке publisher-а: исключение в одном останавливает остальные и достаётся тому, кто вызвал событие. В backend это значит — внутри HTTP-запроса.

## Delegate Types

Что такое делегат, и чем `Func<Order, decimal>` лучше интерфейса `IDiscountPolicy` с одним методом — или хуже?

Delegate — типобезопасная ссылка на метод. Тип делегата фиксирует сигнатуру: параметры и результат. Экземпляр хранит метод и `Target` — объект, на котором метод вызовется; для static метода `Target` равен `null`.

Объявление `delegate decimal DiscountRule(Order order);` компилятор превращает в sealed класс, наследник `System.MulticastDelegate`, с методом `Invoke`. Вызов `rule(order)` — это `rule.Invoke(order)`. Если переменная равна `null`, вызов бросает `NullReferenceException`.

Правило скидки передают в расчёт суммы как обычный аргумент:

```csharp
Func<Order, decimal> rule = LoyaltyDiscount;      // компилятор: new Func<Order, decimal>(LoyaltyDiscount)
decimal total = CalculateTotal(new Order(Guid.NewGuid(), 200m), rule); // 190

static decimal LoyaltyDiscount(Order order) => order.Total * 0.05m;
static decimal CalculateTotal(Order order, Func<Order, decimal> discount) =>
    order.Total - discount(order);                // discount(order) == discount.Invoke(order)

public delegate decimal DiscountRule(Order order); // свой тип делегата: имя в API
public sealed record Order(Guid Id, decimal Total);
```

Свой тип нужен редко. В BCL есть `Action<…>` без результата, `Func<…, TResult>` с результатом, оба до 16 параметров, и `Predicate<T>`. Свой `delegate` пишут, когда в API важно имя или нужны `ref`/`out` параметры.

Делегат или интерфейс? Для одной операции — стратегии, callback — делегат легче: класс не нужен. Интерфейс берут, когда методов несколько, у реализации есть состояние или её регистрируют в DI. Lambda — короткий способ создать делегат; захват переменных — в [[Lambdas and Closures]].

## Multicast Delegates

На делегат подписаны три метода, каждый возвращает значение. Что получит вызывающий, и что будет, если второй бросит исключение?

Внутри делегата лежит invocation list — упорядоченный список пар «target + метод». Делегаты immutable: `+=` не меняет существующий делегат, а создаёт новый, в котором списки склеены, левый операнд первым. Это то же, что делает `Delegate.Combine`.

`-=` удаляет последнее вхождение равного делегата. Равны делегаты одного типа с тем же target и тем же методом. Если такого нет, `-=` ничего не делает и не бросает исключение. Когда список пустеет, переменная становится `null`.

Вызов идёт по списку синхронно, в порядке подписки, каждому методу с теми же аргументами. Два следствия:

- результат и `out` параметры берутся от последнего метода, остальные теряются;
- исключение прерывает цепочку: следующие методы не вызываются, исключение уходит вызывающему.

Три метода в одном делегате, один вызов:

```csharp
Func<Order, string> notify = order => "email";
notify += order => "inventory";
notify += order => "audit";
string result = notify(new Order(Guid.NewGuid(), 200m)); // result == "audit": "email" и "inventory" потеряны
```

Если нужен каждый результат или изоляция ошибок, перебирают `GetInvocationList()`: он отдаёт `Delegate[]` в порядке вызова.

## Events

Зачем ключевое слово `event`, если можно сделать `public Action<OrderPlaced>? OrderPlaced`?

`event` относится к полю-делегату, как property к полю: это пара accessors `add`/`remove` над private делегатом. Снаружи класса доступны только `+=` и `-=`, любое другое использование — ошибка CS0070.

Публичное поле разрешает любому коду три вещи: вызвать подписчиков от имени publisher-а, стереть чужие подписки через `=` и присвоить `null`. `event` запрещает всё это при компиляции.

| Снаружи класса | public delegate field | `event` |
|---|---|---|
| `+=` / `-=` | да | да |
| `=` (стереть подписки) | да | CS0070 |
| вызвать подписчиков | да | CS0070 |
| присвоить `null` | да | CS0070 |

Публичное поле против события на одном и том же `OrderService`:

```csharp
// ❌ BAD: публичное поле
orderService.OrderPlacedField += email.Handle;
orderService.OrderPlacedField = audit.Handle;   // стёр подписку почты, ошибки нет
// ✅ GOOD: событие
orderService.OrderPlaced += email.Handle;
orderService.OrderPlaced = audit.Handle;       // ❌ CS0070: снаружи только += и -=

public class OrderService
{
    public EventHandler<OrderPlacedEventArgs>? OrderPlacedField; // публичное поле-делегат
    public event EventHandler<OrderPlacedEventArgs>? OrderPlaced; // field-like event
}
```

Для field-like event, то есть события без своих accessors, компилятор сам создаёт поле и `add`/`remove`, и подписка через них потокобезопасна. Свои `add`/`remove` пишут, когда обработчики нужно хранить иначе.

Конвенция .NET: тип события — `EventHandler<TEventArgs>` с сигнатурой `(object? sender, TEventArgs e)`. Событие вызывает метод `protected virtual void OnOrderPlaced(...)`. Наследник переопределяет его и обязан вызвать базовую реализацию, иначе подписчики событие не получат.

Внутри `On…` пишут `?.Invoke`. Оператор `?.` читает поле один раз, а делегат immutable, поэтому отписка на другом потоке не обнулит прочитанную копию между проверкой и вызовом.

```csharp
protected virtual void OnOrderPlaced(OrderPlacedEventArgs e) =>
    OrderPlaced?.Invoke(this, e); // поле прочитано один раз, дальше работает эта копия

public sealed class OrderPlacedEventArgs(Order order) : EventArgs { public Order Order { get; } = order; }
```

## Events in Backend Code

Как в `OrderService` уведомить почту, склад и аудит о новом заказе: C# event, интерфейс в DI или сообщение в очередь?

C# event работает внутри процесса и синхронно. Обработчики выполняются внутри `PlaceOrderAsync`, на том же потоке, в том же запросе. Исключение обработчика получает publisher.

Что происходит при `POST /orders`:

```mermaid
sequenceDiagram
    participant API as OrdersController
    participant S as OrderService.PlaceOrderAsync
    participant E as EmailNotifier
    participant I as InventoryReserver
    participant A as AuditLog
    API->>S: PlaceOrderAsync(order)
    S->>E: OrderPlaced.Invoke, тот же поток
    E-->>S: return
    S->>I: следующий в списке
    I--xS: исключение
    Note over A: не вызван
    S--xAPI: исключение уходит в запрос
```

`EventHandler` возвращает `void`, поэтому async обработчик — это `async void` метод, и publisher его не ждёт. Механика — в [[Async and Await]].

Singleton-publisher держит ссылку на каждого подписчика: scoped подписчик без отписки не освобождается, см. [[Memory Leaks]].

Поэтому в ASP.NET Core чаще берут `IEnumerable<IOrderPlacedHandler>` из DI: порядок явный, каждый обработчик можно `await`, при scoped регистрации все живут в scope запроса. Так строят [[Domain Events]]. Побочные эффекты, которые должны пережить падение процесса, пишут в [[Transactional Outbox]]. Очередь внутри процесса с backpressure — [[Channels]]. C# event естественен в UI, библиотеках и долгоживущих компонентах.

## Delegate Variance

Почему `Action<OrderEvent>` можно присвоить в `Action<OrderPlaced>`, а `notify += audit` с такими делегатами падает в runtime?

Contravariance (`in T`): обработчик `OrderEvent` можно использовать как обработчик `OrderPlaced`, потому что `T` только принимается. Covariance (`out T`): `Func<OrderPlaced>` годится там, где ждут `Func<OrderEvent>`, потому что `T` только отдаётся. Так объявлены делегаты BCL: `Action<in T>`, `Func<in T, out TResult>`, `Predicate<in T>`. Свой делегат объявляют так же: `public delegate TResult Map<in TSource, out TResult>(TSource source);`.

Variance у делегатов бывает двух видов:

- привязка метода к делегату (method group) допускает её для любых делегатов, generic и обычных (C# 2);
- присвоение экземпляра одного закрытого generic делегата переменной другого требует объявленных `in`/`out` (C# 4).

Variance работает только для reference types: `Func<int>` не становится `Func<object>`. Правила позиций и variant интерфейсы — в [[Generics]].

Ловушка — склейка. Делегаты склеиваются, только если их runtime-типы совпадают точно. Переменная `Action<OrderPlaced>` может хранить экземпляр `Action<OrderEvent>`, но склеить его с настоящим `Action<OrderPlaced>` нельзя: `Delegate.Combine` бросает `ArgumentException`.

Присвоение, склейка и исправление через lambda:

```csharp
Action<OrderEvent> audit = e => Console.WriteLine($"audit {e.OrderId}");
Action<OrderPlaced> notify = e => Console.WriteLine($"placed {e.OrderId}");
Action<OrderPlaced> auditPlaced = audit;     // ✅ in T: обработчик OrderEvent подходит для OrderPlaced
Func<OrderPlaced> latest = () => new OrderPlaced(Guid.NewGuid());
Func<OrderEvent> anyEvent = latest;          // ✅ out TResult
notify += audit;                             // ❌ runtime ArgumentException: Action<OrderEvent> ≠ Action<OrderPlaced>
notify += e => audit(e);                     // ✅ lambda создаёт делегат типа Action<OrderPlaced>

public abstract record OrderEvent(Guid OrderId);
public sealed record OrderPlaced(Guid OrderId) : OrderEvent(OrderId);
```

## Pitfalls & Trade-offs

1. **Async обработчик события.** Такой обработчик выполняется синхронно до первого `await`, потом `Invoke` переходит к следующему, и publisher идёт дальше, не дождавшись письма. Ни одно исключение из `async void` — даже брошенное до первого `await` — не доходит до publisher-а: без `SynchronizationContext` оно уходит в ThreadPool, и такие исключения «likely to cause your application to fail». Исправление: `IOrderPlacedHandler` с `Task HandleAsync(...)`, который publisher `await`-ит в цикле.
   ```csharp
   private async void HandleOrderPlacedAsync(object? sender, OrderPlacedEventArgs e) =>
       await _email.SendConfirmationAsync(e.Order); // ❌ async void: SMTP-ошибка не дойдёт до OrderService
   ```
2. **`-=` с новой lambda.** Вторая такая же lambda — другой метод, а делегаты равны только при том же методе и target. Отписка молча ничего не удаляет. Если publisher singleton, подписчик живёт, пока жив publisher, — см. [[Memory Leaks]].
   ```csharp
   orderService.OrderPlaced += (s, e) => _cache.Invalidate(e.Order.Id);
   orderService.OrderPlaced -= (s, e) => _cache.Invalidate(e.Order.Id); // ❌ ничего не удалено, ошибки нет
   ```
3. **Аллокация делегата в горячем пути.** С C# 11 компилятор переиспользует делегат для static method group. Для instance-метода этого нет: в примере .NET Blog `Sort(lines, StringComparer.OrdinalIgnoreCase.Compare)` создаёт новый `Comparison<string>` на каждый вызов. Получаете короткий код, платите нагрузкой на GC в цикле на каждый запрос. Исправление: создать делегат один раз и хранить в поле. Closures — в [[Lambdas and Closures]].
4. **Event или явный вызов.** Получаете слабую связь: `OrderService` не знает подписчиков, новая реакция появляется без правки publisher-а. Платите скрытым потоком управления: чтобы понять, что случится при заказе, ищут все `+=`. Порядок задаёт тот, кто раньше подписался, а один медленный обработчик тормозит `PlaceOrderAsync`.

## In Production

`OrdersApi`, `POST /orders`. `OrderService.PlaceOrderAsync` сохраняет заказ и вызывает событие `OrderPlaced`. Подписаны по порядку: `EmailNotifier`, `InventoryReserver`, `AuditLog`.

```csharp
// ❌ BAD: первый упавший обработчик останавливает остальных и роняет запрос
public async Task<Guid> PlaceOrderAsync(Order order, CancellationToken ct)
{
    _db.Orders.Add(order);
    await _db.SaveChangesAsync(ct);                 // заказ уже в базе
    OnOrderPlaced(new OrderPlacedEventArgs(order)); // EmailNotifier бросил → склад и аудит не вызваны
    return order.Id;
}

// ✅ GOOD: каждый обработчик отдельно, ошибка одного не трогает других и запрос
protected virtual void OnOrderPlaced(OrderPlacedEventArgs e)
{
    var handlers = OrderPlaced;
    if (handlers is null) return;
    foreach (EventHandler<OrderPlacedEventArgs> handler in handlers.GetInvocationList())
    {
        try { handler(this, e); }
        catch (Exception ex) { _logger.LogError(ex, "OrderPlaced handler failed for {OrderId}", e.Order.Id); }
    }
}
```

Как ломается BAD-версия:

1. SMTP отвечает по таймауту, `EmailNotifier` бросает исключение.
2. Вызов списка останавливается: `InventoryReserver` и `AuditLog` не выполняются.
3. Исключение доходит до контроллера, клиент получает 500, хотя заказ сохранён.
4. Клиент повторяет `POST /orders` — появляется второй заказ, а у первого нет резерва на складе.

Симптом: 500 на успешных заказах, дубли заказов, заказы без резерва. Процесс при этом не падает.

GOOD-версия изолирует обработчики, но не делает их надёжными. `try/catch` ловит только синхронные обработчики: исключение `async void` подписчика проходит мимо него. Кроме того, после падения процесса письмо и резерв теряются. Почта и склад — побочные эффекты, которые должны пережить сбой, поэтому их пишут outbox-записью в той же транзакции, что и заказ ([[Transactional Outbox]]), а не in-process событием.

## Questions

> [!qard]- Что такое делегат? Когда `Func`/`Action`, когда свой delegate type, когда интерфейс?
> Объект-ссылка на метод с фиксированной сигнатурой: хранит метод и target, для static метода target — `null`. Компилятор делает из объявления sealed наследника `MulticastDelegate` с `Invoke`.
> По умолчанию берут `Func`/`Action`. Свой тип — ради говорящего имени в API или `ref`/`out` параметров.
> Интерфейс выигрывает, когда операций несколько, нужно состояние или регистрация в DI.

> [!qard]- Чем `event` отличается от публичного поля-делегата?
> Событие — accessors `add`/`remove` над скрытым полем. Чужой код может только подписаться и отписаться, остальное — CS0070.
> С публичным полем кто угодно вызовет подписчиков, затрёт их через `=` или обнулит.
> Вызывает событие только publisher, наследники — через `protected virtual On…`.

> [!qard]- Что вернёт вызов multicast-делегата с тремя методами, и что будет, если второй бросит исключение?
> Вернётся значение третьего метода, первые два пропадут.
> Если второй бросил, третий не вызовется, а исключение получит вызывающий код.
> Нужны все результаты или изоляция — перебирают `GetInvocationList()` с `try/catch` на каждый элемент. Цена: ошибку обработчика надо логировать самому, иначе её никто не увидит.

> [!qard]- Почему `Action<object>` можно присвоить в `Action<Order>`, но `+=` двух таких делегатов падает в runtime?
> `Action<in T>` contravariant: метод, принимающий любой `object`, справится и с `Order`.
> Склейка проверяет точный runtime-тип: `Action<object>` и `Action<Order>` — разные типы, и `Delegate.Combine` бросает `ArgumentException`.
> Обход — обернуть в lambda нужного типа. Variance есть только у reference type аргументов.

> [!qard]- Вы бы использовали C# event в ASP.NET Core для уведомления о новом заказе? Почему?
> Скорее нет. Обработчики события выполняются в том же запросе, по очереди, и сбой почты превращается в 500 на сохранённом заказе. Async обработчик становится `async void`, и его ошибки никто не ловит.
> Внутри процесса лучше обработчики из DI, которые можно `await`. То, что должно пережить сбой, — через outbox и брокер.
> Event оставляю для UI, библиотек и долгоживущих компонентов.

## Related

- [[index|C#]] — обзор темы.
- [[Lambdas and Closures]] — lambda, захват переменных, аллокации closures, `static` lambdas.
- [[Generics]] — правила позиций variance, variant интерфейсы, invariant `List<T>`.
- [[Memory Leaks]] — подписка на событие держит подписчика, `WeakEventManager`.
- [[Async and Await]] — механика `async void`.
- [[Extension Methods]], [[LINQ]] — `Func<>` против `Expression<Func<>>`.
- [[Domain Events]], [[Transactional Outbox]], [[Channels]] — альтернативы in-process событиям.

## References

- Microsoft Learn — System.Delegate and the delegate keyword: https://learn.microsoft.com/en-us/dotnet/csharp/delegate-class
- Microsoft Learn — C# specification, Delegates: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/delegates
- Microsoft Learn — C# specification, Classes (events): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
- Microsoft Learn — MulticastDelegate: https://learn.microsoft.com/en-us/dotnet/api/system.multicastdelegate
- Microsoft Learn — Delegate.Target: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.target
- Microsoft Learn — Delegate.Combine: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.combine
- Microsoft Learn — Delegate.Remove: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.remove
- Microsoft Learn — Delegate.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.equals
- Microsoft Learn — Func\<T,TResult>: https://learn.microsoft.com/en-us/dotnet/api/system.func-2
- Microsoft Learn — Action<T>: https://learn.microsoft.com/en-us/dotnet/api/system.action-1
- Microsoft Learn — Predicate<T>: https://learn.microsoft.com/en-us/dotnet/api/system.predicate-1
- Microsoft Learn — EventHandler<TEventArgs>: https://learn.microsoft.com/en-us/dotnet/api/system.eventhandler-1
- Microsoft Learn — event keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/event
- Microsoft Learn — Compiler error CS0070: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0070
- Microsoft Learn — Handling and raising events: https://learn.microsoft.com/en-us/dotnet/standard/events/
- Microsoft Learn — Member access operators (`?.`): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/member-access-operators
- Microsoft Learn — Async return types: https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types
- Stephen Toub — Async/Await FAQ (.NET Parallel Programming blog, 2012): https://devblogs.microsoft.com/pfxteam/asyncawait-faq/
- Microsoft Learn — Using variance in delegates: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/concepts/covariance-contravariance/using-variance-in-delegates
- Microsoft Learn — Covariance and contravariance in generics: https://learn.microsoft.com/en-us/dotnet/standard/generics/covariance-and-contravariance
- Microsoft Learn — The history of C#: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — delegate operator (method group caching): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/delegate-operator
- Paulo Morgado — Understanding the cost of C# delegates (.NET Blog, 2021): https://devblogs.microsoft.com/dotnet/understanding-the-cost-of-csharp-delegates
