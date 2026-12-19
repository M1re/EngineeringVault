---
publish: true
title: Delegates and Events
created: 2026-07-09
modified: 2026-12-19T21:48:20.059Z
published: 2026-12-19T21:48:20.059Z
tags:
  - csharp
  - delegates
  - events
  - variance
summary: Делегат — объект, который хранит метод вместе с его объектом и вызывает весь список методов по очереди. Событие — делегат, который снаружи можно только подписать и отписать, а подписка держит подписчика в памяти, пока жив publisher.
format: focused
status: in-progress
order: 17
---

> [!summary]
> Делегат — объект со ссылкой на метод и на объект, у которого этот метод вызвать. Событие — тот же делегат, который снаружи можно только подписать или отписать, а вызвать может лишь класс-владелец. Пока подписка жива, publisher держит подписчика в памяти.

## Delegate Types

Делегат позволяет передать метод как значение: положить в переменную, отдать в другой метод и вызвать позже.

```csharp
var pricing = new PricingService();
Func<decimal, decimal> discount = pricing.VipDiscount; // метод + объект pricing
decimal price = discount(200m);                         // 170

public sealed class PricingService
{
    private readonly decimal _vipRate = 0.15m;
    public decimal VipDiscount(decimal total) => total * (1 - _vipRate);
}
```

В переменной `discount` лежит объект делегата, и он помнит две вещи: какой метод вызвать и у какого объекта. Они видны через свойства `Method` и `Target`. У делегата на статический метод `Target` равен `null`.

```mermaid
flowchart LR
    D["discount"] --> M["Method: VipDiscount"]
    D --> T["Target"]
    T --> P["pricing: _vipRate = 0.15"]
```

Каждый тип делегата — это класс. На объявление `delegate decimal Discount(decimal total);` компилятор генерирует класс с методом `Invoke` той же сигнатуры. Вызов `discount(200m)` — это просто `discount.Invoke(200m)`.

Отсюда главное практическое следствие: делегат — обычный объект в куче, и пока он жив, жив и его `Target`. На этом держатся утечки через события.

## Func and Action

Свой тип делегата сегодня объявляют редко: для большинства сигнатур уже есть готовые generic-делегаты.

| Тип | Что возвращает | Пример |
|---|---|---|
| `Func<T1, …, TResult>` | значение типа последнего аргумента | `orders.Where(o => o.IsPaid)` принимает `Func<Order, bool>` |
| `Action<T1, …>` | ничего | `orders.ForEach(o => Send(o))` принимает `Action<Order>` |
| `Predicate<T>` | `bool` | `orders.FindAll(o => o.IsPaid)` принимает `Predicate<Order>` |

Свой делегат объявляют, когда готовый не подходит. `Func` и `Action` не умеют `ref` и `out` параметры. А ещё своё имя типа и имена параметров объясняют смысл лучше, чем `Func<decimal, decimal, bool>`.

Важная деталь: типы делегатов сравниваются по имени, а не по сигнатуре. `Predicate<int>` и `Func<int, bool>` описывают один и тот же метод, но присвоить один другому нельзя:

```csharp
Predicate<int> isPositive = x => x > 0;
Func<int, bool> f1 = isPositive;         // ❌ не компилируется: это разные типы
Func<int, bool> f2 = isPositive.Invoke;  // ✅ новый делегат поверх старого
```

На практике это всплывает на стыке старого API, который принимает `Predicate<T>`, и нового, который отдаёт `Func<T, bool>`. Обходят через `.Invoke` или `new Func<int, bool>(isPositive)`, а это ещё один объект делегата.

## Multicast Delegates

Один делегат может вызывать сразу несколько методов, по очереди.

```csharp
Action<Order> onPaid = SendEmail;
onPaid += ReserveStock;
onPaid += NotifyWarehouse;
onPaid(order); // SendEmail → ReserveStock → NotifyWarehouse
```

Внутри делегата лежит invocation list — список методов вместе с их `Target`, в порядке добавления. Вызов проходит по нему синхронно, в том же потоке.

Делегат неизменяем. `+=` на делегате — это вызов `Delegate.Combine`: он не дописывает в старый список, а создаёт новый делегат с новым списком, и тот кладётся в переменную. `-=` тоже создаёт новый делегат и убирает из списка последнее вхождение метода. Если метода в списке нет, ничего не меняется и ничего не бросается.

У вызова такого делегата два неочевидных правила:

- **Результат только от последнего.** Если `Func<decimal>` собран из трёх методов, вызов вернёт результат третьего, а первые два потеряются.
- **Исключение обрывает цепочку.** Если `ReserveStock` бросил, `NotifyWarehouse` не вызовется, а исключение уйдёт в код, который вызвал `onPaid`.

```mermaid
flowchart LR
    C["onPaid(order)"] --> A["SendEmail ✓"]
    A --> B["ReserveStock: throw"]
    B -.-> N["NotifyWarehouse не вызван"]
    B --> E["исключение вызывающему"]
```

Если обработчики независимы, их вызывают по одному через `GetInvocationList()` и ловят исключение каждого отдельно. Так же собирают и все результаты, а не только последний.

```csharp
foreach (Action<Order> handler in onPaid.GetInvocationList())
{
    try { handler(order); }
    catch (Exception ex) { _logger.LogError(ex, "Order handler failed"); }
}
```

## Events

Публичное поле-делегат даёт внешнему коду слишком много власти, и `event` её урезает.

По соглашению .NET событие имеет тип `EventHandler<TEventArgs>`. Обработчик получает `sender` — объект, который вызвал событие, — и данные события в наследнике `EventArgs`.

```csharp
public sealed class OrderService
{
    public Action<Order>? Paid;                                 // поле
    public event EventHandler<OrderPaidEventArgs>? OrderPaid;   // событие
}

service.Paid = null;              // чужой код стёр всех подписчиков
service.Paid?.Invoke(fakeOrder);  // и сам «оплатил» заказ
service.OrderPaid += OnOrderPaid; // ✅ с событием снаружи можно только += и -=
service.OrderPaid = null;         // ❌ не компилируется
```

| | Публичное поле-делегат | `event` |
|---|---|---|
| Подписаться `+=` снаружи | да | да |
| Присвоить `=` или обнулить снаружи | да | нет |
| Вызвать снаружи | да | нет, только класс-владелец |
| `+=` из нескольких потоков | гонка, подписка может потеряться | безопасно |

За событием, объявленным одной строкой, компилятор создаёт приватное поле-делегат и два метода, `add` и `remove`: снаружи `+=` вызывает `add`, а `-=` вызывает `remove`. Спецификация требует, чтобы они были потокобезопасны.

С обычным полем `+=` читает поле, собирает новый делегат и записывает его обратно. Если два потока прочитали старый список одновременно, второй запишет свой вариант поверх первого, и одна подписка потеряется.

### Raising an Event Safely

Событие без подписчиков — это `null`, и проверка на `null` перед вызовом сама по себе гонка.

```csharp
if (OrderPaid != null)          // поток A: подписчик есть
    OrderPaid(this, args);      // поле прочитано второй раз
```

```mermaid
sequenceDiagram
    participant A as Поток A
    participant F as Поле OrderPaid
    participant B as Поток B
    A->>F: OrderPaid != null → true
    B->>F: -= последний обработчик
    Note over F: поле стало null
    A->>F: OrderPaid(this, args)
    F-->>A: NullReferenceException
```

Исправление — прочитать поле один раз: `OrderPaid?.Invoke(this, args)`. Оператор `?.` кладёт значение поля во временную переменную, проверяет её и вызывает её же. Делегат неизменяем, поэтому чужой `-=` после чтения на эту копию уже не влияет.

Обратная сторона: обработчик может сработать уже после того, как отписался, если отписка пришлась между чтением и вызовом. Поэтому обработчик, который трогает освобождённые ресурсы, должен это переживать.

## Event Memory Leaks

Подписка на событие держит подписчика в памяти, пока жив publisher.

В десктопном приложении есть singleton `PriceFeed` с событием `PriceChanged`. Каждый открытый экран создаёт `QuoteViewModel` и подписывается: `feed.PriceChanged += OnPriceChanged`. Экран закрывают, а отписаться забыли.

```mermaid
flowchart LR
    S["PriceFeed (singleton)"] --> E["поле PriceChanged"]
    E --> D["делегат OnPriceChanged"]
    D --> T["Target"]
    T --> VM["QuoteViewModel (экран закрыт)"]
    VM --> G["графики, кэш котировок"]
```

Делегат в invocation list хранит `Target`, то есть сам `QuoteViewModel`. Для GC это обычная ссылка от живого singleton, поэтому модель не соберётся никогда. Каждый закрытый экран оставляет в памяти ещё одну модель, а событие продолжает вызывать обработчики мёртвых экранов. В memory dump это видно как растущее число `QuoteViewModel`, до которых путь идёт через `PriceFeed`.

Обратное направление безопасно. Если publisher живёт меньше подписчика, он соберётся вместе со своим списком, и ничего не течёт.

Лечат отпиской, симметричной подписке: в `Dispose` или при закрытии экрана. Когда момента для отписки нет, используют weak event. Подписку держит посредник, а на подписчика у него только weak reference — ссылка, которая не мешает GC собрать объект.

### Unsubscribing a Lambda

Отписка работает, только если в `-=` передан тот же делегат, что и в `+=`, и с lambda это легко нарушить:

```csharp
feed.PriceChanged += (s, e) => Refresh(e.Price);
// ...
feed.PriceChanged -= (s, e) => Refresh(e.Price); // ❌ ничего не удалит
```

`-=` ищет в списке делегат с тем же методом и тем же `Target`. Вторая lambda — новый делегат с другим сгенерированным методом, совпадения нет, и `-=` молча ничего не делает. Документация советует сохранить lambda в поле и отписывать именно её. Ещё проще подписывать обычный метод.

## Delegate Variance

Делегат можно присвоить переменной с более общим типом, если это безопасно для типов.

```csharp
Func<string> getOrderId = () => "A-1042";
Func<object> getAny = getOrderId;        // вызывающий ждёт object и получит string

Action<object> logAny = o => Console.WriteLine(o);
Action<string> logText = logAny;         // метод для object справится со string
```

Так работает variance у generic-делегатов. У `Func` тип результата объявлен как `out TResult`, у `Action` параметры как `in T`:

| | Объявление | Пример | Почему безопасно |
|---|---|---|---|
| covariance | `Func<out TResult>` | `Func<string>` → `Func<object>` | `TResult` только возвращается: string и есть object |
| contravariance | `Action<in T>` | `Action<object>` → `Action<string>` | `T` только принимается: метод для object примет string |

Такая конверсия не создаёт новый делегат: `getAny` указывает на тот же объект, что и `getOrderId`. `Func<int>` в `Func<object>` так не превратить: `int` пришлось бы боксить, а тот же объект делегата этого не умеет. Поэтому variance работает только для reference types.

Объект при этом остаётся своего настоящего типа, и это ломает `+=`:

```csharp
Action<object> logAny = o => Console.WriteLine(o);
Action<string> handler = logAny;              // runtime-тип: Action<object>
handler += s => Console.WriteLine(s.Length);  // runtime-тип: Action<string>
// ❌ ArgumentException из Delegate.Combine
```

`Delegate.Combine` получает объект `Action<object>` и объект `Action<string>`. Он склеивает только делегаты одного и того же типа, и совместимость через variance ему не важна. Компилятор ошибку не видит, падает сам `+=` в runtime. Исправляют, создавая делегат нужного типа: `Action<string> handler = new Action<string>(logAny);`.

## Async Event Handlers

Обработчик события возвращает `void`, поэтому async-обработчик — это `async void`, и publisher не может его дождаться.

```csharp
service.OrderPaid += async (s, e) =>
{
    await _email.SendReceiptAsync(e.Order); // тут Invoke уже вернулся к publisher
    await _crm.SyncAsync(e.Order);          // исключение отсюда некому поймать
};
```

```mermaid
sequenceDiagram
    participant P as OrderService
    participant H as async void обработчик
    P->>H: OrderPaid?.Invoke(...)
    H-->>P: первый await, возврат
    Note over P: считает работу сделанной
    H->>H: SyncAsync бросает исключение
    Note over H: Task нет, publisher не узнает
```

Отсюда два следствия:

- **Publisher не ждёт.** `Invoke` возвращается на первом `await`, который реально ждёт, и код после него считает работу сделанной, хотя письмо ещё не ушло.
- **Исключение некому поймать.** У `async void` нет `Task`, куда можно положить исключение. Оно остаётся необработанным: в WPF без глобального обработчика закрывается приложение, а в ASP.NET Core и консольном приложении падает весь процесс.

Поэтому тело `async void` обработчика целиком оборачивают в `try/catch`. Если publisher должен дождаться обработчиков, событие объявляют с делегатом, который возвращает `Task`:

```csharp
public event Func<OrderPaidEventArgs, Task>? OrderPaidAsync;

var handlers = OrderPaidAsync;
if (handlers is null) return;
foreach (Func<OrderPaidEventArgs, Task> handler in handlers.GetInvocationList())
    await handler(args);
```

Просто `await OrderPaidAsync(args)` не годится: у multicast-делегата результат от последнего обработчика, и дождётесь вы только его `Task`.

## Key Takeaways

- Делегат — объект в куче с методом и его `Target`; пока жив делегат, жив и `Target`.
- Типы делегатов сравниваются по имени: `Predicate<int>` нельзя присвоить `Func<int, bool>`.
- Multicast-делегат вызывает список по очереди: результат от последнего, исключение обрывает остальных.
- `event` разрешает снаружи только `+=` и `-=`; вызвать событие может лишь класс-владелец.
- Событие вызывают через `?.Invoke`: поле читается один раз, гонки с отпиской нет.
- Забытая отписка от долгоживущего publisher — утечка; `-=` с новой lambda ничего не удаляет.
- `Func<out TResult>` и `Action<in T>` вариантны только для reference types, а `Delegate.Combine` требует точного совпадения типов.
- `async void` обработчик publisher не ждёт, а его исключение может уронить процесс.

## Questions

> [!qard]- Что хранит объект делегата?
> Метод и объект, у которого его вызвать, — свойства `Method` и `Target`; у статического метода `Target` равен `null`. Multicast-делегат хранит список таких пар.

> [!qard]- Чем событие отличается от публичного поля-делегата?
> Снаружи у события есть только `+=` и `-=`: обнулить или вызвать его может лишь класс-владелец. Ещё `+=` и `-=` у события, объявленного одной строкой, потокобезопасны, а `+=` на поле — нет.

> [!qard]- Что вернёт multicast-делегат и что будет, если один обработчик бросит исключение?
> Вернётся результат последнего метода. Исключение уходит вызывающему коду, и методы дальше по списку не вызываются; независимые обработчики вызывают через `GetInvocationList()`.

> [!qard]- Почему `if (Handler != null) Handler(...)` небезопасен?
> Между проверкой и вызовом другой поток может отписать последний обработчик, и поле станет `null`. `Handler?.Invoke(...)` читает поле один раз в локальную копию.

> [!qard]- Как событие приводит к утечке памяти?
> Делегат в событии хранит `Target` подписчика, поэтому долгоживущий publisher держит подписчика, пока тот не отпишется. Лечат `-=` в `Dispose` или weak event.

> [!qard]- Почему `-=` с lambda не отписывает?
> Новая lambda — другой делегат с другим методом, а `-=` ищет совпадение метода и `Target`. Lambda сохраняют в поле и отписывают её.

> [!qard]- Как работает variance у `Func` и `Action`?
> `Func<out TResult>` ковариантен: `Func<string>` можно присвоить `Func<object>`. `Action<in T>` контравариантен: `Action<object>` можно присвоить `Action<string>`. Только для reference types.

> [!qard]- Почему `+=` может бросить `ArgumentException`, хотя код компилируется?
> Через variance в переменной `Action<string>` может лежать объект `Action<object>`. `Delegate.Combine` склеивает только делегаты одного runtime-типа и бросает исключение.

> [!qard]- Чем опасен async-обработчик события?
> Это `async void`: publisher не ждёт его завершения, а исключение после `await` некуда положить. Оно остаётся необработанным и по умолчанию завершает приложение.

## References

- [Delegates — C# language specification](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/delegates)
- [Events — C# language specification](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes#158-events)
- [Delegates and lambdas — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/delegates-lambdas)
- [Delegate.Combine — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.delegate.combine)
- [Delegate.Target — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.delegate.target)
- [How to subscribe to and unsubscribe from events — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/events/how-to-subscribe-to-and-unsubscribe-from-events)
- [Standard .NET event patterns — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/event-pattern)
- [Using variance for Func and Action generic delegates — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/concepts/covariance-contravariance/using-variance-for-func-and-action-generic-delegates)
- [Weak event patterns — WPF, Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/desktop/wpf/events/weak-event-patterns)
- [Async/Await — Best Practices in Asynchronous Programming — MSDN Magazine](https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/march/async-await-best-practices-in-asynchronous-programming)
- [Exceptions in managed threads — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/threading/exceptions-in-managed-threads)
