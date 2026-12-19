---
publish: true
title: Concurrent Collections
created: 2026-12-10
modified: 2026-12-19T21:48:20.059Z
published: 2026-12-19T21:48:20.059Z
tags:
  - concurrency
  - collections
  - thread-safety
summary: Как ConcurrentDictionary, ConcurrentQueue и BlockingCollection остаются потокобезопасными и почему безопасен только отдельный вызов, а фабрика в GetOrAdd может выполниться дважды.
format: focused
status: in-progress
order: 14
---

> [!summary]
> Concurrent-коллекции дают нескольким потокам менять одну коллекцию без внешнего `lock`: `ConcurrentDictionary` блокирует только часть таблицы, а `ConcurrentQueue` обходится атомарными операциями. Безопасен каждый отдельный вызов, а не их последовательность. Фабрику в `GetOrAdd` словарь вызывает вне lock, поэтому она может выполниться несколько раз.

## ConcurrentDictionary: Lock Striping

`ConcurrentDictionary` пускает много потоков писать одновременно, потому что каждый из них блокирует только свой кусок таблицы, а не весь словарь.

Внутри та же hash table, что у `Dictionary`: hash code ключа выбирает bucket, а в bucket лежит цепочка записей. Рядом с buckets лежит небольшой массив lock-объектов.

Возьмём для примера словарь с 8 buckets и 4 lock-ами. Ключ попал в bucket 5, и поток A берёт lock 1, потому что 5 % 4 = 1. Поток B в это же время пишет в bucket 2 под lock 2, и они друг другу не мешают. А вот поток C пишет в bucket 1, ему тоже нужен lock 1, и он ждёт, пока A закончит. Поток D тем временем читает bucket 5 и не берёт никакого lock.

Правило выходит простое: номер lock-а — это номер bucket по модулю числа lock-ов. Группа buckets под одним lock называется stripe, а вся схема — lock striping.

```mermaid
flowchart LR
    A["поток A: bucket 5"] --> L1["lock 1"]
    C["поток C: bucket 1"] -. ждёт .-> L1
    B["поток B: bucket 2"] --> L2["lock 2"]
    L0["lock 0"] --> B0["buckets 0 и 4"]
    L1 --> B1["buckets 1 и 5"]
    L2 --> B2["buckets 2 и 6"]
    L3["lock 3"] --> B3["buckets 3 и 7"]
    D["поток D: TryGetValue"] -- без lock --> B1
```

Чтение вообще не берёт lock. `TryGetValue` и индексатор на чтение проходят по цепочке без ожидания, потому что пишущий поток вставляет в неё уже готовый узел одним присваиванием ссылки. Поток, который читает, видит либо старую цепочку, либо новую, но не полусобранную.

Платить за это приходится памятью. Каждая запись — отдельный объект `Node` в куче, тогда как `Dictionary` хранит записи в одном массиве структур. Миллион записей — это миллион мелких объектов, которые обходит GC. А когда потоки не конкурируют, обычный `Dictionary` быстрее.

### Global Operations

Некоторым операциям нужен весь словарь сразу, и тогда `ConcurrentDictionary` берёт все lock-и по очереди. Так работают `Count`, `ToArray`, resize таблицы и все свойства, которые отдают копию. Пока такая операция идёт, все записи в словарь стоят.

Отсюда типичная ошибка: проверка `if (cache.Count == 0)` на каждый запрос. Каждый вызов останавливает все записи, и словарь начинает работать как один большой lock. Для такой проверки есть `IsEmpty`: когда в словаре есть записи, он отвечает, не беря ни одного lock.

`foreach` по словарю, наоборот, lock-и не берёт. Он безопасен рядом с записью, но может увидеть часть изменений, сделанных во время обхода, а часть пропустить. Нужна согласованная копия на один момент — вызывайте `ToArray()` и платите всеми lock-ами.

## Atomic Operations

Один вызов `ConcurrentDictionary` безопасен, а два вызова подряд — уже нет.

```csharp
var hits = new ConcurrentDictionary<string, int>();

hits[clientId]++;                               // ❌ чтение и запись — два вызова
hits.AddOrUpdate(clientId, 1, (_, n) => n + 1); // ✅ один вызов
```

`hits[clientId]++` раскрывается в чтение через индексатор и отдельную запись через индексатор. Для ключа, который уже есть, два потока читают 41, оба пишут 42, и один запрос молча теряется. Для нового ключа чтение сразу бросает `KeyNotFoundException`.

Пара `ContainsKey` и индексатора ломается так же. Между проверкой и чтением другой поток успевает удалить ключ, и индексатор бросает `KeyNotFoundException`.

Поэтому каждую задачу решают одним вызовом:

| Задача | Метод |
|---|---|
| прочитать без исключения | `TryGetValue` |
| счётчик по ключу | `AddOrUpdate(key, 1, (_, n) => n + 1)` |
| кэш: взять или загрузить | `GetOrAdd(key, factory)` |
| пропустить дубликат | `TryAdd`: вернёт `false`, если ключ уже есть |
| удалить, только если значение не изменилось | `TryRemove(KeyValuePair)` |

Методы без делегата, вроде `TryAdd` и `TryRemove`, атомарны целиком. `GetOrAdd` и `AddOrUpdate` вызывают ваш делегат вне lock, поэтому гарантируют меньше: в словаре окажется одно значение для ключа.

`AddOrUpdate` внутри устроен как цикл. Он читает текущее значение, вызывает делегат и записывает результат, только если значение за это время не изменилось. A прочитал 41 и посчитал 42. B тем временем записал 42. A видит, что значение изменилось, пересчитывает от 42 и пишет 43.

Поэтому делегат должен быть чистой функцией от старого значения. Если внутри него отправляется письмо или пишется строка в базу, под конкуренцией это случится несколько раз.

## GetOrAdd and Value Factories

`GetOrAdd` гарантирует, что в словаре окажется одно значение для ключа, но не обещает, что фабрика выполнится один раз.

Кэш тарифов: сервис только что запустился, и за тарифом `PRO` одновременно пришли 50 запросов. Все 50 не находят ключ, все 50 вызывают `LoadTariff("PRO")` и идут в базу. Первый поток, который закончил, вставляет свой тариф. Остальные 49 видят, что ключ уже есть, возвращают его значение, а свои тарифы выбрасывают.

```mermaid
sequenceDiagram
    participant A as Поток A
    participant D as ConcurrentDictionary
    participant B as Поток B
    A->>D: GetOrAdd("PRO")
    D-->>A: ключа нет
    B->>D: GetOrAdd("PRO")
    D-->>B: ключа нет
    A->>A: LoadTariff("PRO")
    B->>B: LoadTariff("PRO")
    A->>D: вставка под lock
    D-->>A: значение A
    B->>D: вставка под lock
    D-->>B: ключ есть, значение A
```

Так сделано намеренно: фабрика — чужой код, и словарь не вызывает её под своим lock. Иначе медленная фабрика держала бы lock целого stripe, и все записи в эти buckets ждали бы её.

Для дешёвой фабрики это неважно: лишние объекты уйдут в мусор. Плохо, когда фабрика дорогая или с побочным эффектом, как те 50 запросов в базу. Хуже всего, если значение держит ресурс. Пусть фабрика создаёт клиента с открытым соединением: словарь выбрасывает значения проигравших потоков без `Dispose`, и 49 соединений остаются открытыми.

### Lazy<T> Values

Чтобы тяжёлая работа выполнилась один раз, в словарь кладут не само значение, а `Lazy<T>` — обёртку, которая вычисляет значение при первом обращении к `.Value`.

```csharp
private readonly ConcurrentDictionary<string, Lazy<Tariff>> _cache = new();

public Tariff Get(string code) =>
    _cache.GetOrAdd(code, c => new Lazy<Tariff>(() => LoadTariff(c))).Value;
```

Лишние экземпляры `Lazy` по-прежнему могут появиться, но создать их дёшево. В словарь попадает только один, и все потоки получают именно его. Его `.Value` по умолчанию запускает `LoadTariff` в одном потоке, а остальные ждут результата.

У этого приёма есть ловушка: `Lazy` по умолчанию запоминает исключение. Если база один раз не ответила, каждое следующее обращение к этому ключу бросает то же исключение, пока процесс жив. С `Lazy<Task<Tariff>>` для async-загрузки то же самое: в кэше навсегда остаётся упавший `Task`. Поэтому при ошибке запись удаляют:

```csharp
var lazy = _cache.GetOrAdd(code, c => new Lazy<Tariff>(() => LoadTariff(c)));
try { return lazy.Value; }
catch
{
    _cache.TryRemove(KeyValuePair.Create(code, lazy)); // только если там всё ещё этот Lazy
    throw;
}
```

Удалять нужно именно этот `Lazy`, а не ключ целиком. Другой поток мог уже убрать упавший `Lazy` и положить свежий, и простой `TryRemove(code)` выбросил бы рабочую загрузку.

## Lock vs ConcurrentDictionary

Для общего кэша годится и `Dictionary` под `lock`, и `ConcurrentDictionary`, а разница в том, кто кого ждёт.

С одним `lock` в очередь встают все, включая чтения. Если сервис читает кэш тысячу раз в секунду из разных потоков, каждое чтение ждёт своей очереди к одному lock. `ConcurrentDictionary` читает без lock, а запись ждёт только тех, кто пишет в тот же stripe.

| | `Dictionary` + `lock` | `ConcurrentDictionary` |
|---|---|---|
| Чтение | ждёт lock | без lock |
| Запись | ждёт все чтения и записи | ждёт только записи в свой stripe |
| Несколько действий как одно | любые внутри одного `lock` | только готовые методы вроде `GetOrAdd` |
| Память на запись | ячейка общего массива | отдельный объект `Node` |

Отсюда правило выбора. Если кэш в основном читают и ключи независимы, выигрывает `ConcurrentDictionary`. Если несколько записей должны меняться вместе, нужен один `lock` на все связанные структуры. Например, перевод остатка: с ключа A списать 10, на ключ B начислить 10. `ConcurrentDictionary` атомарен только на один ключ, поэтому между двумя вызовами другой поток увидит деньги, которые уже ушли с A и ещё не пришли на B.

У `lock` своя ловушка: загрузку нельзя делать внутри него. Если `LoadTariff` идёт в базу 200 мс под `lock`, все обращения к кэшу ждут эти 200 мс, даже за давно загруженными ключами.

И ни один из вариантов сам не удаляет записи. Если ключ берётся из запроса, например ID сессии или поисковая строка, словарь растёт, пока процессу хватает памяти. Для кэша с истечением срока есть `IMemoryCache`.

## ConcurrentQueue

`ConcurrentQueue<T>` — FIFO-очередь, в которую потоки пишут и из которой читают без lock-ов в обычном случае.

Внутри лежит массив слотов, для примера на 4 элемента, и два счётчика: head указывает, откуда брать следующий элемент, а tail — куда класть следующий. Пусть head = 1 и tail = 3: в слотах 1 и 2 лежат заказы 17 и 18, слот 3 свободен.

Теперь два потока одновременно делают `Enqueue`. Оба прочитали tail = 3 и оба пытаются сдвинуть его через `Interlocked.CompareExchange`: «запиши 4, если там всё ещё 3». Получится только у одного, и он займёт слот 3. Второй увидит, что tail уже 4, и повторит попытку со следующим слотом. `TryDequeue` так же сдвигает head.

```mermaid
flowchart LR
    subgraph S["массив на 4 слота"]
        s0["0: пусто"] --- s1["1: заказ 17"] --- s2["2: заказ 18"] --- s3["3: пусто"]
    end
    H["head = 1"] --> s1
    T["tail = 3"] --> s3
    A["поток A: 3 → 4 ✓"] --> s3
    B["поток B: 3 → 4 ✗"] -. повтор .-> T
```

Такой массив называется segment. Когда он заполнен, очередь привязывает за ним новый. Сам подход называют lock-free: потоки не ждут друг друга на lock, а повторяют проигранную атомарную операцию.

Пока `Enqueue` и `TryDequeue` работают внутри одного segment, lock не берётся совсем. Короткий lock нужен, только когда head или tail переходит в другой segment, и для операций над всей очередью, вроде `ToArray` и перебора.

На пустой очереди `TryDequeue` сразу возвращает `false` и ничего не ждёт. Поэтому consumer, который крутит `while (!queue.TryDequeue(out var order))`, жжёт ядро впустую, а со `Thread.Sleep` в цикле получает задержку. Ждать элемента умеет `BlockingCollection` поверх той же очереди.

### ConcurrentBag

`ConcurrentBag<T>` — коллекция без порядка, которая быстра, когда поток сам кладёт элементы и сам их забирает.

Bag держит у каждого потока свой список. `TryTake` сначала берёт из своего списка, а если он пуст, делает work stealing: забирает элемент из списка другого потока.

Поэтому bag хорош, когда поток сам кладёт и сам забирает, как в пуле объектов. Если же одни потоки только пишут, а другие только читают, каждое чтение идёт в чужой список, и bag медленнее остальных concurrent-коллекций. Для такой очереди задач берут `ConcurrentQueue`.

## BlockingCollection

`BlockingCollection<T>` добавляет к concurrent-коллекции ожидание: `Take` ждёт, пока появится элемент, а `Add` ждёт, пока освободится место.

```csharp
using var orders = new BlockingCollection<Order>(boundedCapacity: 100);
var consumer = Task.Factory.StartNew(() =>
{
    foreach (var order in orders.GetConsumingEnumerable()) // ждёт следующий заказ
        SaveToDb(order);
}, TaskCreationOptions.LongRunning);
foreach (var order in ReadOrders()) orders.Add(order);     // при 100 в очереди ждёт
orders.CompleteAdding();
consumer.Wait();
```

Внутри по умолчанию лежит `ConcurrentQueue`, а `BlockingCollection` считает элементы и усыпляет потоки, когда ждать нужно. Главное здесь — `boundedCapacity`. Producer читает файл быстрее, чем consumer пишет в базу, и без лимита очередь съела бы память. С лимитом producer просто ждёт на `Add`.

```mermaid
sequenceDiagram
    participant P as producer
    participant Q as orders, лимит 100
    participant C as consumer
    P->>Q: Add(заказ 100)
    Note over Q: 100 из 100
    P->>Q: Add(заказ 101)
    Note over P: ждёт
    C->>Q: Take()
    Q-->>C: заказ 1
    Note over Q: 99 из 100
    Q-->>P: заказ 101 принят
```

`CompleteAdding` говорит, что новых элементов не будет. После него `GetConsumingEnumerable` отдаёт остаток и завершает `foreach`. Без этого вызова consumer ждёт вечно, и `consumer.Wait()` не вернётся.

`BlockingCollection` блокирует поток: он спит внутри `Take` и ничего больше не делает. Для отдельного потока, как в примере с `LongRunning`, это нормально. А в ASP.NET Core или в async-коде такой `Take` держит поток Thread Pool. Несколько таких consumer-ов займут потоки пула, и новым запросам их не хватит. Там вместо `BlockingCollection` берут `Channel<T>`: он ждёт через `await` и не держит поток.

## Key Takeaways

- `ConcurrentDictionary` делит buckets на stripes со своим lock-ом: записи в разные stripes не мешают друг другу, чтение идёт без lock.
- `Count`, `ToArray`, resize и свойства, которые отдают копию, берут все lock-и сразу; в горячем пути это превращает словарь в один большой lock.
- Безопасен один вызов, а не последовательность: `dict[key]++` теряет обновления, нужен `AddOrUpdate` с чистым делегатом.
- Фабрика `GetOrAdd` вызывается вне lock и может выполниться несколько раз; одна загрузка — через `Lazy<T>`, а упавший `Lazy` удаляют из словаря.
- `Dictionary` под `lock` нужен, когда несколько записей или структур меняются вместе; загрузку под `lock` не делают.
- Ни один словарь сам не удаляет записи: для кэша с истечением есть `IMemoryCache`.
- `ConcurrentQueue` в обычном случае работает без lock-ов на `CompareExchange`, но на пустой очереди ничего не ждёт.
- `BlockingCollection` ждёт элемент и место, ограничивает память через `boundedCapacity`, но блокирует поток; в async-коде берут `Channel<T>`.

## Questions

> [!qard]- Как `ConcurrentDictionary` обеспечивает потокобезопасность?
> Buckets поделены на stripes, у каждого свой lock, и запись берёт только lock своего stripe. Чтение идёт вообще без lock, потому что узлы вставляются в цепочку уже готовыми.

> [!qard]- Может ли фабрика в `GetOrAdd` выполниться больше одного раза?
> Да. Она вызывается вне lock, и несколько потоков могут одновременно не найти ключ и запустить её. В словарь попадёт одно значение, остальные выбрасываются без `Dispose`.

> [!qard]- Как добиться, чтобы дорогая загрузка выполнилась один раз на ключ?
> Хранить в словаре `Lazy<T>`: в словарь попадает один экземпляр, а его `.Value` запускает загрузку в одном потоке. При ошибке запись удаляют, потому что `Lazy` запоминает исключение.

> [!qard]- Безопасен ли `dict[key]++` на `ConcurrentDictionary`?
> Нет. Это чтение и запись двумя вызовами: для существующего ключа параллельные инкременты теряются, а для нового чтение бросает `KeyNotFoundException`. Правильно — `AddOrUpdate(key, 1, (_, n) => n + 1)`.

> [!qard]- Когда `Dictionary` под `lock` лучше, чем `ConcurrentDictionary`?
> Когда нужно менять вместе несколько записей или словарь вместе с другой структурой: `ConcurrentDictionary` атомарен только на один ключ. Для кэша, который в основном читают, лучше `ConcurrentDictionary`.

> [!qard]- Почему `Count` у `ConcurrentDictionary` дорогой?
> Он берёт все lock-и словаря и на это время останавливает все записи. Для проверки на пустоту есть `IsEmpty`.

> [!qard]- Как `ConcurrentQueue` обходится без lock?
> `Enqueue` сдвигает tail, а `TryDequeue` сдвигает head через `Interlocked.CompareExchange`; кто проиграл, повторяет попытку. Lock нужен только при переходе в другой segment и для операций над всей очередью, вроде `ToArray`.

> [!qard]- Чем `BlockingCollection` плох в ASP.NET Core?
> `Take` и `Add` блокируют поток, и consumer-ы занимают потоки Thread Pool, которых потом не хватает новым запросам. В async-коде вместо него берут `Channel<T>`, который ждёт через `await`.

## References

- [Thread-Safe collections — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/)
- [When to Use a Thread-Safe Collection — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/when-to-use-a-thread-safe-collection)
- [ConcurrentDictionary\<TKey,TValue> Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2)
- [ConcurrentDictionary.GetOrAdd — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd)
- [ConcurrentDictionary.AddOrUpdate — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.addorupdate)
- [Lazy Initialization — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/performance/lazy-initialization)
- [BlockingCollection Overview — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/blockingcollection-overview)
- [Channels — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels)
- [dotnet/runtime: ConcurrentDictionary.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Concurrent/ConcurrentDictionary.cs)
- [dotnet/runtime: ConcurrentQueue.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Concurrent/ConcurrentQueue.cs)
- [dotnet/runtime: ConcurrentQueueSegment.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Concurrent/ConcurrentQueueSegment.cs)
- [dotnet/runtime: ConcurrentBag.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Collections.Concurrent/src/System/Collections/Concurrent/ConcurrentBag.cs)
