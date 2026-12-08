---
publish: true
title: Properties and Access Modifiers
created: 2026-12-06
modified: 2026-12-08T15:29:43.157Z
published: 2026-12-08T15:29:43.157Z
tags:
  - csharp
  - properties
  - encapsulation
  - api-design
summary: Что компилятор генерирует для auto-property, что гарантируют init и required и чего не гарантируют, ключевое слово field из C# 14, правила уровней доступа и как отдать коллекцию наружу, не сломав инвариант.
status: done
order: 10
prereqs:
  - "[[CSharp Fundamentals]]"
---

> [!summary]
> Основы (property — это методы `get_`/`set_`, почему не public поле, `private set` / `init` / `required`, шесть уровней доступа) — в hub [[CSharp Fundamentals|C# Fundamentals]].
> Эта заметка идёт глубже: что такое auto-property на самом деле, что `init` и `required` гарантируют и чего нет, ключевое слово `field`, правила уровней доступа и как отдать коллекцию, не потеряв инвариант.
> Многие ошибки здесь не бросают исключений: заказ с неверной суммой или сообщение без статуса проходят тесты и всплывают в проде.

## Auto-Properties and Accessors

Чем `public DateTimeOffset ExpiresAt => ...` отличается от `public DateTimeOffset ExpiresAt { get; } = ...`?

Auto-property — property без тел accessors: `{ get; set; }`. Компилятор сам объявляет backing field — скрытое private поле, где реально лежит значение, — и сам пишет тела accessors. Достучаться до этого поля могут только accessors.

Accessors компилируются в методы `get_Total` и `set_Total`. Чтение `order.Total` выглядит как чтение поля, но это вызов метода. Отсюда следствия:

- property нельзя передать как `ref` или `out`: это не место в памяти, а метод, который возвращает значение. Ошибка CS0206, исправление — сначала скопировать значение в локальную переменную.
- System.Text.Json по умолчанию сериализует все public properties (поля пропускает), то есть при сериализации вызывает каждый public getter. Дорогой getter становится дорогой сериализацией (Pitfall 1).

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

Когда property, а когда метод? Старый guideline (Framework Design Guidelines для .NET Framework 4.0, страница теперь в архиве) говорит: методы — это действия, properties — данные. Метод вместо property нужен, если операция на порядки медленнее записи в поле, возвращает разный результат при каждом вызове, имеет заметный side effect или возвращает копию внутреннего состояния. Актуальная страница Property Design говорит то же короче: getter — простая операция, а getter, который может бросить исключение, лучше переделать в метод.

Поэтому `GetTotalAsync()` и `CalculateShipping()` — методы: первый ходит в БД, второй — тяжёлый расчёт, на порядки медленнее чтения поля.

## init and required

Как сделать так, чтобы `Order` нельзя было создать без `CustomerId` и нельзя было поменять после создания?

`init` (C# 9, вышел с .NET 5) — setter, который работает, только пока объект создаётся. Присвоить `init` property можно в object initializer, в initializer `with` expression, в конструкторе этого типа или наследника (через `this` или `base`), внутри другого `init` accessor и в named arguments атрибута; внутри lambda и local function — нельзя. Присваивание в любом другом месте — ошибка CS8852.

| | `{ get; }` | `{ get; init; }` | `{ get; private set; }` |
|---|---|---|---|
| Кто присваивает | только конструкторы типа | object initializer, `with`, конструкторы | любой код внутри класса |
| Когда | при создании | при создании | в любой момент |
| Нужен конструктор | да | нет | нет |

`init` защищает только ссылку, а не объект за ней. У `init` property типа `List<OrderLine>` нельзя заменить список, но `Add` работает (см. Collections Behind a Property).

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

`required` проверяет, что значение присвоили, а не какое. `CustomerId = ""` компилируется. `null` в non-nullable `string` даёт только warning, ошибкой будет лишь отсутствие присваивания. Сам required member и его setter должны быть видны не меньше, чем тип (CS9032).

Конструктор, который задаёт все required members, помечают `[SetsRequiredMembers]` из `System.Diagnostics.CodeAnalysis`. Тогда вызывающему коду object initializer не нужен. Компилятор не проверяет, что конструктор правда всё задал: атрибут просто выключает проверку. Если атрибут врёт, property останется со значением по умолчанию.

Связь с [[Nullable Reference Types]]. Non-nullable property без initializer даёт warning CS8618: к выходу из конструктора там должно быть не-`null` значение. Раньше его глушили через . Required member в конце конструктора не проверяется, поэтому CS8618 к нему не относится. Обязанность задать значение переходит к вызывающему коду, и компилятор проверяет её в каждом object initializer.

System.Text.Json (.NET 7+) считает C# `required` обязательным полем JSON, так же как `[JsonRequired]`. Нет поля в теле — `Deserialize` бросает `JsonException`. В minimal API ошибка десериализации тела превращается в HTTP 400, а не в объект с тихим default.

## The field Keyword

Как добавить проверку в setter auto-property, не объявляя руками приватное поле `_customerEmail`?

До C# 14 одна строка логики в setter превращала auto-property в полную: нужно объявить поле и написать оба accessors. У класса появляются два имени для одного значения. Любой другой метод может записать `_customerEmail` напрямую и обойти проверку.

C# 14 (.NET 10) добавил контекстное ключевое слово `field`: внутри accessor оно означает backing field, которое объявил компилятор. Один accessor получает тело, второй остаётся `get;`, и компилятор генерирует его как у auto-property.

```csharp
// field — скрытое backing field, которое объявил компилятор
public string CustomerEmail { get; set => field = value.Trim().ToLowerInvariant(); }
```

Другие методы класса до backing field не достают: `field` виден только внутри accessors. Поэтому проверка живёт в одном месте, с одним исключением — initializer.

Initializer на такой property (`{ get; set => ...; } = "..."`) пишет прямо в backing field и setter не вызывает. Причина: initializers выполняются до конструкторов базового класса, и вызвать setter в этот момент нельзя. Значение из initializer не пройдёт через `Trim().ToLowerInvariant()`.

Переход на C# 14 может сломать класс, где уже есть член с именем `field`. Внутри accessors `field` теперь означает backing field, а компилятор выдаёт warning CS9258. Чтобы обратиться к своему члену, пишут `@field` или `this.field`, или переименовывают его.

## Access Levels in Practice

Какой доступ у класса и его членов без модификатора, и почему `public` метод `internal` класса не виден из другой сборки?

| Что объявлено | Доступ по умолчанию |
|---|---|
| Тип верхнего уровня | `internal` (разрешены только `internal` и `public`) |
| Член `class`, `struct`, `record` | `private` |
| Тип, вложенный в `class` или `struct` | `private`: вложенный тип — тоже член |
| Член `interface` или `enum` | `public` |

Accessibility domain — область кода, откуда член виден. Член никогда не виден шире, чем содержащий его тип. Поэтому `public` метод у `internal sealed class OrderPricing` из другой сборки недоступен: домен метода обрезан доменом типа.

Модификатор на accessor. Уровень property — это уровень по умолчанию для обоих accessors, и только один из них может от него отличаться. Модификатор accessor должен быть строже, чем у property. Компилятор ловит нарушения: CS0273 — модификатор не строже property, CS0274 — модификаторы на обоих accessors, CS0276 — модификатор есть, но у property нет пары `get` и `set`.

Логика простая: property задаёт внешнюю границу, а accessor может её только сузить. Язык разрешает и `{ private get; set; }`, но design guidelines запрещают setter шире getter и set-only properties.

`protected` — часть public API. У `protected` нет границы сборки: член видит любой наследник. Если `public` класс не `sealed`, наследник из чужой сборки зависит от его `protected` членов, и менять их уже нельзя. Поэтому новый тип начинают с `internal sealed` и открывают сознательно. Для иерархии внутри одной сборки есть `private protected` (C# 7.2): член видят только наследники из этой же сборки.

`file` (C# 11) — модификатор только для типа верхнего уровня: тип виден только в своём исходном файле. Его используют source generators, чтобы сгенерированные типы не конфликтовали по именам. С другими модификаторами доступа он не сочетается.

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

Эту же дыру описывает документация EF Core. Защиты от намеренного cast нет, но случайный `order.Lines.Add` больше не компилируется.

`_lines.AsReadOnly()` возвращает `ReadOnlyCollection<T>` — обёртку над списком, за O(1). Cast к `List<T>` бросает `InvalidCastException`. Cast к `IList<T>` проходит, но `Add` через него бросает `NotSupportedException`. Обёртка — это view: она показывает изменения, сделанные в списке позже.

| | View (`_lines`, `AsReadOnly()`) | Copy (`_lines.ToArray()`) |
|---|---|---|
| Цена чтения | без копирования; `AsReadOnly()` — одна обёртка за O(1) | новая копия на каждое чтение |
| Видит изменения после чтения | да | нет, это snapshot |
| Вызывающий может испортить заказ | `_lines` — через cast; `AsReadOnly()` — нет | нет: меняет только свою копию |

View ничего не стоит, но вызывающий держит живой список (Pitfall 5). Copy даёт неизменный snapshot, но платите аллокацией на каждое чтение. Guideline советует отдавать такую копию методом, а не property: вызывающий считает property дешёвой, как поле.

EF Core находит backing field по соглашению об именах. Шаблонов пять, по приоритету: `<camelCase>`, `_<camelCase>`, `_<PropertyName>`, `m_<camelCase>`, `m_<PropertyName>`. `_lines` для `Lines` подходит под второй. Collection navigation не нужен setter: EF по умолчанию работает с коллекцией через backing field. Подробнее — в [[Entity Framework Core|EF Core]].

## Pitfalls & Trade-offs

1. **Дорогой getter.** Getter `Order.Customer` загружает клиента из БД. Endpoint отдаёт список заказов, System.Text.Json вызывает каждый public getter, и на каждый заказ уходит отдельный запрос. Это N+1: один запрос за список и ещё N, по одному на элемент. Компромисс: синтаксис property читается приятно; платите скрытым I/O, которого не видно в месте вызова. Исправление: метод `LoadCustomerAsync` или данные, загруженные заранее.
   ```csharp
   public Customer Customer => _db.Customers.Single(c => c.Id == CustomerId); // ❌ запрос к БД на каждое чтение
   ```
2. **`required` не значит «валидно».** `required` проверяет присваивание в C# коде, а не значение: `CustomerId = ""` компилируется, `null` даёт только warning. `[SetsRequiredMembers]` может соврать, компилятор это не проверяет. EF Core при загрузке пишет в найденный backing field, а не через object initializer, поэтому `required` там не проверяется. Валидация остаётся на границе системы.
3. **`init` на изменяемом типе.** У `public List<string> Tags { get; init; }` нельзя заменить список, но `Tags.Add` работает. Два заказа, созданных из одного списка, делят его, и тег, добавленный одному, появится у второго. Исправление: `IReadOnlyList<T>` и копия при создании. Компромисс: получаете настоящую неизменяемость, платите копией.
   ```csharp
   public IReadOnlyList<string> Tags { get; init => field = [.. value]; } // своя копия при создании
   ```
4. **`protected` члены у `public` не-`sealed` класса.** Любой наследник в чужой сборке видит их и от них зависит. Переименовали `protected` метод — сломали код другой команды. Компромисс: расширяемость против свободы менять код. По умолчанию — `internal sealed`, для иерархии внутри сборки — `private protected`.
5. **`IReadOnlyList<T>` — живой список.** Вызывающий перебирает `order.Lines` и внутри цикла вызывает `AddLine`. Изменение `List<T>` инвалидирует enumerator, и следующий `MoveNext` бросает `InvalidOperationException` с текстом «Collection was modified; enumeration operation may not execute.». Если перебор идёт в фоновой задаче, а `AddLine` в другом потоке, перебор может бросить то же исключение или прочитать несогласованные данные: перебор коллекции не thread-safe. Компромисс: view бесплатен, но живой; copy безопасен, но стоит аллокации.
   ```csharp
   foreach (var line in order.Lines)
       if (line.IsGift) order.AddLine(giftWrapLine); // ❌ InvalidOperationException на следующем MoveNext
   ```

## In Production

`OrdersApi` читает сообщение `PaymentCompleted` из очереди через System.Text.Json.

1. В классе сообщения было `public string? Status { get; set; }`.
2. Рефакторинг «для инкапсуляции» меняет его на `{ get; private set; }`, чтобы обработчик не мог перезаписать статус.
3. По умолчанию System.Text.Json не использует non-public setter. Property остаётся в контракте, потому что getter public, но setter у неё в контракте нет.
4. Значение `Status` из JSON до объекта не доходит, и `Status` остаётся `null`. В текущем коде runtime этот путь просто пропускает значение и ничего не бросает.
5. Обработчик видит `Status != "Completed"` и считает оплату незавершённой. Заказы остаются `Pending`.

```csharp
// ❌ BAD: STJ не вызывает private setter, Status всегда null
public string? Status { get; private set; }
// ✅ GOOD: STJ десериализует init как любой settable property
public string? Status { get; init; }
// ✅ GOOD (reflection): [JsonInclude] на property разрешает non-public accessors
[JsonInclude] public string? Status { get; private set; }
```

`init` System.Text.Json десериализует как обычный setter. `[JsonInclude]` ставят на property, а не на setter: атрибут применяется к property или полю. Если сервис использует source generation (`JsonSerializerContext`) на .NET 10 или раньше, private accessors там не поддерживаются даже с `[JsonInclude]` (поддержка есть с .NET 11). Там надёжный фикс — `init`.

Симптом: в логах нет исключений, unit-тесты, которые создают сообщение в C#, зелёные, а после деплоя растёт число заказов в `Pending`. Урок: видимость setter — часть контракта сериализации. Тест сообщения десериализует настоящий JSON:

```csharp
var message = JsonSerializer.Deserialize<PaymentCompleted>("""{"Status":"Completed"}""")!;
Assert.Equal("Completed", message.Status); // упадёт на private set
```

## Questions

> [!qard]- Чем property отличается от public поля на уровне IL, и что из этого следует?
> Property — пара методов `get_X` / `set_X`, у auto-property вокруг скрытого backing field. Скомпилированный код вызывающего вызывает методы, а не читает поле.
> Следствия: property нельзя передать как `ref` / `out` (CS0206), а System.Text.Json по умолчанию сериализует properties и пропускает поля.
> Цена: каждое чтение — вызов метода, поэтому getter должен быть дешёвым, без I/O и side effects.

> [!qard]- Чем отличаются `init`, `private set` и get-only property?
> Get-only присваивается только в конструкторах типа. `init` — ещё в object initializer, `with` и конструкторе наследника, но только при создании; позже — CS8852. `private set` меняется в любой момент, но только внутри класса.
> `init` избавляет от конструктора с десятком параметров, `private set` нужен для изменений через методы вроде `Cancel()`.
> Все три защищают ссылку, а не объект: `List<T>` за `init` всё равно принимает `Add`.

> [!qard]- Что гарантирует `required`, а что нет?
> Гарантирует, что каждый object initializer присвоил значение, иначе CS9035. Не гарантирует, что значение валидно: `""` компилируется, `null` даёт только warning.
> Конструктор с `[SetsRequiredMembers]` снимает проверку, и компилятор не проверяет, что он правда всё задал.
> System.Text.Json (.NET 7+) считает `required` обязательным в JSON и бросает `JsonException`, если поля нет. Бизнес-валидация всё равно нужна на границе.

> [!qard]- Что делает ключевое слово `field` в C# 14, и что может сломаться при переходе?
> Внутри accessor `field` — backing field, которое объявил компилятор. Можно написать тело setter с проверкой и оставить `get;` автоматическим, без ручного `_email`.
> Initializer такой property пишет прямо в поле и setter не вызывает.
> Если в классе уже есть член `field`, в accessors это слово теперь означает backing field (warning CS9258). К члену обращаются через `@field` или `this.field`.

> [!qard]- Почему `public` метод `internal` класса не виден из другой сборки, и какие правила у модификаторов на accessors?
> Член никогда не виден шире содержащего типа: accessibility domain метода обрезан доменом `internal` класса.
> Модификатор accessor может только сузить доступ property (CS0273), только на одном accessor (CS0274) и только если есть и `get`, и `set` (CS0276).
> `protected` на `public` не-`sealed` классе — часть public API, поэтому типы начинают с `internal sealed`, а для иерархии внутри сборки берут `private protected`.

> [!qard]- Как отдать наружу коллекцию заказа, чтобы её нельзя было изменить в обход инварианта?
> Private `List<OrderLine>`, наружу `IReadOnlyList<OrderLine>`, изменения только через `AddLine`, который пересчитывает `Total`.
> `IReadOnlyList` — интерфейс, cast обратно к `List<T>` проходит. `AsReadOnly()` — обёртка: cast к `List<T>` бросает `InvalidCastException`, `Add` через `IList<T>` — `NotSupportedException`.
> Оба варианта — view: без копирования, но вызывающий видит изменения и может получить «Collection was modified». Копия — snapshot ценой аллокации на каждое чтение, и её лучше отдавать методом.

## Related

- [[CSharp Fundamentals|C# Fundamentals]] — hub: property как методы, варианты setter, шесть уровней доступа, `InternalsVisibleTo`.
- [[Nullable Reference Types]] — CS8618, `null!` и `required`.
- [[Records]] — `init` у records и `with` expression.
- [[Classes and Structs]] — конструкторы и порядок инициализации.
- [[Value vs Reference Types]] — struct, возвращённый property, — это копия.
- [[Inheritance and Polymorphism]] — virtual и abstract properties, `override`.
- [[Interfaces vs Abstract Classes]] — модификаторы членов интерфейса.
- [[Collections Internals|Collections]] — `ImmutableArray<T>`, `FrozenSet<T>` как тип наружу.
- [[Entity Framework Core|EF Core]] — backing fields и режимы доступа к полям.
- [[Arrays and Iterators]] — enumerator и `MoveNext`.

## References

- Microsoft Learn — Properties: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/properties
- Microsoft Learn — Automatically implemented properties: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/classes-and-structs/auto-implemented-properties
- Microsoft Learn — Property declaration errors: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/property-declaration-errors
- Microsoft Learn — ref modifier errors (CS0206): https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/ref-modifiers-errors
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
- Microsoft Learn — Accessibility domain: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/accessibility-domain
- Microsoft Learn — file modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/file
- Microsoft Learn — override modifier: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/keywords/override
- Microsoft Learn — Casting and type conversions: https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/casting-and-type-conversions
- Microsoft Learn — List<T>.AsReadOnly: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.asreadonly
- Microsoft Learn — ReadOnlyCollection<T>: https://learn.microsoft.com/en-us/dotnet/api/system.collections.objectmodel.readonlycollection-1
- Microsoft Learn — List<T>.GetEnumerator: https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.list-1.getenumerator
- dotnet/runtime — Strings.resx (InvalidOperation\_EnumFailedVersion): https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/Resources/Strings.resx
- Microsoft Learn — EF Core backing fields: https://learn.microsoft.com/en-us/ef/core/modeling/backing-field
- Microsoft Learn — EF Core navigations: https://learn.microsoft.com/en-us/ef/core/modeling/relationships/navigations
- Microsoft Learn — System.Text.Json how-to: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/how-to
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
