---
publish: true
title: ValueTask
created: 2026-12-10
modified: 2026-12-19T11:27:02.431Z
published: 2026-12-19T11:27:02.431Z
tags:
  - async-await
  - performance
  - allocations
summary: "ValueTask<T> — struct, который отдаёт готовый результат без аллокации задачи; платите за это правилом: каждый ValueTask await-ят ровно один раз."
format: focused
status: in-progress
order: 9
---

> [!summary]
> `ValueTask<T>` — struct, который возвращает готовый результат без аллокации задачи, а на асинхронном пути оборачивает `Task` или переиспользуемый объект операции. За экономию платите правилом: каждый `ValueTask` await-ят ровно один раз, а всё остальное делают через `AsTask()`.

## Task Allocation

Async-метод, который ответил сразу и ничего не ждал, всё равно должен вернуть вызывающему объект задачи.

Возьмём сервис цен с кэшем в памяти. 99% вызовов находят цену в кэше и до `await` не доходят:

```csharp
public async Task<decimal> GetPriceAsync(string sku)
{
    if (_cache.TryGetValue(sku, out var price))
        return price;                      // await не было, но Task<decimal> всё равно создан
    return await _db.LoadPriceAsync(sku);
}
```

Метод завершился синхронно, ответ готов. Но сигнатура обещает `Task<decimal>`, поэтому runtime создаёт в куче новый, уже завершённый `Task<decimal>` с ценой внутри. На 20 000 вызовов в секунду это почти 20 000 лишних объектов в секунду.

```mermaid
flowchart LR
    C["GetPriceAsync('SKU-42')"] --> Q{"цена в кэше?"}
    Q -- "да, 99%" --> T1["новый Task с 19.90"]
    Q -- "нет, 1%" --> DB["await LoadPriceAsync"]
    DB --> T2["Task в куче"]
```

Для части результатов runtime держит готовые задачи. У `Task<bool>` их всего две, `true` и `false`. Поэтому `async Task<bool>`, завершившийся синхронно, ничего не аллоцирует, а `Task<decimal>` с ценой 19.90 — аллоцирует.

На синхронном пути каждый вызов создаёт объект, который потом убирает GC. Ответ готов мгновенно, но каждый вызов добавляет работы GC — вот за это и платите на горячем пути. А на асинхронном пути объект в куче нужен в любом случае, и эта аллокация теряется на фоне запроса в базу.

## ValueTask<T>

Если ответ готов сразу, его можно вернуть внутри struct, без объекта в куче. Тот же сервис цен меняет только тип возврата:

```csharp
public async ValueTask<decimal> GetPriceAsync(string sku)
{
    if (_cache.TryGetValue(sku, out var price))
        return price;                      // цена легла прямо в struct, кучи нет
    return await _db.LoadPriceAsync(sku);
}
```

Это `ValueTask<T>` — struct, который хранит одно из трёх: готовый результат, ссылку на `Task<T>` или ссылку на объект, который переиспользуется (о нём ниже).

```mermaid
flowchart LR
    V["ValueTask цены SKU-42"] --> R["результат 19.90, cache hit"]
    V -.-> T["Task: ждёт LoadPriceAsync"]
    V -.-> S["объект receive, операция №2"]
```

Когда цена нашлась в кэше, она кладётся прямо в поле struct, и вызывающий код получает её через `await` без единой аллокации. При cache miss метод реально ждёт базу: runtime создаёт в куче `Task<decimal>`, как и раньше, а `ValueTask` хранит ссылку на него.

Поэтому выигрыш есть только на синхронном пути. По аллокациям асинхронный путь стоит столько же, сколько у `Task`. На сервисе с 99% cache hit аллокации этого метода падают почти до нуля, а при 50% hit выигрыш вдвое меньше.

## IValueTaskSource

Асинхронное завершение тоже может обойтись без новой аллокации, если один объект операции служит вызов за вызовом.

Так работает `Socket`. Внутри он держит один объект для операций receive. Если `ReceiveAsync` не может ответить сразу, он отдаёт `ValueTask<int>`, который указывает на этот объект, и номер 1. Данные пришли, код забрал результат через `await`, объект вернулся сокету. Следующий `ReceiveAsync` получает тот же объект с номером 2.

```mermaid
sequenceDiagram
    participant C as Код
    participant S as Socket
    participant O as объект receive
    C->>S: ReceiveAsync #1
    S-->>C: ValueTask(O, token 1)
    C->>O: await, GetResult(1)
    O-->>C: 512 байт
    Note over O: свободен для следующего
    C->>S: ReceiveAsync #2
    S-->>C: ValueTask(O, token 2)
```

Такой объект реализует `IValueTaskSource<T>` — интерфейс, через который `ValueTask` узнаёт, завершилась ли операция, и забирает результат. Номер называется token: по нему объект отличает текущую операцию от прошлых.

Без аллокаций это работает, пока на сокете одновременно идёт не больше одного receive. В этом и цена: после `await` объект уже обслуживает следующую операцию, и старый `ValueTask` возвращаться к нему не должен.

### Pooling Builder

Обычный `async ValueTask<T>`-метод на асинхронном пути аллоцирует объект задачи так же, как `Task`. С .NET 6 на метод можно повесить атрибут, и тогда объект задачи берётся из пула. Это такой же переиспользуемый объект, как у сокета, и `ValueTask` указывает на него. Когда вызывающий код забрал результат, объект возвращается в пул:

```csharp
[AsyncMethodBuilder(typeof(PoolingAsyncValueTaskMethodBuilder<>))]
public async ValueTask<Frame> ReadFrameAsync(CancellationToken ct)
{
    // ...
}
```

Пул не бесплатен. Его объекты доживают до старших поколений GC и держат память для каждого такого метода, а в простом бенчмарке Microsoft пул даже чуть медленнее обычной аллокации. Поэтому атрибут ставят точечно, когда профайлер показывает именно эти аллокации.

## Consuming Rules

`ValueTask` рассчитан на один сценарий: вызвали метод и сразу один раз сделали `await`.

```csharp
ValueTask<decimal> pending = GetPriceAsync("SKU-42");
decimal a = await pending;
decimal b = await pending;                                  // ❌ второй await того же ValueTask

var tasks = skus.Select(s => GetPriceAsync(s).AsTask());     // ✅ один AsTask на вызов
decimal[] prices = await Task.WhenAll(tasks);
```

С `Task` второй `await` просто вернёт ту же цену: завершённая задача хранит результат навсегда. Под `ValueTask` может лежать переиспользуемый объект операции, который после первого `await` может уже обслуживать следующий вызов. Тогда второй `await` придёт к объекту, занятому чужой операцией, и документация называет результат неопределённым.

| Действие | `Task<T>` | `ValueTask<T>` |
|---|---|---|
| `await` один раз | можно | можно |
| `await` дважды | можно | нельзя |
| `await` из двух мест одновременно | можно | нельзя |
| `.Result` до завершения | блокирует поток | нельзя |
| `Task.WhenAll`, `Task.WhenAny` | можно | только через `AsTask()` |

Нужен `WhenAll`, поле или ожидание в двух местах? Вызовите `AsTask()` один раз и дальше работайте с `Task`. Второй вызов `AsTask()` на том же `ValueTask` — такое же нарушение.

Хуже всего, что ошибка молчит. Пока под `ValueTask` лежит `Task` или готовый результат, второй `await` работает, и тесты зелёные. Анализатор CA2012 ловит, например, `ValueTask`, сохранённый в переменную и await-нутый дважды. По умолчанию он включён только как suggestion, поэтому в `.editorconfig` его поднимают до warning.

## Choosing Between Task and ValueTask

По умолчанию асинхронный метод возвращает `Task`, а `ValueTask` берут там, где замер показал, что аллокации задач заметны.

Хороший пример — `Stream.ReadAsync(Memory<byte>)`, который возвращает `ValueTask<int>`. Многие stream часто завершают чтение синхронно: `MemoryStream`, например, отдаёт байты из памяти сразу, а читают stream в цикле тысячи раз. Для таких вызовов `Task<int>` на каждый вызов был бы чистой потерей.

Везде `ValueTask` не ставят, потому что у него своя цена:

| | `Task<T>` | `ValueTask<T>` |
|---|---|---|
| Синхронное завершение | новый объект, кроме кэшированных результатов | без аллокации |
| Асинхронное завершение | объект в куче | объект в куче, как у `Task`, или объект из пула |
| Размер при возврате | одна ссылка | несколько полей |
| Выбор по умолчанию | да | после замера |

Несколько полей вместо одной ссылки означают больше копирования при каждом возврате. Кроме того, метод, который его ждёт, хранит его копию между `await`, и его state machine становится крупнее. А если вызывающему всё равно нужен `WhenAll`, `AsTask()` вернёт ту самую аллокацию, которой хотели избежать.

Для метода без результата пишите `async Task`: синхронное завершение и так бесплатно. Runtime отдаёт один и тот же готовый завершённый `Task`, а в ручном коде для этого есть `Task.CompletedTask`. Non-generic `ValueTask` выигрывает только вместе с переиспользуемым объектом операции, и документация не советует его для большинства случаев. Исключение — `IAsyncDisposable.DisposeAsync()`: он возвращает `ValueTask`.

## Caching a ValueTask

`ValueTask`, который ждут несколько запросов, нельзя класть в кэш. Типичный случай — кэш in-flight запросов: сервис курсов валют склеивает одинаковые параллельные запросы, первый запрос по валюте идёт к внешнему API, а остальные ждут его же результат. Ожидающие операции складывают в словарь:

```csharp
private readonly ConcurrentDictionary<string, ValueTask<Rate>> _inflight = new();

public async Task<Rate> GetRateAsync(string currency)
{
    var pending = _inflight.GetOrAdd(currency, c => _client.FetchRateAsync(c));
    return await pending;   // ❌ десять запросов await-ят один и тот же ValueTask
}
```

Пока `FetchRateAsync` — обычный `async ValueTask<Rate>`-метод, под каждым `ValueTask` лежит `Task`, и десять `await` одного объекта работают. Через полгода автор клиента вешает на метод `PoolingAsyncValueTaskMethodBuilder` ради аллокаций. Теперь объект из пула держит только одного ожидающего и после первого `await` уходит обратно в пул. Под нагрузкой сервис начинает получать исключения или испорченные данные, хотя в его коде ничего не менялось.

Лечат хранением `Task`, а не `ValueTask`:

```csharp
private readonly ConcurrentDictionary<string, Task<Rate>> _inflight = new();
// ...
var pending = _inflight.GetOrAdd(currency, c => _client.FetchRateAsync(c).AsTask());
```

`AsTask()` вызывается один раз на каждый `ValueTask`, а полученный `Task` можно ждать сколько угодно раз из любого количества запросов.

## Key Takeaways

- `async Task<T>`, завершившийся синхронно, всё равно аллоцирует задачу, кроме кэшированных результатов вроде `true`/`false`.
- `ValueTask<T>` — struct с готовым результатом, `Task<T>` или `IValueTaskSource<T>` внутри; синхронный ответ обходится без кучи.
- На асинхронном пути обычный `async ValueTask<T>` аллоцирует столько же, сколько `Task<T>`.
- `IValueTaskSource<T>` позволяет переиспользовать один объект операции, а token отличает текущую операцию от прошлых.
- `PoolingAsyncValueTaskMethodBuilder` (.NET 6) берёт объекты async-метода из пула; ставят его точечно, после замера.
- `ValueTask` await-ят ровно один раз; для `WhenAll`, повторного `await` и хранения — один `AsTask()`.
- По умолчанию — `Task`; `ValueTask` — на горячем пути с частым синхронным завершением.
- Нарушения правил проявляются не сразу; CA2012 стоит поднять до warning.

## Questions

> [!qard]- Когда `ValueTask<T>` избавляет от аллокации?
> Когда метод завершается синхронно: результат кладётся прямо в struct, и `Task<T>` в куче не создаётся. На асинхронном пути обычный `async ValueTask<T>` аллоцирует так же, как `Task<T>`.

> [!qard]- Можно ли await-ить `ValueTask` дважды?
> Нет. Под ним может лежать переиспользуемый объект, который после первого `await` уже обслуживает другую операцию, и результат не определён. Нужно больше одного `await` — один раз вызывают `AsTask()`.

> [!qard]- Почему не возвращать `ValueTask` везде?
> Он больше по размеру, чем ссылка на `Task`, ограничивает вызывающий код одним `await` и не даёт выигрыша на асинхронном пути без пула. Документация советует `Task` по умолчанию и `ValueTask` только после замера.

> [!qard]- Что такое `IValueTaskSource<T>`?
> Интерфейс переиспользуемого объекта операции, на который может указывать `ValueTask`. Так `Socket.ReceiveAsync` обходится без аллокаций и при асинхронном завершении, а token отличает текущую операцию от прошлых.

> [!qard]- Аллоцирует ли `async Task<bool>`, который завершился синхронно?
> Нет: runtime держит две готовые задачи для `true` и `false`. А вот `Task<decimal>` с произвольной ценой создаётся заново на каждый вызов.

> [!qard]- Зачем non-generic `ValueTask`, если есть `Task.CompletedTask`?
> Синхронное завершение `async Task` и так бесплатно: runtime отдаёт готовый завершённый `Task`. Non-generic `ValueTask` выигрывает только с переиспользуемым объектом операции, и документация не советует его для большинства случаев.

> [!qard]- Можно ли хранить `ValueTask` в кэше in-flight запросов?
> Нет: несколько ожидающих await-ят один `ValueTask`, а это работает, только пока под ним лежит `Task`. Хранят `Task`, полученный одним вызовом `AsTask()`.

> [!qard]- Что делает `PoolingAsyncValueTaskMethodBuilder`?
> Атрибутом `[AsyncMethodBuilder]` на методе включает пул объектов для асинхронного пути `async ValueTask`-метода. Аллокации уходят, но пул держит память в старших поколениях, поэтому его ставят после замера.

## References

- [ValueTask<TResult> Struct — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.valuetask-1)
- [IValueTaskSource<TResult> Interface — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.sources.ivaluetasksource-1)
- [PoolingAsyncValueTaskMethodBuilder<TResult> Struct — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.poolingasyncvaluetaskmethodbuilder-1)
- [CA2012: Use ValueTasks correctly — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2012)
- [Stream.ReadAsync Method — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.io.stream.readasync)
- [Understanding the Whys, Whats, and Whens of ValueTask — .NET Blog](https://devblogs.microsoft.com/dotnet/understanding-the-whys-whats-and-whens-of-valuetask/)
- [Performance Improvements in .NET 6 — .NET Blog](https://devblogs.microsoft.com/dotnet/performance-improvements-in-net-6/)
- [C# 10 feature spec: AsyncMethodBuilder override — dotnet/csharplang](https://github.com/dotnet/csharplang/blob/main/proposals/csharp-10.0/async-method-builders.md)
