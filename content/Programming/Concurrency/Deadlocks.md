---
publish: true
title: Deadlocks
created: 2026-07-09
modified: 2026-12-19T11:14:56.991Z
published: 2026-12-19T11:14:56.991Z
tags:
  - concurrency
  - deadlock
  - thread-safety
  - async
summary: "Deadlock — потоки ждут друг друга по кругу, а .NET такое ожидание сам не разрывает: процесс просто висит. Предотвращают его единым порядком захвата lock-ов и отказом от блокирующего ожидания async-кода."
format: focused
status: done
order: 5
---

> [!summary]
> Deadlock — это когда потоки ждут друг друга по кругу: каждый держит то, что нужно другому. Runtime .NET такой цикл не замечает и не разрывает, процесс просто висит. Поэтому deadlock предотвращают в коде: один порядок захвата lock-ов и никаких `.Result` на async-методах.

## Deadlock Between Two Locks

Два потока могут навсегда остановить друг друга, если каждый держит то, что нужно другому. Классический пример — перевод денег, где у каждого счёта свой lock-объект `Sync`:

```csharp
public void Transfer(Account from, Account to, decimal amount)
{
    lock (from.Sync)
    lock (to.Sync)
    {
        from.Balance -= amount;
        to.Balance += amount;
    }
}
```

Теперь одновременно приходят два запроса: первый переводит со счёта 17 на счёт 42, второй — с 42 на 17. Поток 1 берёт lock счёта 17, поток 2 — lock счёта 42. Дальше каждый тянется за вторым lock-ом, а тот уже занят соседом.

```mermaid
flowchart LR
    T1["Поток 1: держит 17"] -- "ждёт lock 42" --> T2["Поток 2: держит 42"]
    T2 -- "ждёт lock 17" --> T1
```

Это и есть deadlock: потоки ждут друг друга по кругу, и ни один не отпустит свой lock, пока не получит второй. `lock` ждёт без ограничения по времени, поэтому оба потока встали навсегда.

Коварство в том, что код корректен в каждом потоке по отдельности и спокойно проходит тесты. Deadlock случается, только когда два встречных перевода совпали по времени, то есть редко и под нагрузкой. В production это выглядит как запросы, которые висят до timeout клиента, при почти нулевом CPU.

## Coffman Conditions

Deadlock возможен, только когда одновременно выполнены четыре условия, поэтому достаточно сломать любое одно. На интервью их называют Coffman conditions. В примере ниже два потока переводят деньги между счетами 17 и 42 навстречу друг другу, и каждый берёт сначала lock своего счёта-источника.

| Условие | В переводе 17 ↔ 42 | Как сломать |
|---|---|---|
| Mutual exclusion | lock счёта в каждый момент держит один поток | данные, которые никто не меняет, lock не нужен |
| Hold and wait | поток 1 держит lock 17 и ждёт lock 42 | один общий lock на все счета вместо двух |
| No preemption | runtime не отберёт lock 17 у потока 1 | timeout: не дождался — отпусти своё |
| Circular wait | поток 1 ждёт поток 2, а тот — поток 1 | единый порядок захвата |

Mutual exclusion — это и есть смысл lock-а, а один общий lock заставит все переводы идти по одному. Поэтому на практике чаще ломают последние два условия: circular wait — порядком захвата, а no preemption — timeout-ом. Ответ на вопрос «как предотвратить deadlock» так и звучит: назвать, какое условие ломаем и чем.

## Lock Ordering

Если все потоки берут lock-и в одном и том же порядке, ожидание по кругу невозможно. Возьмём перевод между счетами 17 и 42 и договоримся: первым всегда берётся lock счёта с меньшим Id, куда бы ни шли деньги.

```csharp
public void Transfer(Account from, Account to, decimal amount)
{
    var (first, second) = from.Id < to.Id ? (from, to) : (to, from);
    lock (first.Sync)
    lock (second.Sync)
    {
        from.Balance -= amount;
        to.Balance += amount;
    }
}
```

Теперь и перевод 17→42, и перевод 42→17 начинают с lock счёта 17. Кто не успел, ждёт на первом же lock, ничего при этом не держа, поэтому цикла не возникает.

```mermaid
sequenceDiagram
    participant T1 as Поток 1 (17→42)
    participant T2 as Поток 2 (42→17)
    T1->>T1: берёт lock 17
    T2->>T2: ждёт lock 17
    T1->>T1: берёт lock 42, переводит
    T1->>T1: отпускает 42 и 17
    T2->>T2: берёт 17, потом 42
```

Порядок работает, только если он общий для всего кода, например всегда по Id счёта. Одного метода, который берёт те же lock-и наоборот, хватит, чтобы deadlock вернулся.

Хуже всего порядок ломается незаметно. Событие, callback или виртуальный метод, вызванный под lock, может взять свой lock, и вы не знаете, в каком порядке. Поэтому под lock держат только короткое изменение своего состояния, а события и вызовы наружу делают после выхода из него. По той же причине не берут lock на `this` или `typeof(X)`: чужой код может взять тот же объект в своём порядке.

## Lock Timeouts

Timeout не убирает deadlock, зато превращает вечное зависание в ошибку, которую видно в логах. Возьмём тот же перевод: сначала lock счёта-источника, потом lock получателя. `lock` — это обёртка над `Monitor`, и timeout-а у неё нет. А у `Monitor` есть `TryEnter` с timeout: он ждёт заданное время и возвращает `false`, если lock так и не освободился.

```csharp
lock (from.Sync)
{
    if (!Monitor.TryEnter(to.Sync, TimeSpan.FromSeconds(2)))
        throw new TimeoutException($"Счёт {to.Id} занят дольше 2 секунд");
    try { from.Balance -= amount; to.Balance += amount; }
    finally { Monitor.Exit(to.Sync); }
}
```

Исключение выходит из внешнего `lock`, и lock счёта `from` освобождается. Зависания больше нет: поток отпустил всё, что держал, а перевод упал с понятной ошибкой. Закончит ли свой перевод сосед, не гарантировано: с тем же timeout-ом он часто сдаётся одновременно, и падают оба перевода.

У timeout-а две цены:

- **Ложные срабатывания.** Слишком короткий timeout под нагрузкой роняет здоровый запрос, который просто стоял в очереди за lock. Значение берут с запасом относительно обычного времени удержания.
- **Livelock.** Если после timeout оба потока сразу повторяют попытку, они могут снова столкнуться в том же порядке, и так без конца. Это livelock: потоки работают и тратят CPU, но никто не продвигается. Помогает случайная пауза перед повтором, а надёжнее — порядок захвата, тогда повторять нечего.

## Sync-over-Async Deadlock

Блокирующее ожидание async-метода может повесить приложение навсегда даже без единого lock. Вот обработчик кнопки в WinForms, который синхронно ждёт загрузку заказов:

```csharp
private void LoadButton_Click(object sender, EventArgs e)
{
    var orders = _api.GetOrdersAsync().Result; // ❌ UI-поток блокируется здесь
    grid.DataSource = orders;
}
public async Task<List<Order>> GetOrdersAsync()
{
    var json = await _http.GetStringAsync("/orders"); // continuation ждёт UI-поток
    return Parse(json);
}
```

Код после `await` называется continuation. В WinForms он должен выполниться снова в UI-потоке, поэтому `await` ставит его в очередь UI-потока. Решает это SynchronizationContext. А UI-поток в каждый момент выполняет что-то одно.

```mermaid
sequenceDiagram
    participant UI as UI-поток
    participant Net as HTTP-запрос
    UI->>Net: GetOrdersAsync() до await
    Net-->>UI: незавершённый Task
    UI->>UI: .Result, поток заблокирован
    Net-->>UI: continuation в очередь UI
    Note over UI: continuation ждёт UI-поток,<br/>UI-поток ждёт Task
```

Получается тот же круг, что и с двумя lock-ами. Task не завершится, пока не выполнится continuation с `Parse`, а continuation не запустится, пока UI-поток стоит в `.Result`. Окно перестаёт отвечать навсегда. В отладчике кажется, что завис `await`, но причина выше по стеку — в `.Result` или `.Wait()`.

Тот же deadlock даёт classic ASP.NET на .NET Framework: его SynchronizationContext тоже пускает в запрос только один поток за раз. В консольном приложении и в ASP.NET Core такого контекста нет, continuation уходит в thread pool, и deadlock-а не будет. Но `.Result` там всё равно занимает поток пула на всё время ожидания. Под нагрузкой потоки пула кончаются, и новые запросы ждут свободный поток.

Лечится это одним правилом — async all the way: обработчик становится `async void`, а `.Result` превращается в `await`.

## Lock Reentrancy

Поток может зависнуть и сам на себе, если повторно попросит lock, который уже держит. `lock` пускает тот же поток повторно без ожидания, такой lock называют reentrant. А у `SemaphoreSlim` владельца нет, есть только счётчик свободных входов.

В async-коде lock-ом обычно служит именно `SemaphoreSlim`, потому что `await` внутри `lock` компилятор запрещает. Вот сервис курсов валют, где `RefreshCoreAsync` — private-ядро, которое делает саму работу и `_gate` не трогает:

```csharp
private readonly SemaphoreSlim _gate = new(1, 1); // один вход

public async Task RefreshAsync(string code)
{
    await _gate.WaitAsync();
    try { await RefreshCoreAsync(code); } finally { _gate.Release(); }
}
```

Теперь метод, который обновляет все курсы под тем же `_gate`:

```csharp
public async Task RefreshAllAsync()
{
    await _gate.WaitAsync();
    try
    {
        foreach (var code in _codes) await RefreshAsync(code);     // ❌ снова ждёт _gate
        foreach (var code in _codes) await RefreshCoreAsync(code); // ✅ ядро без _gate
    }
    finally { _gate.Release(); }
}
```

`RefreshAllAsync` занял единственный вход, и счётчик `_gate` стал 0. Вложенный `RefreshAsync` ждёт, пока вход освободится, а `Release` случится только после него. Метод ждёт сам себя.

По отдельности `RefreshAsync` работает, и тесты на него зелёные. Зависает только вызов через `RefreshAllAsync`, и ни одного исключения в логах нет.

Лечат разделением: public-метод берёт `_gate`, а под `_gate` вызывают только ядро `RefreshCoreAsync`.

## Deadlock Diagnostics

.NET deadlock-и не находит, поэтому их ищут в dump процесса. SQL Server сам находит цикл и откатывает одну из транзакций, а в .NET зависшие потоки ждут, пока процесс не перезапустят.

Возьмём сервис переводов, где два встречных перевода взяли lock-и счетов 17 и 42 в разном порядке. Dump снимают командой `dotnet-dump collect -p <PID>` и открывают через `dotnet-dump analyze`. Дальше три шага:

- **Стеки всех потоков.** `clrstack -all` показывает, что потоки 28 и 29 оба ждут lock внутри `Transfer`: на вершине стека — метод `Monitor`, который ждёт вход.
- **Владельцы lock-ов.** `syncblk` показывает, какой поток держит каждый lock: lock счёта 17 у потока 28, lock счёта 42 у потока 29.
- **Стек владельца.** Смотрим стек потока 28 через тот же `clrstack`: он ждёт lock счёта 42. Поток 29 ждёт lock счёта 17.

```text
syncblk + стек владельца:
lock-объект    │ владелец   │ поток-владелец ждёт
───────────────┼────────────┼────────────────────
Sync счёта 17  │ поток 28   │ Sync счёта 42
Sync счёта 42  │ поток 29   │ Sync счёта 17
```

Владелец lock 17 ждёт lock 42, а владелец lock 42 ждёт lock 17 — цикл найден, дальше ищем в коде место, где порядок захвата разный.

### Async Deadlocks in a Dump

Deadlock на `SemaphoreSlim.WaitAsync` не держит ни одного потока. Потоки свободны, `clrstack -all` ничего подозрительного не покажет, а `syncblk` такие ожидания не видит. Здесь нужен `dumpasync`: он выводит из кучи async-методы, которые сейчас ждут, и по ним видно, какой метод чего ждёт.

## Key Takeaways

- Deadlock — потоки ждут друг друга по кругу, каждый держит ресурс, нужный другому.
- Нужны все четыре Coffman conditions сразу: mutual exclusion, hold and wait, no preemption, circular wait. Сломать одно — значит предотвратить deadlock.
- Главная защита — единый порядок захвата lock-ов, например по Id. Под lock не вызывают события и чужой код.
- `lock` не принимает timeout; `Monitor.TryEnter` с timeout превращает зависание в ошибку. Повтор без случайной паузы грозит livelock.
- `.Result` на async-методе в WinForms, WPF и classic ASP.NET вешает приложение: continuation ждёт поток, который сам ждёт Task. Лечение — async all the way.
- `lock` reentrant, а `SemaphoreSlim` нет: повторный `WaitAsync` в той же цепочке вызовов ждёт сам себя.
- .NET deadlock-и не обнаруживает. Ищут их в dump: `clrstack -all`, `syncblk`, а для async — `dumpasync`.

## Questions

> [!qard]- Что такое deadlock и как получить его на двух lock-ах?
> Потоки ждут друг друга по кругу. Поток 1 держит lock A и ждёт B, поток 2 держит B и ждёт A, например при встречных переводах 17→42 и 42→17.

> [!qard]- Какие четыре условия нужны для deadlock?
> Mutual exclusion, hold and wait, no preemption и circular wait (Coffman conditions). Нужны все одновременно, поэтому достаточно сломать одно, обычно circular wait порядком захвата.

> [!qard]- Как lock ordering предотвращает deadlock?
> Если все потоки берут lock-и в одном глобальном порядке, например по возрастанию Id, ожидание по кругу невозможно: опоздавший поток ждёт на первом lock, ничего не держа.

> [!qard]- Почему `.Result` на async-методе вешает WPF-приложение, но не ASP.NET Core?
> В WPF `await` возвращает continuation в UI-поток, а тот заблокирован в `.Result` и ждёт Task — круг. В ASP.NET Core нет SynchronizationContext, continuation идёт в thread pool, но блокировка всё равно тратит потоки пула.

> [!qard]- Может ли поток устроить deadlock сам себе?
> С `lock` — нет, он reentrant. С `SemaphoreSlim` — да: у него нет владельца, и повторный `WaitAsync` в той же цепочке вызовов ждёт вечно.

> [!qard]- Обнаруживает ли .NET deadlock-и, как SQL Server?
> Нет. SQL Server сам находит цикл и откатывает одну из транзакций, а в .NET потоки ждут вечно. Находят deadlock по dump-у: `clrstack -all` и `syncblk`.

> [!qard]- Чем livelock отличается от deadlock?
> При deadlock потоки стоят. При livelock они работают, например отступают по timeout и повторяют попытку, но снова сталкиваются, и никто не продвигается.

## References

- [Managed threading best practices — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/standard/threading/managed-threading-best-practices)
- [The lock statement — C# reference](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock)
- [Monitor.Enter — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.monitor.enter)
- [Monitor.TryEnter — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.monitor.tryenter)
- [SemaphoreSlim Class — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim)
- [Async/Await — Best Practices in Asynchronous Programming (MSDN Magazine)](https://learn.microsoft.com/en-us/archive/msdn-magazine/2013/march/async-await-best-practices-in-asynchronous-programming)
- [ConfigureAwait FAQ — .NET Blog](https://devblogs.microsoft.com/dotnet/configureawait-faq/)
- [Debug a deadlock in .NET — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-deadlock)
- [dotnet-dump — Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-dump)
- [Coffman, Elphick, Shoshani. System Deadlocks (ACM Computing Surveys, 1971)](https://doi.org/10.1145/356586.356588)
- [Deadlocks guide — SQL Server](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-deadlocks-guide)
