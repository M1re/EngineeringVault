---
publish: true
title: Stack vs Heap
created: 2026-07-09
modified: 2026-12-08T14:13:58.369Z
published: 2026-12-08T14:13:58.369Z
tags:
  - memory-management
  - stack
  - jit
summary: "Кадры стека, цена аллокации в куче, размер стека потока, StackOverflowException и escape analysis в JIT: что важно о стеке в .NET сверх базовой разницы."
status: done
order: 3
prereqs:
  - "[[Memory Management]]"
---

> [!summary]
> Стек потока растёт и сжимается вместе с вызовами методов, а объекты живут в куче, пока до них можно дойти. База разобрана в хабе [[Memory Management]], здесь то, что спрашивают дальше.
> Это четыре вопроса: сколько стоит аллокация, сколько стека у потока и что будет, когда стек кончится, и может ли `new` обойтись без кучи. Переполнение стека нельзя поймать, и оно роняет весь процесс.

## Stack Frames

Что происходит со стеком потока, когда метод вызывает другой метод?

`Call stack` (стек вызовов) — цепочка кадров (stack frames) одного потока. На вершине лежит кадр метода, который выполняется сейчас. `Stack pointer` — регистр CPU, который указывает на вершину стека.

- Вызов метода: новый кадр кладётся сверху, stack pointer сдвигается.
- Возврат из метода: stack pointer сдвигается обратно, и кадра больше нет.
- Порядок строго LIFO: последний вызванный метод возвращается первым.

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
    return lineTotal; // кадр LineTotal снят: его локальных переменных больше нет
}
```

Stack trace в исключении показывает эти кадры на момент `throw`. Trace может показать меньше вызовов, чем написано в коде, из-за оптимизаций. Например, в Release JIT встраивает (inline) маленький метод в вызывающий, и кадра этого метода в trace нет.

У каждого потока свой стек, поэтому локальная переменная одного вызова не видна другим потокам. Исключение: переменная, которую захватила lambda, становится полем closure в куче (см. хаб).

## Allocation Cost

Почему выделение на стеке дешевле, чем в куче, если в .NET `new` тоже просто сдвигает указатель?

На стеке выделить память значит сдвинуть stack pointer, а освободить значит вернуться из метода. Стек принадлежит одному потоку, поэтому синхронизация не нужна.

`new` в куче тоже дешёвый:

- Куча хранит указатель на адрес следующего объекта. Аллокация прибавляет к нему размер объекта и поэтому почти так же быстра, как на стеке.
- `Allocation context` — небольшой участок кучи, отданный одному потоку. Пока он не кончился, аллокация идёт без lock. Новый участок аллокатор берёт кусками, обычно по 8 KB.

Сразу при аллокации в куче:

- Каждый объект хранит в первом поле указатель на свой тип (`MethodTable`), поэтому объект в куче занимает больше своих полей.
- GC всегда обнуляет память нового объекта.

Позже:

- Новые объекты попадают в gen 0. Когда он заполнен, аллокация запускает сборку (поколения — в хабе и в [[Garbage Collection]]).

Частоту и длительность сборок определяют объём аллокаций и объём выживших объектов.

Итог: аллокация в куче дешёвая, дорого стоят сборки, которые она вызывает. Поколения разобраны в [[Garbage Collection]].

## Thread Stack Size

Сколько памяти у стека одного потока и можно ли её увеличить?

Размер стека по умолчанию для .NET-приложений: 1.5 MB на Windows и macOS, 8 MB на Linux. Цифра 1 MB, которую часто называют, — это default линкера Win32 и .NET Framework.

Размер стека не равен потраченной RAM. На Windows ОС резервирует адреса под весь стек, а страницы выделяет по мере роста стека. Выделенная страница не занимает физическую память, пока к ней не обратились. Поэтому сотня потоков не съедает сразу 150 MB.

Как изменить размер:

- Для одного потока: конструктор `Thread(ThreadStart start, int maxStackSize)`, размер в байтах, 0 значит default. Значение меньше минимума поднимается до минимума.
- Для потоков, которые создаёт runtime, например через Thread API (.NET 10+): переменная `DOTNET_Thread_DefaultStackSize` (hex, байты) или `System.Threading.DefaultStackSize` в runtimeconfig. Допустимо от 64 KB до 2 GB.

Конструктор на потоки Thread Pool не влияет: они берут размер по умолчанию. Меняет ли переменная стек потоков пула, документация не говорит. Подробнее в [[Threads and the Thread Pool]].

```csharp
// 4 MB только для этого потока; запросы в Thread Pool живут со стеком по умолчанию
var exporter = new Thread(ExportCatalog, maxStackSize: 4 * 1024 * 1024);
exporter.Start();
```

Документация советует не трогать этот параметр: проблема со стеком почти всегда значит ошибку в коде, например бесконечную рекурсию. На практике размер стека — это бюджет глубины рекурсии.

## StackOverflowException

Можно ли поймать `StackOverflowException`, и что останется в логах после такого падения?

Нельзя. `try`/`catch` её не ловит, и runtime завершает процесс. Так работает начиная с .NET Framework 2.0. Значит, не сработает ни ваш `catch`, ни middleware обработки ошибок в ASP.NET Core.

Перед выходом runtime печатает в консоль `Stack overflow.` и повторяющиеся кадры. По ним ищут метод, который вызывает сам себя.

Обычные причины:

- бесконечная или очень глубокая рекурсия;
- рекурсия по данным без лимита глубины: вложенные наборы, дерево категорий, цикл в данных;
- слишком большой `stackalloc`. `stackalloc` выделяет буфер в кадре текущего метода, буфер освобождается при возврате. Подробно в [[Spans|Span and Memory]].

```csharp
public sealed class Order
{
    private decimal _total;

    // ❌ BAD: Total вместо _total. Getter вызывает сам себя:
    // каждый вызов — новый кадр, пока стек не кончится
    public decimal Total => Total;
}
```

Как защититься:

- Заменить рекурсию циклом с явным `Stack<T>`. Глубина обхода теперь хранится в куче.
- Ограничить глубину счётчиком, как советует документация.
- Проверять запас стека. `RuntimeHelpers.TryEnsureSufficientExecutionStack()` возвращает `false`, если стека мало. `RuntimeHelpers.EnsureSufficientExecutionStack()` в той же ситуации бросает `InsufficientExecutionStackException`. Её можно поймать: проверка срабатывает с запасом стека на исключение и восстановление.

Тот же приём, лимит глубины, есть в `System.Text.Json`: `MaxDepth`, default 0 означает 64. Более глубокий JSON даёт `JsonException`, а не падение процесса.

## Escape Analysis

Может ли `new` в .NET 10 вообще не выделить память в куче?

Может. `Escape analysis` — проверка JIT: переживёт ли объект свой метод. Объект «убегает» (escapes), если к нему можно обратиться после завершения метода. Например, его присвоили нелокальной переменной или передали в метод, который JIT не встроил. Объект, который не убегает, JIT может разместить на стеке.

Что JIT кладёт на стек, по версиям:

- .NET 9: boxes, которые не убегают (64-bit JIT).
- .NET 10: маленькие массивы фиксированного размера из value types без ссылок, например `int[]`.
- .NET 10: маленькие массивы reference types, например `string[]`.
- .NET 10: делегаты, которые не переживают свою область видимости. Closure (объект с захваченными переменными) по-прежнему в куче.

Объект с finalizer на стек не попадает никогда. Точный предел «маленького» массива документация не называет. Выигрыш: GC отслеживает меньше объектов.

```csharp
public (int Pending, int Paid, int Shipped) CountByStatus(IReadOnlyList<Order> orders)
{
    var counts = new int[3]; // не убегает → JIT .NET 10 может разместить массив в кадре
    for (int i = 0; i < orders.Count; i++) // for, а не foreach: без enumerator-объекта
        counts[(int)orders[i].Status]++; // OrderStatus: Pending = 0, Paid = 1, Shipped = 2
    return (counts[0], counts[1], counts[2]); // наружу уходят копии чисел, а не массив
}
```

Это оптимизация runtime, а не гарантия языка. Передайте `counts` в метод, который JIT не встроит, и массив снова уйдёт в кучу. Проверяйте измерением: в BenchmarkDotNet атрибут `[MemoryDiagnoser]` добавляет колонку `Allocated`.

## Pitfalls & Trade-offs

1. **Рекурсия по данным, которые прислал клиент.** Вложенные наборы, дерево категорий, JSON. Глубину рекурсии выбирает не ваш код, а данные. Один заказ с циклом в наборах переполняет стек, и процесс падает вместе со всеми запросами, которые он обрабатывал. Код и исправление в [In Production](#in-production).
2. **Увеличить `maxStackSize` вместо исправления рекурсии.** Выигрыш: переполнение наступает позже. Цена: каждый такой поток резервирует больше адресов, а потоки Thread Pool этот параметр не получают вовсе. Рекурсия без предела всё равно упадёт, только глубже.
3. **Рассчитывать на escape analysis.** Метод без аллокаций в бенчмарке на .NET 10 начинает аллоцировать после рефакторинга: массив передали в метод, который JIT не встроил. На .NET 8 массивы на стек не попадают: это появилось в .NET 10. Выигрыш: оптимизация бесплатна. Цена: её нельзя гарантировать, только измерить. Нужна гарантия — пишите `stackalloc` в `Span<T>` или используйте value type.

## In Production

Сервис заказов считает сумму заказа. Строка заказа (`OrderLine`) может быть набором (bundle): у неё есть список `Children` с другими строками и наборами. Ошибка импорта каталога создала цикл: набор A содержит B, а B содержит A.

1. Запрос на расчёт заказа вызывает рекурсивный `LineTotal`.
2. Рекурсия не заканчивается, и стек потока Thread Pool переполняется.
3. Runtime завершает процесс. `catch` и middleware обработки ошибок не срабатывают, поэтому в логе приложения нет записи об ошибке.
4. Все запросы, которые обрабатывал этот pod, теряются. Kubelet перезапускает контейнер, и следующий такой заказ роняет его снова.

Симптом: под в статусе `CrashLoopBackOff`, то есть контейнер падает и перезапускается по кругу. Паузы между перезапусками растут: 10s, 20s, 40s и дальше до 5 минут. В консольном выводе контейнера есть `Stack overflow.` и повторяющийся кадр `LineTotal`.

```csharp
// ❌ BAD: глубину рекурсии задают данные; цикл A → B → A переполняет стек
private static decimal LineTotal(OrderLine line)
{
    if (line.Children.Count == 0) return line.UnitPrice * line.Quantity;
    decimal total = 0;
    foreach (var child in line.Children)
        total += LineTotal(child); // каждый уровень вложенности — новый кадр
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

> [!qard]- Почему выделение на стеке дешевле, чем в куче, если `new` в .NET — это тоже сдвиг указателя?
> Сама аллокация в куче почти так же быстра: runtime прибавляет размер объекта к указателю, а у каждого потока свой allocation context без lock.
> Разница в том, что идёт следом: память объекта обнуляется, каждый объект приближает сборку gen 0, а выживших GC переносит в старшие поколения.
> Кадр стека освобождается возвратом из метода, и GC о нём не знает. Поэтому в горячем коде считают не скорость `new`, а объём аллокаций и выживших объектов.

> [!qard]- Сколько стека у потока в .NET и как его изменить?
> По документации .NET: 1.5 MB на Windows и macOS, 8 MB на Linux. 1 MB — это default линкера Win32 и .NET Framework.
> Для одного потока размер задаёт конструктор `Thread(start, maxStackSize)`, для потоков, которые создаёт runtime, в .NET 10+ есть `DOTNET_Thread_DefaultStackSize`. Конструктор на потоки Thread Pool не влияет: они берут размер по умолчанию.
> Документация советует размер не менять: нехватка стека почти всегда значит бесконечную рекурсию, и её надо убрать, а не отодвинуть.

> [!qard]- Можно ли поймать `StackOverflowException`? Как защитить сервис от глубокой рекурсии?
> Нельзя: с .NET Framework 2.0 `catch` её не ловит, и runtime завершает процесс. В ASP.NET Core это падение всего процесса со всеми запросами.
> Защищаются до переполнения: рекурсию заменяют циклом с `Stack<T>`, ставят лимит глубины, проверяют запас через `RuntimeHelpers.TryEnsureSufficientExecutionStack()`.
> Похожий лимит есть у `System.Text.Json`: `MaxDepth` (по умолчанию 64): слишком глубокий JSON даёт `JsonException`, а не крэш.

> [!qard]- Может ли объект reference type оказаться на стеке?
> Да, если JIT докажет, что объект не убегает из метода: его не вернули, не сохранили в нелокальную переменную и не передали в метод, который JIT не встроил.
> В .NET 9 на стек попадают boxes, в .NET 10 ещё маленькие массивы и делегаты. Closure пока остаётся в куче, объект с finalizer тоже.
> Это оптимизация, а не гарантия: небольшой рефакторинг возвращает аллокацию. Проверяют её BenchmarkDotNet с `[MemoryDiagnoser]`.

> [!qard]- Почему локальные переменные потокобезопасны, и когда это перестаёт быть правдой?
> Каждый вызов получает свой кадр на стеке своего потока, и другие потоки этот кадр не видят.
> Правило ломается, когда переменную захватывает lambda: компилятор переносит её в поле closure в куче. Если lambda выполняется в другом потоке, оба потока пишут в одно поле.
> И ещё: локальная ссылка своя у каждого вызова, но объект в куче, на который она указывает, может быть общим.

## Related

- [[Memory Management]] — хаб: стек, куча, где лежит value type
- [[Garbage Collection]] — поколения, стек как GC root
- [[Threads and the Thread Pool]]
- [[CLR and JIT]] — inlining, physical promotion (поля struct в регистрах)
- [[Spans|Span and Memory]] — `stackalloc` и `Span<T>`, включая `stackalloc` с длиной из запроса
- [[Value vs Reference Types]]

## References

- [Fundamentals of garbage collection (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals)
- [Garbage collection design (BOTR, dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/garbage-collection.md)
- [Type loader design (BOTR, dotnet/runtime)](https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/type-loader.md)
- [StackTrace class (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.stacktrace)
- [Caveats about System.Diagnostics.StackTrace (Microsoft archive blog)](https://learn.microsoft.com/en-us/archive/blogs/jmstall/caveats-about-system-diagnostics-stacktrace)
- [Runtime configuration options for threading (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/threading)
- [Thread stack size (Win32, Microsoft Learn)](https://learn.microsoft.com/en-us/windows/win32/procthread/thread-stack-size)
- [Thread constructors (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.thread.-ctor)
- [ThreadPool class (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.threading.threadpool)
- [StackOverflowException class (Microsoft Learn)](https://learn.microsoft.com/en-us/dotnet/api/system.stackoverflowexception)
- [Capture a StackOverflowException and make a dump (Microsoft archive blog)](https://learn.microsoft.com/en-us/archive/blogs/benjaminperkins/capture-a-stackoverflowexception-and-make-a-dump-0xc00000fd)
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
