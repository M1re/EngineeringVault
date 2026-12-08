---
publish: true
title: IDisposable and Finalizers
created: 2026-12-06
modified: 2026-12-08T14:13:58.369Z
published: 2026-12-08T14:13:58.369Z
tags:
  - idisposable
  - memory-management
  - garbage-collection
summary: Как правильно реализовать IDisposable и IAsyncDisposable, что runtime делает с объектом, у которого есть финализатор, зачем SafeHandle и когда нужен GC.AddMemoryPressure.
status: done
order: 5
prereqs:
  - "[[Memory Management]]"
  - "[[Garbage Collection]]"
---

> [!summary]
> `Dispose` освобождает ресурс в известный момент, а финализатор освобождает его когда-нибудь потом, если `Dispose` забыли.
> Правильный `Dispose` идемпотентен и не бросает исключений, а вместо своего финализатора в современном .NET используют `SafeHandle`.
> Главное — написать Dispose pattern без ошибок и понимать, почему объект с финализатором живёт дольше и почему GC не видит native-память.

Основы (`using`, зачем `Dispose`, почему финализатор дорогой) — в [[Memory Management]].

## The Dispose Pattern

Как правильно реализовать `IDisposable` в классе, который владеет файлом или другим `IDisposable`, и зачем нужен `Dispose(bool disposing)`?

Правило владения: кто создал ресурс, тот его и освобождает. Класс, который создал `IDisposable` и хранит его в поле, сам реализует `IDisposable`. Объект, полученный снаружи (через конструктор, из DI), класс не освобождает: он им не владеет.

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

Правила для `Dispose`, у каждого своя причина:

1. Повторный вызов безопасен и ничего не делает. `Dispose` могут вызвать несколько раз разные объекты.
2. `Dispose` не бросает исключений. Он обычно работает в `finally`, и если он бросит, остальная очистка в этом `finally` не выполнится.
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

`Dispose()` вызывает `Dispose(true)`, затем `GC.SuppressFinalize(this)`. Сам `Dispose()` не делают `virtual`. Наследник переопределяет `Dispose(bool)` и в конце вызывает `base.Dispose(disposing)`. Если наследник забудет этот вызов, ресурсы базового класса не освободятся детерминированно.

## IAsyncDisposable

Почему `Dispose()` у объекта, который пишет в сеть, может заблокировать поток пула, и что меняет `IAsyncDisposable`?

Как это ломается:

1. `OrderCsvUploader` пишет CSV заказов через `StreamWriter` в сетевой поток.
2. Последние строки лежат в буфере `StreamWriter`.
3. `Dispose()` записывает буфер в поток синхронно, как часть `Dispose`.
4. Поток сетевой, поэтому это сетевой I/O. Поток пула стоит и ждёт сеть. Под нагрузкой такие ожидания могут исчерпать пул потоков (thread pool starvation, см. [[Threads and the Thread Pool]]).

`IAsyncDisposable` объявляет один метод: `ValueTask DisposeAsync()`. `await using` вызывает его сам. `StreamWriter.DisposeAsync` записывает буфер асинхронно, и поток возвращается в пул, пока сеть отвечает.

```csharp
// ❌ BAD: Dispose → синхронный flush в сеть: поток пула ждёт
using var uploader = new OrderCsvUploader(networkStream);

// ✅ GOOD: await using вызывает DisposeAsync
await using var uploader = new OrderCsvUploader(networkStream);

// в sealed OrderCsvUploader : IDisposable, IAsyncDisposable
// _writer = new StreamWriter(networkStream, leaveOpen: true): поток принадлежит вызывающему
public ValueTask DisposeAsync() => _writer.DisposeAsync(); // flush без блокировки потока
```

`IAsyncDisposable` реализуют, когда освобождение ресурса делает I/O: stream, writer, `DbConnection`, клиент брокера сообщений. Обычно класс реализует оба интерфейса: `IDisposable` для синхронного кода, `IAsyncDisposable` для асинхронного. Если реализован только `IAsyncDisposable`, код, который знает только `IDisposable`, объект не освободит, а обычный `using` с ним даже не скомпилируется (ошибка CS8418).

`sealed` классу хватает одного `DisposeAsync()`. У класса, который не `sealed`, `DisposeAsync()` сначала ждёт `protected virtual ValueTask DisposeAsyncCore()`, затем вызывает `Dispose(disposing: false)` и `GC.SuppressFinalize(this)`. Здесь `false`, потому что managed-поля уже асинхронно освободил `DisposeAsyncCore`, и остаётся только unmanaged.

Что DI делает с такими сервисами, разобрано в [[Dependency Injection]].

## Finalization Queue and Freachable

Что происходит с объектом, у которого есть финализатор, от `new` до освобождения памяти, и на каком потоке выполняется финализатор?

`Finalizer` в C# пишется как `~InvoiceRenderer()`. Компилятор превращает его в override `Object.Finalize`: тело уходит в `try`, а в `finally` стоит вызов `base.Finalize()`. Поэтому финализаторы цепочки наследования выполняются от наследника к базе.

Путь объекта по шагам:

1. При создании объекта runtime записывает его в finalization queue.
2. Сборка находит объект недостижимым. GC видит его в finalization queue и переносит ссылку в freachable queue (finalization-reachable).
3. Freachable queue — root. Объект и всё, на что он ссылается, снова достижимы. GC не освобождает их, а повышает в следующее поколение.
4. GC будит отдельный finalizer thread. Он один на процесс и по очереди вызывает `Finalize` у объектов из freachable queue.
5. Теперь на объект никто не ссылается. Его освободит одна из следующих сборок, которая соберёт его новое, старшее поколение. Итого нужно минимум две сборки.

Что из этого следует:

- Объект и весь его граф доживают до gen 1 или gen 2. Чем это дорого, разобрано в [[Garbage Collection]] (mid-life crisis).
- Порядок финализаторов не определён, даже если один объект ссылается на другой.
- `GC.SuppressFinalize` ставит бит в заголовке объекта, и runtime не вызывает его финализатор. Память такого объекта освобождается раньше, без лишней сборки.
- Если сборок нет, финализаторы мёртвых объектов не вызываются вовсе.

Финализатор не гарантирован. .NET Core и .NET 5+ не вызывают финализаторы при завершении процесса. Поэтому финализатор не место для flush файла или отправки метрик. Для очистки при выходе есть событие `AppDomain.ProcessExit`.

Исключение в финализаторе завершает процесс, если хост не переопределил эту политику. Блоки `finally` и другие финализаторы при этом не выполняются.

`Resurrection` — финализатор сохраняет `this` в static поле или в другой живой объект, например `LastFailed = this;`. Объект снова достижим. Но его финализатор второй раз не вызовется, пока код не вызовет `GC.ReRegisterForFinalize(this)`, и даже тогда вызов не гарантирован. Свой ресурс объект при этом уже освободил, так что дальше живёт сломанный экземпляр.

## SafeHandle

Почему в современном .NET почти не пишут свой финализатор, даже когда класс держит native handle?

Пример: сервис счетов рендерит PDF через native-библиотеку вендора. Библиотека условная, `pdfnative`: `pdf_open` возвращает handle документа, `pdf_close` его закрывает.

`SafeHandle` — абстрактный класс из `System.Runtime.InteropServices`. Он хранит `IntPtr` native-ресурса (handle в Windows, file descriptor в Unix) и сам его закрывает. Наследник переопределяет два члена: `IsInvalid` и `ReleaseHandle()`. Для handle, у которого 0 и -1 значат «нет handle», есть готовая база `SafeHandleZeroOrMinusOneIsInvalid` из `Microsoft.Win32.SafeHandles`, и `IsInvalid` в ней уже реализован.

`P/Invoke` — вызов функции native-библиотеки из C#. Функцию объявляют как `static extern` метод с атрибутом `[DllImport]`.

```csharp
internal sealed class PdfDocumentHandle : SafeHandleZeroOrMinusOneIsInvalid
{
    private PdfDocumentHandle() : base(ownsHandle: true) { } // экземпляр создаёт P/Invoke, как в примерах документации

    // единственное место, где закрывается handle; runtime вызовет его один раз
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

- Финализатор уже написан. `ReleaseHandle` вызовется ровно один раз: из `Dispose` или из финализатора, даже при гонке двух `Dispose`.
- Подсчёт ссылок. P/Invoke-вызов увеличивает счётчик ссылок `SafeHandle` и уменьшает его по завершении. Handle не закроется, пока его ещё использует native-вызов. Это защита от handle recycling: Windows активно переиспользует номера handle, и закрытый номер может уже указывать на чужой ресурс.
- P/Invoke принимает и возвращает `SafeHandle` вместо `IntPtr`, так что сырой handle не гуляет по коду.

Класс, который владеет `SafeHandle`, — это простой случай из первого раздела: `sealed`, `Dispose()` без своего финализатора (код — в In Production). Готовые наследники уже есть в .NET: `SafeFileHandle`, `SafeWaitHandle`.

## GC.AddMemoryPressure

Почему процесс занял 2 GB, а GC не запускается?

GC знает только managed-память и планирует сборки по ней. Он не выделяет и не освобождает unmanaged-память. Managed-обёртка документа весит несколько десятков байт. Native-буфер под страницы может весить десятки мегабайт, и GC его не видит. Обёртка уже в gen 2, а gen 2 сборки редкие: финализаторы ждут, native-память растёт.

`GC.AddMemoryPressure(long bytesAllocated)` сообщает runtime о большом выделении unmanaged-памяти. Учитывает её runtime, а не сам GC: он ведёт счёт добавленного давления и запускает gen2-сборку, если считает её полезной.

`AddMemoryPressure` вызывают после выделения native-памяти, `RemoveMemoryPressure` после освобождения. Убирают ровно столько байт, сколько добавили, иначе долго работающее приложение теряет в производительности.

Эти методы помогают только типам, которые освобождают ресурс исключительно финализатором. Типу с Dispose pattern, где финализатор лишь страхует забытый `Dispose`, они не нужны. Пример такого типа: документ отдают нескольким потребителям, ни один не знает, когда закончили остальные, и handle закрывает только финализатор `SafeHandle`.

Trade-off: подсказка ускоряет сборку и вызов финализаторов, но память всё равно освобождается в момент, который выбирает runtime. Освобождение в известный момент даёт только `Dispose` через `using`.

## Pitfalls & Trade-offs

1. **Освобождение чужого объекта.** `OrderCsvUploader` получил `Stream` от вызывающего кода и обернул его в `StreamWriter`. `StreamWriter.Dispose` вызывает `Dispose` и у переданного потока, если не передан `leaveOpen: true`. Вызывающий потом пишет в закрытый поток и получает `ObjectDisposedException`. Исправление: `leaveOpen: true` или вообще не освобождать то, чем класс не владеет.
   ```csharp
   // ❌ BAD: Dispose writer'а закроет и поток вызывающего
   _writer = new StreamWriter(stream);
   // ✅ GOOD: leaveOpen: true — поток принадлежит вызывающему
   _writer = new StreamWriter(stream, leaveOpen: true);
   ```
2. **Финализатор трогает managed-объекты.** Логгер, другой `IDisposable`, static кэш. Порядок финализации не определён, и этот объект мог быть уже финализирован или освобождён. Если обращение бросит исключение, процесс завершится.
   ```csharp
   // ❌ _logger мог быть уже финализирован; исключение здесь завершит процесс
   ~InvoiceRenderer() => _logger.LogWarning("InvoiceRenderer was not disposed");
   ```
3. **Медленный финализатор.** Финализатор ждёт lock, сеть или COM-вызов. Finalizer thread один, и пока он стоит, финализаторы за ним не выполняются. Объекты во freachable queue остаются root вместе со своим графом, поэтому память растёт, хотя утечки в коде нет. Как это найти в дампе, разобрано в [[Memory Leaks]]. Финализатор страхует от забытого `Dispose`, а платите вы лишней сборкой, повышением поколения и зависимостью от одного потока.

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

> [!qard]- Как правильно реализовать `IDisposable`, и зачем нужен `Dispose(bool disposing)`?
> Для `sealed` класса с managed-полями хватает одного `Dispose()`, который освобождает поля. `Dispose(bool)` нужен классу, который не `sealed` или сам держит unmanaged-ресурс.
> `disposing: true` значит вызов из `Dispose()`: освобождаем всё. `false` значит вызов из финализатора: только unmanaged, managed-поля могли уже финализироваться.
> В любом варианте `Dispose` идемпотентен и не бросает исключений, иначе остальная очистка в `finally` не выполнится.

> [!qard]- Что происходит с объектом с финализатором от создания до освобождения памяти?
> При создании runtime записывает объект в finalization queue. Когда сборка находит его недостижимым, ссылка переходит в freachable queue. Эта очередь — root, и объект с графом повышается в поколении.
> Finalizer thread, один на процесс, вызывает `Finalize`, и только более поздняя сборка освобождает память: минимум две сборки.
> `GC.SuppressFinalize` убирает объект из этой цепочки, и память освобождается раньше. При завершении процесса в .NET 5+ финализаторы не вызываются.

> [!qard]- Что такое resurrection, и почему это плохо?
> Финализатор сохраняет `this` в static поле или живой объект, и объект снова достижим.
> Второй раз финализатор не вызовется без `GC.ReRegisterForFinalize`, и даже тогда вызов не гарантирован.
> Объект при этом уже освободил свой ресурс, так что дальше живёт сломанный экземпляр.

> [!qard]- Зачем `SafeHandle`, если можно написать финализатор?
> `SafeHandle` уже содержит финализатор и гарантирует, что `ReleaseHandle` вызовется один раз.
> P/Invoke увеличивает его счётчик ссылок на время вызова. Поэтому handle не закроется посреди native-вызова, и Windows не отдаст его номер другому ресурсу.
> Классу-владельцу свой финализатор не нужен, хватает простого `Dispose()`. Документация прямо советует `SafeHandle` и не советует финализаторы.

## Related

- [[Memory Management]] — хаб: `using`, зачем `Dispose`, почему финализатор дорогой.
- [[Garbage Collection]] — поколения, повышение и mid-life crisis.
- [[Memory Leaks]] — поиск утечек и забитой finalizer queue в дампе.
- [[Dependency Injection]] — кто и когда освобождает сервисы.
- [[Threads and the Thread Pool]] — thread pool starvation.

## References

- Microsoft Learn — Implement a Dispose method: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-dispose
- Microsoft Learn — Implement a DisposeAsync method: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-disposeasync
- Microsoft Learn — Dispose pattern (Framework Design Guidelines): https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/dispose-pattern
- Microsoft Learn — Cleaning up unmanaged resources: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/unmanaged
- Microsoft Learn — Finalizers (C#): https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/finalizers
- Microsoft Learn — Object.Finalize: https://learn.microsoft.com/en-us/dotnet/api/system.object.finalize
- Microsoft Learn — GC.SuppressFinalize: https://learn.microsoft.com/en-us/dotnet/api/system.gc.suppressfinalize
- Microsoft Learn — GC.ReRegisterForFinalize: https://learn.microsoft.com/en-us/dotnet/api/system.gc.reregisterforfinalize
- Microsoft Learn — GC.AddMemoryPressure: https://learn.microsoft.com/en-us/dotnet/api/system.gc.addmemorypressure
- Microsoft Learn — GC.RemoveMemoryPressure: https://learn.microsoft.com/en-us/dotnet/api/system.gc.removememorypressure
- Microsoft Learn — Fundamentals of garbage collection: https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals
- Microsoft Learn — SafeHandle: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.safehandle
- Microsoft Learn — SafeHandleZeroOrMinusOneIsInvalid: https://learn.microsoft.com/en-us/dotnet/api/microsoft.win32.safehandles.safehandlezeroorminusoneisinvalid
- Microsoft Learn — Native interoperability best practices: https://learn.microsoft.com/en-us/dotnet/standard/native-interop/best-practices
- Microsoft Learn — ObjectDisposedException.ThrowIf: https://learn.microsoft.com/en-us/dotnet/api/system.objectdisposedexception.throwif
- Microsoft Learn — StreamWriter constructors: https://learn.microsoft.com/en-us/dotnet/api/system.io.streamwriter.-ctor
- Microsoft Learn — StreamWriter.Dispose: https://learn.microsoft.com/en-us/dotnet/api/system.io.streamwriter.dispose
- Microsoft Learn — StreamWriter.DisposeAsync: https://learn.microsoft.com/en-us/dotnet/api/system.io.streamwriter.disposeasync
- Microsoft Learn — Errors in using statements: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/using-statement-declaration-errors
- dotnet/runtime — Book of the Runtime, Threading (Finalizer Thread): https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/threading.md
- .NET Blog — Finalization implementation details: https://devblogs.microsoft.com/dotnet/finalization-implementation-details/
- .NET Blog — Finalization uncovered: https://devblogs.microsoft.com/dotnet/finalization-uncovered/
- .NET Blog — Clearing up some confusion over finalization and other areas in GC: https://devblogs.microsoft.com/dotnet/clearing-up-some-confusion-over-finalization-and-other-areas-in-gc/
