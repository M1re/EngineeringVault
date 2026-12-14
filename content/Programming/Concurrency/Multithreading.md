---
publish: true
title: Multithreading
created: 2026-11-12
modified: 2026-12-14T16:20:28.174Z
published: 2026-12-14T16:20:28.174Z
tags:
  - concurrency
  - multithreading
  - parallelism
  - thread-safety
summary: "Несколько потоков одного процесса работают над общей памятью: это даёт concurrency и parallelism, но общее изменяемое состояние нужно защищать. Заметка — карта: какая проблема, какой инструмент, где подробно."
status: done
order: 1
---

> [!summary]
> Multithreading — несколько потоков внутри одного процесса, которые видят одну и ту же память. На нём стоят и concurrency (много задач «в работе» сразу), и parallelism (много задач выполняются в один момент на разных ядрах).
> Общая изменяемая память — источник гонок и deadlock-ов. Заметка — карта: какая проблема, какой инструмент и в какой заметке это разобрано подробно.

## Concurrency vs Parallelism

**На одноядерной машине бывает concurrency? А parallelism?**

Concurrency — да, parallelism — нет. Rob Pike формулирует так: concurrency — это умение _иметь дело_ со многими вещами сразу, parallelism — _делать_ много вещей одновременно.

- **Concurrency** — несколько задач находятся «в работе» одновременно, а планировщик чередует их. На одном ядре они выполняются по очереди, кусочками.
- **Parallelism** — несколько задач выполняются в один и тот же момент на разных ядрах. Одновременно выполняется не больше потоков, чем в машине процессоров.

Аналогия: один повар, пока жарится яичница, режет хлеб для тоста, потом возвращается к сковороде. Это concurrency. Второй повар у второй плиты — parallelism.

Когда time slice потока истёк и готов другой поток того же или более высокого приоритета, появился поток с более высоким приоритетом или поток сам ушёл ждать, ОС делает **context switch**. Windows сохраняет регистры потока (включая указатель стека), ставит поток в конец очереди готовых потоков его приоритета, берёт первый поток из самой приоритетной непустой очереди и восстанавливает его регистры. Так потоки одного приоритета ходят по очереди.

| | Concurrency | Parallelism |
|---|---|---|
| Нужно ядер | одно достаточно | минимум два |
| Решает | много ожиданий сразу (база, HTTP) | одно тяжёлое вычисление |
| Инструмент в .NET | `async` / `await` | `Parallel.For/ForEach`, PLINQ |
| Цена | координация доступа к общим данным | накладные расходы + последовательная часть работы |

Инструмент выбирают по одному вопросу: пока операция идёт, работает ли поток?

- **I/O-bound** (база, HTTP): поток просто ждёт. Нужна concurrency через `async`, подробно — в [[Async and Await|Asynchronous Execution]]. Вместо ожидания поток берёт другой запрос, поэтому небольшой пул потоков обслуживает тысячи одновременных запросов к магазину.
- **CPU-bound** (расчёты, генерация отчёта): поток считает. Нужен parallelism — например, ночной пересчёт цен миллиона товаров раскладывают по ядрам через `Parallel`. Подробно — в [[Parallel Programming]].

## Threads and Shared Memory

**Что общего у потоков одного процесса и что у каждого своё?**

**Thread** — единица, которой ОС выделяет процессорное время; в одном процессе работает один или несколько потоков. Все потоки процесса делят его адресное пространство и ресурсы.

- **Своё у каждого потока:** стек (локальные переменные, frame-ы вызовов) и регистры.
- **Общее:** куча и `static`-поля, потому что адресное пространство одно. Любой объект, до которого дотягиваются два потока, — общий.

Локальная переменная тоже может стать общей. Если её захватила lambda, переменная живёт в closure-объекте в куче, пока жив делегат, и все, кто вызывает делегат, работают с одной переменной. Подробно — в [[Lambdas and Closures]].

В ASP.NET Core код приложения выполняется на обычных потоках Thread Pool — наборе переиспользуемых потоков процесса ([[Threads and the Thread Pool|Thread Pool]]). Singleton и `static`-поле одни на все запросы, поэтому их одновременно трогают много потоков.

## Shared Mutable State

**Два потока одновременно резервируют последний товар на складе. Почему продаются оба?**

Потому что проверка остатка и списание — два отдельных шага, и между ними успевает влезть второй поток.

**Race condition** — результат зависит от того, в каком порядке потоки выполнили свои шаги. Возникает на **shared mutable state** — поле, которое читают и пишут несколько потоков. Две классические формы:

- **Read-modify-write.** `count++` читает, изменяет и записывает; спецификация C# не гарантирует, что это атомарно. Запись одного потока затирает увеличение от другого.
- **Check-then-act.** «Если товар есть — списать». Оба потока проверили, оба увидели 1, оба списали.

Резервирование на складе — check-then-act в чистом виде:

```csharp
// ❌ BAD: проверка и списание не защищены
public bool TryReserve(int productId)
{
    if (_stock[productId] > 0)   // Поток A прочитал 1. Поток B тоже прочитал 1.
    {
        _stock[productId]--;     // A записал 0. B прочитал уже 0 и записал −1.
        return true;             // Оба вернули true: остаток −1, товар продан дважды.
    }
    return false;
}

// ✅ GOOD: проверка и списание — один неделимый шаг под lock (_sync — private readonly object)
public bool TryReserve(int productId)
{
    lock (_sync)
    {
        if (_stock[productId] == 0) return false;
        _stock[productId]--;
        return true;
    }
}
```

`lock` пропускает в блок не больше одного потока, остальные ждут.

В тестах гонка почти не видна: окно между чтением и записью короткое. Под нагрузкой на многих ядрах — регулярно.

Вторая проблема — **visibility**. JIT может прочитать флаг остановки один раз до цикла, и цикл так и не увидит `true`; для остановки лучше `CancellationToken`. `volatile` запрещает часть таких оптимизаций, но не делает `++` атомарным и не предотвращает гонки; Microsoft советует `Interlocked` или `lock`. Подробно — в [[Memory Model and volatile]].

У `lock` своя цена. Два потока берут два lock в разном порядке, и каждый вечно ждёт lock другого — это **deadlock**, разбор в [[Deadlocks]]. Полный разбор гонок — в [[Race Conditions]].

## Choosing a Tool

**`lock`, `Interlocked`, `SemaphoreSlim`, `ConcurrentDictionary`, `Channel` — что брать для какой задачи?**

Сначала убрать общее состояние, потом защитить остаток самым маленьким инструментом, который его покрывает.

1. **Убрать общее.** Объект на запрос вместо поля в singleton. Неизменяемый snapshot вместо изменяемой коллекции ([[Immutable Collections]]). Сообщения через очередь вместо общего поля ([[Channels]]). Нет общего изменяемого состояния — нечего защищать.
2. **Защитить остаток.** Одна переменная — `Interlocked`: он увеличивает и сохраняет значение одной атомарной операцией. Блок кода — `lock`. Блок с `await` внутри — `SemaphoreSlim.WaitAsync`, потому что `lock` привязан к потоку, а после `await` метод может продолжиться на другом — компилятор это запрещает (CS1996).
3. **Помнить границу процесса.** `lock` и `SemaphoreSlim` координируют потоки одного процесса. Два экземпляра сервиса за балансировщиком снова продадут последний товар дважды. Там решает база (условный `UPDATE ... WHERE stock > 0`, optimistic concurrency) или distributed lock.

Карта задач и инструментов:

| Задача | Инструмент | Подробно |
|---|---|---|
| счётчик, сумма | `Interlocked` | [[Locks and Synchronization]] |
| проверить и обновить несколько полей | `lock`; объект `System.Threading.Lock` (.NET 9+) | [[Locks and Synchronization]] |
| async-секция, лимит вызовов | `SemaphoreSlim.WaitAsync` | [[Locks and Synchronization]] |
| кэш, словарь в singleton | `ConcurrentDictionary` | [[Concurrent Collections]] |
| очередь работы producer/consumer | `Channel<T>`; bounded даёт back-pressure: producer ждёт, пока в очереди есть место | [[Channels]] |
| CPU-работа по коллекции | `Parallel.ForEach` / PLINQ | [[Parallel Programming]] |
| много I/O-вызовов с лимитом | `Parallel.ForEachAsync` (.NET 6+), по умолчанию `ProcessorCount` одновременно; `Task.WhenAll` — без лимита | [[Parallel Programming]], [[Async and Await\|Asynchronous Execution]] |

Потокобезопасный вызов не делает атомарной последовательность вызовов: `ContainsKey`, а затем индексатор у `ConcurrentDictionary` — снова check-then-act.

## Pitfalls & Trade-offs

1. **Shared mutable state в singleton или `static`.** Каждый запрос идёт на своём потоке, а объект у всех один:
   ```csharp
   builder.Services.AddSingleton<PriceCache>();   // внутри Dictionary<int, decimal> и int _hits
   ```
   `_hits++` теряет обновления, а `Dictionary` выдерживает нескольких reader-ов, только пока его никто не меняет. Исправление — убрать общее состояние, взять concurrent-тип или `lock`.
2. **Ложное чувство безопасности.** Код на `ConcurrentDictionary` проходит ревью как потокобезопасный, хотя `TryGetValue` и запись после него — две операции, между которыми влезает другой запрос. `lock` вокруг резервирования проходит все тесты на одном экземпляре и ломается, когда сервис масштабируют до двух.
3. **Больше потоков ≠ быстрее.** `Parallel.ForEach` поверх HTTP-вызовов держит потоки на ожидании. Внутри запроса ASP.NET Core он берёт потоки из того же пула, что обслуживает запросы: и TPL, и код запросов работают на потоках пула. Каждый поток цикла — минус один поток для других запросов. Microsoft советует не ждать долгую работу внутри HTTP-запроса, а выносить её в background service или из процесса.
4. **Trade-offs.**
   - `lock` покупает простоту и защиту блока любого размера ценой заблокированных потоков.
   - `Interlocked` покупает атомарность без блокировки ценой того, что покрывает одну переменную.
   - Concurrent-коллекции покупают атомарность каждого вызова ценой памяти и отсутствия атомарности между вызовами.
   - Bounded `Channel` покупает back-pressure ценой замедления producer-ов.

## In Production

Распродажа. `PriceCache` — singleton, который лениво заполняет обычный `Dictionary<int, decimal>` из потоков запросов:

```csharp
// ❌ BAD: несколько потоков одновременно пишут в обычный Dictionary
public decimal GetPrice(int productId)
{
    if (!_prices.TryGetValue(productId, out decimal price))
        _prices[productId] = price = _priceRepository.Load(productId);   // параллельная вставка портит структуру
    return price;
}

// ✅ GOOD: потокобезопасный словарь, загрузка из базы — один раз на ключ
private readonly ConcurrentDictionary<int, Lazy<decimal>> _prices = new();

public decimal GetPrice(int productId) =>
    _prices.GetOrAdd(productId, id => new Lazy<decimal>(() => _priceRepository.Load(id))).Value;
```

Без синхронизации параллельная вставка может замкнуть внутреннюю цепочку элементов в кольцо. В текущем .NET `Dictionary` находит такое кольцо и бросает `InvalidOperationException` («Operations that change non-concurrent collections must have exclusive access.») вместо бесконечного цикла. Это обнаружение, а не защита: потерянные записи и неверные значения исключения не дают.

Симптом в текущем .NET: под нагрузкой распродажи `GetPrice` начинает бросать `InvalidOperationException`, и часть запросов к каталогу падает с ошибкой.

> [!warning] Unverified
> Классический симптом без этой проверки — бесконечный цикл: 100% CPU, висящие запросы, потоки внутри методов `Dictionary` в дампе. Документация этого не описывает.

Исправление — `ConcurrentDictionary.GetOrAdd`; его фабрика под гонкой может выполниться несколько раз, поэтому в словаре лежит `Lazy<T>` (подробно — в [[Concurrent Collections]]).

Цена: `Lazy` по умолчанию кэширует исключение фабрики — одна ошибка базы навсегда «отравит» ключ. При ошибке удаляйте запись (`TryRemove`) или берите кэш с истечением: на распродаже цены меняются.

## Questions

> [!qard]- Чем concurrency отличается от parallelism? Возможны ли они на одном ядре?
> Concurrency — много задач в работе одновременно, parallelism — много задач выполняются в один момент. На одном ядре concurrency есть, parallelism нет.
> ОС переключает потоки по time slice-ам, поэтому на одном ядре задачи чередуются; одновременно выполняется не больше потоков, чем процессоров.
> В .NET: I/O-bound — `async`, CPU-bound — `Parallel`/PLINQ. Перепутать — значит держать потоки на ожидании или не ускорить вычисление.

> [!qard]- Что потоки одного процесса делят, а что у каждого своё?
> У каждого потока свой стек и регистры; куча и `static`-поля общие, потому что адресное пространство процесса одно.
> Ловушка — захваченная lambda локальная переменная: она переезжает в closure-объект в куче и становится общей для всех, кто вызывает делегат.
> В ASP.NET Core запросы идут на потоках пула, так что поле singleton-сервиса — shared mutable state по определению.

> [!qard]- Почему `_count++` из нескольких потоков теряет обновления, и как это исправить?
> `++` — read-modify-write, и спецификация C# не гарантирует его атомарности. Два потока прочитали одно значение, оба записали «+1» — одно увеличение пропало.
> Для одной переменной — `Interlocked.Increment(ref _count)`: атомарно, без блокировки, возвращает новое значение. Если надо согласованно менять несколько полей — `lock`.
> `volatile` не помогает: он не делает `++` атомарным.

> [!qard]- Как выбрать между `lock`, `Interlocked`, `SemaphoreSlim` и concurrent-коллекцией?
> Брать самый маленький инструмент, который покрывает защищаемое: одно число — `Interlocked`, блок — `lock`, блок с `await` — `SemaphoreSlim` (`lock` привязан к потоку, а после `await` метод может продолжиться на другом — CS1996), общий словарь — `ConcurrentDictionary`.
> Ещё лучше — вообще не делить состояние: объект на запрос, неизменяемый snapshot, канал.
> Если экземпляров сервиса несколько, ни один из них не поможет: согласованность держит база или distributed lock.

> [!qard]- `Parallel.ForEach`, `Task.WhenAll` или `Parallel.ForEachAsync` — что выбрать для какой работы?
> `Parallel.ForEach` — CPU-работа по большой коллекции; блокирует вызывающий поток до конца. `Task.WhenAll` — несколько независимых async-вызовов. `Parallel.ForEachAsync` — много I/O-вызовов с лимитом одновременности (по умолчанию `ProcessorCount`).
> `Parallel.ForEach` поверх I/O держит потоки на ожидании, а `WhenAll` по десяти тысячам элементов без лимита перегрузит внешний сервис.
> Дешёвая CPU-работа может не окупить накладные расходы на partitioning и координацию, поэтому параллельный вариант всегда измеряют.

## Related

- [[Async and Await|Asynchronous Execution]] — concurrency для I/O-bound работы: `async`/`await`, deadlock на `.Result`, starvation.
- [[Threads and the Thread Pool|Thread Pool]] — потоки пула, очереди, work-stealing, рост пула.
- [[Race Conditions]] — lost updates и check-then-act: как их увидеть и исправить.
- [[Locks and Synchronization]] — `lock`/`Monitor`, `System.Threading.Lock`, `Interlocked`, `SemaphoreSlim`, `ReaderWriterLockSlim`.
- [[Deadlocks]] — условия, порядок блокировок, таймауты, поиск deadlock в дампе.
- [[Concurrent Collections]] — `ConcurrentDictionary`, `ConcurrentQueue`, `BlockingCollection`: что атомарно, а что нет.
- [[Channels]] — асинхронная очередь producer/consumer с back-pressure.
- [[Parallel Programming]] — `Parallel.For/ForEach`, PLINQ, `Parallel.ForEachAsync`.
- [[Memory Model and volatile]] — перестановки, видимость, `volatile`, `Volatile.Read/Write`.
- [[Thread Pool Starvation]] — блокирующие вызовы под нагрузкой.
- [[SynchronizationContext and ConfigureAwait]] — где продолжается метод после `await`.
- [[Lambdas and Closures]] — захваченные переменные живут в куче и становятся общими.
- [[Immutable Collections]] — неизменяемые snapshot-ы вместо общего изменяемого состояния.

## References

- [Rob Pike — Concurrency is not Parallelism (slides)](https://go.dev/talks/2012/waza.slide) и [Go blog: the talk](https://go.dev/blog/waza-talk). Различие concurrency и parallelism.
- [Asynchronous programming scenarios (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios). Выбор между I/O-bound и CPU-bound, измерение накладных расходов.
- [Task Parallel Library (TPL)](https://learn.microsoft.com/en-us/dotnet/standard/parallel-programming/task-parallel-library-tpl). Data и task parallelism в .NET.
- [Threads and threading (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/threads-and-threading). Поток, общее адресное пространство, контекст потока, TPL на потоках пула.
- [About processes and threads (Win32)](https://learn.microsoft.com/en-us/windows/win32/procthread/about-processes-and-threads), [Multitasking](https://learn.microsoft.com/en-us/windows/win32/procthread/multitasking) и [Context switches](https://learn.microsoft.com/en-us/windows/win32/procthread/context-switches). Time slice, переключение контекста.
- [The managed thread pool](https://learn.microsoft.com/en-us/dotnet/standard/threading/the-managed-thread-pool). Что выполняется в пуле.
- [Lambda expressions (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions). Захваченные переменные и closure-объект.
- [ConfigureAwait FAQ](https://devblogs.microsoft.com/dotnet/configureawait-faq/). `SynchronizationContext` в ASP.NET Core.
- [C# specification: Variables (atomicity of variable references)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/variables). Read-modify-write не атомарен.
- [Interlocked.Increment](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked.increment) и [volatile (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/volatile). Атомарный инкремент, пределы `volatile`.
- [lock statement (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock) и [Async/await compiler errors: CS1996](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors). `lock`, `System.Threading.Lock`, `await` внутри `lock`.
- [Overview of synchronization primitives](https://learn.microsoft.com/en-us/dotnet/standard/threading/overview-of-synchronization-primitives) и [SemaphoreSlim](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim). `Interlocked`, граница процесса у лёгких примитивов.
- [Thread-safe collections](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/), [Dictionary\<TKey,TValue>](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2) и [исходник Dictionary.cs (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/Dictionary.cs). Потокобезопасность коллекций и защита от кольца в цепочке.
- [ConcurrentDictionary.GetOrAdd](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd). Фабрика вне lock.
- [Channels (.NET)](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels). Bounded-каналы и back-pressure.
- [Parallel.ForEachAsync](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.parallel.foreachasync). Лимит параллелизма по умолчанию.
- [ASP.NET Core best practices](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices). Пул потоков в ASP.NET Core, async под нагрузкой, долгая работа вне запроса.
