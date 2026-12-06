---
publish: true
title: Memory Management
created: 2026-12-02
modified: 2026-12-06T14:00:14.038Z
published: 2026-12-06T14:00:14.038Z
tags:
  - memory-management
  - garbage-collection
  - boxing
  - idisposable
summary: "Стек и куча, boxing, как GC находит мусор, Workstation и Server GC, IDisposable и финализаторы, утечки памяти и Span: как .NET управляет памятью и где это ломается в проде."
status: done
---

> [!summary]
> В .NET объекты живут в managed heap, а освобождает их garbage collector (GC): он находит объекты, до которых код больше не может дойти.
> GC управляет только памятью. Соединения, файлы и подписки на события остаются на вашем коде, и именно там память течёт в проде.
> Senior должен объяснить, где лежит значение, что стоит аллокация и почему сервис с GC всё равно падает от нехватки памяти.

## Stack and Heap

Правда ли, что value types живут на стеке, а reference types — в куче?

`Stack` (стек) — память потока для вызовов методов. У каждого потока свой стек. Каждый вызов метода получает на стеке свой кадр (frame) для локальных переменных. Когда метод возвращается, кадр снимается сразу, и собирать его никому не нужно.

`Managed heap` (управляемая куча) — память для объектов. Куча одна на процесс, и все потоки создают объекты в ней. Объект живёт там, пока его не освободит GC.

Настоящая разница между видами типов — в копировании:

- Value type (`struct`, `enum`, `int`) при присваивании копируется целиком.
- Переменная reference type (`class`, массив, `string`) хранит ссылку. Копия переменной указывает на тот же объект.

Где лежит value type, зависит от того, где он объявлен, а не от его вида:

- локальная переменная обычно лежит в кадре стека;
- поле класса лежит внутри объекта, в куче;
- элемент массива лежит внутри массива, в куче.

Сама ссылка тоже маленькое значение: локальная ссылка лежит в кадре, а объект, на который она указывает, в куче.

```csharp
public readonly record struct Money(decimal Amount, string Currency);
public sealed class Order { public Money Total { get; set; } }

public Order PlaceOrder(int quantity)    // quantity: в кадре стека
{
    var price = new Money(19.90m * quantity, "EUR"); // поля Money в кадре; строка "EUR" — объект в куче
    var order = new Order();                          // ссылка в кадре, объект в куче
    order.Total = price; // копия Money теперь внутри Order, в куче
    return order;
}
```

Senior-деталь: локальная переменная может уйти со стека.

- Переменную, которую захватила lambda, компилятор делает полем closure class (сгенерированного класса-замыкания). Объект closure создаётся в куче.
- Локальные переменные, нужные после `await`, компилятор переносит в поля async state machine. В .NET Core и новее state machine при первой приостановке метода переносится в объект-задачу в куче. Если метод завершился синхронно, state machine не покидает стек.

«Reference type всегда в куче» тоже не абсолют. Escape analysis в JIT проверяет, переживёт ли объект свой метод: объект «убегает», если его присвоили нелокальной переменной или передали в метод, который JIT не встроил. JIT (.NET 9/10) может разместить на стеке неубегающие boxes, маленькие массивы и делегаты; полагаться на это нельзя. Closure пока остаётся в куче. Подробности в [[Stack vs Heap]].

Вывод: думайте о семантике копирования. Стек или куча — деталь runtime. Копирование подробно разобрано в [[Value vs Reference Types]].

## Boxing

Откуда в профайлере аллокации, если метод работает только с `int`?

`Boxing` — превращение value type в `object` или в интерфейс, который этот тип реализует. Runtime создаёт новый объект в куче и копирует в него значение. `Unboxing` — обратное приведение: проверка типа и копирование значения из объекта.

Каждый box — новая аллокация в куче. Чем больше аллокаций, тем раньше куча доходит до порога, на котором запускается GC.

Где boxing прячется:

- параметр типа `object`: `string.Concat("Answer", 42, true)` боксит `42` и `true`;
- коллекция объектов: каждый `int`, добавленный в `List<object>`, боксится;
- struct, приведённый к интерфейсу.

Решение — generics. `List<int>` хранит `int` без boxing.

```csharp
// ❌ BAD: количества товаров для пакетной обработки
var quantities = new List<object>();
foreach (var line in order.Lines) quantities.Add(line.Quantity); // каждый Add боксит int

// ✅ GOOD
var quantities = new List<int>();
foreach (var line in order.Lines) quantities.Add(line.Quantity); // int хранится как есть
```

## Garbage Collection

Как GC понимает, что объект больше не нужен?

`Root` (корень) — ссылка на объект, которая лежит вне кучи. Roots бывают такие:

- локальные переменные на стеке потока и регистры CPU;
- static поля;
- GC handles (ссылки на объекты, которые хранит сам runtime);
- очередь финализации (finalize queue).

Сборку запускает одно из трёх событий:

- аллокации в куче превысили порог, который runtime всё время подстраивает. Чаще всего это значит, что заполнился gen 0;
- системе не хватает физической памяти;
- код вызвал `GC.Collect`.

Blocking сборка (та, что останавливает приложение) идёт так:

1. Runtime останавливает все managed-потоки, кроме того, который запустил сборку.
2. Mark: GC обходит ссылки от каждого root. Всё, до чего он дошёл, живое.
3. Relocate: GC обновляет ссылки на объекты, которые будет двигать.
4. Compact: GC освобождает место мёртвых объектов и сдвигает живые вплотную. Сжатие идёт, только если мёртвых объектов много.
5. Потоки продолжают работу.

GC не считает ссылки, а ищет достижимые объекты. Два объекта, которые ссылаются только друг на друга, всё равно мусор: от roots до них не дойти. Поэтому циклические ссылки для .NET GC не проблема.

Куча делится на три поколения (generations):

- gen 0 — новые объекты;
- gen 1 — буфер между короткоживущими и долгоживущими объектами;
- gen 2 — долгоживущие объекты.

Объект, переживший сборку, переходит в следующее поколение. Из gen 2 дальше некуда, и он там остаётся.

Большинство объектов умирает в gen 0. Сборка gen 0 смотрит только на новые объекты, а не на всю кучу, поэтому она дешёвая. Сборка поколения захватывает и все младшие. Сборка gen 2 (full GC) обходит всю кучу и стоит дороже всех.

В сервисе заказов объекты `Order` одного запроса умирают в gen 0. Singleton-кэш каталога живёт часами и сидит в gen 2.

Large Object Heap (LOH) — отдельная куча для больших объектов:

- объекты от 85 000 байт, обычно массивы, попадают в LOH;
- LOH собирается только вместе с gen 2;
- обычно LOH не сжимается и может фрагментироваться. При лимите памяти контейнера или `GCHeapHardLimit` runtime сжимает LOH автоматически.

## Workstation vs Server GC

Почему ASP.NET Core-сервис занимает больше памяти, чем консольная утилита с тем же кодом?

У GC два режима. Throughput — сколько работы (например, запросов) сервис успевает сделать за секунду.

| | Workstation | Server |
|---|---|---|
| Кучи | одна | своя куча на каждый логический CPU |
| Кто собирает | поток приложения, который запустил сборку | отдельный GC-поток на каждый логический CPU, кучи собираются одновременно |
| По умолчанию | standalone-приложения: консоль, desktop. В хосте режим выбирает хост | ASP.NET Core, по документации ASP.NET Core |

Workstation GC задуман для клиентских приложений, Server GC — для серверов, которым нужны throughput и масштабирование. На машине с одним логическим CPU всегда работает Workstation GC.

Background GC включён по умолчанию в обоих режимах. Он собирает gen 2 на отдельных потоках, пока потоки приложения работают. Сборки gen 0 и gen 1 всё равно останавливают все managed-потоки.

Режим переключают MSBuild-свойством `ServerGarbageCollection`, ключом `System.GC.Server` в runtimeconfig.json или переменной `DOTNET_gcServer`.

Senior-деталь, контейнеры:

- Если у контейнера есть лимит памяти, runtime считает его всей физической памятью. Потолок кучи GC по умолчанию — 75% лимита, но не меньше 20 MB.
- DATAS — режим Server GC, включённый по умолчанию с .NET 9. Он начинает с одной кучи и меняет их число под нагрузку, максимум до числа ядер.
- В бенчмарке документации на 48 ядрах DATAS снизил максимум RPS (запросов в секунду) на 2–3%, а working set (память процесса в RAM) — больше чем на 80%.

Компромисс: Server GC даёт throughput и платит памятью. Workstation GC экономит память. По документации ASP.NET Core, Workstation может работать лучше, если CPU загружен слабо, а памяти уходит много, или если на машине много контейнерных приложений. В примере документации working set упал с 500 MB до 70 MB.

## IDisposable and Finalizers

Если память освобождает GC, зачем нужен `IDisposable`?

`Unmanaged resource` — ресурс, которым владеет ОС, а не GC: file handle, сетевое соединение. GC видит managed-обёртку, но не знает, как закрыть сам ресурс. Сборку запускает нехватка памяти, а не нехватка соединений.

`Dispose` освобождает ресурс сразу, в известный момент. `using` гарантирует этот вызов: компилятор переписывает его в `try/finally`, и `Dispose` выполняется даже при исключении. `using var` без фигурных скобок вызывает `Dispose` в конце области видимости. `await using` делает то же для `IAsyncDisposable` и вызывает `DisposeAsync`.

Как это ломается без `using`:

1. `OrderRepository.GetAsync` открывает `SqlConnection` и выполняет запрос.
2. Запрос бросает исключение, и строка с `Close` не выполняется.
3. Соединение, которое вышло из области видимости, само не закрывается и может не вернуться в пул. А пул ограничен: по умолчанию до 100 соединений.
4. Когда все соединения заняты, `OpenAsync` следующего запроса встаёт в очередь. Через 15 секунд (timeout по умолчанию) он бросает исключение: сервис отвечает ошибками, хотя база здорова.

```csharp
// ❌ BAD
var conn = new SqlConnection(_connectionString);
await conn.OpenAsync(ct);
var order = await QueryOrderAsync(conn, id, ct); // исключение здесь → Close не вызван
conn.Close();

// ✅ GOOD: SqlConnection — это DbConnection, а он реализует IAsyncDisposable
await using var conn = new SqlConnection(_connectionString); // компилятор оборачивает в try/finally: DisposeAsync вызовется и при исключении
await conn.OpenAsync(ct);
var order = await QueryOrderAsync(conn, id, ct);
```

`Finalizer` (`~OrderExporter()`) — метод, который вызывает GC, а не ваш код. Момент выбирает GC. Поток, на котором финализатор выполнится, не определён. Финализатор — страховка на случай, если `Dispose` забыли вызвать, а не основной путь.

Почему финализатор дорогой:

1. Для каждого созданного объекта с финализатором GC добавляет запись в finalization queue.
2. GC находит такой объект недостижимым и вызывает его `Finalize`, а не освобождает память сразу.
3. Память объекта освобождается только через минимум две сборки.

`GC.SuppressFinalize(this)` в `Dispose` говорит GC, что финализатор вызывать не нужно. Свой финализатор в современном коде почти не пишут. Handle оборачивают в `SafeHandle`, у которого финализатор уже есть. Полный Dispose pattern — в [[IDisposable and Finalizers]].

Scoped и transient сервисы DI-контейнер освобождает в конце scope, в веб-приложении обычно в конце запроса. Подробнее в [[Dependency Injection]].

## Memory Leaks

Как в .NET может течь память, если есть GC?

Утечка в .NET — объект, который коду больше не нужен, но на который ещё есть ссылка. GC освобождает только недостижимые объекты, поэтому такой объект он не тронет.

Типичные источники и кто держит объект:

- подписка на событие: делегат в издателе держит подписчика, пока тот не отпишется;
- static коллекция или кэш без лимита и срока жизни: static поле — root, а коллекция только растёт;
- lambda, которую хранит долгоживущий объект (таймер, singleton): делегат держит closure, closure держит захваченные переменные;
- незакрытый ресурс: native memory GC не собирает. Её освобождает `Dispose` сразу или финализатор позже, в неизвестный момент. Без `Dispose` она копится;
- transient `IDisposable`, взятый из root DI-провайдера: контейнер держит его до своего Dispose, то есть до остановки приложения.

Симптом: память растёт и не выходит на плато. После full GC в куче остаются только достижимые объекты. Если этот минимум растёт от сборки к сборке, что-то держит лишние объекты.

Как найти утечку:

1. `dotnet-counters monitor -p <pid>` показывает, растёт ли куча. На .NET 9+ это метрики вида `dotnet.gc.last_collection.heap.size`.
2. `dotnet-gcdump collect -p <pid>` снимает GC dump живого процесса. Снимите два dump с интервалом. Учтите: `collect` запускает полную gen 2 сборку, и на большой куче она может надолго остановить процесс.
3. `dotnet-gcdump report <file>` печатает статистику кучи по одному файлу. Сравнить два dump и увидеть, кто держит объекты, можно в Visual Studio, и только на Windows.

## Span and Memory

Как распарсить строку заказа без единой аллокации?

`Span<T>` — окно в непрерывный кусок памяти: массив, `string` (как `ReadOnlySpan<char>`) или память, выделенную на стеке через `stackalloc`. Span хранит ссылку на эту память, поэтому срез span ничего не копирует. Срез `string` или массива через range, наоборот, создаёт копию.

```csharp
// ❌ BAD: на каждую строку CSV — новый массив и новые подстроки
string[] parts = line.Split(',');        // "SKU-42,3"
int quantity = int.Parse(parts[1]);

// ✅ GOOD
ReadOnlySpan<char> span = line.AsSpan();
int comma = span.IndexOf(',');
int quantity = int.Parse(span[(comma + 1)..]); // срез без копии
```

`AsSpan()` возвращает `ReadOnlySpan<char>` над той же строкой. `IndexOf` ищет символ внутри span, а `int.Parse` принимает span напрямую.

`ref struct` — тип, экземпляры которого живут только на стеке и не могут попасть в кучу. `Span<T>` и `ReadOnlySpan<T>` — ref struct. Span может указывать на память стека, которой не станет после возврата из метода, поэтому действуют запреты:

- нельзя сделать полем класса;
- нельзя привести к `object` (boxing);
- нельзя захватить в lambda;
- нельзя сделать элементом массива.

С `await` похожее ограничение. До C# 13 переменную ref struct нельзя было объявить в async-методе вообще. С C# 13 можно, но не в одном блоке с `await`. Причина: локальные переменные, нужные после `await`, переезжают в state machine, а она может оказаться в куче.

`Memory<T>` — такое же окно, но обычная struct. Его можно хранить в куче, например в поле класса, и передавать через `await`. Для работы с данными берут свойство `.Span`. Оно ничего не копирует, но обращение к нему дорогое, поэтому результат кладут в локальную переменную.

Правило: `Span<T>` — в синхронном коде, `Memory<T>` — там, где буфер хранят или передают через `await`.

## Pitfalls & Trade-offs

1. **`GC.Collect()`, «чтобы освободить память».** Кто-то вызывает его после каждого импорта заказов. Каждый вызов — немедленная blocking сборка всех поколений. Живые объекты при этом переезжают в старшее поколение. Документация ASP.NET Core: в проде не вызывайте `GC.Collect` явно, сборка в неудачный момент сильно бьёт по производительности.

   ```csharp
   await importer.ImportAsync(file, ct);
   GC.Collect(); // ❌ остановка потоков и full GC после каждого импорта
   ```

2. **Большой временный буфер на каждый запрос.** Экспорт отчёта создаёт `byte[]` на 256 KB для каждого запроса. Каждый такой буфер попадает в LOH. Временные большие объекты вызывают gen 2 сборки. В тесте документации запросы чуть больше порога LOH давали постоянные gen 2 сборки и примерно вдвое меньший throughput. Частые аллокации больших кусков ещё и фрагментируют память, хотя в контейнере с лимитом LOH сжимается автоматически.

   Решение — `ArrayPool<T>.Shared`, общий пул массивов. `Rent` выдаёт массив из пула, `Return` кладёт его обратно. Меньше аллоцированных байт — меньше сборок.

   ```csharp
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

   Выигрыш: нет новой аллокации на запрос. Цена: `Return` обязательно в `finally`. Массив может быть длиннее запрошенного и не обнулён. Использовать буфер после `Return` или вернуть его дважды — серьёзная уязвимость.

3. **Финализатор «на всякий случай».** Класс без unmanaged-ресурса получает `~OrderExporter()`. Каждый экземпляр попадает в finalization queue, а его память освобождается минимум за две сборки. Лишние финализаторы, в том числе пустые, документация прямо называет потерей производительности. Решение: не писать финализатор.

## In Production

Сервис заказов. Singleton `PriceFeed` публикует событие `PriceChanged`. Scoped `OrderNotifier` подписывается на него в конструкторе и никогда не отписывается.

Что происходит:

1. Каждый запрос создаёт новый `OrderNotifier` и добавляет ещё один обработчик в делегат `PriceFeed`.
2. Делегат singleton держит каждый `OrderNotifier` и всё, на что тот ссылается.
3. Singleton живёт до остановки приложения, поэтому эти объекты переживают сборки и уходят в gen 2.

Симптом: память пода растёт и не выходит на плато. В итоге под перезапускается из-за нехватки памяти.

Диагностика: два `dotnet-gcdump`, сравнённые в Visual Studio, показывают растущее число `OrderNotifier`. Путь от root к ним идёт через делегат `PriceFeed.PriceChanged`.

```csharp
public sealed record PriceUpdate(string Sku, decimal Price);
public sealed class PriceFeed { public event EventHandler<PriceUpdate>? PriceChanged; } // AddSingleton

public sealed class OrderNotifier : IDisposable // AddScoped
{
    private readonly PriceFeed _feed;
    public OrderNotifier(PriceFeed feed)
    {
        _feed = feed;
        _feed.PriceChanged += OnPriceChanged; // делегат singleton теперь держит этот объект
    }

    private void OnPriceChanged(object? sender, PriceUpdate update) { /* уведомить покупателя */ }

    // ❌ BAD: без отписки в Dispose OrderNotifier живёт столько же, сколько PriceFeed
    // ✅ GOOD: DI вызывает Dispose в конце запроса, и делегат отпускает объект
    public void Dispose() => _feed.PriceChanged -= OnPriceChanged;
}
```

## Questions

> [!qard]- Правда ли, что value types всегда живут на стеке?
> Нет. Место зависит от объявления: локальная переменная обычно в кадре стека, поле класса и элемент массива — в куче вместе с объектом.
> Локальная переменная тоже уходит в кучу, если её захватила lambda (поле closure) или она нужна после `await` (поле state machine, которая переезжает в объект-задачу).
> Важна семантика копирования, а не место. И обратное правило не абсолютно: JIT .NET 9/10 может положить на стек неубегающие boxes, маленькие массивы и делегаты.

> [!qard]- Как работает GC в .NET и зачем ему поколения?
> GC ищет достижимое: от roots (стек, регистры, static поля, GC handles) он помечает живые объекты, остальное мусор. Поэтому циклы ссылок не мешают.
> Blocking сборка: остановить потоки, mark, relocate, compact (если мёртвых много), продолжить. Background сборка gen 2 идёт параллельно с приложением.
> Большинство объектов умирает молодыми, поэтому частая сборка gen 0 дешёвая, а дорогая full-сборка gen 2 редкая. Объекты от 85 000 байт идут в LOH и собираются только с gen 2.

> [!qard]- Чем `Dispose` отличается от финализатора, и зачем `GC.SuppressFinalize`?
> `Dispose` вызывает ваш код в известный момент; `using` гарантирует вызов даже при исключении. Финализатор вызывает GC, когда и на каком потоке — не определено.
> Объект с финализатором регистрируется в finalization queue при создании, и его память освобождается минимум за две сборки.
> `GC.SuppressFinalize(this)` в `Dispose` говорит GC не вызывать финализатор: ресурс уже освобождён. Свой финализатор почти не пишут, handle оборачивают в `SafeHandle`.

> [!qard]- Как может течь память в языке с GC, и как вы найдёте утечку в проде?
> Утечка — ненужный объект, до которого ещё можно дойти от root. Частые причины: подписка на событие singleton, static кэш без лимита, lambda в таймере, transient `IDisposable` из root DI-провайдера. Native memory без `Dispose` тоже течёт.
> Симптом: память растёт и не выходит на плато. `dotnet-counters` подтверждает рост кучи, два `dotnet-gcdump` показывают, какой тип растёт и кто его держит.
> Оговорка: `gcdump collect` запускает full GC и может надолго остановить процесс с большой кучей.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — раздел с sub-notes этого хаба.
- [[Stack vs Heap]] — кадры стека, размер стека потока, `StackOverflowException`, что JIT кладёт на стек.
- [[Value vs Reference Types]] — семантика копирования, равенство и default у struct, ловушки mutable struct, `in` и `readonly struct`.
- [[Garbage Collection]] — фазы GC подробно, card tables, LOH и POH, latency modes, `GC.TryStartNoGCRegion`, настройки.
- [[IDisposable and Finalizers]] — полный Dispose pattern, `SafeHandle`, `IAsyncDisposable`, правила финализаторов.
- [[Memory Leaks]] — каталог утечек, weak references и weak events, разбор через `dotnet-gcdump`, `dotnet-dump` и `gcroot`.
- [[Spans|Span and Memory]] — правила `ref struct`, `stackalloc`, `scoped`, `ArrayPool`, `MemoryPool`, `IBufferWriter`.
- [[Dependency Injection]] — кто и когда вызывает `Dispose` у сервисов.

## References

- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — Workstation and server garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/workstation-server-gc
- Microsoft Learn — Background garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/background-gc
- Microsoft Learn — Dynamic adaptation to application sizes (DATAS): https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/datas
- Microsoft Learn — Runtime configuration options for garbage collection: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/garbage-collector
- Microsoft Learn — Memory management and GC in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/performance/memory
- Microsoft Learn — What's new in .NET 9 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/runtime
- Microsoft Learn — What's new in .NET 10 runtime: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/runtime
- .NET Blog — How async/await really works in C#: https://devblogs.microsoft.com/dotnet/how-async-await-really-works/
- Microsoft Learn — Boxing and unboxing: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/boxing-and-unboxing
- Microsoft Learn — Generics in .NET: https://learn.microsoft.com/en-us/dotnet/standard/generics/
- Microsoft Learn — Implement a Dispose method: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-dispose
- Microsoft Learn — using statement: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/using
- Microsoft Learn — Finalizers: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/finalizers
- Microsoft Learn — Object.Finalize: https://learn.microsoft.com/en-us/dotnet/api/system.object.finalize
- Microsoft Learn — GC.SuppressFinalize: https://learn.microsoft.com/en-us/dotnet/api/system.gc.suppressfinalize
- Microsoft Learn — GC.Collect: https://learn.microsoft.com/en-us/dotnet/api/system.gc.collect
- Microsoft Learn — SqlConnection: https://learn.microsoft.com/en-us/dotnet/api/microsoft.data.sqlclient.sqlconnection
- Microsoft Learn — DbConnection.DisposeAsync: https://learn.microsoft.com/en-us/dotnet/api/system.data.common.dbconnection.disposeasync
- Microsoft Learn — SQL Server connection pooling: https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql-server-connection-pooling
- Microsoft Learn — Dependency injection guidelines: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines
- Microsoft Learn — Weak event patterns: https://learn.microsoft.com/en-us/dotnet/desktop/wpf/events/weak-event-patterns
- Microsoft Learn — Debug a memory leak: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-memory-leak
- Microsoft Learn — dotnet-gcdump: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-gcdump
- Microsoft Learn — Memory<T> and Span<T> usage guidelines: https://learn.microsoft.com/en-us/dotnet/standard/memory-and-spans/memory-t-usage-guidelines
- Microsoft Learn — Memory<T>.Span: https://learn.microsoft.com/en-us/dotnet/api/system.memory-1.span
- Microsoft Learn — ref struct types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/ref-struct
- Microsoft Learn — Indices and ranges: https://learn.microsoft.com/en-us/dotnet/csharp/tutorials/ranges-indexes
- Microsoft Learn — MemoryExtensions.AsSpan: https://learn.microsoft.com/en-us/dotnet/api/system.memoryextensions.asspan
- Microsoft Learn — ArrayPool<T>.Rent: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1.rent
- Microsoft Learn — ArrayPool<T>.Return: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1.return
