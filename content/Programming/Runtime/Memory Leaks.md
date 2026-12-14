---
publish: true
title: Memory Leaks
created: 2026-07-09
modified: 2026-12-14T10:51:34.959Z
published: 2026-12-14T10:51:34.959Z
tags:
  - memory-leaks
  - memory-management
  - garbage-collection
  - diagnostics
summary: Что такое утечка памяти в языке с GC, как отличить её от нормального роста кучи, какие ссылки держат ненужные объекты (события, lambda, static кэши) и как найти виновника по метрикам и дампу.
status: done
order: 7
prereqs:
  - "[[Garbage Collection]]"
  - "[[IDisposable and Finalizers]]"
---

> [!summary]
> Утечка в .NET: объект коду больше не нужен, но на него ещё есть ссылка, и GC его не освобождает.
> Признак утечки не размер памяти, а минимум после full GC, который растёт от сборки к сборке.
> Главное — доказать утечку метриками, найти по дампу, кто держит объект, и разрезать нужное звено.

## Leaks with a GC

Как в .NET может течь память, если есть GC?

Утечка в .NET — объект, который коду больше не нужен, но на который ещё есть ссылка. GC освобождает только недостижимые объекты, поэтому такой объект он не тронет.

`Retention path` (путь удержания) — цепочка ссылок от root до объекта. Root — место, с которого GC начинает обход: static поле, локальная переменная на стеке, регистр CPU, GC handle, finalize queue. Как GC обходит граф — в [[Garbage Collection]].

Пример: static поле → `ConcurrentDictionary` → узел словаря → `PriceQuote`. Починить утечку значит разрезать одно звено такой цепочки.

Частые источники (DI-случаи подробно — в [[Dependency Injection]]):

| Источник | Кто держит объект | Как разрезать звено |
|---|---|---|
| Подписка на событие | делегат в издателе | `-=` с method group в `Dispose` |
| Lambda у долгоживущего объекта (static событие, поле singleton с `Timer`) | делегат → closure → `this` | не отдавать lambda с захватом `this` долгоживущему объекту; `static` lambda запрещает такой захват при компиляции |
| Linked `CancellationTokenSource` | регистрация на исходном token | `using` или `Dispose` |
| Static коллекция или кэш | static поле, это root | лимит размера и срок жизни записи |
| Transient `IDisposable` из root provider | DI-контейнер, до остановки приложения | resolve из scope |
| Незакрытый ресурс | native memory вне кучи GC, GC её не освобождает | `using` / `Dispose` |

## Leak or Growth

Память сервиса после релиза выросла с 400 MB до 1.5 GB. Это утечка или GC просто держит больше памяти?

Не каждый рост памяти — утечка. Server GC без DATAS (.NET 8 или DATAS выключен) может растить кучу и не обязательно уменьшает её, когда нагрузка спадает. С .NET 9 по умолчанию включён DATAS, режим Server GC, который подстраивает размер кучи под нагрузку и уменьшает её при спаде.

Утечку выдаёт «пол» памяти. Как его увидеть:

1. Full GC — сборка gen 2, она собирает все поколения.
2. После неё в куче остаются только достижимые объекты.
3. Размер кучи после full GC и есть пол.
4. При утечке GC запускает gen 2 сборки, но не может освободить то, на что есть ссылки, и пол растёт со временем. На графике пила памяти поднимается вместе с полом и не выравнивается.

При расследовании документация советует вызвать blocking `GC.Collect()` и смотреть размер кучи после него. В проде `GC.Collect` явно не вызывают.

Дальше важно понять, какая память течёт:

- растёт куча GC (`dotnet.gc.last_collection.heap.size`, память managed-объектов) → managed утечка, ищем в куче;
- куча GC стоит, а растёт working set (страницы процесса, которые сейчас лежат в RAM) → ищем вне кучи GC; чаще всего это native memory объектов без `Dispose`. Её освобождает `Dispose`, а `SafeHandle` или финализатор — только запасной путь. Механика — в [[IDisposable and Finalizers]].

В Kubernetes утечка выглядит как рестарты пода: процесс превысил memory limit, контейнер убивают со статусом `OOMKilled`, kubelet его перезапускает. Куча GC в контейнере по умолчанию ограничена 75% лимита, поэтому managed-утечка может раньше закончиться `OutOfMemoryException`. Рестарт прячет утечку, но не чинит её. Лимиты кучи — в [[GC Tuning]].

## Events and Lambdas

Подписка на событие держит объект в памяти: кто кого держит?

Делегат хранит target, объект, у которого он вызывает метод ([[Delegates and Events]]). После `publisher.Event += subscriber.Handler` делегат лежит в издателе и ссылается на подписчика. Пока издатель держит эту ссылку, GC не соберёт подписчика. Подписчик на издателя не ссылается.

- издатель живёт меньше подписчика → безопасно, ссылка умрёт вместе с издателем;
- издатель живёт дольше подписчика → подписчик живёт столько же, сколько издатель;
- static событие хуже всего: static поле — root, и подписчик живёт до отписки.

В сервисе заказов singleton `CurrencyRates` публикует `RatesChanged`, а scoped `CheckoutService` на него подписывается и отписывается в `Dispose`. С lambda отписка не срабатывает.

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

Внутри `WeakReference<T>` — GC handle типа `Weak`, который GC обнуляет при сборке объекта.

Цена weak references:

- каждый `WeakReference` — отдельный объект плюс GC handle; для маленького объекта ссылка весит столько же или больше;
- объект может исчезнуть между двумя строками кода, поэтому результат `TryGetTarget` проверяют каждый раз;
- если на слушателя ссылается только `OrderDashboardHub`, GC соберёт его почти сразу.

## Finding the Leak

Под растёт до лимита памяти: как найти, какой объект течёт и кто его держит?

1. **Подтвердить рост и его вид.** `dotnet-counters` показывает кучу GC и working set рядом: на .NET 9+ это метрики `dotnet.gc.last_collection.heap.size` и `dotnet.process.memory.working_set`, на .NET 8 и ниже — counters `gc-heap-size` и `working-set`.
2. **Найти растущий тип.** Два `dotnet-gcdump collect` с интервалом, затем `dotnet-gcdump report` печатает статистику по типам. Растущий тип — тот, чей Count увеличивается с нагрузкой. `collect` запускает полную gen 2 сборку.
3. **Снять полный дамп, если нужен конкретный экземпляр.** `dotnet-dump collect` по умолчанию снимает дамп типа `Full`, всю память процесса. `dotnet-dump analyze` открывает оболочку с командами SOS, расширения отладчика .NET для разбора кучи.
4. **Пройти от типа к root.** `dumpheap -stat` выводит типы с числом экземпляров, `dumpheap -mt <MT>` — адреса экземпляров одного типа (MT, method table — описание типа в runtime), `gcroot <address>` — цепочку ссылок от root до объекта. Разбор вывода SOS — в [[Memory Dumps]].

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

Вывод `gcroot` начинается с root: `HandleTable:` или `Thread <id>:`. Ниже идут строки `-> <адрес> <тип>`, по одной на звено, до вашего объекта. Это и есть retention path. В нём ищут первое звено из своего кода, которое не должно держать объект.

Full дамп дороже gcdump. В нём вся память процесса, поэтому он может содержать чувствительные данные. В контейнере с memory limit его сбор может подгрузить столько памяти, что контейнер убьют. Поэтому сначала смотрят gcdump.

Снимайте дамп, когда куча уже заметно выросла. В дампе сразу после старта растущий тип теряется среди обычных объектов.

## Pitfalls & Trade-offs

1. **Кэш на `WeakReference`.** Кэш цен растёт, и кто-то «чинит» его, храня значения через `WeakReference<PriceQuote>`. Объект, на который остались только weak references, GC может собрать при любой сборке. Попадания в кэш становятся непредсказуемыми. Выигрыш: нет утечки. Цена: кэш перестаёт кэшировать. Документация предлагает вместо weak references политику кэширования, например лимит размера и срок жизни записи.

   ```csharp
   // ❌ BAD: GC очищает такой «кэш» когда захочет
   private readonly ConcurrentDictionary<string, WeakReference<PriceQuote>> _quotes = new();
   ```

2. **Linked `CancellationTokenSource` без `Dispose`.** Как это течёт:

   1. Каждый запрос `Checkout` создаёт linked-источник из token запроса и `ApplicationStopping`.
   2. Linked-источник регистрирует себя на обоих token.
   3. Запрос завершается, `Dispose` не вызван, регистрация на `ApplicationStopping` остаётся.
   4. `ApplicationStopping` срабатывает только при остановке хоста. Регистрации копятся до неё: один запрос — одна лишняя.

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

3. **`dotnet-gcdump collect` на проде с большой кучей.** Под держит кучу в несколько GB, и дамп снимают в час пик. Сборка gen 2, нужная для обхода кучи, может надолго приостановить runtime, и тем вероятнее, чем больше куча. Документация прямо не советует запускать `collect` в чувствительной к производительности среде с большой кучей. Ещё буфер событий в самом сервисе может вырасти до 256 MB. Выигрыш: Count по типам и корни без Full дампа со всей памятью процесса. Цена: пауза runtime, поэтому дамп снимают с одного инстанса, выведенного из балансировки, или в спокойное время.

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
- у `SizeLimit` нет единиц, размер записи задаёт ваш код, и запись без `Size` даёт `InvalidOperationException`. Запись, которая не влезает в лимит, не кэшируется;
- кэш отдельный, а не общий `IMemoryCache` из DI: лимит на общем кэше заставит указывать `Size` и чужие библиотеки.

Симптом после исправления: пол после full GC стоит на месте, рестарты по `OOMKilled` прекратились. Цена: промахи кэша для редких клиентов и повторный расчёт их цен.

## Questions

> [!qard]- Как может течь память в языке с GC?
> GC собирает только то, до чего нельзя дойти от root. Ненужный объект, на который ещё ссылается живой код, для него не мусор.
> Частые причины: подписка на событие singleton, static кэш без лимита, lambda или callback `Timer` в поле долгоживущего объекта, transient `IDisposable` из root DI-провайдера. Отдельный случай — native memory без `Dispose`: GC её не освобождает.
> Чинят всегда одинаково: находят цепочку ссылок и убирают звено, которое не должно держать объект.

> [!qard]- Как отличить утечку памяти от того, что сервис просто держит много памяти?
> Смотрят на минимум после full GC: после него в куче только достижимые объекты. При утечке этот минимум растёт от сборки к сборке.
> Server GC без DATAS (.NET 8 или DATAS выключен) может агрессивно растить кучу и не отдавать её после пика, так что высокая память сама по себе не утечка. С DATAS (по умолчанию с .NET 9) куча уменьшается при спаде нагрузки.
> Дальше делят: растёт куча GC → managed утечка; куча стоит, растёт working set → ищут вне кучи GC, чаще всего native memory объектов без `Dispose`.

> [!qard]- Подписка на событие держит объект в памяти: кто кого держит, и почему `-=` с lambda не помогает?
> Издатель держит подписчика: делегат события хранит target, то есть подписчика. Опасно, когда издатель живёт дольше, например singleton и scoped подписчик. В `gcroot` такой путь от root идёт через делегат события.
> `-=` ищет делегат с тем же target и тем же методом. Каждая lambda компилируется в свой метод, поэтому вторая такая же lambda не равна первой, и подписка остаётся.
> Решение: method group или lambda, сохранённая в поле, и отписка в `Dispose`.

> [!qard]- Что такое `WeakReference`, и почему на нём не строят кэш?
> Ссылка, которую GC не учитывает: если остались только weak references, объект можно собрать. Читают через `TryGetTarget`, `false` значит объекта уже нет.
> Для кэша не годится: объект может исчезнуть при любой сборке, и попадания становятся случайными. Нужен кэш с лимитом размера и сроком жизни записей.

> [!qard]- Как по дампу процесса найти, кто держит объект?
> `dotnet-dump collect`, затем `dotnet-dump analyze`. В оболочке: `dumpheap -stat` (растущий тип по Count), `dumpheap -mt <MT>` (адреса экземпляров), `gcroot <address>` (цепочка от root до объекта).
> В цепочке ищут первое звено из своего кода, которое не должно держать объект.
> Компромисс: Full дамп несёт всю память процесса с возможными секретами а в контейнере с memory limit его сбор может привести к тому, что контейнер убьют. Два `dotnet-gcdump` дешевле, но их `collect` делает full GC и на большой куче надолго приостанавливает runtime.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — тема целиком и порядок чтения.
- [[Garbage Collection]] — roots, поколения, Server GC и DATAS, метрики GC.
- [[IDisposable and Finalizers]] — Dispose pattern, финализаторы, finalization queue, resurrection.
- [[Memory Dumps]] — виды дампов, `dotnet-gcdump` против `dotnet-dump`, команды SOS.
- [[GC Tuning]] — лимит кучи в контейнере и настройки GC.
- [[Dependency Injection]] — captive dependency и transient `IDisposable` из root provider.
- [[Delegates and Events]] — как устроены делегаты и события.
- [[Generic Host]] — `IHostApplicationLifetime` и остановка хоста.

## References

- Microsoft Learn — Debug a memory leak in .NET: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-memory-leak
- Microsoft Learn — Memory management and patterns in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/memory
- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — Dynamic adaptation to application sizes (DATAS): https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/datas
- Microsoft Learn — Runtime configuration options for garbage collection: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/garbage-collector
- Microsoft Learn — Implement a Dispose method: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-dispose
- Microsoft Learn — dotnet-counters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters
- Microsoft Learn — .NET runtime metrics: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/built-in-metrics-runtime
- Microsoft Learn — Well-known EventCounters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/available-counters
- Microsoft Learn — dotnet-gcdump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-gcdump
- Microsoft Learn — dotnet-dump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-dump
- Microsoft Learn — Dumps: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dumps
- Microsoft Learn — How to subscribe to and unsubscribe from events: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/events/how-to-subscribe-to-and-unsubscribe-from-events
- Microsoft Learn — Delegate.Equals: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.equals
- Microsoft Learn — Delegate.Target: https://learn.microsoft.com/en-us/dotnet/api/system.delegate.target
- Microsoft Learn — Lambda expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions
- Microsoft Learn — System.Threading.Timer: https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer
- Microsoft Learn — CancellationTokenSource.CreateLinkedTokenSource: https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.createlinkedtokensource
- Microsoft Learn — IHostApplicationLifetime.ApplicationStopping: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.hosting.ihostapplicationlifetime.applicationstopping
- Microsoft Learn — Weak references: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/weak-references
- Microsoft Learn — WeakReference<T>: https://learn.microsoft.com/en-us/dotnet/api/system.weakreference-1
- Microsoft Learn — GCHandleType: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.gchandletype
- Microsoft Learn — Cache in-memory in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/caching/memory
- Microsoft Learn — Dependency injection guidelines: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines
- Kubernetes — Assign Memory Resources to Containers and Pods: https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/
- .NET Blog — Collecting and analyzing memory dumps: https://devblogs.microsoft.com/dotnet/collecting-and-analyzing-memory-dumps/
- dotnet/runtime — CancellationTokenSource.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/CancellationTokenSource.cs
- dotnet/runtime — WeakReference.T.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/WeakReference.T.cs
- dotnet/runtime — MemoryCache.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Caching.Memory/src/MemoryCache.cs
