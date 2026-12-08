---
publish: true
title: Memory Leaks
created: 2026-07-09
modified: 2026-12-08T14:13:58.370Z
published: 2026-12-08T14:13:58.370Z
tags:
  - memory-leaks
  - memory-management
  - garbage-collection
  - diagnostics
summary: Как отличить утечку памяти в .NET от нормального роста кучи, какие ссылки держат ненужные объекты, когда помогают weak references и как найти виновника через dotnet-counters, dotnet-gcdump, dotnet-dump и gcroot.
status: done
order: 6
prereqs:
  - "[[Garbage Collection]]"
  - "[[IDisposable and Finalizers]]"
---

> [!summary]
> Утечка в .NET: объект коду больше не нужен, но на него ещё есть ссылка, и GC его не освобождает.
> Признак утечки не размер памяти, а минимум после full GC, который растёт от сборки к сборке.
> Главное — доказать утечку метриками, найти по дампу, кто держит объект, и разрезать нужное звено.

## Leak or Growth

Память сервиса после релиза выросла с 400 MB до 1.5 GB. Это утечка или GC просто держит больше памяти?

Не каждый рост памяти — утечка. ASP.NET Core по умолчанию работает на Server GC. Без DATAS (.NET 8 или DATAS выключен) Server GC может агрессивно растить кучу, если память есть, и не обязательно уменьшает её, когда нагрузка спадает. Поэтому 1.5 GB после пика нагрузки сами по себе ничего не доказывают.

С .NET 9 Server GC по умолчанию работает в режиме DATAS: куча примерно пропорциональна долгоживущим данным и уменьшается при спаде нагрузки. Режимы GC — в [[Memory Management#Workstation vs Server GC]].

Утечку выдаёт «пол» памяти. Как его увидеть:

1. Full GC — сборка gen 2, она собирает все поколения.
2. После неё в куче остаются только достижимые объекты.
3. Размер кучи после full GC и есть пол.
4. При утечке GC запускает gen 2 сборки, но не может освободить то, на что есть ссылки, и пол растёт со временем. На графике пила памяти поднимается вместе с полом и не выравнивается.

При расследовании документация советует вызвать blocking `GC.Collect()` и смотреть размер кучи после него. В проде `GC.Collect` явно не вызывают.

`Retention path` (путь удержания) — цепочка ссылок от root до объекта. Root — место, с которого GC начинает обход: static поле, локальная переменная на стеке, GC handle. Пример: static поле → `ConcurrentDictionary` → узел словаря → `PriceQuote`. Починить утечку значит разрезать одно звено такой цепочки.

Дальше важно понять, какая память течёт:

- растёт куча GC (`dotnet.gc.last_collection.heap.size`, память managed-объектов) → managed утечка, ищем в куче;
- куча GC стоит, а растёт working set (страницы процесса, которые сейчас лежат в RAM) → ищем вне кучи GC; чаще всего это native memory объектов без `Dispose`. Native memory GC не собирает: её освобождает объект-владелец, и забытый `Dispose` её копит. Механика `Dispose` — в [[IDisposable and Finalizers]].

В Kubernetes утечка выглядит как рестарты пода. Если весь процесс превысил memory limit, контейнер убивают со статусом `OOMKilled`, и kubelet его перезапускает. В контейнере куча GC по умолчанию ограничена 75% memory limit, поэтому managed-утечка может закончиться и `OutOfMemoryException` раньше, чем `OOMKilled`. Рестарт прячет утечку, но не чинит её.

## Retention Paths

Какие ссылки держат объекты, которые коду уже не нужны, и в какую сторону они направлены?

Делегат хранит target, объект, у которого он вызывает метод. После `publisher.Event += subscriber.Handler` делегат лежит в издателе и ссылается на подписчика. Пока издатель держит эту ссылку, GC не соберёт подписчика. Подписчик на издателя не ссылается.

- издатель живёт меньше подписчика → безопасно, ссылка умрёт вместе с издателем;
- издатель живёт дольше подписчика → подписчик живёт столько же, сколько издатель;
- static событие хуже всего: static поле — root, и подписчик живёт до отписки.

В сервисе заказов singleton `CurrencyRates` публикует `RatesChanged`, а scoped `CheckoutService` на него подписывается и отписывается в `Dispose`. С lambda отписка не срабатывает. Документация говорит прямо: от подписки анонимной функцией сложно отписаться, и такую подписку не советуют, если отписка понадобится.

Причина в равенстве делегатов. `-=` удаляет делегат, равный переданному, а равны делегаты с тем же target и тем же методом. Компилятор превращает каждое lambda-выражение в свой метод. Вторая lambda с тем же текстом — другой метод, поэтому `-=` ничего не находит.

```csharp
public sealed record RateUpdate(string Currency, decimal Rate);
public sealed class CurrencyRates { public event EventHandler<RateUpdate>? RatesChanged; } // AddSingleton

public sealed class CheckoutService : IDisposable // AddScoped
{
    private readonly CurrencyRates _rates; // AddSingleton

    public CheckoutService(CurrencyRates rates)
    {
        _rates = rates;
        // ❌ BAD: _rates.RatesChanged += (s, e) => Recalculate(e);
        _rates.RatesChanged += OnRatesChanged; // ✅ GOOD: method group
    }

    private void OnRatesChanged(object? sender, RateUpdate e) => Recalculate(e);
    private void Recalculate(RateUpdate update) { /* пересчитать корзину */ }

    // ❌ BAD: _rates.RatesChanged -= (s, e) => Recalculate(e);
    //    новая lambda = новый делегат: -= ничего не находит, подписка остаётся
    // ✅ GOOD: тот же target и тот же метод: делегат найден и удалён
    public void Dispose() => _rates.RatesChanged -= OnRatesChanged;
}
```

Если lambda всё же нужна, её сохраняют в поле-делегат и подписываются этим полем.

Захват `this` держит объект незаметно. Lambda `(s, e) => Recalculate(e)` вызывает метод экземпляра, поэтому захватывает `this`, то есть весь `CheckoutService`. Захваченное не собирается, пока жив делегат. Если такую lambda сохранит singleton, вместе с `CheckoutService` живёт всё, на что он ссылается. С C# 9 модификатор `static` у lambda запрещает случайный захват `this`.

Другие источники коротко (DI-случаи подробно — в [[Dependency Injection]]):

| Источник | Кто держит объект | Как разрезать звено |
|---|---|---|
| Подписка на событие | делегат в издателе | `-=` с method group в `Dispose` |
| Lambda у долгоживущего объекта | делегат → closure → `this` | не сохранять lambda или сделать её `static` |
| Linked `CancellationTokenSource` | регистрация на исходном token | `using` или `Dispose` |
| Static коллекция или кэш | static поле, это root | лимит размера и срок жизни записи |
| Transient `IDisposable` из root provider | DI-контейнер | resolve из scope |

## Weak References

Как сослаться на объект и при этом не мешать GC его собрать?

`Weak reference` — ссылка, которую GC не учитывает, когда решает, жив ли объект. Если на объект остались только weak references, GC может его собрать. Пока GC до него не добрался, приложение может объект читать.

`WeakReference<T>` создают из объекта, а читают через `TryGetTarget(out T target)`. Метод возвращает `false`, если объекта уже нет.

Пример: долгоживущий `OrderDashboardHub` рассылает новые заказы подписчикам, но не держит их в памяти.

```csharp
public sealed class OrderDashboardHub // AddSingleton; упрощено, без синхронизации
{
    private readonly List<WeakReference<IOrderListener>> _listeners = new();

    public void Add(IOrderListener listener) =>
        _listeners.Add(new WeakReference<IOrderListener>(listener));

    public void Publish(Order order)
    {
        foreach (var weak in _listeners)
        {
            if (weak.TryGetTarget(out var listener))
                listener.OnOrderPlaced(order);
        }
        _listeners.RemoveAll(w => !w.TryGetTarget(out _)); // иначе мёртвые записи копятся сами
    }
}
```

Внутри `WeakReference<T>` (в реализации dotnet/runtime) — GC handle типа `Weak`, который GC обнуляет при сборке объекта. `new WeakReference<T>(target, true)` — long weak reference (`WeakTrackResurrection`): она переживает финализатор, но состояние объекта после него непредсказуемо (resurrection — в [[IDisposable and Finalizers]]).

В WPF для слабых подписок есть `WeakEventManager`; в бэкенде основное решение — отписка в `Dispose`.

Цена weak references:

- каждый `WeakReference` — отдельный объект плюс GC handle; для маленького объекта ссылка весит столько же или больше;
- объект может исчезнуть между двумя строками кода, поэтому результат `TryGetTarget` проверяют каждый раз;
- если на слушателя ссылается только хаб, GC соберёт его почти сразу.

## Finding the Leak

Под растёт до лимита памяти: как найти, какой объект течёт и кто его держит?

1. **Подтвердить рост и его вид.** `dotnet-counters` показывает кучу GC и working set рядом. На .NET 9+ это метрики `dotnet.gc.last_collection.heap.size` и `dotnet.process.memory.working_set`, на .NET 8 и ниже — counters `gc-heap-size` и `working-set`.
2. **Найти растущий тип.** Два `dotnet-gcdump collect` с интервалом. `dotnet-gcdump report` печатает статистику кучи с колонками `Size (Bytes) Count Type`. Растущий тип — тот, чей Count увеличивается с нагрузкой.
3. **Снять полный дамп, если нужен конкретный экземпляр.** `dotnet-dump collect` по умолчанию снимает дамп типа `Full`, всю память процесса. Запускать его нужно от того же пользователя, что и процесс, или от root. `dotnet-dump analyze` открывает интерактивную оболочку с командами SOS.
4. **Пройти от типа к root.**
   - `dumpheap -stat` выводит типы с колонками `MT Count TotalSize Class Name`, отсортированные по суммарному размеру. Самые многочисленные ищут по колонке Count.
   - `MT` (method table) — адрес описания типа в runtime. `dumpheap -mt <MT>` выводит адреса всех экземпляров этого типа.
   - `gcroot <address>` показывает цепочку ссылок от root до объекта.

```bash
# 1. .NET 9+: куча GC и working set рядом (1 — PID сервиса в этом примере)
dotnet-counters monitor -p 1 --counters "System.Runtime[dotnet.gc.last_collection.heap.size,dotnet.process.memory.working_set]"

# 2. два GC dump с интервалом, затем статистика по типам
dotnet-gcdump collect -p 1 -o before.gcdump
dotnet-gcdump collect -p 1 -o after.gcdump
dotnet-gcdump report after.gcdump

# 3–4. полный дамп и разбор в оболочке SOS
dotnet-dump collect -p 1 -o orders.dmp
dotnet-dump analyze orders.dmp
> dumpheap -stat
> dumpheap -mt <MT из строки PriceQuote>
> gcroot <адрес одного PriceQuote>
```

Вывод `gcroot` начинается с root: `HandleTable:` со строкой handle или `Thread <id>:` с кадром стека. Ниже идут строки `-> <адрес> <тип>`, по одной на звено, до вашего объекта, и в конце `Found N roots.`. Эта цепочка и есть retention path. В ней ищут первое звено из своего кода, которое не должно держать объект.

`finalizequeue` в той же оболочке показывает объекты, зарегистрированные для финализации. Если их тысячи и число растёт, память может держать застрявший finalizer thread, а не ваш код (см. [[IDisposable and Finalizers]]).

| | `dotnet-gcdump` | `dotnet-dump` (Full) |
|---|---|---|
| Что внутри | граф объектов, восстановленный из событий GC | вся память процесса, включая секреты и персональные данные |
| Цена для процесса | gen 2 сборка, на большой куче может надолго остановить runtime | ОС подгружает много памяти процесса; в контейнере с лимитом это может убить контейнер |
| Кто держит объект | на уровне типа: Paths to Root в Visual Studio | `gcroot` для конкретного экземпляра |
| Ограничения | граф и Paths to Root — только на Windows (Visual Studio, PerfView); `report` печатает статистику на любой ОС; до .NET 11 на большой куче бывает неполным | большой файл, раз в нём вся память |

Снимайте дамп, когда куча уже заметно выросла. В дампе сразу после старта растущий тип теряется среди обычных объектов.

## Pitfalls & Trade-offs

1. **Кэш на `WeakReference`.** Кэш цен растёт, и кто-то «чинит» его, храня значения через `WeakReference<PriceQuote>`. Объект, на который остались только weak references, GC может собрать при любой сборке. Попадания в кэш становятся непредсказуемыми. Выигрыш: нет утечки. Цена: кэш перестаёт кэшировать. Документация предлагает вместо weak references политику кэширования: лимит размера и срок жизни записи.

   ```csharp
   // ❌ BAD: GC очищает такой «кэш» когда захочет
   private readonly ConcurrentDictionary<string, WeakReference<PriceQuote>> _quotes = new();
   ```

2. **Linked `CancellationTokenSource` без `Dispose`.** Как это течёт:

   1. Каждый запрос `Checkout` создаёт linked-источник из token запроса и `ApplicationStopping`.
   2. Linked-источник регистрирует себя на обоих token.
   3. Запрос завершается, `Dispose` не вызван, регистрация на `ApplicationStopping` остаётся.
   4. `ApplicationStopping` срабатывает только при остановке хоста. Регистрации копятся до неё: один запрос — одна лишняя.

   В реализации dotnet/runtime linked-источник регистрирует callback на каждом исходном token, а `Dispose` снимает регистрации.

   ```csharp
   // ❌ BAD: без Dispose регистрация на ApplicationStopping живёт до остановки приложения
   var cts = CancellationTokenSource.CreateLinkedTokenSource(ct, _lifetime.ApplicationStopping);
   await _payments.ChargeAsync(cart, cts.Token);
   ```

   ```csharp
   // ✅ GOOD: using вызывает Dispose в конце метода, и регистрации снимаются
   using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct, _lifetime.ApplicationStopping);
   await _payments.ChargeAsync(cart, cts.Token);
   ```

## In Production

Сервис заказов кэширует котировки цен в static `ConcurrentDictionary<string, PriceQuote>` с ключом `sku:customerId`.

1. Каждая новая пара «клиент × SKU» добавляет запись.
2. Записи никто не удаляет, а static поле — root.
3. Пол после full GC растёт каждый день.
4. Под упирается в memory limit и получает `OOMKilled` или падает с `OutOfMemoryException`. Рестарты прячут утечку.

Диагностика: два `dotnet-gcdump` показывают, что Count у `PriceQuote` растёт с числом клиентов. `gcroot` на одном `PriceQuote` показывает цепочку от root через узлы `ConcurrentDictionary` к объекту.

```csharp
// ❌ BAD: каждая пара SKU × клиент остаётся в памяти навсегда
public sealed class PriceQuoteCache(PricingEngine pricing) // AddSingleton
{
    private static readonly ConcurrentDictionary<string, PriceQuote> s_quotes = new();

    public PriceQuote Get(string sku, string customerId) =>
        s_quotes.GetOrAdd($"{sku}:{customerId}", _ => pricing.Calculate(sku, customerId));
}

// ✅ GOOD: свой MemoryCache с лимитом, у каждой записи размер и срок жизни
public sealed class PriceQuoteCache(PricingEngine pricing) : IDisposable // AddSingleton
{
    // 100_000 — не байты, а сумма Size всех записей
    private readonly MemoryCache _quotes = new(new MemoryCacheOptions { SizeLimit = 100_000 });

    public PriceQuote? Get(string sku, string customerId) =>
        _quotes.GetOrCreate($"{sku}:{customerId}", entry =>
        {
            entry.Size = 1; // при SizeLimit каждая запись обязана указать Size
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
            return pricing.Calculate(sku, customerId);
        });

    public void Dispose() => _quotes.Dispose();
}
```

`GetOrCreate` возвращает запись из кэша, а если её нет, вызывает factory и кладёт результат в кэш. Что важно в исправлении:

- без `SizeLimit` кэш растёт без предела: runtime не урезает его по давлению памяти;
- у `SizeLimit` нет единиц, размер записи задаёт ваш код. Запись, которая не влезает в лимит, не кэшируется;
- при `SizeLimit` запись без `Size` в текущей реализации даёт `InvalidOperationException`;
- кэш отдельный, а не общий `IMemoryCache` из DI: лимит на общем кэше заставит указывать `Size` и чужие библиотеки.

Симптом после исправления: пол после full GC стоит на месте, рестарты по `OOMKilled` прекратились. Цена: промахи кэша для редких клиентов и повторный расчёт их цен.

## Questions

> [!qard]- Как отличить утечку памяти от того, что сервис просто держит много памяти?
> Смотрят на минимум после full GC: после него в куче только достижимые объекты. При утечке этот минимум растёт от сборки к сборке.
> Server GC без DATAS (.NET 8 или DATAS выключен) может агрессивно растить кучу и не отдавать её после пика, так что высокая память сама по себе не утечка. С DATAS (по умолчанию с .NET 9) куча уменьшается при спаде нагрузки.
> Дальше делят: растёт куча GC → managed утечка; куча стоит, растёт working set → ищут вне кучи GC, чаще всего native memory объектов без `Dispose`.

> [!qard]- Подписка на событие держит объект в памяти: кто кого держит, и почему `-=` с lambda не помогает?
> Издатель держит подписчика: делегат события хранит target, то есть подписчика. Опасно, когда издатель живёт дольше, например singleton и scoped подписчик.
> `-=` ищет делегат с тем же target и тем же методом. Каждая lambda компилируется в свой метод, поэтому вторая такая же lambda не равна первой, и подписка остаётся.
> Решение: method group или lambda, сохранённая в поле, и отписка в `Dispose`.

> [!qard]- Что такое `WeakReference`, и почему на нём не строят кэш?
> Ссылка, которую GC не учитывает: если остались только weak references, объект можно собрать. Читают через `TryGetTarget`, `false` значит объекта уже нет.
> Внутри это GC handle типа `Weak` или `WeakTrackResurrection`.
> Для кэша не годится: объект может исчезнуть при любой сборке, и попадания становятся случайными. Нужен кэш с лимитом размера и сроком жизни записей.

> [!qard]- Как по дампу процесса найти, кто держит объект?
> `dotnet-dump collect`, затем `dotnet-dump analyze`. В оболочке: `dumpheap -stat` (растущий тип по Count), `dumpheap -mt <MT>` (адреса экземпляров), `gcroot <address>` (цепочка от root до объекта).
> В цепочке ищут первое звено из своего кода, которое не должно держать объект.
> Компромисс: Full дамп содержит всю память, включая секреты, и в контейнере с лимитом сбор может привести к `OOMKilled`. Сначала пробуют `dotnet-gcdump` и Paths to Root в Visual Studio.

## Related

- [[Memory Management]] — хаб: определение утечки, типичные источники, базовые шаги диагностики.
- [[Garbage Collection]] — поколения, `Pinned` handles, POH, метрики GC.
- [[IDisposable and Finalizers]] — Dispose pattern, финализаторы, resurrection.
- [[Dependency Injection]] — captive dependency и transient `IDisposable` из root provider.
- [[Delegates and Events]] — как устроены делегаты и события.
- [[Generic Host]] — `IHostApplicationLifetime` и остановка хоста.

## References

- Microsoft Learn — Debug a memory leak in .NET: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-memory-leak
- Microsoft Learn — Memory management and patterns in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/memory
- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — Dynamic adaptation to application sizes (DATAS): https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/datas
- Microsoft Learn — dotnet-counters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters
- Microsoft Learn — Well-known EventCounters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/available-counters
- Microsoft Learn — dotnet-gcdump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-gcdump
- Microsoft Learn — dotnet-dump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-dump
- Microsoft Learn — Dumps: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dumps
- Microsoft Learn — How to subscribe to and unsubscribe from events: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/events/how-to-subscribe-to-and-unsubscribe-from-events
- Microsoft Learn — Delegate.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.equals
- Microsoft Learn — Delegate.Target: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.target
- Microsoft Learn — Lambda expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions
- Microsoft Learn — What's new in .NET 10 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/runtime
- Microsoft Learn — CancellationTokenSource.CreateLinkedTokenSource: https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.createlinkedtokensource
- Microsoft Learn — IHostApplicationLifetime.ApplicationStopping: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.ihostapplicationlifetime.applicationstopping
- Microsoft Learn — Weak references: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/weak-references
- Microsoft Learn — WeakReference<T>: https://learn.microsoft.com/en-us/dotnet/api/system.weakreference-1
- Microsoft Learn — GCHandleType: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.gchandletype
- Microsoft Learn — Weak event patterns (WPF): https://learn.microsoft.com/en-us/dotnet/desktop/wpf/events/weak-event-patterns
- Microsoft Learn — Cache in-memory in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/caching/memory
- Microsoft Learn — Dependency injection guidelines: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines
- Kubernetes — Assign Memory Resources to Containers and Pods: https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/
- .NET Blog — Collecting and analyzing memory dumps: https://devblogs.microsoft.com/dotnet/collecting-and-analyzing-memory-dumps/
- dotnet/runtime — CancellationTokenSource.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/CancellationTokenSource.cs
- dotnet/runtime — WeakReference.T.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/WeakReference.T.cs
- dotnet/runtime — MemoryCache.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Caching.Memory/src/MemoryCache.cs
