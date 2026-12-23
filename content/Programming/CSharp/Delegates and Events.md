---
publish: true
title: Delegates and Events
created: 2026-07-09
modified: 2026-12-23T14:38:33.390Z
published: 2026-12-23T14:38:33.390Z
tags:
  - csharp
  - delegates
  - events
  - async
summary: Делегат — объект, который хранит ссылку на метод и позволяет передать код как значение; event — делегат, на который снаружи можно только подписаться. Подписка держит подписчика в памяти, а async void handler роняет процесс.
format: focused
status: done
order: 17
---

> [!summary]
> Делегат — объект, который хранит ссылку на метод, поэтому код можно передать как обычное значение. Event — тот же делегат, но снаружи на него можно только подписаться и отписаться. Подписка держит подписчика в памяти, пока жив тот, кто вызывает событие.

## Delegates

Иногда методу нужно передать не данные, а кусок кода: условие для фильтра, действие на потом, реакцию на оплату. В C# это делает делегат — объект, который хранит ссылку на метод и через который этот метод можно вызвать. Раз это объект, его кладут в переменную, в поле и передают аргументом, как любое другое значение.

У делегата два главных свойства. `Method` говорит, какой метод вызывать, а `Target` — на каком объекте. Для static-метода `Target` равен `null`.

```csharp
List<Order> orders = [new(1, 250m), new(2, 40m)];
var policy = new DiscountPolicy(100m);
Func<Order, bool> filter = policy.IsEligible; // делегат: Target = policy, Method = IsEligible
var eligible = orders.Where(filter).ToList(); // Where вызывает filter(order) на каждом заказе

public sealed class DiscountPolicy(decimal minTotal)
{
    public bool IsEligible(Order order) => order.Total >= minTotal;
}
public record Order(int Id, decimal Total);
```

`Func<Order, bool>` здесь — готовый тип делегата: принимает `Order`, возвращает `bool`.

```mermaid
flowchart LR
    V["переменная filter"] --> D["объект делегата"]
    D -->|Target| P["объект policy, minTotal = 100"]
    D -->|Method| M["метод IsEligible"]
```

Вы пользуетесь делегатами каждый раз, когда пишете lambda. Lambda — это функция без имени, записанная прямо на месте, и компилятор превращает её в делегат. Поэтому `Where(o => o.Total >= 100)` и `Where(policy.IsEligible)` для `Where` выглядят одинаково: ему пришёл делегат.

Вызывают делегат как обычный метод: запись `filter(order)` — это вызов `filter.Invoke(order)`.

Запомните `Target`: пока жив делегат, жив и объект, на который он указывает. Из этого вырастают утечки памяти в событиях.

## Func and Action

У каждого делегата есть тип, и он описывает сигнатуру: какие параметры метод принимает и что возвращает. Строка `public delegate bool OrderFilter(Order order);` объявляет такой тип. Метод с несовместимой сигнатурой в него не положить: это ошибка компиляции.

Объявлять свой тип под каждую сигнатуру не нужно: в .NET уже есть готовые generic-типы почти на любой случай. Главных семейств два, и различаются они одним: `Action` ничего не возвращает, а `Func` возвращает результат, и тип результата всегда стоит последним.

| Тип | Сигнатура | Где встречается |
|---|---|---|
| `Action<T>` | принимает `T`, ничего не возвращает | `List<T>.ForEach` |
| `Func<T, TResult>` | принимает `T`, возвращает `TResult` | `Select`, `Where` |
| `Predicate<T>` | принимает `T`, возвращает `bool` | `List<T>.FindAll`, `RemoveAll` |
| `EventHandler<TEventArgs>` | тип для событий, разобран ниже | события |

`Func<Order, bool>` и `Predicate<Order>` описывают одну и ту же сигнатуру, но это разные типы. Присвоить один другому нельзя, компилятор откажет. Поэтому в своих API берите `Func` и `Action`: их принимают LINQ и почти все библиотеки, и вызывающему коду не придётся ничего конвертировать.

Свой тип делегата всё ещё нужен там, где `Func` и `Action` не справляются. У них нет параметров с `ref` и `out`, поэтому такой сигнатуре нужен свой тип. Или имя типа объясняет больше, чем набор generic-аргументов: в ASP.NET Core обработчик запроса имеет тип `RequestDelegate`, а не `Func<HttpContext, Task>`, хотя сигнатура та же.

## Multicast Delegates

Любой делегат может вызывать сразу несколько методов. Делегат с несколькими методами называют multicast delegate, а список его методов — invocation list. Оператор `+=` добавляет метод в конец списка, а `-=` убирает его оттуда.

```csharp
Action<Order> onPaid = SendReceipt;
onPaid += UpdateStock;     // новый делегат со списком [SendReceipt, UpdateStock]
onPaid += NotifyWarehouse; // ещё один новый: [SendReceipt, UpdateStock, NotifyWarehouse]
onPaid(order);             // вызывает все три по порядку, в этом же потоке
```

У вызова по списку два подвоха:

- **Результат только последнего.** Если методы что-то возвращают, вызывающий код получит значение последнего метода. Остальные результаты теряются.
- **Исключение обрывает список.** Если метод в середине бросил исключение, оставшиеся методы не вызываются, а исключение летит в вызывающий код.

```mermaid
flowchart LR
    C["onPaid(order)"] --> A["SendReceipt ✓"]
    A --> B["UpdateStock: исключение ✗"]
    B -.->|не вызван| W["NotifyWarehouse"]
    B --> X["исключение у вызывающего"]
```

Когда нужно вызвать всех, несмотря на ошибки, список обходят вручную. `GetInvocationList()` возвращает массив отдельных делегатов, и каждый вызывают в своём `try/catch`.

Делегаты неизменяемы. `+=` не дописывает метод в существующий объект, а создаёт новый делегат с более длинным списком и кладёт его в переменную. Поэтому копия, взятая раньше, остаётся со старым списком. Когда `-=` убирает последний метод, в переменной оказывается `null`.

## Events

Класс хочет сообщать другим, что заказ оплачен. Для этого он держит делегат в поле, а другие объекты добавляют в него свои методы через `+=` — подписываются. Но публичное поле с делегатом слишком открыто: любой код снаружи может стереть чужих подписчиков или сам вызвать их всех. Ключевое слово `event` это закрывает: снаружи класса с таким полем можно делать только `+=` и `-=`. Метод, который подписали через `+=`, называют handler.

```csharp
public sealed record OrderPaidEventArgs(int OrderId);

public sealed class OrderService
{
    public event EventHandler<OrderPaidEventArgs>? Paid;

    public void MarkPaid(Order order) =>
        Paid?.Invoke(this, new OrderPaidEventArgs(order.Id)); // вызвать может только сам класс
}
```

| Что делает код снаружи класса | Публичное поле-делегат | `event` |
|---|---|---|
| `service.Paid += OnPaid`, `-= OnPaid` | можно | можно |
| `service.Paid = null` — стереть всех подписчиков | можно | ошибка компиляции |
| `service.Paid(this, e)` — вызвать handler-ы самому | можно | ошибка компиляции |

Для строки с `event` компилятор создаёт приватное поле-делегат и два метода. `+=` и `-=` снаружи вызывают именно их, а к самому полю доступ есть только внутри класса. Вызвать событие не может даже класс-наследник, поэтому в базовых классах делают `protected virtual` метод, который вызывает событие за него.

То есть event — это делегат с ограниченным доступом, и ведёт он себя так же: handler-ы вызываются по порядку подписки, а исключение в одном обрывает остальных.

По соглашению .NET тип события — `EventHandler<TEventArgs>`. Первый аргумент `sender` говорит, какой объект вызвал событие, а второй несёт данные.

### Raising an Event

Пока никто не подписался, в поле события лежит `null`, и вызов `Paid(this, e)` бросит `NullReferenceException`. Поэтому событие вызывают через `Paid?.Invoke(this, e)`. Такой вызов читает поле один раз: если там `null`, вызова нет, а если делегат — вызывается именно он.

Проверка `if (Paid != null) Paid(this, e);` хуже, потому что читает поле дважды. Между проверкой и вызовом другой поток может отписать последнего подписчика, и второе чтение вернёт `null`.

Одну гонку `?.Invoke` всё же оставляет. Вызов идёт по уже прочитанному делегату с его списком, поэтому handler, который другой поток только что отписал, может быть вызван ещё один раз. Handler должен это спокойно пережить.

## Subscription Leaks

Подписка держит подписчика в памяти, пока жив тот, кто вызывает событие. В сервисе заказов `OrderEvents` — singleton, один объект на весь процесс, и у него есть событие `Paid`. На каждый запрос DI-контейнер создаёт `AuditHandler`, который в конструкторе подписывается на это событие и нигде не отписывается. Память сервиса растёт с каждым запросом, а в дампе лежат тысячи `AuditHandler`, каждый со своим `DbContext`.

Причина в том, кто кого держит. Объект, которому принадлежит событие и который его вызывает, называют publisher. Подписка — это делегат в его поле, а `Target` этого делегата указывает на подписчика. Пока жив publisher, GC не может собрать подписчика и всё, на что тот ссылается. Singleton живёт до остановки процесса, значит, и все `AuditHandler` тоже.

```mermaid
flowchart LR
    P["OrderEvents, singleton"] --> D["делегат в поле Paid"]
    D -->|Target| H1["AuditHandler запроса 1"]
    D -->|Target| H2["AuditHandler текущего запроса"]
    H1 --> C1["DbContext, уже disposed"]
    H2 --> C2["DbContext, живой"]
```

Память — только половина беды. Старые handler-ы остались в списке, и событие продолжает их вызывать. Первым идёт handler первого запроса, а его `DbContext` контейнер давно сделал disposed. Он бросает `ObjectDisposedException`, вызов по списку обрывается, и до handler-а текущего запроса дело не доходит.

```csharp
public AuditHandler(OrderEvents events, AppDbContext db)
{
    (_events, _db) = (events, db);
    _events.Paid += OnPaid; // singleton теперь держит этот AuditHandler
}

private void OnPaid(object? sender, OrderPaidEventArgs e) =>
    _db.Add(new AuditEntry(e.OrderId)); // у старого handler-а _db уже disposed

public void Dispose() => _events.Paid -= OnPaid; // ✅ отписка, когда запрос закончился
```

Как это лечат:

- **Отписка в `Dispose`.** Подписчик реализует `IDisposable` и делает `-=` там. Контейнер сам вызовет `Dispose` в конце запроса.
- **Одинаковое время жизни.** Если подписчик живёт столько же, сколько publisher, отписываться незачем: GC соберёт их вместе.

Отписать можно только тот делегат, который подписали. `-=` ищет в списке делегат с тем же `Target` и тем же `Method`. Lambda, написанная в `-=` заново, — это другой делегат, поэтому `-=` его не находит и молча ничего не делает. Подписывайте метод с именем или сохраните делегат в поле и отписывайте его же.

В обратную сторону утечки нет: подписка не держит publisher-а. Короткоживущий publisher с долгоживущим подписчиком спокойно собирается.

Есть и подход без отписки — weak event: publisher держит подписчика слабой ссылкой, которая не мешает GC его собрать.

## Async Handlers

Событие вызывает handler-ы синхронно и не умеет ждать асинхронную работу внутри них. Тип `EventHandler` ничего не возвращает, поэтому handler с `await` приходится объявлять как `async void` — асинхронный метод без `Task`. Вызывающему коду от него нечего ждать и не с чего снять исключение.

```csharp
service.Paid += OnPaid;

private async void OnPaid(object? sender, OrderPaidEventArgs e)
{
    await _emailSender.SendReceiptAsync(e.OrderId); // упало здесь — упал процесс
}
```

Отсюда две проблемы для publisher-а, то есть класса, который вызывает событие:

- **Он не ждёт.** `Invoke` возвращается, как только handler встал на первом `await`. `MarkPaid` завершается, клиент получает ответ, а письмо ещё отправляется.
- **Он не видит ошибку.** `try/catch` вокруг `Invoke` не поможет: исключение из `async void` handler-а до publisher-а не доходит. В ASP.NET Core и в консольном сервисе оно выбрасывается на потоке ThreadPool, где его никто не ловит, и процесс завершается.

```mermaid
sequenceDiagram
    participant P as OrderService
    participant H as async void OnPaid
    P->>H: Paid?.Invoke(this, e)
    H->>H: await SendReceiptAsync
    H-->>P: вернул управление на await
    Note over P: MarkPaid завершился, ответ ушёл клиенту
    H->>H: SendReceiptAsync бросил исключение
    Note over H: исключение на потоке ThreadPool, процесс падает
```

Если событие чужое и сигнатуру не поменять, всё тело `async void` handler-а оборачивают в `try/catch` и ошибку логируют. Другой защиты у него нет.

Если событие своё и publisher должен дождаться handler-ов, тип события меняют на делегат, который возвращает `Task`:

```csharp
public event Func<OrderPaidEventArgs, Task>? PaidAsync;

private async Task RaisePaidAsync(OrderPaidEventArgs e)
{
    var handlers = PaidAsync;
    if (handlers is null) return;
    foreach (Func<OrderPaidEventArgs, Task> handler in handlers.GetInvocationList())
        await handler(e); // по очереди; исключение дойдёт до publisher-а
}
```

Обход списка здесь обязателен. Простой `await PaidAsync(e)` вызовет все handler-ы, но вернёт `Task` только последнего: остальных никто не дождётся, и их ошибки потеряются.

## Key Takeaways

- Делегат — объект с `Target` и `Method`; lambda и имя метода в аргументе превращаются в делегат.
- `Action` ничего не возвращает, у `Func` тип результата последний. Свой тип делегата нужен для `ref`/`out` или говорящего имени.
- Делегаты неизменяемы: `+=` создаёт новый делегат с более длинным invocation list.
- У multicast delegate вызывающий получает результат последнего метода, а исключение обрывает вызов остальных.
- `event` оставляет снаружи только `+=` и `-=`; вызвать или обнулить событие может только сам класс.
- Событие вызывают через `?.Invoke`: он читает поле один раз. Только что отписанный handler всё равно может быть вызван.
- Publisher держит подписчика через `Target`. Короткоживущий подписчик на долгоживущем событии обязан отписаться в `Dispose`.
- Исключение из `async void` handler-а не доходит до publisher-а и роняет процесс. Чтобы ждать handler-ы, нужен делегат с `Task` и обход `GetInvocationList()`.

## Questions

> [!qard]- Что такое делегат и что у него внутри?
> Объект, который хранит ссылку на метод: `Method` — какой метод вызывать, `Target` — на каком объекте, для static-метода там `null`. Его тип задаёт сигнатуру, а вызов `d(x)` — это `d.Invoke(x)`.

> [!qard]- Чем `event` отличается от публичного поля-делегата?
> Снаружи класса с `event` можно только `+=` и `-=`. Присвоить `null` или вызвать handler-ы чужой код не может, это ошибка компиляции.

> [!qard]- Что будет, если один из handler-ов бросит исключение?
> Вызов по списку оборвётся: следующие handler-ы не выполнятся, исключение уйдёт в код, который вызвал событие. Чтобы вызвать всех, обходят `GetInvocationList()` и ловят исключение у каждого.

> [!qard]- Почему подписка на событие даёт утечку памяти?
> Делегат в поле publisher-а указывает на подписчика через `Target`. Пока жив publisher, GC подписчика не соберёт. Лечат отпиской, обычно в `Dispose`.

> [!qard]- Почему подписку через lambda не снять таким же `-=` с lambda?
> `-=` ищет делегат с тем же `Target` и `Method`, а вторая lambda — другой делегат. `-=` его не находит и молча ничего не делает. Делегат сохраняют в поле или подписывают метод с именем.

> [!qard]- Зачем вызывать событие через `?.Invoke`?
> Без подписчиков поле равно `null`. `?.Invoke` читает его один раз, поэтому `NullReferenceException` не будет, даже если другой поток в этот момент отписывается. Но только что отписанный handler может быть вызван ещё раз.

> [!qard]- Чем опасен `async void` handler?
> Publisher не ждёт его и не получает его исключение. В ASP.NET Core такое исключение выбрасывается на потоке ThreadPool и завершает процесс, поэтому тело handler-а целиком оборачивают в `try/catch`.

> [!qard]- Как дождаться всех асинхронных handler-ов?
> Объявить событие с типом `Func<TArgs, Task>`, взять `GetInvocationList()` и сделать `await` каждому. Простой `await` всего делегата дождётся только последнего handler-а.

## References

- [Delegates — C# programming guide](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/delegates/)
- [Delegate class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.delegate)
- [MulticastDelegate class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.multicastdelegate)
- [Strongly typed delegates: Func, Action, Predicate](https://learn.microsoft.com/en-us/dotnet/csharp/delegates-strongly-typed)
- [C# language specification: Events (§15.8)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes#158-events)
- [C# language specification: Delegates](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/delegates)
- [How to subscribe to and unsubscribe from events](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/events/how-to-subscribe-to-and-unsubscribe-from-events)
- [Handling and raising events](https://learn.microsoft.com/en-us/dotnet/standard/events/)
- [Async return types: void](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types)
- [Async/Await — Best Practices in Asynchronous Programming](https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/march/async-await-best-practices-in-asynchronous-programming)
- [Weak event patterns — WPF](https://learn.microsoft.com/en-us/dotnet/desktop/wpf/events/weak-event-patterns)
