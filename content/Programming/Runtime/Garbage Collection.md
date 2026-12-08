---
publish: true
title: Garbage Collection
created: 2026-07-09
modified: 2026-12-08T14:13:58.369Z
published: 2026-12-08T14:13:58.369Z
tags:
  - garbage-collection
  - memory-management
  - latency
summary: "Цена сборки, card tables, pinning и POH, latency modes и TryStartNoGCRegion, метрики и настройки GC в .NET: как найти и убрать паузы GC."
status: done
order: 4
prereqs:
  - "[[Memory Management]]"
---

> [!summary]
> Аллокация в .NET почти бесплатна, а цена сборки растёт с числом выживших объектов.
> Поэтому паузы GC лечат в первую очередь временем жизни объектов и объёмом аллокаций, а не настройками.
> Главное — доказать по метрикам, что p99 портит именно GC, и понимать, какой механизм это делает.

Основы (roots, фазы, поколения, Workstation vs Server) разобраны в [[Memory Management]]. Здесь то, что строится поверх них.

## Allocation and Survival

Почему аллокация в .NET дешёвая, а сборка дорогая, и от чего зависит цена сборки?

Runtime хранит указатель на адрес, куда ляжет следующий объект. Новый объект получает этот адрес, и указатель сдвигается на размер объекта. Искать свободный блок не нужно, поэтому аллокация почти так же быстра, как аллокация на стеке. Такую схему называют bump-pointer allocation.

`Allocation budget` — сколько памяти GC разрешает выделить до следующей сборки. Бюджет есть у каждого поколения, и runtime подстраивает его на ходу. Когда бюджет gen 0 исчерпан, очередная аллокация запускает сборку. Поэтому большинство сборок вызывают сами аллокации. Остальные триггеры перечислены в [[Memory Management]].

Цену сборки задают выжившие объекты, а не мусор:

- длительность сборки зависит в основном от числа объектов, которые её пережили;
- частота и длительность сборок вместе зависят от объёма аллокаций и объёма выжившей памяти.

Отсюда правило: объект должен либо умереть молодым, либо жить долго. Объекты одного запроса должны умереть после запроса, а те, что были в полёте во время сборки, умирают в gen 1. Singletons приложения переезжают в gen 2 и остаются там.

Хуже всего средний срок жизни. `Mid-life crisis` — термин из блога Rico Mariani (Microsoft): объекты средней жизни должны были умереть в gen 1, но доживают до gen 2 и умирают уже там. Такой объект дважды копируется при сжатии (сборки gen 0 и gen 1) и попадает в gen 2. Там его освобождает только full GC, а full GC проходит по всем поколениям. Чем больше таких объектов, тем чаще нужны full GC. В исходном посте типичный симптом — серверный процесс проводит в GC 30% времени и больше. Пример с кэшем — в Pitfalls.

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

## Card Tables

Как GC собирает только gen 0, если на молодой объект ссылается старый объект из gen 2?

Проблема по шагам:

1. Сборка gen 0 не перепроверяет объекты gen 1 и gen 2.
2. Singleton `PriceCatalog` давно живёт в gen 2. В него кладут новый `PriceEntry`, а тот лежит в gen 0.
3. Единственная ссылка на этот `PriceEntry` находится внутри gen 2. Разметка от roots до него не дойдёт.
4. Без дополнительного механизма GC пропустил бы такую ссылку, и после сборки она указывала бы на освобождённую память.

Решение: запоминать ссылки «старый объект → молодой» и использовать их как дополнительные roots. Технику называют write barrier + card table.

- `Write barrier` — маленький кусок кода, который JIT вставляет в запись ссылки в поле объекта. Присваивание идёт не напрямую, а через этот код.
- `Card table` — таблица флагов поверх кучи. Одна карта (card) отвечает за небольшой участок памяти.
- Barrier помечает карту участка, куда записали ссылку, как dirty. В CoreCLR он делает это, только если записанный объект молодой, то есть лежит в gen 0 или gen 1.
- При сборке gen 0 или gen 1 GC смотрит dirty-карты остальной кучи и проверяет только объекты, которые эти карты покрывают. Эти объекты становятся дополнительными roots.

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

Цена механизма: barrier делает каждое присваивание ссылки медленнее обычной записи.

## Pinning and the POH

Почему долго закреплённые (pinned) буферы фрагментируют кучу, и зачем в .NET 5 появился POH?

`Pinning` — запрет GC двигать объект. Он нужен, когда native-код (чтение из сокета, вызов через P/Invoke) держит сырой адрес объекта. Способы закрепить объект:

- `fixed` — адрес закреплён, только пока выполняется блок `fixed`;
- `GCHandle.Alloc(obj, GCHandleType.Pinned)` — объект закреплён, пока код не вызовет `handle.Free()`;
- `Memory<T>.Pin()` возвращает `MemoryHandle`, и память не двигается, пока этот handle не disposed.

Что стоит pinning, по шагам:

1. Сжатие сдвигает живые объекты вплотную, но закреплённые остаются на месте.
2. Свободное место между pins не сливается в один блок. Много pins — выше фрагментация.
3. В gen 0 это почти не вредит: новые объекты занимают дыры между pins. GC специально старается держать pinned-объекты в младших поколениях.
4. Худший случай — pins, которые разбросаны по куче и не уходят. Такой буфер переживает сборки и застревает в gen 1 и gen 2, а там фрагментация уже проблема.

Поэтому handle типа `Pinned` документация советует освобождать как можно скорее. Блок `fixed` держит pin, только пока выполняется блок, поэтому блок держат коротким.

`POH` (Pinned Object Heap) — отдельная куча для объектов, которые закреплены с момента создания (.NET 5+). Объекты в POH никогда не двигаются: эту кучу GC не сжимает. Pinned-буферы лежат в POH, а не между обычными объектами gen 0, gen 1 и gen 2. POH считается частью gen 2 и собирается во время сборок gen 2. Массив в POH создаёт `GC.AllocateArray<T>(length, pinned: true)`. В .NET 7 и раньше с `pinned: true` тип `T` не может быть ссылочным или содержать ссылки.

Клиент платёжного шлюза держит буфер приёма на всё время жизни соединения:

```csharp
// ❌ BAD: обычный массив закреплён, пока открыт сокет.
// handle.Free() вызывается только при закрытии соединения:
// буфер переживает сборки и остаётся закреплённым в старшем поколении.
var receiveBuffer = new byte[64 * 1024];
var handle = GCHandle.Alloc(receiveBuffer, GCHandleType.Pinned);

// ✅ GOOD: массив сразу создаётся в POH и не мешает сжимать gen 0/1/2
byte[] pohBuffer = GC.AllocateArray<byte>(64 * 1024, pinned: true);
```

LOH можно сжать по запросу. После `GCSettings.LargeObjectHeapCompactionMode = GCLargeObjectHeapCompactionMode.CompactOnce` LOH сожмётся при следующей blocking сборке gen 2, и свойство вернётся в `Default`. Порог 85 000 байт можно только поднять: `System.GC.LOHThreshold` в runtimeconfig.json или `DOTNET_GCLOHThreshold`. MSBuild-свойства для него нет.

| | SOH | LOH | POH |
|---|---|---|---|
| Что туда попадает | объекты меньше 85 000 байт | объекты от 85 000 байт | массивы из `GC.AllocateArray(..., pinned: true)` |
| Сжатие | когда GC решает, что сжатие выгодно | обычно нет, по запросу `CompactOnce` | никогда |
| Когда собирается | по поколениям 0, 1, 2 | со сборками gen 2 | со сборками gen 2 |

## Background GC and Latency Modes

Как убрать паузы GC из участка, где важна каждая миллисекунда, например из обработки платежа с жёстким таймаутом?

Background GC (см. [[Memory Management]]) собирает gen 2, пока потоки приложения работают. Что важно знать сверх основ:

- сборки gen 0/1 во время фоновой называют foreground;
- фоновая сборка gen 2 заканчивается sweep, а не сжатием;
- пока загрузка памяти ниже 90%, полные сборки GC предпочитает делать фоновыми. Паузы короче, но куча почти не уменьшается;
- выключить background GC: `ConcurrentGarbageCollection=false` в csproj, `System.GC.Concurrent=false` или `DOTNET_gcConcurrent=0`.

`Latency mode` — подсказка GC через `GCSettings.LatencyMode`: насколько сильно сборки могут мешать приложению. Значения `GCLatencyMode`:

- `Batch` — без фоновой сборки, максимум throughput ценой отзывчивости. Режим по умолчанию, если background GC выключен.
- `Interactive` — с фоновой сборкой. Режим по умолчанию в остальных случаях.
- `LowLatency` — gen 2 подавлены, идут только gen 0 и gen 1. Только на короткое время и только для Workstation GC, для Server GC режим недоступен.
- `SustainedLowLatency` — подавлены только blocking сборки gen 2, фоновые разрешены. Подходит для долгих периодов, работает в Workstation и Server, но без background GC использовать нельзя.
- `NoGCRegion` — только для чтения. Его включает `GC.TryStartNoGCRegion` и выключает `GC.EndNoGCRegion`.

`GC.TryStartNoGCRegion(totalSize)` просит runtime не запускать GC, пока код выделяет не больше `totalSize` байт. Что происходит по шагам:

1. Runtime пытается заранее выделить память. На деле это 2 × `totalSize`: столько же под SOH и под LOH.
2. Если памяти сразу не хватает, runtime сначала запускает full blocking GC. С `disallowFullBlockingGC: true` метод вместо этого возвращает `false`.
3. `true` значит, что память выделена и режим `NoGCRegion` включён.
4. `totalSize` должен покрыть все аллокации критического участка, включая те, что runtime делает за приложение.

Что может пойти не так:

- `totalSize` больше размера ephemeral-сегмента → `ArgumentOutOfRangeException`;
- повторный вызов внутри региона → `InvalidOperationException`, вкладывать регионы нельзя;
- код выделил больше `totalSize` → `GC.EndNoGCRegion` бросает `InvalidOperationException`;
- регион общий для всего процесса: параллельный запрос получит `InvalidOperationException`, а аллокации других потоков тратят тот же `totalSize`.

Поэтому регион ставят вокруг участка, который в процессе выполняется один за раз, например ночной сверки платежей:

```csharp
if (!GC.TryStartNoGCRegion(1_000_000)) return Reconcile(batch); // false: идём без региона
try { return Reconcile(batch); }
finally { GC.EndNoGCRegion(); } // бросит, если код выделил больше totalSize
```

Компромисс: эти режимы покупают короткий участок без пауз. Платите ростом кучи, и GC наверстает сборки после участка. Большинству ASP.NET Core-сервисов они не нужны: настройки GC по умолчанию оптимальны для большинства приложений.

## Diagnostics and Tuning

Как понять, что p99 сервиса портит именно GC, и какие настройки менять первыми?

`p99` — задержка, в которую укладываются 99% запросов. Один медленный запрос из ста уже её портит.

Первый шаг — убедиться, что проблема действительно в GC. Что смотреть:

- время в паузах GC: `dotnet.gc.pause.time` (.NET 9+), суммарные секунды с запуска; долю даёт скорость его роста;
- число сборок по поколениям: `dotnet.gc.collections` с атрибутом `gc.heap.generation` (.NET 9+), раньше `gen-2-gc-count`;
- скорость аллокаций: `dotnet.gc.heap.total_allocated` (.NET 9+), раньше `alloc-rate`;
- размер кучи и фрагментацию: `dotnet.gc.last_collection.heap.size` и `dotnet.gc.last_collection.heap.fragmentation.size` (.NET 9+), раньше `gc-heap-size` и `gc-fragmentation`.

`dotnet-counters` показывает их по имени процесса. На .NET 8 и ниже он показывает старые счётчики.

```bash
dotnet-counters monitor -n OrderService
```

Как читать цифры. Это эвристики, а не правила:

- много сборок gen 2 при ровной куче → подозрение на mid-life crisis или LOH churn: временные большие объекты, которые вызывают сборки gen 2;
- куча растёт и не выходит на плато → утечка, разбор в [[Memory Leaks]];
- длинные паузы → много выживших объектов.

Порядок исправлений:

1. Аллоцировать меньше. Меньше аллокаций — реже сборки. Инструменты (`ArrayPool`, `Span`) — в [[Spans|Span and Memory]].
2. Исправить время жизни: объект средней жизни сделать короткоживущим или долгоживущим.
3. Только потом настройки GC.

Главные настройки:

- выключить DATAS: `GarbageCollectionAdaptationMode=0`;
- ограничить число куч Server GC: `System.GC.HeapCount` или `DOTNET_GCHeapCount`. Работает только для Server GC, MSBuild-свойства нет;
- потолок кучи: `System.GC.HeapHardLimit` в байтах или `System.GC.HeapHardLimitPercent` в процентах памяти.

Настройки живут в csproj (MSBuild-свойства), в runtimeconfig.json или в переменных `DOTNET_`. С .NET 9 переменные окружения важнее и MSBuild-свойств, и runtimeconfig.json. Runtime читает их один раз при старте процесса.

```xml
<PropertyGroup>
  <!-- переменная DOTNET_ переопределит это свойство (.NET 9+) -->
  <GarbageCollectionAdaptationMode>0</GarbageCollectionAdaptationMode>
</PropertyGroup>
```

## Pitfalls & Trade-offs

1. **Кэш на средний срок (mid-life crisis).** Сервис кэширует `OrderSummary` на 2 минуты. Записи переживают сборки gen 0 и gen 1, попадают в gen 2 и умирают там. Симптом: много сборок gen 2 и высокая доля времени в GC. Кэш экономит запросы к базе, а платите full GC. Исправление: кэшировать надолго (объект один раз переедет в gen 2), обновлять запись на месте вместо замены, или не кэшировать совсем — и измерить, не ушла ли нагрузка в базу.

   ```csharp
   // ❌ BAD: под нагрузкой за 2 минуты проходит много gen 0/1 сборок,
   // summary доживает до gen 2 и умирает там
   _cache.Set(order.Id, summary, TimeSpan.FromMinutes(2));

   // ✅ GOOD: summary собирается на запрос и умирает в gen 0
   return BuildSummary(order);
   ```

2. **Latency mode включили и забыли.** `LowLatency` или `SustainedLowLatency` ставят на весь процесс «для скорости». Выигрыш: меньше blocking пауз gen 2. Цена: куча растёт. `SustainedLowLatency` не сжимает кучу, поэтому растёт и фрагментация. `LowLatency` действует на весь процесс, и `OutOfMemoryException` может прилететь в любом потоке, который выделяет память. Режим ставят вокруг конкретного участка и потом восстанавливают. Для `LowLatency` этот участок должен быть как можно короче.

   ```csharp
   // ❌ BAD: при старте и навсегда: gen 2 почти не собирается, память растёт
   GCSettings.LatencyMode = GCLatencyMode.LowLatency;

   // ✅ GOOD: режим только на время сверки платежей, затем прежний
   GCLatencyMode previous = GCSettings.LatencyMode;
   GCSettings.LatencyMode = GCLatencyMode.SustainedLowLatency;
   try { ReconcilePayments(batch); }
   finally { GCSettings.LatencyMode = previous; }
   ```

3. **Долгоживущие pins.** Буфер на каждое соединение через `GCHandle` до закрытия сокета: фрагментация старших поколений растёт с числом соединений (сценарий и исправление — в разделе про POH). Выигрыш pin без копирования, цена — память, которую GC не может сжать.

## In Production

Фоновый воркер раз в 5 секунд забирает заказы из outbox (таблицы исходящих событий) и публикует их. Опрос запускает `System.Threading.Timer`, который создан локальной переменной в `Main`.

Как это ломается, по шагам:

1. Root для локальной переменной задаёт JIT. Оптимизации JIT могут сократить участок кода, где переменная считается root. После последнего использования `timer` может перестать быть root ещё до конца `Main`: «достижим» значит достижим от живого root в этой точке кода, а не «в области видимости».
2. Больше на `Timer` никто не ссылается. То, что таймер активен, не защищает его от сборки.
3. Ближайшая сборка может освободить `Timer`.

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

> [!qard]- Как GC собирает только gen 0, если на молодой объект ссылается объект из gen 2?
> Через write barrier и card table.
> При записи ссылки в поле объекта JIT вызывает write barrier. Если записанный объект молодой, barrier помечает карту этого участка кучи как dirty. При сборке gen 0 GC проверяет объекты на dirty-картах старших поколений и считает их дополнительными roots.
> Цена: каждое присваивание ссылки медленнее обычной записи.

> [!qard]- Что такое mid-life crisis и как вы его увидите в метриках?
> Объекты средней жизни доживают до gen 2 и умирают там (термин Rico Mariani).
> Цена сборки растёт с числом выживших. Его дважды копируют молодые сборки, а освобождает его только full GC.
> В метриках: много сборок gen 2 и высокая доля времени в GC. Лечат временем жизни: кэшировать надолго или не кэшировать. Похожую картину даёт LOH churn, поэтому сначала смотрят, что выделяется.

> [!qard]- Что такое pinning, чем он вредит и зачем POH?
> Pinning запрещает GC двигать объект, пока native-код держит его адрес.
> Сжатие обходит закреплённые объекты. В gen 0 дыры между pins заполняют новые объекты, а долгоживущие pins застревают в старших поколениях и фрагментируют их.
> POH (.NET 5+) хранит объекты, закреплённые с создания, отдельно от остальной кучи и никогда их не двигает. `fixed` закрепляет только на время блока, поэтому блок держат коротким.

> [!qard]- Как сократить паузы GC в критичном участке?
> Для короткого участка — `GC.TryStartNoGCRegion(totalSize)`: пока код укладывается в `totalSize`, GC не запускается. Для долгого периода — `SustainedLowLatency`.
> `TryStartNoGCRegion` может сначала сделать full blocking GC. Если код выделил больше, `EndNoGCRegion` бросит `InvalidOperationException`.
> Регион общий для процесса, поэтому его ставят вокруг участка, который идёт один за раз.
> Но сначала проверьте по метрикам, что виноват GC: время пауз, число сборок gen 2, скорость аллокаций. И попробуйте аллоцировать меньше. Режимы платят ростом кучи.

## Related

- [[Memory Management]] — хаб: roots, фазы сборки, поколения, LOH, Workstation vs Server, DATAS.
- [[Programming/Runtime/index|Runtime & Memory]] — раздел с sub-notes.
- [[Memory Leaks]] — утечки, weak references, разбор через `dotnet-gcdump` и `dotnet-dump`.
- [[IDisposable and Finalizers]] — финализация и `SafeHandle`.
- [[Spans|Span and Memory]] — `ArrayPool`, `MemoryPool`, `stackalloc`: как аллоцировать меньше.
- [[Stack vs Heap]] — что лежит на стеке и что в куче.

## References

- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — The large object heap on Windows systems: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/large-object-heap
- Microsoft Learn — Garbage collection and performance: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/performance
- Microsoft Learn — Background garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/background-gc
- Microsoft Learn — Latency modes: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/latency
- Microsoft Learn — Runtime configuration options for garbage collection: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/garbage-collector
- Microsoft Learn — .NET runtime configuration settings: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/
- Microsoft Learn — Memory management and GC in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/memory
- Microsoft Learn — .NET runtime metrics: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/built-in-metrics-runtime
- Microsoft Learn — Well-known EventCounters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/available-counters
- Microsoft Learn — dotnet-counters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters
- Microsoft Learn — GCLatencyMode: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.gclatencymode
- Microsoft Learn — GC.TryStartNoGCRegion: https://learn.microsoft.com/en-us/dotnet/api/system.gc.trystartnogcregion
- Microsoft Learn — GC.EndNoGCRegion: https://learn.microsoft.com/en-us/dotnet/api/system.gc.endnogcregion
- Microsoft Learn — GC.AllocateArray: https://learn.microsoft.com/en-us/dotnet/api/system.gc.allocatearray
- Microsoft Learn — GCLargeObjectHeapCompactionMode: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.gclargeobjectheapcompactionmode
- Microsoft Learn — GCHandleType: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.gchandletype
- Microsoft Learn — Memory<T>.Pin: https://learn.microsoft.com/en-us/dotnet/api/system.memory-1.pin
- Microsoft Learn — fixed statement: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/fixed
- Microsoft Learn — System.Threading.Timer: https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer
- Microsoft Learn — GC.KeepAlive: https://learn.microsoft.com/en-us/dotnet/api/system.gc.keepalive
- dotnet/runtime — Book of the Runtime, Garbage Collection Design: https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/garbage-collection.md
- dotnet/runtime — Object stack allocation (JIT design): https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/jit/object-stack-allocation.md
- .NET Memory Performance Analysis (GC architect's doc): https://github.com/Maoni0/mem-doc/blob/master/doc/.NETMemoryPerformanceAnalysis.md
- .NET Blog — Internals of the POH: https://devblogs.microsoft.com/dotnet/internals-of-the-poh/
- Microsoft Learn archive — Rico Mariani, Mid-life crisis: https://learn.microsoft.com/en-us/archive/blogs/ricom/mid-life-crisis
- Microsoft Learn archive — Rico Mariani, Two things to avoid for better memory usage: https://learn.microsoft.com/en-us/archive/blogs/ricom/two-things-to-avoid-for-better-memory-usage
- Microsoft Learn archive — Back to basics: generational garbage collection: https://learn.microsoft.com/en-us/archive/blogs/abhinaba/back-to-basics-generational-garbage-collection
