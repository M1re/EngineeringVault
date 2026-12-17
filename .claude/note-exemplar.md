<!-- Style exemplar: the author's preferred delivery (a browser rewrite of the Stack vs Heap note,
     facts corrected, question headings turned into concept names, required ending added).
     Copy the rhythm and the way facts connect, not the wording or the section count. -->

> [!summary]
> Стек — быстрая черновая память конкретного потока, которая чистится сама при выходе из метода. Куча — общая память всего процесса, где за порядком следит GC. Где окажется значение, зависит от места объявления, а не от того, struct это или class.

## Value Types and Reference Types

Это одно из самых живучих заблуждений в .NET: «struct живёт на стеке, class — в куче». На самом деле разница между struct и class в том, как они копируются, а не где лежат. При присваивании struct (value type) копируется целиком, а переменная class (reference type) просто передаёт ссылку на тот же самый объект.

А вот место в памяти зависит от контекста:

- **Локальная переменная** внутри метода обычно ложится на стек, в stack frame — блок памяти этого метода на стеке.
- **Поле класса** едет в кучу вместе со своим объектом — даже если это обычный `int` или struct.
- **Элемент массива** тоже живёт в куче, внутри самого массива.

Сама ссылка на объект — это просто адрес. Поэтому локальная ссылка лежит на стеке, а объект, на который она указывает, — в куче.

```csharp
public readonly record struct Money(decimal Amount, string Currency);
public sealed class Order { public Money Total { get; set; } }

public Order CreateOrder(int quantity) // quantity лежит на стеке
{
    var price = new Money(19.90m * quantity, "EUR"); // Money на стеке, но строка "EUR" — в куче
    var order = new Order();                         // ссылка order на стеке, сам Order в куче
    order.Total = price; // копия Money переехала в кучу, внутрь объекта Order
    return order;
}
```

### When a Local Variable Moves to the Heap

Иногда компилятору приходится продлевать жизнь локальной переменной, и тогда он сам переносит её в кучу:

- **Lambda.** Если lambda захватила переменную метода, компилятор создаёт скрытый класс (closure) и делает переменную его полем. Объект closure живёт в куче.
- **async/await.** Переменные, которые понадобятся после `await`, становятся полями state machine. Если метод реально приостановился, state machine уезжает в кучу. Завершился синхронно — остаётся на стеке.

## Stack Frames

У каждого потока свой стек. Когда метод вызывает другой метод, поток кладёт сверху новый блок с его локальными переменными и аргументами — stack frame. Как только метод сделал `return`, его frame снимается. Сборщик мусора здесь не нужен: память освобождается простым сдвигом указателя стека.

```text
PlaceOrder() вызывает CalculateTotal(), тот вызывает LineTotal():

┌────────────────┐
│ LineTotal      │ ← выполняется сейчас, снимется первым
├────────────────┤
│ CalculateTotal │
├────────────────┤
│ PlaceOrder     │
└────────────────┘
```

### Why Methods Disappear from a Release StackTrace

`Exception.StackTrace` собирается по frame-ам стека. В Release JIT часто инлайнит маленькие методы прямо в тело вызывающего метода ради скорости. Отдельного frame у такого метода нет, поэтому в логах его не видно.

## Allocation Cost

Выделять память в куче .NET умеет почти так же быстро, как на стеке. У каждого потока есть свой небольшой кусок кучи — allocation context. Пока он не кончился, runtime просто сдвигает указатель на размер объекта, без поиска свободного места и без lock между потоками.

Разница кроется в накладных расходах:

- **Лишний вес.** Каждый объект в куче несёт служебный заголовок и указатель на свой тип (MethodTable), так что занимает больше своих полей.
- **Отложенный счёт от GC.** Само создание объекта стоит копейки, но каждый объект заполняет gen 0. Когда место кончится, придёт GC и остановит потоки — вот за это вы и платите.

## Stack Size and StackOverflowException

Стек не резиновый: по умолчанию .NET даёт потоку 1.5 MB на Windows и macOS и 8 MB на Linux. Для отдельного потока размер можно задать через `new Thread(..., maxStackSize)`, но потоки Thread Pool всё равно живут со стандартным размером.

Главная опасность стека — `StackOverflowException`. Если рекурсия ушла слишком глубоко или `stackalloc` запросил огромный буфер, стек кончается. Это фатальный сбой:

- **try/catch не поймает.** Исключение нельзя перехватить.
- **Middleware не сработает.** Обработчики ошибок ASP.NET Core до него не доходят.
- **Процесс умирает.** Runtime пишет в консоль `Stack overflow.` с повторяющимся списком методов и завершает весь процесс вместе со всеми активными запросами.

```csharp
public sealed class Order
{
    private decimal _total;

    // ❌ опечатка: Total вместо _total. Getter бесконечно вызывает сам себя и роняет процесс
    public decimal Total => Total;
}
```

Как защититься на практике:

- **Цикл вместо рекурсии.** Глубокий обход переписывают на цикл с явным `Stack<T>`: глубина уходит в кучу, а не в стек потока.
- **Лимит глубины.** При разборе внешних данных глубину ограничивают; в `System.Text.Json` за это отвечает `MaxDepth`, по умолчанию 64.
- **Проверка запаса.** Перед опасным шагом можно вызвать `RuntimeHelpers.TryEnsureSufficientExecutionStack()`: он вернёт `false`, если стека мало.

## Escape Analysis

Правило «всё, что создано через `new`, идёт в кучу» больше не абсолютно. JIT умеет делать escape analysis — проверять, «убегает» ли объект из метода: возвращается наружу, сохраняется в поле или передаётся в метод, который JIT не заинлайнил.

Если объект создан внутри метода, там же использован и больше никому не нужен, JIT может положить его прямо на стек:

- **.NET 9** — boxes, которые не покидают метод.
- **.NET 10** — маленькие массивы фиксированного размера (`int[]`, `string[]`) и объекты делегатов. Closure с захваченными переменными по-прежнему живёт в куче.

```csharp
public (int Pending, int Paid, int Shipped) CountByStatus(IReadOnlyList<Order> orders)
{
    var counts = new int[3]; // не покидает метод: JIT .NET 10 может разместить его на стеке
    for (int i = 0; i < orders.Count; i++)
        counts[(int)orders[i].Status]++;
    return (counts[0], counts[1], counts[2]);
}
```

Это оптимизация, а не гарантия. Стоит передать `counts` в метод, который JIT не заинлайнит, — и массив молча переедет в кучу. Нужна гарантия — пишите `stackalloc` в `Span<T>`, а поведение JIT проверяйте измерением.

## Recursion over Client Data

В сервисе заказов товар может быть набором (bundle) со списком вложенных `Children`. При импорте каталога закралась ошибка: набор A ссылается на B, а B — на A. Первый же расчёт стоимости уводит метод в бесконечную рекурсию, стек переполняется, и весь процесс падает, обрывая запросы остальных клиентов.

Увеличивать `maxStackSize` бесполезно: это лишь отсрочит падение, а потоки Thread Pool всё равно останутся со стандартным стеком. Лечат сам обход: цикл со `Stack<T>` и лимит глубины или `HashSet` посещённых узлов.

## Key Takeaways

- Место хранения зависит от того, где объявлено значение, а не от struct или class.
- Stack frame появляется при вызове метода и снимается при `return`, без GC.
- Lambda и `await` могут перенести локальную переменную в кучу.
- Аллокация в куче дешёвая; платим за работу GC, которую она вызывает.
- Стек потока: 1.5 MB на Windows и macOS, 8 MB на Linux.
- `StackOverflowException` не ловится и убивает весь процесс; лечат циклом и лимитом глубины.
- Escape analysis в .NET 9–10 может убрать аллокацию, но это не гарантия.

## Questions

> [!qard]- Правда ли, что struct всегда живёт на стеке?
> Нет. Локальная struct обычно на стеке, но поле класса и элемент массива лежат в куче внутри своего объекта.

> [!qard]- Почему аллокация в куче .NET дешёвая, а куча всё равно дороже стека?
> Аллокация — это сдвиг указателя в allocation context потока. Платим потом: объекты заполняют gen 0 и вызывают сборки мусора.

> [!qard]- Можно ли поймать StackOverflowException?
> Нет. Runtime завершает процесс, `try/catch` и middleware не срабатывают. Защищаются циклом вместо рекурсии и лимитом глубины.

> [!qard]- Может ли `new` в .NET не выделить память в куче?
> Может: escape analysis в JIT кладёт на стек объекты, которые не покидают метод. Это оптимизация, а не гарантия.

## References

- [Fundamentals of garbage collection](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals)
- [Runtime configuration options for threading](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/threading)
- [StackOverflowException class](https://learn.microsoft.com/en-us/dotnet/api/system.stackoverflowexception)
- [What's new in the .NET 10 runtime](https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-10/runtime)
