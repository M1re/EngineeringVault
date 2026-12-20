---
publish: true
title: Concurrent Collections
created: 2026-12-10
modified: 2026-12-20T17:07:52.709Z
published: 2026-12-20T17:07:52.709Z
tags:
  - concurrency
  - collections
  - thread-safety
summary: "Как несколько потоков делят одну коллекцию: ConcurrentDictionary, ConcurrentQueue и BlockingCollection. Атомарен каждый отдельный вызов, но не связка вызовов."
format: focused
status: done
order: 14
---

> [!summary]
> Concurrent-коллекции из `System.Collections.Concurrent` позволяют многим потокам читать и менять одну коллекцию без внешнего `lock`. Атомарен каждый отдельный вызов, а связка из двух вызовов — нет, поэтому составную операцию укладывают в один метод вроде `AddOrUpdate` или `GetOrAdd`.

## Plain Dictionary Across Threads

Обычный `Dictionary` спокойно выдерживает чтение из многих потоков, но не выдерживает запись хотя бы из одного. Типичный случай — общий словарь в singleton-сервисе, который меняют параллельные запросы:

```csharp
private static readonly Dictionary<Guid, Session> _sessions = new();

public void OnLogin(Session s) => _sessions[s.Id] = s;   // поток одного запроса
public void OnLogout(Guid id) => _sessions.Remove(id);   // поток другого запроса
```

Разные ключи не спасают. Каждая вставка и удаление меняют общие части словаря: счётчик записей, список свободных слотов, а при росте ещё и заменяют внутренние массивы целиком. Две записи одновременно могут оставить словарь в сломанном состоянии.

Симптомы зависят от того, что именно сломалось:

- **Исключение.** Современный .NET замечает, что записи внутри словаря ссылаются друг на друга по кругу, и бросает `InvalidOperationException` с текстом «Operations that change non-concurrent collections must have exclusive access».
- **Тихая потеря.** Часть порчи runtime не ловит: сессия просто пропадает, и пользователя выкидывает на логин.
- **Ошибка перебора.** Если один поток делает `foreach`, а другой добавляет запись, перебор обычно падает с «Collection was modified».

Лечат двумя способами: оборачивают каждое обращение в `lock` или берут коллекцию, которая сама рассчитана на много потоков, — `ConcurrentDictionary`.

## Striped Locking

`ConcurrentDictionary` не закрывает весь словарь одним `lock`, иначе запросы стояли бы в очереди друг за другом. Вместо этого он делит записи на группы, и у каждой группы свой lock.

Внутри словаря лежит массив, пусть на 8 ячеек. Ключ `"EU"` по своему hash code попадает в ячейку 5, а ключ `"US"` — в ячейку 2. Такая ячейка называется bucket. Рядом лежит второй массив, пусть на 4 lock-а, и номер lock-а — это номер bucket по модулю 4. Поэтому lock 1 охраняет buckets 1 и 5, а lock 2 — buckets 2 и 6.

```mermaid
flowchart LR
    B0["bucket 0"] --> L0["lock 0"]
    B4["bucket 4"] --> L0
    B1["bucket 1"] --> L1["lock 1"]
    B5["bucket 5"] --> L1
    B2["bucket 2"] --> L2["lock 2"]
    B6["bucket 6"] --> L2
    B3["bucket 3"] --> L3["lock 3"]
    B7["bucket 7"] --> L3
    T1["поток 1: ключ EU"] --> B5
    T2["поток 2: ключ US"] --> B2
```

Поток, который пишет ключ `"EU"`, берёт только lock 1. Поток с ключом `"US"` в это же время пишет под lock 2 и не ждёт первого.

Такую схему называют striped locking — словарь поделён на полосы, и у каждой полосы свой lock. Чтение не берёт lock совсем: `TryGetValue` и `ContainsKey` просто идут по записям своего bucket, поэтому кэш, который в основном читают, почти не платит за потокобезопасность.

Выигрыш пропадает, когда операции нужен весь словарь сразу. `Count`, `ToArray` и рост внутреннего массива, когда записям становится тесно, берут все lock-и по очереди, и на это время останавливается любая запись.

### Count and Enumeration

`Count` выглядит как дешёвое свойство, но каждый вызов захватывает все lock-и словаря. Если писать его в метрику на каждый запрос, запросы начнут ждать друг друга на этом `Count`. Для проверки на пустоту есть `IsEmpty`: он сначала без lock-ов смотрит внутренние счётчики записей и, если хоть один не ноль, сразу отвечает `false`.

С перебором наоборот. `foreach` по `ConcurrentDictionary` не берёт lock-и и не бросает исключение, если другой поток в это время пишет. Он идёт по buckets по порядку. Пусть отчёт перебирает словарь заказов и уже прошёл bucket 3. В это время другой поток добавил заказ 17 в bucket 6 и заказ 18 в bucket 1. Заказ 17 перебор ещё встретит, а заказ 18 уже нет, хотя оба добавлены в одно время.

Поэтому перебор — не snapshot: что попадёт в отчёт, зависит от того, где был `foreach` в момент записи. Нужно состояние на один момент — вызывают `ToArray()`, и он платит за это всеми lock-ами.

## Atomic Operations

Каждый метод `ConcurrentDictionary` сам по себе безопасен, но связка из двух вызовов — уже нет. Между вызовами другой поток успевает изменить словарь.

Пусть счётчик запросов к `/orders` равен 10, и два потока одновременно выполняют `hits["/orders"]++`. Эта строка — два вызова: чтение через индексатор и запись через индексатор. Оба потока прочитали 10, оба записали 11, и один запрос пропал из статистики без всякой ошибки. Для ключа, которого ещё нет, такая строка вообще бросит `KeyNotFoundException` на чтении.

Поэтому составную операцию укладывают в один метод:

| Задача | ❌ Два вызова | ✅ Один вызов |
|---|---|---|
| Добавить, если ключа нет | `if (!d.ContainsKey(k)) d[k] = v;` | `d.TryAdd(k, v)` |
| Увеличить счётчик | `d[k]++` | `d.AddOrUpdate(k, 1, (_, n) => n + 1)` |
| Заменить, если не изменилось | `if (d[k] == old) d[k] = next;` | `d.TryUpdate(k, next, old)` |
| Забрать и удалить | `var v = d[k]; d.TryRemove(k, out _);` | `d.TryRemove(k, out var v)` |

Методы без делегата выполняются целиком под одним lock-ом. Это `TryAdd`, `TryUpdate` и `TryRemove`.

`AddOrUpdate` устроен иначе, потому что делегат обновления он вызывает вне lock-а. Он читает счётчик `/orders`, видит 10 и вызывает делегат, который считает 11. Пока делегат работал, другой поток уже записал 11. Тогда `AddOrUpdate` своё 11 не пишет, а читает новое значение и вызывает делегат ещё раз, теперь с 11. Так делегат может выполниться несколько раз, поэтому побочных эффектов в нём быть не должно: никаких логов, отправки сообщений или записи в базу.

Если операция трогает два ключа сразу, например переносит резерв товара со склада A на склад B, ни один метод словаря её не покроет. Здесь нужен обычный `Dictionary` под одним `lock`: обе записи меняются вместе, и никто не увидит промежуточное состояние.

## GetOrAdd with a Factory

`GetOrAdd` гарантирует одно значение на ключ, но не одно выполнение фабрики. Фабрика запускается вне lock, поэтому её могут вызвать несколько потоков сразу.

Два запроса одновременно просят тариф `"EU"`, которого ещё нет в кэше. Оба не находят ключ, оба вызывают `LoadTariff("EU")` и идут в базу. Первый кладёт свой результат в словарь, второй видит, что ключ уже занят, выбрасывает свой объект и возвращает значение первого.

```mermaid
sequenceDiagram
    participant A as Запрос A
    participant D as ConcurrentDictionary
    participant B as Запрос B
    A->>D: ключа EU нет
    B->>D: ключа EU нет
    Note over A,B: оба вызывают LoadTariff
    A->>D: положил tariffA
    B->>D: ключ уже занят
    D-->>B: вернул tariffA
```

Для дешёвой фабрики это не важно. Но если фабрика ходит в базу или во внешний API, под нагрузкой на холодном кэше один и тот же запрос уходит туда несколько раз сразу.

Когда нужно ровно одно выполнение, в словарь кладут не значение, а `Lazy<T>`. Лишний объект `Lazy` создать дёшево, а загрузку выполнит только тот `Lazy`, который победил и лёг в словарь:

```csharp
private readonly ConcurrentDictionary<string, Lazy<Tariff>> _tariffs = new();

public Tariff Get(string code) =>
    _tariffs.GetOrAdd(code, c => new Lazy<Tariff>(() => LoadTariff(c))).Value;
```

`Lazy<T>` по умолчанию пускает в загрузку один поток, остальные ждут его результат. У этого есть цена: исключение он тоже запоминает. Если `LoadTariff` один раз упал, ключ будет отдавать эту ошибку, пока запись не удалят из словаря.

## ConcurrentQueue

`ConcurrentQueue<T>` — FIFO-очередь, в которую одни потоки кладут работу, а другие её забирают. Тот, кто кладёт, называется producer, а тот, кто забирает, — consumer.

Внутри она устроена как цепочка массивов. Пока поток работает внутри одного массива, он занимает ячейку атомарным сдвигом индекса, без lock, поэтому `Enqueue` и `TryDequeue` остаются дешёвыми даже при многих потоках.

Главная особенность для практики: `TryDequeue` не ждёт. Если очередь пуста, он сразу возвращает `false`. Consumer на голой `ConcurrentQueue` вынужден крутиться в цикле и либо жечь CPU на пустой очереди, либо спать через `Thread.Sleep` и опаздывать с обработкой. Ждать за consumer умеет следующая коллекция.

## BlockingCollection

`BlockingCollection<T>` добавляет к очереди ожидание: consumer спит, пока работы нет, и просыпается, как только она появилась. Внутри по умолчанию лежит `ConcurrentQueue`.

Пусть producer читает файл с заказами, а два consumer-а отправляют их во внешнюю систему. Файл читается быстрее, чем уходят заказы, поэтому без ограничения весь файл осел бы в памяти. Коллекцию создают с bounded capacity — максимумом элементов, после которого `Add` ждёт, пока consumer-ы не освободят место:

```mermaid
flowchart LR
    P["producer: читает файл"] -->|"Add ждёт при 100"| Q["очередь, capacity 100"]
    Q -->|"ждёт, пока пусто"| C1["consumer 1"]
    Q -->|"ждёт, пока пусто"| C2["consumer 2"]
```

```csharp
var orders = new BlockingCollection<Order>(boundedCapacity: 100);

// consumer, на своём потоке:
foreach (var order in orders.GetConsumingEnumerable()) // ждёт, пока очередь пуста
    Send(order);

// producer:
foreach (var order in ReadOrders(path)) orders.Add(order); // ждёт, если в очереди уже 100
orders.CompleteAdding(); // consumer-ы доберут остаток и выйдут из foreach
```

`CompleteAdding` говорит, что работы больше не будет. После него `Add` бросает исключение, а `GetConsumingEnumerable` заканчивается, как только очередь опустеет. Если его забыть, consumer-ы навсегда зависнут в ожидании.

Цена ожидания — заблокированный поток: каждый consumer держит свой поток, даже когда спит. Поэтому `BlockingCollection` подходит для выделенных потоков, а в async-коде ту же схему строят на Channels, где ожидание идёт через `await`.

## ConcurrentBag

`ConcurrentBag<T>` — набор без порядка, который быстр, только когда поток забирает то, что сам положил.

У каждого потока в bag свой локальный список. Поток 1 положил A и B, они легли в его список, и он забирает их обратно почти без синхронизации. Список потока 2 пуст, поэтому его `TryTake` идёт в список потока 1 и забирает элемент оттуда, а это уже дороже.

Отсюда частая ошибка: брать `ConcurrentBag` как общую очередь, где одни потоки только кладут, а другие только забирают. Тогда каждый `TryTake` лезет в чужой список, и такая схема медленнее обычной `ConcurrentQueue`. Bag подходит для пула переиспользуемых объектов, где поток возвращает объект туда же, откуда взял.

## Key Takeaways

- Обычный `Dictionary` выдерживает параллельное чтение, но запись из нескольких потоков ломает его состояние; лечат `lock` или `ConcurrentDictionary`.
- `ConcurrentDictionary` читает без lock, а запись берёт только lock своей полосы buckets.
- `Count`, `ToArray` и рост словаря берут все lock-и; для проверки на пустоту есть `IsEmpty`.
- Перебор `ConcurrentDictionary` не бросает исключение, но это не snapshot.
- Атомарен один вызов, а не связка: `dict[key]++` и проверка `ContainsKey` перед записью теряют данные.
- `GetOrAdd` и `AddOrUpdate` могут выполнить делегат несколько раз; ровно одно выполнение даёт `Lazy<T>` в значении.
- `ConcurrentQueue` не ждёт работы; ожидание и bounded capacity даёт `BlockingCollection`, но ценой заблокированного потока.
- `ConcurrentBag` быстр, только когда поток забирает то, что сам положил.

## Questions

> [!qard]- Можно ли писать в общий `Dictionary` из нескольких потоков, если ключи разные?
> Нет. Вставки меняют общие счётчики и массивы, а при росте словаря массивы заменяются целиком. Итог — `InvalidOperationException` или тихо потерянные записи.

> [!qard]- Как `ConcurrentDictionary` обеспечивает потокобезопасность без одного общего `lock`?
> Buckets поделены между несколькими lock-ами, и запись берёт только lock своего bucket. Чтение идёт вообще без lock.

> [!qard]- Безопасен ли `dict[key]++` на `ConcurrentDictionary`?
> Нет. Это чтение и запись двумя вызовами, и параллельные инкременты теряются. Правильно — `AddOrUpdate(key, 1, (_, n) => n + 1)`.

> [!qard]- Вызывает ли `GetOrAdd` фабрику один раз на ключ?
> Нет. Фабрика работает вне lock, и несколько потоков могут вызвать её одновременно, хотя в словарь попадёт одно значение. Одно выполнение даёт `Lazy<T>` в значении.

> [!qard]- Почему `Count` у `ConcurrentDictionary` дорогой?
> Он захватывает все lock-и словаря, и на это время любая запись ждёт. Для проверки на пустоту лучше `IsEmpty`.

> [!qard]- Когда `Dictionary` под `lock` лучше `ConcurrentDictionary`?
> Когда операция меняет несколько ключей сразу и никто не должен увидеть промежуточное состояние. Ни один метод `ConcurrentDictionary` такую операцию не покрывает.

> [!qard]- Чем `BlockingCollection` отличается от `ConcurrentQueue`?
> `TryDequeue` у очереди сразу возвращает `false` на пустой очереди. `BlockingCollection` умеет ждать работу и ограничивать размер, но держит заблокированный поток.

> [!qard]- Когда подходит `ConcurrentBag`?
> Когда один и тот же поток и кладёт, и забирает элементы, например в пуле объектов. Как общая очередь между потоками он медленнее `ConcurrentQueue`.

## References

- [Thread-safe collections — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/)
- [How to add and remove items from a ConcurrentDictionary — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/how-to-add-and-remove-items)
- [ConcurrentDictionary\<TKey,TValue> Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2)
- [ConcurrentDictionary.GetOrAdd — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd)
- [BlockingCollection overview — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/blockingcollection-overview)
- [When to use a thread-safe collection — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/collections/thread-safe/when-to-use-a-thread-safe-collection)
- [System.Threading.Channels — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels)
- [Lazy initialization — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/framework/performance/lazy-initialization)
- [dotnet/runtime: ConcurrentDictionary.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Concurrent/ConcurrentDictionary.cs)
- [dotnet/runtime: ConcurrentQueue.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Concurrent/ConcurrentQueue.cs)
