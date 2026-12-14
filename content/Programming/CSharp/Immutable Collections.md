---
publish: true
title: Immutable Collections
created: 2026-12-10
modified: 2026-12-14T10:46:09.369Z
published: 2026-12-14T10:46:09.369Z
tags:
  - csharp
  - immutability
  - collections
  - thread-safety
summary: Read-only view против immutable-коллекции, persistent-деревья ImmutableList, ImmutableArray для build-once данных, FrozenDictionary для горячего чтения и snapshot swap для справочника, который перечитывается на лету.
status: done
order: 23
prereqs:
  - "[[Collections Internals]]"
  - "[[Records]]"
---

> [!summary]
> `IReadOnlyList<T>` только прячет методы изменения, а immutable-коллекцию не меняет никто: «изменение» возвращает новую версию, старая остаётся целой.
> В .NET три семейства: `ImmutableList`/`ImmutableDictionary` (дёшево создать новую версию), `ImmutableArray` (скорость массива, дорогой `Add`) и `FrozenDictionary`/`FrozenSet` (дорого создать, быстро читать).
> Это основа чтения без `lock`: поток держит свой snapshot, а писатель подменяет ссылку целиком.

## Read-only vs Immutable

`Order` отдаёт строки заказа как `IReadOnlyList<OrderLine>`. Может ли вызывающий код их изменить? Может.

Immutable-коллекция — коллекция, содержимое которой после создания не меняется ни через какую ссылку. Read-only — запрет менять только через одну конкретную ссылку. Между ними три уровня защиты, от слабого к сильному:

1. `IReadOnlyList<T>` — интерфейс-«вид». Он делает read-only только число и порядок элементов. Под ним живой `List<T>`.
2. `ReadOnlyCollection<T>` из `list.AsReadOnly()` — обёртка за O(1), без копии. Методов изменения у неё нет, но владелец меняет исходный список, и обёртка показывает эти изменения.
3. `ImmutableList<T>` и другие типы из `System.Collections.Immutable` — не меняет никто. «Изменяющие» методы возвращают новый объект, исходный остаётся прежним. Библиотека встроена в .NET, для .NET Framework есть NuGet-пакет.

Read-only — витрина за стеклом: покупатель товар не трогает, но продавец его переставляет. Immutable — фотография витрины.

| Тип | Методы изменения | Видит изменения владельца |
|---|---|---|
| `IReadOnlyList<T>` над `List<T>` | спрятаны интерфейсом, доступны после каста | да, это тот же объект |
| `ReadOnlyCollection<T>` | нет | да |
| `ImmutableList<T>` | возвращают новую коллекцию | владельца нет: изменить не может никто |

Интерфейс — не защита: каст ссылки обратно к `List<T>` проходит, и заказ меняется снаружи.

```csharp
public sealed record OrderLine(string Sku, int Quantity, decimal Price);

// ❌ BAD: под IReadOnlyList живой List
public sealed class Order
{
    private readonly List<OrderLine> _lines = new();
    public IReadOnlyList<OrderLine> Lines => _lines;
}

((List<OrderLine>)order.Lines).Add(fakeLine); // ❌ сработало: строка добавлена в чужой заказ
```

В GOOD-версии список не может изменить никто, а `AddLine` подменяет его новой версией.

```csharp
// ✅ GOOD: старый список остаётся прежним, поле указывает на новую версию
public sealed class Order
{
    public ImmutableList<OrderLine> Lines { get; private set; } = ImmutableList<OrderLine>.Empty;

    public void AddLine(OrderLine line) => Lines = Lines.Add(line);
}
```

Immutability здесь поверхностная. Если `OrderLine` — изменяемый класс, его свойства меняются и внутри immutable-списка; неизменяемые элементы — тема [[Records]]. Поле `readonly` тоже не делает содержимое неизменяемым: оно запрещает только подменить ссылку ([[Const vs Readonly]]).

## Persistent Collections

Если `ImmutableList.Add` возвращает новый список, он копирует все 10 000 элементов? Нет.

`ImmutableList<T>` — не массив, а сбалансированное дерево (AVL). `Add` создаёт новые узлы только на пути от корня до места вставки, поэтому стоит O(log n). Остальные узлы старая и новая версии делят. Это structural sharing, а сама структура называется persistent data structure: каждая версия остаётся целой и доступной.

Старая версия после `Add` не меняется:

```csharp
var book = new OrderLine("BOOK-42", 1, 12.50m);
var pen = new OrderLine("PEN-7", 3, 1.20m);
var lamp = new OrderLine("LAMP-3", 1, 30.00m);

var v1 = ImmutableList.Create(book, pen);
var v2 = v1.Add(lamp);
// v1.Count == 2: старая версия не изменилась
// v2.Count == 3: новый корень, часть узлов общая с v1
```

После `Add(D)` новые только узлы на пути к месту вставки (`B'`, `C'`), поддерево `A` общее:

```mermaid
graph TD
    V1["v1: root B"] --> A["A"]
    V1 --> C["C"]
    V2["v2: root B'"] --> A
    V2 --> C2["C'"]
    C2 --> D["D (новый)"]
```

Цена дерева — чтение. Индексатор `ImmutableList<T>` стоит O(log n) против O(1) у `List<T>`, поэтому цикл `for` по индексу медленный. Lookup в immutable-словаре тоже O(log n), а не O(1), как у `Dictionary`. Каждое изменение аллоцирует новые узлы.

Выигрыш — snapshot. Поток со ссылкой на старую версию читает её без `lock`: никто её не изменит. Поэтому документация называет `ImmutableList<T>` thread safe.

Серию изменений делают через builder. `ToBuilder()` за O(1) даёт изменяемый список с тем же содержимым, и этот builder не потокобезопасен. Пустой builder создаёт `ImmutableList.CreateBuilder<T>()`. В конце `ToImmutable()` возвращает обычный immutable-список.

## ImmutableArray

Когда брать `ImmutableArray<T>`, а не `ImmutableList<T>`?

`ImmutableArray<T>` — `readonly struct` с одним полем: обычным `T[]`. Индексатор читает прямо из массива, это O(1). Обратная сторона — `Add`: он копирует весь массив, это O(n).

Отсюда правило: собрать один раз, потом только читать. Документация советует `ImmutableArray`, когда изменения редки или элементов меньше 16, и когда обход стоит на горячем пути. `ImmutableList` — когда изменения частые. В магазине это правила скидок: собрали при загрузке, читаем на каждом заказе.

| | `ImmutableArray<T>` | `ImmutableList<T>` |
|---|---|---|
| Индексатор | O(1) | O(log n) |
| `Add` | O(n), копия массива | O(log n), новый путь узлов |
| Память | один массив | дерево узлов |
| Когда | build once, мало изменений | частые изменения |

Собрать без лишней копии помогает builder с заранее известной ёмкостью. `MoveToImmutable()` отдаёт его внутренний массив без копирования, но только при `Count == Capacity`, иначе бросает `InvalidOperationException`. `DrainToImmutable()` (.NET 8+) в этом случае просто копирует. Для констант хватит collection expression `[...]` из C# 12.

Builder под точное число правил отдаёт массив без копии:

```csharp
public sealed record DiscountRule(string Code, decimal Percent);

var builder = ImmutableArray.CreateBuilder<DiscountRule>(dtos.Count);
foreach (var dto in dtos)
    builder.Add(new DiscountRule(dto.Code, dto.Percent));

ImmutableArray<DiscountRule> rules = builder.MoveToImmutable(); // без копирования: Count == Capacity
```

Так как это struct, у неё есть `default`: внутренний массив равен `null`, а `IsDefault` возвращает `true`. Чем это опасно — Pitfall 1.

## Frozen Collections

Справочник налоговых ставок загружается при старте и читается на каждом запросе. `Dictionary`, `ImmutableDictionary` или `FrozenDictionary`?

`FrozenDictionary<TKey,TValue>` и `FrozenSet<T>` появились в .NET 8, в namespace `System.Collections.Frozen`. Словарь создают через `ToFrozenDictionary()` с необязательным comparer.

При создании `ToFrozenDictionary` анализирует ключи и выбирает специализированную реализацию поиска. Для очень малого числа ключей это линейный поиск. Для строк он считает минимальную и максимальную длину и ищет уникальные подстроки, чтобы хешировать меньше символов. Поэтому создание дороже, а lookup быстрее.

Изменить frozen-словарь нельзя вообще: в отличие от `ImmutableDictionary`, нет даже метода «вернуть новую версию». `Add` через интерфейс `IDictionary` бросает `NotSupportedException`. Обновить — значит построить новый словарь.

Правило: строить один раз (при старте, в singleton или в `static readonly` поле) и читать на каждом запросе. `ImmutableDictionary` дёшево «изменить», но читать его O(log n). Frozen дорого создать, зато быстро читать.

`TaxRateProvider` живёт как singleton, поэтому анализ ключей оплачивается один раз:

```csharp
public sealed class TaxRateProvider
{
    private readonly FrozenDictionary<string, decimal> _rates;

    public TaxRateProvider(IReadOnlyDictionary<string, decimal> rates)
    {
        // создаётся один раз в singleton: дорогой анализ ключей — при старте
        _rates = rates.ToFrozenDictionary(StringComparer.OrdinalIgnoreCase);
    }

    public decimal GetRate(string country) => _rates[country];
}
```

## Snapshot Swap

Ставки перечитываются раз в минуту, а читают их 100 потоков. `lock`, `ConcurrentDictionary` или immutable?

Для редких массовых обновлений подходит snapshot swap. Фоновый сервис строит новый `FrozenDictionary` в стороне, затем одной записью подменяет ссылку в поле. Запись ссылки в C# атомарна, поэтому читатель видит либо старый словарь целиком, либо новый. `Volatile.Write` и `Volatile.Read` ставят барьеры, чтобы читатель не увидел словарь недостроенным; подробнее — [[Memory Model and volatile]].

Читатель берёт ссылку один раз и работает с этим snapshot до конца запроса. На пути чтения нет ни одного `lock`.

Поле больше не `readonly`: `Reload` его подменяет.

```csharp
public sealed class TaxRateProvider
{
    private FrozenDictionary<string, decimal> _rates;

    public TaxRateProvider(IReadOnlyDictionary<string, decimal> initial) =>
        _rates = initial.ToFrozenDictionary(StringComparer.OrdinalIgnoreCase);

    // Писатель: фоновый сервис раз в минуту
    public void Reload(IReadOnlyDictionary<string, decimal> loaded)
    {
        var fresh = loaded.ToFrozenDictionary(StringComparer.OrdinalIgnoreCase); // строим в стороне
        Volatile.Write(ref _rates, fresh); // читатели видят либо старый, либо новый словарь целиком
    }

    // Читатель: один snapshot на запрос
    public decimal GetRate(string country)
    {
        var rates = Volatile.Read(ref _rates);
        return rates[country];
    }
}
```

Паттерн рассчитан на одного писателя: два параллельных `Reload` не ломают словарь, но более старая загрузка может затереть свежую. Хуже, если писатель не строит словарь заново, а дописывает в текущий: `_x = _x.Add(...)` — это read-modify-write, он не атомарен (Pitfall 3). Частые точечные записи по ключу из многих потоков — задача `ConcurrentDictionary`, см. [[Concurrent Collections]].

| Задача | Что взять |
|---|---|
| Один владелец, отдать наружу без изменений | `List<T>` за `IReadOnlyList<T>` или `AsReadOnly()` |
| Собрать один раз, быстро обходить | `ImmutableArray<T>` |
| Частые новые версии, snapshots | `ImmutableList<T>` / `ImmutableDictionary<TKey,TValue>` |
| Статичный справочник, горячее чтение | `FrozenDictionary<TKey,TValue>` / `FrozenSet<T>` |
| Частые параллельные точечные записи | `ConcurrentDictionary<TKey,TValue>` |

## Pitfalls & Trade-offs

1. **`default(ImmutableArray<T>)`.** Неинициализированное поле-struct не пустое: внутри `null`. `Length`, индексатор и `foreach` бросают `NullReferenceException`, а LINQ через `IEnumerable<T>` — `InvalidOperationException`.
   ```csharp
   private ImmutableArray<DiscountRule> _rules;      // ❌ default: массив null
   public int RuleCount => _rules.Length;           // NullReferenceException

   private ImmutableArray<DiscountRule> _safeRules = ImmutableArray<DiscountRule>.Empty; // ✅
   ```
   Fix: инициализировать `ImmutableArray<T>.Empty`, в публичных API проверять `IsDefaultOrEmpty`.

2. **`Add` в цикле.** Импорт 50 000 правил скидок тормозит и грузит GC. У `ImmutableArray` каждый `Add` копирует массив, в сумме O(n²). У `ImmutableList` каждый `Add` аллоцирует новый путь узлов.
   ```csharp
   var rules = ImmutableArray<DiscountRule>.Empty;
   foreach (var dto in dtos)
       rules = rules.Add(new DiscountRule(dto.Code, dto.Percent)); // ❌ копия на каждой итерации
   ```
   Fix: builder, а в конце одна сборка.

3. **Lost update.** Неизменяемость коллекции не делает атомарным обновление поля. Два потока читают одну версию `_blockedCustomers`, второй затирает `Add` первого.
   ```csharp
   _blockedCustomers = _blockedCustomers.Add(customerId); // ❌ read-modify-write

   ImmutableInterlocked.Update(ref _blockedCustomers, set => set.Add(customerId)); // ✅
   ```
   `ImmutableInterlocked.Update` работает через optimistic locking: повторяет лямбду, пока не выиграет гонку, поэтому лямбда должна быть без side effects. Другой вариант — `lock` только у писателей.

4. **`ToFrozenDictionary()` на горячем пути.** Построение анализирует все ключи и стоит дороже, чем горстка lookup, которую оно ускоряет.
   ```csharp
   // ❌ новый frozen-словарь на каждый запрос ради одного lookup
   public decimal GetRate(IReadOnlyDictionary<string, decimal> rates, string country) =>
       rates.ToFrozenDictionary()[country];
   ```
   Fix: строить один раз и хранить в singleton.

5. **Immutable против `List`/`Dictionary`.** Выигрываешь snapshot, который любой поток читает без `lock`. Платишь чтением за O(log n), аллокацией на каждое изменение и работой для GC.

## In Production

Интернет-магазин: singleton `TaxRateProvider`, `BackgroundService` раз в минуту перечитывает ставки из базы. Первая версия обновляла общий `Dictionary` на месте, пока запросы из него читали.

```csharp
// ❌ BAD: один Dictionary чистят и заполняют, пока его читают запросы
public sealed class TaxRateProvider
{
    private readonly Dictionary<string, decimal> _rates = new(StringComparer.OrdinalIgnoreCase);

    public void Reload(IReadOnlyDictionary<string, decimal> loaded)
    {
        _rates.Clear();                     // окно: таблица пуста
        foreach (var (country, rate) in loaded)
            _rates[country] = rate;         // окно: таблица заполнена наполовину
    }

    public decimal GetRate(string country) => _rates[country]; // страны ещё нет → KeyNotFoundException
}
```

Симптом: раз в минуту часть заказов падает с `KeyNotFoundException`, потому что страна на миг пропала из таблицы. Глубже проблема в контракте: `Dictionary` поддерживает параллельных читателей, только пока его никто не меняет; чтение вместе с записью требует собственной синхронизации.

Fix: новая таблица строится в стороне, поле подменяется одной записью, как в `Reload` из Snapshot Swap.

```csharp
// ✅ FIX: читатель держит целый snapshot, недостроенной таблицы он не видит
private FrozenDictionary<string, decimal> _rates;

public void Reload(IReadOnlyDictionary<string, decimal> loaded) =>
    Volatile.Write(ref _rates, loaded.ToFrozenDictionary(StringComparer.OrdinalIgnoreCase));
```

Итог: на пути чтения нет `lock`, а запрос никогда не видит полупустую таблицу.

## Questions

> [!qard]- Чем `IReadOnlyList<T>`, `ReadOnlyCollection<T>` и `ImmutableList<T>` отличаются?
> Это три уровня защиты. `IReadOnlyList<T>` — интерфейс: под ним может лежать `List<T>`, и каст его вернёт.
> `ReadOnlyCollection<T>` — обёртка без методов записи, но изменения владельца сквозь неё видны.
> `ImmutableList<T>` не меняет никто, «запись» даёт новую коллекцию. Во всех трёх сами элементы могут оставаться изменяемыми.

> [!qard]- Как `ImmutableList<T>.Add` работает без копирования всего списка и какая у него сложность?
> Список — AVL-дерево. `Add` пересоздаёт только узлы на пути от корня к месту вставки, это O(log n).
> Остальные узлы общие у старой и новой версии (structural sharing), старая версия остаётся рабочей.
> Цена: индексатор тоже O(log n), а на каждое изменение — аллокации. Для серии изменений берут builder.

> [!qard]- Когда `ImmutableArray<T>`, а когда `ImmutableList<T>`?
> `ImmutableArray<T>` — для данных, которые собрали один раз и много читают: чтение по индексу O(1), как у массива.
> Платой служит `Add` за O(n), потому что копируется весь массив.
> `ImmutableList<T>` — когда новые версии появляются часто. Ещё одна ловушка: `ImmutableArray` — struct, и её `default` не пустой.

> [!qard]- `FrozenDictionary` vs `ImmutableDictionary` vs `Dictionary`: что выбрать для справочника, который читают на каждом запросе?
> `FrozenDictionary`, если справочник строится редко: при создании он подбирает реализацию поиска под ключи, и lookup выходит быстрее, чем у `Dictionary`.
> `ImmutableDictionary` нужен, когда версии создаются часто, но читать его медленнее, O(log n).
> `Dictionary` годится, пока его не меняют параллельно с чтением. Перечитывать справочник на лету — через подмену ссылки.

> [!qard]- Immutable-коллекции потокобезопасны. Значит `_cache = _cache.Add(x)` из нескольких потоков безопасен?
> Нет. Потокобезопасно чтение: версию, на которую у потока есть ссылка, никто не изменит.
> Строка `_cache = _cache.Add(x)` — это чтение поля, новая версия и запись поля; между шагами другой поток успевает записать своё.
> Нужен `ImmutableInterlocked.Update` или `lock` у писателей. Если таких записей много, обычно лучше `ConcurrentDictionary`.

## Related

- [[Programming/CSharp/index|C#]]
- [[Collections Internals]]
- [[Concurrent Collections]]
- [[Records]]
- [[Const vs Readonly]]
- [[Memory Model and volatile]]
- [[Race Conditions]]
- [[Spans|Span and Memory]]

## References

- [IReadOnlyList<T> — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.ireadonlylist-1)
- [List<T>.AsReadOnly — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.asreadonly)
- [ReadOnlyCollection<T> — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.objectmodel.readonlycollection-1)
- [ImmutableList<T> — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutablelist-1)
- [ImmutableArray<T> — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutablearray-1)
- [ImmutableArray.CreateBuilder — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutablearray.createbuilder)
- [ImmutableArray<T>.Builder.DrainToImmutable — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutablearray-1.builder.draintoimmutable)
- [Immutable collection algorithmic complexity — .NET Blog](https://devblogs.microsoft.com/premier-developer/immutable-collection-algorithmic-complexity/)
- [FrozenDictionary\<TKey,TValue> — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.frozen.frozendictionary-2)
- [FrozenDictionary.ToFrozenDictionary — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.frozen.frozendictionary.tofrozendictionary)
- [What's new in .NET 8 runtime](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-8/runtime)
- [ImmutableInterlocked.Update — .NET API](https://learn.microsoft.com/en-us/dotnet/api/system.collections.immutable.immutableinterlocked.update)
- [Volatile.Write](https://learn.microsoft.com/en-us/dotnet/api/system.threading.volatile.write) / [Volatile.Read](https://learn.microsoft.com/en-us/dotnet/api/system.threading.volatile.read)
- [C# specification: Variables (atomicity)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/variables)
- [Dictionary\<TKey,TValue> — .NET API (thread safety)](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.dictionary-2)
- [Collection expressions — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/collection-expressions)
- [dotnet/runtime: System.Collections.Immutable source](https://github.com/dotnet/runtime/tree/main/src/libraries/System.Collections.Immutable/src/System/Collections)
- [System.Collections.Immutable — NuGet](https://www.nuget.org/packages/System.Collections.Immutable)
