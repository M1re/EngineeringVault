---
publish: true
title: ValueTask
created: 2026-12-10
modified: 2026-12-14T16:30:47.664Z
published: 2026-12-14T16:30:47.664Z
tags:
  - async-await
  - performance
  - allocations
summary: "ValueTask<T> — struct, который отдаёт готовый результат без аллокации Task на горячем пути. Цена — строгие правила: один await и не читать результат до завершения."
status: done
order: 9
prereqs:
  - "[[Async and Await]]"
---

> [!summary]
> `ValueTask<T>` — `readonly struct`, который хранит либо готовый результат, либо `Task<T>`, либо переиспользуемый объект-результат. Если метод обычно завершается синхронно (cache hit), он не создаёт `Task` в куче.
> Цена — правила: ждать один раз и не читать результат до завершения. Поэтому по умолчанию остаётся `Task`, а `ValueTask` берут для горячего пути, когда профилирование это оправдало.

## Task Allocation Cost

**Метод почти всегда отдаёт цену из кэша. Зачем ему вообще аллоцировать `Task`?**

`Task<T>` — reference type. Если метод `async Task<decimal>` завершился синхронно, он всё равно создаёт новый `Task<decimal>` в куче, как `Task.FromResult(price)`.

Закэшировать готовую задачу на каждое значение нельзя: для `int` это заняло бы до сотен гигабайт. Runtime держит готовые задачи для `true`/`false`, `int` от -1 до 8 и для значения по умолчанию (`null`, `0`). Это деталь реализации, а не контракт. Любой другой результат — новый объект.

На горячем пути (код, который вызывается десятки тысяч раз в секунду) это поток короткоживущих объектов и лишние сборки мусора, см. [[Garbage Collection]].

`ValueTask<T>` — `readonly struct`. Если цена товара уже в кэше, метод кладёт её прямо в struct, и `Task` в куче не создаётся:

```csharp
public ValueTask<decimal> GetPriceAsync(int productId, CancellationToken ct)
    => _prices.TryGetValue(productId, out decimal price)
        ? new ValueTask<decimal>(price)                          // cache hit: без Task
        : new ValueTask<decimal>(LoadPriceAsync(productId, ct)); // промах: обычный Task
```

| Тип | Когда | Цена | Риск |
|---|---|---|---|
| `Task<T>` | по умолчанию | объект в куче почти на каждый вызов, даже без паузы | почти никакого |
| `ValueTask<T>` | горячий путь, обычно завершается синхронно (cache hit) | `struct`, готовый результат без `Task`; копирует больше данных, чем одна ссылка на `Task` | строгие правила использования |

## What ValueTask Holds

**Что внутри `ValueTask<T>` и почему его нельзя ждать дважды?**

Внутри `ValueTask<T>` лежит одно из трёх: готовое значение `T`, `Task<T>` или `IValueTaskSource<T>`. `IValueTaskSource<T>` — переиспользуемый объект-результат. Высокопроизводительные API отдают его снова и снова, чтобы не создавать новый объект на каждый вызов.

Так устроен, например, `Socket`: у него один такой объект на приём и один на отправку. Что будет, если нарушить контракт:

1. Ты вызвал `socket.ReceiveAsync`, получил `ValueTask<int>`, сделал `await` и прочитал 100 байт.
2. `await` забрал результат. К этому моменту объект уже может быть переиспользован другой операцией: следующий `ReceiveAsync` пишет в него свой результат.
3. Ты делаешь `await` на старом `ValueTask` ещё раз и читаешь результат чужого вызова — или получаешь исключение. `ValueTask` хранит `short` token — номер операции; источник сверяет его и бросает исключение, если объект уже обслуживает другую операцию.

С `Task` такого нет: задачу не переиспользуют под другую операцию.

`ValueTask` возвращают и другие API: `Stream.ReadAsync(Memory<byte>)` (см. [[Spans]]), `ChannelReader<T>.ReadAsync` (см. [[Channels]]), `IAsyncDisposable.DisposeAsync` (см. [[IDisposable and Finalizers]]).

## Where ValueTask Lives

**`ValueTask` — struct, значит он на стеке и аллокаций нет вообще?**

Нет. Struct хранится там, где хранится его контейнер. Локальная переменная может остаться на стеке. Поле класса или элемент массива лежит в куче.

То же в async-методе. Если `ValueTask` нужен после `await`, он становится полем state machine. Когда метод впервые встаёт на паузу, state machine переезжает в кучу вместе с этим полем.

`ValueTask` экономит только на синхронном пути. Если метод действительно ждёт незавершённую операцию, остаётся одна аллокация — state machine box (объект в куче, в который переезжает state machine), который сам наследуется от `Task`. Как устроен box — в [[Async State Machine]]. Выигрыш есть, только когда большинство вызовов завершается синхронно.

Ещё одна цена: в `ValueTask<T>` несколько полей, а `Task<T>` — одна ссылка. Каждый возврат копирует больше данных, и state machine вызывающего метода становится больше.

## Rules of Use

**Какие правила у `ValueTask` и что будет, если их нарушить?**

Вызывающий не знает, что внутри: значение, `Task` или переиспользуемый объект. Поэтому правила рассчитаны на худший случай, а их нарушение даёт неопределённый результат:

| С `ValueTask` можно | Нельзя (результат не определён) |
|---|---|
| один раз `await` | второй `await` или два `await` из разных мест одновременно |
| один раз `.AsTask()`, если нужны возможности `Task` | смешивать способы: `await`, а потом `.AsTask()` или `.Result` |
| один раз прочитать `.Result`, если `IsCompleted == true`, — вместо `await` | читать `.Result` или `GetAwaiter().GetResult()` до завершения: в отличие от `Task`, объект-источник за `ValueTask` не обязан уметь блокировать поток до завершения операции |

Блокировка на незавершённой операции — это ещё и sync over async, см. [[Thread Pool Starvation]].

Типичное нарушение — сохранить `ValueTask` в переменную. Перегрузка `ReceiveAsync(Memory<byte>, SocketFlags, CancellationToken)` возвращает `ValueTask<int>`:

```csharp
// ❌ BAD: ValueTask сохранили и ждём дважды. После первого await объект уже может обслуживать следующий ReceiveAsync
ValueTask<int> pending = _socket.ReceiveAsync(buffer, SocketFlags.None, ct);
int read = await pending;
int again = await pending;   // результат не определён

// ✅ GOOD: await сразу в месте вызова, ValueTask в переменной не храним
int received = await _socket.ReceiveAsync(buffer, SocketFlags.None, ct);
```

У `Task.WhenAll` нет перегрузок для `ValueTask`. Каждый `ValueTask` сначала превращают в `Task` через `.AsTask()`. `.AsTask()` отдаёт `Task`, если он уже внутри; для готового значения и для `IValueTaskSource` создаёт новый `Task` — ровно ту аллокацию, которую `ValueTask` экономил:

```csharp
// Цены всех строк заказа параллельно: WhenAll принимает только Task
Task<decimal>[] pending = order.Lines
    .Select(line => _priceService.GetPriceAsync(line.ProductId, ct).AsTask())
    .ToArray();
decimal[] prices = await Task.WhenAll(pending);
```

Анализатор CA2012 «Use ValueTasks correctly» ловит `ValueTask`, который потребили больше одного раза, прочитали до завершения или проигнорировали.

## When to Choose ValueTask

**Стоит ли менять все `Task` на `ValueTask` ради производительности?**

Нет. По умолчанию возвращают `Task` или `Task<T>`. `ValueTask<T>` берут, когда сходятся три условия: метод вызывается очень часто, результат обычно готов синхронно, и профилирование показало, что аллокации `Task<T>` действительно стоят дорого.

Для метода без результата по умолчанию тоже `Task`. Синхронное завершение и так обходится без аллокации: метод отдаёт уже завершённую задачу `Task.CompletedTask`. Поэтому non-generic `ValueTask` выигрывает только с переиспользуемым объектом `IValueTaskSource`.

`ValueTask` в абстрактном API даёт свободу реализациям: реализация с данными в памяти завершается синхронно без аллокации. Так объявлены виртуальный `Stream.ReadAsync(Memory<byte>)` и `ChannelReader<T>.ReadAsync`. Платят за это все вызывающие: правила использования действуют для каждого вызова.

С .NET 6 можно в основном убрать и оставшуюся аллокацию: пул ограничен, и pooling включают точечно. Атрибут `[AsyncMethodBuilder(typeof(PoolingAsyncValueTaskMethodBuilder<>))]` на конкретном методе `async ValueTask<T>` включает для него пулинг, остальные методы не меняются. Идея пула — в [[Object Pooling]].

## Pitfalls & Trade-offs

1. **Брошенный `ValueTask`.** `_cache.RefreshAsync(productId)` вызвали без `await`, «пусть обновится в фоне». С `Task` это просто fire-and-forget, а `ValueTask` никто не потребил: переиспользуемый объект может не вернуться в пул, а исключение потеряется. CA2012 ловит и этот случай. Нужен фон — сделай `await` или сохрани `Task` из одного `.AsTask()`.

2. **`ValueTask` везде «для скорости».** Сервис заказов, где каждый вызов идёт в БД: синхронного пути нет, box выделяется на каждый вызов. Выигрыша ноль. Платишь копированием struct в несколько полей вместо одной ссылки и правилами для всех вызывающих. Trade-off: меньше аллокаций на синхронном пути против строгого контракта.

3. **Блокировка на `ValueTask`.** `_priceService.GetPriceAsync(id, ct).Result` в старом синхронном коде проходит тесты на cache hit. На промахе это чтение до завершения, и результат не определён. Если блокировать без вариантов, сначала вызови `.AsTask()`, но это всё равно sync over async.

4. **`ValueTask` в публичном интерфейсе.** `IPriceProvider.GetPriceAsync` возвращает `ValueTask<decimal>`. Сегодня все реализации оборачивают `Task`, но вызывающий кода реализации не видит и обязан считать, что ждать можно один раз. Выигрыш — синхронные реализации без аллокаций. Плата — правила навсегда для каждого вызывающего.

## In Production

Распродажа в каталоге: сотни одновременных запросов цены одного товара. Чтобы не ходить в БД за каждый, сервис держит загрузку «в полёте» в словаре, и все запросы ждут одну операцию. `FetchPriceAsync` — метод `async ValueTask<decimal>`, который читает цену из БД.

```csharp
// ❌ BAD: все параллельные запросы ждут один и тот же ValueTask
private readonly ConcurrentDictionary<int, ValueTask<decimal>> _inFlight = new();

public async Task<decimal> GetPriceAsync(int productId)
{
    ValueTask<decimal> load = _inFlight.GetOrAdd(productId, id => FetchPriceAsync(id));
    return await load; // второй и следующие await на том же ValueTask нарушают контракт
}
```

```csharp
// ✅ GOOD: в словаре Task, его можно ждать сколько угодно раз
private readonly ConcurrentDictionary<int, Task<decimal>> _inFlight = new();

public Task<decimal> GetPriceAsync(int productId)
    => _inFlight.GetOrAdd(productId, id => FetchPriceAsync(id).AsTask()); // AsTask один раз, при вставке
// удаление записи из _inFlight после загрузки опущено
```

Симптом. Пока `FetchPriceAsync` использовал обычный builder, внутри `ValueTask` был `Task`, и повторные `await` работали, но только благодаря деталям реализации чужого метода. Потом на `FetchPriceAsync` добавили `PoolingAsyncValueTaskMethodBuilder`. Под нагрузкой второй `await` встречает объект, уже возвращённый в пул, и падает с исключением или читает результат чужой загрузки. CA2012 предупреждает об исключении или порче данных.

## Questions

> [!qard]- Чем `ValueTask<T>` отличается от `Task<T>` и когда его выбирать?
> `Task<T>` — объект в куче, `ValueTask<T>` — struct, который может нести готовый результат сам.
> На cache hit метод с `ValueTask<T>` не аллоцирует ничего, а `Task<T>` создал бы объект почти для любого значения.
> По умолчанию всё равно `Task<T>`: `ValueTask<T>` окупается на горячем, обычно синхронном пути и после профилирования.

> [!qard]- `ValueTask` — struct; значит, он на стеке и аллокаций нет?
> Нет. Где лежит struct, решает контейнер: поле класса, элемент массива или state machine, переехавшая в кучу.
> На асинхронном пути метод всё равно выделяет state machine box.
> `ValueTask` убирает аллокацию только тогда, когда результат готов сразу.

> [!qard]- Почему `ValueTask` нельзя await-ить дважды?
> Внутри может быть `IValueTaskSource` — объект, который API переиспользует между операциями.
> `Socket` держит один такой объект на приём: после первого `await` его может занять следующий `ReceiveAsync`.
> Второй `await` прочитает чужой результат или упадёт. Если результат нужен нескольким consumer-ам, нужен `Task` через один `.AsTask()`.

> [!qard]- Как передать несколько `ValueTask` в `Task.WhenAll`?
> Вызвать `.AsTask()` на каждом ровно один раз и передать массив `Task`.
> Перегрузок для `ValueTask` у `WhenAll` нет, а на синхронном пути `.AsTask()` возвращает аллокацию.
> Если так приходится делать почти всегда, метод выгоднее объявить с `Task<T>`. Повторный `await` одного `ValueTask` ловит CA2012.

> [!qard]- Зачем нужен non-generic `ValueTask`, если есть `Task.CompletedTask`?
> Для синхронного завершения он не нужен: `Task.CompletedTask` уже готов и не стоит аллокации.
> Non-generic `ValueTask` выигрывает, только когда за ним стоит переиспользуемый `IValueTaskSource`.
> Без такого объекта он лишь добавляет правила использования, поэтому по умолчанию — `Task`.

## Related

- [[Async and Await]] — что делает `await` и почему `Task` — тип по умолчанию.
- [[Async State Machine]] — state machine box и его аллокация.
- [[Task and TaskScheduler]] — состояния и устройство `Task`.
- [[Thread Pool Starvation]] — почему блокироваться на async-коде опасно.
- [[Object Pooling]] — идея, на которой стоит `IValueTaskSource`.
- [[Garbage Collection]] — чем дороги аллокации на горячем пути.
- [[Spans]] — `Memory<byte>` в `Stream.ReadAsync` и `Socket.ReceiveAsync`.
- [[Channels]] — `ChannelReader<T>.ReadAsync` возвращает `ValueTask<T>`.
- [[IDisposable and Finalizers]] — `DisposeAsync` возвращает `ValueTask`.

## References

- [ValueTask<TResult> (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.valuetask-1). Правила использования, когда выбирать `ValueTask`, цена копирования.
- [Understanding the Whys, Whats, and Whens of ValueTask (.NET Blog)](https://devblogs.microsoft.com/dotnet/understanding-the-whys-whats-and-whens-of-valuetask/). Аллокация `Task<T>`, `IValueTaskSource`, пример `Socket`.
- [Async ValueTask Pooling in .NET 5 (.NET Blog)](https://devblogs.microsoft.com/dotnet/async-valuetask-pooling-in-net-5/). State machine box и пулинг.
- [CA2012: Use ValueTasks correctly](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2012). Что ловит анализатор и когда его можно подавить.
- [TaskCache.cs (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/Tasks/TaskCache.cs). Какие готовые задачи кэширует runtime.
- [Task.WhenAll (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall). Список перегрузок.
- [PoolingAsyncValueTaskMethodBuilder<TResult> (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.poolingasyncvaluetaskmethodbuilder-1). Builder с пулингом (.NET 6+).
- [The Truth About Value Types (Eric Lippert)](https://learn.microsoft.com/en-us/archive/blogs/ericlippert/the-truth-about-value-types). Где хранятся value types.
