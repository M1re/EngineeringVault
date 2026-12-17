---
publish: true
title: Stack vs Heap
created: 2026-07-09
modified: 2026-12-15T22:40:11.063Z
published: 2026-12-15T22:40:11.063Z
tags:
  - memory-management
  - stack
  - jit
summary: "Стек потока и managed heap: где на самом деле лежат значения, сколько стоит аллокация, размер стека, StackOverflowException и escape analysis в JIT."
status: done
order: 2
---

> [!summary]
> Стек — память потока для вызовов методов: frame появляется при вызове и исчезает при возврате. Куча — общая память процесса для объектов, их освобождает GC. Где лежит значение, решает место объявления, а не value/reference type.
> Дальше спрашивают про цену аллокации, размер стека, переполнение стека (его нельзя поймать, оно роняет процесс) и про то, может ли `new` обойтись без кучи.

## Stack and Heap

Правда ли, что value types живут на стеке, а reference types — в куче?

`Stack` (стек) — память потока для вызовов методов. У каждого потока свой стек. Каждый вызов метода получает на стеке свой stack frame для локальных переменных. Когда метод возвращается, frame снимается сразу, и собирать его никому не нужно.

`Managed heap` (управляемая куча) — память для объектов. Куча одна на процесс, и все потоки создают объекты в ней. Объект живёт там, пока его не освободит GC.

Настоящая разница между видами типов — в копировании:

- Value type (`struct`, `enum`, `int`) при присваивании копируется целиком.
- Переменная reference type (`class`, массив, `string`) хранит ссылку. Копия переменной указывает на тот же объект.

Копирование подробно разобрано в [[Value vs Reference Types]].

Где лежит value type, зависит от того, где он объявлен, а не от его вида:

- локальная переменная обычно лежит в stack frame;
- поле класса лежит внутри объекта, в куче;
- элемент массива лежит внутри массива, в куче.

Сама ссылка тоже маленькое значение: локальная ссылка лежит во frame, а объект, на который она указывает, в куче.

```csharp
public readonly record struct Money(decimal Amount, string Currency);
public sealed class Order { public Money Total { get; set; } }

public Order CreateOrder(int quantity)   // quantity: в stack frame
{
    var price = new Money(19.90m * quantity, "EUR"); // поля Money во frame; строка "EUR" — объект в куче
    var order = new Order();                          // ссылка во frame, объект в куче
    order.Total = price; // копия Money теперь внутри Order, в куче
    return order;
}
```

Локальная переменная может уйти со стека.

- Переменную, которую захватила lambda, компилятор делает полем closure class (сгенерированного класса-замыкания). Объект closure создаётся в куче. Подробнее в [[Lambdas and Closures]].
- Локальные переменные, нужные после `await`, компилятор переносит в поля async state machine. Если метод приостанавливается, state machine копируется в кучу. Если он завершается синхронно, state machine так и не покидает стек. Подробнее в [[Async State Machine]].

Правило «reference type всегда в куче» тоже не абсолютно: JIT может разместить объект reference type на стеке (раздел Escape Analysis ниже).

## Stack Frames

Что происходит со стеком потока, когда метод вызывает другой метод?

`Call stack` (стек вызовов) — цепочка frame одного потока. Сверху лежит frame метода, который выполняется сейчас. Вызов кладёт новый frame сверху, возврат снимает его, поэтому последний вызванный метод возвращается первым.

```csharp
public decimal PlaceOrder(Order order)
{
    var total = CalculateTotal(order.Lines); // стек: PlaceOrder | CalculateTotal
    return total;                            // стек: PlaceOrder
}

private static decimal CalculateTotal(List<OrderLine> lines)
{
    decimal sum = 0;
    foreach (var line in lines)
        sum += LineTotal(line); // стек: PlaceOrder | CalculateTotal | LineTotal
    return sum;
}

private static decimal LineTotal(OrderLine line)
{
    var lineTotal = line.UnitPrice * line.Quantity;
    return lineTotal; // frame LineTotal снят: его локальных переменных больше нет
}
```

`Exception.StackTrace` содержит stack frame от метода с `throw` до метода, который поймал исключение. В Release frames в `StackTrace` может быть меньше, чем вызовов в коде: JIT инлайнит маленький метод в вызывающий, и отдельного frame у него нет.

## Allocation Cost

Почему выделение на стеке дешевле, чем в куче, если в .NET `new` тоже просто сдвигает указатель?

Память frame освобождает возврат из метода, и GC в этом не участвует. Стек принадлежит одному потоку, поэтому синхронизация не нужна.

`new` в куче тоже дешёвый:

- Куча хранит указатель на адрес следующего объекта. Аллокация прибавляет к нему размер объекта и поэтому почти так же быстра, как на стеке.
- `Allocation context` — небольшой участок кучи, отданный одному потоку. Пока он не кончился, аллокация идёт без lock.

Сразу при аллокации в куче:

- Первое поле каждого объекта (смещение 0, туда указывает ссылка) — указатель на его `MethodTable`. Перед ним, по отрицательному смещению, лежит заголовок объекта (`ObjHeader`). Поэтому объект в куче занимает больше своих полей.
- Память нового объекта уже обнулена.

Позже новые объекты заполняют gen 0. Когда он заполнен, следующая аллокация запускает сборку. Поколения разобраны в [[Garbage Collection]].

Итог: аллокация в куче дешёвая, дорого стоят сборки, которые она вызывает.

## Thread Stack Size

Сколько памяти у стека одного потока и можно ли её увеличить?

Размер стека по умолчанию для .NET-приложений: 1.5 MB на Windows и macOS, 8 MB на Linux. Цифра 1 MB, которую часто называют, — размер по умолчанию из документации .NET Framework 4.

Как изменить размер:

- Для одного потока: конструктор `Thread(ThreadStart start, int maxStackSize)`, размер в байтах, 0 значит default. Значение меньше минимума поднимается до минимума.
- Для потоков, которые создаёт runtime, например через `Thread` (.NET 10+): `System.Threading.DefaultStackSize` в runtimeconfig или переменная `DOTNET_Thread_DefaultStackSize`. Подробнее в [[Threads and the Thread Pool]].

Каждый поток Thread Pool использует размер стека по умолчанию.

Конструктор меняет стек только того потока, который он создаёт:

```csharp
// 4 MB только для этого потока; запросы в Thread Pool живут со стеком по умолчанию
var exporter = new Thread(ExportCatalog, maxStackSize: 4 * 1024 * 1024);
exporter.Start();
```

Документация советует не трогать этот параметр: проблема со стеком почти всегда значит ошибку в коде, например бесконечную рекурсию. На практике размер стека — это бюджет глубины рекурсии.

## StackOverflowException

Можно ли поймать `StackOverflowException`, и что останется в логах после такого падения?

Нельзя. `try`/`catch` её не ловит, и по умолчанию runtime завершает процесс. Значит, не сработает ни ваш `catch`, ни middleware обработки ошибок в ASP.NET Core.

Перед выходом runtime печатает в консоль `Stack overflow.` и повторяющиеся frame. По ним ищут метод, который вызывает сам себя.

Обычные причины:

- бесконечная или очень глубокая рекурсия;
- рекурсия по данным без лимита глубины: вложенные наборы, дерево категорий, цикл в данных;
- слишком большой `stackalloc`: буфер лежит во frame метода, см. [[Spans|Span and Memory]].

Самый короткий вариант такой рекурсии — опечатка в свойстве:

```csharp
public sealed class Order
{
    private decimal _total;

    // ❌ BAD: Total вместо _total. Getter вызывает сам себя:
    // каждый вызов — новый frame, пока стек не кончится
    public decimal Total => Total;
}
```

Как защититься:

- Заменить рекурсию циклом с явным `Stack<T>`. Глубина обхода теперь хранится в куче.
- Ограничить глубину счётчиком.
- Проверять запас стека. `RuntimeHelpers.TryEnsureSufficientExecutionStack()` возвращает `false`, если стека мало. `RuntimeHelpers.EnsureSufficientExecutionStack()` в той же ситуации бросает `InsufficientExecutionStackException` — обычное исключение, которое можно поймать.

Тот же приём, лимит глубины, есть в `System.Text.Json`: `MaxDepth`, default 0 означает 64. Более глубокий JSON даёт `JsonException`, а не падение процесса.

## Escape Analysis

Может ли `new` в .NET 10 вообще не выделить память в куче?

Может. `Escape analysis` — проверка JIT: переживёт ли объект свой метод. Объект «убегает» (escapes), если к нему можно обратиться после завершения метода. Например, его присвоили нелокальной переменной или передали в метод, который JIT не заинлайнил. Объект, который не убегает, JIT может разместить на стеке.

Что JIT кладёт на стек, по версиям:

- .NET 9: boxes, которые не убегают (64-bit JIT).
- .NET 10: маленькие массивы фиксированного размера из value types без ссылок, например `int[]`.
- .NET 10: маленькие массивы reference types, например `string[]`.
- .NET 10: объект делегата (`Func`), который не убегает. Closure (объект с захваченными переменными) по-прежнему в куче.

Объект с finalizer на стек не попадает никогда. Точный предел «маленького» массива документация не называет. Выигрыш: GC отслеживает меньше объектов.

```csharp
public (int Pending, int Paid, int Shipped) CountByStatus(IReadOnlyList<Order> orders)
{
    var counts = new int[3]; // не убегает → JIT .NET 10 может разместить массив во frame
    for (int i = 0; i < orders.Count; i++) // for, а не foreach: без enumerator-объекта
        counts[(int)orders[i].Status]++; // OrderStatus: Pending = 0, Paid = 1, Shipped = 2
    return (counts[0], counts[1], counts[2]); // наружу уходят копии чисел, а не массив
}
```

Это оптимизация runtime, а не гарантия языка. Передайте `counts` в метод, который JIT не заинлайнит, и массив снова уйдёт в кучу. Проверяйте измерением: `[MemoryDiagnoser]` в [[Benchmarking]].

## Pitfalls & Trade-offs

1. **Рекурсия по данным, которые прислал клиент.** Вложенные наборы, дерево категорий, JSON. Глубину рекурсии выбирает не ваш код, а данные. Один заказ с циклом в наборах переполняет стек, и процесс падает вместе со всеми запросами, которые он обрабатывал. Код и исправление в [In Production](#in-production).
2. **Увеличить `maxStackSize` вместо исправления рекурсии.** Выигрыш: переполнение наступает позже. Цена: потоки Thread Pool всё равно работают со стеком по умолчанию, а рекурсия без предела всё равно упадёт, только глубже.
3. **Рассчитывать на escape analysis.** Метод без аллокаций в бенчмарке на .NET 10 начинает аллоцировать после рефакторинга: массив передали в метод, который JIT не заинлайнил. На .NET 8 массивы на стек не попадают: это появилось в .NET 10. Выигрыш: оптимизация бесплатна. Цена: её нельзя гарантировать, только измерить. Нужна гарантия — пишите `stackalloc` в `Span<T>` или используйте value type.

## In Production

Сервис заказов считает сумму заказа. Строка заказа (`OrderLine`) может быть набором (bundle): у неё есть список `Children` с другими строками и наборами. Ошибка импорта каталога создала цикл: набор A содержит B, а B содержит A.

1. Запрос на расчёт заказа вызывает рекурсивный `LineTotal`.
2. Рекурсия не заканчивается, и стек потока Thread Pool переполняется.
3. Runtime завершает процесс. `catch` и middleware обработки ошибок не срабатывают, поэтому в логе приложения нет записи об ошибке.
4. Все запросы, которые обрабатывал этот pod, теряются. Kubelet перезапускает контейнер, и следующий такой заказ роняет его снова.

Симптом: под в статусе `CrashLoopBackOff`, то есть контейнер падает и перезапускается по кругу. Паузы между перезапусками растут: 10s, 20s, 40s и дальше до 5 минут. В консольном выводе контейнера есть `Stack overflow.` и повторяющийся frame `LineTotal`.

```csharp
// ❌ BAD: глубину рекурсии задают данные; цикл A → B → A переполняет стек
private static decimal LineTotal(OrderLine line)
{
    if (line.Children.Count == 0) return line.UnitPrice * line.Quantity;
    decimal total = 0;
    foreach (var child in line.Children)
        total += LineTotal(child); // каждый уровень вложенности — новый frame
    return total;
}

// ✅ GOOD: обход циклом и лимит глубины; цикл A → B → A упрётся в MaxBundleDepth
public sealed class InvalidBundleException(string sku) : Exception($"Invalid bundle: {sku}");

private const int MaxBundleDepth = 16;

private static decimal LineTotal(OrderLine root)
{
    var pending = new Stack<(OrderLine Line, int Depth)>();
    pending.Push((root, 0));
    decimal total = 0;

    while (pending.Count > 0)
    {
        var (line, depth) = pending.Pop();
        if (depth > MaxBundleDepth)
            throw new InvalidBundleException(line.Sku); // API отвечает 422, процесс жив

        if (line.Children.Count == 0) { total += line.UnitPrice * line.Quantity; continue; }
        foreach (var child in line.Children)
            pending.Push((child, depth + 1)); // глубина теперь в куче, а не в стеке потока
    }
    return total;
}
```

После исправления плохой каталог даёт доменную ошибку 422 для одного заказа, а под продолжает обслуживать остальные запросы.

## Questions

> [!qard]- Правда ли, что value types всегда живут на стеке?
> Нет. Место зависит от объявления: локальная переменная обычно в stack frame, поле класса и элемент массива — в куче вместе с объектом.
> Локальная переменная тоже уходит в кучу, если её захватила lambda (поле closure) или она нужна после `await` (поле state machine, которая при приостановке копируется в кучу).
> Важна семантика копирования, а не место.

> [!qard]- Почему выделение на стеке дешевле, чем в куче, если `new` в .NET — это тоже сдвиг указателя?
> Сама аллокация в куче почти так же быстра: runtime прибавляет размер объекта к указателю, а у каждого потока свой allocation context без lock.
> Разница в том, что идёт следом: память объекта обнулена, каждый объект приближает сборку gen 0, а выживших GC переносит в старшие поколения.
> Stack frame освобождается возвратом из метода, и GC о нём не знает. Поэтому в горячем коде считают не скорость `new`, а объём аллокаций и выживших объектов.

> [!qard]- Сколько стека у потока в .NET и как его изменить?
> По документации .NET: 1.5 MB на Windows и macOS, 8 MB на Linux; 1 MB — default из .NET Framework 4.
> Для одного потока — `Thread(start, maxStackSize)`, для потоков, которые создаёт runtime, в .NET 10+ — `DOTNET_Thread_DefaultStackSize`. Потоки Thread Pool работают со стеком по умолчанию.
> Документация советует размер не менять: нехватка стека почти всегда значит бесконечную рекурсию, её надо убрать, а не отодвинуть.

> [!qard]- Можно ли поймать `StackOverflowException`? Как защитить сервис от глубокой рекурсии?
> Нельзя: `catch` её не ловит, и runtime завершает процесс. В ASP.NET Core это падение всего процесса со всеми запросами.
> Защищаются до переполнения: рекурсию заменяют циклом с `Stack<T>`, ставят лимит глубины, проверяют запас через `RuntimeHelpers.TryEnsureSufficientExecutionStack()`.
> Похожий лимит есть у `System.Text.Json`: `MaxDepth` (по умолчанию 64): слишком глубокий JSON даёт `JsonException`, а не крэш.

> [!qard]- Может ли объект reference type оказаться на стеке?
> Да, если JIT докажет, что объект не убегает из метода: его не вернули, не сохранили в нелокальную переменную и не передали в метод, который JIT не заинлайнил.
> В .NET 9 на стек попадают boxes, в .NET 10 ещё маленькие массивы и делегаты. Closure пока остаётся в куче, объект с finalizer тоже.
> Это оптимизация, а не гарантия: небольшой рефакторинг возвращает аллокацию. Проверяют её бенчмарком с `[MemoryDiagnoser]`.

> [!qard]- Почему локальные переменные потокобезопасны, и когда это перестаёт быть правдой?
> Каждый вызов получает свой frame на стеке своего потока, и другие потоки этот frame не видят.
> Правило ломается, когда переменную захватывает lambda: компилятор переносит её в поле closure в куче. Если lambda выполняется в другом потоке, оба потока пишут в одно поле.
> И ещё: локальная ссылка своя у каждого вызова, но объект в куче, на который она указывает, может быть общим.

## Related

- [[Programming/Runtime/index|Runtime & Memory]]
- [[Value vs Reference Types]] — копирование, boxing
- [[Garbage Collection]] — поколения, стек как GC root
- [[Threads and the Thread Pool]] — потоки и настройка размера стека
- [[CLR and JIT]] — inlining
- [[Spans|Span and Memory]] — `stackalloc`, `ref struct`
- [[Lambdas and Closures]], [[Async State Machine]] — как локальная переменная уходит в кучу
- [[Benchmarking]] — `[MemoryDiagnoser]`

## References

- [Fundamentals of garbage collection (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals)
- [Garbage collection design (BOTR, dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/garbage-collection.md)
- [Type loader design (BOTR, dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/type-loader.md)
- [object.h (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/src/coreclr/vm/object.h)
- [Value types (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/value-types)
- [Structure types (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct)
- [Choosing between class and struct (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/choosing-between-class-and-struct)
- [Lambda expressions (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions)
- [How async/await really works in C# (.NET Blog)](https://devblogs.microsoft.com/dotnet/how-async-await-really-works/)
- [Exception.StackTrace property (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.exception.stacktrace)
- [Runtime configuration options for threading (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/threading)
- [Thread constructors (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.thread.-ctor)
- [ThreadPool class (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool)
- [StackOverflowException class (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.stackoverflowexception)
- [Debug StackOverflow errors (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-stackoverflow)
- [RuntimeHelpers.EnsureSufficientExecutionStack (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.runtimehelpers.ensuresufficientexecutionstack)
- [RuntimeHelpers.TryEnsureSufficientExecutionStack (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.runtimehelpers.tryensuresufficientexecutionstack)
- [JsonSerializerOptions.MaxDepth (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonserializeroptions.maxdepth)
- [stackalloc expression (C# reference)](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/stackalloc)
- [What's new in the .NET 9 runtime (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-9/runtime)
- [What's new in the .NET 10 runtime (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/runtime)
- [Object stack allocation design (dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/jit/object-stack-allocation.md)
- [BenchmarkDotNet diagnosers](https://benchmarkdotnet.org/articles/configs/diagnosers.html)
- [Pod lifecycle (Kubernetes docs)](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)
