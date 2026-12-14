---
publish: true
title: Span and Memory
created: 2026-07-09
modified: 2026-12-14T16:30:47.799Z
published: 2026-12-14T16:30:47.799Z
tags:
  - span
  - memory-management
  - performance
summary: "Slice без копий, правила ref struct, stackalloc, Memory<T> для async-кода, ArrayPool и MemoryPool: как убрать аллокации с горячего пути и не получить чужие данные в ответе."
status: done
order: 5
prereqs:
  - "[[Stack vs Heap]]"
  - "[[Value vs Reference Types]]"
---

> [!summary]
> `Span<T>` и `Memory<T>` дают работать с частью массива, строки или стека без копирования. `stackalloc` и пулы буферов убирают аллокации совсем.
> Цена: компилятор ограничивает, где живёт span, а за арендованный буфер отвечает ваш код. Ошибка размера или владения в проде даёт падение процесса или чужие данные в ответе клиенту.

## Span<T> and Slicing

Как распарсить строку заказа `"SKU-42;3;19.90"` без единой аллокации? Начнём с того, почему `Substring` аллоцирует новую строку, а slice `ReadOnlySpan<char>` — нет.

`Span<T>` — окно в непрерывный кусок памяти: массив, `string` (как `ReadOnlySpan<char>`) или память из `stackalloc`. Он хранит две вещи: ссылку на элементы и длину. Slice создаёт новый span со сдвинутым началом и меньшей длиной. Данные при этом не копируются.

Значит, span — это окно в чужие данные. Запись через slice меняет исходный массив:

```csharp
decimal[] prices = [19.90m, 4.50m, 7.00m];
Span<decimal> firstTwo = prices.AsSpan(0, 2);
firstTwo[0] = 0m; // prices[0] тоже стал 0: slice не копирует данные
```

`string.AsSpan()` возвращает `ReadOnlySpan<char>` над теми же символами. `text[1..4]` и `array[1..4]` копируют (новая строка и новый массив), `span[1..4]` — нет.

BCL умеет форматировать прямо в span: `TryFormat` из `ISpanFormattable` (.NET 6+) пишет число в `Span<char>`, его реализуют `int` и `decimal`.

Разбить строку на поля тоже можно без `string[]`. С .NET 8 `Split` на span пишет значения `Range` в переданный `Span<Range>`, а с .NET 9 есть перегрузка для `foreach`, которая отдаёт `Range` по одному. Каждый `Range` режет исходный span:

```csharp
// ❌ BAD: string[] и три новые строки на каждую строку файла
string[] parts = line.Split(';'); // "SKU-42;3;19.90"
int quantity = int.Parse(parts[1]);

// ✅ GOOD (.NET 9+)
ReadOnlySpan<char> span = line.AsSpan();
int quantity = 0, field = 0;
foreach (Range r in span.Split(';'))
{
    if (field == 1) { quantity = int.Parse(span[r]); break; } // slice, без новой строки
    field++;
}
```

Аллокация возвращается там, где из span делают строку: `span.ToString()` или `new string(span)`. Поэтому строку создают только для того, что действительно нужно сохранить.

## ref struct Rules

Почему компилятор не даёт положить `Span<T>` в поле класса или использовать его после `await`?

`ref struct` — тип, экземпляры которого живут только на стеке и не могут попасть в кучу. `Span<T>` и `ReadOnlySpan<T>` — ref struct. Причины две. Span хранит `ref T`, который может указывать в середину массива (interior pointer), а такие ссылки GC разрешает только на стеке. И span — два поля: на куче другой поток мог бы прочитать новую ссылку со старой длиной (tearing). Плюс span может указывать на `stackalloc`-память во frame метода, которой не станет после `return`. Поэтому компилятор запрещает:

- делать его полем класса или обычной struct;
- приводить к `object` (boxing);
- захватывать в lambda или локальную функцию;
- делать элементом массива.

Поле типа `Span<T>` разрешено только в `ref struct`, в классе это ошибка CS8345. Такой `ref struct` подчиняется тем же правилам, поэтому span в нём в безопасности.

С `await` похожее ограничение. До C# 13 переменную ref struct нельзя было объявить в async-методе. С C# 13 можно, но span, созданный до `await`, нельзя использовать после него. В iterator то же правило для `yield return`. Как устроен async-метод, разобрано в [[Async and Await]].

Ещё C# 13 разрешил `ref struct` реализовать интерфейс, но привести его к интерфейсу нельзя: это boxing.

Компилятор следит, откуда пришла память каждого span. Span над массивом из кучи можно вернуть из метода, span над `stackalloc` этого метода — нельзя. Пример в документации даёт на это ошибку CS8352:

```csharp
public sealed class SignatureBuffer
{
    private readonly byte[] _data = new byte[32];
    public Span<byte> Shared() => _data; // можно: массив в куче переживёт метод
    public Span<byte> Temp() { Span<byte> temp = stackalloc byte[32]; return temp; } // CS8352: frame не станет после return
}
```

`scoped` (C# 11) обещает компилятору, что значение не уйдёт из метода. Его встречают в сигнатурах BCL и в подсказках компилятора.

## stackalloc

Когда `stackalloc` выгоднее массива из `ArrayPool`, и чем он опасен?

`stackalloc` резервирует буфер во frame текущего метода. Буфер исчезает, когда метод возвращает управление, раньше освободить его нельзя. Как устроены stack frame, разобрано в [[Stack vs Heap]]. Если результат присвоить `Span<T>`, `unsafe` не нужен.

Что это даёт: память не в куче, GC её не собирает. И нет `Return`, который можно забыть.

Пример — проверка подписи webhook от платёжного провайдера. HMAC — хеш тела запроса с общим секретным ключом. Сервис считает HMAC сам и сравнивает с подписью из заголовка. HMAC-SHA256 всегда даёт 32 байта, поэтому размер буфера — константа:

```csharp
static bool IsValidSignature(ReadOnlySpan<byte> secret, ReadOnlySpan<byte> body, ReadOnlySpan<byte> received)
{
    Span<byte> expected = stackalloc byte[HMACSHA256.HashSizeInBytes]; // 32 байта, константа с .NET 7
    HMACSHA256.HashData(secret, body, expected); // span-перегрузка с .NET 6
    return CryptographicOperations.FixedTimeEquals(expected, received);
}
```

`FixedTimeEquals` сравнивает за время, которое не зависит от значений байт, поэтому подпись не подобрать по времени ответа.

Правила:

1. Размер — маленькая константа или ограничен порогом: слишком большой `stackalloc` бросает `StackOverflowException`. В примере документации порог `MaxStackLimit = 1024`, для `byte` это 1024 байта. Выбирать его советуют осторожно: доступный стек зависит от окружения.
2. Не в цикле: память уходит только при выходе из метода, поэтому буфер выделяют до цикла и переиспользуют.
3. Содержимое нового буфера не определено: сначала пишем, потом читаем.

Pattern с порогом: маленькая длина — `stackalloc`, большая — `ArrayPool<T>.Shared.Rent`.

## Memory<T> and async

Почему `Stream.ReadAsync` принимает `Memory<byte>`, а не `Span<byte>`?

`Memory<T>` — такое же окно, но `readonly struct`, а не `ref struct`. Поэтому он может лежать в куче: в поле класса и через `await`. Для async-кода span не подходит, и ради этого появились `Memory<T>`, `IMemoryOwner<T>` и `MemoryPool<T>`.

С данными работают через `.Span`. Свойство ничего не копирует, но обращение к нему дорогое, поэтому результат кладут в локальную переменную.

`Stream.ReadAsync(Memory<byte>, CancellationToken)` возвращает `ValueTask<int>`: число прочитанных байт. Оно может быть меньше буфера, а 0 значит конец потока. Поэтому дальше режем по `read`, а не по длине буфера.

Рабочий pattern: async-метод держит `Memory<T>`, а синхронную работу между `await` делает метод, который принимает span. Документация так и советует: в синхронном API параметр — `Span<T>`.

```csharp
async Task<int> CountLinesInChunkAsync(Stream body, byte[] buffer, CancellationToken ct)
{
    int read = await body.ReadAsync(buffer.AsMemory(), ct); // один ReadAsync: только первый кусок тела
    return CountLines(buffer.AsSpan(0, read)); // между await работаем со Span в синхронном методе
}

// MemoryExtensions.Count считает вхождения значения в span (.NET 8+)
static int CountLines(ReadOnlySpan<byte> data) => data.Count((byte)'\n');
```

Для строк есть `string.AsMemory()`: он даёт `ReadOnlyMemory<char>`, и такой slice строки можно сохранить в поле или передать в async-метод.

`Memory<T>` можно хранить, поэтому появляется вопрос владения. Правила из официальных guidelines:

1. У буфера один владелец, и освобождает буфер он. Владение можно передать, после этого прежний владелец буфер не трогает.
2. Метод принимает `Memory<T>` и возвращает `Task` — он не использует буфер после того, как задача завершилась, упала или отменена.
3. Код, которому передали буфер, не держит ссылку на него после того, как владелец буфер освободил.

## ArrayPool and MemoryPool

Когда `ArrayPool<T>.Shared` не подходит, и кто должен вернуть буфер, если он ушёл в другой метод?

`ArrayPool<T>.Shared` — общий пул массивов. `Rent` выдаёт массив не короче запрошенного, `Return` кладёт его обратно. Массив может быть длиннее и не обнулён. После `Return` буфер не трогают и второй раз не возвращают: use-after-free и double-free документация называет серьёзной уязвимостью. Возврат в `finally` — обычная практика, чтобы исключение не потеряло буфер:

```csharp
byte[] buffer = ArrayPool<byte>.Shared.Rent(256_000); // длина может быть больше запрошенной
try
{
    int written = exporter.WriteCsv(orders, buffer);
    await output.WriteAsync(buffer.AsMemory(0, written), ct); // пишем только записанное
}
finally
{
    ArrayPool<byte>.Shared.Return(buffer); // после Return буфер не трогаем
}
```

`Return(array, clearArray: true)` очищает массив, если пул оставляет его себе. Тогда следующий `Rent` не увидит прежнее содержимое. Это нужно для номеров карт, токенов и персональных данных.

Главное ограничение `ArrayPool` в другом: массив не знает, кто им владеет. `MemoryPool<T>.Shared.Rent(minBufferSize)` возвращает `IMemoryOwner<T>`: `IDisposable`, который держит `Memory<T>`. Владение становится типом. Цена: на каждый `Rent` создаётся объект-владелец, и `Dispose` надо не забыть:

- кто держит `IMemoryOwner<T>`, тот вызывает `Dispose` или передаёт владельца дальше, но не то и другое; метод с таким параметром принимает владение;
- `Dispose` нельзя вызывать, пока кто-то ещё читает память.

В исходниках рантайма (деталь реализации, не контракт) `MemoryPool<T>.Shared` берёт массив из `ArrayPool<T>.Shared`, и `.Memory` покрывает весь массив. Поэтому `.Memory` может быть длиннее запрошенного, и его режут:

```csharp
using IMemoryOwner<byte> owner = MemoryPool<byte>.Shared.Rent(4096); // Dispose вернёт буфер в пул
Memory<byte> buffer = owner.Memory[..4096];
```

Что выбрать:

| Инструмент | Когда |
|---|---|
| `stackalloc` | маленький буфер известного размера, синхронный код |
| `ArrayPool<T>` | любой размер, `Rent` и `Return` в одном методе |
| `MemoryPool<T>` | буфер переживает метод или уходит в другой компонент асинхронно |

## Pitfalls & Trade-offs

1. **`stackalloc` с длиной из запроса.** Endpoint нормализует имя покупателя в `stackalloc char[name.Length]`. Клиент присылает имя в несколько мегабайт, и процесс падает вместе со всеми запросами в работе: `StackOverflowException` не ловится (почему, в [[Stack vs Heap]]).

   Один запрос роняет под. Решение: порог и пул выше порога. Порог ограничивает только ветку `stackalloc`, поэтому длину входа проверяем отдельно.

   ```csharp
   // ❌ BAD
   Span<char> normalized = stackalloc char[request.CustomerName.Length]; // длину выбирает клиент

   // ✅ GOOD (максимальную длину имени уже проверила валидация запроса)
   const int MaxStackChars = 256;
   int len = request.CustomerName.Length;
   char[]? rented = null;
   Span<char> buf = len <= MaxStackChars
       ? stackalloc char[len]
       : (rented = ArrayPool<char>.Shared.Rent(len)); // большой буфер берём из пула
   try
   {
       // Normalize пишет имя в buf и возвращает число записанных символов
       int written = CustomerNames.Normalize(request.CustomerName, buf);
       return new string(buf[..written]);
   }
   finally { if (rented is not null) ArrayPool<char>.Shared.Return(rented); }
   ```

2. **Запись всего арендованного массива.** Клиент открывает свой чек, а в конце файла видит позиции чужого заказа. Экспорт арендовал `Rent(4096)` и записал в ответ весь `buffer`, вместе с хвостом от прошлого запроса. Решение: резать по `written`, для чувствительных данных добавить `clearArray: true`.

   ```csharp
   await response.Body.WriteAsync(buffer, ct);                     // ❌ весь массив: хвост от прошлого запроса
   await response.Body.WriteAsync(buffer.AsMemory(0, written), ct); // ✅ только записанное
   ```

3. **Span везде «ради производительности».** Выигрыш: ноль аллокаций на горячем пути, например на разборе каждой строки импорта в 1 GB. Цена: код сложнее, нет lambda, нет span после `await`, синхронные куски выносятся в отдельные методы. На редко вызываемом коде эффект минимален, сначала нужен замер. Аллокации показывает BenchmarkDotNet с `[MemoryDiagnoser]`, он не включён по умолчанию (см. [[Benchmarking]]). Переписываем только горячий путь.

## In Production

Обработчик webhook от платёжного провайдера. Он арендует буфер в `ArrayPool<byte>.Shared`, читает тело и запускает запись в аудит без `await`, чтобы ответить быстрее. Потом `finally` возвращает буфер в пул.

Что происходит под нагрузкой:

1. `Return` срабатывает, пока аудит ещё пишет из буфера.
2. Следующий webhook арендует тот же массив и пишет в него своё тело.
3. В аудит уходит половина одного платежа и половина другого.

Исключения нет, тесты проходят. Симптом: записи аудита не парсятся как JSON или содержат id двух платежей. Это use-after-free: порча и утечка данных.

```csharp
// ❌ BAD: аудит читает буфер, который finally уже вернул в пул
int read = await WebhookBody.ReadAsync(Request.Body, buffer, ct); // читает тело целиком
_ = _audit.WriteAsync(buffer.AsMemory(0, read)); // не ждём
// finally { ArrayPool<byte>.Shared.Return(buffer); }

// ✅ GOOD: у аудита своя копия и своё владение
IMemoryOwner<byte> owner = MemoryPool<byte>.Shared.Rent(read);
buffer.AsSpan(0, read).CopyTo(owner.Memory.Span); // копия тела в буфер аудита
_ = _audit.WriteAsync(owner, read); // владение перешло к аудиту, здесь owner больше не трогаем

public async Task WriteAsync(IMemoryOwner<byte> owner, int length) // AuditWriter
{
    using (owner) // Dispose после записи вернёт буфер в пул
    {
        await _log.AppendAsync(owner.Memory[..length]); // _log пишет записи по одной
    }
}
```

Проще, если задержка позволяет: дождаться `await _audit.WriteAsync(...)` до `Return`. У fire-and-forget своя цена: исключение аудита теряется, а запись может оборваться при остановке.

## Questions

> [!qard]- Чем `Span<T>` отличается от `Memory<T>`, и когда вы возьмёте каждый?
> `Span<T>` — `ref struct`: ссылка + длина, живёт только на стеке. `Memory<T>` — `readonly struct` без этого ограничения: её можно хранить в поле и держать через `await`.
> В синхронном API параметр — `Span<T>`, и компилятор не даст увести буфер за пределы метода. В async-коде держим `Memory<T>`, а между `await` работаем со span в синхронном методе.
> Цена `Memory<T>`: компилятор уже не защищает, и правила владения соблюдает ваш код.

> [!qard]- Как отдать арендованный буфер в фоновую задачу?
> Нельзя отдать массив из `ArrayPool` и сразу вызвать `Return`: задача будет читать буфер, который уже достался другому запросу.
> Варианты: дождаться задачи до `Return`; или скопировать данные в `IMemoryOwner<T>` из `MemoryPool<T>` и передать владение задаче, а она вызовет `Dispose` после работы.
> Правило: у буфера один владелец, и после передачи прежний владелец буфер не трогает.

> [!qard]- Как распарсить строку без аллокаций, и где аллокация всё равно появится?
> `line.AsSpan()`, затем slice: в отличие от `Substring`, он ничего не копирует. Поля режет `Split` на span: он отдаёт `Range` вместо `string[]`.
> Аллокация появляется в `ToString()` и `new string(span)`, то есть там, где из slice делают строку.
> Это стоит делать только на горячем пути и после замера: код с span сложнее.

> [!qard]- Когда `stackalloc` уместен, а когда опасен?
> Уместен для маленького буфера известного размера в синхронном коде: нет кучи, нет GC, нечего возвращать в пул.
> Опасен, когда длину задаёт вход: переполнение стека процесс не переживает. Нужен порог (в примере документации 1024 байта) и `ArrayPool` выше него.
> Ещё он не для циклов: каждая итерация добавляет буфер во frame до выхода из метода.

> [!qard]- Какие ошибки делают с `ArrayPool<T>`, и чем помогает `MemoryPool<T>`?
> Массив длиннее запрошенного и хранит старые данные, а в ответ пишут весь массив. Используют массив после `Return` или возвращают дважды: это use-after-free и double-free, порча и утечка данных.
> `clearArray: true` очищает массив, который пул оставляет себе. `MemoryPool<T>` выдаёт `IMemoryOwner<T>`: владелец виден в типе, `Dispose` возвращает буфер, а передача параметра передаёт обязанность.
> Цена: лишний объект-владелец и дисциплина `Dispose`.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — все заметки темы.
- [[Stack vs Heap]] — stack frame, размер стека, почему `StackOverflowException` убивает процесс.
- [[Value vs Reference Types]] — семантика копирования, `readonly struct`, `in`.
- [[Garbage Collection]] — pinning, LOH, POH.
- [[Object Pooling]] — устройство пулов, `ObjectPool<T>`, размеры пулов, `SkipLocalsInit`.
- [[Strings and StringBuilder]] — `string.Create` и форматирование без аллокаций.
- [[Async and Await]] — state machine async-метода.
- [[Benchmarking]] — замер аллокаций с `[MemoryDiagnoser]`.
- [[System.IO.Pipelines]] — `IBufferWriter<T>`, `PipeWriter`, `ReadOnlySequence<T>`.

## References

- Stephen Toub — All About Span: Exploring a New .NET Mainstay (MSDN Magazine): https://learn.microsoft.com/en-us/archive/msdn-magazine/2018/january/csharp-all-about-span-exploring-a-new-net-mainstay
- Microsoft Learn — What's new in C# 13 (ref struct в async и iterator): https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Memory- and span-related types: https://learn.microsoft.com/en-us/dotnet/standard/memory-and-spans/
- Microsoft Learn — Memory<T> and Span<T> usage guidelines: https://learn.microsoft.com/en-us/dotnet/standard/memory-and-spans/memory-t-usage-guidelines
- Microsoft Learn — Span<T> struct: https://learn.microsoft.com/en-us/dotnet/api/system.span-1
- Microsoft Learn — Memory<T> struct: https://learn.microsoft.com/en-us/dotnet/api/system.memory-1
- Microsoft Learn — Memory<T>.Span: https://learn.microsoft.com/en-us/dotnet/api/system.memory-1.span
- Microsoft Learn — MemoryExtensions.AsSpan: https://learn.microsoft.com/en-us/dotnet/api/system.memoryextensions.asspan
- Microsoft Learn — ref struct types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/ref-struct
- Microsoft Learn — Ref safety errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/ref-safety-errors
- Microsoft Learn — CS8352: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs8352
- Microsoft Learn — Write safe and efficient C# code: https://learn.microsoft.com/en-us/dotnet/csharp/write-safe-efficient-code
- Microsoft Learn — stackalloc expression: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/stackalloc
- Microsoft Learn — Indices and ranges: https://learn.microsoft.com/en-us/dotnet/csharp/tutorials/ranges-indexes
- Microsoft Learn — ISpanFormattable: https://learn.microsoft.com/en-us/dotnet/api/system.ispanformattable
- Microsoft Learn — What's new in .NET 9 libraries: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/libraries
- Microsoft Learn — MemoryExtensions.Split: https://learn.microsoft.com/en-us/dotnet/api/system.memoryextensions.split
- Microsoft Learn — MemoryExtensions.Count: https://learn.microsoft.com/en-us/dotnet/api/system.memoryextensions.count
- Microsoft Learn — Stream.ReadAsync: https://learn.microsoft.com/en-us/dotnet/api/system.io.stream.readasync
- Microsoft Learn — HMACSHA256.HashData: https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.hmacsha256.hashdata
- Microsoft Learn — HMACSHA256.HashSizeInBytes: https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.hmacsha256.hashsizeinbytes
- Microsoft Learn — CryptographicOperations.FixedTimeEquals: https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cryptographicoperations.fixedtimeequals
- Microsoft Learn — ArrayPool<T>.Rent: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1.rent
- Microsoft Learn — ArrayPool<T>.Return: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1.return
- Microsoft Learn — MemoryPool<T>.Rent: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.memorypool-1.rent
- Microsoft Learn — MemoryPool<T>.Shared: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.memorypool-1.shared
- Microsoft Learn — IMemoryOwner<T>: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.imemoryowner-1
- dotnet/runtime — MemoryPool.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Memory/src/System/Buffers/MemoryPool.cs
- dotnet/runtime — ArrayMemoryPool.ArrayMemoryPoolBuffer.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Memory/src/System/Buffers/ArrayMemoryPool.ArrayMemoryPoolBuffer.cs
- dotnet/runtime — SharedArrayPool.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Buffers/SharedArrayPool.cs
- BenchmarkDotNet — Diagnosers: https://benchmarkdotnet.org/articles/configs/diagnosers.html
