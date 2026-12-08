---
publish: true
title: C# Type System
created: 2026-12-06
modified: 2026-12-08T14:13:58.367Z
published: 2026-12-08T14:13:58.367Z
tags:
  - csharp
  - oop
  - generics
  - nullable-reference-types
summary: "Классы и struct, наследование и полиморфизм, interface против abstract class, records, generics с variance и nullable reference types: как устроены типы C# и что о них спрашивают на собеседовании."
status: done
order: 11
prereqs:
  - "[[CSharp Fundamentals]]"
  - "[[Value vs Reference Types]]"
---

> [!summary]
> Этот hub собирает систему типов C#: class и struct, наследование, interface и abstract class, records, generics и nullable reference types.
> В каждой теме важно, кто принимает решение: компилятор при сборке или runtime при выполнении. `override` выбирает метод по объекту, `new` по переменной, `string?` проверяет только компилятор. Почти все ловушки здесь в том, что код компилируется, а ломается на проде: виртуальный вызов в конструкторе, общий список после `with`, `null` в JSON при включённых NRT.

## Classes and Structs

Чем class отличается от struct, и что компилятор делает с параметром primary constructor?

- class — reference type: объект живёт в куче, переменная хранит ссылку. У класса ровно один прямой базовый класс, корень всех классов — `System.Object`.
- struct — value type: значение копируется при присваивании, передаче в метод и возврате. Struct неявно `sealed`, но может реализовать интерфейсы. Что выбрать и ловушки struct — в [[Value vs Reference Types]].

Конструкторы:

- если класс не объявил ни одного конструктора, компилятор добавляет конструктор без параметров: `public`, у abstract класса `protected`. Объявили любой конструктор — этот пропадает;
- `: this(...)` вызывает другой конструктор того же класса, `: base(...)` — конструктор базового. Так проверка аргументов живёт в одном месте;
- в `static class` все члены обязаны быть `static`, и экземпляр не создать. См. [[Static Members and Type Initialization]].

Primary constructor (C# 12) — параметры прямо в заголовке class или struct. Они видны во всём теле типа. Что с ними делает компилятор:

- параметр не становится свойством или членом класса: снаружи его не видно, и `this.repository` не компилируется;
- если параметр используется в методе, компилятор хранит его в скрытом private поле. Это называют captured parameter. Если параметр нужен только инициализатору поля, скрытого поля нет;
- параметр не `readonly`: класс может присвоить ему новое значение;
- в `record` те же скобки создают public свойства.

Типичный случай — dependency injection. Параметр заменяет пару «`private readonly` поле + конструктор». Цена: меньше кода, но без гарантии `readonly`. Конструкторы подробно, `partial` и вложенные типы — в [[Classes and Structs]].

```csharp
public sealed class OrderService(IOrderRepository repository)
{
    public Task<Order?> GetAsync(Guid id) => repository.FindAsync(id);    // repository захвачен в скрытое поле
    public void UseCache(IOrderRepository cached) => repository = cached; // компилируется: параметр не readonly
}
public record OrderDto(Guid Id, decimal Total); // в record те же скобки дают public init properties
```

## Inheritance and Polymorphism

`PaymentProvider p = new CardPaymentProvider();` Какой метод вызовет `p.Fee()`, если в наследнике он помечен `override`, а какой, если `new`?

Полиморфизм — один и тот же вызов `p.Fee()` выполняет разный код в зависимости от объекта. Его включают модификаторы:

- `virtual` в базе разрешает наследнику заменить метод;
- `override` в наследнике заменяет его. Метод выбирается по runtime type, то есть по реальному типу объекта, а не по типу переменной. Это называют virtual dispatch. override может вызвать реализацию базы через `base.Fee(amount)`;
- `abstract` — виртуальный метод без тела. Каждый не-abstract наследник обязан его переопределить.

`new` — method hiding: наследник объявляет новый метод с тем же именем, не связанный с методом базы. Какой из двух вызвать, компилятор решает по типу переменной. Без `new` и без `override` компилятор выдаёт warning CS0108 или CS0114, но метод всё равно скрывает базовый.

```csharp
public abstract class PaymentProvider
{
    public virtual decimal Fee(decimal amount) => 0m;
    public string Name() => "generic";
}
public sealed class CardPaymentProvider : PaymentProvider
{
    public override decimal Fee(decimal amount) => amount * 0.015m;
    public new string Name() => "card";
}
PaymentProvider p = new CardPaymentProvider();
p.Fee(100m); // 1.500: override, метод выбирает runtime type объекта
p.Name();    // "generic": new скрывает, метод выбирает тип переменной p
```

`sealed` на классе запрещает от него наследоваться. `sealed` на `override` запрещает переопределять метод дальше, попытка — ошибка CS0239. Анализатор CA1852 предлагает запечатать internal типы без наследников, но по умолчанию он выключен; его документация говорит только, что `sealed` «может улучшить производительность».

Порядок создания объекта — классический вопрос. Если наследник не вызвал `base(...)` явно, компилятор подставляет `base()`. Что выполняется при `new CardPaymentProvider(key)`:

1. инициализаторы полей наследника, в порядке объявления;
2. конструктор базы: сначала её инициализаторы полей, потом тело;
3. тело конструктора наследника.

Следствие: если конструктор базы вызывает виртуальный метод, выполняется override наследника. Поля с инициализаторами к этому моменту заполнены, а поля, которые присваивает тело конструктора наследника, ещё хранят `null` или `0`. Как это роняет прод — Pitfall 1. Vtables, covariant return types и composition over inheritance — в [[Inheritance and Polymorphism]].

## Interfaces vs Abstract Classes

Когда вы выберете интерфейс, а когда abstract class, и что изменили default interface methods в C# 8?

| | `interface` | `abstract class` |
|---|---|---|
| Поля и конструкторы экземпляра | нет | да |
| Сколько у одного типа | сколько угодно | один базовый класс |
| Может ли struct использовать | да | нет |
| Доступ членов по умолчанию | `public`, с телом и без | `private` |
| Новый член в новой версии | ломает реализации, если у члена нет тела | `virtual` член с телом ничего не ломает |

Правило выбора:

- interface — контракт, который реализуют несвязанные типы, или одна из нескольких возможностей типа: `IPaymentGateway`, `IComparable<T>`. Через интерфейсы работают DI и подмена в тестах;
- abstract class — общее состояние, конструкторы и non-public код для семейства родственных типов. Пример — template method: база фиксирует шаги алгоритма, наследник реализует один шаг.

Default interface method (DIM, C# 8) — член интерфейса с телом. Он нужен, чтобы добавить член в уже опубликованный интерфейс и не сломать тех, кто его реализует. DIM требует runtime .NET Core 3.0+ / .NET 5+. На старых runtime, включая .NET Framework с C# 7.3 по умолчанию, компилятор его отклоняет (CS8701).

Главный факт о DIM: класс не наследует члены интерфейса. Default реализацию можно вызвать только через переменную типа интерфейса.

```csharp
public interface IPaymentGateway
{
    Task ChargeAsync(Money amount);
    bool SupportsRefunds => false; // DIM: тело прямо в интерфейсе
}
public sealed class CardGateway : IPaymentGateway
{
    public Task ChargeAsync(Money amount) => Task.CompletedTask; // вызов платёжного API опущен
}
var gateway = new CardGateway();
var a = gateway.SupportsRefunds;                    // ❌ не компилируется: класс не унаследовал член интерфейса
var b = ((IPaymentGateway)gateway).SupportsRefunds; // ✅ false: реализация по умолчанию из интерфейса
```

Интерфейс может объявить и `static abstract` члены (C# 11, .NET 7+), на них построен generic math. Struct, приведённый к интерфейсу, упаковывается (boxing), подробнее в [[Value vs Reference Types]]. Diamond, explicit implementation и версионирование — в [[Interfaces vs Abstract Classes]].

## Records and Immutability

Что компилятор генерирует для `record`, и почему `with` не делает глубокую копию?

`record` (C# 9) — тип, для которого компилятор генерирует равенство по значению и ещё несколько членов:

- `Equals(object)`, `Equals(R?)` из `IEquatable<R>`, `GetHashCode`, `==` и `!=` — сравнение по значениям свойств. Контракт этих методов — в [[Equality and Hashing]];
- `ToString()` в формате `OrderDto { Id = ..., Total = 10 }`;
- метод копирования для `with` и `Deconstruct` у positional record.

В positional record `record OrderDto(Guid Id, decimal Total)` каждый параметр становится public свойством. Можно ли его менять, зависит от вида record:

- `record` / `record class` — reference type, свойства `init`;
- `record struct` (C# 10) — value type, свойства read-write;
- `readonly record struct` — value type, свойства `init`.

```csharp
var a = new OrderDto(orderId, 10m);
var b = new OrderDto(orderId, 10m);
Console.WriteLine(a == b);              // True: сравниваются значения свойств, а не ссылки
Console.WriteLine(a);                   // OrderDto { Id = 6f1c..., Total = 10 }
var discounted = a with { Total = 9m }; // новый объект, a не изменился
```

`with` создаёт копию и меняет в ней указанные свойства. Копия поверхностная (shallow): если свойство ссылается на `List<OrderLine>`, оригинал и копия держат один и тот же список. Чем это опасно — Pitfall 2.

Инструменты неизменяемости:

- `const` — значение известно при компиляции, компилятор вписывает его прямо в вызывающий код, см. [[Const vs Readonly]];
- `readonly` поле присваивается только в объявлении или в конструкторе;
- `init` свойство задаётся только при создании объекта; `readonly struct` запрещает менять поля после создания.

Общий предел у всех: они замораживают ссылку, а не объект за ней. `readonly` поле со списком нельзя заменить другим списком, но в сам список можно добавлять элементы. Init-only свойства records тоже дают только shallow immutability. Полную неизменяемость даёт только неизменяемый тип на каждом уровне: например, `ImmutableList<T>`, элементы которого тоже records с `init` свойствами.

Records задуманы для неизменяемых данных: DTO, сообщения, value objects, ключи словаря. Сущность с identity и меняющимся состоянием остаётся классом; Microsoft пишет, что records не подходят как entity types в EF Core. Наследование records — в [[Records]].

## Generics and Variance

Почему `List<Order>` нельзя передать туда, где ждут `List<object>`, а `IEnumerable<object>` можно?

Generic тип принимает тип как параметр: в `List<T>` вместо `T` подставляется `Order`. Что это даёт по сравнению с `ArrayList` и `object`:

- компилятор проверяет типы, и не нужны приведения в runtime с риском `InvalidCastException`;
- generic коллекции не упаковывают value types: `List<int>` хранит числа без boxing, см. [[Memory Management]].

В .NET нет type erasure, как в Java: runtime знает реальный `T`, его видно через reflection. Для каждого value type аргумента runtime создаёт отдельную специализированную версию типа. Все reference type аргументы делят одну общую версию, потому что все ссылки одного размера. Статические поля у каждого закрытого типа свои: `Cache<Order>` и `Cache<Customer>` не делят статику.

Constraint (ограничение) сужает, какой `T` можно подставить. Без constraint компилятор знает о `T` только члены `object`, с ним разрешает члены указанного типа. Варианты: `class`, `struct`, `notnull`, `unmanaged`, `new()`, базовый класс, интерфейс; `class` / `struct` / `notnull` / `unmanaged` пишут первым, `new()` последним.

```csharp
public abstract class Entity { public Guid Id { get; init; } }
public sealed class InMemoryRepository<T> where T : Entity
{
    private readonly List<T> _items = [];
    public T? Find(Guid id) => _items.FirstOrDefault(e => e.Id == id); // e.Id доступен благодаря where T : Entity
}
```

Variance отвечает, можно ли подставить generic одного типа туда, где ждут generic другого:

- covariance (`out T`): последовательность `Order` можно использовать как последовательность `object`, потому что `T` только отдаётся наружу;
- contravariance (`in T`): обработчик `object` можно использовать как обработчик `Order`, потому что `T` только принимается.

Правила variance (C# 4):

- только у generic интерфейсов и делегатов: `IEnumerable<out T>`, `IReadOnlyList<out T>`, `IComparer<in T>`, `Action<in T>`, `Func<in T, out TResult>`;
- только для reference type аргументов, для `int` параметр остаётся invariant;
- `List<T>` invariant: он и читает, и пишет `T`. Если бы `List<Order>` был `List<object>`, в него можно было бы добавить `Customer`.

```csharp
IEnumerable<object> items = new List<Order>(); // ✅ IEnumerable<out T> ковариантен
Action<object> logAny = o => Console.WriteLine(o);
Action<Order> logOrder = logAny;               // ✅ Action<in T> контравариантен
List<object> list = new List<Order>();         // ❌ не компилируется: List<T> invariant
IEnumerable<object> ids = new List<int>();     // ❌ не компилируется: variance только для reference types
```

Массивы ковариантны без этой защиты: `object[] arr = new Order[1]` компилируется, а запись туда `Customer` бросает `ArrayTypeMismatchException` в runtime. См. [[Arrays and Iterators]]; generic math и тонкости constraints — в [[Generics]].

## Nullable Reference Types

В проекте включён `<Nullable>enable</Nullable>`. Почему сервис всё равно падает с `NullReferenceException`?

`int?` и `string?` устроены по-разному. `int?` — другой тип, `Nullable<int>`: struct с `HasValue` (см. [[Variables and Built-in Types]]). `string?` — тот же runtime тип, что `string`, а `?` — только пометка для компилятора.

Nullable reference types (NRT, C# 8) — режим, в котором `string` значит «никогда не null», а `string?` — «может быть null». Компилятор следит за этим через flow analysis: для каждой переменной он помнит состояние not-null или maybe-null и обновляет его после проверок на `null` и присваиваний.

```csharp
Customer? customer = FindCustomer(email);
customer.SendReceipt(order); // warning CS8602: customer может быть null
if (customer is null) return;
customer.SendReceipt(order); // warning нет: flow analysis видит проверку выше
```

Главные предупреждения: CS8602 — обращение к значению, которое может быть null; CS8618 — non-nullable поле или свойство осталось без значения после конструктора. Это warnings, а не ошибки, и runtime проверок компилятор не добавляет. Блокирующими их делает `<WarningsAsErrors>nullable</WarningsAsErrors>`. По умолчанию режим выключен, но шаблоны новых проектов включают его с .NET 6.

Null всё равно приходит из JSON и БД (см. In Production), из библиотек без аннотаций и через оператор `!` (null-forgiving). Этот оператор убирает warning и ничего не делает в runtime.

Честные инструменты вместо `!` (атрибуты и миграция подробно — в [[Nullable Reference Types]]):

- `required` (C# 11) заставляет вызывающий код задать свойство при создании объекта, и CS8618 уходит. См. [[Properties and Access Modifiers]];
- атрибут `[NotNullWhen(true)]` на out-параметре метода `TryXxx` говорит компилятору, что при `true` значение не null.

## Pitfalls & Trade-offs

1. **Виртуальный вызов из конструктора.** Конструктор базы вызывает `Configure()`, а override читает поле, которое тело конструктора наследника ещё не присвоило. `new CardPaymentProvider(key)` падает с `NullReferenceException`. Исправление: не вызывать virtual методы в конструкторе; передать данные через `base(...)` или создавать объект фабричным методом.
   ```csharp
   public abstract class PaymentProvider
   {
       protected PaymentProvider() => Configure(); // вызывает override наследника
       protected virtual void Configure() { }
   }
   public sealed class CardPaymentProvider : PaymentProvider
   {
       private readonly string _apiKey;
       private CardClient? _client;
       public CardPaymentProvider(string apiKey) => _apiKey = apiKey; // выполнится после конструктора базы
       protected override void Configure() => _client = new CardClient(_apiKey.Trim()); // _apiKey ещё null → NRE
   }
   ```
2. **`with` копирует поверхностно.** Снимок заказа для аудита сделали через `with`, и он делит список `Lines` с живым заказом. Следующее изменение заказа переписывает «историю». Компромисс: shallow copy дешёвая, но вы платите общим изменяемым состоянием, поэтому ссылочным свойствам records дают неизменяемые типы.
   ```csharp
   public record OrderSnapshot(Guid Id, List<OrderLine> Lines);
   var audit = current with { };
   current.Lines.Add(extraLine); // ❌ audit.Lines тоже изменился: список один на двоих
   public record OrderSnapshot(Guid Id, ImmutableList<OrderLine> Lines); // ✅ Add возвращает новый список
   ```
3. **`null!`, чтобы заглушить NRT.** Warning пропал, а `null` остался, и `NullReferenceException` всплывает далеко от причины. Документация допускает `null!` для члена, который точно заполнит другой код, например `DbSet` в EF Core. В остальных случаях — `required`, конструктор или честный `string?`. Незаданный `required` член — ошибка компиляции.
   ```csharp
   public string CustomerEmail { get; set; } = null!;  // ❌ warning CS8618 убран, null остался
   public required string CustomerEmail { get; init; } // ✅ без значения объект не создать
   ```
4. **Глубокие иерархии наследования (fragile base class).** Изменение в `PaymentProvider`, например новый порядок вызовов или новый virtual метод, ломает наследников, которых автор базы не видел. Компромисс: наследование даёт переиспользование кода одной строкой, но вы платите жёсткой связью с внутренностями базового класса. Правило: по умолчанию composition и интерфейсы, наследование — для настоящего «is-a» с маленькой базой, остальное `sealed`.

## In Production

`OrdersApi`, minimal API endpoint `POST /orders`, NRT включены. Тело запроса — `public record CreateOrderRequest(string CustomerEmail, List<OrderLineRequest> Lines);`.

Как это ломается:

1. Тип говорит, что `CustomerEmail` никогда не null, и handler его не проверяет.
2. Клиент партнёра присылает `"customerEmail": null`.
3. Minimal API читает тело через `System.Text.Json`. System.Text.Json по умолчанию игнорирует nullable аннотации: `RespectNullableAnnotations` выключен, и ASP.NET Core его не включает. Record создаётся с `null` без ошибки.
4. Handler вызывает `request.CustomerEmail.ToLowerInvariant()` и падает с `NullReferenceException`. Клиент получает ошибку сервера (5xx) вместо 400 с описанием проблемы, а в логах растёт число NRE в строке, где null «не может быть».

В MVC контроллере с `[ApiController]` есть свой шаг: при включённых NRT валидация считает non-nullable свойства неявно `[Required]` и сама отвечает 400. У minimal API неявного `[Required]` нет: встроенная валидация (.NET 10+, `builder.Services.AddValidation()`) проверяет только явные атрибуты DataAnnotations, например `[Required]`, и тоже отвечает 400.

```csharp
// ❌ BAD: аннотация string принята за проверку, а JSON её не соблюдает
app.MapPost("/orders", (CreateOrderRequest request, OrderService orders) =>
    orders.CreateAsync(request.CustomerEmail.ToLowerInvariant(), request.Lines)); // null из JSON → NullReferenceException
// ✅ GOOD (.NET 9+): десериализатор проверяет аннотации на границе
builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.RespectNullableAnnotations = true;          // "customerEmail": null → JsonException
    options.SerializerOptions.RespectRequiredConstructorParameters = true; // поля нет в JSON → тоже ошибка
});
```

Что делает исправление и где его граница:

- явный `null` в non-nullable свойстве или параметре конструктора бросает `JsonException`. Minimal API отвечает на неудачную десериализацию 400 и не вызывает handler;
- отсутствующее поле `RespectNullableAnnotations` не ловит, значение останется `null`. Для этого нужен `RespectRequiredConstructorParameters`, `required` или `[JsonRequired]`. Microsoft советует новым приложениям включать оба флага;
- элементы коллекций флаг не проверяет: `"lines": [null]` пройдёт, потому что `List<T>` и `List<T?>` в runtime неразличимы. Такие места валидируют явно.

Правило: NRT описывают ваш код, а данные извне проверяют на границе системы.

## Questions

> [!qard]- Чем `override` отличается от `new` у метода, и что вызовет переменная базового типа?
> `override` заменяет virtual метод: через базовую переменную вызовется версия наследника. `new` объявляет новый метод с тем же именем: через базовую переменную вызовется версия базы.
> `override` выбирает runtime по реальному типу объекта (virtual dispatch), `new` — компилятор по типу переменной. Скрытие без `new` — только warning (CS0108 или CS0114). С `new` один объект ведёт себя по-разному в зависимости от типа ссылки, поэтому в дизайне его избегают.

> [!qard]- Когда interface, а когда abstract class, и что дали default interface methods?
> Interface — контракт для несвязанных типов: их у класса сколько угодно, и его реализует struct. Abstract class — общее состояние, конструкторы и non-public код для родственных типов, базовый класс только один. Для DI и тестов берут интерфейс.
> DIM (C# 8, .NET Core 3.0+) добавляют член с телом в опубликованный интерфейс и не ломают реализации. Класс не наследует DIM: вызвать его можно только через переменную типа интерфейса.

> [!qard]- Что компилятор генерирует для `record`, и чем `record` отличается от `record struct`?
> Равенство по значению (`Equals`, `IEquatable<R>`, `GetHashCode`, `==`, `!=`), `ToString` со свойствами, копирование для `with` и `Deconstruct` у positional record.
> `record` — reference type с `init` свойствами. `record struct` — value type с read-write свойствами; `readonly record struct` делает их `init`. `with` копирует поверхностно, поэтому ссылочным свойствам records дают неизменяемые типы.

> [!qard]- Что такое covariance и contravariance, и почему `List<string>` нельзя присвоить в `List<object>`?
> Covariance (`out T`) позволяет использовать `IEnumerable<string>` как `IEnumerable<object>`: `T` только отдаётся. Contravariance (`in T`) позволяет использовать `Action<object>` как `Action<string>`: `T` только принимается.
> Variance есть только у generic интерфейсов и делегатов и только для reference type аргументов. `List<T>` и читает, и пишет `T`, иначе через `List<object>` в `List<string>` попал бы `Order`. Массивы ковариантны без этой защиты: ошибка всплывает в runtime как `ArrayTypeMismatchException`.

> [!qard]- Зачем generic constraints, и как runtime исполняет `List<int>` и `List<string>`?
> Без constraint компилятор знает о `T` только члены `object`. `where T : Entity` разрешает обращаться к `Id` и ограничивает, какие типы можно подставить.
> Generics в .NET не стираются. Для `List<int>` runtime создаёт отдельную версию, а все reference type аргументы, включая `string`, делят одну общую. Но статические поля свои у каждого закрытого типа: `Repository<Order>` и `Repository<Customer>` их не делят, хотя делят код.

> [!qard]- Защищают ли nullable reference types от `NullReferenceException`?
> Нет. Это аннотации и warnings компилятора: `string` и `string?` — один runtime тип, проверок в runtime нет. Null приходит из JSON, БД, библиотек без аннотаций и через `!`.
> Внутри своего кода NRT заметно сокращают такие ошибки, особенно с `<WarningsAsErrors>nullable</WarningsAsErrors>`. На границе нужна валидация: в .NET 9+ `RespectNullableAnnotations` ловит явный `null`, но не отсутствующее поле и не элементы коллекций.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — встроенные типы, приведения, равенство, параметры, свойства.
- [[Classes and Structs]] — конструкторы, primary constructors, `static` / `sealed` / `partial` классы, вложенные типы.
- [[Inheritance and Polymorphism]] — `virtual` / `override` / `new`, method tables, порядок конструкторов, covariant return types.
- [[Interfaces vs Abstract Classes]] — DIM и diamond, explicit implementation, static abstract members, версионирование API.
- [[Records]] — что генерирует компилятор, `with`, наследование records, records как DTO.
- [[Const vs Readonly]] — inlining `const`, `readonly` поля, «readonly не значит immutable».
- [[Generics]] — constraints, generics в runtime, статика per type, variance, generic math.
- [[Nullable Reference Types]] — nullable context, flow analysis, атрибуты, миграция, JSON и EF Core.
- [[Value vs Reference Types]] — семантика копирования, struct или class, boxing через интерфейс.
- [[Equality and Hashing]], [[Properties and Access Modifiers]], [[Static Members and Type Initialization]], [[Type Conversions]], [[Variables and Built-in Types]], [[Arrays and Iterators]].
- [[Memory Management]], [[CLR Execution]], [[CLR and JIT]], [[Minimal APIs]], [[Model Binding]].

## References

- Microsoft Learn — Inheritance: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/object-oriented/inheritance
- Microsoft Learn — Structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct
- Microsoft Learn — sealed: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/sealed
- Microsoft Learn — Instance constructors: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/instance-constructors
- Microsoft Learn — Tutorial: primary constructors: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/tutorials/primary-constructors
- C# standard — Classes: https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/classes.md
- Microsoft Learn — Knowing when to use override and new: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/knowing-when-to-use-override-and-new-keywords
- Microsoft Learn — new modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/new-modifier
- Microsoft Learn — CA1852: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca1852
- Microsoft Learn — Interfaces: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/types/interfaces
- Microsoft Learn — interface keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/interface
- Microsoft Learn — Accessibility levels: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/accessibility-levels
- Microsoft Learn — Default interface methods tutorial: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/interface-implementation/default-interface-methods-versions
- Microsoft Learn — Feature version errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/feature-version-errors
- Microsoft Learn — Records: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record
- Microsoft Learn — readonly: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/readonly
- Microsoft Learn — required: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/required
- Microsoft Learn — Generic types: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/types/generics
- Microsoft Learn — Generics in the runtime: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/generics-in-the-run-time
- Microsoft Learn — Constraints on type parameters: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/constraints-on-type-parameters
- Microsoft Learn — Covariance and contravariance in generics: https://learn.microsoft.com/en-us/dotnet/standard/generics/covariance-and-contravariance
- Microsoft Learn — Nullable reference types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-reference-types
- Microsoft Learn — Nullable warnings: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/nullable-warnings
- Microsoft Learn — Null-forgiving operator: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/null-forgiving
- Microsoft Learn — Respect nullable annotations (System.Text.Json): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/nullable-annotations
- Microsoft Learn — JsonSerializerOptions.RespectRequiredConstructorParameters: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.jsonserializeroptions.respectrequiredconstructorparameters
- Microsoft Learn — Minimal APIs parameter binding: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/parameter-binding
- Microsoft Learn — Model validation in ASP.NET Core MVC: https://learn.microsoft.com/en-us/aspnet/core/mvc/models/validation
- Microsoft Learn — Minimal APIs, validation support: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis#validation-support-in-minimal-apis
