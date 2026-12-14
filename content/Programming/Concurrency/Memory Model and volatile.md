---
publish: true
title: Memory Model and volatile
created: 2026-12-10
modified: 2026-12-14T16:22:43.070Z
published: 2026-12-14T16:22:43.070Z
tags:
  - concurrency
  - memory-model
  - lock-free
summary: Memory model — правила, в каком порядке другой поток видит чтения и записи; volatile даёт acquire/release-порядок, но не атомарность и не lock.
status: done
order: 17
prereqs:
  - "[[Race Conditions]]"
  - "[[Locks and Synchronization]]"
---

> [!summary]
> Memory model решает, в каком порядке другой поток увидит чтения и записи вашего потока. JIT и процессор переставляют операции, пока свой поток разницы не замечает. `volatile`, `Volatile.Read/Write`, `Interlocked` и `lock` ставят границы этим перестановкам.
> Это важно для lock-free кода: флаг остановки, публикация данных, ленивая инициализация. Ошибки здесь редкие, зависят от CPU и почти не воспроизводятся в тестах.

## Memory Model

Почему код, который верен в одном потоке, ломается в двух, хотя никто не делает `++` одновременно?

Memory model — правила, в каком порядке другой поток может увидеть чтения и записи этого потока. Компилятор, runtime и железо могут переставлять чтения и записи ради скорости. Свой поток разницы не замечает. Другой поток — замечает.

Кто переставляет:

- JIT. Компилятор C# операции с памятью не переставляет, а JIT переставляет. Например, читает поле один раз и дальше берёт значение из регистра.
- Процессор. При слабом порядке памяти в железе чтения и записи переставляются уже на уровне CPU.

.NET runtime строже ECMA-335: он не вводит лишних чтений и спекулятивных записей, а запись ссылки на новый объект — release для его полей.

Миф: `volatile` читает «мимо кэша процессора». На деле он запрещает JIT держать значение в регистре и задаёт порядок операций; свежесть он не обещает: volatile read может вернуть старое значение.

Data race — два потока обращаются к одному полю без синхронизации, и хотя бы один пишет ([[Race Conditions]]). Модель памяти нужна для lock-free кода. Под `lock` барьеры уже есть.

## Visibility and Hoisting

Почему фоновый цикл `while (!_stopRequested)` иногда не останавливается никогда?

Без `volatile` runtime вправе вынести чтение флага за цикл — это hoisting. Делает это JIT при оптимизации. Цикл больше не перечитывает поле и крутится вечно, хотя другой поток уже записал `true`.

Поведение недетерминировано: оно зависит от runtime, железа и оптимизаций. Поэтому тест может годами проходить.

`volatile` поле или `Volatile.Read` заставляют читать флаг на каждой итерации. Для остановки фоновой работы лучше подходит `CancellationToken`, см. [[CancellationToken]].

Диспетчер заказов крутит цикл, пока его не остановят из другого потока:

```csharp
public sealed class OrderDispatcher
{
    private bool _stopRequested;

    // Вызывает другой поток, например при остановке приложения.
    public void Stop() => _stopRequested = true;

    private void RunLoop()
    {
        // ❌ BAD: JIT может прочитать _stopRequested один раз и держать значение в регистре.
        // Тогда после Stop() цикл не увидит true и не завершится.
        while (!_stopRequested)
        {
            DispatchNextBatchFromMemory();
        }
    }

    private void RunLoopFixed()
    {
        // ✅ GOOD: volatile read на каждой итерации, чтение нельзя вынести из цикла.
        while (!Volatile.Read(ref _stopRequested))
        {
            DispatchNextBatchFromMemory();
        }
    }

    private void DispatchNextBatchFromMemory() { /* берёт заказы из очереди в памяти */ }
}
```

## Reordering on x86 and ARM

Может ли другой поток увидеть флаг `_loaded == true`, но ещё старые данные?

Pattern «message passing»: writer записывает данные, потом флаг. Reader проверяет флаг, потом читает данные. Если оба поля обычные, компилятор и процессор вправе переставить две записи.

x86-x64 — сильная модель TSO (Total Store Order): процессор не переставляет две записи и не переставляет два чтения. Единственная перестановка в его железе — store-load: более позднее чтение обгоняет более раннюю запись. Причина — store buffer, очередь записей ядра, которые другие ядра ещё не видят.

ARM — слабая модель: обычные чтения и записи могут переставляться свободно. Поэтому на ARM pattern с флагом и данными может сломаться. На x86-x64 он тоже может сломаться, если JIT закэширует чтение в регистре.

Практический риск: код годами работает на x64 и ломается после переезда на ARM64-серверы, например AWS Graviton или Azure Cobalt.

Что видит поток запросов, если запись флага стала видна раньше записи данных:

```mermaid
sequenceDiagram
    participant W as Warm-up thread
    participant M as Shared memory
    participant R as Request thread
    W->>M: _rules = LoadDiscountRules()
    W->>M: _loaded = true
    Note over M: запись _loaded стала видна раньше записи _rules
    R->>M: читает _loaded → true
    R->>M: читает _rules → null
    R-->>R: NullReferenceException
```

## Acquire and Release

Что именно гарантируют volatile read и volatile write?

Fence (memory barrier) — граница, через которую чтения и записи не переносятся.

Volatile write имеет release-семантику: ни одна более ранняя операция с памятью не переедет после неё. Всё, что поток записал до флага, видно вместе с флагом.

Volatile read имеет acquire-семантику: ни одна более поздняя операция не переедет до неё. Прочитав флаг, поток видит записи, сделанные до флага.

Работают они парой: release у writer-а, acquire у reader-а. Release заклеивает конверт, acquire вскрывает его, и содержимое не окажется снаружи.

Обе границы односторонние. Запись, за которой идёт чтение другого поля, они переставить разрешают.

| Операция | Гарантия |
|---|---|
| Обычное чтение или запись поля | Никакой: JIT и CPU могут переставлять |
| Volatile read (`Volatile.Read`, чтение `volatile` поля) | Acquire |
| Volatile write (`Volatile.Write`, запись `volatile` поля) | Release |
| Вход в `lock` (`Monitor.Enter`) | Acquire |
| Выход из `lock` (`Monitor.Exit`) | Release |
| `Interlocked.*`, `Interlocked.MemoryBarrier()` | Full fence в обе стороны |

Сервис скидок публикует правила для потоков запросов парой release/acquire:

```csharp
public sealed class DiscountCatalog
{
    private DiscountRules? _rules;
    private bool _loaded;

    // Поток прогрева: сначала данные, потом флаг.
    public void WarmUp()
    {
        _rules = DiscountRules.Load();
        Volatile.Write(ref _loaded, true); // release: запись _rules не переедет ниже
    }

    // Потоки запросов: сначала флаг, потом данные.
    public decimal PriceFor(Order order)
    {
        if (Volatile.Read(ref _loaded))    // acquire: чтение _rules не переедет выше
            return _rules!.Apply(order);
        return order.BasePrice;
    }
}
```

## volatile vs Volatile.Read/Write

Чем поле `volatile` отличается от вызова `Volatile.Read`, и чего `volatile` не делает?

Ключевое слово `volatile` делает volatile каждый доступ к полю. Эти доступы расставляет компилятор C#, а для runtime объявление поля ничего не меняет. Разрешены ссылочные типы, примитивы до 32 бит (`int`, `uint`, `short`, `ushort`, `byte`, `sbyte`, `char`, `float`, `bool`), enum на их основе, `IntPtr`/`UIntPtr`. `long` и `double` запрещены: атомарность их чтений и записей не гарантирована.

`Volatile.Read(ref x)` и `Volatile.Write(ref x, value)` дают ту же семантику, но для одного доступа. Поэтому через них должен идти каждый доступ к полю. Есть перегрузки для `long`, `double` и ссылочного `T`. Для 64-битных значений они атомарны даже на 32-битном процессоре. Ключевое слово `volatile` нельзя применить к элементам массива, а `Volatile.Read/Write` — можно.

Чего `volatile` не даёт:

- атомарности, кроме присваивания: `_count++` по-прежнему теряет обновления;
- защиты от гонок и взаимного исключения;
- порядка «запись, потом чтение другого поля».

`volatile` поле, переданное по `ref`, внутри метода уже не volatile: компилятор выдаёт warning CS0420. Исключение — вызовы `Interlocked`.

## Interlocked and Full Fences

Почему `Interlocked` надёжнее `volatile`, и нужен ли `volatile` полю, которое меняют только под `lock`?

`Interlocked` выполняет чтение-изменение-запись одной атомарной операцией. Каждый его метод — full fence: чтения и записи не переезжают через него ни в одну сторону. `Interlocked` дороже volatile-доступа: на x86-x64 это инструкция с префиксом `lock`, а volatile read/write — обычный `mov`. Взамен он даёт атомарность и full fence.

`CompareExchange` — основа lock-free обновления. Поток читает значение, вычисляет новое и записывает его, только если поле не изменилось. Если изменилось, поток повторяет попытку.

Вход в `lock` — acquire, выход — release. Поэтому полям, которые читают и пишут только под одним `lock`, `volatile` не нужен.

Счётчики и выбор между `lock` и `Interlocked` разобраны в [[Locks and Synchronization]].

Поток, получивший предложение поставщика, обновляет лучшую цену без `lock`:

```csharp
public sealed class BestOfferTracker
{
    private long _bestPriceCents = long.MaxValue;

    public void OnOffer(long priceCents)
    {
        long seen = Volatile.Read(ref _bestPriceCents);
        while (priceCents < seen)
        {
            // Записать, только если поле всё ещё равно seen.
            long actual = Interlocked.CompareExchange(ref _bestPriceCents, priceCents, seen);
            if (actual == seen)
                return;     // успех: наша цена записана
            seen = actual;  // другой поток успел раньше: сравниваем с его ценой
        }
    }
}
```

## Double-Checked Locking and Lazy<T>

Почему классический double-checked locking считали сломанным, и как в .NET лениво создать объект правильно?

Pattern: проверить `null` без `lock`, взять `lock`, проверить ещё раз, создать объект. Без `volatile` компилятор вправе переставить записи у создателя и чтения у reader-а. Тогда поток, прошедший первую проверку без `lock`, получит ссылку на недостроенный объект.

По спецификации ECMA C# pattern корректен с `volatile` полем (или `Volatile.Read/Write`). CoreCLR строже: запись ссылки на объект в общее поле — release для содержимого этого объекта. Но тот же документ просит не опираться на этот эффект для упорядочивания в целом.

На практике DCL руками не пишут: берут `Lazy<T>` или `LazyInitializer`. `Lazy<T>(Func<T>)` по умолчанию работает в режиме `ExecutionAndPublication`: фабрику выполняет только один поток. Перегрузки `LazyInitializer.EnsureInitialized` без `syncLock` при гонке может создать несколько объектов, сохранит один и не освободит остальные. Режимы `Lazy<T>` разобраны в [[Static Members and Type Initialization]].

Калькулятор налогов дорого создавать, поэтому его создают при первом обращении:

```csharp
public static class TaxCalculators
{
    // ❌ BAD: самописный double-checked locking на обычном поле.
    private static TaxCalculator? s_instance;
    private static readonly object s_sync = new();

    public static TaxCalculator Handwritten
    {
        get
        {
            if (s_instance is null)              // проверка без lock
            {
                lock (s_sync)
                {
                    if (s_instance is null)      // повторная проверка под lock
                        s_instance = new TaxCalculator(TaxRates.Load());
                    // По ECMA другой поток может увидеть ссылку раньше полей,
                    // записанных конструктором, и получить недостроенный объект.
                }
            }
            return s_instance!;
        }
    }

    // ✅ GOOD: режим по умолчанию ExecutionAndPublication, фабрику выполнит один поток.
    private static readonly Lazy<TaxCalculator> s_calculator =
        new(() => new TaxCalculator(TaxRates.Load()));

    public static TaxCalculator Instance => s_calculator.Value;
}
```

## Pitfalls & Trade-offs

1. **Тесты на x64 молчат.** Сервис проходит все тесты на x64-машинах и в x64-CI, а в проде на ARM64-узлах раз в несколько дней падает.
   На x86-x64 железо две записи не переставляет, поэтому тест её не поймает.
   Pattern-ы с флагом и данными проверяйте ревью, а не тестами.

2. **`volatile` — не `lock`.** Два потока одновременно видят `false` и оба греют кэш:
   ```csharp
   private volatile bool _warmedUp;
   public void EnsureWarm()
   {
       if (!_warmedUp) { WarmUpPriceCache(); _warmedUp = true; } // оба потока внутри
   }
   ```
   Порядок операций не равен взаимному исключению: нужен `lock`, `Interlocked.CompareExchange` или `Lazy<T>`.

3. **Store-load, алгоритм Деккера (Dekker).** Поток A пишет `_aClaimed = true` и читает `_bClaimed`; поток B — наоборот.
   Даже с `volatile` оба могут прочитать `false` и оба взять партию заказов.
   Исправление — `Interlocked.MemoryBarrier()` между записью и чтением в обоих потоках или `lock`.

4. **Разорванный `long` в 32-битном процессе.** Поле `long _lastOrderId` пишется двумя половинами.
   Reader может получить старшую половину от нового значения и младшую от старого.
   Читайте через `Volatile.Read(ref _lastOrderId)` или `Interlocked.Read`.

5. **Lock-free или `lock`.** Выигрыш lock-free — нет блокировок и переключений контекста на горячем пути.
   Плата — код, который трудно ревьюить, и баги, которые проявляются только на другом CPU.
   По умолчанию берите `lock`. Lock-free оставьте для одного поля (флаг, счётчик, замена ссылки) и только когда профайлер показал contention на `lock`.

## In Production

Сервис скидок, например, перевели с x64 на узлы ARM64 (Graviton). При старте фоновый прогрев загружает правила и ставит флаг. Потоки запросов проверяют флаг и применяют правила. Симптом: редкий `NullReferenceException` в первые секунды после деплоя. На x64 его не было, локально он не воспроизводится. Механизм — перестановка двух записей из раздела Reordering on x86 and ARM.

```csharp
// ❌ BAD: флаг и данные — два обычных поля.
public sealed class DiscountService(IDiscountRuleRepository repository)
{
    private DiscountRules? _rules;
    private bool _loaded;

    public async Task WarmUpAsync(CancellationToken ct)
    {
        _rules = await repository.LoadRulesAsync(ct);
        _loaded = true; // на ARM64 эта запись может стать видна раньше _rules
    }

    public decimal Apply(Order order) =>
        _loaded ? _rules!.Apply(order) : order.BasePrice;
}
```

Исправление: убрать второй флаг и публиковать одну ссылку парой release/acquire. Для большого состояния то же делают через неизменяемый snapshot, см. [[Immutable Collections]].

```csharp
// ✅ FIX: одна ссылка, release при публикации и acquire при чтении.
public sealed class DiscountService(IDiscountRuleRepository repository)
{
    private DiscountRules? _rules;

    public async Task WarmUpAsync(CancellationToken ct)
    {
        var rules = await repository.LoadRulesAsync(ct);
        Volatile.Write(ref _rules, rules); // release: правила собраны до публикации
    }

    public decimal Apply(Order order)
    {
        var rules = Volatile.Read(ref _rules); // acquire
        return rules is null ? order.BasePrice : rules.Apply(order);
    }
}
```

## Questions

> [!qard]- Что делает `volatile` в C# и чего он не гарантирует?
> Чтение `volatile` поля — acquire, запись — release, и JIT не выносит чтение из цикла.
> Он не делает `++` атомарным, не даёт взаимного исключения и не запрещает перестановку записи с последующим чтением.
> «Мимо кэша процессора» — миф: речь о порядке и регистрах, свежесть значения документация не обещает.

> [!qard]- Почему цикл по флагу остановки иногда висит вечно?
> JIT в оптимизированном коде может прочитать обычное поле один раз и держать его в регистре.
> Запись `true` из другого потока цикл так и не увидит; проявится это или нет — зависит от runtime и железа.
> Лечится `Volatile.Read` или `volatile` полем, а в прикладном коде — `CancellationToken`.

> [!qard]- Чем модель памяти x86 отличается от ARM и почему это важно .NET-разработчику?
> x86-x64 — TSO: переставляет только запись с последующим чтением через store buffer.
> ARM — слабая модель, обычные чтения и записи переставляются свободно.
> Код без барьеров, проверенный только на x64, может начать падать после переезда на ARM64-серверы.

> [!qard]- `volatile`, `Interlocked` или `lock` — когда что?
> `volatile` или `Volatile.Read/Write` — видимость одного флага или публикация одной ссылки.
> `Interlocked` — атомарное изменение одного поля плюс full fence.
> `lock` — когда несколько полей должны меняться согласованно; полям под одним `lock` `volatile` не нужен.
> Чем меньше lock-free кода, тем проще ревью.

> [!qard]- Нужен ли `volatile` в double-checked locking и как лучше сделать ленивую инициализацию?
> По ECMA — нужен, иначе другой поток может получить недостроенный объект.
> CoreCLR считает публикацию ссылки release-операцией, но сам просит не опираться на это как на общий порядок.
> Правильный ответ — `Lazy<T>` (один поток выполняет фабрику) или `LazyInitializer` без `syncLock`, если допустимы лишние объекты.

## Related

- [[Programming/Concurrency/index|Concurrency & Parallelism]]
- [[Multithreading]]
- [[Race Conditions]]
- [[Locks and Synchronization]]
- [[CancellationToken]]
- [[Static Members and Type Initialization]]
- [[Immutable Collections]]
- [[Garbage Collection]]
- [[Benchmarking]]

## References

- [CoreCLR memory model (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/docs/design/specs/Memory-model.md). Отличия от ECMA-335, acquire/release, full fences, публикация ссылки.
- [volatile (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/volatile). Допустимые типы, hoisting флага остановки, ограничения `volatile`.
- [Volatile class (.NET API)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.volatile) и [Volatile.Read](https://learn.microsoft.com/en-us/dotnet/api/system.threading.volatile.read). Семантика одного доступа, 64-битная атомарность.
- [Interlocked class (.NET API)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked). `CompareExchange`, `Read`, `MemoryBarrier`.
- [Compiler Warning CS0420](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs0420). `volatile` поле, переданное по `ref`.
- [The C# Memory Model in Theory and Practice, Part 2 (MSDN Magazine, 2013)](https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/january/csharp-the-csharp-memory-model-in-theory-and-practice-part-2). Статья 2013 года о .NET Framework 4.5: JIT-перестановки, x86 и ARM, ленивая инициализация.
- [Lazy<T> constructor](https://learn.microsoft.com/en-us/dotnet/api/system.lazy-1.-ctor) и [LazyInitializer.EnsureInitialized](https://learn.microsoft.com/en-us/dotnet/api/system.threading.lazyinitializer.ensureinitialized). Режим по умолчанию и поведение при гонке.
- [Azure Cobalt VMs](https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/cobalt-overview) и [.NET on AWS Graviton](https://aws.github.io/graviton/dotnet.html). ARM64-серверы для .NET.
