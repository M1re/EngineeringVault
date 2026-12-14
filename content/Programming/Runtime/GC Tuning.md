---
publish: true
title: GC Tuning
created: 2026-12-10
modified: 2026-12-14T16:30:47.731Z
published: 2026-12-14T16:30:47.731Z
tags:
  - garbage-collection
  - performance
  - containers
summary: "Какие настройки GC трогают в проде и в каком порядке: где они задаются, лимит кучи в контейнере, число куч Server GC, DATAS, LOH и background GC."
status: done
order: 15
prereqs:
  - "[[Garbage Collection]]"
---

> [!summary]
> Настройки GC по умолчанию подходят большинству сервисов; их трогают после замера и после попытки аллоцировать меньше.
> В контейнере GC сам читает лимиты памяти и CPU, и большая часть проблем — это их взаимодействие с Server GC.
> С .NET 9 самую частую из них решает DATAS: он сам подстраивает число куч под нагрузку.

## Defaults First

Какие настройки GC стоит поменять в новом ASP.NET Core-сервисе?

Никакие, пока замер не показал проблему. Значения по умолчанию оптимальны для большинства приложений в типичных ситуациях.

Порядок исправлений:

1. Доказать по метрикам, что p99 портит именно GC: [[Garbage Collection#Diagnosing GC Pauses]].
2. Аллоцировать меньше и поправить время жизни объектов.
3. Только потом настройки.

Пример на всю заметку: `OrdersApi` на ASP.NET Core, под в Kubernetes с `limits: memory 512Mi, cpu 2` на ноде с 32 ядрами. Экспорт отчётов строит большие `byte[]`.

## Configuration Sources

Настройку GC задали в csproj, а в Dockerfile — переменной окружения. Какая сработает?

Мест три: MSBuild-свойство в csproj, ключ в `runtimeconfig.json` и переменная `DOTNET_*`. Старый префикс `COMPlus_` тоже работает.

С .NET 9 переменная окружения важнее MSBuild-свойства, а MSBuild-свойство важнее `runtimeconfig.json`. До .NET 9 `runtimeconfig.json` побеждал переменную. Пусть в `runtimeconfig.json` стоит `System.GC.Server: true`, а в Dockerfile — `DOTNET_gcServer=0`. На .NET 8 сервис работает на Server GC, на .NET 9 — на Workstation.

Не у каждой настройки есть все три формы. У `GCHeapCount`, `GCHeapHardLimit` и `GCLOHThreshold` MSBuild-свойства нет. Их пишут в `runtimeconfig.json` или задают item'ом `RuntimeHostConfigurationOption` в csproj.

Числа в переменных окружения — hex, с `0x` или без. В `runtimeconfig.json` они десятичные. `DOTNET_GCHeapCount=10` означает 16 куч.

Runtime читает настройки один раз, когда инициализирует GC, обычно при старте процесса. Поменяли переменную у работающего процесса — ничего не изменится, нужен рестарт.

Одна настройка в трёх местах с разными значениями:

```xml
<!-- OrdersApi.csproj -->
<PropertyGroup>
  <ServerGarbageCollection>true</ServerGarbageCollection>
</PropertyGroup>
```

```json
{
  "configProperties": {
    "System.GC.Server": true
  }
}
```

```dockerfile
# .NET 9+: победит переменная → Workstation GC; на .NET 8 победит runtimeconfig.json → Server GC
ENV DOTNET_gcServer=0
```

| Настройка | MSBuild | runtimeconfig.json | Переменная окружения |
|---|---|---|---|
| Server GC | `ServerGarbageCollection` | `System.GC.Server` | `DOTNET_gcServer` |
| Background GC | `ConcurrentGarbageCollection` | `System.GC.Concurrent` | `DOTNET_gcConcurrent` |
| DATAS | `GarbageCollectionAdaptationMode` | `System.GC.DynamicAdaptationMode` | `DOTNET_GCDynamicAdaptationMode` |
| Число куч | — | `System.GC.HeapCount` | `DOTNET_GCHeapCount` |
| Потолок кучи | — | `System.GC.HeapHardLimit` | `DOTNET_GCHeapHardLimit` |
| Потолок в % | — | `System.GC.HeapHardLimitPercent` | `DOTNET_GCHeapHardLimitPercent` |
| Порог LOH | — | `System.GC.LOHThreshold` | `DOTNET_GCLOHThreshold` |

## Container Memory Limit

Под с `limits.memory: 512Mi` падает с `OutOfMemoryException` при куче около 380 MB, хотя на ноде 64 GB. Почему?

Если у процесса есть лимит памяти, например у контейнера, runtime считает этот лимит всей физической памятью. Потолок кучи GC (heap hard limit) по умолчанию — 75% лимита, но не меньше 20 MB. Для 512Mi это ожидаемые 384 MiB.

Остальные 25% нужны памяти вне кучи GC: native-памяти самого runtime, например коду после JIT, и native-аллокациям через P/Invoke.

Память кончается двумя способами. Куча упёрлась в потолок → `OutOfMemoryException`. Весь процесс превысил лимит контейнера → ядро убивает его, под получает `OOMKilled`. Утечка это или рост — разбор в [[Memory Leaks]].

Потолок меняют двумя настройками:

- `System.GC.HeapHardLimit` / `DOTNET_GCHeapHardLimit` — в байтах;
- `System.GC.HeapHardLimitPercent` / `DOTNET_GCHeapHardLimitPercent` — в процентах лимита.

Если заданы обе, побеждает абсолютное значение, а процент игнорируется. Процент поднимают, только если точно знают, что native-памяти мало.

Что получил процесс, видно в логе при старте. `TotalAvailableMemoryBytes` равен потолку кучи, если он задан; в контейнере это доля лимита, которую выбирает runtime:

```csharp
using System.Runtime;

var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();

var gcInfo = GC.GetGCMemoryInfo();
// На поде 512Mi ожидаем около 384 MB; реальное число покажет лог
app.Logger.LogInformation("GC: server={IsServer}, limit={LimitMb} MB",
    GCSettings.IsServerGC, gcInfo.TotalAvailableMemoryBytes / 1024 / 1024);
```

## Server GC Heap Count

Сколько куч создаст Server GC в поде с лимитом 2 CPU, и почему это важно для памяти?

Server GC держит по куче и GC-потоку на каждый логический CPU; основы в [[Garbage Collection#Workstation vs Server GC]]. Свой allocation budget он выбирает под throughput, а не под размер приложения. Поэтому на машине с большим числом ядер куча вырастает намного больше.

Считаются CPU, доступные процессу. Runtime учитывает CPU limit и округляет его вверх до целого. Без CPU limit процесс в поде видит все ядра ноды. Для `OrdersApi` с `cpu: 2` ожидаются две кучи (без DATAS), без лимита — до 32.

`GCHeapCount` (`System.GC.HeapCount` / `DOTNET_GCHeapCount`) ограничивает число куч. Куч будет столько, сколько меньше: заданное число или число процессоров процесса. Настройка работает только с Server GC. По умолчанию GC привязывает эти n куч к первым n ядрам; если на ноде несколько таких процессов, добавляют `GCNoAffinitize` (`DOTNET_GCNoAffinitize=1`).

Маленькому поду может подойти Workstation GC: `ServerGarbageCollection=false`. По документации ASP.NET Core он может работать лучше, когда памяти уходит много, а CPU загружен слабо, или когда на машине много контейнерных приложений. В примере документации working set упал с 500 MB до 70 MB. Платите throughput, ради которого существует Server GC.

## DATAS

После перехода на .NET 9 память сервиса упала в разы без изменений в коде. Что произошло?

Включился DATAS (Dynamic Adaptation To Application Sizes). В .NET 8 он был opt-in, с .NET 9 включён по умолчанию. Это режим Server GC, на Workstation GC он не действует.

DATAS стартует с одной кучи и меняет их число под нагрузку: от одной, как Workstation, до числа ядер, как Server. Цель — куча примерно пропорциональна долгоживущим данным, и при спаде нагрузки она уменьшается. Обычный Server GC после спада уменьшает кучу неохотно.

Бенчмарк документации на 48-ядерной машине с Linux: максимум RPS ниже на 2–3%, working set меньше больше чем на 80%.

Цена — заметно больше сборок gen 0 и gen 1, плюс старт и всплески. Процесс начинает с одной кучи, и аллоцирующие потоки ждут. При росте нагрузки число куч растёт только через несколько сборок.

Выключают DATAS так: `GarbageCollectionAdaptationMode=0`, `System.GC.DynamicAdaptationMode=0` или `DOTNET_GCDynamicAdaptationMode=0`. Learn называет одну причину: заметное падение throughput. GC-архитектор в блоге к .NET 10 добавляет: свободная память ни на что не пойдёт, почти все сборки gen 2 или критичен старт.

Заданный `GCHeapCount` тоже выключает DATAS: он запрещает GC менять число куч.

Выключение в csproj; переменная окружения его переопределит:

```xml
<PropertyGroup>
  <!-- переменная DOTNET_GCDynamicAdaptationMode переопределит это свойство (.NET 9+) -->
  <GarbageCollectionAdaptationMode>0</GarbageCollectionAdaptationMode>
</PropertyGroup>
```

## LOH Settings

Отчёты строят большие буферы, LOH фрагментирован, а память не возвращается. Что можно настроить?

Объекты от 85 000 байт попадают в LOH, и для него GC обычно делает не compaction, а sweep. Первое исправление — пул больших буферов вместо временных, см. [[Object Pooling]].

Compaction LOH заказывают разово через `CompactOnce`. Он случится при следующей полной blocking сборке, и свойство вернётся в `Default`. Фоновые сборки gen 2 не делают compaction LOH, а когда придёт blocking сборка, неизвестно. Поэтому пример документации сразу вызывает `GC.Collect()`:

```csharp
GCSettings.LargeObjectHeapCompactionMode = GCLargeObjectHeapCompactionMode.CompactOnce;
GC.Collect(); // blocking сборка gen 2 сделает compaction LOH, режим вернётся в Default
```

Автоматически: `System.GC.ConserveMemory` / `DOTNET_GCConserveMemory` от 1 до 9 — GC сам делает compaction LOH, когда фрагментация слишком велика. Цена — сборки чаще, паузы могут быть длиннее.

Порог LOH можно только поднять: `System.GC.LOHThreshold` / `DOTNET_GCLOHThreshold`. Цена: крупные объекты остаются в SOH, и при compaction GC их копирует, а копировать большой объект дорого.

## Background GC Switch

Когда выключают background GC?

Background GC собирает gen 2 параллельно с приложением и включён по умолчанию. Выключают его `ConcurrentGarbageCollection=false`, `System.GC.Concurrent=false` или `DOTNET_gcConcurrent=0`.

Без background GC режим по умолчанию — `Batch`, и сборки gen 2 только blocking. `SustainedLowLatency` без background GC не работает; режимы задержки — в [[Garbage Collection#Latency Modes]].

Learn советует эту связку при сотнях экземпляров приложения: Workstation GC без concurrent GC даёт меньше переключений контекста. API, который отвечает на запросы, платит за это длинными паузами gen 2.

## Pitfalls & Trade-offs

1. **Десятичное число в `DOTNET_` переменной.** Значение из `runtimeconfig.json` скопировали в манифест как есть. Runtime прочитал его как hex: вместо 200 MiB потолок стал ≈8.75 GB. Потолок кучи теперь больше лимита пода.

   ```yaml
   # ❌ BAD: прочитается как 0x209715200 ≈ 8.75 GB
   - name: DOTNET_GCHeapHardLimit
     value: "209715200"
   # ✅ GOOD: 200 MiB в hex
   - name: DOTNET_GCHeapHardLimit
     value: "0xC800000"
   ```

2. **Потолок кучи вплотную к лимиту контейнера.** Команда ставит `System.GC.HeapHardLimitPercent: 95` на поде 512Mi. Выигрыш: куча позже получает `OutOfMemoryException`. Цена: коду после JIT и native-аллокациям остаётся около 25 MiB. В таком сценарии весь процесс превышает лимит, и под уходит в `OOMKilled` без managed-исключения в логах.

3. **`GCHeapCount` без Server GC.** Команда ставит `DOTNET_GCHeapCount=0x4` сервису с `ServerGarbageCollection=false`, а память не меняется. На Workstation GC эта настройка ни на что не влияет. Прежде чем крутить число куч, проверьте `IsServerGC` в логе старта.

4. **DATAS выключили «на всякий случай» после апгрейда.** Выигрыш: пара процентов пикового throughput. Цена: память снова растёт по числу ядер, и на ноду помещается меньше подов. Выключают после замера, который показал падение throughput, а не заранее.

5. **`CompactOnce` по таймеру.** Фоновая задача раз в минуту ставит `CompactOnce` и вызывает `GC.Collect()`. Каждый запуск — полная blocking сборка с compaction большого LOH, то есть регулярная пауза для всех запросов. Исправление: пул буферов, а compaction — только после известного разового пика.

## In Production

`OrdersApi` на .NET 8 с Server GC, под с `limits.memory: 1Gi` и без CPU limit на ноде с 32 ядрами.

- Процесс видит все 32 ядра, и Server GC держит кучу на каждое.
- Budget Server GC рассчитан на throughput, поэтому на многоядерной ноде куча растёт быстро.
- Потолок кучи по умолчанию — 768 MiB.

Симптом в таком сценарии: после пика куча держится у потолка, сборки gen 2 учащаются, p99 скачет, на всплесках сервис падает с `OutOfMemoryException`.

Исправление по порядку: задать CPU limit, и число куч пойдёт за ним. Если CPU limit задать нельзя — `DOTNET_GCHeapCount` с `DOTNET_GCNoAffinitize=1`. Ещё вариант — .NET 9 с DATAS. Затем проверить число в логе старта из раздела Container Memory Limit.

```yaml
# ❌ BAD: CPU limit нет, процесс видит все 32 ядра ноды
resources:
  limits:
    memory: 1Gi

# ✅ GOOD: процесс видит 2 CPU, Server GC создаёт меньше куч
resources:
  limits:
    memory: 1Gi
    cpu: "2"
```

## Questions

> [!qard]- Сколько памяти получит куча GC в контейнере с лимитом 512Mi, и почему не вся?
> Около 384 MiB: потолок по умолчанию — 75% лимита, минимум 20 MB.
> Остальное нужно native-памяти: коду после JIT и P/Invoke-аллокациям.
> Потолок меняют `HeapHardLimit` или `HeapHardLimitPercent`; абсолютное значение побеждает. Поднять его вплотную к лимиту — значит рискнуть `OOMKilled` вместо `OutOfMemoryException`.

> [!qard]- Сколько куч создаст Server GC в поде с `cpu: 2`, и как это изменить?
> По числу CPU, доступных процессу; CPU limit это число уменьшает.
> Без CPU limit процесс видит все ядра ноды, и куча растёт как на большой машине.
> Число ограничивает `GCHeapCount`, только для Server GC. Для маленьких подов — Workstation GC: меньше памяти, меньше throughput.

> [!qard]- Что такое DATAS и когда его выключать?
> Режим Server GC, включённый по умолчанию с .NET 9. Он меняет число куч от одной до числа ядер под нагрузку.
> В бенчмарке на 48 ядрах: −2–3% максимума RPS, working set меньше более чем на 80%.
> Выключают, если замер показал падение throughput или старт критичен. Заданный `GCHeapCount` выключает его тоже.

> [!qard]- Где задаются настройки GC, и как проверить, что сервис их получил?
> csproj, `runtimeconfig.json`, переменные `DOTNET_*`; с .NET 9 переменная побеждает всех.
> Числа в переменных — hex. Читаются один раз при старте, после правки нужен рестарт.
> Проверка — лог старта: `GCSettings.IsServerGC` и `GC.GetGCMemoryInfo().TotalAvailableMemoryBytes`.

> [!qard]- Какие настройки GC вы бы тронули первыми, если p99 плохой?
> Никакие, пока метрики не показали, что виноват GC, и пока не уменьшены аллокации.
> Потом — режим и число куч: Server, Workstation, DATAS, `GCHeapCount`.
> Latency modes точечно меняют поведение участка кода, они в [[Garbage Collection]]. Каждая настройка покупает одно ценой другого: память против throughput или пауз.

## Related

- [[Programming/Runtime/index|Runtime & Memory]]
- [[Garbage Collection]] — поколения, Workstation vs Server, background GC, latency modes, метрики пауз.
- [[Memory Leaks]] — рост памяти против утечки, `OOMKilled`.
- [[CLR and JIT]] — host и `runtimeconfig.json`.
- [[Object Pooling]] — `ArrayPool` против временных больших буферов в LOH.
- [[Profiling]]
- [[Memory Dumps]]

## References

- Microsoft Learn — Runtime configuration options for garbage collection: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/garbage-collector
- Microsoft Learn — Runtime configuration settings: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/
- Microsoft Learn — Environment variables take precedence over runtimeconfig.json (.NET 9): https://learn.microsoft.com/en-us/dotnet/core/compatibility/deployment/9.0/envvar-precedence
- Microsoft Learn — Dynamic adaptation to application sizes (DATAS): https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/datas
- Microsoft Learn — Workstation and server garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/workstation-server-gc
- Microsoft Learn — Memory management and GC in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/memory
- Microsoft Learn — The large object heap on Windows systems: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/large-object-heap
- Microsoft Learn — GCSettings.LargeObjectHeapCompactionMode: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.gcsettings.largeobjectheapcompactionmode
- Microsoft Learn — GCMemoryInfo.TotalAvailableMemoryBytes: https://learn.microsoft.com/en-us/dotnet/api/system.gcmemoryinfo.totalavailablememorybytes
- Microsoft Learn — Environment.ProcessorCount: https://learn.microsoft.com/en-us/dotnet/api/system.environment.processorcount
- Microsoft Learn — Latency modes: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/latency
- .NET Blog — Running with Server GC in a Small Container Scenario, Part 1: https://devblogs.microsoft.com/dotnet/running-with-server-gc-in-a-small-container-scenario-part-1-hard-limit-for-the-gc-heap/
- .NET Blog — Preparing for the .NET 10 GC: https://devblogs.microsoft.com/dotnet/preparing-for-dotnet-10-gc/
