---
publish: true
title: Async State Machine
created: 2026-12-10
modified: 2026-12-14T16:30:47.576Z
published: 2026-12-14T16:30:47.576Z
tags:
  - async
  - state-machine
  - compiler
  - task
summary: "Компилятор превращает async-метод в state machine: переменные становятся полями, тело переезжает в MoveNext, поле state помнит, на каком await метод остановился, а builder создаёт Task и кладёт в него результат или исключение."
status: done
order: 7
prereqs:
  - "[[Async and Await]]"
---

> [!summary]
> `async` — работа компилятора: он переписывает метод в struct с полем `state` и методом `MoveNext()`, а builder создаёт `Task` для вызывающего. На каждом `await` метод либо идёт дальше (задача готова), либо сохраняет `state` и выходит, чтобы позже продолжить с того же места.
> Это объясняет, почему async-метод стартует синхронно, куда уходят исключения и сколько метод аллоцирует.

## Compiler Transformation

**Что компилятор делает с `async`-методом?**

Переписывает его целиком. Модификатор `async` нужен компилятору, чтобы сгенерировать state machine, которая умеет приостанавливать и продолжать метод.

Три термина:

- **Continuation** — остаток метода после `await`, который надо вызвать, когда задача завершится.
- **Awaiter** — объект от `GetAwaiter()`, через который `await` проверяет и ждёт задачу.
- **State machine** — то, во что компилятор превращает async-метод: параметры и локальные переменные, которые нужны после `await`, становятся полями, тело переезжает в `MoveNext()`, а поле `state` помнит, на каком `await` метод остановился.

От исходного метода остаётся маленький stub (kick-off method). Он создаёт state machine, копирует в неё `this` и параметры, ставит `state = -1`, вызывает `builder.Start(ref sm)` и возвращает `builder.Task`.

`Start` сразу вызывает `MoveNext()` — синхронно, на вызывающем потоке. Поэтому метод идёт синхронно до первого `await` незавершённой задачи. Миф «`async` запускает метод в другом потоке» неверен.

Stub для `GetOrderTotalAsync`: вызывающий получает `Task` после того, как первый `MoveNext()` уже отработал.

```csharp
// Что написал разработчик
public async Task<decimal> GetOrderTotalAsync(int orderId)
{
    Order order = await _orders.GetAsync(orderId);
    return order.Lines.Sum(l => l.Price * l.Quantity);
}

// Упрощённо: во что компилятор превращает сам метод
public Task<decimal> GetOrderTotalAsync(int orderId)
{
    var sm = new GetOrderTotalStateMachine
    {
        self = this,                                         // this стал полем
        orderId = orderId,                                   // параметр стал полем
        builder = AsyncTaskMethodBuilder<decimal>.Create(),
        state = -1                                           // ещё не запущен
    };
    sm.builder.Start(ref sm);   // MoveNext() прямо сейчас, на этом потоке
    return sm.builder.Task;     // Task для вызывающего: готовый или ещё нет
}
```

У каждого `await` в методе свой номер `state` в выводе компилятора: по нему `MoveNext()` знает, куда прыгнуть после паузы.

В .NET 11 есть Runtime Async — preview, включается opt-in (`<Features>runtime-async=on</Features>`): приостановку делает рантайм, а не компилятор; сам BCL уже собран с ним. Для своего кода всё в этой заметке верно, пока флаг не включён.

## MoveNext and State

**Как метод продолжается ровно с того места, где остановился?**

Через поле `state` и прыжок в начале `MoveNext()`. В выводе компилятора `-1` значит «выполняется или ещё не начат», `0`, `1`, … — «на паузе у первого, второго `await`», `-2` — «завершён». Это деталь реализации компилятора, а не контракт языка.

Один `MoveNext()` по шагам:

1. `MoveNext()` читает `state` и прыгает: при `-1` — в начало метода, при `0` — сразу за первый `await`.
2. `await` берёт у задачи awaiter (`GetAwaiter()`) и читает `IsCompleted`.
3. `IsCompleted == true`: паузы нет. `GetResult()` сразу отдаёт значение, метод идёт дальше на том же потоке.
4. `IsCompleted == false`: метод записывает номер `await` в `state`, сохраняет awaiter в поле и через builder подписывает `MoveNext()` на завершение задачи. Затем `MoveNext()` выходит, и поток свободен.
5. Задача завершается и вызывает сохранённый делегат. Кто её завершает и где запускается continuation — в [[Async and Await]].
6. `MoveNext()` вызывается ещё раз, видит `state == 0` и прыгает за `await`. `GetResult()` отдаёт значение или пробрасывает исключение задачи.

Второй вызов `MoveNext()` может пойти на другом потоке, чем первый.

Тот же метод в виде state machine. Один метод, два прохода: первый доходит до `state = 0; ... return;`, второй начинается с `if (state == 0) goto Resume;`.

```csharp
// Упрощённо; настоящий код компилятора видно в SharpLab / ILSpy.
// Вложенный тип OrderService, поэтому видит приватное поле _orders.
private struct GetOrderTotalStateMachine : IAsyncStateMachine
{
    public int state;                                // -1: метод выполняется, 0: стоит на паузе у await заказа
    public int orderId;                              // параметр стал полем
    public OrderService self;                        // this стал полем: через него доступен _orders
    public AsyncTaskMethodBuilder<decimal> builder;  // создаёт Task для вызывающего
    private TaskAwaiter<Order> awaiter;              // поле, чтобы пережить паузу

    public void MoveNext()
    {
        decimal total;
        try
        {
            if (state == 0) goto Resume;
            // Первый вызов: идём синхронно до await.
            awaiter = self._orders.GetAsync(orderId).GetAwaiter();
            if (!awaiter.IsCompleted)
            {
                state = 0;   // при пробуждении сразу перейти к Resume
                // подписываемся на завершение: «вызови MoveNext ещё раз»
                builder.AwaitUnsafeOnCompleted(ref awaiter, ref this);
                return;      // поток свободен, у вызывающего незавершённый Task
            }
        Resume:
            // Пробуждение (или задача была готова сразу).
            state = -1;
            Order order = awaiter.GetResult();   // заказ или исключение задачи
            total = order.Lines.Sum(l => l.Price * l.Quantity);
        }
        catch (Exception ex)
        {
            state = -2;
            builder.SetException(ex);   // исключение уходит в Task, а не вызывающему
            return;
        }
        state = -2;                     // метод завершён
        builder.SetResult(total);       // сумма попадает в Task, который держит вызывающий
    }

    // Служебный член IAsyncStateMachine, для понимания не важен
    public void SetStateMachine(IAsyncStateMachine stateMachine) => builder.SetStateMachine(stateMachine);
}
```

Состояния на схеме — упрощённый вывод компилятора:

```mermaid
stateDiagram-v2
    direction LR
    Running: state = -1, выполняется
    Paused: state = 0, пауза у await
    Done: state = -2, завершён
    [*] --> Running: Start вызывает MoveNext
    Running --> Paused: IsCompleted == false
    Paused --> Running: задача завершилась, снова MoveNext
    Running --> Done: return или исключение
    Done --> [*]
```

## Awaiter Pattern

**Что вообще можно `await`-ить? Только `Task`?**

Всё, что подходит под pattern. `await` ищет не интерфейс, а метод `GetAwaiter()` без параметров — экземплярный или extension. Это duck typing, как у `foreach` с `GetEnumerator()`.

Awaiter — объект, который вернул `GetAwaiter()`. От него нужны три вещи:

- `bool IsCompleted` — готов ли результат;
- `OnCompleted(Action)` из `INotifyCompletion` — оставить continuation на потом; если awaiter реализует ещё и `ICriticalNotifyCompletion`, `await` вызывает его `UnsafeOnCompleted`. «Unsafe» значит: awaiter не захватывает `ExecutionContext` — это уже делает builder, и захват не дублируется;
- `GetResult()` — вернуть результат или бросить исключение.

При `IsCompleted == true` паузы нет: `GetResult()` вызывается сразу, на том же потоке. Это fast path, например cache hit.

`GetResult()` у упавшей задачи бросает исключение, из-за которого она упала, а не `AggregateException`. Если ошибок несколько, наружу выходит одна, а все лежат в `Task.Exception`. Для отменённой задачи `await` бросает `OperationCanceledException`.

Awaitable-типы из BCL:

- `Task` и `Task<T>` дают `TaskAwaiter` и `TaskAwaiter<T>`;
- `ConfigureAwait(false)` возвращает `ConfiguredTaskAwaitable`;
- `Task.Yield()` возвращает `YieldAwaitable`, у его awaiter `IsCompleted` всегда `false`, поэтому метод гарантированно уходит на паузу;
- `ValueTask` — тоже awaitable, подробно в [[ValueTask]].

Свой awaitable — это одна extension-функция. `PaymentService` ждёт паузу перед повторным списанием прямо на `TimeSpan`:

```csharp
public static class TimeSpanAwaitExtensions
{
    // TimeSpan сам не awaitable: даём ему GetAwaiter() через extension
    public static TaskAwaiter GetAwaiter(this TimeSpan delay)
        => Task.Delay(delay).GetAwaiter();
}

// PaymentService: пауза перед повторной попыткой
await TimeSpan.FromSeconds(2);
PaymentResult result = await _gateway.ChargeAsync(payment, ct);
```

## Method Builder

**Кто создаёт `Task`, который получает вызывающий, и куда девается исключение?**

Builder — вспомогательный тип, который компилятор выбирает по типу результата метода. Он создаёт `Task` и кладёт в него результат или исключение:

- для `Task` — `AsyncTaskMethodBuilder`;
- для `Task<T>` — `AsyncTaskMethodBuilder<T>`;
- для `ValueTask<T>` — `AsyncValueTaskMethodBuilder<T>`;
- для `async void` — `AsyncVoidMethodBuilder`.

С C# 10 builder можно заменить для одного метода атрибутом `[AsyncMethodBuilder]`, например на `PoolingAsyncValueTaskMethodBuilder`.

Его работа по порядку:

1. `Start` — первый `MoveNext()` на вызывающем потоке.
2. `AwaitUnsafeOnCompleted` — на паузе подписать `MoveNext()` на завершение awaiter.
3. `SetResult` — на `return`: задача завершилась успешно.
4. `SetException` — из `catch`, который оборачивает всё тело.
5. Свойство `Task` — то, что вернул stub.

Любое исключение из тела попадает в `Task`, даже брошенное до первого `await`. Вызывающий увидит его только на `await`. `OperationCanceledException` делает задачу `Canceled`, любое другое исключение — `Faulted`.

У `async void` задачи нет. `AsyncVoidMethodBuilder` на старте запоминает `SynchronizationContext.Current`. Исключение он бросает через `Post` в этот контекст, а без контекста — на Thread Pool. Вызывающий его не поймает, и приложение, скорее всего, упадёт. Где `async void` допустим — в [[Delegates and Events]].

## Allocations

**Сколько стоит `async`-метод, если он завершился без паузы? А с паузой?**

State machine — `struct` в Release и `class` в Debug: class компилятор генерирует для удобства отладки.

Без паузы struct не покидает стек. Stub читает `builder.Task` только после `Start`, поэтому при завершении без паузы задачи ещё нет. `async Task` тогда отдаёт общий кэшированный завершённый `Task` — ноль аллокаций. `async Task<T>` создаёт `Task<T>` через `Task.FromResult`: объект в куче. Как обойтись без него — в [[ValueTask]].

На первой настоящей паузе builder переносит state machine в кучу. На .NET Core это один объект `AsyncStateMachineBox<TStateMachine>`: он наследует `Task<TResult>`, а struct лежит в нём полем. То есть box и есть тот `Task`, который держит вызывающий. Следующие паузы переиспользуют этот же объект. Итог: при асинхронном завершении остаётся одна аллокация.

Переменная, которая не нужна после `await`, может остаться обычной локальной и не попасть в box, но это оптимизация компилятора, а не гарантия.

Практическое правило. На горячем пути, который обычно завершается синхронно, state machine почти бесплатна, а у `async Task<T>` платишь за `Task<T>` с результатом. Здесь помогает `ValueTask<T>`: при синхронном завершении он не добавляет аллокаций.

## Pitfalls & Trade-offs

1. **Проверка аргументов в async-методе.** `ArgumentNullException` из начала тела не вылетает в месте вызова. Ошибка ждёт в задаче, а если задачу никто не await-ит, она теряется.
   ```csharp
   Task<Order> pending = _orders.PlaceOrderAsync(null!, ct);   // ❌ исключения нет: оно внутри pending
   ```
   Если нужна ранняя ошибка: обычный метод без `async` проверяет аргументы и вызывает async local function.
   ```csharp
   public Task<Order> PlaceOrderAsync(Cart cart, CancellationToken ct)
   {
       ArgumentNullException.ThrowIfNull(cart);   // ✅ бросает в месте вызова
       return PlaceCore();
       async Task<Order> PlaceCore() => await _checkout.SubmitAsync(cart, ct);
   }
   ```
2. **`async` без `await` (CS1998).** Это предупреждение, не ошибка. Метод выполняется синхронно, а state machine и builder всё равно создаются. Исправление — убрать `async` и вернуть задачу (`Task.FromResult(total)`; см. п. 5) или сделать метод синхронным.
3. **`Span<T>` через `await`.** State machine на паузе уезжает в кучу, а `ref struct` в куче жить не может. С C# 13 `Span<T>` и другие `ref struct`-локальные в async-методе разрешены, если не переживают `await`; иначе CS4007. Параметр `Span<T>` у async-метода запрещён (CS4012). Подробно — в [[Spans]].
   ```csharp
   ReadOnlySpan<char> sku = order.Sku.AsSpan();
   await _inventory.ReserveAsync(order.Id, ct);
   _logger.LogInformation("Reserved {Length}", sku.Length);   // ❌ CS4007: sku нужен после await
   ```
4. **Замеры аллокаций в Debug.** В Debug state machine — class, то есть лишний объект в куче на каждый вызов. Профилировщик покажет аллокации, которых в Release нет. Меряют только Release-сборку.
5. **Trade-off: убрать `async`/`await` и вернуть `Task` напрямую (elision).** Выигрыш — нет state machine и builder. Цена — исключение летит в месте вызова, а не в задаче; `using` и `try` заканчиваются раньше операции; метода нет в stack trace исключения. Убирают `async` только в однострочной pass-through-обёртке, которой нечего освобождать.

## In Production

Пример сценария. В каталоге метод репозитория «оптимизировали»: убрали `async`, чтобы не создавать state machine. Внутри был `using` на `DbContext`.

```csharp
// ❌ BAD: Task возвращается без await, using закрывается сразу после запуска запроса
public Task<Product?> FindAsync(int id)
{
    using CatalogDbContext db = _factory.CreateDbContext();
    return db.Products.FindAsync(id).AsTask();   // DbContext уничтожен, а запрос ещё идёт
}

// ✅ GOOD: await внутри using, DbContext живёт до конца запроса
public async Task<Product?> FindAsync(int id)
{
    using CatalogDbContext db = _factory.CreateDbContext();
    return await db.Products.FindAsync(id);
}
```

Симптом: `ObjectDisposedException` («Cannot access a disposed context instance») или ошибка закрытого соединения от провайдера. Причина — без `await` метод выходит из `using`, пока запрос в базу ещё не завершён. EF Core ждёт, что каждую операцию на контексте дождутся через `await`. Правило: где есть `using`, `try/finally` или другая область, которая должна пережить операцию, `async`/`await` оставляют.

## Questions

> [!qard]- Что компилятор генерирует из `async`-метода?
> Struct-state machine и stub с исходной сигнатурой. Параметры, `this` и переменные, нужные после `await`, становятся полями, тело — методом `MoveNext()`, поле `state` хранит номер `await`.
> Stub ставит `state = -1`, вызывает `builder.Start` и возвращает `builder.Task`. Номера состояний — деталь реализации компилятора.

> [!qard]- Что будет, если задача под `await` уже завершена?
> Паузы нет: `IsCompleted == true`, и `GetResult()` вызывается сразу на том же потоке.
> State machine не переезжает в кучу, метод не возвращает управление вызывающему. Остаётся только аллокация `Task<T>` для результата (у `async Task` — ноль), которую убирает `ValueTask<T>`.

> [!qard]- Что можно `await`-ить? Как сделать свой тип awaitable?
> Любой тип с методом `GetAwaiter()`, в том числе extension-методом: `await` работает по pattern-у, а не по интерфейсу.
> Awaiter реализует `INotifyCompletion` и имеет `IsCompleted` и `GetResult()`. Самый короткий путь — extension `GetAwaiter`, который возвращает `TaskAwaiter` существующей задачи (как `Task.Delay(delay).GetAwaiter()`).

> [!qard]- Куда попадает исключение из `async Task`-метода, а куда — из `async void`?
> В `async Task` тело обёрнуто в `catch`, и builder кладёт исключение в задачу: `Faulted` или `Canceled` для `OperationCanceledException`. Даже до первого `await`.
> У `async void` задачи нет: исключение уходит в `SynchronizationContext` со старта метода или на Thread Pool. Поймать его вызывающий не может.

> [!qard]- Когда можно убрать `async`/`await` и просто вернуть `Task`?
> Когда метод — однострочная pass-through-обёртка без `using`, `try` и проверок. Выигрыш — нет state machine.
> Цена: исключения бросаются синхронно, области `using` закрываются до конца операции, диагностика сложнее. По умолчанию `async`/`await` оставляют.

## Related

- [[Async and Await]] — высокий уровень: пауза на `await`, кто будит метод и где он продолжается.
- [[Task and TaskScheduler]] — состояния `Task`, `TaskCompletionSource`.
- [[ValueTask]] — результат без `Task`, кэш готовых задач, pooling builder.
- [[SynchronizationContext and ConfigureAwait]] — захват контекста, `ExecutionContext`, `AsyncLocal`.
- [[Async Streams]] — async iterators: `yield` и `await` в одной state machine.
- [[Locks and Synchronization]] — почему `await` внутри `lock` не компилируется (CS1996).
- [[Spans]] — `ref struct` и почему он не переживает `await`.
- [[Exceptions]] — общая модель исключений .NET.
- [[Delegates and Events]] — `async void` в обработчиках событий.
- [[Garbage Collection]] — цена объектов в куче.

## References

- [How Async/Await Really Works in C# (.NET blog)](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/). Stub, `MoveNext`, значения `state`, struct в Release.
- [C# standard: await expressions](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions). Awaiter pattern и порядок `GetAwaiter` → `IsCompleted` → `OnCompleted` → `GetResult`.
- [await operator (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/await). Fast path без паузы.
- [Errors and warnings for async and await (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/async-await-errors). CS1998, CS4007, CS4012, `async` и генерация state machine.
- [AsyncTaskMethodBuilder\<TResult> source (dotnet/runtime)](https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncTaskMethodBuilderT.cs) и [AsyncVoidMethodBuilder source](https://raw.githubusercontent.com/dotnet/runtime/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncVoidMethodBuilder.cs). `Start`, `AsyncStateMachineBox`, `SetException`, `async void`.
- [Async return types (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-return-types). Исключения в `Task`, `async void`, цена `Task` на горячем пути.
- [Consuming the Task-based Asynchronous Pattern (.NET)](https://learn.microsoft.com/en-us/dotnet/standard/asynchronous-programming-patterns/consuming-the-task-based-asynchronous-pattern). Какое исключение бросает `await`.
- [General attributes: AsyncMethodBuilder (C#)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/attributes/general). Обязательные члены builder.
- [Async ValueTask Pooling in .NET 5 (.NET blog)](https://devblogs.microsoft.com/dotnet/async-valuetask-pooling-in-net-5/). Struct на стеке, box как `Task`, одна аллокация.
- [What's new in C# 13](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13). `ref struct`-локальные в async-методах.
- [Runtime Async (.NET)](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/runtime-async). Preview в .NET 11.
- [Asynchronous programming (EF Core)](https://learn.microsoft.com/en-us/ef/core/miscellaneous/async) и [CoreStrings.ContextDisposed](https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.diagnostics.corestrings.contextdisposed). Ожидание операций на контексте, текст ошибки.
- [Async Guidance (D. Fowler)](https://github.com/davidfowl/AspNetCoreDiagnosticScenarios/blob/master/AsyncGuidance.md). `async`/`await` вместо прямого возврата `Task`.
