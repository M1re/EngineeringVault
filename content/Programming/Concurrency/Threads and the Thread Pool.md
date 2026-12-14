---
publish: true
title: Threads and the Thread Pool
created: 2026-07-09
modified: 2026-12-14T16:20:28.176Z
published: 2026-12-14T16:20:28.176Z
tags:
  - threads
  - thread-pool
  - concurrency
  - scheduling
summary: Thread — то, что OS ставит на ядро CPU; потоки дорогие, поэтому .NET выполняет работу на пуле долгоживущих потоков.
status: done
order: 2
prereqs:
  - "[[Multithreading]]"
---

> [!summary]
> **Thread** — поток инструкций, который OS ставит на ядро CPU. Поток дорогой: свой стек, дорогое создание и плата за каждый context switch. Поэтому .NET не создаёт поток на каждую задачу, а держит **Thread Pool** — набор долгоживущих потоков, которые берут задачи из очереди. На пуле работают `Task.Run`, continuation-ы после `await`, таймеры и I/O-колбэки, так что от пула зависят и throughput сервиса, и thread-pool starvation.

## The Thread

Ядро CPU выполняет инструкции одну за другой. **Thread** — один такой поток инструкций плюс состояние, чтобы его остановить и продолжить: **стек** (локальные переменные и цепочка вызовов) и **регистры** (в том числе адрес следующей инструкции).

**Почему на 8-ядерном ноутбуке процесс показывает 40 потоков?** Потому что слово «thread» означает три разных числа:

- **Cores** — физические ядра. Их 8.
- **Hardware threads** — сколько потоков CPU выполняет в один момент. Каждое ядро ведёт два (SMT, у Intel — Hyper-Threading), итого 16. Больше 16 одновременно не работает.
- **OS threads** — потоки, которые планирует OS. Их число не привязано к числу ядер. Остальные либо **blocked** (ждут I/O, lock или `Sleep`), либо **ready** и ждут свободное ядро.

Большинство из 40 потоков простаивает, и создал их runtime: GC, finalizer, таймеры, пул.

## Managed Threads

`new Thread(...)` не создаёт «лёгкий» поток. .NET просит у OS обычный OS thread, и OS его планирует. Managed thread стоит столько же, сколько OS thread: свой стек и работа OS по созданию. Слово «managed» не делает поток дешевле.

Объект `Thread` — обёртка над OS thread. Runtime держит её, потому что должен контролировать свои потоки:

- **Garbage collection.** GC сдвигает живые объекты и переписывает ссылки на них. Пока поток читает или пишет эти объекты, так делать нельзя. Поэтому GC сначала останавливает каждый поток в **safe point** — месте, где runtime знает, в каких регистрах и слотах стека лежат ссылки, — и сканирует его стек.
- **Identity.** У каждого потока есть `ManagedThreadId`. Это не id потока в OS.
- **Foreground или background.** Foreground-поток держит процесс живым: программа завершится только после последнего такого потока. Background не держит. `new Thread` создаёт foreground, все потоки пула — background.

```csharp
var worker = new Thread(Drain);
worker.IsBackground = true;   // этот поток не помешает процессу завершиться
worker.Start();
```

## Thread Cost

У потока три цены:

- **Стек.** 1.5 MB по умолчанию на Windows и macOS, 8 MB на Linux. 500 потоков резервируют сотни мегабайт до первой строчки работы.
- **Создание.** OS выделяет стек и регистрирует поток в планировщике. Для задачи на 50 микросекунд это дороже самой задачи.
- **Context switch.** Runnable-потоков больше, чем ядер, и планировщик постоянно снимает один поток и ставит другой. Причины две. Поток **блокируется** на I/O, lock или `Sleep` и сам отдаёт ядро. Или планировщик **снимает его с ядра** (preemption), когда кончился time slice. Ядро OS сохраняет регистры и instruction pointer старого потока и загружает состояние нового. Это микросекунда-две.

Главная цена переключения — **кэш**. Пока поток работает, кэш ядра заполняется его данными. Следующий поток вытесняет их своими. Когда первый поток вернётся, он ждёт, пока данные снова приедут из RAM. Поэтому, когда runnable-потоков больше, чем hardware threads, ядра тратят время на переключения и прогрев кэша, и общий throughput падает.

## The Thread Pool

Сервер выполняет огромное число крошечных задач: разобрать запрос, продолжить `await`. Создавать и убивать поток под каждую — дороже самой работы.

Пул убирает эту цену. Он держит рабочие потоки живыми, и ни один поток не создаётся и не уничтожается на задачу. Задача попадает в очередь, свободный worker thread её берёт, выполняет и возвращается за следующей. Напрямую пул почти не используют, только через API поверх него:

```csharp
Task.Run(() => ResizeImage(upload));   // ResizeImage выполнится на worker thread пула
```

Worker thread общий, а не твой. Отсюда два правила: не блокировать его надолго и не хранить на нём состояние — следующая задача на этом потоке будет чужой.

**Очереди.** Одна общая очередь под одним lock стала бы узким местом. Поэтому есть **global queue** и **local queue** у каждого worker thread. Внешний `Task.Run` кладёт задачу в global queue, а задача, созданная внутри задачи пула, попадает в local queue своего потока. Worker ищет работу в таком порядке:

1. Своя local queue, самая новая задача (LIFO): без lock, и её данные ещё в кэше.
2. Global queue, самая старая задача (FIFO).
3. Чужая local queue, самая старая задача (FIFO) — **work-stealing**.

Work-stealing — последний шаг. Пустая своя очередь не значит «сразу воровать»: сначала проверяется global queue.

```mermaid
flowchart TD
    W[Worker thread needs a job] --> L{Own local queue has a job?}
    L -- yes, take newest (LIFO) --> R[Run the job]
    L -- no --> G{Global queue has a job?}
    G -- yes, take oldest (FIFO) --> R
    G -- no --> S{Another local queue has a job?}
    S -- yes, steal oldest (FIFO) --> R
    S -- no --> I[Wait]
```

## Pool Sizing

Мало потоков — задачи ждут при свободных ядрах. Много — машина занята переключениями. Пул подбирает число потоков на ходу.

`ThreadPool.SetMinThreads(workerThreads, completionPortThreads)` задаёт нижнюю границу для worker и I/O-потоков. По умолчанию она около числа процессоров. Выше границы работают два механизма:

- **Starvation avoidance.** Задачи в очереди есть, а очередь не уменьшается — пул считает, что потоки застряли, и добавляет поток. Не чаще одного примерно раз в 500 ms.
- **Hill climbing.** Пул меряет, сколько задач завершается в секунду, пробует изменить число потоков и оставляет изменение, если завершается больше. Это настройка на throughput, а не реакция на блокировку.

Оба работают одновременно. Из-за медленного добавления потоков внезапная волна блокирующей работы сразу поднимает latency. Начиная с .NET 6 пул распознаёт часть блокирующих вызовов и добавляет потоки быстрее, но полагаться на это нельзя.

## Async Continuations

Когда `await` ждёт I/O, никакой поток не ждёт вместе с ним. Когда I/O завершился, continuation (код после `await`) встаёт в очередь пула, и его берёт свободный worker. В desktop UI и старом ASP.NET continuation вместо этого идёт в захваченный `SynchronizationContext`, если не стоит `ConfigureAwait(false)`.

Отсюда два термина. «`await` освобождает поток» — worker вернулся в пул. **Thread-pool starvation** — все worker threads заблокированы, и continuation-ам в очереди не на чем выполняться.

## Pitfalls & Trade-offs

**1. Sync-over-async блокирует worker и морит пул голодом.**

```csharp
// ❌ BAD: worker стоит на всём походе в базу
Task.Run(() =>
{
    var user = _repo.LoadUserAsync(id).GetAwaiter().GetResult();
    SendWelcome(user);
});

// ✅ GOOD: worker свободен, пока идёт запрос
Task.Run(async () =>
{
    var user = await _repo.LoadUserAsync(id);
    SendWelcome(user);
});
```

Worker занят всё время round-trip в базу, а не микросекунды реальной работы. Под нагрузкой так блокируется каждый worker, а пул добавляет потоки всего около двух в секунду. Очередь растёт.

**2. Долгая работа не для пула.** Задача на минуты или блокировка на lock или файле держит worker всё это время.

```csharp
Task.Factory.StartNew(PollDeviceForever, TaskCreationOptions.LongRunning);
```

`LongRunning` — только подсказка планировщику. Гарантированный отдельный поток даёт `new Thread`.

**3. Поток на каждый элемент.** `new Thread(() => Index(row)).Start()` в цикле по миллиону строк резервирует гигабайты стеков и вызывает постоянные переключения. `Task.Run(() => Index(row))` делает ту же работу на потоках пула.

**4. Всплеск после простоя.** После простоя есть только минимум потоков. 300 задач, которые блокируются на I/O, разом занимают все потоки, и остальные ждут, пока пул добавляет по потоку раз в ~500 ms. При таком профиле нагрузки поднимают минимум:

```csharp
ThreadPool.SetMinThreads(workerThreads: 200, completionPortThreads: 200);
```

Выигрыш: потоки появляются без задержки. Цена: при CPU-bound нагрузке runnable-потоков больше, чем ядер, и растут переключения. Поднимают по профилю, а не по умолчанию.

**5. `[ThreadStatic]` не переживает `await`.** Continuation может выполнить другой worker, и значение пропадёт.

```csharp
[ThreadStatic] static string _correlationId;
_correlationId = ctx.Id;
await _next(ctx);
Log(_correlationId);   // может быть null: продолжил другой поток
```

`AsyncLocal<T>` следует за асинхронным вызовом через `await`, а не за потоком.

**6. Задачи пула идут параллельно, и общее состояние гоняется.** Любое изменяемое состояние, общее для задач, — [[Race Conditions|race condition]]. Нужен [[Locks and Synchronization|lock]] или `Interlocked`.

```csharp
var counts = new Dictionary<string, int>();
Parallel.ForEach(events, e => counts[e.Type] = counts.GetValueOrDefault(e.Type) + 1);   // ❌ Dictionary не thread-safe: параллельные записи его ломают
```

## In Production

Checkout вызывает платёжный шлюз. С одним тестировщиком всё быстро. В распродажу endpoint падает по таймаутам, и сервер мощнее не помогает.

```csharp
// ❌ BAD
[HttpPost("checkout")]
public IActionResult Checkout(Cart cart)
{
    var result = _gateway.ChargeAsync(cart).Result;   // worker заблокирован ~300 ms
    return Ok(result);
}
```

Каждый запрос держит worker 300 ms. При нескольких сотнях одновременных checkout заблокированы все потоки, а новые ждут темпа пула — около двух потоков в секунду. Ответ растёт с 300 ms до нескольких секунд. Падают health checks, балансировщик выводит инстансы и переносит их трафик на оставшиеся, которые блокируются ещё быстрее. Один `.Result` превращает пик трафика в outage.

```csharp
// ✅ GOOD
[HttpPost("checkout")]
public async Task<IActionResult> Checkout(Cart cart)
{
    var result = await _gateway.ChargeAsync(cart);   // worker возвращается в пул на время вызова
    return Ok(result);
}
```

Теперь worker занят микросекунды вокруг вызова, и несколько потоков обслуживают тысячи checkout. `SetMinThreads` может помочь во время инцидента, но причина — блокирующий `.Result`, и чинит систему только его удаление.

## Questions

> [!qard]- На машине 8 ядер, а процесс показывает 40 потоков. Как так?
> «8 cores, 16 threads» — про железо: 8 ядер, каждое ведёт два hardware thread через SMT, одновременно работают 16.
> 40 — это OS threads, их число не привязано к числу ядер. Несколько работают, остальные blocked или ready и ждут ядро.
> Большинство создал runtime: GC, finalizer, таймеры, пул.

> [!qard]- Managed thread дешевле OS thread? Что добавляет .NET?
> Нет. `new Thread()` просит OS создать настоящий поток, цена та же.
> .NET отслеживает поток, потому что GC должен остановить его в safe point и просканировать стек — так можно только со своим потоком.
> Ещё runtime даёт `ManagedThreadId` (не id в OS) и флаг foreground/background, который решает, держит ли поток процесс живым.

> [!qard]- В чём настоящая цена context switch?
> Не в сохранении регистров — это микросекунда-две. Главное — кэш: новый поток вытесняет данные старого, и старый потом ждёт их из RAM.
> Поэтому, когда runnable-потоков больше, чем hardware threads, throughput падает, а не растёт.

> [!qard]- У worker thread пустая local queue. Куда он смотрит дальше?
> В global queue, а не в чужую очередь. Порядок: своя local queue (LIFO), global queue (FIFO), чужая local queue (FIFO).
> Work-stealing — последний шаг, только когда пуста и global queue. Своя очередь LIFO, потому что без lock и данные свежей задачи ещё в кэше.

> [!qard]- Почему один `.Result` на горячем пути кладёт сервис под нагрузкой?
> `.Result` держит worker всё время ожидания, а не микросекунды работы. Под нагрузкой так заблокирован каждый worker.
> Новым запросам и continuation-ам, которые освободили бы потоки, не на чем выполняться, а пул добавляет потоки около двух в секунду. Это thread-pool starvation.
> `SetMinThreads` смягчает симптом, лечит только `await` вместо блокировки.

> [!qard]- Чем starvation avoidance отличается от hill climbing?
> Starvation avoidance реагирует на застрявшие потоки: очередь не уменьшается — добавить поток, примерно раз в 500 ms.
> Hill climbing настраивает throughput: меряет завершённые задачи в секунду и сдвигает число потоков туда, где их больше.
> Работают одновременно. Ни один не спасает от массовой блокировки быстро, поэтому sync-over-async опасен.

## Related

- [[Async and Await]]. Continuation-ы и I/O-колбэки выполняются на этом пуле; starvation — пул без свободных потоков.
- [[Multithreading]]. Пул даёт параллелизм по ядрам; async даёт конкурентность без потоков.
- [[Locks and Synchronization]]. `lock`, `SemaphoreSlim`, `Interlocked` для общего состояния задач пула.
- [[Race Conditions]] и [[Deadlocks]]. Опасности множества одновременно работающих потоков.

## References

- [Managed and unmanaged threading in Windows (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/managed-and-unmanaged-threading-in-windows). The managed-to-OS-thread relationship and `ManagedThreadId`.
- [Foreground and background threads (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/foreground-and-background-threads). Which threads keep the process alive.
- [The managed thread pool (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/threading/the-managed-thread-pool). Queuing work, worker vs completion-port threads, min/max.
- [Debug thread pool starvation (.NET)](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-threadpool-starvation). The starvation symptom and the ~500 ms injection.
- [.NET ThreadPool starvation, and how queuing makes it worse (Criteo)](https://medium.com/criteo-engineering/net-threadpool-starvation-and-how-queuing-makes-it-worse-512c8d570527). The local and global queues and the work-stealing order.
