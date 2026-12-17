---
title: "Async and Await"
summary: "Во что компилятор превращает async-метод: state machine с MoveNext, быстрый путь через IsCompleted и box в куче при первой приостановке. Отсюда — на каком потоке идёт код после await, сколько стоит вызов и куда деваются исключения."
tags: [async, await, task, concurrency, thread-pool]
format: focused
status: in-progress
publish: true
order: 6
created: 2026-07-11
---

> [!summary]
> `async` не создаёт потоков: компилятор режет метод по `await` и превращает его в state machine, которую можно остановить и продолжить позже. Пока ожидание завершается сразу, метод работает как обычный синхронный код. Приостановился — state machine переезжает в кучу, поток свободен, а continuation после `await` выполнит тот, кого выберет контекст.

## Async State Machine

`async` не делает метод фоновым и не создаёт потоков. Это инструкция компилятору: тело метода уезжает в отдельный сгенерированный тип — state machine, а на месте метода остаётся короткий stub с той же сигнатурой.

Возьмём обычный метод сервиса заказов:

```csharp
public async Task<Order> GetOrderAsync(int id)
{
    var key = $"order:{id}";
    var cached = await _cache.GetAsync(key);
    if (cached is not null) return cached;
    var order = await _db.LoadOrderAsync(id);
    await _cache.SetAsync(key, order);
    return order;
}
```

Метод должен уметь остановиться на любом `await` и продолжить позже, возможно на другом потоке. Локальные переменные в stack frame до этого момента не доживут, поэтому всё, что нужно после `await`, компилятор делает полями state machine. Рядом с ними лежат номер текущего `await` и builder — служебный объект, который создаёт задачу для вызывающего и потом завершает её результатом или исключением.

```text
state machine для GetOrderAsync (Release)
┌────────────┬───────────────────────────────┐
│ state      │ номер await, на котором стоим │
│ builder    │ AsyncTaskMethodBuilder<Order> │
│ this, id   │ параметры метода              │
│ key, order │ нужны после await             │
└────────────┴───────────────────────────────┘
cached — не поле: после await она не нужна
```

В Release полем становится только локальная переменная, значение которой должно пережить `await`. В Debug полями становятся все локальные переменные, чтобы отладчик видел их после любого `await`.

Stub делает три вещи: создаёт state machine, копирует в неё параметры и запускает. Упрощённо он выглядит так:

```csharp
public Task<Order> GetOrderAsync(int id)
{
    var sm = new GetOrderStateMachine { _this = this, id = id, state = -1 };
    sm.builder = AsyncTaskMethodBuilder<Order>.Create();
    sm.builder.Start(ref sm); // вызывает sm.MoveNext() прямо сейчас, на этом же потоке
    return sm.builder.Task;
}
```

`MoveNext` — это и есть тело вашего метода, перенесённое в state machine, и `Start` вызывает его синхронно. Поэтому всё до первого `await`, который реально приостановит метод, выполняется на потоке вызывающего, как в обычном методе. Тяжёлый расчёт или парсинг большого JSON перед первым `await` блокирует вызывающего так же, как синхронный код. А метод с `async`, но без единого `await` отработает целиком синхронно.

Из полей вытекают и запреты. Поле не может указывать внутрь stack frame, поэтому async-метод не принимает `ref`, `in` и `out` параметры и параметры типа `Span<T>`. Локальный `Span<T>` в async-методе можно объявить, но пережить `await` он не может.

### Runtime Async

В .NET 11 появился runtime async — режим, в котором компилятор не генерирует state machine, а приостановку и возобновление берёт на себя сам runtime. Библиотеки .NET 11 уже собраны так. Свой проект включают явно, флагом `runtime-async=on` в `<Features>`, а без него ваш код по-прежнему компилируется в state machine.

## MoveNext

`MoveNext` — это всё тело метода, разрезанное по `await` на куски. Поле `state` говорит, с какого куска продолжить при следующем вызове.

Каждый `await x` компилятор раскрывает через awaiter — объект, который возвращает `x.GetAwaiter()`. У awaiter-а три члена:

- **`IsCompleted`** отвечает, готов ли результат прямо сейчас.
- **`OnCompleted`** подписывает continuation — код, который вызовут, когда результат появится. В сгенерированном коде эту подписку оформляет builder.
- **`GetResult`** отдаёт результат или бросает исключение операции.

```csharp
// var order = await _db.LoadOrderAsync(id); превращается в:
var awaiter = _db.LoadOrderAsync(id).GetAwaiter();
if (!awaiter.IsCompleted)
{
    state = 1; _awaiter1 = awaiter;                         // запомнили, где стоим
    builder.AwaitUnsafeOnCompleted(ref awaiter, ref this);  // MoveNext станет continuation
    return;                                                 // поток свободен
}
order = awaiter.GetResult();
```

Главная строка здесь — `return`. `MoveNext` выходит, поток возвращается к вызывающему или в Thread Pool, и пока идёт запрос к базе, метод не занимает ни одного потока. Ожидающий запрос — это объект в куче, а не заблокированный поток. Поэтому сервер на async держит тысячи ожидающих запросов на небольшом Thread Pool.

Когда задача завершится, `MoveNext` вызовут снова. Теперь он должен попасть не в начало метода, а за тот `await`, на котором остановился. Для этого в начале `MoveNext` стоит `switch` по `state`:

```csharp
switch (state)
{
    case 1:                    // вернулись после LoadOrderAsync
        awaiter = _awaiter1;   // достали awaiter из поля
        state = -1;            // снова «выполняемся»
        goto afterLoad;        // прыжок за await, к GetResult()
}
```

Дальше код идёт до следующего `await` или до конца метода, а в конце `state` становится `-2`: метод завершён.

## IsCompleted Fast Path

Если к моменту `await` операция уже завершилась, метод не приостанавливается. `IsCompleted` возвращает `true`, `MoveNext` сразу зовёт `GetResult` и идёт дальше на том же потоке, как обычный код.

Так бывает постоянно: данные уже в буфере `Stream`, `SemaphoreSlim.WaitAsync` на свободном семафоре, кэш вернул `Task.FromResult`. Быстрый путь дешёвый: state machine не копируется в кучу, нет подписки и нет смены потока.

Но у него есть обратная сторона. Метод, у которого все `await` завершаются синхронно, от начала до конца работает на потоке вызывающего и не отпускает его. Цикл по данным, которые уже в памяти, может надолго занять поток Thread Pool, хотя код выглядит асинхронным. Отдать поток принудительно можно через `await Task.Yield()`: его awaiter всегда отвечает `IsCompleted = false`.

```csharp
foreach (var line in lines)          // 100 000 строк уже в памяти
{
    await ProcessAsync(line);        // завершается синхронно: поток не отпускаем
    if (++processed % 1000 == 0)
        await Task.Yield();          // настоящая приостановка, continuation уйдёт в очередь
}
```

## State Machine Boxing

В Release компилятор делает state machine struct, а в Debug — class. Struct выбран ради быстрого пути: пока метод не приостановился, state machine лежит в stack frame stub-а, и куча не нужна.

Class в Debug нужен для Edit and Continue — правки кода прямо во время отладки. Правка может добавить в state machine новые поля, а CLR не умеет добавлять поля в struct.

При первой настоящей приостановке builder создаёт в куче box — объект `AsyncStateMachineBox<TStateMachine>` — и копирует struct внутрь. Box наследует `Task<TResult>`, поэтому один объект играет три роли:

- **Задача вызывающего.** Именно его вернул stub.
- **Хранилище полей.** Внутри лежит копия struct со всеми переменными.
- **Continuation.** Box подписан на ожидаемую задачу и сам вызовет `MoveNext`.

Следующие приостановки того же вызова используют тот же box. Если `await` ждёт `Task` в ASP.NET Core, других аллокаций нет. В UI-приложениях каждая приостановка добавляет ещё небольшой объект, который отправляет continuation в UI-поток.

```text
до первой приостановки          после первой приостановки
stack frame stub-а              куча
┌───────────────────┐  копия    ┌──────────────────────────────┐
│ struct            │ ───────▶  │ AsyncStateMachineBox         │
│ state = -1        │           │ он же Task<Order>            │
│ поля, builder     │           │ StateMachine: копия struct   │
└───────────────────┘           └──────────────────────────────┘
```

Сколько аллоцирует вызов, зависит от того, как метод завершился:

| Как завершился метод | Что аллоцируется |
|---|---|
| Приостановился хотя бы раз | box, он же задача |
| Синхронно, `async Task` | ничего: возвращается готовый `Task.CompletedTask` |
| Синхронно, `async Task<T>` | новая `Task<T>`, если результата нет в кэше runtime |

Кэш runtime держит готовые задачи лишь для пары значений вроде `null`, `true`, `false` и маленьких `int`. Поэтому метод, который почти всегда отвечает из кэша приложения, всё равно аллоцирует `Task<T>` на каждый вызов. Эту аллокацию убирает `ValueTask<T>`: синхронный результат он возвращает без объекта в куче.

Размер box зависит от полей. Каждая переменная, которая живёт через `await`, едет в кучу на каждый приостановившийся вызов. А в Debug полями становятся все локальные переменные, поэтому аллокации async-кода меряют только в Release.

## Continuations

Код после `await` — continuation — не привязан к какому-то потоку заранее. Кто его выполнит, решается в момент приостановки: awaiter смотрит, есть ли SynchronizationContext. Это объект, который знает, куда отправлять работу в данной среде. В WPF и WinForms он ставит её в очередь UI-потока.

```mermaid
flowchart TD
    A["await, задача не готова"] --> B{"SynchronizationContext?"}
    B -- "есть" --> C["в очередь контекста"]
    B -- "нет" --> D["box подписан на задачу"]
    D --> E["MoveNext на завершившем потоке"]
```

В ASP.NET Core и консольных приложениях контекста нет. Тогда box подписывается на задачу напрямую, и поток, который завершил задачу, обычно сам сразу выполняет `MoveNext`.

| Среда | Кто выполнит continuation |
|---|---|
| WPF, WinForms | UI-поток, через очередь сообщений |
| ASP.NET Core, консоль, Worker Service | поток Thread Pool, обычно тот, что завершил задачу |
| `ConfigureAwait(false)` в любой среде | как без контекста: контекст не захватывается |

Отсюда несколько практических следствий:

- **Поток после `await` может быть другим.** Значения `[ThreadStatic]` и `Thread.CurrentThread` до и после `await` могут не совпадать, поэтому код не должен на них полагаться.
- **`lock` не может пересечь `await`.** Monitor отпускает только поток, который его взял, поэтому компилятор не даёт написать `await` внутри `lock`. Для `lock` в async-коде есть `SemaphoreSlim.WaitAsync`.
- **AsyncLocal переживает смену потока.** Значения `AsyncLocal<T>` runtime сохраняет при приостановке и восстанавливает перед `MoveNext`, даже с `ConfigureAwait(false)`.

### Deadlock on .Result

Классический deadlock собирается из UI-контекста и блокирующего ожидания. UI-поток вызывает `LoadAsync().Result` и ждёт. Метод внутри дошёл до `await`, захватил контекст, и когда задача завершилась, его continuation встала в очередь UI-потока.

```mermaid
sequenceDiagram
    participant UI as UI-поток
    participant Q as очередь UI
    UI->>UI: LoadAsync().Result, ждёт
    Note over Q: continuation LoadAsync
    Q--xUI: поток занят ожиданием
    Note over UI,Q: никто не продвинется
```

Но UI-поток занят ожиданием `.Result` и очередь не разбирает. `LoadAsync` не может завершиться без continuation, а `.Result` не может вернуться без `LoadAsync`. В ASP.NET Core контекста нет, поэтому такого deadlock там нет, но поток Thread Pool всё равно простаивает в ожидании.

### RunContinuationsAsynchronously

Раз continuation выполняет поток, завершивший задачу, страдает код, который сам завершает задачи. Типичный случай — клиент, который сопоставляет ответы из сокета с ожидающими запросами через `TaskCompletionSource`. Цикл чтения вызывает `SetResult`, и без флага весь код вызывающего после `await` выполнится прямо внутри этого вызова. Пока он работает, остальные ответы ждут.

```csharp
// где создаётся ожидание ответа
var bad = new TaskCompletionSource<Response>();             // ❌ continuation внутри SetResult
var good = new TaskCompletionSource<Response>(
    TaskCreationOptions.RunContinuationsAsynchronously);    // ✅ continuation уйдёт в Thread Pool

// цикл чтения ответов из сокета
_pending[response.Id].SetResult(response);
```

С флагом `SetResult` только ставит continuation в очередь Thread Pool, и цикл сразу читает следующий ответ.

## Exceptions

async-метод не бросает исключение вызывающему напрямую. `MoveNext` оборачивает тело в `try/catch`, и любое исключение, даже до первого `await`, уходит в builder, а задача завершается с ошибкой.

```csharp
public async Task SendAsync(Order order)
{
    ArgumentNullException.ThrowIfNull(order);
    await _bus.PublishAsync(order);
}

var task = SendAsync(null); // исключения нет, task уже завершена с ошибкой
await task;                 // ArgumentNullException вылетает здесь
```

Бросает исключение `await`: `GetResult` достаёт его из задачи и бросает с исходным stack trace. Что именно лежит в задаче, зависит от её состояния:

| Состояние задачи | Когда | `Task.Exception` | Что бросит `await` |
|---|---|---|---|
| Faulted | любое другое исключение | `AggregateException` со всеми исключениями | первое из них |
| Canceled | `OperationCanceledException` | `null` | исключение отмены |

Отсюда поведение `Task.WhenAll`. Если упали три задачи, `await Task.WhenAll(...)` бросит только первое исключение. Чтобы увидеть все, сохраните задачу от `WhenAll` и после `catch` прочитайте её `Exception.InnerExceptions`.

Задачу, которую никто не дождался, исключение не роняет: оно просто лежит внутри. Когда GC соберёт такую задачу, runtime вызовет событие `TaskScheduler.UnobservedTaskException`, но с .NET 4.5 процесс по умолчанию продолжает работать. Поэтому `_ = SendAsync(order)` без обработки ошибок тихо теряет исключения.

### Async Void

У `async void` метода нет задачи, поэтому исключению некуда лечь. Builder бросает его заново: в захваченный SynchronizationContext, а если его нет — в Thread Pool. Там его никто не поймает, и по умолчанию процесс падает.

| | `async Task` | `async void` |
|---|---|---|
| Где исключение | лежит в задаче, пока её не дождутся | брошено в контекст или Thread Pool |
| Если не обработать | событие UnobservedTaskException, процесс жив | процесс падает |
| Можно дождаться | да | нет |

`async void` оправдан только в обработчиках событий UI, и там тело оборачивают в `try/catch`. Но чаще он появляется незаметно, когда async-лямбду передают туда, где ждут `Action`:

```csharp
orders.ForEach(async o => await _bus.PublishAsync(o)); // ❌ лямбда стала async void
foreach (var o in orders) await _bus.PublishAsync(o);   // ✅ исключение придёт сюда
```

Первая строка запускает все публикации и сразу идёт дальше. Ошибка брокера в любой из них уронит процесс.

## Async Elision

Если метод только передаёт чужую задачу дальше, `async` и `await` можно убрать и вернуть `Task` напрямую. Это называют elision: нет state machine, нет box, на один слой меньше.

```csharp
public Task<Order> GetAsync(int id) => _inner.GetAsync(id); // ✅ чистый проброс
```

Но без state machine пропадает всё, что она давала. `using` и `finally` срабатывают, когда метод вернул задачу, а не когда задача завершилась:

```csharp
public Task<string> ReadAsync(string path)
{
    using var reader = new StreamReader(path);
    return reader.ReadToEndAsync(); // ❌ reader закроется до конца чтения
}
```

С `return await reader.ReadToEndAsync()` в async-методе `Dispose` вызовется после чтения. Есть ещё два отличия:

- **Исключения летят из вызова.** Проверка аргументов в не-async методе бросает сразу, а не на `await`.
- **Метод пропадает из stack trace.** Обычный async-метод попадает в stack trace, потому что его `await` бросает исключение заново из его кода. У метода без `await` такого шага нет, и исключение проходит мимо него.

Поэтому elision оставляют для однострочного проброса без `using` и `try`. В остальном коде пишут `async` и `await`: одна state machine стоит меньше, чем такая ошибка.

## Key Takeaways

- `async` не создаёт потоков: компилятор делает из метода stub и state machine, и код до первой настоящей приостановки идёт на потоке вызывающего.
- `MoveNext` — тело метода, разрезанное по `await`. Поле `state` хранит точку возврата, а `return` из `MoveNext` освобождает поток.
- Если `IsCompleted` вернул `true`, `await` не приостанавливает метод: тот же поток, без копирования state machine в кучу.
- В Release state machine — struct, в Debug — class. При первой приостановке struct копируется в box, который сам является задачей.
- Continuation запускает SynchronizationContext, если он есть, иначе обычно поток, завершивший задачу. AsyncLocal переживает смену потока, `lock` через `await` запрещён.
- Исключение async-метода лежит в задаче и бросается на `await`; `await` отдаёт первое из них.
- `async void` бросает исключение в контекст или Thread Pool и по умолчанию роняет процесс.
- Elision экономит state machine, но ломает `using` и переносит исключения в момент вызова.

## Questions

> [!qard]- Во что компилятор превращает async-метод?
> В stub с той же сигнатурой и state machine. Тело уезжает в `MoveNext`, разрезанное по `await`, а параметры и переменные, нужные после `await`, становятся полями.

> [!qard]- Создаёт ли `await` новый поток?
> Нет. Код до первой настоящей приостановки идёт на потоке вызывающего. После приостановки поток освобождается, а continuation выполнит поток из контекста или тот, что завершил задачу.

> [!qard]- Что происходит при `await` уже завершённой задачи?
> `IsCompleted` возвращает `true`, и `MoveNext` сразу зовёт `GetResult` на том же потоке. Нет приостановки, подписки и копирования state machine в кучу.

> [!qard]- Почему state machine — struct в Release и class в Debug?
> Struct не трогает кучу, пока метод завершается синхронно. В Debug нужен class для Edit and Continue: правка может добавить поля, а CLR не добавляет поля в struct.

> [!qard]- Сколько аллокаций стоит вызов async-метода?
> При приостановке — box, который сам является задачей; при ожидании `Task` в ASP.NET Core других аллокаций нет. При синхронном завершении `async Task` ничего не аллоцирует, а `async Task<T>` создаёт задачу, если результата нет в маленьком кэше runtime.

> [!qard]- Почему `.Result` на UI-потоке даёт deadlock?
> Continuation метода встаёт в очередь UI-потока, а UI-поток заблокирован на `.Result` и очередь не разбирает. Метод не может завершиться, а `.Result` не может вернуться.

> [!qard]- Почему `async void` опасен?
> Исключению некуда лечь: оно бросается в SynchronizationContext или Thread Pool и по умолчанию роняет процесс. К тому же вызывающий не может дождаться завершения.

> [!qard]- Что бросит `await Task.WhenAll`, если упали три задачи?
> Только первое исключение. Все три лежат в `Exception.InnerExceptions` задачи, которую вернул `WhenAll`.

> [!qard]- Почему нельзя `await` внутри `lock`?
> Continuation может выполниться на другом потоке, а Monitor отпускает только поток-владелец, поэтому компилятор это запрещает. Для async-кода есть `SemaphoreSlim.WaitAsync`.

> [!qard]- Когда можно вернуть `Task` без `async` и `await`?
> Когда метод просто пробрасывает задачу без `using` и `try`. Иначе ресурс закроется до завершения задачи, а исключения полетят из вызова, а не из `await`.

> [!qard]- Генерирует ли компилятор state machine в .NET 11?
> По умолчанию для вашего кода — да. Runtime async, где приостановкой управляет сам runtime, включают флагом `runtime-async=on`; библиотеки .NET 11 уже собраны так.

## References

- [How Async/Await Really Works in C# — .NET Blog](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/)
- [ConfigureAwait FAQ — .NET Blog](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
- [Task asynchronous programming model — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/task-asynchronous-programming-model)
- [Errors and warnings for async and await — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors)
- [What's new in C# 13: ref and unsafe in async methods — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13)
- [Runtime async — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/runtime-async)
- [dotnet/runtime: AsyncTaskMethodBuilderT.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncTaskMethodBuilderT.cs)
- [dotnet/runtime: AsyncVoidMethodBuilder.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncVoidMethodBuilder.cs)
- [dotnet/runtime: Task.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/Tasks/Task.cs)
- [ASP.NET Core Async Guidance — David Fowler](https://github.com/davidfowl/AspNetCoreDiagnosticScenarios/blob/master/AsyncGuidance.md)
