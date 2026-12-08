---
publish: true
title: Span and Memory
created: 2026-07-09
modified: 2026-12-08T14:13:58.370Z
published: 2026-12-08T14:13:58.370Z
tags:
  - span
  - memory-management
  - performance
summary: "Срезы без копий, правила ref struct и scoped, stackalloc, Memory<T> для async-кода, ArrayPool и MemoryPool: как убрать аллокации с горячего пути и не получить чужие данные в ответе."
status: done
order: 7
prereqs:
  - "[[Memory Management]]"
  - "[[Stack vs Heap]]"
---

> [!summary]
> `Span<T>` и `Memory<T>` дают работать с частью массива, строки или стека без копирования. `stackalloc` и пулы буферов убирают аллокации совсем.
> Цена: компилятор ограничивает, где живёт span, а за арендованный буфер отвечает ваш код. Ошибка размера или владения в проде даёт падение процесса или чужие данные в ответе клиенту.

Основы (что такое `Span<T>`, запреты `ref struct`, `Span` против `Memory`) — в хабе [[Memory Management]]. Здесь то, что спрашивают дальше.

## Span<T> and Slicing

Почему `Substring` в парсере заказов аллоцирует новую строку, а срез `ReadOnlySpan<char>` — нет?

`Span<T>` хранит две вещи: ссылку на элементы и длину. Срез создаёт новый span со сдвинутым началом и меньшей длиной. Данные при этом не копируются.

Значит, span — это окно в чужие данные. Запись через срез меняет исходный массив:

```csharp
decimal[] prices = [19.90m, 4.50m, 7.00m];
Span<decimal> firstTwo = prices.AsSpan(0, 2);
firstTwo[0] = 0m; // prices[0] тоже стал 0: срез не копирует данные
```

`ReadOnlySpan<T>` — версия только для чтения, и её можно построить поверх `string`. `string.AsSpan()` возвращает `ReadOnlySpan<char>` над теми же символами.

`text[1..4]` и `array[1..4]` копируют (это `Substring` и новый массив), `span[1..4]` — нет.

BCL умеет парсить и форматировать прямо в span. `int.Parse` и `decimal.Parse` принимают `ReadOnlySpan<char>`. `TryFormat` из `ISpanFormattable` пишет число в `Span<char>`, его реализуют `int` и `decimal`.

Разбить строку на поля тоже можно без `string[]`. `Split` на span (.NET 9+) отдаёт в `foreach` значения `Range`, и каждый `Range` режет исходный span:

```csharp
// ❌ BAD: string[] и три новые строки на каждую строку файла
string[] parts = line.Split(';'); // "SKU-42;3;19.90"
int quantity = int.Parse(parts[1]);

// ✅ GOOD (.NET 9+)
ReadOnlySpan<char> span = line.AsSpan();
int quantity = 0, field = 0;
foreach (Range r in span.Split(';'))
{
    if (field == 1) { quantity = int.Parse(span[r]); break; } // срез, без новой строки
    field++;
}
```

Аллокация возвращается там, где из span делают строку: `span.ToString()` или `new string(span)`. Поэтому строку создают только для того, что действительно нужно сохранить.

## ref struct and scoped

Почему компилятор не даёт положить `Span<T>` в поле класса, а свой `ref struct` с полем `Span<T>` — разрешает?

Span может указывать на `stackalloc`-память кадра (подробно в хабе), поэтому `ref struct` не может попасть в кучу, и компилятор это проверяет.

`ref struct` с полем `Span<T>` подчиняется тем же правилам: он тоже живёт только на стеке, поэтому span в нём в безопасности. Поле типа `Span<T>` разрешено только в `ref struct`, в классе это ошибка CS8345. Так устроен `Utf8JsonReader` из System.Text.Json: это `ref struct`, и поэтому он не поддерживает async напрямую.

C# 13 ослабил правила:

- `ref struct` может реализовать интерфейс, но привести его к интерфейсу нельзя: это boxing.
- Generic-параметр с `allows ref struct` принимает `ref struct` как аргумент типа.
- Переменную `ref struct` можно объявить в async-методе, но нельзя использовать её после `await`: значение не переживает границу `await`. В iterator — то же для `yield return`.

Компилятор следит, откуда пришла память каждого span. Span над массивом из кучи можно вернуть из метода. Span над `stackalloc` этого метода вернуть нельзя: ошибка CS8352.

```csharp
public sealed class SignatureBuffer
{
    private readonly byte[] _data = new byte[32];
    public Span<byte> Shared() => _data; // можно: массив в куче переживёт метод
    public Span<byte> Temp() { Span<byte> temp = stackalloc byte[32]; return temp; } // CS8352: кадра не станет после return
}
```

`scoped` (C# 11) на параметре или локальной переменной `ref struct` обещает компилятору, что значение не уйдёт из метода: вернуть его или сохранить наружу — ошибка компиляции. В прикладном коде его пишут редко. Зато его нужно узнавать в сигнатурах BCL и в ошибках компилятора, которые предлагают добавить `scoped` как исправление.

## stackalloc

Когда `stackalloc` выгоднее массива из `ArrayPool`, и чем он опасен?

`stackalloc` резервирует буфер в кадре текущего метода. Буфер исчезает, когда метод возвращает управление, раньше освободить его нельзя. Как устроены кадры, разобрано в [[Stack vs Heap]]. Если результат присвоить `Span<T>`, `unsafe` не нужен.

Что это даёт: память не в куче, GC её не собирает. И нет `Return`, который можно забыть.

Пример — проверка подписи webhook от платёжного провайдера. HMAC — хеш тела запроса с общим секретным ключом. Сервис считает HMAC сам и сравнивает с подписью из заголовка. HMAC-SHA256 всегда даёт 32 байта, поэтому размер буфера — константа:

```csharp
static bool IsValidSignature(ReadOnlySpan<byte> secret, ReadOnlySpan<byte> body, ReadOnlySpan<byte> received)
{
    Span<byte> expected = stackalloc byte[HMACSHA256.HashSizeInBytes]; // 32 байта всегда: размер известен заранее
    HMACSHA256.HashData(secret, body, expected);
    return CryptographicOperations.FixedTimeEquals(expected, received);
}
```

`HashData` пишет HMAC в переданный span (.NET 6+), константа `HashSizeInBytes` есть с .NET 7. `FixedTimeEquals` сравнивает за время, которое зависит от длины, но не от значений байт. Поэтому атакующий не подберёт подпись по времени ответа.

Правила и их причины:

1. Размер — маленькая константа или ограничен порогом. Стек конечен, и слишком большой `stackalloc` бросает `StackOverflowException`. Документация берёт порог `MaxStackLimit = 1024` (в элементах, не в байтах: `char[1024]` — это 2 KB) и советует выбирать его осторожно: доступный стек зависит от окружения.
2. Не в цикле: документация советует выделить буфер до цикла и переиспользовать его. Причина следует из правила освобождения: память уходит только при выходе из метода, поэтому каждая итерация добавляет новый буфер в тот же кадр.
3. Язык не гарантирует содержимое. По умолчанию компилятор ставит флаг `.locals init`, и буфер обнуляется, на что уходит время. С `[SkipLocalsInit]` обнуления нет, и в буфере лежит мусор. Поэтому сначала пишем, потом читаем.

Шаблон с порогом: маленькая длина — `stackalloc`, большая — `ArrayPool<T>.Shared.Rent`.

## Memory<T> and async

Почему `Stream.ReadAsync` принимает `Memory<byte>`, а не `Span<byte>`?

`Memory<T>` — `readonly struct`, а не `ref struct`, поэтому может лежать в куче: в поле класса и через `await`. Он хранит ссылку на объект с данными (массив, `MemoryManager<T>`, у `ReadOnlyMemory<T>` ещё `string`), а не `ref`-поле.

Span для async-кода не подходит, и ради этого есть `Memory<T>`, `IMemoryOwner<T>` и `MemoryPool<T>`. Почему `await` мешает span, разобрано в хабе [[Memory Management]].

`Stream.ReadAsync(Memory<byte>, CancellationToken)` возвращает `ValueTask<int>`: число прочитанных байт. Оно может быть меньше буфера, а 0 значит конец потока. Поэтому дальше режем по `read`, а не по длине буфера.

Рабочий шаблон: async-метод держит `Memory<T>`, а синхронную работу между `await` делает метод, который принимает span. Документация так и советует: в синхронном API параметр — `Span<T>`.

```csharp
async Task<int> CountLinesInChunkAsync(Stream body, byte[] buffer, CancellationToken ct)
{
    int read = await body.ReadAsync(buffer.AsMemory(), ct); // один ReadAsync: только первый кусок тела
    return CountLines(buffer.AsSpan(0, read)); // между await работаем со Span в синхронном методе
}

// MemoryExtensions.Count считает вхождения значения в span (.NET 8+)
static int CountLines(ReadOnlySpan<byte> data) => data.Count((byte)'\n');
```

Для строк есть `string.AsMemory()`: он даёт `ReadOnlyMemory<char>`. Такой срез строки можно сохранить в поле или передать в async-метод.

`Memory<T>` можно хранить, поэтому появляется вопрос владения. Правила из официальных guidelines:

1. У буфера один владелец, и освобождает буфер он. Владение можно передать, после этого прежний владелец буфер не трогает.
2. Метод принимает `Memory<T>` и возвращает `void` — после возврата он не использует буфер. Возвращает `Task` — не использует после того, как задача завершилась, упала или отменена.
3. Потребитель не держит ссылку на буфер после того, как владелец его освободил.

## ArrayPool and MemoryPool

Когда `ArrayPool<T>.Shared` не подходит, и кто должен вернуть буфер, если он ушёл в другой метод?

`Return(array, clearArray: true)` очищает массив, если пул оставляет его себе. Тогда следующий `Rent` не увидит прежнее содержимое. Это нужно для номеров карт, токенов и персональных данных. Если пул массив выбрасывает, содержимое не меняется.

`ArrayPool<T>.Shared` — общий пул по умолчанию для `T`. Он отдаёт массив из пула, если подходящий есть, иначе аллоцирует новый.

Главное ограничение `ArrayPool` в другом: массив не знает, кто им владеет. `MemoryPool<T>.Shared.Rent(minBufferSize)` возвращает `IMemoryOwner<T>`: `IDisposable`, который держит `Memory<T>`. Владение становится типом:

- кто держит `IMemoryOwner<T>`, тот обязан вызвать `Dispose` или передать владельца дальше, но не то и другое;
- метод с параметром `IMemoryOwner<T>` принимает владение;
- `Dispose` нельзя вызывать, пока кто-то ещё читает память.

В исходниках рантайма `MemoryPool<T>.Shared` берёт массив из `ArrayPool<T>.Shared`, `.Memory` покрывает весь массив, а `Dispose` возвращает массив в пул. Поэтому `.Memory` может быть длиннее запрошенного, и его режут:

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

1. **`stackalloc` с длиной из запроса.** Endpoint нормализует имя покупателя в `stackalloc char[name.Length]`. Что происходит:

   1. Клиент присылает имя длиной в несколько мегабайт.
   2. Буфер не помещается в стек потока, и `stackalloc` бросает `StackOverflowException`.
   3. Его нельзя поймать в `try`/`catch`, и процесс завершается вместе со всеми запросами в работе (почему, в [[Stack vs Heap]]).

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

2. **Запись всего арендованного массива.** `Rent(4096)` может вернуть массив длиннее, и в его хвосте лежит чек прошлого запроса: массив не очищен. Если записать в ответ весь `buffer`, клиент получит чужие данные. Решение: всегда резать по записанной длине, для чувствительных данных добавить `clearArray: true`.

   ```csharp
   await response.Body.WriteAsync(buffer, ct);                     // ❌ весь массив: хвост от прошлого запроса
   await response.Body.WriteAsync(buffer.AsMemory(0, written), ct); // ✅ только записанное
   ```

3. **Span везде «ради производительности».** Выигрыш: ноль аллокаций на горячем пути, например на разборе каждой строки импорта в 1 GB. Цена: код сложнее, нет lambda, нет span после `await`, синхронные куски выносятся в отдельные методы. Документация говорит прямо: на редко вызываемом коде эффект минимален, сначала нужен замер. Аллокации показывает BenchmarkDotNet с `[MemoryDiagnoser]`, он не включён по умолчанию. Переписываем только горячий путь.

## In Production

Обработчик webhook от платёжного провайдера. Он арендует буфер в `ArrayPool<byte>.Shared`, читает тело и запускает запись в аудит без `await`, чтобы ответить быстрее. Потом `finally` возвращает буфер в пул.

Что происходит под нагрузкой:

1. `Return` срабатывает, пока аудит ещё пишет из буфера.
2. Следующий webhook арендует тот же массив и пишет в него своё тело.
3. В аудит уходит половина одного платежа и половина другого.

Исключения нет, тесты проходят. Симптом: записи аудита не парсятся как JSON или содержат id двух платежей. Это use-after-free, который документация называет серьёзной уязвимостью: порча и утечка данных.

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

Исправляется именно повторное использование буфера. Параллельные записи в один `Stream` — отдельная проблема, поэтому `_log` пишет по одной записи. Параметр `IMemoryOwner<T>` означает, что аудит принял владение, и отправитель больше не использует буфер. Проще, если задержка позволяет: дождаться `await _audit.WriteAsync(...)` до `Return`. Fire-and-forget имеет свою цену: исключение аудита теряется, а запись может оборваться при остановке.

## Questions

> [!qard]- Чем `Span<T>` отличается от `Memory<T>`, и когда вы возьмёте каждый?
> `Span<T>` — `ref struct`: ссылка + длина, живёт только на стеке. `Memory<T>` — обычная `readonly struct` (объект, индекс, длина), её можно хранить в поле и держать через `await`.
> В синхронном API параметр — `Span<T>`, и компилятор не даст увести буфер за пределы метода. В async-коде держим `Memory<T>`, а между `await` работаем со span в синхронном методе.
> Цена `Memory<T>`: компилятор уже не защищает, и правила владения соблюдает ваш код.

> [!qard]- Как отдать арендованный буфер в фоновую задачу?
> Нельзя отдать массив из `ArrayPool` и сразу вызвать `Return`: задача будет читать буфер, который уже достался другому запросу.
> Варианты: дождаться задачи до `Return`; или скопировать данные в `IMemoryOwner<T>` из `MemoryPool<T>` и передать владение задаче, а она вызовет `Dispose` после работы.
> Правило: у буфера один владелец, и после передачи прежний владелец буфер не трогает.

> [!qard]- Как распарсить строку без аллокаций, и где аллокация всё равно появится?
> `line.AsSpan()`, затем срезы: срез span ничего не копирует, в отличие от `Substring`. `int.Parse` и `decimal.Parse` принимают `ReadOnlySpan<char>`, `TryFormat` пишет в `Span<char>`. С .NET 9 `Split` на span отдаёт `Range` без `string[]`.
> Аллокация появляется в `ToString()` и `new string(span)`, то есть там, где из среза делают строку.
> Это стоит делать только на горячем пути и после замера: код с span сложнее.

> [!qard]- Когда `stackalloc` опасен?
> Когда длину задаёт вход. Слишком большой `stackalloc` бросает `StackOverflowException`, который нельзя поймать, и процесс падает со всеми запросами.
> Ещё два риска: `stackalloc` в цикле копит память в кадре до выхода из метода, а содержимое буфера язык не гарантирует (с `[SkipLocalsInit]` там мусор).
> Решение: порог (в документации `MaxStackLimit = 1024`), выше него `ArrayPool`, плюс отдельная проверка длины входа.

> [!qard]- Какие ошибки делают с `ArrayPool<T>`, и чем помогает `MemoryPool<T>`?
> Массив длиннее запрошенного и хранит старые данные, а в ответ пишут весь массив. Используют массив после `Return` или возвращают дважды: это use-after-free и double-free, порча и утечка данных.
> `clearArray: true` очищает массив, который пул оставляет себе. `MemoryPool<T>` выдаёт `IMemoryOwner<T>`: владелец виден в типе, `Dispose` возвращает буфер, а передача параметра передаёт обязанность.
> Цена: лишний объект-владелец и дисциплина `Dispose`.

## Related

- [[Memory Management]] — хаб: основы `Span<T>`, запреты `ref struct`, базовый `ArrayPool`.
- [[Stack vs Heap]] — кадры стека, размер стека, почему `StackOverflowException` убивает процесс.
- [[Value vs Reference Types]] — семантика копирования, `readonly struct`, `in`.
- [[Garbage Collection]] — pinning, POH, `Memory<T>.Pin()`.
- [[System.IO.Pipelines]] — `IBufferWriter<T>`, `PipeWriter`, `ReadOnlySequence<T>`.

## References

- Microsoft Learn — What's new in C# 13 (ref struct в async и iterator): https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13
- Microsoft Learn — SkipLocalsInit attribute: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/attributes/general#skiplocalsinit-attribute
- Microsoft Learn — Memory- and span-related types: https://learn.microsoft.com/en-us/dotnet/standard/memory-and-spans/
- Microsoft Learn — Memory<T> and Span<T> usage guidelines: https://learn.microsoft.com/en-us/dotnet/standard/memory-and-spans/memory-t-usage-guidelines
- Microsoft Learn — Span<T> struct: https://learn.microsoft.com/en-us/dotnet/api/system.span-1
- Microsoft Learn — Memory<T> struct: https://learn.microsoft.com/en-us/dotnet/api/system.memory-1
- Microsoft Learn — ref struct types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/ref-struct
- Microsoft Learn — Ref safety errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/ref-safety-errors
- Microsoft Learn — CS8352: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs8352
- Microsoft Learn — Write safe and efficient C# code: https://learn.microsoft.com/en-us/dotnet/csharp/write-safe-efficient-code
- Microsoft Learn — stackalloc expression: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/stackalloc
- Microsoft Learn — Indices and ranges: https://learn.microsoft.com/en-us/dotnet/csharp/tutorials/ranges-indexes
- Microsoft Learn — What's new in .NET 9 libraries: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/libraries
- Microsoft Learn — MemoryExtensions.Split: https://learn.microsoft.com/en-us/dotnet/api/system.memoryextensions.split
- Microsoft Learn — HMACSHA256.HashData: https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.hmacsha256.hashdata
- Microsoft Learn — CryptographicOperations.FixedTimeEquals: https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cryptographicoperations.fixedtimeequals
- Microsoft Learn — ArrayPool<T>.Return: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.arraypool-1.return
- Microsoft Learn — MemoryPool<T>.Rent: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.memorypool-1.rent
- Microsoft Learn — IMemoryOwner<T>: https://learn.microsoft.com/en-us/dotnet/api/system.buffers.imemoryowner-1
- dotnet/runtime — SharedArrayPool.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Buffers/SharedArrayPool.cs
- BenchmarkDotNet — Diagnosers: https://benchmarkdotnet.org/articles/configs/diagnosers.html
