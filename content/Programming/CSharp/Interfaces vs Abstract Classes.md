---
publish: true
title: Interfaces vs Abstract Classes
created: 2026-12-06
modified: 2026-12-13T14:49:53.828Z
published: 2026-12-13T14:49:53.828Z
tags:
  - csharp
  - oop
  - api-design
  - interfaces
summary: "Interface против abstract class: чем они отличаются и как выбрать, explicit implementation, default interface methods и diamond, цена вызова через интерфейс, static abstract members, что ломает версия 2 контракта."
status: done
order: 11
prereqs:
  - "[[Classes and Structs]]"
  - "[[Inheritance and Polymorphism]]"
---

> [!summary]
> Interface — контракт без состояния: у типа их сколько угодно, его реализует и struct. Abstract class — общий код и состояние для родственных типов, базовый класс только один. Default interface methods (C# 8) дали интерфейсу тела методов, но не состояние. Главные вопросы: какой код выполнится при вызове через интерфейс и что сломается у клиентов, когда контракт изменится.

## Interface vs Abstract Class

Когда вы выберете интерфейс, а когда abstract class?

| | `interface` | `abstract class` |
|---|---|---|
| Поля и конструкторы экземпляра | нет | да |
| Сколько у одного типа | сколько угодно | один базовый класс |
| Может ли struct использовать | да | нет |
| Доступ членов по умолчанию | `public`, с телом и без | `private` |
| Новый член в новой версии | ломает реализации, если у члена нет тела | `virtual` член с телом обычно не ломает |

Правило выбора:

- interface — контракт, который реализуют несвязанные типы, или одна из нескольких возможностей типа: `IPaymentGateway`, `IComparable<T>`. Через интерфейсы работают DI и подмена в тестах;
- abstract class — общее состояние, конструкторы и non-public код для семейства родственных типов. Пример — template method: база фиксирует шаги алгоритма, наследник реализует один шаг.

В библиотеках часто берут оба: интерфейс как контракт и abstract класс, который реализует его частично. EF Core: `SaveChangesInterceptor` — «Abstract base class for ISaveChangesInterceptor for use when implementing a subset of the interface methods»; пример целиком — In Production в [[Inheritance and Polymorphism]].

## Explicit Implementation and Interface Mapping

`OrderExporter` реализует `ICsvExporter` и `IJsonExporter`, и оба объявляют `string Export(Order order)`. Как дать им разный код, и почему после этого `exporter.Export(order)` перестаёт компилироваться?

Interface mapping — компилятор для каждого члена интерфейса находит член класса, который его реализует. Метод подходит, только если у него те же имя, тип и список параметров.

Implicit implementation — обычный `public` метод с подходящей сигнатурой. Один такой метод закрывает одноимённые члены сразу всех интерфейсов: оба интерфейса вызовут его.

Explicit implementation — член, перед именем которого стоит имя интерфейса. Его можно вызвать только через переменную типа интерфейса, вызов через переменную класса — ошибка компиляции.

```csharp
public interface ICsvExporter { string Export(Order order); }
public interface IJsonExporter { string Export(Order order); }
public sealed class OrderExporter : ICsvExporter, IJsonExporter
{
    string ICsvExporter.Export(Order order) => $"{order.Id};{order.Total}";
    string IJsonExporter.Export(Order order) => JsonSerializer.Serialize(order);
}
var exporter = new OrderExporter();
exporter.Export(order);                  // ❌ не компилируется: explicit член виден только через интерфейс
((ICsvExporter)exporter).Export(order);  // ✅ CSV
((IJsonExporter)exporter).Export(order); // ✅ JSON
```

Когда explicit implementation нужна:

- конфликт имён, как у `OrderExporter`;
- член не должен попасть в public API класса — так советуют FDG (2005). Пример из BCL — `ReadOnlyCollection<T>` в [[Inheritance and Polymorphism]];
- проверка сигнатуры. Explicit член, которого нет в интерфейсе (другое имя или параметры), — ошибка CS0539. Это понадобится в In Production.

Метод наследника с `new` скрывает метод базы, но mapping не меняет: вызов через интерфейс по-прежнему идёт в базу. Если метод базы `virtual`, override наследника меняет и то, что выполнит интерфейс. Третий путь — re-implementation: наследник снова перечисляет интерфейс в списке баз, и компилятор строит mapping заново. Как это выглядит в коде — Pitfall 1.

## Default Interface Methods

В опубликованный пакет с `IPaymentGateway` нужно добавить `RefundAsync`. Как не сломать реализации у клиентов, и что выполнится у класса, в котором метод с таким именем уже был?

Default interface method (DIM, C# 8) — член интерфейса с телом. Он нужен, чтобы добавить член в уже опубликованный интерфейс и не сломать тех, кто его реализует. v2 пакета кладёт `RefundAsync` с телом прямо в интерфейс. Старые реализации собираются без изменений, и вызов через интерфейс выполняет это тело.

DIM требует поддержки в runtime: .NET Core 3.0+ / .NET 5+. Если target runtime её не даёт, компилятор выдаёт CS8701 — это ошибка runtime, а не версии языка. На .NET Framework по умолчанию C# 7.3, а DIM — фича C# 8, поэтому там сначала упрётесь в версию языка.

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

Какая реализация побеждает — правило most specific implementation, по порядку:

1. реализация в самом типе (implicit или explicit);
2. иначе реализация в самом производном базовом классе;
3. иначе DIM из более производного интерфейса;
4. если два интерфейса не наследуют друг от друга и оба дают реализацию — ошибка компиляции.

```csharp
// Payments.Abstractions v2
public interface IPaymentGateway
{
    Task ChargeAsync(Money amount);
    Task RefundAsync(Guid paymentId, decimal amount, CancellationToken ct) =>
        throw new NotSupportedException("Refunds are not supported by this gateway");
}
// код клиента: RefundAsync был в классе ещё до v2
public sealed class CardGateway : IPaymentGateway
{
    public Task ChargeAsync(Money amount) => Task.CompletedTask;                // вызов платёжного API опущен
    public Task RefundAsync(Guid paymentId, decimal amount, CancellationToken ct) => Task.CompletedTask;
}
IPaymentGateway gateway = new CardGateway();
await gateway.RefundAsync(paymentId, 10m, ct); // CardGateway.RefundAsync: реализация класса важнее DIM
```

Класс всегда важнее интерфейса. Метод класса, написанный до появления DIM, тоже становится реализацией, но только если метод `public` и сигнатура совпала точно. Если она отличается, через интерфейс выполнится тело по умолчанию — это история из In Production.

Чего DIM не может — хранить состояние экземпляра: instance fields в интерфейсе запрещены, static fields разрешены.

### The Diamond Problem

`ICardGateway` и `IWalletGateway` наследуют `IPaymentGateway`, и оба переопределяют его DIM `Describe()`. Что вызовет класс, который реализует оба?

Интерфейс переопределяет член базового интерфейса только explicit синтаксисом.

```csharp
public interface IPaymentGateway { string Describe() => "gateway"; } // остальные члены опущены
public interface ICardGateway : IPaymentGateway { string IPaymentGateway.Describe() => "card"; }
public interface IWalletGateway : IPaymentGateway { string IPaymentGateway.Describe() => "wallet"; }

// ❌ BAD: ошибка CS8705 — нет most specific реализации Describe
public sealed class HybridGateway : ICardGateway, IWalletGateway { }
// ✅ GOOD: класс решает сам
public sealed class HybridGateway : ICardGateway, IWalletGateway { public string Describe() => "card+wallet"; }
```

`ICardGateway` и `IWalletGateway` не наследуют друг от друга, поэтому ни одна из двух реализаций не более специфична, и компилятор выдаёт CS8705. C# не выбирает за вас. Исправление — реализация в самом классе. Состояния в интерфейсах нет, поэтому diamond здесь — только вопрос, какой метод вызвать; общих полей, как в C++, делить не нужно.

## Interface Dispatch

Чем вызов `gateway.ChargeAsync()` через `IPaymentGateway` отличается от virtual-вызова через abstract `PaymentGatewayBase`, и дороже ли он?

В модели из [[Inheritance and Polymorphism]] у virtual метода класса есть индекс слота в vtable, одинаковый у всех наследников, потому что базовый класс у типа один. С интерфейсом так не выйдет: класс реализует сколько угодно интерфейсов в любом порядке, поэтому у метода интерфейса нет одного индекса, общего для всех типов.

Поэтому CoreCLR вызывает методы интерфейсов через stubs — механизм называется virtual stub dispatch (VSD); virtual методы класса идут через vtable. Stub — небольшой кусок кода между call site и методом. Если на call site приходит один тип (monomorphic), stub сравнивает тип объекта с закэшированным и прыгает по закэшированному адресу. Если типов много (polymorphic), stub ищет пару «метод, тип» в общем кэше.

VSD ввели ради памяти, а не скорости: stubs создаются только для реально вызванных пар «интерфейс, тип», вместо больших таблиц на каждый тип. Насколько вызов через интерфейс дороже virtual, показывает только замер на своём коде. Как JIT убирает косвенный вызов — в [[CLR and JIT]].

Struct, приведённый к интерфейсу, упаковывается (boxing): вызов через интерфейс меняет копию в куче, а не исходную переменную. Как generic constraint помогает обойтись без boxing — в [[Value vs Reference Types]].

## Static Abstract Members

Как написать один `Sum<T>` для `decimal` и своего `Money` без `dynamic`, без boxing и без перегрузки на каждый тип?

Оператор `+` — static метод, а constraint раньше давал generic коду только члены экземпляра. C# 11 разрешил интерфейсу объявлять `static abstract` и `static virtual` (с телом по умолчанию) члены любого вида, кроме полей; нужен .NET 7+.

Generic код вызывает такой член через параметр типа: `T.AdditiveIdentity`, `a + b`. Реализацию выбирает type argument `T`, а не объект: при выполнении работает член того типа, который подставлен как `T`. Runtime dispatch по объекту, как у virtual методов, здесь нет.

```csharp
using System.Numerics;
public readonly record struct Money(decimal Amount)
    : IAdditionOperators<Money, Money, Money>, IAdditiveIdentity<Money, Money>
{
    public static Money operator +(Money left, Money right) => new(left.Amount + right.Amount);
    public static Money AdditiveIdentity => new(0m);
}
static T Sum<T>(IEnumerable<T> items) where T : IAdditionOperators<T, T, T>, IAdditiveIdentity<T, T>
{
    var total = T.AdditiveIdentity; // static член того типа, который подставлен как T
    foreach (var item in items)
        total += item;              // operator + из T: для decimal — встроенный, для Money — наш
    return total;
}
decimal[] prices = [10m, 2.5m];
Money[] payments = [new(10m), new(2.5m)];
var a = Sum(prices);   // 12.5
var b = Sum(payments); // Money { Amount = 12.5 }
```

На этом построен generic math в `System.Numerics`, например `INumber<T>`. Иерархия этих интерфейсов и `IParsable<T>` — в [[Generic Math]].

## Versioning a Contract

Вы публикуете NuGet-пакет с точкой расширения для платёжных провайдеров. Interface или abstract class, и что сломается у клиентов в версии 2?

Backwards compatibility в правилах .NET — приложение, собранное со старой версией библиотеки, работает на новой без перекомпиляции.

| Изменение в v2 | Старая реализация компилируется? | По правилам совместимости .NET |
|---|---|---|
| `abstract` член в public abstract class | нет: каждый не-abstract наследник обязан его override | DISALLOWED, если у типа есть доступные (public или protected) конструкторы и он не sealed; ALLOWED, если доступных конструкторов нет или тип sealed |
| `virtual` член с телом в abstract class | да | — |
| новый член интерфейса | без тела — нет, его обязана добавить каждая реализация; с телом (DIM) — да, кроме `ref struct` (C# 13+): он обязан реализовать член сам | REQUIRES JUDGMENT — одно правило для любого нового члена: минимальная версия .NET Core 3.0, не все языки поддерживают DIM, runtime иногда не может выбрать default |

Прочерк — правила для этого случая в источнике нет.

Если все конструкторы abstract класса `internal`, доступных (public или protected) конструкторов у него нет. Тогда все наследники лежат в сборке автора, и новый abstract член никого снаружи не ломает.

До DIM FDG советовали классы вместо интерфейсов и новый интерфейс вместо изменения опубликованного; DIM снимает этот аргумент лишь частично: нужен .NET Core 3.0+, и правило остаётся REQUIRES JUDGMENT.

Совет заметки (не FDG): в прикладном коде, где все реализации лежат в одном репозитории, versioning не аргумент. Компилятор покажет каждое место, которое надо поправить. Выбор там решают состояние и число контрактов у типа. В библиотеке думайте о v2 до выпуска v1; шире — в [[API Versioning]].

## Pitfalls & Trade-offs

1. **`new` вместо re-implementation.** `CardGateway` реализует `ChargeAsync` без `virtual`. `RetryingCardGateway` объявляет `new ChargeAsync` с ретраями. DI отдаёт объект как `IPaymentGateway`, а mapping по-прежнему указывает на `CardGateway.ChargeAsync`, и ретраев нет. Лучшее исправление — `virtual` в базе и `override` в наследнике. Если базу менять нельзя, наследник снова перечисляет интерфейс. Re-implementation легко не заметить при чтении, поэтому чаще берут decorator над интерфейсом ([[Composition over Inheritance]]).
   ```csharp
   public class CardGateway : IPaymentGateway { public Task ChargeAsync(Money amount) => Task.CompletedTask; }
   // ❌ BAD: new скрывает метод, но mapping остаётся у CardGateway
   public class RetryingCardGateway : CardGateway
   {
       public new async Task ChargeAsync(Money amount) { /* до 3 попыток */ await base.ChargeAsync(amount); }
   }
   IPaymentGateway gateway = new RetryingCardGateway();
   await gateway.ChargeAsync(amount); // CardGateway.ChargeAsync: ретраев нет
   // ✅ GOOD (база чужая): public class RetryingCardGateway : CardGateway, IPaymentGateway — mapping строится заново
   ```
2. **Explicit implementation закрывает дорогу наследникам.** Explicit член нельзя override. Если наследник объявит его заново, вызвать реализацию базы он не сможет. FDG (2005): если поведение должно расширяться, дайте `protected virtual` член с тем же именем или с суффиксом `Core`. Цена — ещё один член в API класса.
   ```csharp
   string ICsvExporter.Export(Order order) => ExportCore(order);                    // в OrderExporter, объявленном без sealed
   protected virtual string ExportCore(Order order) => $"{order.Id};{order.Total}"; // наследник переопределяет его
   ```
3. **Интерфейс на каждый класс и «толстый» интерфейс.** `IOrderService` с одной реализацией и 25 методами. Получаете шов для DI и моков. Платите лишним переходом при навигации по коду, а каждый fake в тестах реализует 25 методов, из них 23 через `NotImplementedException`. Правило: интерфейс делают под потребителя и маленьким (Interface Segregation, [[SOLID Principles]]). FDG (2008) не советуют выпускать абстракцию, пока её не проверили несколько реализаций и потребителей.
4. **DIM вместо базового класса.** DIM дают поведение по умолчанию всем реализациям интерфейса, и класс может получить такое поведение сразу от нескольких интерфейсов. Получаете совместимость опубликованного контракта. Платите тем, что DIM не хранит данные, через переменную типа класса его не вызвать, а с ростом иерархии появляются diamond-ошибки. Правило: DIM — инструмент versioning, а не замена abstract class.

## In Production

`OrdersApi` реализует `IPaymentGateway` из пакета `Payments.Abstractions`, который выпускает команда платежей. Как ломается обычное обновление пакета:

1. v2 пакета добавляет в `IPaymentGateway` DIM `RefundAsync(Guid paymentId, decimal amount, CancellationToken ct)`, который бросает `NotSupportedException`, — «чтобы не сломать реализации».
2. У `CardGateway` уже был `public Task RefundAsync(Guid paymentId, decimal amount)` — без `CancellationToken`. Списки параметров разные, поэтому метод класса не реализует член интерфейса.
3. Других реализаций нет ни в классе, ни в базовых классах, и самой специфичной реализацией остаётся тело в интерфейсе. Компиляция проходит.
4. `RefundService` вызывает `RefundAsync` через `IPaymentGateway` и попадает в тело по умолчанию. Старый метод остаётся обычным public методом `CardGateway`: через интерфейс его не вызвать. Dependabot PR зелёный, потому что юнит-тесты вызывали `CardGateway` напрямую.

```csharp
// ❌ BAD: метод написан до v2 и не совпал с членом интерфейса
public sealed class CardGateway : IPaymentGateway
{
    public Task ChargeAsync(Money amount) => Task.CompletedTask;
    public Task RefundAsync(Guid paymentId, decimal amount) => Task.CompletedTask; // вызов API возврата опущен
}
// RefundService: await gateway.RefundAsync(paymentId, amount, ct); → тело из интерфейса → NotSupportedException

// ✅ GOOD (реализатор): explicit член связывает класс с членом интерфейса
public sealed class CardGateway : IPaymentGateway
{
    public Task ChargeAsync(Money amount) => Task.CompletedTask;
    // explicit: если сигнатура в v3 снова изменится — CS0539 вместо тихого перехода в DIM
    Task IPaymentGateway.RefundAsync(Guid paymentId, decimal amount, CancellationToken ct) => RefundAsync(paymentId, amount, ct);
    public Task RefundAsync(Guid paymentId, decimal amount, CancellationToken ct) => Task.CompletedTask; // вызов API возврата опущен
}
```

Explicit implementation проверяет сигнатуру: если бы разработчик написал `Task IPaymentGateway.RefundAsync(Guid paymentId, decimal amount)`, сборка упала бы с CS0539. Вторая защита — тест, который вызывает шлюз через `IPaymentGateway`.

Автору пакета: DIM, который бросает исключение, переносит поломку из компиляции в runtime. Лучше отдельный интерфейс `IRefundableGateway`, как советовали FDG (2008) (разделение контракта — LSP в [[Inheritance and Polymorphism]]), или DIM с осмысленным поведением.

Симптом: после обновления пакета возвраты по картам отвечают 5xx с `NotSupportedException`, хотя сборка и CI прошли.

## Questions

> [!qard]- Когда interface, а когда abstract class, и что дали default interface methods?
> Interface — контракт для несвязанных типов: их у класса сколько угодно, и его реализует struct. Abstract class — общее состояние, конструкторы и non-public код для родственных типов, базовый класс только один. Для DI и тестов берут интерфейс.
> DIM (C# 8, .NET Core 3.0+) добавляют член с телом в опубликованный интерфейс и не ломают реализации. Класс не наследует DIM: вызвать его можно только через переменную типа интерфейса.

> [!qard]- Чем explicit implementation отличается от implicit, и когда она нужна?
> Implicit — `public` метод с той же сигнатурой, его видно и через класс, и через интерфейс.
> Explicit — член с именем интерфейса впереди; его вызывают только через интерфейс.
> Нужна при конфликте одноимённых членов двух интерфейсов, чтобы убрать член из public API класса и чтобы компилятор проверил сигнатуру (CS0539).

> [!qard]- Дороже ли вызов через интерфейс, чем virtual-вызов, и что происходит, если интерфейс реализует struct?
> У virtual метода общий для всех наследников индекс слота в vtable, у метода интерфейса его нет: класс реализует много интерфейсов в любом порядке.
> CoreCLR вызывает методы интерфейсов через stubs (VSD): на monomorphic call site stub сверяет тип объекта с закэшированным, на polymorphic — ищет в общем кэше. О цене спорят только с замером на своём коде.
> Struct, приведённый к интерфейсу, упаковывается, и изменения копии не видны оригиналу.

> [!qard]- Как DIM выбирает реализацию, и как C# решает diamond problem?
> Работает most specific implementation: реализация в самом классе, затем в самом производном базовом классе, затем DIM из более производного интерфейса.
> Метод класса побеждает DIM, даже если написан раньше, но только при точном совпадении сигнатуры.
> Если два несвязанных интерфейса переопределяют один DIM, C# не выбирает: ошибка CS8705, и класс обязан реализовать член сам. Состояния в интерфейсах нет, поэтому diamond — только вопрос выбора метода.

> [!qard]- Что такое static abstract members, и зачем они generic math?
> С C# 11 (.NET 7+) интерфейс может потребовать от типа static член: оператор или свойство вроде `AdditiveIdentity`.
> Generic код вызывает его через параметр типа, `T.AdditiveIdentity` или `a + b`. Реализацию выбирает type argument, а не объект: работает член типа, подставленного как `T`, без dispatch по объекту.
> Так один `Sum<T>` работает для `int`, `decimal` и своего `Money` без boxing и `dynamic`; на этом построен `INumber<T>`.

> [!qard]- Вы автор библиотеки: как interface и abstract class переживают версию 2?
> Новый член интерфейса без тела ломает каждую реализацию. С телом (DIM) реализации собираются, но правила .NET относят любой новый член интерфейса к REQUIRES JUDGMENT: нужен .NET Core 3.0+, не все языки знают DIM.
> В abstract class `virtual` член с телом добавить можно; новый `abstract` член — DISALLOWED, если у типа есть public или protected конструктор и он не sealed.
> Частый компромисс — интерфейс плюс abstract база с частичной реализацией, как `SaveChangesInterceptor` в EF Core. В прикладном коде, где все реализации в одном репозитории, versioning почти не важен.

## Related

- [[Programming/CSharp/index|C#]] — обзор темы.
- [[Inheritance and Polymorphism]] — vtable, `new` и `override`, LSP, `SaveChangesInterceptor` в In Production.
- [[Classes and Structs]] — конструкторы abstract class, `sealed`.
- [[Value vs Reference Types]] — boxing struct через интерфейс и constrained call.
- [[CLR and JIT]] — devirtualization и Dynamic PGO.
- [[Generics]] — constraints; [[Generic Math]] — static abstract members вглубь, `INumber<T>`, `IParsable<T>`.
- [[Extension Methods]] — extension method против DIM.
- [[Parameters]] — значения по умолчанию в интерфейсе и в реализации.
- [[Composition over Inheritance]], [[SOLID Principles]], [[Dependency Injection]], [[Test Doubles]], [[API Versioning]].

## References

- C# standard v7 — Interfaces (interface mapping, re-implementation): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/interfaces.md
- C# standard draft-v8 — Interfaces (most specific implementation): https://github.com/dotnet/csharpstandard/blob/draft-v8/standard/interfaces.md
- Microsoft Learn — C# language specification, Interfaces: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/interfaces
- C# 8 proposal — Default interface methods: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-8.0/default-interface-methods.md
- C# 11 proposal — Static abstract members in interfaces: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-11.0/static-abstracts-in-interfaces.md
- Microsoft Learn — interface keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/interface
- Microsoft Learn — abstract keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/abstract
- Microsoft Learn — Access modifiers: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/access-modifiers
- Microsoft Learn — Interfaces (fundamentals): https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/types/interfaces
- Microsoft Learn — Explicit Interface Implementation: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/interfaces/explicit-interface-implementation
- Microsoft Learn — Update interfaces with default interface methods: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/interface-implementation/default-interface-methods-versions
- Microsoft Learn — Static virtual interface members: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/interface-implementation/static-virtual-interface-members
- Microsoft Learn — Interface implementation errors (CS0539, CS8705): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/interface-implementation-errors
- Microsoft Learn — Feature version errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/feature-version-errors
- Microsoft Learn — Structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct
- Microsoft Learn — ref structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/ref-struct
- Microsoft Learn — What's new in C# 13: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13
- Microsoft Learn — Inheritance: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/object-oriented/inheritance
- CoreCLR Book of the Runtime — Virtual Stub Dispatch: https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/virtual-stub-dispatch.md
- Microsoft Learn — IAdditionOperators\<TSelf,TOther,TResult>: https://learn.microsoft.com/en-us/dotnet/api/system.numerics.iadditionoperators-3
- Microsoft Learn — IAdditiveIdentity\<TSelf,TResult>: https://learn.microsoft.com/en-us/dotnet/api/system.numerics.iadditiveidentity-2
- Microsoft Learn — Library change rules: https://learn.microsoft.com/en-us/dotnet/core/compatibility/library-change-rules
- Framework Design Guidelines (2005, archived) — Explicit Interface Member Implementation: https://learn.microsoft.com/en-us/previous-versions/dotnet/netframework-4.0/ms229034(v=vs.100)
- Framework Design Guidelines (2005, archived) — Choosing Between Classes and Interfaces: https://learn.microsoft.com/en-us/previous-versions/dotnet/netframework-4.0/ms229013(v=vs.100)
- Framework Design Guidelines (2008) — Interface Design: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/interface
- Framework Design Guidelines (2008) — Abstractions: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/abstractions-abstract-types-and-interfaces
- Framework Design Guidelines (2008) — Abstract Class Design: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/abstract-class
- Microsoft Learn — SaveChangesInterceptor: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.diagnostics.savechangesinterceptor
