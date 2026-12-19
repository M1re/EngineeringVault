---
publish: true
title: Memory Leaks
created: 2026-07-09
modified: 2026-12-19T12:19:33.881Z
published: 2026-12-19T12:19:33.881Z
tags:
  - memory-leaks
  - memory-management
  - garbage-collection
  - diagnostics
summary: "Утечка памяти в .NET — ненужный объект, до которого GC всё ещё доходит по ссылкам: его держат событие, static кэш или запущенный timer. Ищут её по цепочке ссылок от корня, а не по самому большому типу."
format: focused
status: in-progress
order: 7
---

> [!summary]
> Утечка памяти в .NET — это объект, который больше не нужен, но до которого GC всё ещё доходит по ссылкам. Почти всегда его держит что-то долгоживущее: событие singleton-а, static кэш или запущенный timer. Ищут утечку по цепочке ссылок от корня, а не по самому большому типу.

## Managed Memory Leaks

GC освобождает только те объекты, до которых нельзя дойти по ссылкам. Нужен объект программе или нет, он не знает. Поэтому утечка в .NET выглядит так: объект уже никому не нужен, но цепочка ссылок до него всё ещё есть.

Простейший пример — аудит заказов, который сложили в static список:

```csharp
public static class OrderAudit
{
    private static readonly List<Order> _orders = new();

    public static void Record(Order order) => _orders.Add(order); // ❌ никто не удаляет
}
```

Каждый запрос добавляет заказ, и ни один из них GC уже не соберёт. Сборка мусора начинает обход с GC roots — ссылок, которые держит сам runtime: static поля, локальные переменные выполняющихся методов. Всё, до чего можно дойти от корня, считается живым.

```mermaid
flowchart LR
    R["static поле _orders"] --> L["список заказов"]
    L --> O1["Order #1"]
    L --> O2["Order #2"]
    L --> ON["Order #50 000"]
    X["Order без ссылок"] -.-> G["соберёт GC"]
```

Отсюда главное правило: утечку почти всегда создаёт долгоживущий объект, который держит ссылку на короткоживущий. GC здесь ни при чём, он честно сохраняет всё, что достижимо.

Объекты, пережившие несколько сборок, оседают в gen 2. Она растёт, а каждой сборке gen 2 приходится обходить всё больше живых объектов. В конце процесс получает `OutOfMemoryException` или оркестратор убивает контейнер по лимиту памяти.

## Event Subscriptions

Подписка на событие кладёт ссылку на подписчика внутрь publisher — объекта, который вызывает событие. Событие — это поле с делегатом, а делегат помнит не только метод, но и объект, на котором его вызывать.

Например, курсы валют приходят в singleton `PriceFeed`, а каждая открытая страница создаёт свой `PriceWidget` и подписывается:

```csharp
public sealed class PriceWidget
{
    public PriceWidget(PriceFeed feed)
    {
        feed.PriceChanged += OnPriceChanged; // feed теперь держит этот widget
    }

    private void OnPriceChanged(object? sender, PriceEventArgs e) { /* ... */ }
}
```

Страницу закрыли, widget больше не нужен. Но `PriceFeed` живёт весь процесс и держит его через список делегатов события:

```mermaid
flowchart LR
    F["PriceFeed singleton"] --> E["событие PriceChanged"]
    E --> W1["PriceWidget #1"]
    E --> W2["PriceWidget #2"]
    E --> WN["PriceWidget #9 000"]
```

Важно направление. Утекает подписчик, и только если publisher живёт дольше него. Например, форма подписана на свою же кнопку. Кнопка живёт столько же, сколько форма, поэтому они умирают вместе, и отписка не обязательна. Static событие живёт весь процесс, поэтому держит своих подписчиков всегда.

Лечится утечка отпиской: widget вызывает `feed.PriceChanged -= OnPriceChanged` в своём `Dispose`. С lambda есть ловушка: `-=` с новой lambda ничего не удаляет, потому что это другой делегат, даже если код тот же. Lambda, от которой придётся отписаться, сохраняют в поле.

### Weak Events

Иногда отписку негде вызвать: у подписчика нет понятного конца жизни. Тогда publisher хранит подписчика через weak reference — ссылку, которая не мешает GC собрать объект. В .NET это `WeakReference<T>`, а в WPF есть готовый `WeakEventManager`.

Цена в том, что подписчик умирает не сразу, а только на очередной сборке. До неё он продолжает получать события, а publisher или менеджер должен вычищать мёртвые ссылки из списка. Поэтому основным способом остаётся явная отписка в `Dispose`.

## Static Caches

Static поле живёт, пока жив процесс, а вместе с ним живёт всё, что в него положили. Singleton из DI ведёт себя так же: он живёт столько же, сколько контейнер, то есть весь процесс. Кэш без правила удаления в таком месте — это та же утечка, только с хорошим названием.

```csharp
private static readonly ConcurrentDictionary<string, Report> _reports = new();

public Report Get(string query) =>
    _reports.GetOrAdd(query, BuildReport); // ❌ ключ — строка из запроса клиента
```

Пока запросы повторяются, кэш работает. Но если ключ собирается из того, что прислал клиент: фильтров, дат, id пользователя, — почти каждый запрос даёт новый ключ, и словарь растёт без предела.

`IMemoryCache` сам по себе тоже не спасает. Без `SizeLimit` он растёт без предела и не чистится, даже когда памяти мало. Ограничивают его двумя способами.

- **Expiration.** Пусть у записи sliding expiration 5 минут, и каждое чтение отодвигает срок ещё на 5 минут. Если запись читают раз в минуту, она не истечёт никогда. Absolute expiration ставит верхнюю границу жизни записи, поэтому её добавляют к sliding.
- **`SizeLimit`.** Кэш создают с `SizeLimit = 10 000`, а каждая запись при `Set` сообщает `Size = 1`. Тогда в кэше не больше 10 000 записей. Когда лимит задан, `Size` обязана указать каждая запись, иначе `Set` бросит исключение. Если кэш общий, так упадёт запись чужой библиотеки, поэтому кэшу с лимитом заводят свой экземпляр `MemoryCache`.

| Кэш | Что удаляет записи | Чем кончится |
|---|---|---|
| static `Dictionary` или `ConcurrentDictionary` | ничего | растёт, пока жив процесс |
| `IMemoryCache` без `SizeLimit` | только expiration | растёт, если ключи уникальные |
| `IMemoryCache` с `SizeLimit` и expiration | лимит и время | размер ограничен |

## Timers

Runtime держит каждый запущенный timer вместе с его callback, а callback держит объект, чей метод он вызывает. Поэтому объект с работающим timer не умрёт, даже если на него больше никто не ссылается.

```csharp
public sealed class ReportRefresher // transient-сервис
{
    private readonly System.Timers.Timer _timer = new(TimeSpan.FromMinutes(1));

    public ReportRefresher()
    {
        _timer.Elapsed += (_, _) => Refresh(); // lambda захватила this
        _timer.Start();                        // ❌ Stop и Dispose никто не вызовет
    }
}
```

Все активные timers runtime хранит в timer queue — static очереди, из которой их забирают потоки Thread Pool. Каждый timer лежит там записью `TimerQueueTimer` вместе со своим callback. Внутри `System.Timers.Timer` работает такой же внутренний timer, и его callback — метод самого `System.Timers.Timer`, который и вызывает `Elapsed`. Поэтому от очереди до сервиса тянется цепочка:

```mermaid
flowchart LR
    Q["static TimerQueue"] --> T["TimerQueueTimer"]
    T --> C["callback"]
    C --> S["System.Timers.Timer"]
    S --> E["событие Elapsed"]
    E --> R["ReportRefresher"]
```

Утечка здесь двойная. Память не освобождается, а каждый забытый экземпляр продолжает раз в минуту вызывать `Refresh`. Каждый resolve сервиса добавляет ещё один timer, и через сутки работы десятки копий одновременно ходят в базу за одним и тем же отчётом.

Timer останавливают в `Dispose` владельца через `Stop` или `Dispose`, а сам владелец должен этот `Dispose` получить, например от DI-контейнера. Для фоновой работы в ASP.NET Core проще `BackgroundService` с `PeriodicTimer`, где цикл заканчивается вместе с приложением:

```csharp
protected override async Task ExecuteAsync(CancellationToken stoppingToken)
{
    using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
    while (await timer.WaitForNextTickAsync(stoppingToken))
        await RefreshAsync(stoppingToken);
}
```

## Leak vs High Memory Usage

Растущая память процесса ещё не значит утечку. GC не обязан сразу возвращать память системе, а кэши, пулы и прогрев законно растут первые минуты работы.

Смотреть нужно на то, сколько остаётся в куче после очередной сборки gen 2: это объекты, которые действительно живы. Два сервиса под одинаковой нагрузкой могут выглядеть так:

```text
Куча после сборки gen 2, MB:

            10:00   11:00   12:00   13:00
Сервис A     410     640     870    1100   <-- растёт ступенькой: утечка
Сервис B     620     590     630     605   <-- плато: просто много памяти
```

У сервиса A каждая сборка оставляет больше, чем прошлая, — значит, живых объектов становится больше. Сервис B занимает больше памяти, но держится на одном уровне.

| Что растёт | Что это значит |
|---|---|
| Куча после каждой gen 2 | managed утечка: события, static, timers |
| Память процесса, а куча ровная | native память: unmanaged ресурсы, native библиотеки |
| Куча скачет, но возвращается | нормальная работа GC |

Утечку подтверждает тренд за часы под нагрузкой, а не одно значение: растёт после каждой сборки — пора снимать dump.

## Finding the Root

Самый большой тип в куче редко говорит, кто виноват. Говорит цепочка ссылок, которая держит объект живым.

Сначала ищут тип, который растёт. Для этого снимают два dump процесса с паузой под нагрузкой и сравнивают вывод `dumpheap -stat`: список типов с числом экземпляров.

```text
Тип              dump 1     dump 2
string          310 000    325 000
PriceWidget       1 200     48 000   <-- в 40 раз больше
PriceEventArgs        3          3
```

`string` растёт почти всегда и мало о чём говорит: строки держит кто-то другой. А `PriceWidget` — свой тип, который должен жить минуты, и его стало в 40 раз больше. Дальше берут адрес любого экземпляра и вызывают `gcroot <address>`: команда печатает путь от GC root до объекта. Упрощённо он выглядит так:

```mermaid
flowchart LR
    R["GC root"] --> F["PriceFeed"]
    F --> D["делегат PriceChanged"]
    D --> W["PriceWidget"]
```

Этот путь сразу называет паттерн:

- **Событие.** В середине пути долгоживущий publisher, например singleton, за ним делегат, за ним ваш объект.
- **Кэш.** В пути singleton или static словарь, внутри которого лежит объект.
- **Timer.** Путь начинается с `TimerQueue` и `TimerQueueTimer`.

Дальше исправление очевидно: тот, кто держит ссылку, должен её отпустить — отписаться, ограничить кэш, остановить timer.

## OnChange in a Scoped Service

Сервис цен зарегистрирован как scoped и в конструкторе подписывается на изменения настроек:

```csharp
public sealed class PricingService // scoped
{
    private decimal _markup;

    public PricingService(IOptionsMonitor<PricingOptions> options)
    {
        options.OnChange(o => _markup = o.Markup); // ❌ IDisposable выброшен
    }
}
```

`IOptionsMonitor` — singleton, а `OnChange` хранит listener внутри него, пока не вызовут `Dispose` у возвращённого `IDisposable`. Lambda пишет в `_markup`, то есть захватила `this`. Каждый запрос создаёт новый `PricingService`, и monitor держит их все.

Утечка тихая. Настройки почти не меняются, listener-ы не вызываются, ошибок в логах нет, а память растёт на каждый запрос. Путь от корня до любого `PricingService` проходит через `OptionsMonitor`.

Правило здесь общее: API подписки, которое возвращает `IDisposable`, обычно держит listener, пока этот `IDisposable` не освободят.

Лечат так: сохраняют `IDisposable` в поле и вызывают его `Dispose` в `Dispose` сервиса. Ещё проще читать `options.CurrentValue` в момент использования, без подписки.

## Key Takeaways

- GC собирает только недостижимые объекты; утечка в .NET — ненужный объект, до которого всё ещё есть путь от GC root.
- Утечку почти всегда создаёт долгоживущий объект, который держит короткоживущий.
- Событие держит подписчика; утекает подписчик долгоживущего publisher. Лечит `-=` в `Dispose`, lambda для отписки хранят в поле.
- Static кэш и singleton живут весь процесс. Кэшу нужны `SizeLimit` и absolute expiration.
- Запущенный timer держит свой callback и его объект, пока timer не остановят.
- Утечка — это рост кучи после каждой gen 2; ровная куча при растущем процессе указывает на native память.
- Ищут по пути от корня: `dumpheap -stat` на двух dump, потом `gcroot` на растущем типе.
- API подписки, которое возвращает `IDisposable`, обычно держит listener, пока этот `IDisposable` не освободят.

## Questions

> [!qard]- Бывают ли утечки памяти в .NET, если есть GC?
> Бывают. GC освобождает только недостижимые объекты, а утечка — это ненужный объект, до которого всё ещё ведёт цепочка ссылок от корня: static поля, события, timer queue.

> [!qard]- Почему подписка на событие может вызвать утечку?
> Делегат события хранит ссылку на объект подписчика. Если publisher живёт дольше, например это singleton, он держит каждого подписчика, пока тот не отпишется через `-=`.

> [!qard]- Почему `-=` с lambda не отписывает?
> Новая lambda — это другой делегат, и он не равен тому, что был добавлен. Lambda, от которой нужно отписаться, сохраняют в поле и передают в `-=` её же.

> [!qard]- Чем опасен static `Dictionary` в роли кэша?
> Он живёт весь процесс и ничего не удаляет сам. Если ключи приходят из внешних данных, он растёт без предела; нужен `IMemoryCache` с `SizeLimit` и expiration.

> [!qard]- Как timer может не дать объекту умереть?
> Runtime держит запущенный timer в static очереди вместе с callback, а callback ссылается на свой объект. Пока timer не остановлен через `Stop` или `Dispose`, объект жив и продолжает работать.

> [!qard]- Как отличить утечку от большого потребления памяти?
> По размеру кучи после сборок gen 2: при утечке он растёт от сборки к сборке, без неё держит плато. Если куча ровная, а процесс растёт, утечка в native памяти.

> [!qard]- Как найти, кто держит утёкший объект?
> Сравнить два dump через `dumpheap -stat`, найти тип, число экземпляров которого растёт, и вызвать `gcroot` на одном из них. Путь от корня покажет событие, кэш или timer.

## References

- [Fundamentals of garbage collection — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/garbage-collection/fundamentals)
- [Debug a memory leak in .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-memory-leak)
- [dotnet-dump — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-dump)
- [Cache in-memory in ASP.NET Core — Microsoft Learn](https://learn.microsoft.com/en-us/aspnet/core/performance/caching/memory)
- [System.Threading.Timer Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.timer)
- [PeriodicTimer Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.periodictimer)
- [IOptionsMonitor.OnChange — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.options.ioptionsmonitor-1.onchange)
- [Weak event patterns (WPF) — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/desktop/wpf/events/weak-event-patterns)
- [dotnet/runtime: Threading/Timer.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Threading/Timer.cs)
- [dotnet/runtime: System.Timers.Timer](https://github.com/dotnet/runtime/blob/main/src/libraries/System.ComponentModel.TypeConverter/src/System/Timers/Timer.cs)
