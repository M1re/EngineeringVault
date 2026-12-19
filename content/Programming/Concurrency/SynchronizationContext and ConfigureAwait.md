---
publish: true
title: SynchronizationContext and ConfigureAwait
created: 2026-12-10
modified: 2026-12-19T11:28:29.171Z
published: 2026-12-19T11:28:29.171Z
tags:
  - async
  - synchronization-context
  - configureawait
  - concurrency
summary: SynchronizationContext решает, на какой поток вернётся код после await, а ConfigureAwait(false) от этого возврата отказывается. Отсюда deadlock на .Result в UI и правило для библиотек.
format: focused
status: in-progress
order: 11
---

> [!summary]
> SynchronizationContext решает, на какой поток вернётся код после `await`: в WPF и WinForms это UI-поток, а в ASP.NET Core контекста нет. `ConfigureAwait(false)` отказывается от этого возврата, поэтому библиотеки ставят его на каждый `await`. Данные `AsyncLocal` едут через `await` всегда: они живут в ExecutionContext.

## SynchronizationContext

Код после `await` иногда обязан продолжиться на конкретном потоке. В WPF контрол можно трогать только с того потока, который его создал, то есть с UI-потока. Любой другой поток получит `InvalidOperationException`.

```csharp
private async void LoadButton_Click(object sender, RoutedEventArgs e)
{
    // UI-поток
    var orders = await _api.GetOrdersAsync(); // поток свободен, окно не висит
    OrdersGrid.ItemsSource = orders;          // снова UI-поток: await вернул нас сюда
}
```

Вернуть код на UI-поток помогает SynchronizationContext — объект, который знает, куда отправить делегат. Главный его метод `Post` отдаёт делегат своему контексту. В UI-приложении это значит очередь UI-потока, в WPF — очередь Dispatcher-а. Текущий контекст лежит в `SynchronizationContext.Current`, и каждая модель приложения ставит туда своё:

| Где выполняется код | `SynchronizationContext.Current` | Где продолжится код после `await` |
|---|---|---|
| WPF, WinForms | контекст UI-потока | на UI-потоке |
| Классический ASP.NET (.NET Framework) | контекст запроса | на потоке пула, но по одному потоку на запрос |
| ASP.NET Core | `null` | на любом потоке пула |
| Консоль, worker service | `null` | на любом потоке пула |

В ASP.NET Core контекста нет, поэтому код после `await` просто идёт на свободном потоке пула.

## Continuation Capture

Куда вернуться, `await` решает в момент паузы, а не после неё. Возьмём обработчик кнопки на UI-потоке с id 1, который ждёт HTTP-запрос:

1. Задача ещё не завершена, поэтому `await` читает `SynchronizationContext.Current` и запоминает контекст UI.
2. Метод возвращает управление, UI-поток 1 свободен и рисует окно.
3. Ответ приходит на поток пула 7. Этот поток не выполняет остаток метода сам, а вызывает `Post` у запомненного контекста.
4. UI-поток берёт делегат из своей очереди и выполняет остаток метода.

Остаток метода после `await` называют continuation. Весь выбор помещается в одну схему:

```mermaid
flowchart TD
    A["await task"] --> B{"task уже завершена?"}
    B -- да --> C["тот же поток"]
    B -- нет --> D{"SynchronizationContext.Current"}
    D -- "контекст UI" --> E["Post: UI-поток 1"]
    D -- "null" --> F["поток пула 7"]
```

Если задача завершилась ещё до `await`, паузы нет: контекст не захватывается, и код идёт дальше на том же потоке.

Если контекста нет, continuation обычно выполняется прямо на том потоке пула, который завершил задачу. Поэтому в ASP.NET Core код до и после `await` часто идёт на разных потоках.

## ConfigureAwait(false)

`ConfigureAwait(false)` просит `await` не возвращаться в захваченный контекст. Тогда continuation выполняется там, где завершилась задача, обычно на потоке пула.

В UI-коде это сразу ломает работу с контролами:

```csharp
private async void SaveButton_Click(object sender, RoutedEventArgs e)
{
    await _api.SaveAsync(order).ConfigureAwait(false);
    StatusText.Text = "Сохранено"; // ❌ поток пула: InvalidOperationException
}
```

При этом `ConfigureAwait(false)` не переключает на пул принудительно:

```mermaid
flowchart TD
    A["await с ConfigureAwait(false)"] --> B{"задача уже завершена?"}
    B -- да --> C["прежний поток, возможно UI"]
    B -- нет --> D["поток, завершивший задачу"]
```

На этом часто ошибаются. `ConfigureAwait(false)` ставят только на первый `await` метода в расчёте, что дальше код уже на пуле. Но если первая задача завершилась ещё до `await`, например вернула результат из кэша, паузы не было, и код остался на UI-потоке. Тогда следующий `await` без `ConfigureAwait(false)` снова захватит контекст UI.

Отсюда правило: если метод отказывается от контекста, `ConfigureAwait(false)` стоит на каждом его `await`. А если нужно гарантированно увести тяжёлую CPU-работу с UI-потока, её запускают через `Task.Run`.

## UI Deadlock

В WPF-приложении синхронный обработчик кнопки зовёт асинхронный клиент и ждёт результат через `.Result`. Окно зависает навсегда, хотя сам HTTP-запрос отвечает за 200 мс.

```csharp
private void LoadButton_Click(object sender, RoutedEventArgs e)
{
    OrdersGrid.ItemsSource = _api.GetOrdersAsync().Result; // ❌ окно зависнет
}

public async Task<List<Order>> GetOrdersAsync()
{
    var json = await _http.GetStringAsync("/orders"); // захватил контекст UI
    return Parse(json);                               // должен выполниться на UI-потоке
}
```

Обе стороны ждут друг друга:

```mermaid
sequenceDiagram
    participant UI as UI-поток
    participant M as GetOrdersAsync
    participant P as поток пула
    UI->>M: вызов
    M-->>UI: незавершённая Task, контекст UI запомнен
    UI->>UI: .Result блокирует поток
    P->>UI: ответ пришёл: Post(Parse)
    Note over UI: Parse ждёт UI-поток,<br/>UI-поток ждёт Task
```

`Parse` может выполниться только на UI-потоке, а UI-поток заблокирован в `.Result` до тех пор, пока `Parse` не закончится. Классический ASP.NET зависает так же: его контекст пускает в запрос только один поток за раз, а этот поток стоит в `.Result`.

В ASP.NET Core контекста нет, поэтому continuation спокойно выполнится на потоке пула. Deadlock не будет, но заблокированный поток всё равно простаивает, а под нагрузкой это ведёт к thread pool starvation.

Как лечить:

- **Async all the way.** Обработчик становится `async void` и делает `await` вместо `.Result`. Это единственное полное решение: UI-поток не блокируется вовсе.
- **`ConfigureAwait(false)` в библиотеке.** Continuation не ждёт UI-поток: она выполняется на потоке пула и завершает задачу, так что `.Result` отпускает поток. Окно при этом всё равно висит, пока идёт запрос. А один пропущенный `await` без `ConfigureAwait(false)` во всей цепочке возвращает deadlock.
- **`GetAwaiter().GetResult()` не помогает.** Он блокирует поток точно так же. Разница только в исключении: оно летит как есть, без обёртки `AggregateException`.

## Library vs Application Code

Ставить ли `ConfigureAwait(false)`, зависит от того, кто запустит код. Библиотека не знает, вызовут её из WPF или из ASP.NET Core, а приложение знает это точно.

| Код | `ConfigureAwait(false)` | Почему |
|---|---|---|
| Библиотека общего назначения: NuGet-пакет, SDK клиента | на каждом `await` | не даёт deadlock, если вызывающий код сделает `.Result` |
| UI-приложение: WPF, WinForms | нет там, где после `await` трогают UI | нужен UI-поток |
| ASP.NET Core-приложение | не нужен | контекста нет, `false` ничего не меняет |

Библиотеке это ещё и дешевле: continuation не ждёт своей очереди на UI-потоке и не отнимает его у окна. Чтобы не забыть ни один `await`, в проектах библиотек включают анализатор CA2007: он предупреждает о каждом `await` без `ConfigureAwait`.

## ConfigureAwaitOptions

В .NET 8 у `ConfigureAwait` появилась перегрузка, которая принимает флаги `ConfigureAwaitOptions` вместо одного `bool`. Проще всего понять их по трём ситуациям.

Первая — остановка фоновой задачи при выключении сервиса. Её ошибка или отмена уже не важны, нужно только дождаться конца. С флагом `SuppressThrowing` `await` просто завершается, даже если задача упала или отменена:

```csharp
_cts.Cancel();
await _pumpTask.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
// дождались завершения, OperationCanceledException не вылетел
```

Работает это только с `Task` без результата. На `Task<T>` такой вызов бросает исключение: при упавшей задаче вернуть было бы нечего. Анализатор CA2261 ловит эту ошибку ещё при сборке.

Вторая — уйти с UI-потока без `Task.Run`. Флаг `ForceYielding` заставляет `await` отпустить поток, даже если задача уже завершена. Если флага контекста рядом нет, остаток метода на UI-поток уже не вернётся.

Третья — ловушка с `None`. Он значит «ни одного флага», поэтому `ConfigureAwait(ConfigureAwaitOptions.None)` работает как `ConfigureAwait(false)` и в контекст не возвращается. Возврат в контекст включает флаг `ContinueOnCapturedContext`, и его пишут явно, когда комбинируют с другими флагами.

### Task.Yield with a Context

`await Task.Yield()` всегда отпускает поток, но возвращается в тот же контекст. На UI-потоке он ставит остаток метода обратно в очередь UI-потока, так что тяжёлый цикл после него всё равно повесит окно.

Не помогает он и «дать окну перерисоваться»: остаток метода стоит в очереди раньше ввода и перерисовки, поэтому окно не успевает обновиться.

Без контекста, например в ASP.NET Core, `Task.Yield` ставит остаток метода в пул. `ConfigureAwait` у `Task.Yield` нет.

## ExecutionContext

Кроме вопроса «на каком потоке» у асинхронного кода есть второй: какие ambient-данные едут вместе с ним. В ASP.NET Core запрос ставит культуру `de-DE`, а трейсинг заводит `Activity.Current` с trace id запроса. После `await` код продолжается на другом потоке пула, но культура и trace id там те же.

Их переносит ExecutionContext — набор ambient-данных, который `await` захватывает при паузе и восстанавливает на потоке continuation. В нём лежат культура, `Activity.Current` и значения `AsyncLocal` (о нём ниже).

Главное отличие от SynchronizationContext: ExecutionContext течёт всегда.

| | SynchronizationContext | ExecutionContext |
|---|---|---|
| Отвечает на вопрос | где выполнить continuation | какие данные видит continuation |
| Что внутри | очередь UI-потока или `null` | значения `AsyncLocal`, культура, `Activity.Current` |
| `ConfigureAwait(false)` | отключает возврат | не влияет |
| В ASP.NET Core | `null` | есть всегда |

`Task.Run` тоже захватывает ExecutionContext. Поэтому долгая фоновая задача, запущенная из запроса через `Task.Run`, наследует его trace id и всё, что лежит в `AsyncLocal`. Запрос давно закончился, а задача всё ещё пишет логи с его trace id. Всё, что запрос положил в `AsyncLocal`, тоже живёт, пока живёт задача. Если это не нужно, задачу запускают внутри `using (ExecutionContext.SuppressFlow())`.

## AsyncLocal

Иногда значение нужно протащить через всю цепочку async-вызовов, не передавая его параметром: tenant запроса, correlation id. Поле с `[ThreadStatic]` не подходит, потому что после `await` код может оказаться на другом потоке.

```csharp
var tenantId = new AsyncLocal<string?>();

tenantId.Value = "acme";
await Task.Delay(100);             // continuation на другом потоке пула
Console.WriteLine(tenantId.Value); // "acme"
```

`AsyncLocal<T>` хранит значение не в потоке, а в ExecutionContext, поэтому оно едет через `await` вместе с остальными ambient-данными. Две параллельные ветки, запущенные с разными значениями, видят каждая своё.

Но течёт значение только вниз, в вызываемые методы:

```csharp
async Task ResolveTenantAsync() => tenantId.Value = await LoadTenantAsync();

tenantId.Value = null;
await ResolveTenantAsync();
Console.WriteLine(tenantId.Value); // null: изменение осталось внутри метода
```

Когда async-метод возвращает управление, runtime восстанавливает ExecutionContext вызывающего кода таким, каким он был до вызова. Всё, что метод записал в `AsyncLocal`, видят только он сам и вызванные из него методы.

```mermaid
flowchart TD
    A["Handler: tenantId = null"] --> B["ResolveTenantAsync: 'acme'"]
    B --> C["вызванные методы видят 'acme'"]
    B -.->|возврат| D["Handler: снова null"]
```

Отсюда два рабочих приёма:

- **Ставить значение выше.** Middleware записывает tenant до `await next()`, и его видит весь запрос.
- **Класть изменяемый holder.** В `AsyncLocal` лежит объект, а метод меняет его поле: ссылка общая, поэтому изменение видно и вызывающему коду. Так устроен `IHttpContextAccessor`.

## Key Takeaways

- SynchronizationContext решает, куда `await` вернёт continuation: в WPF и WinForms — на UI-поток, в ASP.NET Core контекста нет.
- `await` захватывает контекст только при реальной паузе; на завершённой задаче код идёт дальше на том же потоке.
- `.Result` на UI-потоке или в классическом ASP.NET даёт deadlock: continuation ждёт поток, который ждёт задачу. Лечат async all the way.
- `ConfigureAwait(false)` отказывается от возврата в контекст, но не переключает на пул; если ставить, то на каждый `await`.
- Библиотеки общего назначения ставят `ConfigureAwait(false)` везде, UI-код — нет, в ASP.NET Core он не нужен.
- В .NET 8 `ConfigureAwaitOptions.None` значит «без контекста», а `SuppressThrowing` работает только с `Task` без результата.
- `Task.Yield` возвращается в тот же контекст и с UI-потока не уводит.
- ExecutionContext с `AsyncLocal` течёт через `await` всегда; изменения внутри async-метода не видны вызывающему коду.

## Questions

> [!qard]- Почему `.Result` на UI-потоке приводит к deadlock?
> `await` внутри метода захватил контекст UI, и continuation ждёт UI-поток. А UI-поток заблокирован в `.Result` до завершения задачи, которую должна закончить эта continuation.

> [!qard]- Где продолжится код после `await` в WPF и в ASP.NET Core?
> В WPF — на UI-потоке, через SynchronizationContext Dispatcher-а. В ASP.NET Core контекста нет, и код идёт на любом потоке пула.

> [!qard]- Гарантирует ли `ConfigureAwait(false)` уход с UI-потока?
> Нет. Если задача уже завершена, паузы нет, и код продолжается на том же потоке. Для гарантии используют `Task.Run` или `ForceYielding` без флага контекста.

> [!qard]- Нужен ли `ConfigureAwait(false)` в ASP.NET Core?
> В коде приложения нет: контекста там нет, и флаг ничего не меняет. В библиотеке общего назначения да, потому что её могут вызвать из UI.

> [!qard]- Влияет ли `ConfigureAwait(false)` на `AsyncLocal`?
> Нет. Он отключает только возврат в SynchronizationContext, а `AsyncLocal` живёт в ExecutionContext, который течёт через `await` всегда.

> [!qard]- Почему значение `AsyncLocal`, заданное внутри async-метода, не видно после его вызова?
> При возврате из async-метода runtime восстанавливает ExecutionContext вызывающего кода. Изменения видят только сам метод и вызванные из него методы.

> [!qard]- Что не так с `ConfigureAwait(ConfigureAwaitOptions.None)`?
> `None` значит «ни одного флага», то есть то же, что `ConfigureAwait(false)`: возврата в контекст не будет.

> [!qard]- Уводит ли `await Task.Yield()` с UI-потока?
> Нет. Он ставит остаток метода обратно в очередь того же контекста, и код продолжится на UI-потоке.

## References

- [ConfigureAwait FAQ — .NET Blog](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
- [ExecutionContext vs SynchronizationContext — .NET Blog](https://devblogs.microsoft.com/dotnet/executioncontext-vs-synchronizationcontext/)
- [It's All About the SynchronizationContext — MSDN Magazine](https://learn.microsoft.com/en-us/archive/msdn-magazine/2011/february/msdn-magazine-parallel-computing-it-s-all-about-the-synchronizationcontext)
- [SynchronizationContext Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.synchronizationcontext)
- [ConfigureAwaitOptions Enum — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.configureawaitoptions)
- [Task.Yield Method — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.yield)
- [AsyncLocal<T> Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.asynclocal-1)
- [CA2007: Do not directly await a Task — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2007)
- [CA2261: Do not use ConfigureAwaitOptions.SuppressThrowing with Task<TResult> — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca2261)
- [dotnet/runtime: AsyncMethodBuilderCore.cs](https://github.com/dotnet/runtime/blob/main/src/libraries/System.Private.CoreLib/src/System/Runtime/CompilerServices/AsyncMethodBuilderCore.cs)
