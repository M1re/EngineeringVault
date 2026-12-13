---
publish: true
title: Extension Methods
created: 2026-12-06
modified: 2026-12-13T14:49:53.830Z
published: 2026-12-13T14:49:53.830Z
tags:
  - csharp
  - extension-methods
  - linq
  - api-design
summary: Что такое extension method и во что компилятор превращает вызов, почему выбор идёт по статическому типу и молча меняется, что делать с null receiver и что добавили блоки extension в C# 14.
status: done
order: 18
---

> [!summary]
> Extension method — статический метод, который вызывают как метод экземпляра. Компилятор выбирает его на этапе компиляции по статическому типу переменной, и только если у самого типа подходящего метода нет. Поэтому выбор молча меняется, когда в типе появляется метод с тем же именем или меняется тип переменной: если репозиторий вернёт `IEnumerable<Order>` вместо `IQueryable<Order>`, `Where` перестанет уходить в SQL: EF Core загрузит всю таблицу, а фильтр выполнится в памяти.

## Declaration and Typical Uses

Что такое extension method, и во что компилятор превращает `order.Total()`?

Extension method — статический метод в статическом классе, у первого параметра стоит `this`. Компилятор переписывает `order.Total()` в обычный статический вызов `OrderPricing.Total(order)`:

```csharp
public static class OrderPricing
{
    public static decimal Total(this Order order) =>
        order.Lines.Sum(l => l.UnitPrice * l.Quantity) - order.Discount;
}

var total = order.Total(); // компилятор пишет OrderPricing.Total(order)
```

Параметр с `this` — receiver: объект слева от точки. Компилятор передаёт его первым аргументом.

Правила:

- метод виден, когда его namespace подключён через `using` или `global using`, или когда вызывающий код сам лежит в этом namespace или во вложенном в него;
- метод самого типа с подходящей сигнатурой всегда побеждает extension;
- его можно вызвать на `null`: в момент вызова `NullReferenceException` нет, это статический вызов.

Класс с extension methods должен быть `static`, не generic и не вложенный, иначе ошибки CS1106 и CS1109.

После компиляции метод остаётся обычным static method. `ExtensionAttribute` помечает сам метод, его класс и сборку. C# ставит этот атрибут сам, а написать его руками — ошибка CS1112. Тип `Order` не меняется, и метод можно вызвать напрямую: `OrderPricing.Total(order)`.

Как у `IServiceCollection` появляется метод `AddOrdersModule()`, если менять этот интерфейс вы не можете?

Где extension methods — правильный инструмент:

- Поведение для любой реализации интерфейса. LINQ — это extension methods на `IEnumerable<T>`. В LINQ to Objects операторы, которые возвращают последовательность, выполняются только при переборе. Операторы `Queryable` — такие же extensions на `IQueryable<T>`: они ничего не запрашивают, а строят expression tree для provider. Подробнее в [[LINQ]]. Сюда же `ILogger.LogInformation` из `LoggerExtensions`.
- Тип не ваш: `string`, `HttpContext`, интерфейс из библиотеки.
- Fluent-цепочки. Метод возвращает свой receiver, и следующий вызов идёт по цепочке. Так устроены `Add{Group}` методы регистрации в DI: документация советует класть их в namespace `Microsoft.Extensions.DependencyInjection`.

```csharp
namespace Microsoft.Extensions.DependencyInjection;

public static class OrdersServiceCollectionExtensions
{
    public static IServiceCollection AddOrdersModule(this IServiceCollection services)
    {
        services.AddScoped<IOrderRepository, OrderRepository>();
        services.AddScoped<OrderService>();
        return services; // тот же receiver → следующий Add* вызывается на нём
    }
}

// Program.cs
builder.Services.AddOrdersModule().AddPaymentsModule();
```

Когда не нужны. Если тип ваш, пишите instance method. Он видит private-поля, а extension method их не видит: на него действуют те же модификаторы доступа, что и на любой внешний код. И instance method компилятор находит первым.

| | Instance method | Extension method | Default interface method |
|---|---|---|---|
| Нужно менять тип | да | нет | да, интерфейс |
| Доступ к private-членам класса | да | нет | нет, видит только члены интерфейса |
| Реализация может переопределить | если метод `virtual` | нет | да |
| Как выбирается вызов | по типу объекта для `virtual` | при компиляции, по статическому типу переменной | virtual dispatch, побеждает реализация класса |
| Появился | C# 1.0 | C# 3.0 | C# 8.0 |

## Resolution Rules

Почему после обновления NuGet-пакета с моделями ваш extension `Total()` перестал вызываться, хотя код не менялся и компилятор молчит?

Компилятор ищет метод в таком порядке:

1. Члены самого типа: instance и static methods статического типа receiver.
2. Если среди них есть хоть один применимый, выбирается он. Extension methods даже не рассматриваются.
3. Только если применимых нет, начинается поиск extension methods.
4. Поиск идёт от ближайшего объемлющего namespace наружу, до уровня файла (compilation unit). На каждом уровне сначала берутся типы, объявленные прямо в этом namespace, потом типы из `using` и `using static` этого уровня. На уровне файла к ним добавляются `global using` (C# 10).
5. Кандидат — только применимый метод с нужным именем, чей первый параметр принимает receiver. Extension с тем же именем для другого типа поиск не останавливает. Первый непустой набор кандидатов выигрывает, и по нему идёт обычный overload resolution. Нет одного лучшего метода — ошибка компиляции.
6. Не нашлось ни одного кандидата — ошибка CS1061. Её текст прямо подсказывает: «are you missing a using directive or an assembly reference?».

Шаг 2 — ответ на вопрос в начале раздела. Метод типа побеждает, даже если extension подходит по параметрам лучше. В примере из спецификации у класса есть `F(object)`, у extension — `F(this object, string)`, и вызов `c.F("hello")` уходит в `F(object)`:

```csharp
// v1 пакета OrdersApi.Models: у Order нет Total() → вызывается OrderPricing.Total(order)
// v2 добавил в Order: public decimal Total() => Lines.Sum(l => l.UnitPrice * l.Quantity); // без скидки
var total = order.Total(); // v2: компилятор выбрал Order.Total(), ваш extension больше не вызывается
```

Ошибки компиляции нет: новый вызов корректен. Клиенты просто перестают получать скидку. Защита: имя, которое вряд ли появится в типе (`TotalWithDiscount`), или явный вызов `OrderPricing.Total(order)` в критичном месте.

Выбор идёт по статическому типу receiver, то есть по объявленному типу переменной, а не по объекту в runtime. Virtual dispatch здесь нет, и `override` для extension method невозможен.

## Null Receiver

Почему `promoCode.IsBlank()` на `null` работает, а `promoCode.Trim()` бросает `NullReferenceException`?

Instance call на `null` бросает `NullReferenceException` прямо в строке вызова.

Extension call — это обычный static call: `PromoCodeExtensions.IsBlank(promoCode)`. `null` передаётся как обычный аргумент, и никто его не проверяет. Что делать с `null`, решает сам метод.

```csharp
public static class PromoCodeExtensions
{
    public static bool IsBlank(this string? code) => string.IsNullOrWhiteSpace(code);
}

string? promoCode = null; // в query string нет ?promo=
promoCode.IsBlank();      // true, без NRE: это PromoCodeExtensions.IsBlank(null)
promoCode.Trim();         // NRE: instance call на null
```

Два честных варианта дизайна:

1. **Метод принимает `null` специально.** Receiver объявлен как `string?`, и nullable reference types показывают это вызывающему коду.
2. **Методу нужен объект.** Первая строка — `ArgumentNullException.ThrowIfNull(order);` (.NET 6+). Имя параметра в исключение подставит сам компилятор через `CallerArgumentExpression`. Так ведёт себя и .NET: `Enumerable.Where` бросает `ArgumentNullException`, если source — `null`.

Без проверки `NullReferenceException` вылетает изнутри метода, на первом обращении к receiver, возможно уже после части работы. Такая NRE выглядит как баг в самом `OrderPricing`. `ArgumentNullException` с именем `order` сразу говорит, что `null` передал вызывающий код.

## Extension Blocks (C# 14)

Почему до C# 14 нельзя было написать `order.IsPaid` без скобок, и что меняет блок `extension`?

Классическая форма с `this` умеет только instance methods. Свойства, static members и операторы через неё не объявить. C# 14 (.NET 10, ноябрь 2025) добавил блоки `extension`.

Блок пишут внутри top-level, non-generic static class, как и методы с `this`. Receiver объявляется один раз в заголовке блока, и его имя доступно во всех instance members блока.

Что можно объявить в блоке в C# 14:

- methods, properties и user-defined operators;
- instance members — их вызывают на объекте: `order.IsPaid`;
- static members — их вызывают на самом типе: `Order.Empty(customerId)`.

Extension indexers появились только в C# 15.

```csharp
public static class OrderExtensions
{
    extension(Order order)
    {
        public bool IsPaid => order.Status == OrderStatus.Paid; // считается из receiver
    }

    extension(Order) // только static members → имя receiver не нужно
    {
        public static Order Empty(Guid customerId) => new() { CustomerId = customerId, Status = OrderStatus.Draft };
    }
}

if (order.IsPaid) throw new InvalidOperationException("Order is already paid"); // свойство, без скобок
var draft = Order.Empty(customerId); // static extension, вызов на типе
```

Правила receiver. Блок только со static members может указать один тип, без имени. Instance member требует имени receiver.

Полей в блоке нет, поэтому свойство не хранит своё состояние: getter вычисляет значение из receiver. Обычный `set` разрешён, `init`-аксессор запрещён.

Обе формы компилируются в одинаковый IL, поэтому библиотека переводит старые методы на блоки без breaking change.

Порядок поиска тот же, что выше. Extension property разрешается так же, как extension method с одним аргументом — receiver.

## Pitfalls & Trade-offs

1. **Новый метод типа молча перекрывает extension.** Компромисс: вы добавляете поведение, не трогая тип, но владелец типа может забрать это имя в следующей версии, и компилятор вас не предупредит.

2. **Нет полиморфизма.** Extension на базовом типе и extension на наследнике. Вызов через переменную базового типа уходит в версию для базы.
   ```csharp
   public static class PaymentExtensions
   {
       public static string Describe(this Payment payment) => "Payment";
       public static string Describe(this CardPayment payment) => $"Card *{payment.Last4}";
   }
   Payment p = new CardPayment { Last4 = "4242" };
   p.Describe(); // вызван Describe(this Payment): выбор по статическому типу
   ```
   Исправление: `virtual` метод в самом типе или один extension со `switch` по типу внутри.

3. **Extension method нельзя замокать.** `LogWarning` — static method `LoggerExtensions.LogWarning`. Он вызывает extension-перегрузки `Log`, и последняя из них вызывает метод интерфейса `ILogger.Log<TState>`. Mock видит только этот последний вызов.
   ```csharp
   _logger.Verify(l => l.LogWarning("Payment {PaymentId} declined", paymentId)); // ❌ LogWarning — extension, Moq его не перехватывает
   ```
   Moq отвечает ошибкой вида «Extension methods (here: …) may not be used in setup / verification expressions». Исправление: проверять `ILogger.Log` или взять `FakeLogger`. Он лежит в namespace `Microsoft.Extensions.Logging.Testing` (пакет `Microsoft.Extensions.Diagnostics.Testing`) и складывает всё залогированное в память для проверок в тесте. Компромисс: extension даёт короткий вызов, но его нельзя подменить в тесте. Бизнес-логику, которую нужно подменять, держат за интерфейсом, а не в static extension.

4. **Засорение namespace.** Extension на `object` или на `T` без ограничений в namespace, который импортируют везде, появляется в IntelliSense у каждого типа. Design guidelines предупреждают: щедрые extension methods загромождают API типов, которые для них не проектировались.
   - Два extension с одинаковой сигнатурой из разных библиотек, импортированные на одном уровне, попадают в один набор кандидатов. Лучшего метода нет — ошибка компиляции после добавления пакета, хотя ваш код не менялся.
   - Guidelines советуют называть namespace по фиче (`Routing`), а не `Extensions`.

## In Production

`OrdersApi`, endpoint `GET /customers/{id}/orders`. После рефакторинга `OrderRepository.GetOrders()` возвращает `IEnumerable<Order>`, «чтобы сервис не зависел от EF Core». Сервис фильтрует сам: `_repo.GetOrders().Where(o => o.CustomerId == customerId)`.

Как это ломается:

1. `DbSet<Order>` реализует и `IQueryable<Order>`, и `IEnumerable<Order>`.
2. Статический тип результата — `IEnumerable<Order>`. Компилятор выбирает `Where` по нему и находит `Enumerable.Where(Func<Order, bool>)`. Это delegate: обычный код, который выполнится в памяти.
3. `Queryable.Where(Expression<Func<Order, bool>>)` не выбран. Expression tree — лямбда, сохранённая как дерево объектов: query provider EF Core читает его и переводит в SQL.
4. EF Core фильтра не видит. При переборе он загружает весь `DbSet`, и delegate проверяет строки уже в памяти.
5. Исключения нет: EF не получил фильтр, значит, ему нечего отвергать.

Симптом. В тестах с 50 заказами всё быстро. В production время ответа и память растут вместе с таблицей `Orders`. В логе SQL EF Core ожидаемо будет запрос к `Orders` без условия по `CustomerId`.

```csharp
// ❌ BAD: статический тип IEnumerable<Order> → Where → Enumerable.Where, фильтр в памяти
public IEnumerable<Order> GetOrders() => _db.Orders;

// ✅ GOOD: статический тип IQueryable<Order> → Where → Queryable.Where, фильтр уходит в SQL
public IQueryable<Order> GetOrders() => _db.Orders;

// OrderService: строка одна и та же, меняется только выбранный компилятором Where
var orders = _repo.GetOrders().Where(o => o.CustomerId == customerId).ToList();
```

Исправление: держать `IQueryable<Order>` до фильтра или передать фильтр в репозиторий (`GetCustomerOrders(customerId)`). Если вычисление в памяти нужно намеренно, его включают явно через `AsEnumerable()`. Этот метод ничего не делает, кроме смены статического типа на `IEnumerable<T>`, и этого хватает, чтобы следующий `Where` стал `Enumerable.Where`.

## Questions

> [!qard]- Что такое extension method, и во что компилятор превращает вызов?
> Это static method в top-level non-generic static class с `this` у первого параметра. Вызов `order.Total()` компилируется в `OrderPricing.Total(order)`.
> Метод виден через `using` или `global using` своего namespace, а коду внутри этого namespace — без них. Самый частый пример — LINQ: операторы над `IEnumerable<T>`.
> Сам тип не меняется, доступа к private-членам у метода нет. Для своего типа лучше instance method: он видит состояние и выбирается первым.

> [!qard]- У типа есть instance method с тем же именем — что вызовется? Можно ли «переопределить» extension?
> Вызовется метод типа. Extension methods ищутся, только если у типа нет ни одного применимого метода, даже если extension подходит по параметрам лучше.
> Выбор делается при компиляции по статическому типу переменной, virtual dispatch нет. Extension на наследнике не вызовется через переменную базового типа.
> Риск: обновление библиотеки добавляет метод с тем же именем, и вызов молча уходит в него. Защита — уникальное имя или явный static call.

> [!qard]- Можно ли вызвать extension method на `null`, и как к этому относиться в своём коде?
> Можно. Это static call, `null` передаётся как аргумент без проверки. Instance call на `null` бросает `NullReferenceException`.
> Если метод рассчитан на `null`, receiver объявляют `string?` и называют метод соответственно (`IsBlank`).
> Если нет, первой строкой `ArgumentNullException.ThrowIfNull(order)`: ошибка назовёт параметр, а не всплывёт NRE глубоко внутри.

> [!qard]- Почему `IEnumerable<Order> orders = db.Orders; orders.Where(...)` тянет всю таблицу?
> Компилятор выбирает `Where` по статическому типу `IEnumerable<Order>`, это `Enumerable.Where` с `Func`. `Queryable.Where` с `Expression`, который EF Core переводит в SQL, не выбран.
> EF фильтра не видит: перебирается весь `DbSet`, delegate фильтрует в памяти, исключения нет.
> Исправление: держать `IQueryable<Order>` до фильтра. Вычисление в памяти включают явно через `AsEnumerable()`.

> [!qard]- Что добавляют блоки `extension` в C# 14?
> Блок `extension(Order order) { ... }` объявляет receiver один раз. В C# 14 в нём можно объявить methods, properties и operators, instance и static. Indexers — только с C# 15.
> Полей в блоке нет: getter вычисляет значение из receiver. Обычный `set` разрешён, `init` запрещён.
> Обе формы компилируются в один и тот же IL, поэтому библиотека переходит на блоки без breaking change.

## Related

- [[Programming/CSharp/index|C#]] — все заметки темы.
- [[LINQ]] — операторы LINQ, deferred execution, expression trees.
- [[Generics]] — generic extension methods, вывод типов и ограничения.
- [[Inheritance and Polymorphism]] — virtual dispatch, которого у extension methods нет.
- [[Interfaces vs Abstract Classes]] — default interface methods из таблицы сравнения.
- [[Nullable Reference Types]] — `string?` у receiver.
- [[Dependency Injection]] — регистрация модулей через `Add{Group}`.
- [[Unit Testing]] — почему extension method нельзя замокать.
- [[Logging]] — `ILogger`, `LoggerExtensions`, `FakeLogger`.
- [[Reflection]] — что видно в метаданных типа.

## References

- C# 14 proposal — Extension members (extension properties are resolved like extension methods): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-14.0/extensions.md
- Microsoft Learn — Extension members: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/extension-methods
- Microsoft Learn — extension keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/extension
- Microsoft Learn — What's new in C# 14: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14
- Microsoft Learn — What's new in C# 15: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-15
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- C# specification — Expressions (§12.8.10 method invocations): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/expressions
- C# specification — Classes (§15.14 extension declarations): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
- Microsoft Learn — using directive: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/using-directive
- Microsoft Learn — Errors for extension declarations: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/extension-declarations
- Microsoft Learn — Overload resolution errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/overload-resolution
- Microsoft Learn — CS1061: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs1061
- Microsoft Learn — ExtensionAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.compilerservices.extensionattribute
- Microsoft Learn — Introduction to LINQ queries: https://learn.microsoft.com/en-us/dotnet/csharp/linq/get-started/introduction-to-linq-queries
- Microsoft Learn — Queryable: https://learn.microsoft.com/en-us/dotnet/api/system.linq.queryable
- Microsoft Learn — Mixins with default interface methods: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/interface-implementation/mixins-with-default-interface-methods
- Microsoft Learn — Framework Design Guidelines, Extension methods: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/extension-methods
- Microsoft Learn — Dependency injection in ASP.NET Core: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/dependency-injection
- Microsoft Learn — OpCodes.Callvirt: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.emit.opcodes.callvirt
- Microsoft Learn — ArgumentNullException.ThrowIfNull: https://learn.microsoft.com/en-us/dotnet/api/system.argumentnullexception.throwifnull
- Microsoft Learn — LoggerExtensions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.logging.loggerextensions
- Microsoft Learn — Logging in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/overview
- dotnet/runtime — LoggerExtensions.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/Microsoft.Extensions.Logging.Abstractions/src/LoggerExtensions.cs
- Microsoft Learn — FakeLogger: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.logging.testing.fakelogger
- Microsoft Learn — DbSet<TEntity>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.dbset-1
- Microsoft Learn — Enumerable.Where: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.where
- Microsoft Learn — Queryable.Where: https://learn.microsoft.com/en-us/dotnet/api/system.linq.queryable.where
- Microsoft Learn — Enumerable.AsEnumerable: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.asenumerable
- Microsoft Learn — EF Core client vs. server evaluation: https://learn.microsoft.com/en-us/ef/core/querying/client-eval
