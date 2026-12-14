---
publish: true
title: Inheritance and Polymorphism
created: 2026-12-06
modified: 2026-12-14T16:30:47.506Z
published: 2026-12-14T16:30:47.506Z
tags:
  - csharp
  - oop
  - polymorphism
  - api-design
summary: "`virtual`, `override` и `new`, как runtime находит override через vtable, порядок создания объекта и virtual-вызов в конструкторе, правила override и `sealed`, fragile base class, Liskov Substitution и composition вместо наследования."
status: done
order: 10
prereqs:
  - "[[Classes and Structs]]"
---

> [!summary]
> `virtual` и `override` выбирают метод по реальному объекту, `new` — по типу переменной. Порядок конструкторов делает virtual вызов из конструктора базы опасным, а наследование привязывает к внутренностям базы.
> Главные вопросы здесь два: что реально выполнится и почему изменение базы ломает чужой код.

## Virtual, Override and New

`PaymentProvider p = new CardPaymentProvider();` Какой метод вызовет `p.Fee()`, если в наследнике он помечен `override`, а какой, если `new`?

Полиморфизм — один и тот же вызов `p.Fee()` выполняет разный код в зависимости от объекта. Его включают модификаторы:

- `virtual` в базе разрешает наследнику заменить метод;
- `override` в наследнике заменяет его. Метод выбирается по runtime type, то есть по реальному типу объекта, а не по типу переменной. Это называют virtual dispatch. override может вызвать реализацию базы через `base.Fee(amount)`;
- `abstract` — виртуальный метод без тела. Каждый не-abstract наследник обязан его переопределить.

`new` — method hiding: наследник объявляет новый метод с тем же именем, не связанный с методом базы. Какой из двух вызвать, компилятор решает по типу переменной.

Без `new` и без `override` компилятор выдаёт warning, а не ошибку: CS0114, если член базы `virtual`, `abstract` или `override`, иначе CS0108. Метод наследника при этом всё равно скрывает базовый. Исключение — `abstract` член: не-abstract наследник, который его не реализовал, не скомпилируется (CS0534).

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

## Virtual Dispatch

Переменная имеет тип `PaymentProvider`. Как runtime узнаёт, что надо вызвать `CardPaymentProvider.Fee`?

Static type — тип переменной, его видит компилятор. Runtime type — реальный тип объекта, его знает только runtime. В C# методы по умолчанию не virtual, и обычный вызов компилятор связывает с методом статического типа.

В CoreCLR в начале каждого объекта лежит указатель на MethodTable — структуру runtime с описанием типа. В MethodTable есть vtable: таблица со слотом на каждый virtual метод экземпляра. Метод знает индекс своего слота, поэтому вызов берёт адрес кода по индексу, без поиска по имени.

```csharp
PaymentProvider p = new CardPaymentProvider();
p.Fee(100m); // 1. указатель в начале объекта → MethodTable типа CardPaymentProvider
             // 2. из её vtable берём слот Fee по индексу
             // 3. в слоте код CardPaymentProvider.Fee, его и вызываем
```

Это упрощённая модель: override подменяет реализацию в слоте `Fee`, а метод с `new` без `virtual` в vtable не участвует.

`base.Fee(amount)` работает иначе. Компилятор ищет реализацию относительно базового класса, а не runtime type `this`, и пишет в IL `call`, а не `callvirt`. `call` не читает vtable объекта: метод определяет класс, указанный в инструкции. Будь вызов виртуальным, он вернулся бы в тот же override и ушёл в бесконечную рекурсию.

```csharp
// в CardPaymentProvider: base.Fee — прямой вызов PaymentProvider.Fee, слот не читается
public override decimal Fee(decimal amount) => base.Fee(amount) + 0.30m;
```

Цена virtual-вызова — косвенный переход через слот: пока JIT не знает точный тип, он не заинлайнит такой вызов. Как JIT это обходит — в [[CLR and JIT]].

## Object Construction Order

В каком порядке выполняются инициализаторы полей и конструкторы при `new CardPaymentProvider(key)`, и какую версию вызовет virtual метод из конструктора базы?

Если наследник не вызвал `base(...)` явно, компилятор подставляет `base()`. Порядок такой:

1. инициализаторы полей наследника, в порядке объявления;
2. конструктор базы: сначала её инициализаторы полей, потом тело;
3. тело конструктора наследника.

`new CardPaymentProvider(key)` компилируется в IL `newobj`. Эта инструкция сначала создаёт объект класса, которому принадлежит конструктор, обнуляет все поля и только потом вызывает конструктор. Значит, до первой строки любого конструктора объект уже имеет свой финальный тип `CardPaymentProvider`. Конструктор базы работает на этом же объекте, поэтому virtual-вызов из него выполняет override наследника.

Поэтому override, вызванный из конструктора базы, видит поля наследника с инициализаторами уже заполненными, а поля, которые присваивает тело конструктора наследника, ещё `null`/`0` (пример есть в спецификации, §15.11.4). Как это роняет прод — Pitfall 1.

В C++ иначе: virtual-вызов из конструктора базы идёт в версию класса этого конструктора.

Анализатор CA2214 ловит такой вызов в конструкторе unsealed типа, но по умолчанию выключен в .NET 10 и .NET 11. Документация велит не подавлять его, а переделать конструктор.

## Override Rules

Что должно совпасть у `override` с методом базы, и может ли override вернуть более конкретный тип?

Переопределить можно только член с модификатором `virtual`, `abstract` или `override`; для обычного метода — ошибка CS0506. Что ещё обязано выполняться:

- та же сигнатура;
- тот же уровень доступа: `protected virtual` переопределяется только как `protected override`, иначе CS0507;
- virtual бывают методы, свойства, индексаторы и события, поля — нет;
- `abstract` член — неявно virtual, без тела, только в abstract классе. Abstract класс может иметь конструктор, обычно `protected`;
- `sealed override` закрывает цепочку ниже этого уровня, попытка переопределить — ошибка CS0239. `sealed` на методе требует `override`.

Framework Design Guidelines (FDG) для библиотек советуют классы по умолчанию не запечатывать. В прикладном коде, где все наследники лежат в одном репозитории, эта заметка советует обратное: класс по умолчанию `sealed` (от него нельзя наследовать), а снять `sealed`, когда появится настоящий наследник, ничего не ломает.

Covariant return types (C# 9, вышел с .NET 5): override метода может вернуть тип-наследник типа из базы, read-only свойство — тоже. Одного `<LangVersion>` мало: нужна поддержка runtime, .NET 5+. На старом target framework компилятор требует тип возврата базы: ошибка CS8830, для свойств CS8831.

```csharp
public abstract class PaymentProvider { public abstract PaymentReceipt CreateReceipt(Guid paymentId); }
public sealed class CardPaymentProvider : PaymentProvider
{
    public override CardReceipt CreateReceipt(Guid paymentId) => new(paymentId, "4242");
}
public record PaymentReceipt(Guid PaymentId);
public record CardReceipt(Guid PaymentId, string CardLast4) : PaymentReceipt(PaymentId);
// CardReceipt receipt = provider.CreateReceipt(paymentId); — C# 9: без приведения
```

## Method Hiding with new

После обновления NuGet-пакета на ваш метод `Validate` появилось предупреждение CS0108. Что произошло, и что выбрать: `override` или `new`?

`new` существует ради versioning:

1. Вы унаследовали `OrderValidator` из пакета и добавили свой `Validate`, а в версии 2 автор пакета добавил в базу обычный, не virtual `Validate` с той же сигнатурой.
2. C# не делает ваш метод override молча: уже собранный код продолжает вызывать вашу версию.
3. При пересборке компилятор выдаёт CS0108: метод базы не virtual, иначе было бы CS0114. Ваш метод ведёт себя так, будто у него стоит `new`.

Класс обязан явно сказать, переопределяет он метод или скрывает. Здесь `override` невозможен: метод базы не virtual. В общем случае варианты: `override`, если это та же операция и метод базы `virtual`; `new`, если это другой метод; лучше всего — переименовать свой.

Hiding без `new` — warning, не ошибка. В потоке предупреждений его легко пропустить, поэтому их делают ошибками сборки: `<WarningsAsErrors>CS0108;CS0114</WarningsAsErrors>` в `.csproj`.

## Fragile Base Class and Composition

Почему изменение в базовом классе ломает наследника, которого автор базы ни разу не видел?

Fragile base class — наследник зависит не только от public контракта базы, но и от её внутренностей: какие методы базы вызывают какие её virtual методы (self-calls). Эти вызовы нигде не обещаны, и автор базы меняет их как деталь реализации:

1. В v1 `OrderBatch.AddRange` вызывает `Add` для каждого заказа.
2. `CountingOrderBatch` переопределяет только `Add` и считает в нём заказы. Счёт верный.
3. В v2 автор ускорил `AddRange`: заказы идут в список напрямую, без `Add`.
4. Наследник собирается без warning, но `Count` после `AddRange` равен нулю.

```csharp
public class OrderBatch
{
    private readonly List<Order> _orders = new();
    public virtual void Add(Order order) => _orders.Add(order);
    public virtual void AddRange(IEnumerable<Order> orders) => _orders.AddRange(orders); // v2; в v1: foreach → Add(order)
}
public class CountingOrderBatch : OrderBatch
{
    public int Count { get; private set; }
    public override void Add(Order order) { Count++; base.Add(order); }
}
// batch.AddRange(todayOrders): v1 → Count = 3; v2 → AddRange больше не вызывает Add → Count = 0
```

Исправление 1 — спроектировать базу для расширения: public метод не virtual и вызывает одну `protected virtual` точку расширения, как советуют FDG. Этот pattern часто называют template method. Так устроен `Collection<T>`: `Add` и `Insert` заканчиваются вызовом `protected virtual InsertItem`, для удаления, очистки и записи по индексу есть `RemoveItem`, `ClearItems`, `SetItem`.

```csharp
public class OrderBatch
{
    private readonly List<Order> _orders = new();
    public void Add(Order order) { OnAdding(order); _orders.Add(order); } // порядок шагов фиксирует база
    public void AddRange(IEnumerable<Order> orders) { foreach (var order in orders) Add(order); }
    protected virtual void OnAdding(Order order) { } // контракт: вызывается для каждого заказа
}
```

Исправление 2 — composition: класс держит зависимость за интерфейсом и вызывает её. Реализацию подменяют через DI, decorator оборачивает тот же интерфейс. Подробно — в [[Composition over Inheritance]].

| | Inheritance | Composition |
|---|---|---|
| Связь | наследник видит `protected` члены и зависит от self-calls базы | класс видит только public контракт интерфейса |
| Что фиксировано при компиляции | базовый класс и его код — навсегда | только интерфейс; реализацию выбирают в runtime через DI |
| Тестирование | мок только для virtual членов | мок любого интерфейса |

## Liskov Substitution in Practice

Что такое Liskov Substitution Principle, и как его нарушение выглядит в обычном сервисе, а не в примере с квадратом?

Liskov Substitution Principle простыми словами: код, который работает с базовым типом, работает с любым наследником без проверок типа. Для override это на практике сводят к трём правилам: не требовать от входа больше, чем база (не усиливать preconditions); не обещать на выходе меньше (не ослаблять postconditions); не бросать исключений, которых контракт базы не предусматривает.

```csharp
// ❌ BAD: RefundService перебирает провайдеров и падает на подарочной карте
// в этой версии PaymentProvider объявляет public abstract Task RefundAsync(...)
public sealed class GiftCardProvider : PaymentProvider
{
    public override Task RefundAsync(Guid paymentId, decimal amount, CancellationToken ct) =>
        throw new NotSupportedException("Gift card payments cannot be refunded");
}
// ✅ GOOD: PaymentProvider больше не объявляет RefundAsync, возврат — отдельный контракт
public interface IRefundablePayment { Task RefundAsync(Guid paymentId, decimal amount, CancellationToken ct); }
// реализует только CardPaymentProvider; компилятор не даст передать в RefundService провайдер без возврата
public sealed class RefundService(IEnumerable<IRefundablePayment> providers) { }
```

Симптом нарушения у вызывающего — `if (provider is GiftCardProvider)` перед вызовом, и каждый новый «особый» наследник добавляет такую проверку. Разделение контракта — это Interface Segregation из [[SOLID Principles]]; интерфейс против abstract class — в [[Interfaces vs Abstract Classes]].

В BCL есть сознательный компромисс: `ICollection<T>.Add` у `ReadOnlyCollection<T>` всегда бросает `NotSupportedException`. Поэтому контракт даёт флаг `ICollection<T>.IsReadOnly`, всегда `true` у `ReadOnlyCollection<T>`, и вызывающий проверяет его до записи.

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
2. **Забыли `override`.** `ExpressShipping` объявил `Cost` без `override`, warning утонул среди двухсот других. DI отдаёт объект как `ShippingMethod`, и экспресс-доставка уходит по базовому тарифу. Исправление: `override`, и CS0108 / CS0114 в `<WarningsAsErrors>`.
   ```csharp
   public class ShippingMethod { public virtual decimal Cost(Order order) => 5m; }
   public class ExpressShipping : ShippingMethod { public decimal Cost(Order order) => 15m; } // ❌ CS0114: скрывает базовый
   ShippingMethod shipping = new ExpressShipping();
   shipping.Cost(order); // 5: вызов ушёл в ShippingMethod.Cost
   ```
3. **Override не вызвал `base`.** `OrdersDbContext : IdentityDbContext<AppUser>` переопределяет `OnModelCreating` без `base.OnModelCreating(builder)`. Конфигурация Identity, включая ключи (например, составной ключ `IdentityUserLogin`), не применяется, и EF Core не может построить модель. Microsoft рекомендует вызывать base первым, а свою настройку после: в EF Core побеждает последняя. Если метод базы не abstract, где вызывать `base`, говорит документация базы: `OnModelCreating` — первым, аудит в `SaveChanges` — до `base`.
4. **Overload resolution выбирает метод наследника.** Компилятор сначала ищет подходящий метод среди объявленных в самом наследнике, а override там не считается: это реализация метода базы. Новая перегрузка `Reserve(double)` перехватывает вызов с `int`. Не объявляйте в наследнике новые методы с именем virtual метода.
   ```csharp
   public class StockReservation { public virtual void Reserve(int quantity) { } }
   public class WarehouseReservation : StockReservation
   {
       public override void Reserve(int quantity) { }
       public void Reserve(double quantity) { }
   }
   var stock = new WarehouseReservation();
   stock.Reserve(5);                     // Reserve(double): override не считается объявленным в наследнике
   ((StockReservation)stock).Reserve(5); // Reserve(int): override из WarehouseReservation
   ```
5. **`new` в generic коде.** В generic методе компилятор знает о `T` только члены его constraint, поэтому вызов связан с `PaymentProvider.Name`, и скрытый метод наследника не вызовется никогда. Скрытие работает только там, где переменная имеет тип наследника.
   ```csharp
   public sealed class GiftCardProvider : PaymentProvider { public new string Name() => "gift-card"; }
   static string Describe<T>(T provider) where T : PaymentProvider => provider.Name();
   Describe(new GiftCardProvider()); // "generic" (PaymentProvider.Name из первого раздела), хотя T = GiftCardProvider
   ```
6. **`sealed` против mocking.** Moq не замокает `sealed` класс и не-virtual метод: Castle DynamicProxy перехватывает только virtual члены. Делать методы `virtual` ради тестов — открыть точки расширения, которые никто не проектировал. `sealed` даёт свободу менять класс без оглядки на чужих наследников и подсказку JIT ([[CLR and JIT]]). Платите тем, что подменять в тестах можно только интерфейс. Решение: зависимость за интерфейсом, сам класс `sealed`.

## In Production

`OrdersApi`, EF Core. `OrdersDbContext` проставляет аудит: override `SaveChangesAsync(CancellationToken)` пишет `UpdatedAt` и `UpdatedBy` у изменённых `Order`. Как это ломается:

1. Новый фоновый импорт цен от поставщика сохраняет изменения синхронным `SaveChanges()`.
2. У `DbContext` четыре `public virtual` метода сохранения: `SaveChanges()`, `SaveChanges(bool)`, `SaveChangesAsync(CancellationToken)`, `SaveChangesAsync(bool, CancellationToken)`. Перегрузки без `bool` вызывают перегрузки с `bool`, а синхронный и асинхронный пути друг друга не вызывают. Override стоит на одном входе из четырёх, и импорт его обходит.
3. Импортированные заказы сохраняются без `UpdatedAt`. Отчёт по изменениям за день их не видит, а сверка с поставщиком находит «пропавшие» правки. Ни ошибки, ни исключения: аудит пуст только у части записей.

```csharp
// ❌ BAD: аудит на одном входе из четырёх; db.SaveChanges() → SaveChanges(bool) → StampAudit не вызван
public override Task<int> SaveChangesAsync(CancellationToken cancellationToken = default)
{ StampAudit(); return base.SaveChangesAsync(cancellationToken); }

// ✅ GOOD (вариант 1): override двух bool-перегрузок, в которые сходятся остальные
public override int SaveChanges(bool acceptAllChangesOnSuccess) { StampAudit(); return base.SaveChanges(acceptAllChangesOnSuccess); }
public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
{ StampAudit(); return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken); }
```

Вариант 1 работает, но опирается на внутреннюю цепочку вызовов `DbContext` — тот же fragile base class. Вариант 2 — composition через точку расширения, которую спроектировал EF Core. `SaveChangesInterceptor` (EF Core 5.0+) получает `SavingChanges` в начале `SaveChanges` и `SavingChangesAsync` в начале `SaveChangesAsync`. Его регистрируют через `AddInterceptors` и реализуют оба метода, чтобы аудит работал при любом вызове.

```csharp
// ✅ GOOD (вариант 2): аудит вынесен из иерархии DbContext
public sealed class AuditInterceptor(ICurrentUser currentUser) : SaveChangesInterceptor
{
    public override InterceptionResult<int> SavingChanges(DbContextEventData eventData, InterceptionResult<int> result)
    { Stamp(eventData.Context!); return result; }
    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    { Stamp(eventData.Context!); return ValueTask.FromResult(result); }
    private void Stamp(DbContext context)
    {
        foreach (var entry in context.ChangeTracker.Entries<Order>().Where(e => e.State == EntityState.Modified))
            (entry.Entity.UpdatedAt, entry.Entity.UpdatedBy) = (DateTimeOffset.UtcNow, currentUser.Id);
    }
}
```

## Questions

> [!qard]- Чем `override` отличается от `new` у метода, и что вызовет переменная базового типа?
> `override` заменяет virtual метод: через базовую переменную вызовется версия наследника. `new` объявляет новый метод с тем же именем: через базовую переменную вызовется версия базы.
> `override` выбирает runtime по реальному типу объекта (virtual dispatch), `new` — компилятор по типу переменной. Скрытие без `new` — только warning (CS0108 или CS0114).
> `new` нужен для versioning: если база в новой версии добавила метод с тем же именем, ваш метод не становится override молча. В дизайне `new` избегают: один объект ведёт себя по-разному в зависимости от типа ссылки.

> [!qard]- Как runtime выбирает метод при virtual-вызове, и почему `base.Fee()` не уходит в рекурсию?
> По runtime type объекта: вызывается override из самого производного класса. В CoreCLR объект начинается с указателя на MethodTable, в ней vtable со слотом на каждый virtual метод, и вызов берёт адрес из слота по индексу. `base.Fee()` компилятор выдаёт как IL `call`: метод определяет класс в инструкции, vtable объекта не читается, рекурсии нет. Цена virtual-вызова: JIT не заинлайнит его, пока не знает точный тип.

> [!qard]- В каком порядке создаётся объект наследника, и что выполнит virtual-вызов из конструктора базы?
> Инициализаторы полей наследника, затем конструктор базы (её инициализаторы, потом тело), затем тело конструктора наследника; без явного `base(...)` компилятор подставляет `base()`.
> `newobj` создаёт объект финального типа с обнулёнными полями до любого конструктора, поэтому virtual-вызов из конструктора базы выполняет override наследника. Поля из тела конструктора наследника в этот момент ещё `null` или `0`.
> В C++ вызов идёт в версию класса конструктора. CA2214 ловит такие вызовы, но по умолчанию выключен.

> [!qard]- Чем `abstract` член отличается от `virtual`, и может ли override вернуть более конкретный тип?
> `abstract` — virtual член без тела, только в abstract классе, и каждый не-abstract наследник обязан его реализовать. У `virtual` есть реализация по умолчанию, override необязателен. С C# 9 override метода или read-only свойства может вернуть тип-наследник (covariant return types). Нужен runtime .NET 5+, иначе ошибка CS8830.

> [!qard]- Зачем `sealed` на классе и на `override`, и как тогда тестировать код?
> `sealed` на классе запрещает наследование, `sealed override` — дальнейшее переопределение (CS0239). Расширяемость можно добавить позже, а убрать без breaking change нельзя.
> FDG для библиотек по умолчанию классы не запечатывают; в прикладном коде разумнее `sealed` по умолчанию. Moq не мокает `sealed` классы и не-virtual методы, поэтому зависимость прячут за интерфейсом и мокают интерфейс.

> [!qard]- Что такое Liskov Substitution Principle, как выглядит его нарушение в сервисе, и почему советуют composition over inheritance?
> Код, который работает с базовым типом, должен работать с любым наследником без проверок типа. Нарушение — override, который бросает `NotSupportedException`, и `if (provider is GiftCardProvider)` у вызывающего; исправление — отдельный интерфейс только у тех, кто умеет операцию.
> Наследник зависит от self-calls базы, и её изменение ломает его без единого warning. Composition связывает класс только с public контрактом интерфейса; наследование оставляют для «is-a» с базой, спроектированной для расширения.

## Related

- [[Programming/CSharp/index|C#]] — тема.
- [[Classes and Structs]] — конструкторы, `: base(...)`, `sealed` как правило.
- [[Interfaces vs Abstract Classes]] — interface dispatch, DIM и diamond, выбор между интерфейсом и abstract class.
- [[CLR and JIT]] — inlining, devirtualization, что `sealed` даёт JIT.
- [[Composition over Inheritance]] — decorator, strategy и когда наследование оправдано.
- [[SOLID Principles]] — Liskov Substitution и Interface Segregation в общем виде.
- [[Stack vs Heap]] — где лежит объект и указатель на его тип.
- [[Static Members and Type Initialization]] — static конструкторы и инициализация типа.
- [[Extension Methods]] — `callvirt` для невиртуальных вызовов и проверка на `null`.
- [[Records]] — наследование records.
- [[Equality and Hashing]], [[IDisposable and Finalizers]], [[Properties and Access Modifiers]], [[Generics]].

## References

- Microsoft Learn — Polymorphism: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/object-oriented/polymorphism
- Microsoft Learn — Inheritance: https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/object-oriented/inheritance
- Microsoft Learn — Knowing when to use override and new: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/knowing-when-to-use-override-and-new-keywords
- Microsoft Learn — virtual: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/virtual
- Microsoft Learn — override: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/override
- Microsoft Learn — abstract: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/abstract
- Microsoft Learn — sealed: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/sealed
- Microsoft Learn — base: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/base
- Microsoft Learn — new modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/new-modifier
- Microsoft Learn — Versioning with the override and new keywords: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/versioning-with-the-override-and-new-keywords
- Microsoft Learn — Instance constructors: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/instance-constructors
- Microsoft Learn — CS0108: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs0108
- Microsoft Learn — CS0114: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0114
- Microsoft Learn — CS0534: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0534
- Microsoft Learn — CS0239: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0239
- Microsoft Learn — CS0506: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0506
- Microsoft Learn — CS0507: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs0507
- Microsoft Learn — Feature version errors (CS8830): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/feature-version-errors
- Microsoft Learn — Errors and warnings compiler options: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-options/errors-warnings
- Roslyn source — hidden member checks (CS0108 vs CS0114): https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Symbols/Source/SourceMemberContainerSymbol\_ImplementationChecks.cs
- C# language specification — Classes, §15.11.2–15.11.4 (constructor initializers, instance variable initializers, constructor execution): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/classes
- C# standard — Classes: https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/classes.md
- C# standard — Expressions (base access, member lookup, decimal scale): https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/expressions.md
- C# 9 proposal — Covariant returns: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-9.0/covariant-returns.md
- CoreCLR Book of the Runtime — Type System, Type Loader, Method Descriptor, Virtual Stub Dispatch: https://github.com/dotnet/runtime/tree/main/docs/design/coreclr/botr
- Microsoft Learn — MethodAttributes: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.methodattributes
- Microsoft Learn — OpCodes.Call: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.emit.opcodes.call
- Microsoft Learn — OpCodes.Newobj: https://learn.microsoft.com/en-us/dotnet/api/system.reflection.emit.opcodes.newobj
- Microsoft Learn (archive) — Non-virtual calls to virtual methods: https://learn.microsoft.com/en-us/archive/blogs/abhinaba/non-virtual-calls-to-virtual-methods
- Microsoft Learn — CA2214: https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2214
- cppreference — virtual function specifier: https://en.cppreference.com/w/cpp/language/virtual
- Framework Design Guidelines — Virtual Members: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/virtual-members
- Framework Design Guidelines — Sealing: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/sealing
- Framework Design Guidelines — Unsealed Classes: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/unsealed-classes
- Framework Design Guidelines — Designing for Extensibility: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/designing-for-extensibility
- .NET runtime source — Collection<T>: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/ObjectModel/Collection.cs
- Microsoft Learn — ReadOnlyCollection<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.objectmodel.readonlycollection-1
- Liskov, Wing — A Behavioral Notion of Subtyping (CMU-CS-93-187 / ACM TOPLAS 1994): https://www.cs.cmu.edu/Groups/venari/subtype-tr.html
- Castle DynamicProxy — Kinds of proxy objects: https://github.com/castleproject/Core/blob/master/docs/dynamicproxy-kinds-of-proxy-objects.md
- Moq FAQ: https://github.com/moq/moq/wiki/FAQ
- Microsoft Learn — Identity model customization: https://learn.microsoft.com/en-us/aspnet/core/security/authentication/customize-identity-model
- EF Core source — DbContext.cs: https://github.com/dotnet/efcore/blob/main/src/EFCore/DbContext.cs
- Microsoft Learn — SaveChangesInterceptor: https://learn.microsoft.com/en-us/dotnet/api/microsoft.entityframeworkcore.diagnostics.savechangesinterceptor
- Microsoft Learn — EF Core interceptors: https://learn.microsoft.com/en-us/ef/core/logging-events-diagnostics/interceptors
