---
publish: true
title: Garbage Collection
created: 2026-07-09
modified: 2026-12-14T16:20:28.544Z
published: 2026-12-14T16:20:28.544Z
tags:
  - garbage-collection
  - memory-management
  - latency
summary: "Как .NET GC находит мусор, поколения и LOH, Workstation vs Server GC, card tables, pinning и POH, latency modes и метрики: как найти и убрать паузы GC."
status: done
order: 3
prereqs:
  - "[[Stack vs Heap]]"
---

> [!summary]
> GC освобождает объекты, до которых не дойти от roots; поколения делают частую сборку дешёвой.
> Аллокация почти бесплатна, а частота и длительность сборок зависят от объёма аллокаций и выживших объектов. Поэтому паузы лечат временем жизни объектов и объёмом аллокаций, а не настройками.
> Главное — доказать по метрикам, что p99 портит именно GC.

## Roots and Reachability

Как GC понимает, что объект больше не нужен?

`Root` — ссылка на объект, которая лежит вне кучи: локальная переменная на стеке или в регистре CPU, static поле, GC handle (ссылка, которую держит сам runtime), очередь финализации.

Сборку запускают: аллокации превысили порог (allocation budget), системе не хватает физической памяти или код вызвал `GC.Collect`.

Blocking сборка идёт так:

1. Runtime останавливает все managed-потоки, кроме того, который запустил сборку.
2. GC выбирает, какое поколение собирать.
3. Mark: всё, до чего GC дошёл по ссылкам от roots, живое.
4. Plan: GC решает, делать ли compaction кучи. Это выгодно, только если мёртвых объектов много.
5. С compaction — relocate (обновить ссылки) и compact (сдвинуть живые вплотную). Без compaction — sweep: место мёртвых становится свободными блоками.
6. Потоки продолжают работу.

GC ищет достижимые объекты, а не считает ссылки. Поэтому два объекта, которые ссылаются только друг на друга, — мусор: от roots до них не дойти.

## Generations and the LOH

Зачем GC поколения, и почему большой массив живёт по другим правилам?

Куча делится на gen 0 (новые объекты), gen 1 (буфер) и gen 2 (долгоживущие). Объект, переживший сборку, переходит в следующее поколение. Из gen 2 дальше некуда.

Большинство объектов умирает в gen 0, поэтому частая сборка gen 0 дешёвая. Сборка поколения захватывает и все младшие, и сборка gen 2 (full GC) обходит всю кучу.

`Order` одного запроса умирает в gen 0, а singleton-каталог цен сидит в gen 2.

Объекты от 85 000 байт, обычно массивы, попадают в Large Object Heap (LOH). LOH собирается только с gen 2 и обычно обходится без compaction (sweep), поэтому фрагментируется.

```mermaid
flowchart LR
    N[Новый объект] -->|меньше 85 000 байт| G0[gen 0]
    N -->|от 85 000 байт| LOH["LOH (Large Object Heap)"]
    G0 -->|умер| X0[Освобождён сборкой gen 0]
    G0 -->|пережил сборку gen 0| G1[gen 1]
    G1 -->|умер| X1[Освобождён сборкой gen 1]
    G1 -->|пережил сборку gen 1| G2[gen 2]
    G2 -->|умер| X2["Освобождает только сборка gen 2 (full GC)"]
    LOH -->|умер| X3[Освобождён сборкой gen 2]
```

## Allocation and Survival

Почему аллокация дешёвая, а сборка дорогая?

Runtime выделяет объект, сдвигая указатель на его размер (bump-pointer allocation). Искать свободный блок не нужно, поэтому аллокация почти так же быстра, как на стеке.

`Allocation budget` — сколько памяти можно выделить в поколении до его сборки. Runtime подстраивает бюджет на ходу, а исчерпанный бюджет запускает сборку: так начинается большинство сборок.

Частота и длительность сборок зависят от объёма аллокаций и выжившей памяти. Аллокации задают, как часто идут сборки. Выжившие задают цену каждой: GC обходит и двигает только живые объекты.

Отсюда правило: объект должен либо умереть молодым, либо жить долго. Объект среднего срока жизни успевает переехать в gen 2, а там его освобождает только full GC.

## Workstation vs Server GC

Почему ASP.NET Core-сервис занимает больше памяти, чем консольная утилита с тем же кодом?

| | Workstation | Server |
|---|---|---|
| Для чего | клиентские приложения | серверы, которым нужен throughput |
| Кучи | одна | до одной кучи на логический CPU; с .NET 9 DATAS подстраивает их число |
| Кто собирает | blocking сборку — поток приложения, который её запустил; фоновую — один выделенный поток | выделенные GC-потоки, кучи собираются одновременно |
| По умолчанию | standalone-приложения: консоль, desktop. В хосте режим выбирает хост | ASP.NET Core |

Почему ASP.NET Core-сервис занимает больше памяти: Server GC задаёт allocation budget по throughput, а не по размеру приложения. На машине с большим числом ядер и памяти куча дорастает до гораздо большего размера, а при спаде нагрузки уменьшается неохотно.

На машине с одним логическим CPU всегда работает Workstation GC.

Background GC включён по умолчанию в обоих режимах. Он собирает gen 2 на выделенных потоках, в основном параллельно с приложением. Короткие паузы остаются: в начале сборки и в конце mark. Сборки gen 0 и gen 1 всё равно останавливают все managed-потоки.

Режим включают свойством `ServerGarbageCollection` в csproj, ключом `System.GC.Server` в runtimeconfig.json или переменной `DOTNET_gcServer`.

Компромисс: Server GC даёт throughput и платит памятью. Если CPU загружен слабо или на машине много контейнерных приложений, Workstation может оказаться лучше. Лимиты контейнера и DATAS — в [[GC Tuning]].

## Card Tables

Как собрать только gen 0, если на молодой объект ссылается объект из gen 2?

Сборка gen 0 не перепроверяет gen 1 и gen 2. Если единственная ссылка на новый `PriceEntry` лежит в singleton `PriceCatalog` из gen 2, mark от roots до неё не дойдёт, и GC освободил бы живой объект.

Поэтому каждую запись ссылки в поле JIT пропускает через write barrier. Если записанный объект молодой, barrier помечает как dirty карту (card) — флаг участка памяти фиксированного размера в `card table`. При сборке gen 0 или gen 1 GC проверяет объекты на dirty-картах остальной кучи как дополнительные roots.

Запись, которая пачкает карту:

```csharp
public sealed record PriceEntry(string Sku, decimal Price);

public sealed class PriceCatalog // singleton: давно лежит в gen 2
{
    private PriceEntry? _latest;

    public void Update(string sku, decimal price)
    {
        // new PriceEntry — в gen 0, PriceCatalog — в gen 2.
        // Запись ссылки идёт через write barrier: карта участка с _latest стала dirty.
        _latest = new PriceEntry(sku, price);
    }
}
```

Цена: barrier работает на каждой записи ссылки и замедляет её.

## Pinning and the POH

Почему долгие pins фрагментируют кучу, и зачем в .NET 5 появился POH?

`Pinning` — запрет GC двигать объект, пока native-код (сокет, P/Invoke) держит его адрес. `fixed` пинит объект на время блока, `GCHandle.Alloc(obj, GCHandleType.Pinned)` — до вызова `handle.Free()`.

Compaction обходит pinned-объекты, и свободное место вокруг них не сливается в один блок. Чем больше pins переживает сборки, тем выше фрагментация.

`POH` (Pinned Object Heap, .NET 5+) — отдельная куча для объектов, запиненных с создания; её объекты GC никогда не двигает. POH считается частью gen 2 и собирается вместе с ней. Массив в POH создаёт `GC.AllocateArray<T>(length, pinned: true)`.

Клиент платёжного шлюза держит буфер приёма на всё время жизни соединения:

```csharp
// ❌ BAD: обычный массив запинен, пока открыт сокет.
// handle.Free() вызывается только при закрытии соединения:
// всё это время compaction обходит буфер.
var receiveBuffer = new byte[64 * 1024];
var handle = GCHandle.Alloc(receiveBuffer, GCHandleType.Pinned);

// ✅ GOOD: массив сразу создаётся в POH и не мешает compaction gen 0/1/2
byte[] pohBuffer = GC.AllocateArray<byte>(64 * 1024, pinned: true);
```

| | SOH | LOH | POH |
|---|---|---|---|
| Что туда попадает | объекты меньше 85 000 байт | объекты от 85 000 байт | массивы из `GC.AllocateArray(..., pinned: true)` |
| Compaction | когда GC считает compaction выгодным | обычно нет, sweep | никогда, sweep |
| Когда собирается | по поколениям 0, 1, 2 | со сборками gen 2 | со сборками gen 2 |

## Latency Modes

Как убрать паузы GC из участка, где важна каждая миллисекунда, например из авторизации платежа?

`GCSettings.LatencyMode` подсказывает GC, насколько сборки могут мешать приложению. Для критичных участков:

- `LowLatency` — без сборок gen 2, ненадолго и только в Workstation GC;
- `SustainedLowLatency` — без blocking сборок gen 2 (фоновые идут), надолго, в обоих режимах, только с background GC;
- `NoGCRegion` — только для чтения: его включает `GC.TryStartNoGCRegion`, выключает `GC.EndNoGCRegion`.

`GC.TryStartNoGCRegion(totalSize)` просит не запускать GC, пока код выделяет не больше `totalSize` байт. `totalSize` должен покрыть и аллокации, которые runtime делает за приложение. Если память сразу не выделить, метод сначала делает full blocking GC, а с `disallowFullBlockingGC: true` возвращает `false`. `true` значит, что память выделена и режим включён.

Если код выделил больше `totalSize`, `GC.EndNoGCRegion` бросит `InvalidOperationException`. Регион один на процесс, поэтому повторный вызов, даже из параллельного запроса, тоже бросит `InvalidOperationException`.

Поэтому регион ставят вокруг короткого участка, который в процессе выполняет один поток, например авторизации платежа в выделенном потоке:

```csharp
if (!GC.TryStartNoGCRegion(1_000_000)) return Authorize(payment); // false: идём без региона
try { return Authorize(payment); }
finally { GC.EndNoGCRegion(); } // бросит, если код выделил больше totalSize
```

Компромисс: участок без пауз GC оплачивают ростом кучи.

## Diagnosing GC Pauses

Как понять, что p99 сервиса портит именно GC, и что чинить первым?

`p99` — задержка, в которую укладываются 99% запросов. Сначала метрики `System.Runtime` (.NET 9+):

- `dotnet.gc.pause.time` — секунды в паузах с запуска, долю времени даёт скорость роста;
- `dotnet.gc.collections` по `gc.heap.generation` — сборки по поколениям;
- `dotnet.gc.heap.total_allocated` — выделенные байты;
- `dotnet.gc.last_collection.heap.size` и `dotnet.gc.last_collection.heap.fragmentation.size` — куча и её фрагментация.

`dotnet-counters` показывает их по имени процесса; на .NET 8 и ниже — старые счётчики:

```bash
dotnet-counters monitor -n OrderService
```

Эвристики, а не правила:

- много сборок gen 2 при ровной куче → временные большие объекты в LOH или объекты среднего срока жизни;
- куча растёт без плато → утечка, разбор в [[Memory Leaks]];
- длинные паузы → много выживших объектов.

Порядок исправлений: аллоцировать меньше ([[Object Pooling]], [[Spans|Span and Memory]]), затем исправить время жизни объектов, и только потом трогать настройки из [[GC Tuning]].

## Pitfalls & Trade-offs

1. **Кэш `OrderSummary` на 2 минуты.** Под нагрузкой за 2 минуты проходит много сборок gen 0 и gen 1. Записи переживают их, оседают в gen 2 и становятся мусором там, где их подберёт только full GC. Кэш экономит запросы к базе, а платите работой full GC. Исправление: кэшировать надолго или не кэшировать совсем — и измерить, не ушла ли нагрузка в базу.

   ```csharp
   // ❌ при высоком allocation rate: summary доживает до gen 2 и умирает там
   _cache.Set(order.Id, summary, TimeSpan.FromMinutes(2));

   // ✅ если база выдерживает: summary собирается на запрос и умирает в gen 0
   return BuildSummary(order);
   ```

2. **`GC.Collect()`, «чтобы освободить память».** Кто-то вызывает его после каждого импорта заказов. Каждый вызов — немедленная blocking сборка, и все живые объекты при этом переезжают в старшее поколение. Документация ASP.NET Core: в проде не вызывайте `GC.Collect` явно, сборка в неудачный момент сильно бьёт по производительности.

   ```csharp
   await importer.ImportAsync(file, ct);
   GC.Collect(); // ❌ остановка потоков и full GC после каждого импорта
   ```

3. **Большой временный буфер на каждый запрос.** Экспорт отчёта создаёт `byte[]` на 256 KB на каждый запрос, и каждый буфер попадает в LOH. В тесте документации запросы чуть выше порога LOH давали постоянные сборки gen 2, больше CPU и примерно вдвое меньший throughput. Решение — переиспользовать буферы из пула вместо временных. `ArrayPool<T>.Shared` и его правила — в [[Object Pooling]].

4. **Latency mode включили и забыли.** `LowLatency` или `SustainedLowLatency` ставят при старте на весь процесс «для скорости». `SustainedLowLatency` не делает compaction кучи, и вместе с ней растёт фрагментация. Настройка общая для процесса, поэтому `OutOfMemoryException` может прилететь в любом потоке, который выделяет память. Режим ставят вокруг конкретного участка и потом восстанавливают.

   ```csharp
   // ❌ BAD: при старте и навсегда: gen 2 почти не собирается, память растёт
   GCSettings.LatencyMode = GCLatencyMode.LowLatency;

   // ✅ GOOD: режим только на время сверки платежей, затем прежний
   GCLatencyMode previous = GCSettings.LatencyMode;
   GCSettings.LatencyMode = GCLatencyMode.SustainedLowLatency;
   try { ReconcilePayments(batch); }
   finally { GCSettings.LatencyMode = previous; }
   ```

## In Production

Фоновый воркер раз в 5 секунд забирает заказы из outbox (таблицы исходящих событий) и публикует их. Опрос запускает `System.Threading.Timer`, который создан локальной переменной в `Main`.

Как это ломается, по шагам:

1. Какие локальные переменные — roots, в каждой точке кода сообщает JIT. В оптимизированном коде `timer` перестаёт быть root после последнего использования, ещё до конца `Main`: «достижим» значит достижим от живого root, а не «в области видимости». В Debug и в неоптимизированном коде (в том числе Tier 0) JIT может держать переменную до конца метода, поэтому баг то есть, то нет — полагаться на это нельзя.
2. Больше на `Timer` никто не ссылается, а активный таймер от сборки не защищён: ближайшая сборка может его освободить.

Симптом в таком сценарии: опрос перестаёт идти, заказы копятся в outbox, а процесс жив.

```csharp
// ❌ BAD: после этой строки timer нигде не используется
static void Main()
{
    var timer = new Timer(OutboxPoller.Poll, null, dueTime: 0, period: 5_000);
    Console.ReadLine(); // timer уже может не быть root
}

// ✅ GOOD: static-поле — root, пока жив процесс
private static Timer? _outboxTimer;

static void Main()
{
    _outboxTimer = new Timer(OutboxPoller.Poll, null, dueTime: 0, period: 5_000);
    Console.ReadLine();
}
```

Второй вариант исправления — `GC.KeepAlive(timer)` в конце `Main`. Он держит объект достижимым до точки вызова и больше ничего не делает.

## Questions

> [!qard]- Как работает GC в .NET и зачем ему поколения?
> GC ищет достижимое: от roots (стек, регистры, static поля, GC handles, finalize queue) он помечает живые объекты, остальное мусор. Циклы ссылок ему не мешают.
> Blocking сборка: остановить потоки, mark, plan, затем relocate и compact или sweep, продолжить.
> Большинство объектов умирает молодыми, поэтому частая сборка gen 0 дешёвая, а дорогая full GC редкая. Объекты от 85 000 байт идут в LOH и собираются только с gen 2.

> [!qard]- Чем Workstation GC отличается от Server GC, и какой выбран в ASP.NET Core?
> В ASP.NET Core по умолчанию Server GC.
> Workstation — одна куча, blocking сборка идёт на потоке, который её вызвал. Server — до кучи и GC-потока на каждый логический CPU, кучи собираются параллельно.
> Server покупает throughput памятью; с .NET 9 DATAS подстраивает число его куч под нагрузку. При слабой загрузке CPU или многих контейнерах на машине Workstation бывает лучше.

> [!qard]- Как GC собирает только gen 0, если на молодой объект ссылается объект из gen 2?
> Через write barrier и card table.
> При записи ссылки в поле объекта JIT вызывает write barrier. Если записанный объект молодой, barrier помечает карту этого участка кучи как dirty. При сборке gen 0 GC проверяет объекты на dirty-картах старших поколений и считает их дополнительными roots.
> Цена: каждое присваивание ссылки медленнее обычной записи.

> [!qard]- Что такое pinning, чем он вредит и зачем POH?
> Pinning запрещает GC двигать объект, пока native-код держит его адрес. Compaction обходит pinned-объекты, и дыры между ними остаются: куча фрагментируется.
> POH (.NET 5+) хранит объекты, запиненные с создания, отдельно от остальной кучи и никогда их не двигает. `fixed` пинит только на время блока, поэтому блок держат коротким.

> [!qard]- Как сократить паузы GC в критичном участке?
> Сначала по метрикам проверьте, что виноват GC, и попробуйте аллоцировать меньше.
> Для короткого участка — `GC.TryStartNoGCRegion(totalSize)`: пока код укладывается в `totalSize`, GC не запускается. Он может сначала сделать full blocking GC, а регион один на процесс.
> Для долгого периода — `SustainedLowLatency`. Оба режима платят ростом кучи.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — раздел Runtime & Memory.
- [[Stack vs Heap]] — что лежит на стеке и что в куче.
- [[GC Tuning]] — Server GC в контейнерах, `GCHeapHardLimit`, DATAS, compaction LOH, порядок настроек.
- [[Memory Leaks]] — утечки, weak references, разбор через `dotnet-gcdump` и `dotnet-dump`.
- [[IDisposable and Finalizers]] — финализация и `SafeHandle`.
- [[Object Pooling]] — `ArrayPool`, меньше аллокаций.
- [[Spans|Span and Memory]] — `Span<T>`, `Memory<T>`, `stackalloc`.
- [[Profiling]] — где программа тратит время и память.
- [[Memory Dumps]] — snapshot памяти процесса для разбора.

## References

- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — The large object heap on Windows systems: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/large-object-heap
- Microsoft Learn — Workstation and server garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/workstation-server-gc
- Microsoft Learn — Background garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/background-gc
- Microsoft Learn — Dynamic adaptation to application sizes (DATAS): https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/datas
- Microsoft Learn — Garbage collection and performance: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/performance
- Microsoft Learn — Latency modes: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/latency
- Microsoft Learn — Runtime configuration options for garbage collection: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/garbage-collector
- Microsoft Learn — Memory management and GC in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/memory
- Microsoft Learn — .NET runtime metrics: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/built-in-metrics-runtime
- Microsoft Learn — dotnet-counters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters
- Microsoft Learn — GCLatencyMode: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.gclatencymode
- Microsoft Learn — GC.TryStartNoGCRegion: https://learn.microsoft.com/en-us/dotnet/api/system.gc.trystartnogcregion
- Microsoft Learn — GC.EndNoGCRegion: https://learn.microsoft.com/en-us/dotnet/api/system.gc.endnogcregion
- Microsoft Learn — GC.AllocateArray: https://learn.microsoft.com/en-us/dotnet/api/system.gc.allocatearray
- Microsoft Learn — GC.Collect: https://learn.microsoft.com/en-us/dotnet/api/system.gc.collect
- Microsoft Learn — GCHandleType: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.gchandletype
- Microsoft Learn — fixed statement: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/fixed
- Microsoft Learn — System.Threading.Timer: https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer
- Microsoft Learn — GC.KeepAlive: https://learn.microsoft.com/en-us/dotnet/api/system.gc.keepalive
- dotnet/runtime — Book of the Runtime, Garbage Collection Design: https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/garbage-collection.md
- Arm Community — Smarter write barriers for Arm64 in .NET CoreCLR: https://developer.arm.com/community/arm-community-blogs/b/architectures-and-processors-blog/posts/smarter-write-barriers-for-arm64-in-net-coreclr
- .NET Memory Performance Analysis (GC architect's doc): https://github.com/Maoni0/mem-doc/blob/master/doc/.NETMemoryPerformanceAnalysis.md
- .NET Blog — Internals of the POH: https://devblogs.microsoft.com/dotnet/internals-of-the-poh/
- Microsoft Learn archive — Back to basics: generational garbage collection: https://learn.microsoft.com/en-us/archive/blogs/abhinaba/back-to-basics-generational-garbage-collection
