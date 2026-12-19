---
title: "Lambdas and Closures"
summary: "Lambda — это метод и delegate на него, а захваченные переменные компилятор переносит в скрытый объект в куче. Отсюда скрытые аллокации в горячем пути и объекты, которые живут дольше, чем кажется."
tags: [csharp, closures, performance, memory-management]
format: focused
status: in-progress
publish: true
order: 21
created: 2026-12-10
---

> [!summary]
> Lambda — это обычный метод, который компилятор создаёт за вас, и delegate на него. Локальные переменные, которые использует lambda, переезжают в скрытый объект в куче — closure. Поэтому lambda с захватом аллоцирует на каждом вызове окружающего метода и держит захваченное, пока жив delegate.

## Lambda Expressions

Lambda — короткий способ передать кусок кода как значение. Компилятор превращает её тело в обычный метод с непроизносимым именем, а в месте, где lambda написана, создаёт delegate на этот метод.

```csharp
Func<Order, bool> isBig = o => o.Total > 100;              // метод + delegate
Expression<Func<Order, bool>> isBigExpr = o => o.Total > 100; // дерево объектов
```

Один и тот же текст может стать двумя разными вещами, и решает тип, в который lambda присваивается. В `Func<>` или `Action<>` она становится исполняемым кодом. В `Expression<Func<>>` компилятор строит expression tree — объекты, которые описывают код: «параметр `o`», «свойство `Total`», «сравнение с 100».

```mermaid
flowchart TD
    G["сравнение >"] --> P["o.Total"]
    G --> N["100"]
    G -. "EF Core" .-> S["WHERE Total > 100"]
```

Дерево можно обойти по узлам, поэтому EF Core может перевести такую lambda в SQL.

## Closures

Lambda может пользоваться локальными переменными метода, где её написали, даже после того, как этот метод завершился. Значит, эти переменные должны пережить stack frame метода.

```csharp
public Func<Order, bool> BigOrderFilter(decimal minTotal)
{
    int checks = 0;
    return o => { checks++; return o.Total > minTotal; };
}
```

Компилятор переписывает этот код примерно так:

```csharp
sealed class DisplayClass   // настоящее имя: <>c__DisplayClass0_0
{
    public decimal minTotal;
    public int checks;
    public bool Lambda(Order o) { checks++; return o.Total > minTotal; }
}
// в методе: var c = new DisplayClass(); c.minTotal = minTotal;
//           return new Func<Order, bool>(c.Lambda);
```

Этот скрытый класс называют display class. Объект этого класса и есть closure (замыкание). Захваченные переменные перестают быть локальными: это поля объекта в куче. Метод работает с ними через этот объект, и delegate держит на него ссылку.

```mermaid
flowchart LR
    subgraph Stack["стек: BigOrderFilter"]
        V["c"]
    end
    subgraph Heap["куча"]
        subgraph C["closure"]
            F1["minTotal = 100"]
            F2["checks = 0"]
        end
        D["delegate Func"]
    end
    V --> C
    D -- "Target" --> C
    D -- "Method" --> M["DisplayClass.Lambda"]
```

Когда метод вернул управление, его frame снят, но closure остаётся жить, пока на него ссылается delegate. Вот за это и платите: один объект в куче на каждый вызов `BigOrderFilter`, плюс сам delegate.

### Captured ref and Span

Раз захваченная переменная становится полем объекта в куче, захватить можно не всё. Lambda не может захватить параметр `ref`, `in` или `out`: это ссылка на чужую переменную, которая живёт в стеке вызывающего метода. По той же причине нельзя захватить `Span<T>` и другие ref struct: им запрещено лежать в куче. Компилятор отвечает ошибкой, и обычное решение — скопировать нужное значение в обычную локальную переменную.

## Capture by Reference

Lambda захватывает саму переменную, а не её значение в момент создания. Переменная существует в одном экземпляре — как поле closure, и метод, и lambda читают и пишут именно её.

```csharp
decimal discount = 5;
Func<decimal, decimal> apply = price => price - discount;

discount = 10;
Console.WriteLine(apply(100)); // 90, а не 95
```

Работает и в обратную сторону: если lambda меняет переменную, метод видит новое значение. Две lambda в одном методе, которые используют одну переменную, тоже делят её между собой.

На практике это ломается в отложенном коде. Lambda, переданная в `Task.Run`, в обработчик события или в отложенный LINQ-запрос, выполнится позже, и к этому моменту переменная может уже измениться. Если нужно значение на момент создания, его копируют в отдельную локальную переменную и захватывают копию.

## Loop Variable Capture

Самая известная ловушка: lambda, созданные в цикле `for`, видят одно и то же финальное значение счётчика.

```csharp
var actions = new List<Action>();
for (int i = 0; i < 3; i++)
    actions.Add(() => Console.Write(i));
foreach (var a in actions) a(); // 333
```

У `for` переменная `i` объявлена один раз на весь цикл, поэтому closure тоже один. Три delegate смотрят в одно поле, а после выхода из цикла там 3.

С `foreach` всё иначе: с C# 5 переменная цикла создаётся заново на каждой итерации. Каждая lambda получает свой closure, и тот же код с `foreach (var i in new[] { 0, 1, 2 })` печатает `012`.

```mermaid
flowchart LR
    subgraph For["for: 333"]
        A1["delegate 1"] --> C1["closure: i = 3"]
        A2["delegate 2"] --> C1
        A3["delegate 3"] --> C1
    end
    subgraph Foreach["foreach: 012"]
        B1["delegate 1"] --> D1["closure: i = 0"]
        B2["delegate 2"] --> D2["closure: i = 1"]
        B3["delegate 3"] --> D3["closure: i = 2"]
    end
```

Для `for` лечится копией внутри тела: `int copy = i; actions.Add(() => Console.Write(copy));`. Переменная `copy` объявлена в теле цикла, поэтому на каждой итерации появляется новая.

## Hidden Allocations

Lambda без захвата почти ничего не стоит, а lambda с захватом аллоцирует при каждом вызове окружающего метода. Цена зависит от того, что именно lambda использует снаружи:

| Что использует lambda | Аллокации на вызов метода |
|---|---|
| Ничего, только свои параметры | Нет: delegate создаётся один раз и кэшируется |
| Поля или методы `this` | Новый delegate |
| Локальные переменные или параметры | Closure и delegate |

Типичный пример — фильтр в методе, который вызывается на каждый запрос:

```csharp
public List<Order> ForCustomer(int customerId) =>
    _orders.Where(o => o.CustomerId == customerId).ToList(); // closure + delegate на вызов
```

Каждый вызов создаёт closure для `customerId` и новый delegate. Два маленьких объекта — немного, но на тысячах запросов в секунду они добавляют работы GC.

### Closure Allocation Point

Closure создаётся в начале scope, где объявлена захваченная переменная, а не там, где написана lambda. Для параметра это начало метода.

```csharp
public Tariff Get(string code, string region)
{
    if (_cache.TryGetValue(code, out var tariff)) // closure для region уже создан
        return tariff;
    return _cache.GetOrAdd(code, c => Load(c, region));
}
```

Даже когда метод возвращает значение из кэша и до lambda не доходит, closure для `region` уже аллоцирован. Чтобы fast path был бесплатным, медленную ветку выносят в отдельный метод: тогда closure создаётся только в нём.

## Static Lambdas

Чтобы lambda случайно ничего не захватила, её можно пометить `static` (C# 9). Компилятор проверяет это сам: static lambda не может использовать локальные переменные, параметры и `this`.

```csharp
decimal minTotal = 100;
Func<Order, bool> isBig = static o => o.Total > 100;        // ✅
Func<Order, bool> isBig2 = static o => o.Total > minTotal;  // ❌ ошибка CS8820
```

Константы и static члены класса использовать можно. Отсюда польза для горячего пути: случайный захват превращается в ошибку компиляции, а не в тихую аллокацию, которую потом ищут в профайлере.

### State-Passing Overloads

Если lambda нужны данные снаружи, их можно передать аргументом, а не захватом. Многие API для этого имеют перегрузку с отдельным параметром для state:

```csharp
var t1 = _cache.GetOrAdd(code, c => Load(c, region));                // ❌ захват region
var t2 = _cache.GetOrAdd(code, static (c, r) => Load(c, r), region); // ✅ region аргументом
```

`ConcurrentDictionary.GetOrAdd` с третьим аргументом передаёт его в фабрику. Вторая lambda ничего не захватывает, поэтому delegate кэшируется, а closure не создаётся вовсе. Если такой перегрузки нет, захват остаётся единственным вариантом, и тогда его держат вне горячего пути.

## Local Functions

Local function тоже умеет пользоваться переменными своего метода, но пока её просто вызывают, closure не уезжает в кучу.

```csharp
public int CountBig(List<Order> orders, decimal minTotal)
{
    int count = 0;
    foreach (var o in orders)
        if (IsBig(o)) count++;
    return count;

    bool IsBig(Order o) => o.Total > minTotal;
}
```

Здесь компилятор кладёт захваченный `minTotal` в struct на стеке и передаёт его в `IsBig` по ссылке. Аллокаций нет. Но стоит передать local function как delegate, например `orders.Where(IsBig)`, — и она обходится так же, как lambda: closure в куче и новый delegate.

```mermaid
flowchart LR
    subgraph Direct["прямой вызов"]
        F1["IsBig"] -- "ref" --> S1["struct на стеке"]
    end
    subgraph AsDelegate["Where(IsBig)"]
        D1["delegate"] -- "Target" --> H1["closure в куче"]
    end
```

Есть и два отличия в возможностях. У local function есть имя, поэтому она может вызывать сама себя, а для рекурсивной lambda приходится заранее объявлять переменную delegate. И только local function может быть итератором с `yield return`: в lambda `yield` запрещён.

Отсюда практическое правило: помощник, который вызывают внутри метода, лучше писать local function. Lambda уместна там, где код и так передают как delegate.

## Closure Lifetime

Захваченная переменная живёт столько, сколько живёт delegate, который на неё ссылается. Пока delegate лежит в кэше, в таймере, в singleton или в подписке на событие, GC не соберёт ничего из захваченного.

Опаснее всего то, что lambda одного scope делят один closure. Компилятор создаёт один display class на scope и кладёт туда все переменные, которые захватила хоть одна lambda.

```csharp
byte[] report = BuildReport(); // 50 MB
int reportId = SaveReport(report);

_ = Task.Run(() => Upload(report));                     // отработает и исчезнет
_onShutdown.Add(() => _log.Info($"report {reportId}")); // живёт до конца процесса
```

Вторая lambda использует только `reportId`, но closure у обеих общий. Поэтому подписка на shutdown держит и 50 MB `report`, хотя сама к нему не обращается.

```mermaid
flowchart LR
    S["_onShutdown<br/>живёт вечно"] --> D2["delegate: log reportId"]
    T["Task.Run<br/>завершился"] -.-> D1["delegate: Upload"]
    D2 --> C["closure<br/>reportId = 42<br/>report"]
    D1 -.-> C
    C --> B["byte[] 50 MB"]
```

Лечат тем, что разводят переменные по разным scope: долгоживущую lambda создают в отдельном методе, куда передают только `reportId`. Ищут такое в memory dump: в цепочке ссылок к большому объекту виден `<>c__DisplayClass`.

### Captured DbContext

Фоновая lambda в контроллере держит живым сам контроллер, но не scope запроса, поэтому `DbContext` к моменту сохранения уже disposed.

```csharp
_ = Task.Run(async () =>
{
    await Task.Delay(TimeSpan.FromSeconds(5));
    await _db.SaveChangesAsync(); // ❌ запрос уже завершился, DbContext disposed
});
```

`_db` — поле контроллера, поэтому lambda захватывает `this`. Запрос завершается. DI вызывает `Dispose` у `DbContext` этого запроса. Через пять секунд `SaveChangesAsync` бросает `ObjectDisposedException`. Для фоновой работы создают свой scope и берут `DbContext` из него, через `IServiceScopeFactory`.

## Key Takeaways

- Lambda — это метод, который генерирует компилятор, и delegate на него; в `Expression<>` она становится деревом, которое читает EF Core.
- Захваченные переменные переезжают в display class в куче; closure живёт, пока жив delegate.
- Lambda захватывает переменную, а не значение: изменения видны в обе стороны.
- В `for` один closure на весь цикл, поэтому lambda видят финальное значение; в `foreach` с C# 5 переменная новая на каждой итерации.
- Lambda без захвата кэшируется; с захватом `this` создаёт delegate, с захватом локальных — closure и delegate на каждый вызов.
- Closure создаётся в начале scope захваченной переменной, даже если lambda не выполнится.
- `static` lambda и state-перегрузки убирают захват; local function без конверсии в delegate не аллоцирует.
- Lambda одного scope делят один closure, поэтому долгоживущая lambda может держать чужой большой объект.

## Questions

> [!qard]- Что генерирует компилятор для lambda, которая использует локальную переменную?
> Скрытый класс (display class), где переменная становится полем, а тело lambda — методом. Метод работает с переменной через объект этого класса, delegate ссылается на него через `Target`.

> [!qard]- Что напечатают три lambda с `Console.Write(i)`, созданные в цикле `for` до 3?
> `333`: у `for` одна переменная на весь цикл и один closure. В `foreach` с C# 5 переменная новая на каждой итерации, поэтому будет `012`.

> [!qard]- Если изменить переменную после создания lambda, что увидит lambda?
> Новое значение. Lambda захватывает саму переменную, а не копию её значения.

> [!qard]- Когда lambda аллоцирует память?
> Lambda без захвата — один раз, delegate кэшируется. С захватом `this` — новый delegate на каждый вызов. С захватом локальных переменных — closure и delegate на каждый вызов.

> [!qard]- Зачем нужна `static` lambda?
> Она запрещает захват локальных переменных и `this`, и компилятор это проверяет. Случайная аллокация closure становится ошибкой компиляции.

> [!qard]- Чем local function лучше lambda по памяти?
> Пока local function вызывают напрямую, захваченные переменные лежат в struct на стеке и аллокаций нет. Передали её как delegate — она стоит столько же, сколько lambda.

> [!qard]- Как lambda может вызвать утечку памяти?
> Delegate держит closure со всем захваченным. Lambda одного scope делят один closure, поэтому долгоживущая lambda может держать большой объект, который захватила соседняя.

> [!qard]- Почему lambda не может захватить `Span<T>` или `ref` параметр?
> Захваченная переменная становится полем объекта в куче, а ref struct и ссылки на чужие переменные лежать в куче не могут.

## References

- [Lambda expressions and anonymous functions — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/lambda-expressions)
- [Local functions — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/local-functions)
- [Expression trees — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/expression-trees/)
- [Know thine implicit allocations — .NET Blog](https://devblogs.microsoft.com/dotnet/know-thine-implicit-allocations/)
- [Understanding the cost of C# delegates — .NET Blog](https://devblogs.microsoft.com/dotnet/understanding-the-cost-of-csharp-delegates/)
- [Dissecting the local functions in C# 7 — Microsoft Premier Developer](https://devblogs.microsoft.com/premier-developer/dissecting-the-local-functions-in-c-7/)
- [Closing over the loop variable considered harmful — Eric Lippert](https://ericlippert.com/2009/11/12/closing-over-the-loop-variable-considered-harmful-part-one/)
- [ConcurrentDictionary.GetOrAdd — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.concurrent.concurrentdictionary-2.getoradd)
