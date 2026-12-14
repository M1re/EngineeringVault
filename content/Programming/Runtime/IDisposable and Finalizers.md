---
publish: true
title: IDisposable and Finalizers
created: 2026-12-06
modified: 2026-12-14T16:30:47.749Z
published: 2026-12-14T16:30:47.749Z
tags:
  - idisposable
  - memory-management
  - garbage-collection
summary: Зачем `IDisposable`, если есть GC, во что компилируется `using`, как правильно реализовать Dispose pattern и `IAsyncDisposable`, что runtime делает с объектом с финализатором и зачем `SafeHandle`.
status: done
order: 4
prereqs:
  - "[[Garbage Collection]]"
---

> [!summary]
> GC освобождает только память. Файл, соединение, native handle освобождает `Dispose` в известный момент (`using` гарантирует вызов), а финализатор — когда-нибудь потом, если `Dispose` забыли.
> Правильный `Dispose` идемпотентен и не бросает исключений, а вместо своего финализатора в современном .NET используют `SafeHandle`.
> Главное — написать Dispose pattern без ошибок и понимать, почему объект с финализатором живёт дольше и почему GC не видит native-память.

## Dispose and using

Если память освобождает GC, зачем нужен `IDisposable`?

`Unmanaged resource` — ресурс, которым владеет ОС, а не GC: file handle, сетевое соединение. GC видит managed-обёртку, но не знает, как закрыть сам ресурс. Сборку запускает нехватка памяти, а не нехватка соединений.

`Dispose` освобождает ресурс сразу, в известный момент. `using` гарантирует этот вызов: компилятор переписывает его в `try/finally`, и `Dispose` выполняется даже при исключении. `using var` без фигурных скобок вызывает `Dispose` в конце области видимости. `await using` вызывает `DisposeAsync` у `IAsyncDisposable`.

Как это ломается без `using`:

1. `OrderRepository.GetAsync` открывает `SqlConnection` и выполняет запрос.
2. Запрос бросает исключение, и строка с `Close` не выполняется.
3. Соединение, которое вышло из области видимости, само не закрывается и может не вернуться в пул. А пул ограничен: по умолчанию до 100 соединений.
4. Когда пул исчерпан, запрос на соединение встаёт в очередь и через 15 секунд (timeout по умолчанию) падает с исключением. Сервис отвечает ошибками, хотя сама база в порядке.

`SqlConnection` наследует `DbConnection`, а тот реализует `IAsyncDisposable`, поэтому исправление — `await using`:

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

Scoped и transient сервисы освобождает DI-контейнер в конце scope, в веб-приложении обычно в конце запроса. Подробнее в [[Dependency Injection]].

## The Dispose Pattern

Как правильно реализовать `IDisposable` в классе, который владеет файлом или другим `IDisposable`, и зачем нужен `Dispose(bool disposing)`?

Правило владения: кто создал ресурс, тот его и освобождает. Объект, полученный снаружи (через конструктор, из DI), класс не освобождает: он им не владеет.

Большинству классов хватает простого варианта. Если класс `sealed` и держит только managed `IDisposable`-поля, нужен один метод `Dispose()`. Финализатор и `Dispose(bool)` не нужны.

```csharp
public sealed class OrderExportWriter : IDisposable
{
    private readonly FileStream _file;
    private bool _disposed;

    public OrderExportWriter(string path) => _file = File.Create(path); // создали сами, значит владеем

    public void Dispose()
    {
        if (_disposed) return; // второй вызов ничего не делает
        _file.Dispose();
        _disposed = true;
    }
}
```

Правила для `Dispose`:

1. Повторный вызов безопасен и ничего не делает: `Dispose` могут вызвать несколько раз разные объекты.
2. `Dispose` не бросает исключений: он обычно работает в `finally`, и остальная очистка там не выполнится.
3. После `Dispose` методы, которые больше нельзя вызывать, бросают `ObjectDisposedException`. Короткая проверка: `ObjectDisposedException.ThrowIf(_disposed, this)`, доступна с .NET 7.

Полный pattern нужен в двух случаях: класс не `sealed` (у него могут быть наследники) или класс сам держит unmanaged-ресурс. Общая логика живёт в `protected virtual void Dispose(bool disposing)`. Параметр говорит, кто вызвал метод:

- `disposing: true` — вызов из `Dispose()`. Освобождаем managed-поля и unmanaged-ресурс.
- `disposing: false` — вызов из финализатора. Освобождаем только unmanaged. Managed-поля трогать нельзя: порядок финализации не определён, и их финализаторы могли уже отработать.

```csharp
public class InvoiceRenderer : IDisposable
{
    private readonly FileStream _templates = File.OpenRead("invoice-templates.bin");
    private bool _disposed;

    public void Dispose()
    {
        Dispose(disposing: true);
        GC.SuppressFinalize(this); // финализатор может добавить наследник
    }

    protected virtual void Dispose(bool disposing)
    {
        if (_disposed) return;
        if (disposing)
        {
            _templates.Dispose(); // только из Dispose(): из финализатора managed-поля трогать нельзя
        }
        // здесь освобождается unmanaged-ресурс, если класс держит его напрямую
        _disposed = true;
    }
}
```

Сам `Dispose()` не делают `virtual`. Наследник переопределяет `Dispose(bool)` и в конце вызывает `base.Dispose(disposing)`.

## IAsyncDisposable

Почему `Dispose()` у объекта, который пишет в сеть, может заблокировать поток пула, и что меняет `IAsyncDisposable`?

Как это ломается:

1. `OrderCsvUploader` пишет CSV заказов через `StreamWriter` в сетевой поток.
2. Последние строки лежат в буфере `StreamWriter`, и `Dispose()` записывает их синхронно.
3. Это сетевой I/O: поток пула стоит и ждёт сеть. Чем это грозит под нагрузкой, разобрано в [[Threads and the Thread Pool]] (thread pool starvation).

`IAsyncDisposable` объявляет один метод: `ValueTask DisposeAsync()`. `await using` вызывает его сам. `StreamWriter.DisposeAsync` записывает буфер асинхронно, и поток возвращается в пул, пока сеть отвечает.

```csharp
// ❌ BAD: Dispose → синхронный flush в сеть: поток пула ждёт
using var uploader = new OrderCsvUploader(networkStream);

// ✅ GOOD: await using вызывает DisposeAsync
await using var uploader = new OrderCsvUploader(networkStream);

// в sealed OrderCsvUploader : IAsyncDisposable, _writer — StreamWriter поверх сетевого потока
public ValueTask DisposeAsync() => _writer.DisposeAsync(); // flush без блокировки потока
```

`IAsyncDisposable` реализуют, когда освобождение ресурса делает I/O: stream, writer, клиент брокера сообщений. Обычно класс реализует и `IDisposable`: если вызывающий код вызовет только `Dispose`, а `DisposeAsync` так и не выполнится, ресурс утечёт.

## Finalization Queue and Freachable

Что происходит с объектом, у которого есть финализатор, от `new` до освобождения памяти, и на каком потоке выполняется финализатор?

`Finalizer` (`~InvoiceRenderer()`) вызывает GC, а не ваш код, и момент тоже выбирает GC. Это страховка на случай, если `Dispose` забыли, а не основной путь. Компилятор превращает финализатор в override `Object.Finalize` с вызовом `base.Finalize()` в `finally`, поэтому финализаторы цепочки наследования выполняются от наследника к базе.

Путь объекта по шагам:

1. При создании объекта runtime записывает его в finalization queue.
2. Сборка находит объект недостижимым. GC видит его в finalization queue и переносит ссылку в freachable queue (finalization-reachable).
3. Freachable queue — root. Объект и всё, на что он ссылается, снова достижимы. GC не освобождает их, а повышает в следующее поколение.
4. В конце сборки GC будит finalizer thread, и тот вызывает `Finalize` у объектов из очереди. Это деталь CoreCLR: документация не обещает, на каком потоке выполнится финализатор.
5. Теперь на объект никто не ссылается. Его освободит одна из следующих сборок, которая соберёт его новое, старшее поколение. Итого нужно минимум две сборки.

Что из этого следует:

- Объект и весь его граф доживают до gen 1 или gen 2. Чем это дорого, разобрано в [[Garbage Collection]] (mid-life crisis).
- Порядок финализаторов не определён, даже если один объект ссылается на другой.
- `GC.SuppressFinalize` ставит бит в заголовке объекта, и runtime не вызывает его финализатор. Значит, объект не ждёт финализации, а ей нужно минимум две сборки.

Финализатор не гарантирован. .NET Core и .NET 5+ не вызывают финализаторы при завершении процесса, .NET Framework лишь старается их вызвать. Поэтому финализатор не место для flush файла или отправки метрик. Для очистки при выходе есть событие `AppDomain.ProcessExit`.

Исключение в финализаторе завершает процесс, если хост не переопределил эту политику.

## SafeHandle

Почему в современном .NET почти не пишут свой финализатор, даже когда класс держит native handle?

Пример: сервис счетов рендерит PDF через условную native-библиотеку вендора `pdfnative`: `pdf_open` возвращает handle документа, `pdf_close` его закрывает.

`SafeHandle` — абстрактный класс из `System.Runtime.InteropServices`: он хранит `IntPtr` native-ресурса и сам его закрывает. Наследник переопределяет `IsInvalid` и `ReleaseHandle()`. Для handle, у которого 0 и -1 значат «нет handle», есть база `SafeHandleZeroOrMinusOneIsInvalid` с готовым `IsInvalid`.

`P/Invoke` — вызов функции native-библиотеки из C#. Функцию объявляют как `static extern` метод с атрибутом `[DllImport]`.

```csharp
internal sealed class PdfDocumentHandle : SafeHandleZeroOrMinusOneIsInvalid
{
    private PdfDocumentHandle() : base(ownsHandle: true) { } // экземпляр создаёт P/Invoke, как в примерах документации

    // единственное место, где закрывается handle; runtime вызовет его не более одного раза
    protected override bool ReleaseHandle() => NativePdf.pdf_close(handle) == 0;
}

internal static class NativePdf
{
    [DllImport("pdfnative")]
    internal static extern PdfDocumentHandle pdf_open(string path); // P/Invoke сам создаёт SafeHandle

    [DllImport("pdfnative")]
    internal static extern int pdf_close(IntPtr document);
}
```

Что `SafeHandle` даёт по сравнению со своим финализатором:

- Финализатор уже написан. `ReleaseHandle` вызовется не более одного раза и только для валидного handle: из `Dispose` или из финализатора.
- Подсчёт ссылок. P/Invoke-вызов увеличивает счётчик ссылок `SafeHandle` и уменьшает его по завершении, поэтому handle не закроется посреди native-вызова. Это защита от handle recycling: ОС может отдать номер закрытого handle чужому ресурсу.

Класс, который владеет `SafeHandle`, — простой случай из Dispose pattern: `sealed`, `Dispose()` без своего финализатора (код — в In Production). Готовые наследники уже есть в .NET: `SafeFileHandle`, `SafeWaitHandle`.

## GC.AddMemoryPressure

Почему процесс занял 2 GB, а GC не запускается?

GC знает только managed-память и планирует сборки по ней. Managed-обёртка документа весит несколько десятков байт, а native-буфер под страницы — десятки мегабайт, и GC его не видит. Обёртка уже в gen 2, и native-память не освободится до следующей gen 2 сборки.

`GC.AddMemoryPressure(long bytesAllocated)` вызывают после выделения native-памяти, `RemoveMemoryPressure` — после освобождения, ровно на ту же сумму. По этому счёту runtime запускает gen2-сборку, если считает её полезной.

Помогают эти методы только типам, которые освобождают ресурс исключительно финализатором; типу с Dispose pattern они не нужны. Точный момент освобождения даёт только `Dispose`.

## Pitfalls & Trade-offs

1. **Освобождение чужого объекта.** `OrderCsvUploader` получил `Stream` от вызывающего кода и обернул его в `StreamWriter`. `StreamWriter.Dispose` вызывает `Dispose` и у переданного потока, если не передан `leaveOpen: true`. Вызывающий потом пишет в закрытый поток и получает `ObjectDisposedException`. Исправление: `leaveOpen: true` или вообще не освобождать то, чем класс не владеет.
   ```csharp
   // ❌ BAD: Dispose writer'а закроет и поток вызывающего
   _writer = new StreamWriter(stream);
   // ✅ GOOD: leaveOpen: true — поток принадлежит вызывающему
   _writer = new StreamWriter(stream, leaveOpen: true);
   ```
2. **Финализатор трогает managed-объекты.** Логгер, другой `IDisposable`, static кэш. Этот объект мог быть уже финализирован или освобождён. Если обращение бросит исключение, процесс завершится.
   ```csharp
   // ❌ _logger мог быть уже финализирован; исключение здесь завершит процесс
   ~InvoiceRenderer() => _logger.LogWarning("InvoiceRenderer was not disposed");
   ```
3. **Медленный финализатор.** Финализатор ждёт lock, сеть или COM-вызов. Пока он стоит, другие финализаторы могут так и не выполниться. Объекты во freachable queue остаются root вместе со своим графом, поэтому память растёт, хотя утечки в коде нет. Как это найти в дампе, разобрано в [[Memory Leaks]]. Финализатор страхует от забытого `Dispose`, а платите вы лишней сборкой, повышением поколения и зависимостью от finalizer thread.
4. **Финализатор «на всякий случай».** Класс без unmanaged-ресурса получает `~OrderExportWriter()`. Каждый экземпляр попадает в finalization queue, а его память освобождается минимум за две сборки. Лишние финализаторы, в том числе пустые, документация прямо называет потерей производительности. Решение: не писать финализатор.

## In Production

Сервис счетов рендерит PDF через native-библиотеку. Обёртка `PdfDocument` держит handle. Native-буфер документа в этом примере около 40 MB, managed-обёртка весит несколько десятков байт. Код не вызывает `Dispose`.

Что происходит:

1. Каждый запрос оставляет 40 MB native-памяти.
2. Обёртки переживают пару сборок (рендер долгий) и уходят в gen 2. Gen 2 сборка запускается редко: managed-куча почти не растёт.
3. Финализаторы, которые закрыли бы handle, ждут этой редкой сборки.
4. Контейнер упирается в лимит памяти, и его убивает OOM killer.

Симптом в таком сценарии: память процесса (RSS пода) растёт, а размер managed-кучи (`gc-heap-size`) ровный. Разрыв между ними подсказывает, что растёт native-память.

Исправление: документ освобождается на каждом запросе через `using`, а handle принадлежит `SafeHandle`.

```csharp
public sealed class PdfDocument : IDisposable
{
    private readonly PdfDocumentHandle _handle;
    private PdfDocument(PdfDocumentHandle handle) => _handle = handle;

    public static PdfDocument Open(string path) => new(NativePdf.pdf_open(path));
    public void Dispose() => _handle.Dispose(); // финализатор не нужен: он есть у SafeHandle
}

// ❌ BAD: handle и 40 MB ждут финализатора и редкой gen 2 сборки
var doc = PdfDocument.Open(path);
return Render(doc, invoice);

// ✅ GOOD: using закрывает handle в конце метода, на каждом запросе
using var doc = PdfDocument.Open(path);
return Render(doc, invoice);
```

## Questions

> [!qard]- Чем `Dispose` отличается от финализатора, и зачем `GC.SuppressFinalize`?
> `Dispose` вызывает ваш код в известный момент; `using` компилируется в `try/finally`, поэтому вызов будет и при исключении.
> Финализатор вызывает GC, а когда и на каком потоке, не определено.
> `GC.SuppressFinalize(this)` в `Dispose` говорит GC не вызывать финализатор: ресурс уже освобождён. Свой финализатор почти не пишут, handle оборачивают в `SafeHandle`.

> [!qard]- Как правильно реализовать `IDisposable`, и зачем нужен `Dispose(bool disposing)`?
> Для `sealed` класса с managed-полями хватает одного `Dispose()`, который освобождает поля. `Dispose(bool)` нужен классу, который не `sealed` или сам держит unmanaged-ресурс.
> `disposing: true` значит вызов из `Dispose()`: освобождаем всё. `false` значит вызов из финализатора: только unmanaged, managed-поля могли уже финализироваться.
> В любом варианте `Dispose` идемпотентен и не бросает исключений, иначе остальная очистка в `finally` не выполнится.

> [!qard]- Что происходит с объектом с финализатором от создания до освобождения памяти?
> При создании runtime записывает объект в finalization queue. Когда сборка находит его недостижимым, ссылка переходит в freachable queue. Эта очередь — root, и объект с графом повышается в поколении.
> Finalizer thread вызывает `Finalize`, и только более поздняя сборка освобождает память: минимум две сборки.
> При завершении процесса в .NET 5+ финализаторы не вызываются.

> [!qard]- Зачем `SafeHandle`, если можно написать финализатор?
> `SafeHandle` уже содержит финализатор и гарантирует, что `ReleaseHandle` вызовется не более одного раза.
> P/Invoke увеличивает его счётчик ссылок на время вызова. Поэтому handle не закроется посреди native-вызова, и ОС не отдаст его номер другому ресурсу.
> Классу-владельцу свой финализатор не нужен, хватает простого `Dispose()`. Документация прямо советует `SafeHandle` и не советует финализаторы.

> [!qard]- Когда нужен `IAsyncDisposable`, и что будет, если вызвать обычный `Dispose` у writer'а в сеть?
> `Dispose` сделает flush буфера синхронно, и поток пула будет ждать сеть.
> `await using` вызывает `DisposeAsync`, и flush идёт без блокировки потока. Он нужен, когда освобождение делает I/O.
> Обычно реализуют оба интерфейса: вызывающий код, который вызывает только `Dispose`, иначе оставит ресурс неосвобождённым.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — тема.
- [[Garbage Collection]] — поколения, повышение и mid-life crisis.
- [[Memory Leaks]] — поиск утечек и забитой finalizer queue в дампе.
- [[Dependency Injection]] — кто и когда освобождает сервисы.
- [[Threads and the Thread Pool]] — thread pool starvation.

## References

- Microsoft Learn — Implement a Dispose method: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-dispose
- Microsoft Learn — Implement a DisposeAsync method: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-disposeasync
- Microsoft Learn — Dispose pattern (Framework Design Guidelines): https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/dispose-pattern
- Microsoft Learn — Cleaning up unmanaged resources: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/unmanaged
- Microsoft Learn — using statement: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/using
- Microsoft Learn — SqlConnection: https://learn.microsoft.com/en-us/dotnet/api/microsoft.data.sqlclient.sqlconnection
- Microsoft Learn — DbConnection.DisposeAsync: https://learn.microsoft.com/en-us/dotnet/api/system.data.common.dbconnection.disposeasync
- Microsoft Learn — SQL Server connection pooling: https://learn.microsoft.com/en-us/dotnet/framework/data/adonet/sql-server-connection-pooling
- Microsoft Learn — Dependency injection guidelines: https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines
- Microsoft Learn — Finalizers (C#): https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/finalizers
- Microsoft Learn — Object.Finalize: https://learn.microsoft.com/en-us/dotnet/api/system.object.finalize
- Microsoft Learn — GC.SuppressFinalize: https://learn.microsoft.com/en-us/dotnet/api/system.gc.suppressfinalize
- Microsoft Learn — GC.AddMemoryPressure: https://learn.microsoft.com/en-us/dotnet/api/system.gc.addmemorypressure
- Microsoft Learn — GC.RemoveMemoryPressure: https://learn.microsoft.com/en-us/dotnet/api/system.gc.removememorypressure
- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — SafeHandle: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.safehandle
- Microsoft Learn — SafeHandle.ReleaseHandle: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.safehandle.releasehandle
- Microsoft Learn — SafeHandleZeroOrMinusOneIsInvalid: https://learn.microsoft.com/en-us/dotnet/api/microsoft.win32.safehandles.safehandlezeroorminusoneisinvalid
- Microsoft Learn — Native interoperability best practices: https://learn.microsoft.com/en-us/dotnet/standard/native-interop/best-practices
- Microsoft Learn — ObjectDisposedException.ThrowIf: https://learn.microsoft.com/en-us/dotnet/api/system.objectdisposedexception.throwif
- Microsoft Learn — StreamWriter constructors: https://learn.microsoft.com/en-us/dotnet/api/system.io.streamwriter.-ctor
- Microsoft Learn — StreamWriter.Dispose: https://learn.microsoft.com/en-us/dotnet/api/system.io.streamwriter.dispose
- Microsoft Learn — StreamWriter.DisposeAsync: https://learn.microsoft.com/en-us/dotnet/api/system.io.streamwriter.disposeasync
- dotnet/runtime — Book of the Runtime, Threading (Finalizer Thread): https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/threading.md
- .NET Blog — Finalization implementation details: https://devblogs.microsoft.com/dotnet/finalization-implementation-details/
- .NET Blog — Finalization uncovered: https://devblogs.microsoft.com/dotnet/finalization-uncovered/
- .NET Blog — Clearing up some confusion over finalization and other areas in GC: https://devblogs.microsoft.com/dotnet/clearing-up-some-confusion-over-finalization-and-other-areas-in-gc/
