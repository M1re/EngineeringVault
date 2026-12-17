---
title: "Async and Await"
summary: "Во что компилятор превращает async-метод: state machine с MoveNext, быстрый путь через IsCompleted и box при первой приостановке. Отсюда цена await, поток для continuation, судьба исключений и Runtime Async в .NET 11."
tags: [async, await, task, concurrency, thread-pool]
format: focused
status: in-progress
publish: true
order: 6
created: 2026-07-11
---

> [!summary]
> `async` и `await` не создают потоков. Компилятор превращает метод в state machine: на каждом `await` она либо идёт дальше синхронно, либо сохраняет своё состояние в поля и отдаёт поток. Из этого устройства вытекает всё остальное: сколько стоит async-метод, на каком потоке продолжится код, куда деваются исключения и чем опасен `async void`.

## Suspension and Continuation

Async-метод выполняется синхронно, прямо на потоке вызывающего, до первого `await`, которому есть что ждать. Там метод приостанавливается и сразу возвращает вызывающему незавершённую задачу.

Остаток метода после `await` регистрируется как continuation — код, который выполнится, когда операция завершится. `await` не блокирует поток: тот возвращается к вызывающему и занимается своими делами. Когда метод дойдёт до конца, задача завершится, и в ней сохранится результат.

Сами `async` и `await` новых потоков не создают. Async-метод не работает на собственном потоке и занимает поток только пока реально выполняет код.

```csharp
public async Task<Receipt> PayAsync(Order order)
{
    Validate(order);                                 // синхронно, на потоке вызывающего
    var payment = await _gateway.ChargeAsync(order); // здесь метод может приостановиться
    return new Receipt(payment.Id);                  // continuation
}
```

```text
поток 1:  Caller → PayAsync до await → получил Task → Caller идёт дальше
          . . . платёж идёт, метод не занимает поток . . .
поток N:  continuation → new Receipt → задача завершена с результатом
```

## Async State Machine

Компилятор разрезает async-метод на два куска. Снаружи остаётся stub — метод с той же сигнатурой. Всё тело уезжает в метод `MoveNext` сгенерированного типа — state machine, которая помнит, где метод остановился и с какими данными.

В полях state machine лежит всё, что должно пережить `await`:

- **Параметры** метода.
- **Состояние** `<>1__state` — номер места, где метод остановился.
- **Локальные переменные**, которые нужны после `await`.
- **Builder** — объект, который выдаёт задачу вызывающему и потом завершает её.

Stub заполняет поля, ставит состояние в -1 и вызывает `builder.Start`. `Start` тут же, на потоке вызывающего, выполняет первый `MoveNext`. Отсюда и синхронная часть до первого `await`.

```csharp
public async Task<Order> LoadOrderAsync(int id)
{
    var sw = Stopwatch.StartNew();
    var row = await _db.QueryOrderAsync(id); // row получает значение после await
    _log.Info($"loaded in {sw.Elapsed}");    // sw нужен после await
    return Map(row);
}
```

```text
LoadOrderAsync(id)                ← stub
  sm.id = id
  sm.<>1__state = -1
  sm.builder.Start(ref sm)        → первый MoveNext, тот же поток
  return задача builder-а

struct StateMachine               ← сгенерированный тип
  int        <>1__state
  builder    задача для Caller
  int        id                   ← параметр
  Stopwatch  sw                   ← нужен после await
  MoveNext()                      ← тело метода
```

Значение `row` появляется только после `await` и не должно пережить ни один `await`. Поэтому в Release `row` остаётся обычной локальной переменной.

`Span<T>` нельзя держать через `await`: он не может стать полем state machine.

## MoveNext

В `MoveNext` лежит преобразованное тело исходного метода. Его вызывают несколько раз: первый раз `Start`, потом — каждый раз, когда завершилась операция, на которой метод приостановился.

Откуда продолжать, `MoveNext` узнаёт по полю `<>1__state`:

- **-1** — `MoveNext` запущен впервые или выполняется прямо сейчас.
- **0, 1, 2…** — метод приостановлен на `await` с этим номером. Номера обычно идут по порядку `await` в исходном коде.
- **-2** — метод завершился.

Когда тело дошло до конца, `MoveNext` вызывает `builder.SetResult`, и задача вызывающего завершается с результатом. Необработанное исключение `MoveNext` ловит сам и передаёт в `builder.SetException`.

```mermaid
stateDiagram-v2
    direction LR
    Running: -1 · выполняется
    Suspended: 0, 1, … · ждёт await
    Done: -2 · завершён
    [*] --> Running: Start
    Running --> Suspended: операция не завершена
    Suspended --> Running: операция завершилась
    Running --> Done: SetResult / SetException
    Done --> [*]
```

```csharp
public async Task ShipAsync(Order order)
{
    await _payments.CaptureAsync(order);  // state 0
    await _warehouse.ReserveAsync(order); // state 1
    order.MarkShipped();                  // потом state -2 и SetResult
}
```

## IsCompleted Fast Path

Прежде чем приостановиться, `await` проверяет, не завершилась ли операция уже. Если завершилась, метод просто идёт дальше синхронно: без приостановки и без возврата к вызывающему. Это и есть fast path.

Проверка идёт через awaiter — объект, который `MoveNext` получает вызовом `GetAwaiter()` у ожидаемой задачи. У awaiter три члена:

- **`IsCompleted`** — завершена ли операция.
- **`OnCompleted`** — подписать continuation на завершение операции.
- **`GetResult`** — вернуть результат или бросить исключение операции.

Дальше `MoveNext` идёт по одной из двух веток:

- **`IsCompleted == true`.** `MoveNext` сразу вызывает `GetResult` и выполняет код после `await` синхронно.
- **`IsCompleted == false`.** Метод приостанавливается, шаги показаны на схеме.

```mermaid
flowchart TD
    A["GetAwaiter()"] --> B{"IsCompleted?"}
    B -- да --> R["GetResult()"]
    R --> N["код после await"]
    B -- нет --> S["state = номер await"]
    S --> F["awaiter в поле"]
    F --> U["подписать continuation"]
    U --> X["return, поток свободен"]
    X -. "операция завершилась" .-> M["MoveNext, state = -1"]
    M --> R
```

Типичный случай fast path — кэш:

```csharp
public async Task<Tariff> GetTariffAsync(string code)
{
    if (_cache.TryGetValue(code, out var cached))
        return cached;                                  // ни одного await
    return _cache[code] = await _db.LoadTariffAsync(code);
}

var tariff = await GetTariffAsync("STD"); // cache hit: задача уже завершена
```

При cache hit `GetTariffAsync` завершается, ни разу не приостановившись, и возвращает уже завершённую задачу. `await` у вызывающего видит `IsCompleted == true` и тоже идёт дальше синхронно. Поэтому горячий путь через кэш не приостанавливает ни один метод в цепочке.

## Struct vs Class

В Release компилятор делает state machine struct-ом, в Debug — class-ом. Struct выгоден тем, что живёт на стеке, пока метод не приостановился.

В Debug state machine — class из-за Edit and Continue, то есть правки кода прямо во время отладки. Edit and Continue нужно добавлять поля в state machine, а CLR не умеет добавлять поля в struct.

Вторая разница — какие локальные переменные становятся полями:

| | Release | Debug |
|---|---|---|
| State machine | struct | class |
| Поля из локальных переменных | только те, что живут через `await` | все локальные переменные |

В Release локальная переменная становится полем, только если её значение должно пережить `await`. В Debug полем становится каждая локальная переменная.

### Allocation Cost

Struct живёт на стеке только до первой приостановки: метод делает `return`, и его stack frame исчезает. Поэтому при первой приостановке builder выделяет box — объект `AsyncStateMachineBox<TStateMachine>` в куче. State machine переезжает в поле этого box, а сам box и есть задача, которую получил вызывающий.

```text
до приостановки:  стек  [ struct StateMachine: state, builder, поля ]
                                    │ первая приостановка
                                    ▼
после:            куча  [ AsyncStateMachineBox<StateMachine> ]
                          ├─ это и есть Task для Caller
                          ├─ поле: state machine
                          └─ continuation для awaiter
```

Отсюда цена async-метода:

| Сценарий | Что выделяется в куче |
|---|---|
| `async Task`, ни разу не приостановился | ничего: возвращается `Task.CompletedTask` |
| `async Task<TResult>`, ни разу не приостановился | задача с результатом |
| Приостановился, современный .NET | один box на всё время работы метода |
| Приостановился, .NET Framework | box, задача, делегат `Action` и служебные объекты |

Для некоторых результатов `async Task<TResult>` готовая задача берётся из кэша, и тогда аллокации нет.

Поэтому аллокации async-кода меряют только в Release: в Debug state machine — class, и картина другая.

## Continuation Scheduling

Код после `await` не обязан выполняться на том же потоке, что и код до него. Куда отправить continuation, awaiter у `Task` решает в момент приостановки.

Главную роль тут играет SynchronizationContext — контекст, через который среда задаёт, где выполнять continuation. Свой контекст есть у UI и у классического ASP.NET. Awaiter проверяет варианты по порядку:

1. **SynchronizationContext.** Если `SynchronizationContext.Current` есть, awaiter захватывает его и отправляет continuation туда.
2. **TaskScheduler.** Если контекста нет, а `TaskScheduler.Current` не равен `TaskScheduler.Default`, continuation уходит в этот scheduler.
3. **Ни того ни другого.** Задача запускает continuation там, где сочтёт нужным. Часто inline — прямо на потоке, который её завершил, но это не гарантировано.

```mermaid
flowchart TD
    A["await, IsCompleted = false"] --> B{"SynchronizationContext есть?"}
    B -- да --> C["в этот контекст"]
    B -- нет --> D{"TaskScheduler не Default?"}
    D -- да --> E["в этот scheduler"]
    D -- нет --> F["где решит задача"]
```

ASP.NET Core, в отличие от классического ASP.NET, свой SynchronizationContext не ставит. Поэтому там работает третий вариант.

`ConfigureAwait(false)` отключает первые два варианта: continuation не возвращается в захваченный контекст или scheduler. Поток пула он при этом не гарантирует. Если задача к моменту `await` уже завершена, срабатывает fast path, и код остаётся в исходном контексте.

Раз код после `await` может продолжиться на другом потоке, `await` внутри `lock` запрещён: блокировку пришлось бы держать через приостановку и смену потока.

### Sync-over-Async Deadlock

Deadlock возникает, когда поток синхронно ждёт задачу, а её continuation ждёт этот же поток. Классический случай — обработчик кнопки в desktop-приложении:

```csharp
private void LoadButton_Click(object sender, EventArgs e)
{
    var order = LoadOrderAsync(42).Result; // ❌ UI-поток ждёт задачу
    Show(order);
}
```

UI-поток блокируется на `.Result`. Внутри `LoadOrderAsync` `await` захватил UI-контекст, и continuation ждёт, когда UI-поток освободится. UI-контекст выполняет только один кусок кода за раз, поэтому оба ждут друг друга вечно.

```text
UI-поток      : .Result → ждёт, пока завершится задача
continuation  : в очереди UI-контекста → ждёт UI-поток
задача        : завершится только после continuation
```

Как выйти:

- **`await` вместо `.Result`.** Главное правило: не блокировать UI-поток. Обработчик делают async и ждут через `await`.
- **`ConfigureAwait(false)` во вложенном методе.** Continuation не возвращается в заблокированный контекст, и этот конкретный deadlock исчезает.
- **`Task.Run(...).GetAwaiter().GetResult()`**, если блокировать всё-таки приходится. Метод запускается вне UI-контекста, и deadlock-а нет.

Просто `GetAwaiter().GetResult()` на задаче от deadlock-а не спасает, как и `.Wait()` с `.Result`.

В ASP.NET Core контекста нет, и такого deadlock-а там не будет, но синхронное ожидание async-кода обычно ведёт к thread pool starvation — пулу перестаёт хватать потоков.

## Exceptions in Async Methods

Async-метод не бросает исключение вызывающему напрямую. `MoveNext` ловит его и кладёт в задачу, а бросится оно заново там, где задачу ждут через `await`.

Задача при этом получает один из двух статусов:

- **Canceled** — для `OperationCanceledException`.
- **Faulted** — для любого другого исключения.

```text
throw в теле метода
  → catch внутри MoveNext
  → builder.SetException(ex)
  → OperationCanceledException → задача Canceled, Task.Exception = null
  → любое другое → задача Faulted, Task.Exception хранит все
  → await бросает исключение

async void: задачи нет → исключение в SynchronizationContext → процесс падает
```

Так происходит, даже если метод ни разу не приостановился. Поэтому проверка аргументов в async-методе бросает исключение не в момент вызова, а только на `await` задачи.

`await` на задаче с ошибкой бросает первое исключение, а не `AggregateException`. Все исключения лежат в `Task.Exception`, и это уже `AggregateException`. Разница видна на `Task.WhenAll`: он собирает исключения всех упавших задач, а `catch` увидит только первое.

```csharp
var charges = Task.WhenAll(ChargeAsync(first), ChargeAsync(second));
try { await charges; }                                       // бросит первое исключение
catch
{
    foreach (var ex in charges.Exception!.InnerExceptions)  // а здесь все
        _log.Error(ex);
}
```

Синхронное ожидание тоже меняет исключение. `.Wait()` и `.Result` оборачивают его в `AggregateException`, а `GetAwaiter().GetResult()` бросает исходное.

Если вызвать async-метод и не дождаться задачи, его исключение потеряется. Намеренный fire-and-forget оформляют явно: `_ = SendReceiptAsync(order);`.

### async void

У `async void` нет задачи, значит, исключению некуда лечь. Оно бросается прямо в SynchronizationContext, который был активен при запуске метода, и по умолчанию роняет процесс. Вызывающий код не может ни дождаться такого метода через `await`, ни поймать его исключение.

`async void` нужен для одного случая: асинхронных обработчиков событий, потому что они обязаны возвращать `void`. Хороший приём — обработчик только делает `await` метода `async Task`, в котором лежит вся логика.

Ловушка: async-лямбда, переданная в параметр типа `Action`, тоже становится `async void`.

```csharp
orders.ForEach(async o => await SaveAsync(o)); // ❌ Action<Order>: async void
await Task.WhenAll(orders.Select(SaveAsync));  // ✅ задачи, которые можно дождаться
```

## Eliding Async and Await

Если метод только передаёт чужую задачу дальше, `async` и `await` можно убрать и вернуть задачу напрямую. Это всегда быстрее: state machine нет, работы меньше.

Цена — другое поведение исключений. С `async` и `await` и синхронные, и асинхронные исключения всегда попадают в возвращаемую задачу. Без них исключение из проверки аргумента вылетит прямо в момент вызова.

```csharp
public Task<Order> GetDirectAsync(int id)
{
    ArgumentOutOfRangeException.ThrowIfNegative(id); // вылетит при вызове
    return _repo.GetAsync(id);                       // state machine нет
}
public async Task<Order> GetAsync(int id)
{
    ArgumentOutOfRangeException.ThrowIfNegative(id); // ляжет в задачу, бросится на await
    return await _repo.GetAsync(id);
}
```

Обратный случай — метод с `async`, но без единого `await`. Он выполняется синхронно, компилятор выдаёт предупреждение CS1998, а state machine работает впустую. Если метод только оборачивает синхронную операцию, `async` убирают и возвращают задачу явно: `return Task.FromResult(total);`.

## Runtime Async

В .NET 11 появился Runtime Async: приостанавливает и возобновляет async-методы сам CLR, а не state machine от компилятора. Компилятор выдаёт более простые тела методов. Точками приостановки, continuation-ами и сохранением локальных переменных управляют runtime и JIT.

Это preview-функция, а в своём проекте она включается так:

```xml
<PropertyGroup>
  <TargetFramework>net11.0</TargetFramework>
  <Features>runtime-async=on</Features>
</PropertyGroup>
```

| | State machine от компилятора | Runtime Async |
|---|---|---|
| Кто приостанавливает метод | код в `MoveNext` | CLR и JIT |
| Переменные, живущие через `await` | поля state machine | их сохраняет runtime |
| Stack trace во время выполнения | со служебными frame-ами builder-а | реальная цепочка вызовов |
| Stack trace пойманного исключения | такой же | такой же |
| Типы результата | `Task`, `ValueTask`, `void` и другие | только `Task` и `ValueTask`, с `<T>` и без |

## Key Takeaways

- `async` и `await` не создают потоков: метод идёт синхронно до первого настоящего ожидания и отдаёт поток.
- Компилятор оставляет stub и генерирует state machine; тело живёт в `MoveNext`, место остановки — в `<>1__state`.
- Если операция уже завершена, `IsCompleted` даёт fast path: ни приостановки, ни возврата к вызывающему.
- В Release state machine — struct и попадает в кучу одним box при первой приостановке. В Debug — class из-за Edit and Continue.
- Continuation уходит в SynchronizationContext, потом в нестандартный TaskScheduler, иначе туда, где решит задача. В ASP.NET Core контекста нет.
- `.Result` под UI-контекстом даёт deadlock: поток ждёт задачу, а continuation ждёт поток.
- Исключение ложится в задачу и бросается на `await`; у `async void` задачи нет, и исключение роняет процесс.
- В .NET 11 Runtime Async переносит приостановку из сгенерированной state machine в CLR.

## Questions

> [!qard]- Создаёт ли `await` новый поток?
> Нет. Метод идёт синхронно до первого незавершённого `await`, потом отдаёт поток. Continuation выполнится позже на потоке, который выберет awaiter.

> [!qard]- Во что компилятор превращает async-метод?
> В stub с той же сигнатурой и state machine. В её полях лежат параметры, состояние, builder и локальные переменные, которые живут через `await`, а тело метода — в `MoveNext`.

> [!qard]- Что значат значения `<>1__state`?
> -1 — метод выполняется или запущен впервые, 0 и больше — номер `await`, на котором он приостановлен, -2 — метод завершился.

> [!qard]- Что происходит, если задача уже завершена к моменту `await`?
> `IsCompleted` возвращает `true`, и метод сразу вызывает `GetResult` и продолжает синхронно. Нет ни приостановки, ни возврата к вызывающему.

> [!qard]- Почему state machine в Release — struct, а в Debug — class?
> Struct живёт на стеке и попадает в кучу только при первой приостановке. В Debug включён Edit and Continue, ему нужно добавлять поля, а CLR не умеет добавлять поля в struct.

> [!qard]- Сколько аллокаций стоит async-метод в современном .NET?
> Если он ни разу не приостановился, box нет; `async Task` вернёт `Task.CompletedTask`. Если приостановился — один box на всё время работы, он же задача.

> [!qard]- На каком потоке выполнится код после `await`?
> В захваченном SynchronizationContext, если он был, иначе в нестандартном TaskScheduler. Если нет ни того ни другого, там, где решит задача, часто на потоке, который её завершил.

> [!qard]- Почему `.Result` в UI-обработчике может зависнуть навсегда?
> UI-поток ждёт задачу, а continuation внутри метода ждёт UI-поток, потому что `await` захватил UI-контекст. Лечат `await` вместо `.Result`.

> [!qard]- Почему проверка аргументов в async-методе не бросает исключение при вызове?
> `MoveNext` ловит любое исключение и кладёт его в задачу, даже до первой приостановки. Бросится оно на `await` задачи.

> [!qard]- Почему `async void` опасен?
> У него нет задачи: его нельзя дождаться, а исключение бросается в SynchronizationContext и по умолчанию роняет процесс. Он нужен только для обработчиков событий.

> [!qard]- Когда можно вернуть задачу без `async` и `await`?
> Когда метод только передаёт чужую задачу дальше. Это быстрее, но исключение из проверки аргумента вылетит прямо при вызове, а не попадёт в задачу.

> [!qard]- Что меняет Runtime Async в .NET 11?
> Приостановкой и возобновлением управляют CLR и JIT, а не state machine от компилятора. В stack trace во время выполнения видна реальная цепочка вызовов.

## References

- [await operator — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/await)
- [async keyword — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/async)
- [Task asynchronous programming model — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/task-asynchronous-programming-model)
- [Asynchronous programming scenarios — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- [Async return types — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types)
- [Errors and warnings for async and await — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors)
- [Runtime async — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/runtime-async)
- [What's new in the .NET 11 runtime — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-11/runtime)
- [How Async/Await Really Works in C# — .NET Blog](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/)
- [ConfigureAwait FAQ — .NET Blog](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
- [Async/Await — Best Practices in Asynchronous Programming — MSDN Magazine](https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/march/async-await-best-practices-in-asynchronous-programming)
- [Task Exception Handling in .NET 4.5 — .NET Blog](https://devblogs.microsoft.com/dotnet/task-exception-handling-in-net-4-5/)
- [Roslyn: AsyncRewriter.cs](https://source.dot.net/Microsoft.CodeAnalysis.CSharp/Lowering/AsyncRewriter/AsyncRewriter.cs.html)
- [Roslyn: IteratorAndAsyncCaptureWalker.cs](https://source.dot.net/Microsoft.CodeAnalysis.CSharp/Lowering/StateMachineRewriter/IteratorAndAsyncCaptureWalker.cs.html)
- [dotnet/runtime: runtime-async spec](https://github.com/dotnet/runtime/blob/main/docs/design/specs/runtime-async.md)
- [ASP.NET Core Async Guidance — David Fowler](https://github.com/davidfowl/AspNetCoreDiagnosticScenarios/blob/master/AsyncGuidance.md)
