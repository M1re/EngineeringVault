---
title: "Async and Await"
summary: "Компилятор превращает async-метод в state machine: на незавершённом await она запоминает место, отдаёт поток и потом продолжает с того же места."
tags: [async, await, task, concurrency, thread-pool]
format: focused
status: in-progress
publish: true
order: 6
created: 2026-07-11
---

> [!summary]
> `async` и `await` не создают потоков. Компилятор превращает async-метод в state machine. Пока операции уже готовы, она идёт синхронно. На первой незавершённой она запоминает место, отдаёт поток и возвращает `Task`. Из этого устройства следует остальное: когда метод выделяет память, кто выполняет код после `await`, куда деваются исключения и откуда берётся deadlock.

## Async Methods

`await` приостанавливает async-метод до завершения операции и возвращает управление вызывающему методу. Поток при этом не блокируется.

Сами `async` и `await` новых потоков не создают. Async-метод не живёт на собственном потоке: он занимает поток, только пока реально выполняет код.

Вызов async-метода идёт по шагам:

- **До первого `await`** метод выполняется синхронно, на потоке вызывающего, как обычный метод.
- **На `await` незавершённой операции** остаток метода регистрируется как continuation — код, который запустят после завершения операции. Вызывающий сразу получает задачу.
- **Когда метод доработал**, задача помечается завершённой, и в ней сохраняется результат.

Отсюда главное отличие от синхронного метода. Синхронный метод возвращает управление, когда работа закончена, а async-метод — как только приостановился.

```csharp
public async Task<Order> GetOrderAsync(string number)
{
    var key = number.Trim();                        // синхронно, на потоке вызывающего
    var order = await _repository.FindAsync(key);   // не готово: вызывающий получил Task
    _log.LogInformation("Loaded {Number}", number); // continuation: number нужен после await
    return order;                                   // результат ляжет в Task<Order>
}
```

Выражение `await` делает unwrap — достаёт результат из задачи. Для `Task<TResult>` и `ValueTask<TResult>` оно даёт `TResult`, а для `Task` и `ValueTask` имеет тип `void`.

## State Machine

Компилятор переписывает async-метод в state machine — тип, который помнит, на каком шаге остановился метод. Тело метода переезжает в её метод `MoveNext`.

Задачей, которую получит вызывающий, управляет builder — вспомогательный объект вроде `AsyncTaskMethodBuilder`. Через него метод отдаёт результат или исключение.

Снаружи остаётся stub — метод с той же сигнатурой, но без `async`: модификатор `async` в сигнатуру не входит. Stub ставит state machine начальное состояние -1 и вызывает `builder.Start`. `Start` синхронно выполняет первый `MoveNext` на потоке вызывающего, поэтому код до первого `await` и работает синхронно.

В сгенерированном типе лежит всё, что должно пережить `await`:

```text
GetOrderAsync(number)     ← stub: та же сигнатура, без async
state machine
├─ number                 ← параметр, нужен после await
├─ <>1__state = -1        ← где остановился метод
├─ <>t__builder           ← AsyncTaskMethodBuilder<Order>
├─ awaiter                ← следит за FindAsync, о нём ниже
└─ MoveNext()             ← тело метода
```

Локальные переменные в поля поднимаются не все. В Release компилятор поднимает только те, чьё значение нужно сохранить через `await`. В этом примере через `await` переживает только `number`, поэтому `key` и `order` остаются обычными локальными переменными. В Debug в поля уезжают ещё и долгоживущие локальные переменные и параметры, так что поля получат и `key`, и `order`.

### MoveNext and States

Каждый вызов `MoveNext` смотрит на поле `<>1__state` и продолжает метод с нужного места.

| `<>1__state` | Что значит |
|---|---|
| -1 | `MoveNext` запускается впервые или выполняется сейчас |
| 0, 1, 2… | метод приостановлен на `await` с этим номером |
| -2 | метод завершился |

Номера обычно идут по порядку `await` в исходном коде. Когда метод дошёл до конца, `MoveNext` вызывает `builder.SetResult`, и задача получает результат. Необработанное исключение `MoveNext` ловит и передаёт в `builder.SetException`.

## IsCompleted Fast Path

Если операция уже завершена, `await` не приостанавливает метод. Метод сразу забирает результат и идёт дальше синхронно.

На каждом `await` `MoveNext` вызывает у операнда `GetAwaiter()` и получает awaiter — объект, который знает состояние операции. Компилятору подходит любой awaiter с тремя членами:

- **`IsCompleted`** — завершилась ли операция.
- **`OnCompleted`** — подписать continuation на завершение.
- **`GetResult()`** — вернуть результат или бросить исключение операции.

Если `IsCompleted` вернул `true`, `MoveNext` сразу вызывает `GetResult()`. Приостановки нет, и метод продолжает работу на том же потоке.

```mermaid
flowchart TD
    A["await FindAsync(key)"] --> B{"IsCompleted?"}
    B -- "true" --> C["тот же поток, GetResult()"]
    B -- "false" --> D["state = 0, return"]
    D --> E["поток свободен"]
```

Иногда нужно обратное: гарантированно приостановиться. Для этого пишут `await Task.Yield()`, он приостанавливает метод, даже если всё уже готово.

## Suspension

Если `IsCompleted` вернул `false`, метод приостанавливается. `MoveNext` делает четыре шага:

1. Записывает в `<>1__state` номер этого `await`.
2. Сохраняет awaiter в поле, чтобы найти его после возобновления.
3. Вызывает `builder.AwaitUnsafeOnCompleted` и так подписывается на завершение операции.
4. Делает `return`, и поток свободен.

```csharp
// упрощённый MoveNext вокруг одного await
var awaiter = _repository.FindAsync(key).GetAwaiter();
if (!awaiter.IsCompleted)
{
    _state = 0;                 // остановились на await №0
    _awaiter = awaiter;         // awaiter переехал в поле
    _builder.AwaitUnsafeOnCompleted(ref awaiter, ref this);
    return;                     // поток свободен
}
var order = awaiter.GetResult();
```

Когда операция завершится, `MoveNext` вызовут снова. Он видит состояние 0 и ставит состояние обратно в -1. Потом достаёт awaiter из поля и вызывает `GetResult()`. Дальше метод идёт так, будто не останавливался.

Почему подписка именно unsafe, разобрано в разделе про `ExecutionContext`.

Между проверкой и подпиской есть гонка: операция может завершиться уже после `IsCompleted`, но до подписки. Тогда continuation всё равно ставится в очередь, а не выполняется прямо на текущем потоке.

## Struct vs Class

В Release компилятор делает state machine struct, а в Debug — class.

Struct выгоден тем, что живёт на стеке, пока метод не приостановился. При первой приостановке он переезжает в кучу, внутрь box — объекта, который хранит state machine. Метод, который ни разу не приостановился, обходится без box совсем.

Roslyn делает state machine class, когда у него установлен флаг Edit and Continue — правки кода во время отладки без перезапуска. Этот флаг просто равен уровню оптимизации Debug. Поэтому Debug даёт class, а Release — struct. Причина: Edit and Continue добавляет поля, а CLR не умеет добавлять поля в struct.

## State Machine Box

Первая приостановка — момент, когда async-метод платит аллокацией за state machine. Builder создаёт в куче `AsyncStateMachineBox<TStateMachine>` и хранит state machine в его поле.

Этот box и есть та задача, которую получил вызывающий. Он же служит continuation. Обычно continuation передают awaiter-у в `OnCompleted` как делегат `Action`. Awaiter-ам из самого .NET builder вместо делегата передаёт сам box, поэтому `Action` не нужен.

```text
до приостановки              после первой приостановки
стек                         куча
└─ state machine (struct)    └─ AsyncStateMachineBox<TStateMachine>
                                ├─ поле: state machine
                                └─ сам box = Task метода
```

Метод, который ни разу не приостановился, обходится без box. Но вызывающему всё равно нужна задача. `async Task` получает готовый `Task.CompletedTask` без аллокации. `async Task<TResult>` выделяет задачу с результатом, если для этого результата нет закэшированной задачи.

| Сценарий | Что выделяется |
|---|---|
| `async Task`, без приостановки | ничего: готовый `Task.CompletedTask` |
| `async Task<TResult>`, без приостановки | задача с результатом, если её нет в кэше |
| Метод приостанавливался, хоть десять раз | один box на всё время работы |
| .NET Framework | box, отдельная задача, делегат `Action` и служебные объекты |

## Continuation Scheduling

Код после `await` по умолчанию возвращается в захваченный `SynchronizationContext`. `SynchronizationContext` — место, куда можно отправить код на выполнение. У UI и классического ASP.NET он свой и выполняет только один кусок кода за раз.

Awaiter-ы `Task`, `Task<TResult>`, `ValueTask` и `ValueTask<TResult>` проверяют по порядку, что есть в момент `await`:

| Что есть | Где выполнится continuation |
|---|---|
| `SynchronizationContext.Current` | в этом контексте |
| Нет контекста, `TaskScheduler.Current` не `Default` | в этом scheduler |
| Ни того, ни другого | там, где решит задача |

ASP.NET Core, в отличие от классического ASP.NET, свой `SynchronizationContext` не устанавливает. Поэтому первая строка таблицы там не срабатывает, и continuation идёт по нижним строкам.

Задача может выполнить continuation inline, то есть прямо на потоке, который её завершил. Это возможно, но не гарантировано. Например, continuation не выполнится inline, если стек этого потока близок к переполнению.

`ConfigureAwait(false)` отключает возврат в захваченный контекст или scheduler. Поток пула он при этом не гарантирует.

## ExecutionContext Flow

Через любой `await` переходит `ExecutionContext`. В нём едут значения `AsyncLocal<T>` и другое ambient-состояние — данные, которые доступны коду без передачи через параметры. Без `ExecutionContext` такие данные лежали бы в thread-local storage.

State machine захватывает `ExecutionContext` при приостановке и восстанавливает его перед `MoveNext`. В .NET Core `ExecutionContext` неизменяемый, поэтому захват — это просто чтение поля. В .NET 11 continuation пропускает захват и восстановление, если восстанавливать нечего.

Поэтому awaiter реализует один из двух интерфейсов. `INotifyCompletion` даёт `OnCompleted`, и тот обязан сам передать `ExecutionContext` в continuation. `ICriticalNotifyCompletion` добавляет `UnsafeOnCompleted`, который этого делать не обязан. Компилятор выбирает unsafe-вариант, потому что builder и так передаёт `ExecutionContext` сам.

`SynchronizationContext.Current` не переходит через `await` как часть `ExecutionContext`. `ConfigureAwait(false)` не даёт continuation вернуться в захваченный `SynchronizationContext` или `TaskScheduler`. `ExecutionContext` он не трогает, поэтому `AsyncLocal<T>` всё равно доезжает.

Обратно к вызывающему значения не текут. `Start` сохраняет `ExecutionContext` перед первым `MoveNext` и восстанавливает его после. Всё, что метод записал в `AsyncLocal<T>`, остаётся внутри метода.

```csharp
static readonly AsyncLocal<string?> CorrelationId = new();

async Task LoadOrderAsync()
{
    CorrelationId.Value = "A-1042";
    await Task.Delay(100);
    Log(CorrelationId.Value); // "A-1042": значение пережило await
}

await LoadOrderAsync();
Log(CorrelationId.Value);     // null: к вызывающему значение не утекло
```

## Exceptions

Исключение из async-метода не вылетает наружу при вызове. Оно сохраняется в возвращаемой задаче и бросается заново на `await`.

Так ведёт себя даже исключение, брошенное до первой приостановки. Отсюда частый сюрприз: проверка аргументов срабатывает не при вызове, а на `await`.

```csharp
public async Task<Order> GetOrderAsync(string number)
{
    if (string.IsNullOrEmpty(number)) throw new ArgumentException("Empty order number");
    return await _repository.FindAsync(number);
}

var task = GetOrderAsync("");  // исключения нет, оно легло в task
var order = await task;        // ArgumentException вылетает здесь
```

`OperationCanceledException` builder обрабатывает отдельно: задача получает статус `Canceled`, а не `Faulted`.

Что вы увидите, зависит от того, как ждать задачу:

| Как ждём | Что получаем |
|---|---|
| `await task` | первое исключение, без обёртки |
| `task.Result`, `task.Wait()` | `AggregateException` |
| `task.GetAwaiter().GetResult()` | исходное исключение, без обёртки |
| `task.Exception` | `AggregateException` со всеми исключениями |

Исключение переносится между потоками через `ExceptionDispatchInfo`. Он сохраняет исходный stack trace, поэтому после `await` видно, где исключение возникло.

Исключение может остаться unobserved — его так и не прочитали из задачи. Тогда срабатывает событие `UnobservedTaskException`. В .NET 4 после этого процесс падал. С .NET 4.5 по умолчанию процесс не падает.

## Task.WhenAll

Задача начинает выполняться в момент вызова метода. Поэтому для параллельной работы задачи сначала создают, а потом дожидаются вместе.

`await Task.WhenAll` — неблокирующая замена `Task.WaitAll`, а `await Task.WhenAny` — замена `Task.WaitAny`.

```csharp
var orderTask = _orders.GetAsync(orderId);  // запрос уже выполняется
var stockTask = _stock.GetAsync(sku);       // и этот тоже
await Task.WhenAll(orderTask, stockTask);   // ждём оба сразу

var tasks = orderIds.Select(id => _orders.GetAsync(id)).ToArray(); // ToArray запускает все вызовы
var orders = await Task.WhenAll(tasks);
```

LINQ ленивый. Без `ToArray` или `ToList` вызовы внутри `Select` не стартуют, пока последовательность не перечислят.

С ошибками `WhenAll` ведёт себя так:

- **Хотя бы одна задача упала.** `WhenAll` завершается в состоянии `Faulted` и собирает исключения всех упавших задач. `await` бросит первое, а все лежат в `Exception` задачи от `WhenAll`.
- **Ни одна не упала, но есть отменённая.** `WhenAll` завершается в состоянии `Canceled`.

Если результаты нужно обрабатывать по мере готовности, используют цикл с `await Task.WhenAny`.

## async void

`async void` нужен только асинхронным обработчикам событий: они обязаны возвращать `void`. В остальных местах он опасен.

У такого метода нет задачи, поэтому:

- **Его нельзя дождаться.** `await` на нём не напишешь, и вызывающий не знает, когда метод закончил.
- **Исключение не поймать.** Оно бросается прямо в `SynchronizationContext`, который был активен при запуске метода. По умолчанию это роняет процесс.
- **Его трудно тестировать.** Тест не может дождаться метода и проверить результат.

`async void` легко получить случайно. Async-лямбда, переданная в параметр типа `Action`, становится `async void` со всеми его проблемами.

```csharp
orders.ForEach(async o => await _mailer.SendAsync(o)); // ❌ Action<T>: async void

foreach (var o in orders)
    await _mailer.SendAsync(o);                        // ✅ обычный await

private async void OnSaveClick(object sender, EventArgs e)
    => await SaveAsync();                              // ✅ обработчик только ждёт async Task
```

Последняя строка — хороший приём для обработчиков. Обработчик `async void` только делает `await`, а вся логика лежит в методе `async Task`.

Вместо задачи `async void` сообщает о себе текущему `SynchronizationContext`. Его builder `AsyncVoidMethodBuilder` говорит контексту, когда операция началась, и ещё раз, когда она закончилась. Для этого он вызывает `OperationStarted` и `OperationCompleted`.

## Blocking on Async Code

`.Result` или `.Wait()` на async-методе из UI-потока может повесить приложение навсегда. Это классический deadlock.

Он складывается из трёх фактов:

1. `await` на незавершённой задаче захватывает текущий `SynchronizationContext`.
2. Контекст UI и классического ASP.NET выполняет только один кусок кода за раз.
3. Поток этого контекста синхронно ждёт задачу через `.Result`.

Задача не завершится, пока её continuation не войдёт в контекст. А контекст занят потоком, который ждёт эту задачу.

```mermaid
flowchart LR
    A["UI-поток: .Result"] -- "ждёт задачу" --> B["GetOrderAsync"]
    B -- "continuation ждёт поток" --> A
```

Главное правило — не блокировать UI-поток и писать `await` вместо `.Result` и `Wait()`. `ConfigureAwait(false)` во вложенном async-методе снимает именно этот deadlock: continuation больше не возвращается в заблокированный контекст.

Если без блокировки не обойтись, варианты ведут себя по-разному:

- **`Task.Run(() => GetOrderAsync(number)).GetAwaiter().GetResult()`.** Работа запускается через `Task.Run` до блокировки. Именно этот вариант избегает deadlock с контекстом.
- **`GetAwaiter().GetResult()` прямо на задаче.** Он бросает исходное исключение без `AggregateException`. Но deadlock с контекстом он не предотвращает.
- **`Wait()` и `Result`.** Хуже всего: исключение приходит обёрнутым в `AggregateException`, а deadlock остаётся.

## I/O-Bound vs CPU-Bound

Для I/O пишут `await` без `Task.Run`, а для тяжёлых вычислений — `await Task.Run`. Фоновый поток не помогает операции, которая просто ждёт результат.

Асинхронность даёт два разных выигрыша:

- **Масштабируемость.** На `await` метод отдаёт поток, и поток не простаивает в ожидании.
- **Offloading** — перенос работы на другой поток.

Обёртка синхронного метода в `Task.Run` даёт только offloading. Масштабируемости она не даёт: поток пула занят всё время ожидания. Поэтому библиотека не выставляет async-методы, которые лишь оборачивают синхронный код. Вызывающий при необходимости сам обернёт вызов в `Task.Run`.

```csharp
var json = await _http.GetStringAsync(url);              // ✅ I/O: await без Task.Run
var report = await Task.Run(() => BuildReport(orders));  // ✅ CPU: расчёт в фоновом потоке
var text = await Task.Run(() => File.ReadAllText(path)); // ❌ поток пула ждёт диск
```

Для долгой работы лучше создать отдельный поток, а не занимать поток пула.

Ещё одна ловушка — блокирующий вызов внутри async-метода. `Thread.Sleep` после `await` блокирует тот поток, на котором метод продолжился. `await Task.Delay` ждёт без блокировки потока.

## Returning Task Directly

Метод может обойтись без `async` и вернуть задачу вызванного метода напрямую. Так всегда быстрее, но часть гарантий пропадает.

| | `return task;` без `async` | `return await task;` с `async` |
|---|---|---|
| Скорость | быстрее, работы меньше | медленнее |
| Исключения | синхронные не попадают в задачу | все попадают в задачу |
| `AsyncLocal<T>` | значения могут утечь к вызывающему | не утекают |
| Последующая правка метода, например добавить `using` | легко сломать | безопасна |

> [!warning] Unverified
> Если внутри `using` вернуть задачу без `await`, ресурс освободится раньше, чем закончится операция.

```csharp
public Task<string> ReadAsync(string path)
{
    using var reader = new StreamReader(path);
    return reader.ReadToEndAsync(); // ❌ reader закроется до конца чтения
}
```

## Missing await

Компилятор предупреждает о двух ошибках с `await`:

- **CS1998: async-метод без `await`.** Такой метод выполняется синхронно. Накладные расходы state machine он несёт, а пользы от неё не получает. Если метод только оборачивает синхронную операцию, `async` убирают и возвращают задачу явно.
- **CS4014: вызов без `await`.** Метод продолжает работу, не дожидаясь операции. Исключение операции при этом теряется. Намеренный fire-and-forget оформляют явно через `_ =`.

```csharp
public async Task<int> CountAsync() => _cache.Count;            // ❌ CS1998
public Task<int> CountAsync() => Task.FromResult(_cache.Count); // ✅ без state machine

SendReceiptAsync(order);      // ❌ CS4014: ошибка потеряется
_ = SendReceiptAsync(order);  // ✅ намеренный fire-and-forget
```

## Async Method Restrictions

`await` можно писать только в методе, лямбде или анонимном методе с модификатором `async`. Внутри такого метода действуют ограничения, и почти все они про то, что переживает `await`. Переменные уезжают в поля state machine, а продолжить метод может другой поток.

| Конструкция | Правило |
|---|---|
| `await` внутри `lock` | нельзя, CS1996: блокировку держали бы через приостановку и смену потока |
| `await` в `catch` и `finally` | можно, начиная с C# 6 |
| Параметры `in`, `ref`, `ref readonly`, `out` | нельзя |
| Возврат значения по ссылке | нельзя |
| Параметр типа `ref struct`, например `Span<T>` | нельзя, CS4012 |
| Экземпляр `ref struct` через `await` | нельзя, CS4007 |
| `ref`-локальная переменная | можно с C# 13, если не пересекает `await` |

Приостановка на `await` не считается выходом из метода. Поэтому блоки `finally` в этот момент не выполняются.

Обычно async-метод возвращает `Task` или `Task<TResult>`. `void` допустим для обработчиков событий. Ещё подходят `ValueTask<TResult>` и другие типы, устроенные как задача, а также `IAsyncEnumerable<T>` и `IAsyncEnumerator<T>`.

С C# 7.1 метод `Main` тоже может быть async, если возвращает `Task` или `Task<int>`.

## Runtime Async

В .NET 11 появился Runtime Async. Приостановку и возобновление async-методов выполняет CLR, а не state machine от компилятора.

Компилятор выдаёт более простые тела методов. Точками приостановки, continuation-ами и локальными переменными, которые живут через `await`, управляют runtime и JIT.

| Что | Как |
|---|---|
| Статус | preview, но runtime и стандартные библиотеки .NET 11 уже собраны с ним |
| Включить в своём проекте | `<Features>runtime-async=on</Features>` |
| `EnablePreviewFeatures` для `net11.0` | не нужен |
| Выключить для проекта | `<UseRuntimeAsync>false</UseRuntimeAsync>` |

Главный видимый эффект — stack trace. В текущем stack trace, который снимают во время работы, больше нет frame-ов `AsyncMethodBuilderCore.Start`. Там видна реальная цепочка вызовов. Stack trace пойманного исключения выглядит так же, как без Runtime Async.

Runtime Async касается только методов, которые возвращают `Task`, `Task<T>`, `ValueTask` или `ValueTask<T>`. Методы с другим типом, устроенным как задача, компилируются как раньше, через state machine от компилятора. Runtime Async работает с NativeAOT и ReadyToRun.

## Key Takeaways

- `async` и `await` не создают потоков. Метод выполняется синхронно до первого незавершённого `await`, а там отдаёт поток и возвращает задачу.
- Компилятор превращает метод в state machine: тело — в `MoveNext`, позиция — в `<>1__state`, переменные через `await` — в поля.
- В Release state machine — struct и до приостановки живёт на стеке. При первой приостановке она переезжает в один box, который и есть задача метода.
- Continuation идёт в захваченный `SynchronizationContext`, иначе в нестандартный `TaskScheduler`, иначе туда, где решит задача.
- `ExecutionContext` и значения `AsyncLocal<T>` переходят через `await` всегда, даже при `ConfigureAwait(false)`.
- Исключения ложатся в задачу и бросаются на `await`. У `async void` задачи нет, и его исключение по умолчанию роняет процесс.
- `.Result` в контексте, который выполняет один кусок кода за раз, даёт deadlock. Лечится `await`.
- I/O ждут через `await`, а `Task.Run` нужен CPU-работе.

## Questions

> [!qard]- Создаёт ли `await` новый поток?
> Нет. `async` и `await` потоков не создают. На незавершённом `await` метод отдаёт текущий поток и возвращает задачу, а continuation потом выполнит какой-то поток.

> [!qard]- Во что компилятор превращает async-метод?
> В stub с той же сигнатурой и state machine. Тело метода лежит в `MoveNext`, а параметры и переменные через `await`, состояние и builder — в полях.

> [!qard]- Что хранится в `<>1__state`?
> -1 — первый запуск или метод выполняется сейчас. 0 и больше — номер `await`, на котором метод приостановлен. -2 — метод завершился.

> [!qard]- Что будет, если задача уже завершена к моменту `await`?
> `IsCompleted` вернёт `true`, и `MoveNext` сразу вызовет `GetResult()`. Метод продолжит синхронно, без приостановки.

> [!qard]- Когда async-метод выделяет память в куче?
> При первой приостановке builder создаёт один `AsyncStateMachineBox`, и он же служит задачей. Без приостановки box не нужен, но `async Task<TResult>` всё равно выделяет задачу с результатом, если её нет в кэше. Только `async Task` получает готовый `Task.CompletedTask`.

> [!qard]- Почему state machine — struct в Release и class в Debug?
> Struct живёт на стеке до приостановки и попадает в кучу только внутри box. Roslyn делает class, когда включён Edit and Continue: CLR не умеет добавлять поля в struct.

> [!qard]- Кто выполняет код после `await`?
> Захваченный `SynchronizationContext`, если он был. Иначе нестандартный `TaskScheduler`, а если нет и его — задача сама решает где, возможно inline на завершившем её потоке.

> [!qard]- Переходит ли значение `AsyncLocal<T>` через `await`?
> Да, его несёт `ExecutionContext`, и это не зависит от `ConfigureAwait(false)`. Обратно к вызывающему значение не утекает: `Start` восстанавливает `ExecutionContext`.

> [!qard]- Когда бросит исключение проверка аргумента в async-методе?
> На `await`, а не при вызове. Даже исключение до первой приостановки ложится в задачу.

> [!qard]- Почему `await` бросает одно исключение, а `.Result` — `AggregateException`?
> `await` бросает первое исключение задачи без обёртки и сохраняет stack trace. `Wait` и `Result` оборачивают исключения в `AggregateException`.

> [!qard]- Как запустить два запроса параллельно?
> Вызвать оба метода, сохранить задачи и сделать `await Task.WhenAll`. Задача стартует в момент вызова, поэтому оба запроса уже идут.

> [!qard]- Чем опасен `async void`?
> Его нельзя дождаться, а его исключение не поймать: оно уходит в `SynchronizationContext` и по умолчанию роняет процесс. Он нужен только обработчикам событий.

> [!qard]- Почему `.Result` в UI-приложении может дать deadlock?
> UI-поток ждёт задачу, а continuation задачи ждёт UI-контекст, который выполняет один кусок кода за раз. Лечится `await` вместо `.Result`.

> [!qard]- Стоит ли оборачивать синхронный код в `Task.Run`, чтобы сделать его async?
> В библиотеке нет. Обёртка даёт только offloading, а поток пула всё равно занят всё время ожидания. Вызывающий сам обернёт вызов, если нужно.

> [!qard]- Почему нельзя `await` внутри `lock`?
> Блокировку держали бы через приостановку и смену потока. Компилятор запрещает это ошибкой CS1996.

> [!qard]- Что меняет Runtime Async в .NET 11?
> Приостановку и возобновление выполняет CLR, а не state machine от компилятора. В текущем stack trace видна реальная цепочка вызовов без `AsyncMethodBuilderCore.Start`.

## References

- [await operator — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/await)
- [async keyword — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/async)
- [Task asynchronous programming model — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/task-asynchronous-programming-model)
- [Asynchronous programming scenarios — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- [Async return types — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types)
- [Errors and warnings for async methods — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors)
- [Runtime async — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/runtime-async)
- [What's new in the .NET 11 runtime — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-11/runtime)
- [Task.Yield — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.yield)
- [Task.WhenAll — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall)
- [Task.FromResult — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.fromresult)
- [How Async/Await Really Works in C# — .NET Blog](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/)
- [ConfigureAwait FAQ — .NET Blog](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
- [ExecutionContext vs SynchronizationContext — .NET Blog](https://devblogs.microsoft.com/dotnet/executioncontext-vs-synchronizationcontext/)
- [Task Exception Handling in .NET 4.5 — .NET Blog](https://devblogs.microsoft.com/dotnet/task-exception-handling-in-net-4-5/)
- [Await, and UI, and deadlocks! Oh my! — .NET Blog](https://devblogs.microsoft.com/dotnet/await-and-ui-and-deadlocks-oh-my/)
- [Should I expose asynchronous wrappers for synchronous methods? — .NET Blog](https://devblogs.microsoft.com/pfxteam/should-i-expose-asynchronous-wrappers-for-synchronous-methods/)
- [Task continuations inlining — Premier Developer Blog](https://devblogs.microsoft.com/premier-developer/?p=1081)
- [Async/Await Best Practices in Asynchronous Programming — MSDN Magazine](https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/march/async-await-best-practices-in-asynchronous-programming)
- [ASP.NET Core Async Guidance — David Fowler](https://github.com/davidfowl/AspNetCoreDiagnosticScenarios/blob/master/AsyncGuidance.md)
- [dotnet/runtime: AsyncTaskMethodBuilderT.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncTaskMethodBuilderT.cs)
- [Roslyn: AsyncRewriter.cs](https://source.dot.net/Microsoft.CodeAnalysis.CSharp/Lowering/AsyncRewriter/AsyncRewriter.cs.html)
- [Roslyn: IteratorAndAsyncCaptureWalker.cs](https://source.dot.net/Microsoft.CodeAnalysis.CSharp/Lowering/StateMachineRewriter/IteratorAndAsyncCaptureWalker.cs.html)
- [Roslyn: Runtime Async Design](https://github.com/dotnet/roslyn/blob/main/docs/compilers/CSharp/Runtime%20Async%20Design.md)
