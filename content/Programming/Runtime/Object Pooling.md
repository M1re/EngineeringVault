---
publish: true
title: Object Pooling
created: 2026-12-10
modified: 2026-12-14T16:20:24.111Z
published: 2026-12-14T16:20:24.111Z
tags:
  - object-pooling
  - memory-management
  - performance
summary: "Пул объектов экономит не сам new, а работу GC и дорогую инициализацию: ArrayPool для больших буферов, ObjectPool для тяжёлых объектов, SkipLocalsInit для stackalloc. Когда пул окупается, а когда делает код медленнее."
status: done
order: 6
prereqs:
  - "[[Spans]]"
  - "[[Garbage Collection]]"
---

> [!summary]
> Object pool — набор готовых объектов, которые берут и возвращают вместо `new`. Пул экономит не саму аллокацию, а работу GC и дорогую инициализацию: большие буферы держат в `ArrayPool<T>`, тяжёлые объекты в `ObjectPool<T>`.
> Пул для дешёвых объектов делает код медленнее и добавляет баги, поэтому пулят только то, что показал замер.

## Why Pool

Экспорт заказов в CSV тормозит под нагрузкой, а в метриках постоянные сборки gen 2. Почему пул буферов это лечит, а пул для `OrderDto` — нет?

Object pool — набор готовых объектов. Код берёт объект из пула, работает с ним и возвращает, а не создаёт новый через `new`. Как прокат: велосипед не покупают на каждую поездку.

Сам `new` почти бесплатен. Runtime выделяет объект, сдвигая указатель, и это почти так же быстро, как выделение на стеке. Большинство объектов умирает в gen 0. Пул экономит другое: работу GC и стоимость инициализации.

Пул окупается в трёх случаях:

1. **Большие буферы.** Объект от 85 000 байт попадает в LOH (Large Object Heap), а LOH собирается только вместе с gen 2. В тесте ASP.NET Core массив чуть больше порога давал постоянные сборки gen 2, и throughput падал примерно на 50%. Документация прямо советует пул больших объектов вместо временных.
2. **Дорогая инициализация:** `StringBuilder` с выросшим буфером, парсер, состояние сериализатора.
3. **Горячий путь**, где массивы создаются и умирают так часто, что нагружают GC.

Если объект дёшево инициализировать, взять его из пула обычно медленнее, чем создать. Пул держит объекты, пока жив сам, поэтому они переживают сборки и оказываются в gen 2. Сверху добавляются код сброса и баги use-after-return: код продолжает писать в объект после `Return`, а его уже взял другой запрос. Поэтому пул вводят после замеров на реалистичных сценариях, а не по привычке.

## ArrayPool.Shared Internals

Почему `Rent(1000)` вернул массив на 1024 элемента, и что будет, если арендовать 10 MB?

Основы `Rent` и `Return`, `clearArray` и запись только `written` байт разобраны в [[Spans|Span and Memory]].

Контракт `Rent` обещает одно: длина не меньше запрошенной, а содержимое может быть не обнулено. Внутри Shared раскладывает массивы по bucket: размеры — степени двойки, от 16 элементов. Запрос округляется вверх до своего bucket.

Например:

```csharp
byte[] buffer = ArrayPool<byte>.Shared.Rent(1000);
Console.WriteLine(buffer.Length); // 1024 в текущей реализации, контракт — «не меньше 1000»
```

`Rent` сначала смотрит слот текущего потока, потом per-core стеки и только потом выделяет новый массив, уже округлённый до bucket.

Самый большой bucket в текущей реализации — 2^30 элементов. Поэтому 10 MB Shared округлит до 16 MB и после `Return` сохранит. Запрос сверх 2^30 получает новый массив ровно нужной длины, а `Return` молча его выбрасывает.

Вернуть в Shared чужой массив, например `new byte[1000]`, нельзя. Длина не совпадает с bucket, и `Return` бросает `ArgumentException`.

Shared сам себя чистит: после сборки gen 2 он отпускает массивы, которые давно не брали.

Забытый `Return` — не утечка: GC соберёт массив, а пул выделит замену.

## Custom Pools and Sizing

Когда нужен свой `ArrayPool<T>.Create`, а не Shared, и как выбрать его размеры?

`ArrayPool<T>.Create(maxArrayLength, maxArraysPerBucket)` создаёт отдельный пул. Параметры — максимальная длина хранимого массива и число массивов в одном bucket. Без параметров это 1024 \* 1024 элементов и 50 массивов. Запрос длиннее `maxArrayLength` получает новый массив, а при возврате пул его выбрасывает.

Свой пул берут ради двух вещей:

- изоляция: всплеск экспорта не опустошает Shared для остального кода, а буферы с чувствительными данными живут отдельно;
- явный потолок памяти, которую пул держит.

Размер — компромисс. Слишком маленький пул промахивается, и `Rent` аллоцирует, как без пула. Слишком большой держит память пика навсегда, и в дампе это похоже на утечку ([[Memory Leaks]]). Отправная точка — пиковое число буферов, одновременно взятых из пула, умноженное на размер буфера. Проверяют профилировщиком аллокаций.

Один экземпляр пула на процесс:

```csharp
public sealed class OrderExportService
{
    // один пул на процесс: буфер экспорта до 1 MB, не больше 16 массивов на bucket
    private static readonly ArrayPool<byte> ExportBuffers =
        ArrayPool<byte>.Create(maxArrayLength: 1024 * 1024, maxArraysPerBucket: 16);
}
```

## ObjectPool<T>

Как переиспользовать `StringBuilder` или тяжёлый `OrderCsvWriter` между запросами, и что будет, если пул пуст?

`ObjectPool<T>` из NuGet-пакета `Microsoft.Extensions.ObjectPool` пулит любые объекты, не только массивы. Так сам ASP.NET Core переиспользует `StringBuilder`. У пула два метода: `Get()` берёт объект, `Return(obj)` возвращает. Policy — это `IPooledObjectPolicy<T>` с двумя методами: `T Create()` и `bool Return(T obj)`. `false` из `Return` значит «не храни».

Что делает `DefaultObjectPool<T>`:

1. Пул пуст — `Get` создаёт новый объект через policy. Ожидания нет.
2. `Return` отдаёт объект policy: она сбрасывает его и решает, оставить ли.
3. Пул полон — объект выбрасывается, его соберёт GC.

По умолчанию пул хранит `Environment.ProcessorCount * 2` объектов. Это лимит на хранимые объекты, а не на созданные: под пиком пул создаст сколько нужно.

Свою policy наследуют от `PooledObjectPolicy<T>`. Готовая `StringBuilderPooledObjectPolicy` вызывает `Clear()` и по умолчанию выбрасывает builder с `Capacity` больше 4 \* 1024 — для больших строк лимит поднимают перегрузкой `CreateStringBuilderPool(initialCapacity, maximumRetainedCapacity)`.

С .NET 8 тип может сбрасывать себя сам. Он реализует `IResettable` с `bool TryReset()`, и стандартная policy вызывает его при возврате.

Методы пула потокобезопасны, но объект в каждый момент принадлежит одному владельцу. Для `T : IDisposable` провайдер создаёт `DisposableObjectPool<T>`, который вызывает `Dispose` у объектов, не оставленных в пуле.

Провайдер регистрируют в DI как singleton ([[Dependency Injection]]), а `Get` и `Return` оборачивают единицу работы:

```csharp
builder.Services.TryAddSingleton<ObjectPoolProvider, DefaultObjectPoolProvider>();
builder.Services.TryAddSingleton<ObjectPool<StringBuilder>>(sp =>
    sp.GetRequiredService<ObjectPoolProvider>().CreateStringBuilderPool(initialCapacity: 4 * 1024, maximumRetainedCapacity: 64 * 1024));

public sealed record Order(Guid Id, decimal Total);

public sealed class OrderCsvBuilder(ObjectPool<StringBuilder> pool)
{
    public string BuildCsv(IReadOnlyList<Order> orders)
    {
        StringBuilder sb = pool.Get(); // пул пуст → policy создаст новый, без ожидания
        try
        {
            foreach (Order order in orders)
                sb.Append(order.Id).Append(';').Append(order.Total).AppendLine();
            return sb.ToString();
        }
        finally
        {
            pool.Return(sb); // policy сделает Clear() или выбросит выросший builder
        }
    }
}
```

Своя policy для тяжёлого writer (`OrderCsvWriter` — наш класс с внутренним буфером) сбрасывает объект и решает, хранить ли его:

```csharp
public sealed class OrderCsvWriterPolicy : PooledObjectPolicy<OrderCsvWriter>
{
    private const int MaxRetainedBufferSize = 64 * 1024;

    public override OrderCsvWriter Create() => new OrderCsvWriter(initialBufferSize: 4096);

    public override bool Return(OrderCsvWriter writer)
    {
        if (writer.BufferSize > MaxRetainedBufferSize)
            return false; // слишком вырос — пусть заберёт GC

        writer.Reset(); // строки прошлого экспорта не попадут в следующий
        return true;
    }
}
```

## stackalloc and SkipLocalsInit

`stackalloc` уже убрал аллокацию, но профилировщик показывает, что метод тратит время на обнуление буфера. Что делает `[SkipLocalsInit]`?

Когда `stackalloc` безопасен (порог размера, не в цикле), разобрано в [[Spans|Span and Memory]].

По умолчанию компилятор ставит флаг `.locals init`, и CLR обнуляет все локальные переменные метода. Буфер `stackalloc` тоже обнуляется, на что уходит время.

Атрибут `[SkipLocalsInit]` (C# 9, .NET 5) запрещает компилятору ставить этот флаг. Атрибут вешают на метод, тип или модуль. Проекту нужен `<AllowUnsafeBlocks>true</AllowUnsafeBlocks>`.

Цена: в буфере лежит то, что было в памяти раньше. Правило: сначала пишем, потом читаем только записанное. Атрибут ставят на горячий путь, который показал профилировщик.

Форматирование суммы заказа: `TryFormat` пишет в буфер и сообщает, сколько символов записал:

```csharp
[SkipLocalsInit]
static string FormatAmount(decimal amount)
{
    Span<char> tmp = stackalloc char[64]; // tmp не обнулён: внутри мусор
    if (!amount.TryFormat(tmp, out int written, "F2"))
        throw new FormatException("Amount does not fit into 64 chars.");

    return new string(tmp[..written]); // читаем только первые written символов
}
```

```xml
<PropertyGroup>
  <AllowUnsafeBlocks>true</AllowUnsafeBlocks>
</PropertyGroup>
```

## Choosing a Strategy

Какой инструмент взять: `new`, `stackalloc`, `ArrayPool`, свой пул или `ObjectPool`?

| Инструмент | Когда | Цена |
|---|---|---|
| `new` | маленькие короткоживущие объекты, по умолчанию | ничего не нужно сопровождать |
| `stackalloc` | маленький буфер известного размера, синхронный код | лимит размера стека |
| `ArrayPool<T>.Shared` | временные буферы любого размера | дисциплина `Return` |
| `ArrayPool<T>.Create` | изоляция, свои лимиты | подбор размеров, удержанная память |
| `ObjectPool<T>` | объекты с дорогой инициализацией | policy сброса, объекты в gen 2 |

Начинают с `new` и замера. `[MemoryDiagnoser]` в BenchmarkDotNet нужно включить явно, по умолчанию он выключен ([[Benchmarking]]). Пулят только тот горячий путь, который показал замер.

## Pitfalls & Trade-offs

1. **Пул для дешёвых объектов.** Команда пулит `OrderDto` «для скорости».
   ```csharp
   OrderDto dto = _dtoPool.Get(); // ❌ policy, сброс, Return — ради объекта, который дёшево создать
   // ✅ OrderDto dto = new();     — в бенчмарке обычно быстрее
   ```
   Выигрыш: меньше аллокаций в gen 0. Цена: `Get`/`Return` и сброс стоят дороже, чем `new` в gen 0, а удержанные DTO стареют до gen 2.

2. **Объект вернули без сброса.** Policy с `Return => true` и без `Reset()`.
   ```csharp
   public override bool Return(OrderCsvWriter writer) => true; // ❌ буфер не очищен
   ```
   Следующий экспорт начинается со строк предыдущего клиента: данные утекают между запросами. Исправление — сброс в `Return` policy или `IResettable.TryReset`.

3. **Пул держит пик.** Своя policy без лимита размера. Один экспорт на 50 MB раздувает буфер `OrderCsvWriter`, и пул хранит этот writer до конца процесса. В дампе память выглядит утёкшей. Исправление — `return false` для выросших объектов, как делает `StringBuilderPooledObjectPolicy` с `MaximumRetainedCapacity`. Выигрыш: память ровная. Цена: редкие большие запросы снова аллоцируют.

4. **Аренда сверх лимита пула.** Свой пул создан через `Create()`, а экспорт арендует 4 MB. Команда уверена, что буферы переиспользуются. Исправление: писать кусками поменьше или поднять `maxArrayLength`, заплатив удержанной памятью.

5. **Пул на каждый запрос.**
   ```csharp
   // ❌ в scoped-сервисе: у каждого запроса свой пустой пул
   private readonly ArrayPool<byte> _buffers = ArrayPool<byte>.Create();
   ```
   Переиспользования ноль, а накладные расходы пула остаются. Исправление — `static readonly` поле или singleton.

## In Production

Endpoint экспорта отчёта по заказам. Каждый запрос создаёт `byte[]` на 256 KB. Каждый такой буфер попадает в LOH, а временные большие объекты вызывают сборки gen 2. Симптом под нагрузкой: постоянные сборки gen 2, высокая доля времени в GC, падает throughput (в тесте документации — примерно на 50%).

Исправление — `ArrayPool<byte>.Shared`. 256 KB меньше его максимального bucket, поэтому буфер действительно возвращается в пул. `stackalloc` не подходит: 256 KB далеко за безопасным порогом стека ([[Spans|Span and Memory]]).

```csharp
// ❌ BAD: ≥ 85 000 байт — каждый запрос кладёт новый объект в LOH
var buffer = new byte[256_000];
int written = exporter.WriteCsv(orders, buffer);
await output.WriteAsync(buffer.AsMemory(0, written), ct);
```

```csharp
// ✅ GOOD: буфер переиспользуется между запросами
byte[] buffer = ArrayPool<byte>.Shared.Rent(256_000); // длина может быть больше запрошенной
try
{
    int written = exporter.WriteCsv(orders, buffer);
    await output.WriteAsync(buffer.AsMemory(0, written), ct);
}
finally
{
    ArrayPool<byte>.Shared.Return(buffer); // после Return буфер не трогаем
}
```

После исправления запрос больше не кладёт новый объект в LOH. Цена: `Return` обязательно в `finally`, а буфер после возврата трогать нельзя.

## Questions

> [!qard]- Когда object pooling оправдан, а когда делает хуже?
> Оправдан для больших буферов (LOH собирается только с gen 2), для объектов с дорогой инициализацией и для горячего пути, подтверждённого замером.
> Хуже — для объектов, которые дёшево создать: аллокация в gen 0 — сдвиг указателя, а взять из пула обычно медленнее.
> Плата за пул: код сброса, use-after-return и объекты, которые стареют до gen 2.

> [!qard]- Как устроен `ArrayPool<T>.Shared`, и что будет, если арендовать очень большой массив?
> Контракт — массив не короче запрошенного. В текущей реализации размеры — степени двойки, `Rent` округляет вверх, ищет в слоте потока, затем в per-core стеках, иначе аллоцирует.
> Выше 2^30 элементов Shared выдаёт массив точной длины и на `Return` выбрасывает его без ошибки.
> На округление опираться нельзя: это деталь реализации.

> [!qard]- Чем `ObjectPool<T>` отличается от `ArrayPool<T>`, и что происходит, когда пул пуст или полон?
> `ArrayPool<T>` хранит только массивы, `ObjectPool<T>` — любые объекты, а создание и сброс задаёт policy.
> Пустой пул создаёт новый объект без ожидания, полный выбрасывает возвращённый. Ограничено число хранимых объектов, а не созданных.
> Сброс состояния — ваша обязанность: policy или `IResettable`.

> [!qard]- Что будет, если забыть вернуть объект в пул?
> Утечки не будет: GC соберёт объект, как любой другой.
> Пул просто создаст замену, и выгода от него пропадёт.
> Опаснее обратная ошибка — пользоваться объектом после `Return`, когда его уже получил другой запрос.

> [!qard]- Что делает `[SkipLocalsInit]`, и чем вы рискуете?
> Запрещает компилятору ставить `.locals init`, и CLR больше не обнуляет локальные переменные и буфер `stackalloc`.
> Требует `AllowUnsafeBlocks`: код может прочитать старое содержимое памяти.
> Ставят его только на горячий путь, где замер показал цену обнуления; платят дисциплиной «сначала запись, потом чтение».

## Related

- [[Programming/Runtime/index|Runtime & Memory]]
- [[Spans|Span and Memory]] — основы `Rent`/`Return`, `MemoryPool<T>`, правила `stackalloc`.
- [[Garbage Collection]] — поколения, LOH, его compaction.
- [[GC Tuning]] — настройки GC, `LOHThreshold`.
- [[Benchmarking]] — `[MemoryDiagnoser]`.
- [[Memory Leaks]] — пул, который держит пик, в дампе.
- [[Strings and StringBuilder]] — рост `StringBuilder`.
- [[Dependency Injection]] — singleton-регистрация провайдера пула.
- [[Creational Patterns]] — Object Pool как паттерн.

## References

- Microsoft Learn — Large object heap on Windows systems: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/large-object-heap
- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — Memory management and GC in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/memory
- Microsoft Learn — Object reuse with ObjectPool in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/objectpool
- Microsoft Learn — What's new in ASP.NET Core 8.0 (`IResettable`): https://learn.microsoft.com/en-us/aspnet/core/release-notes/aspnetcore-8.0
- Microsoft Learn — ArrayPool<T>: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1
- Microsoft Learn — ArrayPool<T>.Rent: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1.rent
- Microsoft Learn — ArrayPool<T>.Create: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1.create
- Microsoft Learn — SkipLocalsInit attribute: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/attributes/general
- Microsoft Learn — SkipLocalsInitAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.skiplocalsinitattribute
- Microsoft Learn — Decimal.TryFormat: https://learn.microsoft.com/en-us/dotnet/api/system.decimal.tryformat
- dotnet/runtime — SharedArrayPool.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Buffers/SharedArrayPool.cs
- dotnet/runtime — ConfigurableArrayPool.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Buffers/ConfigurableArrayPool.cs
- dotnet/runtime — Buffers/Utilities.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Buffers/Utilities.cs
- dotnet/aspnetcore — ObjectPool sources (`DefaultObjectPool.cs`, `DefaultObjectPoolProvider.cs`, `StringBuilderPooledObjectPolicy.cs`): https://github.com/dotnet/aspnetcore/tree/main/src/ObjectPool/src
- BenchmarkDotNet — Diagnosers: https://benchmarkdotnet.org/articles/configs/diagnosers.html
