---
publish: true
title: Interfaces vs Abstract Classes
created: 2026-12-06
modified: 2026-12-08T14:13:58.367Z
published: 2026-12-08T14:13:58.367Z
tags:
  - csharp
  - oop
  - api-design
  - interfaces
summary: Explicit implementation и interface mapping, как CoreCLR вызывает метод интерфейса через stubs, как DIM выбирает реализацию и почему diamond — ошибка компиляции, static abstract members и generic math, что ломает версия 2 у интерфейса и у abstract class.
status: done
order: 13
prereqs:
  - "[[CSharp Type System]]"
  - "[[Inheritance and Polymorphism]]"
---

> [!summary]
> Основы (таблица interface против abstract class, правило выбора, что такое DIM, DIM вызывается только через интерфейс, требования к runtime) — в hub [[CSharp Type System|C# Type System]]. Эта заметка идёт глубже: explicit implementation и interface mapping, как runtime вызывает метод интерфейса, DIM и diamond, static abstract members, версионирование публичного контракта. Главные вопросы здесь два: какой код выполнится при вызове через интерфейс и что сломается у клиентов, когда контракт изменится.

## Explicit Implementation and Interface Mapping

`OrderExporter` реализует `ICsvExporter` и `IJsonExporter`, и оба объявляют `string Export(Order order)`. Как дать им разный код, и почему после этого `exporter.Export(order)` перестаёт компилироваться?

Interface mapping — компилятор для каждого члена интерфейса находит член класса, который его реализует. Метод подходит, только если у него те же имя, тип и список параметров. Поиск идёт сначала по самому классу, затем по его базовым классам. В каждом классе сначала ищется explicit implementation, потом non-static `public` член.

Implicit implementation — обычный `public` метод с подходящей сигнатурой; без `public` будет ошибка CS0737. Один такой метод закрывает одноимённые члены сразу всех интерфейсов: оба интерфейса вызовут его.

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

Explicit член пишется без модификаторов: разрешены только `extern` и `async`, а `virtual`, `abstract`, `override` и модификатор доступа — ошибка (для `public` и `abstract` это CS0106). Исключение появилось в C# 11: explicit реализация static abstract члена пишется со `static`.

Когда explicit implementation нужна:

- конфликт имён, как у `OrderExporter`;
- член не должен попасть в public API класса. FDG (2005) советуют explicit implementation для членов, которые вызывают только через интерфейс. Пример из BCL — `ReadOnlyCollection<T>` в [[Inheritance and Polymorphism]];
- проверка сигнатуры. Explicit член, которого нет в интерфейсе (другое имя или параметры), — ошибка CS0539. Это понадобится в In Production.

Implicit реализация без `virtual` закрыта для наследника. Метод наследника с `new` скрывает метод базы, но mapping не меняет: вызов через интерфейс по-прежнему идёт в базу. Если метод базы `virtual`, override наследника меняет и то, что выполнит интерфейс. Третий путь — re-implementation: наследник снова перечисляет интерфейс в списке баз, и компилятор строит mapping для него заново. Как это выглядит в коде — Pitfall 1.

## Interface Dispatch

Чем вызов `gateway.ChargeAsync()` через `IPaymentGateway` отличается от virtual-вызова через abstract `PaymentGatewayBase`, и дороже ли он?

В модели из [[Inheritance and Polymorphism]] у virtual метода класса есть индекс слота в vtable, одинаковый у всех наследников, потому что базовый класс у типа один. С интерфейсом так не выйдет: класс реализует сколько угодно интерфейсов в любом порядке, поэтому у метода интерфейса нет одного индекса, общего для всех типов.

В CoreCLR у каждого типа есть vtable для virtual методов экземпляра, а для методов интерфейсов — dispatch map: таблица типа, которая по token метода интерфейса находит его реализацию в этом типе. MethodTable хранит указатель на dispatch map, и по ней runtime находит адрес кода.

Сам вызов идёт через stubs — механизм называется virtual stub dispatch (VSD). Stub — небольшой кусок кода между call site и методом. Какой stub стоит на call site, меняется по мере работы программы:

1. Lookup stub — первый stub на call site. Он передаёт token метода и тип объекта в generic resolver; resolver находит реализацию, создаёт dispatch stub и переписывает (backpatch) call site на него.
2. Dispatch stub — для monomorphic call site, где приходит один тип. Он сравнивает MethodTable объекта с закэшированным типом и при совпадении прыгает по закэшированному адресу. При несовпадении он прыгает в resolve stub; если промахи частые, call site считается polymorphic.
3. Resolve stub — для polymorphic call site. Он ищет пару `<token, type>` в глобальном кэше. Resolve stub создаётся один на token, но кэш у всех общий.
4. Generic resolver — функция на C, последний путь, когда все stubs промахнулись.

Что BOTR говорит о цене — только качественно. VSD ввели, чтобы сократить working set. Для virtual-вызовов VSD оказался слишком медленным, поэтому они идут через vtable. Чисел «интерфейс против virtual» BOTR не даёт. Как JIT убирает косвенный вызов — в [[CLR and JIT]].

Struct, приведённый к интерфейсу, упаковывается (boxing). Чтобы вызвать у struct default метод интерфейса, его тоже нужно упаковать, и изменения в упакованной копии не видны в оригинале. Как generic constraint помогает обойтись без boxing — в [[Value vs Reference Types]].

## Default Interface Methods

В опубликованный пакет с `IPaymentGateway` нужно добавить `RefundAsync`. Как не сломать реализации у клиентов, и что выполнится у класса, в котором метод с таким именем уже был?

Что такое DIM, почему его вызывают только через интерфейс и какой нужен runtime — в hub. Здесь — правила, о которых спрашивают дальше. Главный сценарий DIM — versioning:

1. v1: `IPaymentGateway` с `ChargeAsync`, клиенты пишут свои реализации.
2. v2 добавляет `RefundAsync` с телом прямо в интерфейсе.
3. Старые реализации собираются без изменений. Своей реализации `RefundAsync` у них нет, поэтому самой специфичной реализацией становится тело в интерфейсе, и вызов через интерфейс выполняет его.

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

Класс всегда важнее интерфейса. Метод класса, написанный до появления DIM, тоже становится реализацией, но только если сигнатура совпала точно. Если она отличается, через интерфейс выполнится тело по умолчанию — это история из In Production.

Что DIM может. Он вызывает другие члены своего интерфейса. С C# 8 интерфейс может содержать `private` и `static` члены с телом, например `protected static` вспомогательный метод. Non-public член интерфейса реализуется только explicitly.

Все члены интерфейса по умолчанию `public` — с телом и без. Страница Learn о ключевом слове `interface` пишет, что члены с телом по умолчанию `private`, но спецификация C# 8 и Learn fundamentals говорят `public`.

Чего DIM не может — хранить состояние экземпляра. Instance fields в интерфейсе запрещены, static fields разрешены. Класс не получает DIM как свой член: вызвать его можно только через переменную типа интерфейса.

### The Diamond Problem

`ICardGateway` и `IWalletGateway` наследуют `IPaymentGateway`, и оба переопределяют его DIM `Describe()`. Интерфейс переопределяет член базового интерфейса только explicit синтаксисом; implicit реализации внутри интерфейса запрещены.

```csharp
public interface IPaymentGateway { string Describe() => "gateway"; } // остальные члены опущены
public interface ICardGateway : IPaymentGateway { string IPaymentGateway.Describe() => "card"; }
public interface IWalletGateway : IPaymentGateway { string IPaymentGateway.Describe() => "wallet"; }

// ❌ BAD: ошибка CS8705 — нет most specific реализации Describe
public sealed class HybridGateway : ICardGateway, IWalletGateway { }
// ✅ GOOD: класс решает сам
public sealed class HybridGateway : ICardGateway, IWalletGateway { public string Describe() => "card+wallet"; }
```

`ICardGateway` и `IWalletGateway` не наследуют друг от друга, поэтому ни одна из двух реализаций не более специфична, и компилятор выдаёт CS8705. C# не выбирает за вас. Исправление — реализация в самом классе: по правилу выше она побеждает обе. Состояния в интерфейсах нет, поэтому diamond здесь — только вопрос, какой метод вызвать; общих полей, как в C++, делить не нужно.

## Static Abstract Members

Как написать один `Sum<T>` для `decimal` и своего `Money` без `dynamic`, без boxing и без перегрузки на каждый тип?

Сложение — оператор `+`, а оператор в C# — static метод. Constraint `where T : IComparable<T>` давал generic коду доступ к членам экземпляра, а потребовать от типа static член интерфейс не мог.

C# 11 разрешил интерфейсу объявлять `static abstract` и `static virtual` члены любого вида, кроме полей. `static virtual` отличается тем, что у члена есть тело по умолчанию. Нужен runtime .NET 7+. Реализующий член в типе обязан быть `static`, иначе CS8928.

Generic код вызывает такой член через параметр типа: `T.AdditiveIdentity`, `a + b`. Компилятор связывает вызов при компиляции, runtime dispatch, как у virtual методов класса, здесь нет. В runtime выполняется реализация из того типа, который подставлен как type argument.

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
    var total = T.AdditiveIdentity; // static член через параметр типа, выбран при компиляции
    foreach (var item in items)
        total += item;              // operator + из T: для decimal — встроенный, для Money — наш
    return total;
}
decimal[] prices = [10m, 2.5m];
Money[] payments = [new(10m), new(2.5m)];
var a = Sum(prices);   // 12.5
var b = Sum(payments); // Money { Amount = 12.5 }
```

На этом построен generic math в `System.Numerics`. `IAdditionOperators<TSelf, TOther, TResult>` описывает сложение, `IAdditiveIdentity<TSelf, TResult>` — свойство `AdditiveIdentity`. `INumber<TSelf>` наследует их обоих и `IParsable<TSelf>`; `decimal` и `int` его реализуют.

Вне математики полезен `IParsable<TSelf>` (.NET 7+). Он требует от типа `static abstract TSelf Parse(string s, IFormatProvider? provider)` и static `TryParse`. Minimal API биндит свой тип, например `OrderId`, из route, query или header, если у типа есть static `TryParse`; если он вернул `false`, ответ — 400.

Два ограничения со своими кодами ошибок. Static abstract член вызывают только через параметр типа, обращение через сам интерфейс — CS8926. Интерфейс, у которого есть static abstract член без реализации, нельзя передать как type argument — CS8920.

## Choosing and Versioning a Contract

Вы публикуете NuGet-пакет с точкой расширения для платёжных провайдеров. Interface или abstract class, и что сломается у клиентов в версии 2?

Правило выбора — в hub. Здесь — что происходит при изменении. Backwards compatibility в правилах .NET — приложение, собранное со старой версией библиотеки, работает на новой без перекомпиляции.

| Изменение в v2 | Старая реализация компилируется? | По правилам совместимости .NET |
|---|---|---|
| `abstract` член в public abstract class | нет: каждый не-abstract наследник обязан его override | DISALLOWED, если у класса есть public или protected конструктор; ALLOWED, если доступных конструкторов нет |
| `virtual` член с телом в abstract class | да | — |
| член интерфейса без тела | нет, CS0535 | REQUIRES JUDGMENT — общее правило для нового члена интерфейса |
| член интерфейса с телом (DIM) | да, кроме `ref struct`: он обязан объявить член сам | REQUIRES JUDGMENT: не все языки поддерживают DIM, и runtime иногда не может выбрать default |

Прочерк — правила для этого случая в источниках заметки нет. Из тех же правил: static член интерфейса, не abstract и не virtual, добавлять можно; новый базовый интерфейс у интерфейса — DISALLOWED.

Строка про конструкторы требует пояснения. FDG (2008) советуют abstract классу `protected` или `internal` конструктор. Только `internal` оставляет все реализации в сборке автора, и тогда новый abstract член никого снаружи не ломает; с `protected` конструктором правило остаётся DISALLOWED.

Что говорили FDG до DIM (C# 8, 2019). Издание 2005 года: «Do favor defining classes over interfaces» — в класс можно добавить члены в следующей версии, в интерфейс нельзя без поломки кода. Издание 2008 года: не добавлять члены в опубликованный интерфейс, а создать новый интерфейс. Learn сегодня говорит то же о классах: abstract class позволяет развивать иерархию, добавляя члены с поведением по умолчанию. DIM снимает старый аргумент только частично: нужен .NET Core 3.0+, и правила .NET всё равно требуют решения в каждом случае.

В реальных библиотеках часто берут оба: интерфейс как контракт и abstract класс, который реализует его частично. EF Core: `SaveChangesInterceptor` — «Abstract base class for ISaveChangesInterceptor for use when implementing a subset of the interface methods». DI и моки работают с интерфейсом, а автор реализации наследует базу и переопределяет только нужное (пример — In Production в [[Inheritance and Polymorphism]]).

Совет заметки (не FDG): в прикладном коде, где все реализации лежат в одном репозитории, versioning не аргумент. Компилятор покажет каждое место, которое надо поправить. Выбор там решают состояние и число контрактов у типа. В библиотеке думайте о v2 до выпуска v1.

## Pitfalls & Trade-offs

1. **`new` вместо re-implementation.** `CardGateway` реализует `ChargeAsync` без `virtual`. `RetryingCardGateway` объявляет `new ChargeAsync` с ретраями. DI отдаёт объект как `IPaymentGateway`, а mapping по-прежнему указывает на `CardGateway.ChargeAsync`, и ретраев нет. Лучшее исправление — `virtual` в базе и `override` в наследнике. Если базу менять нельзя, наследник снова перечисляет интерфейс (re-implementation). Re-implementation строит mapping заново для всех членов интерфейса, и public метод промежуточного класса с той же сигнатурой может перехватить член, который база реализовала explicit. Липперт (команда компилятора C#, 2011) называет это «sharp tool that can cut you», поэтому чаще берут decorator над интерфейсом (composition в [[Inheritance and Polymorphism]]).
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
4. **DIM вместо базового класса.** DIM дают поведение по умолчанию всем реализациям интерфейса, и класс может получить такое поведение сразу от нескольких интерфейсов. Получаете совместимость опубликованного контракта. Платите тем, что у DIM нет состояния, в классе его не видно и вызвать его можно только через интерфейс, а с ростом иерархии появляются diamond-ошибки. Правило: DIM — инструмент versioning, а не замена abstract class.

## In Production

`OrdersApi` реализует `IPaymentGateway` из пакета `Payments.Abstractions`, который выпускает команда платежей. Как ломается обычное обновление пакета:

1. v2 пакета добавляет в `IPaymentGateway` DIM `RefundAsync(Guid paymentId, decimal amount, CancellationToken ct)`, который бросает `NotSupportedException`, — «чтобы не сломать реализации».
2. У `CardGateway` уже был `public Task RefundAsync(Guid paymentId, decimal amount)` — без `CancellationToken`. Списки параметров разные, поэтому метод класса не реализует член интерфейса.
3. Других реализаций нет ни в классе, ни в базовых классах, и самой специфичной реализацией остаётся тело в интерфейсе. Требование most specific implementation выполнено, компиляция проходит.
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
    Task IPaymentGateway.RefundAsync(Guid paymentId, decimal amount, CancellationToken ct) => RefundAsync(paymentId, amount, ct);
    public Task RefundAsync(Guid paymentId, decimal amount, CancellationToken ct) => Task.CompletedTask; // вызов API возврата опущен
}
```

Explicit implementation проверяет сигнатуру: если бы разработчик написал `Task IPaymentGateway.RefundAsync(Guid paymentId, decimal amount)`, сборка упала бы с CS0539. Вторая защита — тест, который вызывает шлюз через `IPaymentGateway`.

Автору пакета: DIM, который бросает исключение, переносит поломку из компиляции в runtime. Лучше отдельный интерфейс `IRefundableGateway`, как советовали FDG (2008) (разделение контракта — LSP в [[Inheritance and Polymorphism]]), или DIM с осмысленным поведением.

Симптом: после обновления пакета возвраты по картам отвечают 5xx с `NotSupportedException`, хотя сборка и CI прошли.

## Questions

> [!qard]- Чем explicit implementation отличается от implicit, и когда она нужна?
> Implicit — `public` метод с той же сигнатурой, его видно и через класс, и через интерфейс. Explicit — член с именем интерфейса впереди, без модификаторов; его вызывают только через интерфейс. Нужна при конфликте одноимённых членов двух интерфейсов, чтобы убрать член из public API класса и чтобы компилятор проверил сигнатуру (CS0539). Цена: наследник не может её override, поэтому для расширения добавляют `protected virtual` метод.

> [!qard]- Наследник объявил метод интерфейса с `new`, а через интерфейс вызывается версия базы. Почему, и как исправить?
> Interface mapping строится для класса, который перечислил интерфейс, и `new` в наследнике его не меняет: метод только скрыт для переменных типа наследника. Исправления: `virtual` в базе и `override` в наследнике; re-implementation — наследник снова перечисляет интерфейс, и mapping строится заново; или decorator над интерфейсом. Re-implementation работает, но её легко не заметить при чтении кода, поэтому decorator обычно понятнее.

> [!qard]- Дороже ли вызов через интерфейс, чем virtual-вызов, и что происходит, если интерфейс реализует struct?
> У virtual метода общий индекс слота, а у метода интерфейса его нет: класс реализует много интерфейсов в любом порядке. CoreCLR вызывает методы интерфейсов через virtual stub dispatch: на monomorphic call site stub сравнивает MethodTable с закэшированным типом и прыгает по адресу, на polymorphic — ищет в глобальном кэше. BOTR не даёт чисел «интерфейс против virtual», поэтому без замеров на своём коде о цене не спорят. Struct, приведённый к интерфейсу, упаковывается, и изменения копии не видны оригиналу.

> [!qard]- Как DIM выбирает реализацию, и как C# решает diamond problem?
> Работает most specific implementation: реализация в самом классе, затем в самом производном базовом классе, затем DIM из более производного интерфейса. Метод класса побеждает DIM, даже если написан раньше, но только при точном совпадении сигнатуры. Если два несвязанных интерфейса переопределяют один DIM, C# не выбирает: ошибка CS8705, и класс обязан реализовать член сам. Состояния в интерфейсах нет, поэтому diamond — только вопрос выбора метода.

> [!qard]- Что такое static abstract members, и зачем они generic math?
> С C# 11 (.NET 7+) интерфейс может потребовать от типа static член: оператор, `Parse`, свойство вроде `AdditiveIdentity`. Generic код вызывает его через параметр типа, `T.AdditiveIdentity` или `a + b`, и компилятор связывает вызов при компиляции. Так один `Sum<T>` работает для `int`, `decimal` и своего `Money` без boxing и `dynamic`. Ограничения: через сам интерфейс такой член не вызвать (CS8926), а интерфейс с нереализованным static abstract членом нельзя передать как type argument (CS8920).

> [!qard]- Вы автор библиотеки: interface или abstract class для точки расширения, и как каждый из них переживает версию 2?
> Interface — контракт для DI, моков и struct, но новый член без тела ломает сборку реализаций (CS0535), а DIM в правилах .NET — REQUIRES JUDGMENT. Abstract class позволяет добавить `virtual` член с телом; новый `abstract` член — DISALLOWED, если есть public или protected конструктор. Частый компромисс — интерфейс плюс abstract база с частичной реализацией, как `SaveChangesInterceptor` в EF Core. FDG до DIM советовали классы и новый интерфейс вместо изменения старого; в прикладном коде, где все реализации в одном репозитории, versioning почти не важен.

## Related

- [[CSharp Type System|C# Type System]] — hub: таблица interface против abstract class, правило выбора, основы DIM.
- [[Inheritance and Polymorphism]] — vtable, `new` и `override`, LSP, composition.
- [[Value vs Reference Types]] — boxing struct через интерфейс и generic constraint.
- [[CLR and JIT]] — devirtualization и Dynamic PGO.
- [[Generics]] — generic math вглубь, variance интерфейсов.
- [[Extension Methods]] — extension method против DIM.
- [[Parameters]] — значения по умолчанию в интерфейсе и в реализации.
- [[SOLID Principles]], [[Dependency Injection]], [[Test Doubles]].

## References

- C# standard v7 — Interfaces (interface mapping, re-implementation): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/interfaces.md
- C# standard draft-v8 — Interfaces (most specific implementation): https://github.com/dotnet/csharpstandard/blob/draft-v8/standard/interfaces.md
- C# 8 proposal — Default interface methods: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-8.0/default-interface-methods.md
- C# 11 proposal — Static abstract members in interfaces: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-11.0/static-abstracts-in-interfaces.md
- Microsoft Learn — interface keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/interface
- Microsoft Learn — Interfaces (fundamentals): https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/types/interfaces
- Microsoft Learn — Explicit Interface Implementation: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/interfaces/explicit-interface-implementation
- Microsoft Learn — Update interfaces with default interface methods: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/interface-implementation/default-interface-methods-versions
- Microsoft Learn — Interface implementation errors (CS0106, CS0535, CS0539, CS0737, CS8705): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/interface-implementation-errors
- Microsoft Learn — Static abstract interface errors (CS8920, CS8926, CS8928): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/static-abstract-interfaces
- Microsoft Learn — Feature version errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/feature-version-errors
- Microsoft Learn — Structure types: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct
- Microsoft Learn — Inheritance: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/object-oriented/inheritance
- CoreCLR Book of the Runtime — Virtual Stub Dispatch: https://github.com/dotnet/runtime/blob/main/docs/design/coreclr/botr/virtual-stub-dispatch.md
- Microsoft Learn (archive) — Eric Lippert, So many interfaces, part two (2011): https://learn.microsoft.com/en-us/archive/blogs/ericlippert/so-many-interfaces-part-two
- Microsoft Learn — IAdditionOperators\<TSelf,TOther,TResult>: https://learn.microsoft.com/en-us/dotnet/api/system.numerics.iadditionoperators-3
- Microsoft Learn — IAdditiveIdentity\<TSelf,TResult>: https://learn.microsoft.com/en-us/dotnet/api/system.numerics.iadditiveidentity-2
- Microsoft Learn — INumber<TSelf>: https://learn.microsoft.com/en-us/dotnet/api/system.numerics.inumber-1
- Microsoft Learn — IParsable<TSelf>: https://learn.microsoft.com/en-us/dotnet/api/system.iparsable-1
- Microsoft Learn — Minimal API parameter binding: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/parameter-binding
- Microsoft Learn — Library change rules: https://learn.microsoft.com/en-us/dotnet/core/compatibility/library-change-rules
- Framework Design Guidelines (2005, archived) — Explicit Interface Member Implementation: https://learn.microsoft.com/en-us/previous-versions/dotnet/netframework-4.0/ms229034(v=vs.100)
- Framework Design Guidelines (2005, archived) — Choosing Between Classes and Interfaces: https://learn.microsoft.com/en-us/previous-versions/dotnet/netframework-4.0/ms229013(v=vs.100)
- Framework Design Guidelines (2008) — Interface Design: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/interface
- Framework Design Guidelines (2008) — Abstractions: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/abstractions-abstract-types-and-interfaces
- Framework Design Guidelines (2008) — Abstract Class Design: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/abstract-class
- Microsoft Learn — SaveChangesInterceptor: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.diagnostics.savechangesinterceptor
