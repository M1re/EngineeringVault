---
publish: true
title: Properties and Access Modifiers
created: 2026-12-06
modified: 2026-12-13T14:49:53.827Z
published: 2026-12-13T14:49:53.827Z
tags:
  - csharp
  - properties
  - encapsulation
  - api-design
summary: Зачем property вместо public поля, что генерирует компилятор для auto-property, что гарантируют init и required, ключевое слово field из C# 14, шесть уровней доступа и как отдать коллекцию наружу, не сломав инвариант.
status: done
order: 8
---

> [!summary]
> Property — пара методов вокруг скрытого поля, поэтому её предпочитают public полю; `init`, `required` и `field` управляют тем, кто и когда задаёт значение.
> Шесть уровней доступа и коллекции за property решают, что видно снаружи.
> Многие ошибки здесь не бросают исключений: заказ с неверной суммой или сообщение без статуса проходят тесты и всплывают в проде.

## Properties vs Fields

Зачем `Order.Status { get; private set; }`, если можно объявить public поле?

Property выглядит как поле, но это пара методов-аксессоров: они компилируются в `get_Status` и `set_Status`. У auto-property (`{ get; set; }`) компилятор сам объявляет backing field — скрытое private поле, где лежит значение, — и сам пишет тела accessors.

Раз чтение `order.Status` — вызов метода, property нельзя передать как `ref` или `out`: это не место в памяти. Ошибка CS0206; исправление — сначала скопировать значение в локальную переменную.

Почему не public поле:

- в property можно позже добавить проверку или инвариант, не меняя вызывающий код;
- design guidelines .NET запрещают public и protected поля экземпляра;
- System.Text.Json по умолчанию сериализует public properties и пропускает поля;
- интерфейс может объявить property, но не поле экземпляра.

«Сделаю property, когда понадобится» в public API обходится дорого. Microsoft задокументировал такой случай: в ASP.NET Core 5.0 public поля Blazor `RenderTreeFrame` стали properties с теми же именами. Изменение назвали binary-breaking, но не source-breaking: исходники компилируются как раньше, а сборки, собранные до изменения, могут бросить `MissingFieldException`, пока их не перекомпилируют.

`private set` держит инвариант в одном месте: читают `Status` все, а меняет только сам класс. Присваивание снаружи — ошибка CS0272:

```csharp
public sealed class Order
{
    public required Guid Id { get; init; }
    public OrderStatus Status { get; private set; } = OrderStatus.Pending;
    public void Cancel() // инвариант в одном месте: снаружи Status не поменять
    {
        if (Status == OrderStatus.Shipped) throw new InvalidOperationException("Shipped order cannot be cancelled.");
        Status = OrderStatus.Cancelled;
    }
}
order.Status = OrderStatus.Cancelled; // ❌ CS0272: set accessor недоступен
```

## Auto-Properties and Accessors

Чем `public DateTimeOffset ExpiresAt => ...` отличается от `public DateTimeOffset ExpiresAt { get; } = ...`?

Get-only property можно написать тремя способами, и выполняются они в разное время:

| Синтаксис | Когда вычисляется | Типичный случай |
|---|---|---|
| `{ get; } = expr` | один раз на объект, до тела конструктора | значение, известное в момент создания |
| `{ get; }` + присваивание в конструкторе | один раз; присвоить можно только в конструкторе типа | значение из параметров конструктора |
| `=> expr` | на каждое чтение; backing field нет | значение, вычисляемое из других properties |

```csharp
// ❌ BAD: => вычисляется на каждое чтение — всегда «15 минут от сейчас», резерв не истекает никогда
public DateTimeOffset ReservationExpiresAt => DateTimeOffset.UtcNow.AddMinutes(15);
// ✅ GOOD: initializer выполняется один раз, при создании Order
public DateTimeOffset ReservationExpiresAt { get; } = DateTimeOffset.UtcNow.AddMinutes(15);
```

Когда property, а когда метод? Методы — это действия, properties — данные. Метод вместо property нужен, если операция на порядки медленнее чтения поля, возвращает разный результат при каждом вызове, имеет заметный side effect или возвращает копию внутреннего состояния. Getter, который может бросить исключение, тоже лучше сделать методом.

Поэтому `GetTotalAsync()` и `CalculateShipping()` — методы: первый ходит в БД, второй — тяжёлый расчёт.

## init and required

Как сделать так, чтобы `Order` нельзя было создать без `CustomerId` и нельзя было поменять после создания?

`init` (C# 9, вышел с .NET 5) — setter, который работает, только пока объект создаётся. Присвоить `init` property можно в object initializer, в initializer `with` expression, в конструкторе этого типа или наследника (через `this` или `base`), внутри другого `init` accessor и в named arguments атрибута; внутри lambda и local function — нельзя. Присваивание в любом другом месте — ошибка CS8852.

| | `{ get; }` | `{ get; init; }` | `{ get; private set; }` |
|---|---|---|---|
| Кто присваивает | initializer или конструкторы типа | object initializer, `with`, конструкторы | любой код внутри класса |
| Когда | при создании | при создании | в любой момент |
| Нужен конструктор | только если значение из параметров | нет | нет |

`init` не заставляет вызывающий код задать значение. Для этого есть `required` (C# 11): каждое выражение, которое создаёт объект, обязано задать все required members в object initializer. Пропустили — ошибка CS9035.

```csharp
public sealed class CreateOrderRequest
{
    public required string CustomerId { get; init; }
    public required string Currency { get; init; }
}
var bad = new CreateOrderRequest { Currency = "EUR" };   // ❌ CS9035: CustomerId не задан
var request = new CreateOrderRequest { CustomerId = "C-7", Currency = "EUR" };
request.CustomerId = "C-8";                              // ❌ CS8852: init — только при создании
```

`required` проверяет, что значение присвоили, а не какое. `CustomerId = ""` компилируется. `null` в non-nullable `string` даёт только warning. Сам required member и его setter должны быть видны не меньше, чем тип (CS9032).

Конструктор, который задаёт все required members, помечают `[SetsRequiredMembers]`, и тогда object initializer вызывающему коду не нужен. Компилятор не проверяет, что конструктор правда всё задал: если атрибут врёт, property останется со значением по умолчанию.

Non-nullable property без initializer даёт warning CS8618. У `required` его нет: значение обязан задать вызывающий код, и  не нужен (см. [[Nullable Reference Types]]).

System.Text.Json (.NET 7+) считает `required` обязательным полем JSON: нет поля в теле — `Deserialize` бросает `JsonException`. В minimal API ошибка десериализации тела превращается в HTTP 400, а не в объект с тихим default.

## The field Keyword

Как добавить проверку в setter auto-property, не объявляя руками приватное поле `_customerEmail`?

До C# 14 одна строка логики в setter превращала auto-property в полную: нужно объявить поле и написать оба accessors. У класса появляются два имени для одного значения, и любой другой метод может записать `_customerEmail` напрямую в обход проверки.

C# 14 (.NET 10) добавил контекстное ключевое слово `field`: внутри accessor оно означает backing field, которое объявил компилятор. Один accessor получает тело, второй остаётся `get;`, и компилятор генерирует его как у auto-property.

```csharp
// field — скрытое backing field, которое объявил компилятор
public string CustomerEmail { get; set => field = value.Trim().ToLowerInvariant(); }
```

`field` виден только внутри accessors, поэтому другие методы класса до backing field не достают, и проверка живёт в одном месте.

Исключение — initializer: `{ get; set => ...; } = "..."` пишет прямо в backing field и setter не вызывает, потому что initializers выполняются ещё до конструктора базового класса. Значение из initializer не пройдёт через `Trim().ToLowerInvariant()`.

Если в классе уже есть член с именем `field`, после перехода на C# 14 в accessors это слово означает backing field (warning CS9258). К своему члену обращаются через `@field` или `this.field`.

## Access Modifiers

Какие уровни доступа есть в C#, и чем `protected internal` отличается от `private protected`?

| Модификатор | Кто видит член |
|---|---|
| `public` | любой код |
| `private` | только сам тип |
| `protected` | сам тип и наследники |
| `internal` | любой код текущей сборки |
| `protected internal` | текущая сборка **или** наследники в любой сборке |
| `private protected` (C# 7.2) | сам тип и наследники, **и** только в текущей сборке |

Ловушка — в словах «или» и «и»: `protected internal` расширяет доступ (любой класс сборки плюс наследники из других сборок), а `private protected` сужает его (только наследники из этой же сборки).

Без модификатора доступ такой:

| Что объявлено | Доступ по умолчанию |
|---|---|
| Тип верхнего уровня | `internal` (разрешены только `internal` и `public`) |
| Член `class`, `struct`, `record` | `private` |
| Тип, вложенный в `class` или `struct` | `private`: вложенный тип — тоже член |
| Член `interface` или `enum` | `public` |

Почему `public` метод `internal` класса не виден из другой сборки? Accessibility domain — область кода, откуда член виден. Член никогда не виден шире, чем содержащий его тип. Поэтому `public` метод у `internal sealed class OrderPricing` из другой сборки недоступен: домен метода обрезан доменом типа.

`[InternalsVisibleTo]` открывает `internal` типы и члены другой, явно названной сборке — обычно тестовой. Доступ не передаётся дальше: сборка, которая ссылается на тестовую, `internal` не видит. Наследникам из friend-сборки атрибут открывает ещё и `private protected` члены.

Модификатор можно поставить и на accessor. Property задаёт внешнюю границу, а один из accessors может её только сузить: модификатор не строже property — ошибка CS0273, модификаторы на обоих accessors — CS0274.

`protected` — часть public API: у него нет границы сборки, и член видит любой наследник. Если `public` класс не `sealed`, наследник из чужой сборки зависит от его `protected` членов, и сузить их доступ уже нельзя без breaking change. Поэтому новый тип начинают с `internal sealed` и открывают сознательно, а для иерархии внутри сборки берут `private protected`.

## Collections Behind a Property

Почему `order.Lines.Add(line)` обходит пересчёт `Total`, хотя у `Lines` нет setter?

Отсутствие setter запрещает заменить ссылку на список. Но вызывающий код получает сам список и может его менять.

```csharp
public sealed class Order
{
    public List<OrderLine> Lines { get; } = new();
    public decimal Total { get; private set; }
}
order.Lines.Add(line); // ❌ компилируется: setter не нужен, Total не пересчитан
```

Исправление: список private, наружу — интерфейс только для чтения, менять можно только через метод, который держит инвариант.

```csharp
public sealed class Order
{
    private readonly List<OrderLine> _lines = new();
    public IReadOnlyList<OrderLine> Lines => _lines;
    public decimal Total { get; private set; }
    public void AddLine(OrderLine line)
    {
        _lines.Add(line);
        Total += line.UnitPrice * line.Quantity; // Total всегда равен сумме строк
    }
}
```

`IReadOnlyList<T>` — интерфейс, а не обёртка. Cast не меняет runtime type объекта, поэтому приведение обратно к `List<T>` проходит:

```csharp
((List<OrderLine>)order.Lines).Add(line); // компилируется и работает: под интерфейсом тот же List
```

Защиты от намеренного cast нет, но случайный `order.Lines.Add` больше не компилируется.

`_lines.AsReadOnly()` возвращает `ReadOnlyCollection<T>` — обёртку над списком, за O(1). Cast к `List<T>` бросает `InvalidCastException`. Cast к `IList<T>` проходит, но `Add` через него бросает `NotSupportedException`. Обёртка — это view: она показывает изменения, сделанные в списке позже.

| | View (`_lines`, `AsReadOnly()`) | Copy (`_lines.ToArray()`) |
|---|---|---|
| Цена чтения | без копирования; `AsReadOnly()` — одна обёртка за O(1) | новая копия на каждое чтение |
| Видит изменения после чтения | да | нет, это snapshot |
| Вызывающий может испортить заказ | `_lines` — через cast; `AsReadOnly()` — нет | нет: меняет только свою копию |

View ничего не стоит, но вызывающий держит живой список (Pitfall 5). Copy даёт неизменный snapshot, но платите аллокацией на каждое чтение. Guideline советует отдавать такую копию методом, а не property: вызывающий считает property дешёвой, как поле.

EF Core по соглашению об именах находит `_lines` как backing field для `Lines`. По умолчанию EF работает с коллекцией через backing field, поэтому setter у `Lines` не нужен. Подробнее — в [[Entity Framework Core|EF Core]].

## Pitfalls & Trade-offs

1. **Дорогой getter.** Getter `Order.Customer` загружает клиента из БД. Endpoint отдаёт список из 100 заказов, сериализатор читает `Customer` у каждого, и в БД уходит 101 запрос. Это N+1: один запрос за список и ещё N, по одному на элемент. Компромисс: синтаксис property читается приятно; платите скрытым I/O, которого не видно в месте вызова. Исправление: метод `LoadCustomerAsync` или данные, загруженные заранее.
   ```csharp
   public Customer Customer => _db.Customers.Single(c => c.Id == CustomerId); // ❌ запрос к БД на каждое чтение
   ```
2. **`required` не значит «валидно».** Заказ из API приходит с `CustomerId = ""`, и компилятор этим доволен. EF Core при загрузке пишет в найденный backing field, а не через object initializer, поэтому `required` там не проверяется. Валидация остаётся на границе системы.
3. **`init` на изменяемом типе.** У `public List<string> Tags { get; init; }` нельзя заменить список, но `Tags.Add` работает. Два заказа, созданных из одного списка, делят его, и тег, добавленный одному, появится у второго. Исправление: `IReadOnlyList<T>` и копия при создании. Компромисс: получаете настоящую неизменяемость, платите копией.
   ```csharp
   public IReadOnlyList<string> Tags { get; init => field = [.. value]; } // своя копия при создании
   ```
4. **`protected` члены у `public` не-`sealed` класса.** Другая команда унаследовала ваш класс в своей сборке. Вы переименовали `protected` метод, и их код перестал собираться. Компромисс: расширяемость против свободы менять код.
5. **`IReadOnlyList<T>` — живой список.** Вызывающий перебирает `order.Lines` и внутри цикла вызывает `AddLine`. Изменение `List<T>` инвалидирует enumerator, и следующий `MoveNext` бросает `InvalidOperationException` с текстом «Collection was modified; enumeration operation may not execute.». `List<T>` не thread-safe: `AddLine` из другого потока во время перебора тоже ломает enumerator. Компромисс: view бесплатен, но живой; copy безопасен, но стоит аллокации.
   ```csharp
   foreach (var line in order.Lines)
       if (line.IsGift) order.AddLine(giftWrapLine); // ❌ InvalidOperationException на следующем MoveNext
   ```

## In Production

`OrdersApi` читает сообщение `PaymentCompleted` из очереди через System.Text.Json.

1. В классе сообщения было `public string? Status { get; set; }`.
2. Рефакторинг «для инкапсуляции» меняет его на `{ get; private set; }`, чтобы обработчик не мог перезаписать статус.
3. System.Text.Json использует non-public setter, только если property помечена `[JsonInclude]`. Атрибута нет, поэтому setter `Status` при десериализации не вызывается.
4. Значение `Status` из JSON до объекта не доходит, и `Status` остаётся `null`.
5. Обработчик видит `Status != "Completed"` и считает оплату незавершённой. Заказы остаются `Pending`.

```csharp
// ❌ BAD: без [JsonInclude] STJ не использует private setter, Status остаётся null
public string? Status { get; private set; }
// ✅ GOOD: STJ десериализует init как любой settable property
public string? Status { get; init; }
// ✅ GOOD (reflection): [JsonInclude] на property разрешает non-public accessor
[JsonInclude] public string? Status { get; private set; }
```

`init` System.Text.Json десериализует как обычный setter. `[JsonInclude]` ставят на property, а не на setter: атрибут применяется к property или полю. Если сервис использует source generation (`JsonSerializerContext`), то на .NET 10 и раньше private и protected accessors там не поддерживаются даже с `[JsonInclude]`; с .NET 11 поддерживаются, но только у property с `[JsonInclude]`. Надёжный фикс в обоих режимах — `init`.

Симптом: unit-тесты, которые создают сообщение в C#, зелёные, а после деплоя растёт число заказов в `Pending`. Урок: видимость setter — часть контракта сериализации. Тест сообщения десериализует настоящий JSON:

```csharp
var message = JsonSerializer.Deserialize<PaymentCompleted>("""{"Status":"Completed"}""")!;
Assert.Equal("Completed", message.Status); // упадёт на private set без [JsonInclude]
```

## Questions

> [!qard]- Чем property отличается от public поля, и почему не объявить поле?
> Property — пара методов `get_X` / `set_X`, у auto-property вокруг скрытого backing field. Вызывающий код вызывает методы, поэтому property нельзя передать как `ref` / `out` (CS0206).
> Доводы против поля: в property позже добавляют проверку без правки вызывающих, интерфейс объявляет property, но не поле, System.Text.Json пропускает поля, а design guidelines запрещают public и protected поля экземпляра.
> Замену полей `RenderTreeFrame` на properties Microsoft назвал binary-breaking: старые сборки могут бросить `MissingFieldException` до перекомпиляции. Цена property: каждое чтение — вызов метода, поэтому getter должен быть дешёвым.

> [!qard]- Чем отличаются `init`, `private set` и get-only property?
> Get-only присваивается в initializer или конструкторах типа. `init` — ещё в object initializer, `with` и конструкторе наследника, но только при создании; позже — CS8852. `private set` меняется в любой момент, но только внутри класса.
> `init` избавляет от конструктора с десятком параметров, `private set` нужен для изменений через методы вроде `Cancel()`.
> Все три защищают ссылку, а не объект: `List<T>` за `init` всё равно принимает `Add`.

> [!qard]- Что гарантирует `required`, а что нет?
> Гарантирует, что каждый object initializer присвоил значение, иначе CS9035. Не гарантирует, что значение валидно: `""` компилируется, `null` даёт только warning.
> System.Text.Json (.NET 7+) считает `required` обязательным в JSON и бросает `JsonException`, если поля нет. Бизнес-валидация всё равно нужна на границе.

> [!qard]- Что делает ключевое слово `field` в C# 14, и что может сломаться при переходе?
> Внутри accessor `field` — backing field, которое объявил компилятор. Можно написать тело setter с проверкой и оставить `get;` автоматическим, без ручного `_email`.
> Initializer такой property пишет прямо в поле и setter не вызывает.
> Если в классе уже есть член `field`, в accessors это слово теперь означает backing field (warning CS9258). К члену обращаются через `@field` или `this.field`.

> [!qard]- Какие уровни доступа есть в C#, и чем `protected internal` отличается от `private protected`?
> Шесть: `public`, `private`, `protected`, `internal` и два составных. `protected internal` — сборка **или** наследники в любой сборке; `private protected` (C# 7.2) — наследники **и** только в этой сборке.
> По умолчанию член класса `private`, тип верхнего уровня `internal`. Член не виден шире своего типа, а `[InternalsVisibleTo]` открывает `internal` явно названной сборке, например тестовой.
> Компромисс: `protected` у `public` не-`sealed` класса — часть public API, поэтому типы начинают с `internal sealed` и открывают сознательно.

> [!qard]- Как отдать наружу коллекцию заказа, чтобы её нельзя было изменить в обход инварианта?
> Private `List<OrderLine>`, наружу `IReadOnlyList<OrderLine>`, изменения только через `AddLine`, который пересчитывает `Total`.
> `IReadOnlyList` — интерфейс, cast обратно к `List<T>` проходит. `AsReadOnly()` — обёртка: cast к `List<T>` бросает `InvalidCastException`, `Add` через `IList<T>` — `NotSupportedException`.
> Оба варианта — view: без копирования, но вызывающий видит изменения и может получить «Collection was modified». Копия — snapshot ценой аллокации на каждое чтение, и её лучше отдавать методом.

## Related

- [[Programming/CSharp/index|C#]] — тема целиком и порядок чтения.
- [[Nullable Reference Types]] — CS8618, `null!` и `required`.
- [[Records]] — `init` у records и `with` expression.
- [[Classes and Structs]] — конструкторы и порядок инициализации.
- [[Value vs Reference Types]] — struct, возвращённый property, — это копия.
- [[Inheritance and Polymorphism]] — virtual и abstract properties, `override`.
- [[Interfaces vs Abstract Classes]] — модификаторы членов интерфейса.
- [[Collections Internals|Collections]] — `List<T>` и интерфейсы коллекций.
- [[Immutable Collections]] — `ImmutableArray<T>`, `FrozenSet<T>` как тип наружу.
- [[Source Generators]] — `file` types и сгенерированный код.
- [[Entity Framework Core|EF Core]] — backing fields и режимы доступа к полям.
- [[Arrays and Iterators]] — enumerator и `MoveNext`.

## References

- Microsoft Learn — Properties: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/properties
- Microsoft Learn — Automatically implemented properties: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/auto-implemented-properties
- Microsoft Learn — Property declaration errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/property-declaration-errors
- Microsoft Learn — Compiler Error CS0272: https://learn.microsoft.com/en-us/dotnet/csharp/misc/cs0272
- Microsoft Learn — ref modifier errors (CS0206): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/ref-modifiers-errors
- Microsoft Learn — Field design guidelines: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/field
- Microsoft Learn — interface keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/interface
- Microsoft Learn — Blazor: RenderTreeFrame readonly public fields have become properties: https://learn.microsoft.com/en-us/dotnet/core/compatibility/aspnet-core/5.0/blazor-rendertreeframe-fields-become-properties
- Microsoft Learn — Breaking changes (library guidance): https://learn.microsoft.com/en-us/dotnet/standard/library-guidance/breaking-changes
- Microsoft Learn — Constructors (initialization order): https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/constructors
- Microsoft Learn (archived, .NET Framework 4.0) — Choosing Between Properties and Methods: https://learn.microsoft.com/en-us/previous-versions/dotnet/netframework-4.0/ms229054(v=vs.100)
- Microsoft Learn — Property Design: https://learn.microsoft.com/en-us/dotnet/standard/design-guidelines/property
- Microsoft Learn — init keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/init
- C# 9 proposal — Init only setters: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-9.0/init.md
- Microsoft Learn — required modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/required
- C# 11 proposal — Required members: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-11.0/required-members.md
- Microsoft Learn — Nullable warnings: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/nullable-warnings
- Microsoft Learn — field keyword: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/field
- C# 14 proposal — field keyword: https://github.com/dotnet/csharplang/blob/main/proposals/csharp-14.0/field-keyword.md
- Microsoft Learn — What's new in C# 14: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-14
- Microsoft Learn — What's new in C# 13: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-13
- Microsoft Learn — C# version history: https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history
- Microsoft Learn — Accessibility levels: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/accessibility-levels
- Microsoft Learn — private protected: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/private-protected
- Microsoft Learn — Accessibility domain: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/accessibility-domain
- Microsoft Learn — Friend assemblies: https://learn.microsoft.com/en-us/dotnet/standard/assembly/friend-assemblies
- Microsoft Learn — Library change rules: https://learn.microsoft.com/en-us/dotnet/core/compatibility/library-change-rules
- Microsoft Learn — override modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/override
- Microsoft Learn — Casting and type conversions: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/casting-and-type-conversions
- Microsoft Learn — List<T>.AsReadOnly: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.asreadonly
- Microsoft Learn — ReadOnlyCollection<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.objectmodel.readonlycollection-1
- Microsoft Learn — IReadOnlyList<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.ireadonlylist-1
- Microsoft Learn — List<T>.GetEnumerator: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.getenumerator
- dotnet/runtime — Strings.resx (InvalidOperation\_EnumFailedVersion): https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/Resources/Strings.resx
- Microsoft Learn — EF Core backing fields: https://learn.microsoft.com/en-us/ef/core/modeling/backing-field
- Microsoft Learn — EF Core navigations: https://learn.microsoft.com/en-us/ef/core/modeling/relationships/navigations
- Microsoft Learn — System.Text.Json how-to: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/how-to
- Microsoft Learn — System.Text.Json include fields: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/fields
- Microsoft Learn — System.Text.Json required properties: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/required-properties
- Microsoft Learn — System.Text.Json deserialization: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/deserialization
- Microsoft Learn — System.Text.Json immutable types: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/immutability
- Microsoft Learn — JsonIncludeAttribute: https://learn.microsoft.com/en-us/dotnet/api/system.text.json.serialization.jsonincludeattribute
- Microsoft Learn — What's new in .NET 5: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-5
- Microsoft Learn — What's new in .NET 7: https://learn.microsoft.com/en-us/dotnet/core/whats-new/dotnet-7
- dotnet/runtime issue #29743 — private setters as opt-in: https://github.com/dotnet/runtime/issues/29743
- dotnet/runtime — DefaultJsonTypeInfoResolver.Helpers.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Metadata/DefaultJsonTypeInfoResolver.Helpers.cs
- dotnet/runtime — JsonPropertyInfo.cs: https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/src/System/Text/Json/Serialization/Metadata/JsonPropertyInfo.cs
- Microsoft Learn — Minimal API parameter binding: https://learn.microsoft.com/en-us/aspnet/core/fundamentals/minimal-apis/parameter-binding
