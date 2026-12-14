---
publish: true
title: Collections Internals
created: 2026-12-10
modified: 2026-12-14T10:47:26.917Z
published: 2026-12-14T10:47:26.917Z
tags:
  - collections
  - data-structures
  - performance
  - csharp
summary: "Как устроены List<T>, Dictionary и HashSet внутри: рост массива, resize hash table, free list, лишние поиски и почему общий Dictionary ломается под параллельной записью."
status: done
order: 22
prereqs:
  - "[[Arrays and Iterators]]"
  - "[[Equality and Hashing]]"
---

> [!summary]
> `List<T>` — массив, который удваивается при заполнении. `Dictionary` и `HashSet` — hash table на двух массивах: resize в простое число, освобождённые слоты уходят в free list.
> Отсюда цена каждой операции, неопределённый порядок перебора и поломки при записи из нескольких потоков.

## Choosing a Collection

Нужно находить заказ по номеру тысячи раз в секунду: `List<Order>`, `Dictionary<string, Order>` или `HashSet<string>`?

`List<T>` хранит элементы по порядку и отдаёт их по индексу. Поиск по значению — линейный проход по всему списку.

`Dictionary<TKey,TValue>` находит значение по ключу почти за O(1), потому что внутри hash table. Hash code ключа выбирает корзину, и поиск идёт только внутри неё. Как устроена корзина — в [[Equality and Hashing]].

`HashSet<T>` — та же hash table без значения: она отвечает только «есть / нет» и не хранит дубликаты. Для заказа по номеру ответ — `Dictionary<string, Order>`.

| Операция | `List<T>` | `Dictionary<TKey,TValue>` | `HashSet<T>` |
|---|---|---|---|
| По индексу | O(1) | — | — |
| По ключу / значению | `Contains` O(n) | ~O(1) | `Contains` O(1) |
| `Add` | O(1), O(n) при росте | ~O(1), O(n) при росте | O(1), O(n) при росте |
| Вставка / удаление в середине | `Insert` O(n), `RemoveAt` O(Count − index) | — | — |
| Порядок | сохраняет | не определён | не гарантирован |

## List<T> Growth

Почему `Add` у `List<T>` считают O(1), если иногда он копирует весь массив?

`List<T>` — это внутренний массив плюс `Count`. Пока `Count < Capacity`, `Add` пишет в свободную ячейку за O(1). Когда массив заполнен, список выделяет новый, копирует туда все элементы, и такой `Add` стоит O(n). Новая ёмкость — удвоенная длина старого массива, для пустого — 4. Подробности роста — в [[Arrays and Iterators]].

Поэтому `Add` — amortized O(1): копирование случается редко, и его цена, разложенная на все вызовы, постоянна. При удвоении миллион `Add` копируют в сумме меньше двух миллионов элементов.

Если размер известен заранее, копий можно избежать совсем:

```csharp
var orders = new List<Order>();       // Capacity == 0
// 1-й Add: массив на 4; 5-й Add: массив на 8 и копия 4 элементов
var page = new List<Order>(pageSize); // сразу нужный размер: ни одной копии
```

`Insert(0, order)` и `RemoveAt(0)` сдвигают весь хвост массива. По документации `Insert` — O(n), где n = `Count`. `RemoveAt` — O(Count − index), поэтому удаление последнего элемента — O(1). `Remove(item)` сначала ищет элемент линейно, потом сдвигает хвост.

`EnsureCapacity` (.NET 6+) растит массив заранее. `TrimExcess` отдаёт лишнее место, но ничего не делает, если список заполнен больше чем на 90 %. Массив от 85 000 байт попадает в LOH, который собирается только в gen 2 — см. [[Garbage Collection]].

## Enumerator Allocations

Сколько аллокаций стоит `foreach` по `List<T>`, который пришёл как `IEnumerable<T>`?

По конкретному типу `List<T>` `foreach` берёт struct `List<T>.Enumerator`, и enumerator в куче не создаётся. Через `IEnumerable<T>` непустой список отдаёт этот struct как `IEnumerator<T>`, а это boxing — объект в куче. Разбор `foreach` — в [[Arrays and Iterators]].

Пустой список за интерфейсом (.NET 8+) отдаёт закешированный пустой enumerator и не аллоцирует его:

```csharp
IEnumerable<Order> none = new List<Order>();
IEnumerable<Order> some = new List<Order> { order };
none.GetEnumerator(); // пустой: закешированный экземпляр, enumerator не аллоцируется
some.GetEnumerator(); // непустой: struct List<Order>.Enumerator упакован в кучу
```

Если профайлер показал эти аллокации в горячем пути, принимайте `List<T>` или `IReadOnlyList<T>` и идите циклом по индексу. В остальном коде разница не важна.

## Dictionary Resize and Remove

Что происходит внутри `Dictionary`, когда записи не помещаются, и куда девается место после `Remove`?

`Dictionary` держит два массива: `_buckets` с номером первой записи каждой корзины и `_entries` с самими записями, связанными в цепочки через `next`. Поиск по ним разобран в [[Equality and Hashing]].

Новая запись сначала занимает слот из free list. Если free list пуст и `_entries` заполнен, начинается resize. Шаги в текущей реализации:

1. Новый размер — простое число ≥ 2·`Count` из внутренней таблицы простых чисел.
2. Создаётся новый `_entries`, старые записи копируются через `Array.Copy`.
3. Создаётся новый `_buckets` того же размера.
4. Каждая запись попадает в новую корзину по сохранённому `hashCode`; обычный resize не вызывает `GetHashCode` заново.
5. Старые массивы словарю больше не нужны и становятся мусором для GC.

Поэтому `Add`, который вызвал resize, — O(n). Та же последовательность на схеме:

```mermaid
flowchart TD
    A["Add: free list пуст, _entries заполнен"] --> B["newSize = простое из таблицы ≥ 2·Count"]
    B --> C["new Entry[newSize] + Array.Copy записей"]
    C --> D["new int[newSize] для _buckets"]
    D --> E["каждая запись → корзина по сохранённому hashCode"]
    E --> F["старые массивы → мусор для GC"]
```

Корзину выбирает остаток от деления hash code на размер `_buckets`. Теория hash table — в [[Hash Tables]].

`Remove` массив не сдвигает. Запись отцепляется от цепочки, а её слот встаёт в начало free list. Следующая вставка займёт этот слот первой. Перебор идёт по `_entries` от индекса 0, поэтому новая запись окажется в середине, а не в конце. Документация обещает только одно: порядок не определён.

`Clear` обнуляет содержимое, но массивы оставляет прежнего размера. Вернуть память — `TrimExcess`, выделить заранее — `EnsureCapacity`, оба с .NET Core 2.1.

## HashSet<T>

Чем `HashSet<T>` отличается от `Dictionary<T, bool>`, и почему `List.Contains` в цикле — баг производительности?

`HashSet<T>` — та же hash table без значения. Те же `_buckets` и `_entries`, а запись — это `HashCode`, `Next` и `Value`. Resize и free list работают так же, как в `Dictionary`. Comparer передаётся в конструктор, как у `Dictionary` ([[Equality and Hashing]]). В отличие от `Dictionary<T, bool>`, в записи нет лишнего поля value, а операции над множествами встроены. Цена по сравнению с `List<T>` — память на `_buckets` и сохранённые hash codes, и нет индекса и порядка.

`Add` для дубликата возвращает `false` и не бросает исключение. Это проверка идемпотентности в один вызов: `if (!processedPaymentIds.Add(paymentId)) return;` отсекает повторный webhook того же платежа.

`UnionWith`, `IntersectWith` и `ExceptWith` меняют текущее множество на месте, а не возвращают новое.

`List.Contains` — линейный поиск, `HashSet.Contains` — O(1). В цикле по n заказам с m оплатами это O(n·m) против O(n + m):

```csharp
// ❌ BAD: на каждый из n заказов — проход по m оплатам, O(n·m)
List<string> paidList = paidIds.ToList();
var paidOrdersSlow = orders.Where(o => paidList.Contains(o.PaymentId)).ToList();

// ✅ GOOD: один проход, чтобы построить множество, и O(1) на проверку, O(n + m)
HashSet<string> paidSet = paidIds.ToHashSet();
var paidOrders = orders.Where(o => paidSet.Contains(o.PaymentId)).ToList();
```

## Lookup Patterns

Что не так с `if (dict.ContainsKey(k)) return dict[k];`?

Этот код ищет ключ дважды: два раза считает hash и дважды проходит цепочку корзины. `TryGetValue` возвращает значение за один поиск:

```csharp
// ❌ BAD: два поиска
if (ordersByNumber.ContainsKey(number))
    return ordersByNumber[number];

// ✅ GOOD: один поиск
if (ordersByNumber.TryGetValue(number, out var order))
    return order;
```

У записи три способа с разной семантикой. `Add` бросает `ArgumentException` на дубликате ключа, индексатор `dict[key] = value` молча перезаписывает. `TryAdd` не бросает и не перезаписывает, а возвращает `false`. Выбирайте способ под то, что должно случиться с дубликатом.

Для счётчика в горячем пути `CollectionsMarshal.GetValueRefOrAddDefault` (.NET 6+) возвращает `ref` на значение внутри записи и добавляет запись, если ключа нет. Пока `ref` используется, словарь менять нельзя:

```csharp
ref int count = ref CollectionsMarshal.GetValueRefOrAddDefault(countsBySku, sku, out _);
count++; // один поиск вместо TryGetValue + индексатор
```

## Thread Safety

Можно ли из нескольких потоков писать в общий `Dictionary`, если ключи разные?

Нет. Документация разрешает много читателей одновременно, только пока коллекцию никто не меняет. Для чтения и записи из нескольких потоков нужна своя синхронизация. То же сказано для `List<T>`.

Разные ключи не спасают. Каждая вставка меняет общие `_count`, free list и массивы, а resize заменяет массивы целиком. Две одновременные вставки могут повредить состояние словаря.

Симптом не гарантирован. Текущий исходный код считает шаги по цепочке: если их больше, чем записей, цепочка зациклилась. Тогда словарь бросает `InvalidOperationException` «Operations that change non-concurrent collections must have exclusive access. …» вместо вечного цикла. Это срабатывает только на зацикленной цепочке, не на каждой гонке. В задокументированном случае на .NET Framework потоки зависли в `Dictionary.FindEntry` с 100 % CPU.

Что выбрать:

- `lock` вокруг каждого обращения: просто, но потоки ждут друг друга.
- `ConcurrentDictionary` для общих записей — [[Concurrent Collections]].
- Данные собираются один раз и дальше только читаются — `FrozenDictionary` (.NET 8+) или immutable-коллекции ([[Immutable Collections]]).

## Pitfalls & Trade-offs

1. **`List<T>` as a queue.** Фоновая задача разбирает outbox через `RemoveAt(0)` в цикле. На 100 000 сообщений это около 5·10⁹ перемещений элементов, O(n²). `Queue<T>` — кольцевой массив с `Dequeue` за O(1).
   ```csharp
   while (outboxList.Count > 0) { Send(outboxList[0]); outboxList.RemoveAt(0); } // ❌ O(n²)
   while (outboxQueue.Count > 0) Send(outboxQueue.Dequeue());                   // ✅ O(n)
   ```
2. **Relying on `Dictionary` order.** API отдаёт `ordersByNumber.Values`, и в тестах порядок совпадает с порядком вставки. В проде заказ отменили (`Remove`), пришёл новый (`Add`), и он появился у клиента в середине списка. Сортируйте явно; для порядка вставки есть `OrderedDictionary<TKey,TValue>` (.NET 9+).
3. **`Add` vs indexer on import.** Импорт тарифов из CSV кладёт строки в словарь по коду. С `Add` одна повторная строка роняет весь batch; с индексатором импорт проходит, но первая строка молча теряется. `TryAdd` плюс запись в лог делает дубликат явным решением. Выбор такой: громкий отказ всего импорта или тихая потеря данных.
4. **Capacity is never given back.** Кэш однажды вырос до 2 млн записей, потом его почистили. Память процесса не упала: словарь держит большие массивы в LOH. Выигрыш заранее выделенной ёмкости — нет копий при росте; плата — память, занятая до `TrimExcess` или нового экземпляра.

## In Production

`TariffService` — singleton, который лениво кэширует тарифы в `static Dictionary`. Под нагрузкой параллельные запросы с новыми кодами пишут в словарь одновременно, и две вставки могут запустить resize в двух потоках. Симптом — редкий `InvalidOperationException` из словаря, если цепочка зациклилась; в остальных случаях состояние повреждается без ошибки. В задокументированном случае на .NET Framework такой код держал процесс на 100 % CPU.

```csharp
public sealed class TariffService
{
    // ❌ BAD: общий Dictionary, в который пишут параллельные запросы
    private static readonly Dictionary<string, Tariff> _cache = new();

    public Tariff Get(string code)
    {
        if (!_cache.TryGetValue(code, out var tariff))
        {
            tariff = LoadTariff(code);
            _cache[code] = tariff; // две вставки одновременно → повреждённое состояние
        }
        return tariff;
    }
}
```

Исправление — `ConcurrentDictionary.GetOrAdd`. Factory может выполниться несколько раз для одного кода, но в словарь попадёт одно значение:

```csharp
// ✅ GOOD
private static readonly ConcurrentDictionary<string, Tariff> _cache = new();

public Tariff Get(string code) => _cache.GetOrAdd(code, LoadTariff);
```

Если все тарифы известны при старте, проще собрать `FrozenDictionary` (.NET 8+) один раз и только читать его ([[Immutable Collections]]).

## Questions

> [!qard]- Как устроен `List<T>` и почему `Add` — amortized O(1)?
> Внутри массив и `Count`; запись в свободную ячейку стоит O(1).
> Полный массив заменяется вдвое большим с копией, это O(n), но за n вставок копируется меньше 2n элементов.
> Вставка в начало двигает все элементы, так что как очередь `List<T>` не годится. Известен размер — передайте capacity в конструктор.

> [!qard]- Что происходит, когда `Dictionary` растёт?
> Free list пуст и `_entries` полон — словарь берёт из таблицы простое число ≥ 2·Count и выделяет массивы такого размера.
> Записи копируются, корзины строятся заново по сохранённым hash codes без `GetHashCode`.
> Такой `Add` — O(n) плюс мусор для GC; `EnsureCapacity` или capacity в конструкторе убирают resize.

> [!qard]- Гарантирует ли `Dictionary` порядок перебора?
> Нет, документация называет его неопределённым.
> Сейчас перебор идёт по индексам `_entries`, а дыру после `Remove` занимает следующий `Add` — «порядок вставки» ломается.
> Нужен порядок — сортировка, отдельный `List` или `OrderedDictionary<TKey,TValue>` (.NET 9+).

> [!qard]- Чем `HashSet<T>` лучше `List<T>.Contains`, и что делает `Add` с дубликатом?
> Множество проверяет наличие за O(1), список перебирает все элементы.
> На дубликате `Add` отвечает `false` без исключения, так что «проверить и добавить» — один вызов.
> Цена — память на корзины и hash codes, нет индекса и порядка.

> [!qard]- Почему `TryGetValue` лучше `ContainsKey` + индексатор?
> Пара вызовов делает поиск по hash table два раза, `TryGetValue` — один.
> С записью то же внимание к семантике: `Add` бросает, индексатор перезаписывает, `TryAdd` отвечает `false`.
> Для счётчиков — `CollectionsMarshal.GetValueRefOrAddDefault`, пока держите `ref`, словарь не меняйте.

> [!qard]- Потокобезопасны ли `List` и `Dictionary`, и что выбрать для общего кэша?
> Только на чтение: параллельные читатели безопасны, пока никто не пишет.
> Запись рядом с другой записью или чтением портит общие счётчики, free list и массивы при resize.
> Кэш с записью — `ConcurrentDictionary`, данные известны при старте — `FrozenDictionary`, самый простой вариант — `lock` ценой ожидания.

## Related

- [[Programming/CSharp/index|C#]]
- [[Arrays and Iterators]]
- [[Equality and Hashing]]
- [[Concurrent Collections]]
- [[Immutable Collections]]
- [[Hash Tables]]
- [[Garbage Collection]]

## References

- [Dictionary\<TKey,TValue> Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2)
- [List<T> Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1)
- [HashSet<T>.Add — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.hashset-1.add)
- [CollectionsMarshal.GetValueRefOrAddDefault — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.collectionsmarshal.getvaluereforadddefault)
- [ConcurrentDictionary.GetOrAdd — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd)
- [Large object heap — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/large-object-heap)
- [dotnet/runtime: List.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/List.cs)
- [dotnet/runtime: Dictionary.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/Dictionary.cs)
- [dotnet/runtime: HashSet.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/HashSet.cs)
- [dotnet/runtime: HashHelpers.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/Common/src/System/Collections/HashHelpers.cs)
- [dotnet/runtime PR #82499: singleton enumerators for empty collections](https://github.com/dotnet/runtime/pull/82499)
- [ASP.NET application 100% CPU caused by Dictionary — Microsoft support blog archive](https://learn.microsoft.com/en-us/archive/blogs/asiatech/asp-net-application-100-cpu-caused-by-system-collections-generic-dictionary)
