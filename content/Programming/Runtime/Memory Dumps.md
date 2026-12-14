---
publish: true
title: Memory Dumps
created: 2026-12-10
modified: 2026-12-14T16:20:41.382Z
published: 2026-12-14T16:20:41.382Z
tags:
  - diagnostics
  - memory-leaks
  - garbage-collection
  - sos
summary: Что такое дамп памяти в .NET, чем dotnet-gcdump отличается от dotnet-dump, как безопасно снять дамп в Kubernetes, прочитать его командами SOS и доказать рост типа, сравнив два дампа.
status: done
order: 14
prereqs:
  - "[[Garbage Collection]]"
  - "[[Memory Leaks]]"
---

> [!summary]
> Дамп — snapshot процесса в один момент: объекты кучи, потоки, стеки. По нему офлайн находят, какой тип занял память и кто его держит.
> В .NET два инструмента: `dotnet-gcdump` снимает граф managed-объектов, `dotnet-dump` снимает память процесса.
> На проде важно знать, что снимать первым, как не убить под сбором дампа и не раздать секреты вместе с файлом.

## Dump Basics

Сервис на проде съел 2 GB. Метрики показывают рост, но не говорят, чем занята память. Что даст дамп?

`Memory dump` — файл со snapshot процесса в момент, когда его сняли. Его разбирают офлайн: не нужно подключать отладчик к живому процессу и останавливать приложение.

Метрики ([[Profiling]]) показывают, что памяти стало больше, но не чем она занята.

Дамп процесса снимает `dotnet-dump`, граф managed-объектов — `dotnet-gcdump`. Флаг `dotnet-dump collect --type` выбирает, что попадёт в файл:

- `Full` — вся память, включая образы модулей; значение по умолчанию;
- `Heap` — модули, потоки, все стеки и вся память, кроме mapped images;
- `Mini` — модули, потоки, исключения и стеки, без кучи;
- `Triage` — как `Mini`, но без путей, паролей и других персональных данных.

Для утечки нужен `Full` или `Heap`: в `Mini` и `Triage` объектов кучи нет.

Дамп нужен, когда метрик мало:

- найти тип и того, кто его держит;
- разобрать зависание по стекам потоков. Crash dump тут не поможет: процесс жив;
- разобрать падение по crash dump, который runtime пишет сам.

Сервис заказов работает в поде с PID 1. Heap-дамп содержит объекты кучи, но без образов модулей:

```bash
# Full по умолчанию: вся память, включая образы модулей
dotnet-dump collect -p 1 -o orders-full.dmp

# Heap: вся память, кроме mapped images
dotnet-dump collect -p 1 --type Heap -o orders.dmp
```

## gcdump vs Full Dump

Чем `dotnet-gcdump` отличается от `dotnet-dump`, и что снимать первым?

`dotnet-gcdump collect` запускает в процессе gen 2 сборку и включает специальные события GC. События идут через EventPipe, канал диагностики runtime. По ним инструмент восстанавливает граф объектов и их корней, пока процесс работает.

`dotnet-dump` копирует память процесса. В `Full` дампе есть значения полей, строки, токены и персональные данные: всё, что лежало в памяти.

| | `dotnet-gcdump` | `dotnet-dump` (Full) |
|---|---|---|
| Что внутри | граф объектов, восстановленный из событий GC | вся память процесса, включая образы модулей; может содержать секреты и персональные данные |
| Цена для процесса | gen 2 сборка, на большой куче может надолго остановить runtime; буфер событий в самом сервисе растёт до 256 MB | ОС подгружает много памяти процесса; в контейнере с лимитом это может убить контейнер |
| Кто держит объект | корни на уровне типа, в Visual Studio или PerfView | `gcroot` для конкретного экземпляра |
| Ограничения | открыть граф можно только на Windows (Visual Studio, PerfView); `report` печатает статистику в stdout; до .NET 11 на большой куче бывает неполным | самый большой тип дампа; на большом процессе инструменту нужно много памяти и диска |

До .NET 11 буфер событий теряет их при заполнении, и gcdump большой кучи может выйти неполным. С .NET 11 новые версии `dotnet-gcdump` включают blocking buffering, и события не теряются. Неполный gcdump заменяют дампом процесса.

Правило: сначала gcdump, он даёт Count и размер по типам. Full дамп снимают, когда нужен экземпляр, его поля или стеки потоков.

Что снимать, по шагам:

```mermaid
flowchart TD
    A[Метрики: куча GC растёт] --> B[dotnet-gcdump: какой тип растёт]
    B --> C{Нужен экземпляр, поля или стеки?}
    C -- нет --> D[Корни типа по gcdump]
    C -- да --> E[dotnet-dump: Heap или Full]
    F[Процесс падает] --> G[Crash dump: DOTNET_DbgEnableMiniDump]
```

## Taking a Dump in Production

Как снять дамп с пода в Kubernetes, и у кого есть на это право?

Инструменты общаются с runtime через diagnostic port. На Linux это Unix domain socket в `TMPDIR` или `/tmp`, на Windows — named pipe. По умолчанию порт открыт только пользователю, который запустил процесс, и super-user, потому что через него видны секреты в памяти. Поэтому `dotnet-dump` запускают от того же пользователя, что и процесс, или от root.

Добраться до процесса в поде можно двумя способами:

- `kubectl exec` в контейнер сервиса, если инструменты есть в образе;
- sidecar с инструментами. Контейнерам нужен общий process namespace (поле `shareProcessNamespace` в spec пода) и общий `/tmp` через volume, например `emptyDir`.

Сбор дампа стоит памяти. Runtime запускает дочерний процесс `createdump`, который читает память сервиса через `ptrace` и `/proc`. Full или Heap дамп заставляет ОС подгрузить много памяти процесса, и в контейнере с memory limit это может убить контейнер. Документация советует заранее проверить лимит или временно поднять его.

Дамп может содержать всю память процесса, поэтому с файлом обращаются как с секретом.

Crash dump runtime пишет сам, если задать переменные окружения:

- `DOTNET_DbgEnableMiniDump=1` включает запись, по умолчанию 0;
- `DOTNET_DbgMiniDumpType` задаёт тип: 1 Mini, 2 Heap, 3 Triage, 4 Full. По умолчанию 2, Heap, а не Full, как у `dotnet-dump collect`;
- `DOTNET_DbgMiniDumpName` задаёт путь, `%p` подставляет PID (.NET 5+), по умолчанию `/tmp/coredump.<pid>`.

Runtime пишет crash dump, когда сам завершает процесс: при необработанном managed исключении или сигнале вроде SIGSEGV.

Дамп пишется в volume пода, чтобы пережить рестарт контейнера; у пользователя процесса должно быть право записи в эту папку:

```yaml
containers:
  - name: orders
    image: registry.example.com/orders:1.4.2
    env:
      - name: DOTNET_DbgEnableMiniDump
        value: "1"
      - name: DOTNET_DbgMiniDumpType
        value: "2"                       # Heap
      - name: DOTNET_DbgMiniDumpName
        value: /dumps/orders-%p.dmp      # %p = PID
    volumeMounts:
      - name: dumps
        mountPath: /dumps
volumes:
  - name: dumps
    emptyDir: {}                         # переживает рестарт контейнера, не пода
```

`dotnet-monitor` снимает дампы по HTTP API или по правилу, когда выполнено условие; для запуска рядом с сервисом у него есть Docker image.

## Reading a Dump with SOS

Открыл дамп в `dotnet-dump analyze`: какие команды набирать и что значат колонки?

`SOS` — расширение отладчика, которое понимает managed кучу, типы и потоки .NET. `dotnet-dump analyze` открывает оболочку, которая принимает команды SOS.

Путь от типа к root — три команды:

1. `dumpheap -stat` печатает сводку по типам с колонками `MT Count TotalSize Class Name`. Она отсортирована по суммарному размеру, самые большие типы внизу. Типы с наибольшим числом экземпляров ищут по колонке `Count`.
2. `MT` (method table) — адрес описания типа в runtime. `dumpheap -mt <MT>` выводит адреса всех экземпляров этого типа. `dumpobj <address>` (коротко `do`) показывает поля одного экземпляра, его method table и размер.
3. `gcroot <address>` печатает цепочку ссылок от root до объекта.

Вывод `gcroot` начинается с root: `HandleTable:` со строкой handle или `Thread <id>:` со stack frame. Ниже идут строки `-> <адрес> <тип>`, по одной на звено, до вашего объекта, и в конце `Found N roots.`. Это retention path. Как найти в нём лишнее звено, разобрано в [[Memory Leaks]].

`gcroot` ищет корни в handle table, на всех стеках и в finalizer queue. Он не проверяет, используется ли ещё переменная на стеке, поэтому stack root может оказаться устаревшим.

`finalizequeue` показывает объекты, зарегистрированные для финализации, то есть все живые объекты с финализатором. Сигнал застрявшего finalizer thread другой: растёт список "ready for finalization" (`finalizequeue -allReady`, на большой куче дорого). Это объекты, на которые корней уже нет, а их финализатор ещё не выполнен (см. [[IDisposable and Finalizers]]).

Сессия на дампе сервиса заказов, где растёт `PriceQuote`:

```bash
dotnet-dump analyze orders.dmp
# вывод сокращён, числа условные

> dumpheap -stat
              MT    Count    TotalSize Class Name
00007f6c1e4a2b10  2000000     96000000 Orders.Pricing.PriceQuote     # по Count: 2 млн экземпляров
00007f6c1dc00f90  2400000    182000000 System.String                 # самый большой тип внизу

> dumpheap -mt 00007f6c1e4a2b10
# адреса всех экземпляров PriceQuote, берём один: 00007f6a2c0412a8

> gcroot 00007f6a2c0412a8
HandleTable:
    00007f6c98bb15f8 (pinned handle)                                 # root
    -> 00007f6a1bfff038 System.Object[]                              # массив static полей runtime
    -> 00007f6a1c0a1f40 System.Collections.Concurrent.ConcurrentDictionary<System.String, Orders.Pricing.PriceQuote>
    -> 00007f6a1c0a3e20 System.Collections.Concurrent.ConcurrentDictionary+Node<System.String, Orders.Pricing.PriceQuote>
    -> 00007f6a2c0412a8 Orders.Pricing.PriceQuote                    # наш объект

Found 1 roots.

> finalizequeue
# объекты, зарегистрированные для финализации
```

## Comparing Two Dumps

Один дамп показывает 2 млн `PriceQuote`. Это много или норма? Как доказать, что тип растёт?

Один snapshot рост не показывает. Нужна база (baseline): первый snapshot, затем второй с того же процесса, который всё это время работал. Второй снимают, когда куча уже заметно выросла.

Сравнивают по типам: у какого типа во втором snapshot заметно больше экземпляров или суммарный размер. Для полных дампов это `dumpheap -stat` в двух сессиях. Для gcdump это два отчёта `dotnet-gcdump report`: обычный текст в stdout, который сравнивают через diff. Visual Studio умеет открыть несколько `.gcdump` сразу и сравнить их.

Утечку выдаёт растущий Count у своего типа и у контейнеров над ним, например у узлов `ConcurrentDictionary`. Строки и массивы растут почти всегда, поэтому сначала смотрят на свои доменные типы.

Одна и та же команда дважды под той же нагрузкой:

```bash
dotnet-gcdump collect -p 1 -o baseline.gcdump
# час под обычной нагрузкой
dotnet-gcdump collect -p 1 -o after-1h.gcdump

dotnet-gcdump report baseline.gcdump > baseline.txt
dotnet-gcdump report after-1h.gcdump > after-1h.txt
diff baseline.txt after-1h.txt     # Count у PriceQuote вырос, у String почти нет
```

## Pitfalls & Trade-offs

1. **Full дамп ушёл в тикет.** Дамп с проды приложили к задаче, чтобы коллега посмотрел. В файле лежат connection strings, токены и данные клиентов. Выигрыш Full: всё для анализа в одном файле. Цена: память сервиса читает каждый, у кого есть доступ к тикету. Где хватает Count по типам, снимают gcdump. Дампы хранят в закрытом хранилище и удаляют после разбора.

2. **Sidecar не видит процесс сервиса.** Инструмент в sidecar пишет, что процесс "not running compatible .NET runtime", или вообще не видит PID сервиса. Причины: нет общего process namespace, нет общего `/tmp` с socket, инструмент запущен от другого пользователя. Ещё `createdump` нужен `ptrace`, его часто дают через `SYS_PTRACE`.

   ```yaml
   spec:
     shareProcessNamespace: true
     volumes:
       - name: tmp
         emptyDir: {}      # монтируется в /tmp и сервису, и sidecar
   ```

3. **Full дамп сам вызвал `OOMKilled`.** Под занимает 1.8 из 2 GB, и с него снимают Full дамп. ОС подгружает страницы процесса, контейнер выходит за лимит, и его убивают. Пропадают и дамп, и состояние, ради которого его снимали. Выигрыш Full: вся память процесса. Цена: память и время на сбор. Сначала снимают gcdump. Если нужен Full, инстанс выводят из балансировки и временно поднимают лимит.

4. **Linux-дамп открыли не на той машине.** Дамп с arm64-пода разбирают `dotnet-dump analyze` на x64 Linux с другим дистрибутивом. Для анализа на Linux нужны та же архитектура и тот же дистрибутив, что и при сборе. Надёжнее разбирать в контейнере из того же образа. На Windows x64-версия `dotnet-dump` открывает дампы и Linux x64, и Linux Arm64.

## In Production

Под сервиса заказов ночью получает `OOMKilled`, к утру три рестарта. Команда заранее включила `DOTNET_DbgEnableMiniDump`, но в `/dumps` пусто.

Почему дампа нет:

1. Memory limit в Kubernetes соблюдает ядро: контейнер выше лимита убивает OOM killer, статус `OOMKilled`, exit code 137.
2. OOM killer посылает процессу SIGKILL.
3. SIGKILL нельзя перехватить.
4. Crash dump пишется, только когда runtime сам завершает процесс. До этого кода runtime не доходит, и `createdump` не запускается.

```yaml
# ❌ BAD: ждём дамп при OOMKilled, но SIGKILL не перехватить, createdump не запустится
env:
  - name: DOTNET_DbgEnableMiniDump
    value: "1"
```

Исправление: sidecar `dotnet-monitor` с collection rule, который снимает gcdump до того, как под убьют. `Trigger` срабатывает, когда counter `gc-heap-size` из `System.Runtime` (в MB) держится выше 1500 весь sliding window, по умолчанию минуту. `Actions` снимает gcdump через `CollectGCDump` и отдаёт его в egress `dumps`, папку на volume. `Limits` с `ActionCount: 1` за `01:00:00` пускает сбор не чаще раза в час.

```json
{
  "CollectionRules": {
    "OrdersLargeGCHeap": {
      "Trigger": {
        "Type": "EventCounter",
        "Settings": {
          "ProviderName": "System.Runtime",
          "CounterName": "gc-heap-size",
          "GreaterThan": 1500
        }
      },
      "Actions": [
        {
          "Type": "CollectGCDump",
          "Settings": { "Egress": "dumps" }
        }
      ],
      "Limits": {
        "ActionCount": 1,
        "ActionCountSlidingWindowDuration": "01:00:00"
      }
    }
  },
  "Egress": {
    "FileSystem": {
      "dumps": { "directoryPath": "/dumps" }
    }
  }
}
```

Симптом после исправления: утром в `/dumps` лежат два gcdump за ночь, и Count у `PriceQuote` во втором заметно больше. Дальше разбор идёт по [[Memory Leaks]]. Цена: ещё один контейнер в поде, место под файлы, gen 2 пауза и до 256 MB буфера событий в самом сервисе при каждом сборе. Порог ставят с запасом до лимита, иначе сбор сам доведёт под до `OOMKilled`.

## Questions

> [!qard]- Чем `dotnet-gcdump` отличается от `dotnet-dump`, и что ты снимаешь первым?
> gcdump — граф managed-объектов, восстановленный из событий GC. Дамп процесса — его память, у `Full` вся.
> Первым снимаю gcdump: он даёт Count и размер по типам и корни, без файла со всеми секретами процесса.
> Full беру, когда нужен экземпляр, его поля или стеки. Оба не бесплатны: gcdump делает gen 2 сборку, Full может довести контейнер до убийства по лимиту.

> [!qard]- Как по дампу дойти от растущего типа до того, кто его держит?
> В `dotnet-dump analyze` запускаю `dumpheap -stat` и смотрю на `Count`: колонка `TotalSize` подскажет только самые тяжёлые типы, они внизу.
> Из строки типа беру MT, `dumpheap -mt` даёт адреса, `gcroot` на одном адресе даёт цепочку: сверху root (`HandleTable:` или `Thread`), ниже звенья `->` до объекта.
> Оговорка: stack root в `gcroot` может быть устаревшим, он не проверяет, жива ли переменная.

> [!qard]- Как доказать по дампам, что тип растёт, а не просто большой?
> Один snapshot этого не покажет. Нужны baseline и второй snapshot с того же процесса под той же нагрузкой.
> Сравниваю Count и размер по типам: два `dotnet-gcdump report` через diff, `dumpheap -stat` в двух сессиях или несколько gcdump в Visual Studio.
> Смотрю на доменные типы и контейнеры над ними. Строки и массивы дают шум.

> [!qard]- Под ночью убивают по `OOMKilled`. Как получить дамп?
> Crash dump через `DOTNET_DbgEnableMiniDump` не появится: ядро убивает процесс сигналом SIGKILL, его не перехватить, и runtime не доходит до `createdump`.
> Дамп надо снять раньше, пока куча растёт: `dotnet-monitor` с правилом на `gc-heap-size` выше порога и действием `CollectGCDump`.
> Частоту ограничиваю `Limits`, иначе каждый сбор даёт gen 2 паузу и съедает диск.

> [!qard]- Какие риски у полного дампа на проде?
> Данные: в Full дампе вся память процесса, то есть токены, connection strings и данные клиентов. Файл хранят как секрет.
> Доступ: diagnostic port открыт только тому же пользователю и root, а из sidecar нужны общий process namespace и общий `/tmp`.
> Память: ОС подгружает страницы процесса, и в контейнере с лимитом сбор может закончиться `OOMKilled`. Поэтому сначала gcdump.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — тема целиком и порядок чтения.
- [[Memory Leaks]] — как доказать утечку и разрезать retention path.
- [[Garbage Collection]] — roots, поколения, gen 2 сборка.
- [[IDisposable and Finalizers]] — финализаторы и finalization queue.
- [[Profiling]] — `dotnet-counters`, `dotnet-trace`, профилирование CPU.
- [[GC Tuning]] — лимит кучи в контейнере и настройки GC.

## References

- Microsoft Learn — Dumps: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dumps
- Microsoft Learn — dotnet-dump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-dump
- Microsoft Learn — dotnet-gcdump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-gcdump
- Microsoft Learn — Collect dumps on crash: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/collect-dumps-crash
- Microsoft Learn — Dumps FAQ: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/faq-dumps
- Microsoft Learn — Diagnostic port: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/diagnostic-port
- Microsoft Learn — Diagnostics in containers: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/diagnostics-in-containers
- Microsoft Learn — Debug a memory leak in .NET: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-memory-leak
- Microsoft Learn — SOS debugging extension: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/sos-debugging-extension
- Microsoft Learn — Debug Linux dumps: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-linux-dumps
- Microsoft Learn — dotnet-monitor: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-monitor
- Microsoft Learn — Measure memory usage without debugging (Visual Studio): https://learn.microsoft.com/en-us/visualstudio/profiling/memory-usage-without-debugging2
- dotnet/runtime — Cross-platform minidump generation: https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/xplat-minidump-generation.md
- dotnet/dotnet-monitor — Collection rule configuration: https://github.com/dotnet/dotnet-monitor/blob/main/documentation/configuration/collection-rule-configuration.md
- dotnet/dotnet-monitor — Collection rule examples: https://github.com/dotnet/dotnet-monitor/blob/main/documentation/collectionrules/collectionruleexamples.md
- dotnet/dotnet-monitor — Egress configuration: https://github.com/dotnet/dotnet-monitor/blob/main/documentation/configuration/egress-configuration.md
- Kubernetes — Resource management for pods and containers: https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/
- Kubernetes — Share process namespace between containers in a pod: https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/
- Linux man-pages — signal(7): https://man7.org/linux/man-pages/man7/signal.7.html
- Linux kernel — mm/oom\_kill.c: https://github.com/torvalds/linux/blob/master/mm/oom\_kill.c
