---
publish: true
title: IDisposable and Finalizers
created: 2026-12-06
modified: 2026-12-19T12:20:50.022Z
published: 2026-12-19T12:20:50.022Z
tags:
  - idisposable
  - memory-management
  - garbage-collection
summary: Dispose закрывает файл или соединение в ту же секунду, когда его вызвали, а финализатор — запасной путь, который GC запустит когда-нибудь или не запустит вовсе. Поэтому ресурсы закрывают через using, а финализаторы сами почти не пишут.
format: focused
status: in-progress
order: 4
---

> [!summary]
> GC освобождает только память, а файлы, сокеты и соединения с базой закрывает `Dispose`, и закрывает сразу. Финализатор — страховка на случай, если `Dispose` забыли: он сработает когда-нибудь или не сработает вовсе. Поэтому ресурсы закрывают через `using`, а финализаторы сами почти не пишут.

## Unmanaged Resources

GC освобождает память, но не знает, что объект держит открытый файл или соединение с базой. Такие вещи называют unmanaged resource — ресурс операционной системы или внешнего сервера, который объект взял и должен вернуть. Это file handle — номер открытого файла, который выдала ОС, а ещё сокет или физическое соединение с SQL Server.

Возьмём `SqlConnection`. `Open` берёт физическое соединение из пула, а `Dispose` возвращает его обратно. По умолчанию в пуле 100 соединений. Если `Dispose` забыть, соединение остаётся занятым, пока до брошенного объекта не доберётся GC.

А GC приходит, когда кончился бюджет на выделение памяти, а не когда у пула кончились соединения. Поэтому под нагрузкой пул кончается намного раньше:

```text
Пул соединений, Max Pool Size = 100

запрос #1    --> conn 1          занято, Dispose не вызван
запрос #2    --> conn 2          занято, Dispose не вызван
...
запрос #100  --> conn 100        занято, Dispose не вызван
запрос #101  --> ждёт 15 секунд  --> InvalidOperationException
```

Сто первый запрос ждёт 15 секунд и падает с `InvalidOperationException`: «Timeout expired… prior to obtaining a connection from the pool». Памяти при этом сколько угодно, а сервис уже не отвечает.

Чтобы отдавать ресурс в известный момент, есть `IDisposable` — интерфейс с одним методом `Dispose()`. Объект закрывает ресурс сразу, как только его позвали, не дожидаясь GC.

## The using Statement

`Dispose` должен выполниться на любом выходе из метода, в том числе по исключению. Писать для этого `try/finally` руками не нужно: `using` делает это за вас, компилятор сам разворачивает его в `try/finally`.

```csharp
using (var connection = new SqlConnection(connectionString))
{
    connection.Open();
    // ...
}
// компилятор превращает это примерно в:
var connection = new SqlConnection(connectionString);
try { connection.Open(); /* ... */ }
finally { if (connection != null) ((IDisposable)connection).Dispose(); }
```

Объект создаётся до `try`. Если упал сам конструктор, диспоузить нечего, и `finally` не нужен.

С C# 8 есть using declaration — `using var connection = ...;` без фигурных скобок. Такой объект диспоузится в конце блока, где объявлен, обычно в конце метода.

Отсюда частая мелочь в production. Метод сделал запрос к базе через `using var connection`, а потом ещё секунду ходит во внешний HTTP-сервис. Всё это время соединение держится занятым, хотя уже не нужно. В длинном методе лучше блок `using (...) { }`: он отдаёт ресурс ровно там, где закрылась скобка.

Если таких переменных в блоке несколько, они диспоузятся в обратном порядке: последняя объявленная — первой.

## Resource Ownership

Вызывать `Dispose` должен тот, кто создал объект, а не каждый, кто им пользуется. Если класс сам открыл файл в конструкторе и держит его в поле, он владелец. Значит, он тоже реализует `IDisposable` и в своём `Dispose` закрывает поле.

Объект, который пришёл в конструктор или параметром, вам не принадлежит. Закроете его — и сломаете того, кто передал. Обёртки здесь коварны: `StreamReader` по умолчанию закрывает поток, который ему дали. Если поток ещё нужен, есть `new StreamReader(stream, leaveOpen: true)`: reader закроется, а поток останется открытым.

| Как появился объект | Кто вызывает `Dispose` |
|---|---|
| `new` внутри метода | этот метод, через `using` |
| `new` в конструкторе, лежит в поле | класс-владелец в своём `Dispose` |
| пришёл в конструктор или параметром | не вы |
| создан DI-контейнером | контейнер |
| `AddSingleton(new X())` | вы сами: контейнер его не создавал |

DI-контейнер диспоузит то, что создал сам. Scoped и transient он закрывает в конце scope, то есть в конце HTTP-запроса. Singleton — при остановке приложения.

Поэтому сервис из конструктора руками не диспоузят. Контейнер отдаёт один и тот же scoped-объект всем сервисам запроса. Закроете его руками — следующий сервис получит уже закрытый объект.

Есть и обратная ловушка. Фоновый цикл берёт disposable transient прямо из корневого контейнера, а не из scope:

```csharp
// ReportWriter : IDisposable, зарегистрирован как transient
while (!ct.IsCancellationRequested)
    app.Services.GetRequiredService<ReportWriter>().Write(report); // ❌
```

Контейнер запоминает каждый такой объект, чтобы закрыть его при остановке приложения. Каждая итерация добавляет в этот список ещё один `ReportWriter`, и память растёт до перезапуска. Лечат scope-ом на каждую итерацию: `using var scope = app.Services.CreateScope()`.

## Finalizers

Если `Dispose` так и не вызвали, у класса остаётся последний шанс прибраться — метод, который вызовет сам GC. Это finalizer. В C# он пишется как `~ИмяКласса()`, а компилятор превращает его в override `Object.Finalize`.

```csharp
public sealed class NativeBuffer
{
    private readonly IntPtr _ptr = Marshal.AllocHGlobal(4096);

    ~NativeBuffer() => Marshal.FreeHGlobal(_ptr); // сработает когда-нибудь
}
```

Финализатор — страховка, а не способ закрывать ресурсы. На него нельзя рассчитывать сразу по четырём причинам:

- **Когда — неизвестно.** GC приходит, когда кончился бюджет на выделение памяти, а не когда у ОС кончились handle. Пока новых объектов мало, финализатор не вызовется, сколько бы handle ни висело.
- **При выходе из процесса не вызывается.** .NET Core и .NET 5+ не запускают финализаторы при завершении процесса. Что надо закрыть при остановке, закрывают через `Dispose`.
- **Порядок не определён.** Если объект A ссылается на B и у обоих есть финализаторы, B может быть уже финализирован, когда начнётся финализатор A. Поэтому финализатор трогает только свой native-ресурс, а не другие объекты.
- **Исключение убивает процесс.** Необработанное исключение в финализаторе завершает весь процесс, и никакие `finally` уже не выполнятся.

### Finalization Queue

Объект с финализатором освобождается минимум за две сборки, а не за одну. Проследим `NativeBuffer` из примера выше.

При `new` runtime видит, что у типа есть финализатор. Он записывает объект в список тех, у кого перед освобождением памяти надо вызвать финализатор. Этот список — finalization queue.

Потом на объект пропадают ссылки, и приходит сборка gen 0. Забрать память GC не может: финализатор ещё не выполнен. Он переносит объект в другой список — тех, чей финализатор пора вызвать. Это f-reachable queue.

Объект из этого списка снова считается живым вместе со всем, на что ссылается. Поэтому он переживает сборку и переезжает в gen 1.

Финализаторы из f-reachable queue по одному вызывает отдельный поток runtime — поток финализации. Он выполняет `~NativeBuffer()` и убирает объект из очереди.

Память освободит только следующая сборка gen 1, а она приходит гораздо реже, чем сборка gen 0.

```mermaid
flowchart TD
    N["new NativeBuffer()"] -->|"gen 0"| Q["finalization queue"]
    Q -->|"GC #1: ссылок нет"| F["f-reachable queue"]
    F -->|"пережил, теперь gen 1"| T["поток финализации"]
    T -->|"~NativeBuffer()"| D["финализатор выполнен"]
    D -->|"следующий GC gen 1"| G["память свободна"]
```

Вот за это и платите. Вместе с объектом в gen 1, а то и в gen 2, уезжает всё, на что он ссылается, и старшие поколения растут быстрее.

Хуже, если финализатор завис, например ждёт `lock`, который никто не отпустит. Поток финализации один, поэтому остальные финализаторы тоже встают. Очередь растёт, вместе с ней растёт память, а в дампе видно тысячи объектов, ждущих финализации.

## Dispose Pattern

Когда у класса есть и `Dispose`, и финализатор, код освобождения пишут один раз, а вызывают с двух сторон. Но сначала о том, когда всё это не нужно. Sealed-классу, у которого в полях только другие `IDisposable`, хватает одной строки: `public void Dispose() => _stream.Dispose();`. В прикладном коде так выглядит почти каждый класс.

Полный паттерн нужен классу, который сам держит native-ресурс или может стать базовым. Общий метод в нём — `Dispose(bool disposing)`: `Dispose()` вызывает его с `true`, а финализатор — с `false`.

```csharp
public class NativeBuffer : IDisposable
{
    private readonly StreamWriter _log = new("buffer.log");
    private readonly IntPtr _ptr = Marshal.AllocHGlobal(4096);
    private bool _disposed;

    public void Dispose() { Dispose(true); GC.SuppressFinalize(this); }
    ~NativeBuffer() => Dispose(false);
    // Dispose(bool) — ниже
}
```

Сам общий метод:

```csharp
protected virtual void Dispose(bool disposing)
{
    if (_disposed) return;
    if (disposing) _log.Dispose(); // другие объекты: только из Dispose()
    Marshal.FreeHGlobal(_ptr);     // native-память: на обоих путях
    _disposed = true;
}
```

```mermaid
flowchart LR
    D["Dispose()"] --> T["Dispose(true)"]
    D --> S["GC.SuppressFinalize"]
    S --> G["память в первом GC"]
    T --> M["_log.Dispose()"]
    T --> U["FreeHGlobal(_ptr)"]
    F["~NativeBuffer()"] --> FF["Dispose(false)"]
    FF --> U
```

`disposing` говорит, кто пришёл. `true` — вызвал ваш код, все поля живы, их можно закрывать. `false` — пришёл финализатор, и `_log` мог быть уже финализирован раньше нас, поэтому трогаем только свой native-ресурс. Метод сделан `protected virtual`, чтобы наследник переопределил его, закрыл своё и вызвал `base.Dispose(disposing)`.

`GC.SuppressFinalize(this)` ставит объекту отметку «финализатор не вызывать». Ресурс уже закрыт, поэтому GC не откладывает объект до финализатора и забирает память в первой же сборке, которая найдёт его недостижимым. Граф объекта при этом не уезжает в старшее поколение.

Флаг `_disposed` нужен потому, что `Dispose` обязан быть идемпотентным: второй вызов ничего не делает и не бросает исключение. А вот остальные методы после `Dispose` должны честно падать с `ObjectDisposedException`.

## SafeHandle

Свой финализатор в прикладном коде почти никогда не нужен. Посмотрите, как устроен `FileStream`: он не держит голый номер файла от ОС, а хранит его в отдельном объекте `SafeFileHandle`.

```mermaid
flowchart LR
    R["ReportWriter<br/>без финализатора"] --> FS["FileStream<br/>сбрасывает буфер"]
    FS --> H["SafeFileHandle"]
    H -->|"закрывает"| OS["handle ОС"]
```

Финализатор есть у обоих, но работа у них разная. Финализатор `FileStream` только дописывает буфер. Закрыть сам handle ОС — работа `SafeFileHandle`, и она выполнится, даже если код обёрток до этого не дойдёт.

`SafeFileHandle` — наследник `SafeHandle`. Это абстрактный класс runtime, который хранит handle ОС и закрывает его ровно один раз: в `Dispose` или в собственном финализаторе.

Если native-библиотека отдаёт вам `IntPtr`, пишут маленький наследник `SafeHandle` и говорят, как ресурс освобождать:

```csharp
sealed class NativeBufferHandle : SafeHandleZeroOrMinusOneIsInvalid // 0 и -1 считаются невалидным handle
{
    public NativeBufferHandle() : base(ownsHandle: true) =>
        SetHandle(Marshal.AllocHGlobal(4096));

    protected override bool ReleaseHandle()
    {
        Marshal.FreeHGlobal(handle);
        return true;
    }
}
```

Класс, который владеет таким handle, остаётся простым sealed `IDisposable`: в `Dispose` он вызывает `_handle.Dispose()`, и всё. Ни своего финализатора, ни `Dispose(bool)`.

Есть и вторая польза. Пока идёт native-вызов, `SafeHandle` не даст закрыть свой handle ни другому потоку, ни финализатору. С голым `IntPtr` финализатор может закрыть handle посреди вызова, а ОС может выдать тот же номер другому файлу, и запись уйдёт не туда.

## IAsyncDisposable

Некоторым объектам, чтобы закрыться, нужно сходить в сеть или на диск, и ждать этого синхронно — значит держать поток. Для них есть `IAsyncDisposable` — интерфейс с методом `DisposeAsync()`, который возвращает `ValueTask`. Вызывает его `await using`.

```csharp
await using var connection = new SqlConnection(connectionString);
await connection.OpenAsync(ct);
await using var transaction = await connection.BeginTransactionAsync(ct);
// ...
// в конце метода: await DisposeAsync() у transaction, потом у connection
```

`SqlConnection`, `FileStream` и `DbTransaction` реализуют оба интерфейса, и для своего класса документация называет это типичным вариантом. Если же сервис реализует только `IAsyncDisposable`, на нём спотыкаются в фоновых сервисах. Scope там часто закрывают синхронно: `using var scope = provider.CreateScope()`. Закрыть такой сервис синхронно контейнер не может и бросает `InvalidOperationException`: «type only implements IAsyncDisposable. Use DisposeAsync to dispose the container». Лечится одной строкой: `await using var scope = provider.CreateAsyncScope()` (.NET 6+). ASP.NET Core закрывает scope запроса асинхронно сам, поэтому в контроллерах этой ошибки не видно.

## Premature Disposal

Репозиторий возвращает запрос к базе, а `using` закрывает контекст раньше, чем запрос выполнился:

```csharp
public IEnumerable<Order> GetPaidOrders()
{
    using var db = new ShopContext();
    return db.Orders.Where(o => o.IsPaid); // ❌ SQL ещё не отправлен
}
```

LINQ к базе ленивый: `Where` только описывает запрос, а SQL уходит, когда вызывающий код начнёт `foreach`. К этому моменту метод уже вернул управление, а `using` уже вызвал `Dispose`:

```mermaid
sequenceDiagram
    participant C as Контроллер
    participant R as GetPaidOrders
    participant DB as ShopContext
    C->>R: вызов
    R->>DB: new ShopContext()
    R->>DB: Dispose() при выходе
    R-->>C: запрос без результата
    C->>DB: foreach, SQL
    DB-->>C: ObjectDisposedException
```

EF Core бросает `ObjectDisposedException`: «Cannot access a disposed context instance». Лечат материализацией внутри метода: `.ToList()` выполняет запрос, пока контекст жив.

С `Task` то же самое. Метод без `async` отдаёт ещё не завершённую задачу, а `using` тут же диспоузит reader, хотя чтение ещё идёт:

```csharp
public Task<string> ReadAsync(string path)
{
    using var reader = new StreamReader(path);
    return reader.ReadToEndAsync();       // ❌ reader закрыт, чтение ещё идёт
}
public async Task<string> ReadAsync(string path)
{
    using var reader = new StreamReader(path);
    return await reader.ReadToEndAsync(); // ✅ Dispose после чтения
}
```

Правило простое: если внутри `using` вы возвращаете ленивую последовательность или `Task`, сначала дождитесь результата через `ToList()` или `await`.

## Key Takeaways

- GC освобождает память, а не файлы, сокеты и соединения. Их закрывает `Dispose`, в момент вызова.
- Забытый `Dispose` у `SqlConnection` исчерпывает пул: память есть, а запросы падают по timeout.
- `using` разворачивается в `try/finally`; using declaration держит ресурс до конца блока.
- Диспоузит владелец. Сервисы из DI закрывает контейнер, руками их не трогают.
- Финализатор вызывается неизвестно когда, не вызывается при выходе из процесса в .NET Core и .NET 5+, а исключение в нём роняет процесс.
- Объект с финализатором проходит finalization queue и f-reachable queue и освобождается минимум за две сборки. `GC.SuppressFinalize` в `Dispose` это убирает.
- Свой финализатор почти не нужен: native-ресурс заворачивают в `SafeHandle`.
- `await using` и `IAsyncDisposable` — для закрытия с вводом-выводом; scope с такими сервисами закрывают через `CreateAsyncScope`.

## Questions

> [!qard]- Чем `Dispose` отличается от финализатора?
> `Dispose` вызывает ваш код в известный момент, и ресурс закрывается сразу. Финализатор вызывает GC когда-нибудь после того, как объект стал недостижим, а при выходе из процесса в .NET Core и .NET 5+ не вызывает вовсе.

> [!qard]- Вызовется ли `Dispose`, если внутри `using` вылетело исключение?
> Да. `using` разворачивается в `try/finally`, и `Dispose` стоит в `finally`.

> [!qard]- Как работает финализация?
> При создании объект с финализатором попадает в finalization queue. Когда он недостижим, GC переносит его в f-reachable queue, объект переживает сборку, поток финализации вызывает финализатор, и память освобождает только следующая сборка.

> [!qard]- Зачем `GC.SuppressFinalize(this)` в `Dispose`?
> Ресурс уже закрыт, и финализатор не нужен. Вызов ставит объекту отметку «финализатор не вызывать», поэтому GC освобождает его в первой же сборке и не переносит в старшее поколение.

> [!qard]- Зачем параметр `disposing` в `Dispose(bool)`?
> Он говорит, кто вызвал метод. При `true` вызвал ваш код, и можно закрывать другие объекты в полях; при `false` пришёл финализатор, эти объекты могли быть уже финализированы, поэтому освобождается только свой native-ресурс.

> [!qard]- Когда нужно писать свой финализатор?
> Почти никогда. Native-ресурс заворачивают в `SafeHandle`, у которого финализатор уже есть, а свой класс делают обычным `IDisposable`.

> [!qard]- Нужно ли вызывать `Dispose` у сервиса, полученного через DI?
> Нет. Контейнер закрывает то, что создал сам: scoped и transient в конце scope, singleton при остановке. Ручной `Dispose` сломает другие сервисы в том же scope.

> [!qard]- Почему метод с `using`, который возвращает `IEnumerable` из LINQ к базе, падает с `ObjectDisposedException`?
> Запрос ленивый и выполняется при `foreach`, а контекст к этому моменту уже закрыт `using`. Нужно материализовать результат через `ToList()` внутри метода.

## References

- [Implement a Dispose method — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-dispose)
- [Implement a DisposeAsync method — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/implementing-disposeasync)
- [Object.Finalize — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/fundamentals/runtime-libraries/system-object-finalize)
- [Finalizers (C# programming guide) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/finalizers)
- [using statement — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/using)
- [SafeHandle Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.interopservices.safehandle)
- [Dependency injection guidelines: disposal of services — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines)
- [SQL Server connection pooling — Microsoft Learn](https://learn.microsoft.com/en-us/sql/connect/ado-net/sql-server-connection-pooling)
- [Finalization implementation details — .NET Blog](https://devblogs.microsoft.com/dotnet/finalization-implementation-details/)
