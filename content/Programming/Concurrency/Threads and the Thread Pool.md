---
publish: true
title: Threads and the Thread Pool
created: 2026-07-09
modified: 2026-12-19T11:14:56.878Z
published: 2026-12-19T11:14:56.878Z
tags:
  - threads
  - thread-pool
  - concurrency
  - scheduling
summary: "Как thread pool раздаёт работу потокам: global и local queues, work stealing, медленное добавление потоков и когда долгой работе нужен свой поток."
format: focused
status: done
order: 2
---

> [!summary]
> Thread pool — общий на весь процесс набор потоков, которые по очереди выполняют короткую работу: запросы, `Task.Run`, callbacks таймеров. До числа ядер пул создаёт потоки по первому требованию, дальше добавляет их медленно, поэтому надолго занимать его потоки дорого.

## Work Items

Создавать новый поток под каждую короткую задачу дорого, поэтому .NET держит набор готовых потоков и раздаёт им работу. Поток ОС — это свой стек и структуры в ядре, и задача на пару миллисекунд такой цены не окупает.

Посмотрите, что происходит в обычном веб-сервисе за одну секунду. Kestrel принял HTTP-запрос, и его обработчик надо где-то выполнить. Код внутри вызвал `Task.Run(() => BuildReport(order))`. Сработал таймер сброса кэша. Ответила база, и код после `await` должен продолжиться.

Всё это — делегаты, которые ждут в очереди свободный поток пула. Такой кусок работы называется work item. Поток пула берёт его, выполняет и возвращается за следующим, а не умирает.

```mermaid
flowchart LR
    R["HTTP-запрос"] --> Q["очередь work items"]
    T["Task.Run(BuildReport)"] --> Q
    TM["callback таймера"] --> Q
    A["код после await"] --> Q
    Q --> W1["поток пула 1"]
    Q --> W2["поток пула 2"]
    Q --> W3["поток пула 3"]
```

Пул один на весь процесс. Поэтому долгий `Task.Run` в одном месте отнимает поток у обработки запросов в другом.

## Global and Local Queues

Чтобы потоки пула не толкались у одной общей очереди, у каждого из них есть ещё и своя.

Возьмём сервис, у которого сейчас два потока пула; такие потоки называют workers. Worker 1 обрабатывает запрос и внутри запускает три задачи через `Task.Run`: A, B и C. В это же время `Main` при старте запускает прогрев кэша через `Task.Run(WarmUp)`.

Задачи A, B и C ложатся в личную очередь worker 1, а не в общую. `Main` — не поток пула, личной очереди у него нет, поэтому `WarmUp` попадает в общую. Общая очередь, одна на весь пул, называется global queue. Личная очередь каждого потока пула — local queue.

```mermaid
flowchart TB
    M["Main: Task.Run(WarmUp)"] --> G["global queue: WarmUp"]
    W1["worker 1: обрабатывает запрос"] -->|"Task.Run x3"| L1["local 1: A,B,C"]
    L1 --> W1
    G --> W2["worker 2"]
    L2["local 2: пусто"] --> W2
```

Global queue общая, и все потоки пишут и читают её одновременно. С local queue владелец работает почти без синхронизации. Поэтому `Task.Run` внутри обработчика запроса дёшев: задача не идёт через общую очередь, а остаётся у текущего потока.

## Work Stealing

Свободный поток пула не засыпает, пока у соседа лежит работа: он забирает её себе.

Пусть worker 1 положил в свою local queue задачи A, B и C и занят запросом. Worker 2 закончил свою работу, его local queue пуста, global queue тоже. Тогда worker 2 заглядывает в очередь worker 1 и забирает оттуда A — самую старую задачу. Это и есть work stealing: поток берёт работу из чужой local queue.

Когда поток ищет следующий work item, он проверяет места строго по порядку:

```mermaid
flowchart TD
    S["worker ищет работу"] --> L{"своя local queue"}
    L -->|"есть"| L1["берёт самую новую: C"]
    L -->|"пусто"| G{"global queue"}
    G -->|"есть"| G1["берёт самую старую"]
    G -->|"пусто"| O{"чужие local queues"}
    O -->|"есть"| O1["забирает самую старую: A"]
    O -->|"пусто"| Z["ждёт новую работу"]
```

Свою очередь поток разбирает с конца, как стек: последней пришла C, её он и возьмёт. Это LIFO — last in, first out. Global queue и чужие очереди разбираются с начала, по порядку прихода, то есть FIFO.

У такого порядка две причины. Задачу C поток только что создал сам, её данные ещё лежат в кэше процессора, поэтому выгодно выполнить её сразу. А чужой поток берёт с другого конца очереди, чтобы почти не сталкиваться с её владельцем.

Зато страдает справедливость. Поток, который порождает задачи, в первую очередь разбирает именно их, а старые work items в global queue ждут, пока у потоков не опустеют свои очереди.

## Thread Injection

Пул не держит лишних потоков: до числа ядер он создаёт их по первому требованию, а дальше добавляет медленно. Такое добавление потоков называют thread injection.

Возьмём сервис на машине с 8 ядрами. Минимум потоков пула по умолчанию равен числу ядер, то есть 8. Это minimum threads — порог, до которого пул создаёт потоки сразу, по первому требованию. Пусть пришло 9 work items, и каждый на 30 секунд блокируется в синхронном вызове к медленному сервису. Первые восемь сразу получают потоки. Девятый ждёт в очереди: потоков уже не меньше минимума, и новый пул сразу не создаёт.

```mermaid
flowchart TD
    N["новый work item"] --> F{"есть свободный поток?"}
    F -->|"да"| R["выполняется сразу"]
    F -->|"нет"| M{"потоков меньше 8?"}
    M -->|"да"| C["новый поток сразу"]
    M -->|"нет"| Q["ждёт в очереди"]
    Q --> G["проверка раз в 500 ms"]
    G -->|"очередь стоит"| P["+1 поток"]
```

Дальше решает фоновая проверка. Пул регулярно смотрит, разбирается ли очередь, и если потоки давно не брали новую работу, добавляет один поток. Когда потоки заблокированы обычным синхронным вызовом, их число растёт примерно на один-два в секунду.

Пока очередь движется, пул подбирает число потоков опытом. Он понемногу меняет это число и смотрит, сколько work items завершается в секунду: стало больше — оставляет изменение, стало меньше — откатывает. Это называется hill climbing. Поэтому под CPU-работу пул не плодит потоки: лишние делили бы те же ядра.

Отсюда главная беда пула — всплеск блокирующей работы. Сотня запросов, которые синхронно ждут базу обычным блокирующим вызовом, займёт все потоки, а новые будут появляться по одному-два в секунду. Задержка ответов растёт на секунды при почти пустом CPU — это и называют thread pool starvation.

### Minimum Threads

Если всплески блокирующей работы неизбежны, минимум можно поднять. В коде это `ThreadPool.SetMinThreads`, в конфиге — `System.Threading.ThreadPool.MinThreads` в `runtimeconfig.json`. До нового минимума пул создаёт потоки сразу, без ожидания.

Это лечит симптом, а не причину. Каждый поток держит свой стек, и чем больше потоков, тем чаще ядра переключаются между ними. Документация прямо предупреждает: если поднять минимум без нужды, всё приложение может начать тормозить. Настоящее лечение — убрать блокировку и заменить синхронный вызов на `await`.

## Dedicated Threads

Работе, которая занимает поток на минуты или навсегда, место на своём потоке, а не в пуле.

Пример: сервис читает сообщения из `BlockingCollection` и весь свой срок жизни висит в ожидании следующего. Если запустить такой цикл через `Task.Run`, он навсегда заберёт один поток пула. Десять таких циклов на 8-ядерной машине займут весь минимум, и обычные запросы будут ждать, пока пул добавляет потоки по одному-два в секунду. Свой поток решает это сразу:

```csharp
void ConsumeInbox()
{
    foreach (var message in _inbox.GetConsumingEnumerable()) // ждёт, пока очередь пуста
        Handle(message);                                     // цикл кончится после CompleteAdding()
}

var consumer = new Thread(ConsumeInbox) { IsBackground = true, Name = "inbox-consumer" };
consumer.Start();
```

Короче то же самое делает `Task.Factory.StartNew(ConsumeInbox, TaskCreationOptions.LongRunning)`. На такую задачу .NET не берёт поток из пула, а создаёт новый background-поток, и взамен вы получаете `Task`, который можно ждать.

Background-потоки — это и потоки пула, и поток `LongRunning`. Процесс завершается, когда кончились foreground-потоки, и их работу не ждёт. Если работа должна держать процесс живым, нужен свой `Thread`: по умолчанию он foreground.

| Способ | Где выполняется | Когда подходит |
|---|---|---|
| `Task.Run` | поток пула | короткая работа |
| `StartNew` с `LongRunning` | новый background-поток | долгая синхронная работа, нужен `Task` |
| `new Thread` | новый поток со своими настройками | нужен foreground-поток или приоритет |

### LongRunning with async

Выделенный поток нужен только синхронной работе, которая его держит. Async-цикл поток не держит: пока идёт `await`, поток свободен, поэтому ему хватает пула.

С `LongRunning` и async-лямбдой легко ошибиться:

```csharp
Task.Factory.StartNew(async () =>
{
    while (!ct.IsCancellationRequested)
        await ProcessBatchAsync(ct); // continuation уже едет в пул
}, TaskCreationOptions.LongRunning); // ❌ поток создан зря
```

Как только `await` действительно приостановит метод, выделенный поток завершится, а остаток цикла будет выполняться на потоках пула. Вы заплатили за создание потока и ничего не получили. Долгую async-работу запускают обычным вызовом метода или через `Task.Run`.

## Key Takeaways

- Thread pool — один на процесс набор background-потоков, которые по очереди выполняют work items.
- Work item с потока пула ложится в его local queue, остальное — в общую global queue.
- Свою local queue поток разбирает с конца, global queue и чужие очереди — с начала. Забрать работу из чужой очереди — work stealing.
- До минимума, равного числу ядер, пул создаёт потоки по первому требованию, дальше при обычной блокировке — примерно один-два в секунду.
- Hill climbing подбирает число потоков по числу завершённых work items в секунду.
- Блокирующая работа на потоках пула даёт starvation: потоки медленно растут, CPU почти пустой.
- `SetMinThreads` лечит симптом и стоит памяти и переключений; лечение — убрать блокировку.
- Долгая синхронная работа — на свой поток или `LongRunning`; async-работе выделенный поток не нужен.

## Questions

> [!qard]- Зачем нужен thread pool, почему не создавать поток под каждую задачу?
> Создание потока стоит стека и структур в ядре, а короткая задача этого не окупает. Пул держит готовые потоки, которые по очереди выполняют work items.

> [!qard]- Куда попадает `Task.Run`: в global или local queue?
> Если вызван с потока пула — в local queue этого потока. С другого потока, например из `Main`, — в global queue.

> [!qard]- Что такое work stealing?
> Поток без работы забирает самую старую задачу из local queue другого потока. Свою очередь поток разбирает с конца, чтобы данные были в кэше, а чужую — с начала, чтобы не сталкиваться с владельцем.

> [!qard]- Как пул решает, сколько потоков создать?
> До минимума, по умолчанию равного числу ядер, — по первому требованию. Дальше добавляет по потоку, только если очередь стоит, а hill climbing подбирает число потоков по числу завершённых work items в секунду.

> [!qard]- Стоит ли поднимать `ThreadPool.SetMinThreads`?
> Только как временную меру против всплесков блокирующей работы. Лишние потоки стоят памяти и переключений, а причину — синхронную блокировку — это не убирает.

> [!qard]- Когда долгую работу запускать на выделенном потоке вместо `Task.Run`?
> Когда она синхронно держит поток минутами или весь срок жизни сервиса. Подходит `new Thread` или `StartNew` с `LongRunning`; async-циклу свой поток не нужен.

> [!qard]- Что не так с async-лямбдой в `StartNew` с `LongRunning`?
> Выделенный поток живёт только до первого `await`, который приостановит метод. Дальше код идёт на потоках пула, а поток был создан зря.

## References

- [The managed thread pool — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/threading/the-managed-thread-pool)
- [TaskScheduler Class: global and local queues, work stealing — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/fundamentals/runtime-libraries/system-threading-tasks-taskscheduler)
- [Threading config settings — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/threading)
- [Debug ThreadPool starvation — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-threadpool-starvation)
- [ThreadPool.SetMinThreads — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool.setminthreads)
- [BlockingCollection.GetConsumingEnumerable — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.blockingcollection-1.getconsumingenumerable)
- [Foreground and background threads — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/threading/foreground-and-background-threads)
- [dotnet/runtime: ThreadPoolWorkQueue.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/ThreadPoolWorkQueue.cs)
- [dotnet/runtime: PortableThreadPool.GateThread.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/PortableThreadPool.GateThread.cs)
- [dotnet/runtime: ThreadPoolTaskScheduler.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/Tasks/ThreadPoolTaskScheduler.cs)
