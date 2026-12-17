---
title: "Generics"
summary: "Generics дают один код для любого типа без приведений и boxing; для runtime List<Order> и List<int> — разные типы со своими static полями, а == на T и подстановка List<Order> вместо List<object> работают не так, как ожидаешь."
tags: [csharp, generics, variance, equality]
format: focused
status: in-progress
publish: true
order: 16
created: 2026-07-09
---

> [!summary]
> С generics класс или метод пишут один раз и используют с любым типом, не теряя проверку типов и не платя за boxing. Для runtime `List<Order>` и `List<int>` — разные настоящие типы: у каждого свои static поля, а value types получают свою копию кода. Внутри generic кода о `T` ничего не известно, поэтому `==` на `T` с `where T : class` сравнивает ссылки даже у строк. А `List<Order>` нельзя передать как `List<object>`, хотя `IEnumerable<Order>` как `IEnumerable<object>` можно.

## The Problem: One Code for Many Types

Список заказов, список платежей, список чисел — логика одна и та же: хранить, добавлять, перебирать. До generics (C# 2.0) такую логику писали один раз через `object`, потому что в `object` превращается что угодно. Так устроен старый `ArrayList`.

За универсальность платили дважды:

- **Ошибки всплывают в runtime.** В `ArrayList` заказов можно положить `Customer`, и компилятор промолчит. Упадёт уже приведение `(Order)list[0]` с `InvalidCastException`, и упадёт в проде.
- **Каждое число — объект в куче.** Чтобы положить `int` в `object`, runtime создаёт в куче отдельный объект и копирует туда число. Это boxing. Миллион чисел в `ArrayList` — миллион лишних объектов для GC.

Generics убирают обе проблемы. Вы пишете `List<T>`, где `T` — параметр типа, а при использовании подставляете конкретный тип: `List<Order>`, `List<int>`.

| | `ArrayList` | `List<int>` |
|---|---|---|
| Что хранит внутри | `object[]` | `int[]` |
| Положить строку в список чисел | компилируется, падает потом | ошибка компиляции |
| Добавить число | boxing: новый объект в куче | число пишется прямо в массив |
| Достать число | приведение `(int)` и unboxing | ничего не нужно, тип известен |

## Generic Types Are Real Types at Runtime

В Java generics существуют только для компилятора: после компиляции `T` стирается, и в runtime все списки — один и тот же класс, внутри которого лежат `Object`. Это называют type erasure. В .NET иначе: `List<Order>` и `List<int>` для runtime — два разных настоящих типа. Поэтому внутри generic метода работает `typeof(T)`, а reflection видит, что перед ним список именно заказов.

Тип с подставленным аргументом, как `List<Order>`, называют closed generic type, а заготовку `List<>` без аргумента — open generic type. Объект можно создать только у closed. Open type встречается там, где нужна заготовка на все `T` сразу, например при регистрации в DI: `services.AddScoped(typeof(IRepository<>), typeof(Repository<>))`.

Машинный код для generic кода JIT обычно создаёт, когда тот впервые используется с конкретным типом. Держать отдельную копию на каждый `T` дорого, поэтому runtime экономит:

```text
List<Order>, List<Customer>, List<string>  ──▶ одна общая копия машинного кода
List<int>                                  ──▶ своя копия
List<decimal>                              ──▶ своя копия
```

Для reference types код общий: в списке лежат ссылки, а ссылка на `Order` и ссылка на `Customer` — адреса одного размера, и машинному коду всё равно, на что они указывают. Value types лежат в массиве целиком, а `int` и `decimal` разного размера, поэтому каждый value type получает свою копию кода. Зато без boxing. Общая копия при этом всё равно знает, какой `T` подставлен: runtime передаёт ей реальный тип отдельно, поэтому `typeof(T)` и в ней возвращает `Order` или `Customer`.

## Static Fields Are Separate for Each T

Раз `Repository<Order>` и `Repository<Payment>` — разные типы, у каждого свой набор static полей и свой static constructor. Машинный код у них может быть общим, а static данные — никогда.

Отсюда ловушка. Платёжный провайдер разрешает не больше 10 одновременных запросов, и generic клиент `ProviderClient<TRequest>` держит этот лимит в static семафоре на 10 мест:

```text
ProviderClient<CardRequest>    ──▶ свой static семафор на 10
ProviderClient<RefundRequest>  ──▶ свой static семафор на 10
                                   провайдер получает до 20 запросов
```

Так же `lock` по static полю generic класса не мешает двум разным `T` работать одновременно. Общее состояние держат в обычном, не generic классе.

Отсюда же полезный приём — кэш на тип. Если у static класса `SchemaCache<T>` есть static поле со списком свойств `T`, runtime заполнит его один раз для каждого `T`. Дальше это обычное чтение поля, без словаря и поиска по ключу: ключом служит сам тип.

## Inside Generic Code, T Is Unknown

Когда компилятор проверяет тело generic метода, он не знает, что подставят вместо `T`: заказ, число или строку. Поэтому с `T` можно делать только то, что умеет любой тип, то есть вызывать методы `object`: `Equals`, `GetHashCode`, `ToString`. Обратиться к `item.Id` нельзя: вдруг `T` — это `int`.

Ограничение `where` — обещание компилятору, каким будет `T`. Вызывающий код может подставить только подходящий тип, а внутри метода взамен открываются новые возможности:

| Что пишем | Что обещаем про `T` | Что можно внутри |
|---|---|---|
| `where T : Entity` | наследник `Entity` (так же с интерфейсом) | обращаться к членам `Entity`, например `item.Id` |
| `where T : class` | reference type | присвоить `null`, использовать `as` |
| `where T : new()` | есть public конструктор без параметров | создавать объект: `new T()` |

`new()` не умеет передавать аргументы. Если `Order` нужно создать с Id клиента, метод принимает фабрику — делегат `Func<Guid, T>`, который создаст объект.

Ограничение проверяется в месте вызова, но не входит в сигнатуру метода. Поэтому перегрузить метод одним только ограничением нельзя: два метода `Save<T>`, которые отличаются только `where T : class` и `where T : struct`, для компилятора одинаковые, и это ошибка компиляции.

## Comparing Two Values of T

Сервис платежей защищается от повторов: клиент шлёт ключ идемпотентности, и второй запрос с тем же ключом не должен списать деньги ещё раз. Проверку написали generic, «для любых ключей», и сравнивали ключи через `k == key`. Без ограничения это не компилировалось: у произвольного `T`, например у struct, оператора `==` может не быть вовсе. Поэтому добавили `where TKey : class`. Код собрался, а в проде повторный запрос списал деньги второй раз. Unit-тест при этом проходил случайно: он передавал литералы `"key-1"`, а одинаковые литералы в одной сборке — один и тот же объект.

В проде ключ каждого запроса — новая строка, прочитанная из HTTP-заголовка. Две строки с одинаковым текстом — два разных объекта в куче. Сравнили же их адреса, и вот почему:

| | Когда выбирается | Что сравнит у двух строк `"key-1"` |
|---|---|---|
| `k == key` | один раз, при компиляции helper-а | адреса: про `TKey` известно только «какой-то reference type» |
| `EqualityComparer<TKey>.Default.Equals(k, key)` | при выполнении, по реальному типу | текст: вызывается `Equals` самого `string` |

Оператор `==` — это статический метод, и компилятор выбирает его по тому, что знает о типе в момент компиляции. Для «какого-то reference type» подходит только сравнение адресов, а перегруженный `==` у `string` компилятор там не видит. `Equals` же виртуальный: какой из них вызвать, решает реальный объект во время выполнения.

Правило: в generic коде `==` на `T` не пишут, а сравнивают через `EqualityComparer<T>.Default`. Простой `k.Equals(key)` тоже вызвал бы `Equals` реального типа, но упал бы с `NullReferenceException`, если `k` равен `null`, а comparer обрабатывает `null` сам.

```csharp
_recent.Any(k => k == key);                                       // ❌ сравнивает адреса
_recent.Any(k => EqualityComparer<TKey>.Default.Equals(k, key));  // ✅ Equals реального типа
```

## A List of Orders Is Not a List of Objects

Метод печати принимает `List<object>`, а у вас `List<Order>`. Каждый `Order` — это `object`, но передать список компилятор не даст.

Причина в записи. Если бы `List<Order>` можно было передать как `List<object>`, метод мог бы сделать `list.Add(new Customer())`, и в списке заказов оказался бы клиент. Компилятор запрещает это заранее.

Массивы появились в .NET раньше generics, и такую подстановку разрешают без проверки компилятора. `object[] items = new Order[1];` компилируется, а `items[0] = new Customer();` падает уже в runtime с `ArrayTypeMismatchException`. Ровно та ошибка, от которой компилятор бережёт `List<T>`, здесь всплывает при выполнении.

Чтобы список заказов проходил, метод печати объявляют с `IEnumerable<object>`. `IEnumerable` только отдаёт элементы, добавить в него ничего нельзя. Поэтому вместо `IEnumerable<object>` можно передать `IEnumerable<Order>`: всё, что из него достанут, и так `object`. Это называют covariance, и в объявлении такой параметр помечают `out T`: `IEnumerable<out T>`, `IReadOnlyList<out T>`.

Covariance бывает только у интерфейсов и делегатов, у классов её нет. Поэтому `List<T>` так не умеет, и методы принимают `IEnumerable<T>` или `IReadOnlyList<T>`, а не `List<T>`.

## Contravariance Works the Other Way

Есть логгер, который пишет в лог любой объект: `Action<object>`. Метод ждёт обработчик заказов `Action<Order>`. Передать логгер можно.

`Action` только принимает `T` и ничего не отдаёт. Кто умеет принять любой `object`, тот справится и с `Order`. Поэтому стрелка подстановки здесь развёрнута:

```text
Order               →  object                обычное наследование
IEnumerable<Order>  →  IEnumerable<object>   в ту же сторону: out T, covariance
Action<object>      →  Action<Order>         в обратную сторону: in T, contravariance
```

| Тип | Что делает с `T` | Что можно подставить |
|---|---|---|
| `List<T>` | и отдаёт, и принимает | только точно такой же: `List<Order>` (invariance) |
| `IEnumerable<out T>` | только отдаёт | `IEnumerable<Order>` туда, где ждут `IEnumerable<object>` |
| `Action<in T>` | только принимает | `Action<object>` туда, где ждут `Action<Order>` |

Обе подстановки вместе называют variance, и работает она только для reference types. `List<int>` не подставится как `IEnumerable<object>`: `Order` как `object` — это та же ссылка, а `int` как `object` требует boxing, нового объекта на каждый элемент.

## Key Takeaways

- Generics дают один код для любого типа с проверкой компилятора и без boxing, в отличие от `object` и `ArrayList`.
- В .NET нет type erasure: `List<Order>` и `List<int>` — разные настоящие типы, `typeof(T)` работает.
- Reference types делят одну копию машинного кода, каждый value type получает свою.
- Static поля свои у каждого `T`: лимит или `lock` в generic классе не общий. Зато так делают кэш на тип.
- Внутри generic кода о `T` известно только то, что обещано в `where`; ограничения не входят в сигнатуру.
- `==` на `T` не пишут: с `where T : class` он сравнивает адреса даже у строк. Сравнивают через `EqualityComparer<T>.Default`.
- `List<Order>` нельзя передать как `List<object>`, а `IEnumerable<Order>` как `IEnumerable<object>` можно: он только отдаёт `T` (covariance, `out`). Тип, который только принимает `T`, подставляется наоборот (contravariance, `in`).
- Variance работает только у интерфейсов и делегатов и только для reference types; массивы ковариантны без проверки компилятора и падают в runtime.

## Questions

> [!qard]- Зачем generics, если можно хранить всё как `object`?
> С `object` ошибки типов всплывают в runtime как `InvalidCastException`, а каждый value type проходит boxing и становится объектом в куче. Generics проверяют типы при компиляции и хранят value types как есть.

> [!qard]- Чем generics в .NET отличаются от Java?
> В Java `T` стирается после компиляции (type erasure). В .NET `List<Order>` и `List<int>` — разные типы в runtime, поэтому `typeof(T)` и reflection видят реальный тип.

> [!qard]- Как runtime исполняет `List<int>` и `List<Order>`?
> Все reference types делят одну копию машинного кода: ссылки одного размера. Каждый value type получает свою копию, зато без boxing.

> [!qard]- Общее ли static поле у `Repository<Order>` и `Repository<Payment>`?
> Нет. Это разные типы, у каждого свои static поля и свой static constructor. Поэтому static семафор или `lock` в generic классе не общие для разных `T`.

> [!qard]- Что дают ограничения `where`?
> Без `where` о `T` известны только методы `object`. Ограничение обещает, каким будет `T`, и взамен открывает внутри его члены, `null` или `new T()`.

> [!qard]- Можно ли перегрузить метод только по ограничению?
> Нет. Ограничения не входят в сигнатуру, поэтому `Save<T>` с `where T : class` и с `where T : struct` — один и тот же метод, ошибка компиляции.

> [!qard]- Почему `==` на `T` в generic коде опасен?
> Без `where` он не компилируется. С `where T : class` компилируется, но сравнивает ссылки даже для `string`: оператор выбран при компиляции generic кода. Сравнивают через `EqualityComparer<T>.Default.Equals`.

> [!qard]- Почему `List<Order>` нельзя передать как `List<object>`, а `IEnumerable<Order>` как `IEnumerable<object>` можно?
> Через `List<object>` в список заказов можно было бы добавить `Customer`. `IEnumerable<out T>` только отдаёт элементы, записать в него нельзя, поэтому covariance безопасна.

> [!qard]- Почему `Action<object>` можно передать туда, где ждут `Action<Order>`?
> `Action` только принимает `T`: кто умеет обработать любой `object`, обработает и `Order`. Это contravariance, параметр помечен `in T`.

> [!qard]- Почему `IEnumerable<int>` не подставляется как `IEnumerable<object>`?
> Variance работает только для reference types: `Order` как `object` — та же ссылка. `int` как `object` требует boxing, нового объекта на каждый элемент.

## References

- [Generic classes and methods — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/types/generics)
- [Generics in the runtime — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/generics-in-the-run-time)
- [Constraints on type parameters — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/generics/constraints-on-type-parameters)
- [Covariance and contravariance in generics — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/generics/covariance-and-contravariance)
- [EqualityComparer<T>.Default — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.equalitycomparer-1.default)
- [Boxing and unboxing — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/programming-guide/types/boxing-and-unboxing)
- [The history of C# — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/whats-new/csharp-version-history)
- [C# standard: Classes (static fields in generic classes) — dotnet/csharpstandard](https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/classes.md)
- [C# standard: Basic concepts (signatures) — dotnet/csharpstandard](https://github.com/dotnet/csharpstandard/blob/standard-v7/standard/basic-concepts.md)
- [C# specification: Arrays (array covariance) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/language-specification/arrays)
