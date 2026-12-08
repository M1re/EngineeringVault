---
publish: true
title: Nullable Reference Types
created: 2026-07-09
modified: 2026-12-08T14:13:58.368Z
published: 2026-12-08T14:13:58.368Z
tags:
  - csharp
  - nullable-reference-types
  - ef-core
summary: "Что спрашивают о nullable reference types после основ: из чего состоит nullable context, как компилятор считает null-state, какие атрибуты описывают контракт метода, что значит T? в generic коде и как перевести проект на NRT, не испортив данные в EF Core."
status: done
order: 17
prereqs:
  - "[[CSharp Type System]]"
---

> [!summary]
> Основы (`int?` против `string?`, flow analysis на примере `customer is null`, CS8602 / CS8618, `<WarningsAsErrors>nullable</WarningsAsErrors>`, `!` без эффекта в runtime, JSON `null` и `RespectNullableAnnotations`) — в hub [[CSharp Type System|C# Type System]]. `required` и CS8618 — в [[Properties and Access Modifiers]]. Эта заметка — про то, что спрашивают после основ: из чего состоит nullable context, как компилятор считает null-state, какие атрибуты описывают контракт метода, что значит `T?` в generic коде и как перевести большой проект на NRT, не сломав базу.
> NRT — анализ при компиляции. Там, где компилятор не видит, null проходит молча: в массивах, в `default` struct, в библиотеках без аннотаций и в схеме EF Core.

## Nullable Context

Вы включили `<Nullable>enable</Nullable>` в сервисе на две тысячи файлов и получили тысячи warnings. Что именно включает этот флаг, и как включать его по частям?

Nullable context — это два независимых флага. Annotation flag решает, значит ли `string` «никогда не null», а `string?` — «может быть null». Warning flag решает, выдаёт ли компилятор nullable warnings. Флагов два, чтобы большие проекты, написанные до NRT, было проще переводить по частям. Значение `<Nullable>` в `.csproj` включает их так:

| `<Nullable>` | Annotations | Warnings | Что получаете | Когда брать |
|---|---|---|---|---|
| `enable` | on | on | `string` — non-nullable, `string?` — nullable, все warnings | новые и активно развиваемые проекты |
| `warnings` | off | on | типы oblivious: в начале метода not-null, warning при разыменовании после присваивания `null`; `?` даёт warning | найти, где код может бросить `NullReferenceException`, до аннотаций |
| `annotations` | on | off | аннотации работают, warnings нет | сначала описать контракт, потом включать warnings |
| `disable` | off | off | поведение до C# 8, `?` даёт warning | legacy проект, который не будут переводить |

Внутри файла флаги переключают директивы `#nullable enable`, `#nullable disable` и `#nullable restore`. После каждой можно уточнить `annotations` или `warnings`, тогда директива трогает только этот флаг. Директива сильнее настройки проекта и действует до следующей директивы или до конца файла.

`#nullable restore` возвращает флаги к настройке проекта, а не к предыдущей директиве. Ловушка: проект на `disable`, файл начинается с `#nullable enable`, старый кусок обёрнут в `#nullable disable` … `#nullable restore`. После `restore` анализ выключен до конца файла. Чтобы вернуться к анализу, пишут `#nullable enable`.

**Oblivious** — так называют reference тип из кода, скомпилированного с выключенным annotation flag. Компилятор не знает, может ли там быть null. Такой переменной можно присвоить `null`, а её начальное состояние — not-null, поэтому разыменование проходит без warning. Так выглядят старые библиотеки и файлы с `#nullable disable`. Это дыра в анализе, а не «безопасный» код.

`string?` там, где annotation flag выключен, даёт CS8632: «The annotation for nullable reference types should only be used in code within a `#nullable` annotations context».

## Null-State and Flow Analysis

Почему после `if (customer is null) throw …` warning пропадает, а после проверки в отдельном методе `IsValid(order)` остаётся?

Здесь две разные вещи. **Annotation** — объявленный тип: `Customer?`. Он не меняется. **Null-state** — то, что компилятор знает о выражении в конкретной строке: not-null или maybe-null. Warning выдаётся по null-state, а не по типу.

Как меняется null-state:

- начальное состояние: у non-nullable переменной — not-null, у nullable — maybe-null;
- присваивание: состояние берётся от правой части. `null` или nullable выражение даёт maybe-null, non-null литерал — not-null;
- проверка: после `is null` или `is { }` в каждой ветке своё состояние; анализ учитывает `if`, циклы и ранний `return`;
- результат `a?.B` — maybe-null, а `x ?? "fallback"` даёт not-null.

Анализ локальный. В тело вызванного метода компилятор не заглядывает и ничего не предполагает о том, что метод делает. Он видит только сигнатуру и nullable атрибуты на ней. Поэтому `string.IsNullOrEmpty` убирает warning, а ваш helper — нет: первый аннотирован, второй нет.

```csharp
public sealed class OrderService
{
    public void Ship(Order order)
    {
        Customer? customer = order.Customer; // maybe-null: так объявлено свойство
        if (customer is null) throw new InvalidOperationException("Order has no customer");
        customer.Notify();                   // ✅ not-null: проверка выше

        if (!IsValid(order)) return;
        order.Customer.Notify();             // ⚠️ CS8602: анализ не видит тело IsValid
    }

    private static bool IsValid(Order order) => order.Customer is not null;
}

public sealed class Order { public Customer? Customer { get; set; } }
public sealed class Customer { public void Notify() { } }
```

`!` (null-forgiving) в runtime ничего не делает. Для компилятора он делает выражение not-null, даже если анализ считал его maybe-null. Если присвоить `x!` переменной, она тоже not-null, и warnings на ней не будет. Ошибка не исчезает. Она переезжает в строку, где значение разыменуют, иногда в другой слой. Поэтому Learn советует писать `!` редко: каждый `!` — место, где компилятор вас больше не защищает.

NRT не добавляют проверок в runtime. Вызывающий код может быть oblivious и передать `null` в ваш `string`. Поэтому public методы библиотек по-прежнему проверяют аргументы: `ArgumentNullException.ThrowIfNull(customerEmail)` (.NET 6+). Его параметр помечен `[NotNull]`, поэтому после вызова аргумент not-null.

## Nullable Attributes

Как объяснить компилятору, что после `TryGetOrder(id, out var order)` с результатом `true` заказ не null, а `Init()` в конструкторе заполняет поле `_http`?

`?` описывает только тип. Контракт метода бывает условным: «не null, если вернул `true`». Такой контракт описывают атрибуты из `System.Diagnostics.CodeAnalysis`. Компилятор проверяет по ним вызывающий код, если тот скомпилирован в nullable context. В runtime атрибуты ничего не проверяют.

| Группа | Атрибут | Что говорит компилятору | Пример |
|---|---|---|---|
| Precondition | `[AllowNull]` | non-nullable параметр, поле или свойство может получить `null` на вход | setter, который заменяет `null` значением по умолчанию |
| Precondition | `[DisallowNull]` | nullable параметр, поле или свойство не должно получать `null` | свойство, которое читают как `string?`, но присваивают только не-null |
| Postcondition | `[MaybeNull]` | non-nullable результат или параметр может оказаться `null` | `[return: MaybeNull] T Find<T>(…)` |
| Postcondition | `[NotNull]` | nullable аргумент или результат не null после возврата | `ThrowIfNull([NotNull] object? argument, …)` |
| Conditional | `[NotNullWhen(bool)]` | аргумент не null, если метод вернул это значение | `string.IsNullOrEmpty([NotNullWhen(false)] string? value)` |
| Conditional | `[MaybeNullWhen(bool)]` | non-nullable аргумент может быть null при этом результате | `Dictionary<TKey, TValue>.TryGetValue(TKey key, [MaybeNullWhen(false)] out TValue value)` |
| Conditional | `[NotNullIfNotNull(name)]` | результат не null, если не null аргумент с этим именем | `[return: NotNullIfNotNull(nameof(email))] string? NormalizeEmail(string? email)` |
| Helper | `[MemberNotNull(names)]` | после возврата перечисленные поля не null | helper инициализации, который вызывают конструкторы |
| Helper | `[MemberNotNullWhen(bool, names)]` | поля не null, если helper вернул это значение | `TryInitialize()` |
| Unreachable | `[DoesNotReturn]` | метод никогда не возвращает управление, всегда бросает | throw helper; код после вызова не анализируется |
| Unreachable | `[DoesNotReturnIf(bool)]` | метод не возвращает, если аргумент равен этому значению | `Debug.Assert([DoesNotReturnIf(false)] bool condition)` |

Для `out` параметра своего типа пишут `out Order?` с `[NotNullWhen(true)]`. В BCL для generic `out TValue` без `?` используют `[MaybeNullWhen(false)]`. При `false` обещания нет: `order` остаётся `Order?`, то есть maybe-null.

```csharp
using System.Diagnostics.CodeAnalysis;
var orderId = Guid.NewGuid();
var repository = new OrderRepository([new Order(orderId)]);
if (repository.TryGetOrder(orderId, out var order))
    order.Ship(); // ✅ not-null: так обещает [NotNullWhen(true)]

public sealed class OrderRepository(List<Order> orders)
{
    public bool TryGetOrder(Guid id, [NotNullWhen(true)] out Order? order)
    {
        order = orders.Find(o => o.Id == id);
        return order is not null;
    }
}
public sealed record Order(Guid Id) { public void Ship() { } }
```

Компилятор проверяет и реализацию. Если `TryGetOrder` вернёт `true`, оставив `order` равным `null`, будет CS8762: «Parameter '{0}' must have a non-null value when exiting with '{1}'». Нарушенный безусловный `[NotNull]` даёт CS8777.

Второй случай — helper в конструкторе. Компилятор проверяет конструкторы и инициализаторы полей, но не прослеживает присваивания внутри helper методов. Если поле заполняет только helper, каждый конструктор получает CS8618. `[MemberNotNull]` (.NET 5+) на helper говорит, какие поля он заполняет.

```csharp
using System.Diagnostics.CodeAnalysis;
public sealed class CardPaymentClient
{
    private HttpClient _http; // CS8618 нет: компилятор знает, что Init заполняет _http

    public CardPaymentClient() => Init(new Uri("https://payments.example.com"));
    public CardPaymentClient(Uri baseAddress) => Init(baseAddress);

    [MemberNotNull(nameof(_http))]
    private void Init(Uri baseAddress) => _http = new HttpClient { BaseAddress = baseAddress };
}
```

## Generics and T?

Что значит `T?` в generic методе без constraint — `Nullable<T>` или аннотация, и что вернёт `FirstOrDefault()` для пустого `List<int>`?

Таблица constraints `class`, `class?`, `struct`, `notnull` — в [[Generics]]. Здесь — что `T?` значит в каждом случае:

- `where T : struct` — `T?` это `Nullable<T>`, другой тип;
- `where T : class` — `T?` это nullable reference, только аннотация;
- без constraint (C# 9+) — `T?` значит «`T` или default». Для `string` это `string?`, для `string?` — тоже `string?`, а для `int` — сам `int`, не `int?`;
- в сигнатуре неограниченный `T?` у результата равен `[MaybeNull] T`, а у параметра — `[AllowNull] T`.

Поэтому `Enumerable.FirstOrDefault<TSource>` объявлен с результатом `TSource?`, а для пустой коллекции возвращает `default(TSource)`:

```csharp
int first = new List<int>().FirstOrDefault();      // 0: для value type T? — это просто int
Order? order = new List<Order>().FirstOrDefault(); // null: для reference type T? — nullable reference
```

Для `List<int>` проверка `is null` бесполезна. Если `0` — допустимое значение, передайте свой default в перегрузку `FirstOrDefault(defaultValue)` (.NET 6+) или проверьте `Any()`.

Аргументы типа тоже несут аннотации. `List<string?>` и `List<string>` для компилятора разные, а в runtime это один тип: у аннотаций нет runtime представления. Последствия для JSON — в hub.

`notnull` встречается в BCL на ключах: `Dictionary<TKey, TValue>` объявлен `where TKey : notnull`. Поэтому `Dictionary<string?, Order>` даёт warning, а не ошибку.

## Migration and Boundaries

Как включить NRT в монолите на сотни тысяч строк, не заморозив разработку, и где null всё равно пройдёт?

Learn называет стратегии по значению в `.csproj`:

1. **Enable as the default.** В проекте `enable`, в начало каждого непереведённого файла — `#nullable disable`. Новые файлы сразу под анализом, и список непереведённых только сокращается. Подходит, когда код активно меняют.
2. **Disable as the default.** В проекте `disable`, в переведённые файлы — `#nullable enable`. Меньше всего трения для стабильных библиотек, где новой работы мало.

Есть и двухфазный вариант. `warnings` в проекте: сначала чините разыменования, пока типы ещё oblivious, потом включаете аннотации. Цена — каждый файл открывают дважды. `annotations` в проекте: сначала публикуете контракт public API, warnings потом; это путь для библиотек.

Порядок работы: от листовых типов графа зависимостей наружу. Аннотация типа создаёт новые warnings у его потребителей, поэтому сначала модели и общие библиотеки, потом сервисы.

Финиш: в проекте `enable`, директив `#nullable` нет. Инициализаторы `null!` и `default!`, добавленные только чтобы заглушить warnings, заменяют настоящей инициализацией или nullable типом. Пока миграция идёт, `!` — отметка «проверить», и их число стоит считать. После финиша включают `<WarningsAsErrors>nullable</WarningsAsErrors>` (см. hub).

Границы, где анализ слепой:

- **BCL** аннотирована: «As of .NET 5, all .NET runtime APIs are annotated». Public API EF Core полностью аннотирован с EF Core 6.0.
- **Пакет, собранный без NRT.** Его типы oblivious. Наш вывод отсюда: на вызовах такого пакета warnings не будет, даже если метод возвращает `null`. Перед тем как доверять стороннему пакету, проверьте, собран ли он с NRT.
- **EF Core.** Он читает аннотации через reflection. При включённых NRT `string` становится required, то есть колонкой `NOT NULL`, а `string?` — optional. При выключенных NRT все reference свойства optional. Значит, включение NRT в проекте с готовой моделью меняет модель. EF docs предупреждают, что это «may cause migrations to be generated which alter the database column's nullability».

## Pitfalls & Trade-offs

1. **`null!` на навигации EF Core и запрос без `Include`.** Навигацию нельзя заполнить через конструктор, поэтому EF docs показывают . Но required навигация загружается не каждым запросом. Если запрос её не загрузил, в ней `null`. Свойство объявлено non-nullable, его начальное состояние not-null, и компилятор молчит. `order.Customer.Email` падает с `NullReferenceException`, часто в другом слое.
   ```csharp
   var order = await db.Orders.SingleAsync(o => o.Id == orderId);                           // ❌ Customer не загружен
   var loaded = await db.Orders.Include(o => o.Customer).SingleAsync(o => o.Id == orderId); // ✅
   ```
   Исправление: `Include` или проекция там, где навигация нужна. Если код законно проверяет, загружена ли навигация, объявите её `Customer?`. Получаете честный тип, платите проверками на `null` по всему коду.
2. **Массивы.** Новый массив non-nullable reference типа содержит `null` в каждом элементе, и warning нет.
   `string[] skus = new string[3]; skus[0].Trim(); // NullReferenceException, warning нет`
3. **`default` у struct.** У `struct OrderLine { public string Sku; }` значение `default` или `new()` оставляет `Sku` равным `null`, и warning нет. Что такое `default` — в [[Value vs Reference Types]].
   `OrderLine line = default; line.Sku.Trim(); // NullReferenceException, warning нет`
4. **`WarningsAsErrors nullable` в первый день миграции.** Получаете: новые места, где возможен null, не попадают в main. Платите: команда чинит сборку через `!` и `null!`, а каждый `!` — непроверенное обещание, которое потом искать и снимать. Поэтому флаг разумно включать после перевода проекта или только в уже переведённых проектах. Это наш вывод, а не рекомендация Microsoft.

## In Production

`OrdersApi`, EF Core, SQL Server. В таблице `Orders` колонка `DeliveryComment` nullable, у большинства заказов там `NULL`. До NRT сущность была oblivious, и EF считал свойство optional.

```csharp
// ❌ BAD: после <Nullable>enable</Nullable> CS8618 заглушили через null!
public sealed class Order
{
    public Guid Id { get; set; }
    public string DeliveryComment { get; set; } = null!; // для EF теперь required
}
```

Как ломается:

1. Команда включает NRT и глушит CS8618 через . Миграцию никто не создаёт: изменились «только warnings».
2. Через неделю разработчик добавляет колонку `Priority` и запускает `dotnet ef migrations add AddPriority`.
3. Кроме новой колонки, миграция делает `DeliveryComment` `NOT NULL`. EF docs говорят только, что такие миграции меняют nullability колонки. Шаги 4–5 взяты из исходников EF Core (ветка `main`), а не из документации.
4. Для колонки, которая становится `NOT NULL`, EF сравнивает модель со snapshot последней миграции и для такой колонки кладёт в `AlterColumn` default значение. Для `string` это `""`. Схематично:
   ```csharp
   migrationBuilder.AlterColumn<string>(
       name: "DeliveryComment", table: "Orders",
       nullable: false, defaultValue: "", oldNullable: true);
   ```
5. SQL генератор SQL Server перед `ALTER COLUMN` добавляет `UPDATE` существующих `NULL`. Npgsql для PostgreSQL делает то же. Так в EF Core 7+ (проверено по `main`). Схематично:
   ```sql
   UPDATE Orders SET DeliveryComment = '' WHERE DeliveryComment IS NULL;
   ALTER TABLE Orders ALTER COLUMN DeliveryComment nvarchar(max) NOT NULL;
   ```
6. Deploy зелёный. Во всех старых заказах «комментария нет» молча стало пустой строкой. Код, который проверял `DeliveryComment is null`, теперь видит `""`: приложение курьера показывает пустой блок комментария, отчёт «заказы с комментарием» считает все заказы.

Миграция упадёт на существующих `NULL` только без default значения, например если его вручную удалили из файла миграции.

```csharp
// ✅ GOOD: аннотация повторяет реальную схему
public sealed class Order
{
    public Guid Id { get; set; }
    public string? DeliveryComment { get; set; } // optional: колонка остаётся NULL
}
```

- Сразу после включения NRT создайте миграцию и ревьюйте её отдельно. Ожидаемый результат — пустая миграция; любой `AlterColumn` с `nullable: false` — повод остановиться. EF docs и так просят всегда читать сгенерированные миграции.
- В CI ловите изменение модели без миграции: `dotnet ef migrations has-pending-model-changes` (EF Core 8+) или unit test с `context.Database.HasPendingModelChanges()`, который падает, если миграцию забыли. Тогда изменение схемы всплывёт в том же PR, где включили NRT. С EF Core 9 `Migrate` / `MigrateAsync` и сам бросает исключение, если в модели есть изменения без миграции.

Правило: в EF Core аннотация — это схема. Включение NRT — изменение модели, а не только warnings.

## Questions

> [!qard]- Что включает `<Nullable>enable</Nullable>`: чем annotation flag отличается от warning flag, и что делает `#nullable restore`?
> `enable` включает оба флага. Annotation flag решает, значит ли `string` «не null», а `string?` — «может быть null». Warning flag решает, выдавать ли warnings. Их можно включать по отдельности: `warnings` — увидеть опасные разыменования до аннотаций, `annotations` — сначала описать контракт. `#nullable restore` возвращает флаги к настройке проекта, а не к предыдущей директиве. Код с выключенным annotation flag oblivious: компилятор не знает, может ли там быть null, и считает его not-null, поэтому разыменование проходит без warning.

> [!qard]- Чем объявленный тип `Customer?` отличается от null-state? Почему проверка в отдельном методе `IsValid` не убирает warning, и как это исправить?
> Тип объявлен один раз и не меняется. Null-state — что компилятор знает о выражении в данной строке: not-null или maybe-null; он меняется после присваиваний и проверок. Анализ локальный: в тело `IsValid` компилятор не заходит и видит только сигнатуру. Атрибут описывает только сам аргумент (`[NotNullWhen(true)]`) или поля своего объекта (`[MemberNotNullWhen]`). Про `order.Customer` внутри аргумента он сказать не может. Поэтому helper принимает то, что проверяет: `IsValid([NotNullWhen(true)] Customer? customer)`. Другой вариант — проверить прямо в методе. `!` убирает warning, но ошибка переезжает в runtime.

> [!qard]- Какие nullable атрибуты вы знаете? Как описать `TryGetOrder` и helper, который заполняет поле из конструктора?
> Preconditions `AllowNull` / `DisallowNull`, postconditions `MaybeNull` / `NotNull`, условные `NotNullWhen`, `MaybeNullWhen`, `NotNullIfNotNull`, helpers `MemberNotNull` / `MemberNotNullWhen`, `DoesNotReturn` / `DoesNotReturnIf`. `TryGetOrder(Guid id, [NotNullWhen(true)] out Order? order)`: при `true` вызывающий получает not-null, а реализация, вернувшая `true` с `null`, даёт CS8762. Helper помечают `[MemberNotNull(nameof(_http))]`, и CS8618 на конструкторах уходит. Атрибуты — только для компилятора, в runtime они ничего не проверяют.

> [!qard]- Что значит `T?` для неограниченного `T`, и что вернёт `FirstOrDefault()` для пустого `List<int>`?
> С C# 9 неограниченный `T?` значит «`T` или default». Для reference типа это nullable reference, для value типа — сам `T`. `Nullable<T>` получается только с `where T : struct`. `FirstOrDefault()` объявлен с результатом `TSource?` и для пустого `List<int>` вернёт `0`, поэтому `is null` тут ничего не проверит. Если `0` — допустимое значение, нужен свой default в `FirstOrDefault(defaultValue)` (.NET 6+) или проверка `Any()`.

> [!qard]- Как перевести большой проект на NRT по частям, и когда включать `WarningsAsErrors nullable`?
> При активной разработке: `enable` в проекте и `#nullable disable` в непереведённых файлах, тогда новый код сразу под анализом. Для стабильной библиотеки: `disable` в проекте и `#nullable enable` по файлам. Идти от листовых типов наружу: аннотация типа создаёт warnings у его потребителей. Финиш — `enable` без директив и без `null!`, добавленных ради тишины. `WarningsAsErrors` я включаю после финиша: в первый день он заставляет команду глушить сборку через `!`.

> [!qard]- Где NRT пропускают null без warnings, и что меняет включение NRT в EF Core модели?
> Oblivious код и пакеты без аннотаций, элементы нового массива, поля `default` struct, любое выражение после `!`, незагруженная навигация EF Core с . В EF Core аннотация — это схема: `string` становится required и колонкой `NOT NULL`. Следующая миграция сделает колонку `NOT NULL`, а на SQL Server и PostgreSQL EF сначала молча заменит существующие `NULL` на `''`. Защита: `string?` по реальной схеме, ревью первой миграции после включения NRT и проверка pending model changes в CI.

## Related

- [[CSharp Type System|C# Type System]] — hub: `int?` против `string?`, CS8602 / CS8618, `WarningsAsErrors`, JSON и `RespectNullableAnnotations`.
- [[Properties and Access Modifiers]] — `required`, `[SetsRequiredMembers]`, CS9035.
- [[Generics]] — constraints `class`, `class?`, `struct`, `notnull`.
- [[Records]] — positional records и их свойства.
- [[Type Conversions]] — `is` / `as` и проверки типов.
- [[Value vs Reference Types]] — `default` у struct.
- [[Variables and Built-in Types]] — `Nullable<T>`, lifted operators, boxing `int?`.
- [[Arrays and Iterators]] — когда срабатывает `ArgumentNullException.ThrowIfNull` в iterator.
- [[Entity Framework Core]] — required и optional свойства, конфигурация модели.
- [[Migrations]] — workflow миграций и их ревью.

## References

- Microsoft Learn — Nullable reference types (language reference): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-reference-types
- Microsoft Learn — Nullable reference types (fundamentals): https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/null-safety/nullable-reference-types
- Microsoft Learn — Nullable migration strategies: https://learn.microsoft.com/en-us/dotnet/csharp/advanced-topics/update-applications/nullable-migration-strategies
- Microsoft Learn — Preprocessor directives (`#nullable`): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/preprocessor-directives
- Microsoft Learn — Nullable warnings: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/nullable-warnings
- Microsoft Learn — Attributes for nullable static analysis: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/attributes/nullable-analysis
- Microsoft Learn — MemberNotNullAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.codeanalysis.membernotnullattribute
- Microsoft Learn — NotNullIfNotNullAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.codeanalysis.notnullifnotnullattribute
- Microsoft Learn — ArgumentNullException.ThrowIfNull: https://learn.microsoft.com/en-us/dotnet/api/system.argumentnullexception.throwifnull
- Microsoft Learn — Enumerable.FirstOrDefault: https://learn.microsoft.com/en-us/dotnet/api/system.linq.enumerable.firstordefault
- csharplang — Nullable reference types specification (C# 8): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-8.0/nullable-reference-types-specification.md
- csharplang — Unconstrained type parameter annotations (C# 9): https://github.com/dotnet/csharplang/blob/main/proposals/csharp-9.0/unconstrained-type-parameter-annotations.md
- Roslyn source — ErrorCode.cs: https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/Errors/ErrorCode.cs
- Roslyn source — CSharpResources.resx: https://github.com/dotnet/roslyn/blob/main/src/Compilers/CSharp/Portable/CSharpResources.resx
- .NET runtime source — ArgumentNullException.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/ArgumentNullException.cs
- .NET runtime source — String.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/String.cs
- .NET runtime source — Dictionary.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Collections/Generic/Dictionary.cs
- .NET runtime source — Debug.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Diagnostics/Debug.cs
- .NET runtime source — First.cs (System.Linq): https://github.com/dotnet/runtime/blob/main/src/libraries/System.Linq/src/System/Linq/First.cs
- EF Core docs — Working with nullable reference types: https://learn.microsoft.com/en-us/ef/core/miscellaneous/nullable-reference-types
- EF Core docs — Entity properties (required and optional): https://learn.microsoft.com/en-us/ef/core/modeling/entity-properties
- EF Core docs — Managing migrations: https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/managing
- EF Core docs — EF Core tools reference (.NET CLI): https://learn.microsoft.com/en-us/ef/core/cli/dotnet
- EF Core source — MigrationsModelDiffer.cs: https://github.com/dotnet/efcore/blob/main/src/EFCore.Relational/Migrations/Internal/MigrationsModelDiffer.cs
- EF Core source — RelationalTypeMapping.cs: https://github.com/dotnet/efcore/blob/main/src/EFCore.Relational/Storage/RelationalTypeMapping.cs
- EF Core source — CSharpMigrationOperationGenerator.cs: https://github.com/dotnet/efcore/blob/main/src/EFCore.Design/Migrations/Design/CSharpMigrationOperationGenerator.cs
- EF Core source — SqlServerMigrationsSqlGenerator.cs: https://github.com/dotnet/efcore/blob/main/src/EFCore.SqlServer/Migrations/SqlServerMigrationsSqlGenerator.cs
- Npgsql EF Core source — NpgsqlMigrationsSqlGenerator.cs: https://github.com/npgsql/efcore.pg/blob/main/src/EFCore.PG/Migrations/NpgsqlMigrationsSqlGenerator.cs
- EF Core issue #29530 — AlterColumn nullable to non-nullable in idempotent scripts: https://github.com/dotnet/efcore/issues/29530
