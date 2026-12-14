---
publish: true
title: Profiling
created: 2026-12-10
modified: 2026-12-14T16:20:24.111Z
published: 2026-12-14T16:20:24.111Z
tags:
  - profiling
  - performance
  - diagnostics
summary: "Как найти, где сервис тратит время и память: counters для первой гипотезы, sampled trace и flame graph для поиска метода, CPU time против wall-clock time, профиль аллокаций и выбор инструмента."
status: done
order: 13
prereqs:
  - "[[Garbage Collection]]"
---

> [!summary]
> Profiling — замер работающей программы: где она тратит время, где ждёт и что аллоцирует.
> Counters говорят, _что_ не так, trace показывает, _где_ в коде, benchmark доказывает фикс.
> Это главный инструмент, когда p99 вырос после релиза, а по коду причину не видно.

## Profiling vs Monitoring

После релиза p99 у `POST /orders` вырос с 200 до 800 ms. С чего начать?

`Profiling` — замер работающей программы: где она тратит CPU-время, где ждёт, что аллоцирует.

Monitoring (метрики, counters) отвечает на другой вопрос: _что_ плохо и когда. `dotnet-counters` — инструмент первого уровня: быстро проверить, есть ли что-то подозрительное, прежде чем браться за `dotnet-trace` или PerfView.

Benchmark — замер одного метода в изоляции, до и после правки ([[Benchmarking]]). Profiler ищет проблему, benchmark доказывает фикс.

Порядок инструментов: counters дают гипотезу, trace проверяет её в коде, benchmark подтверждает фикс. Ветка памяти уходит в [[Memory Leaks]] и [[Memory Dumps]].

```mermaid
flowchart TD
    A["dotnet-counters"] --> B{"Что не так?"}
    B -->|"CPU высокий"| C["dotnet-trace: где тратится время"]
    B -->|"latency высокая, CPU низкий"| D["dotnet-trace: где потоки ждут"]
    B -->|"доля пауз GC высокая"| E["dotnet-trace --profile gc-verbose"]
    B -->|"память растёт"| F["Memory Leaks"]
    C --> G["фикс"]
    D --> G
    E --> G
    G --> H["Benchmarking"]
    H --> A
```

Профилируют Release build под реальной нагрузкой и после прогрева.

## Sampling vs Instrumentation

Как profiler узнаёт, сколько времени занял метод, и почему он не замедляет сервис в разы?

`Sampling` — profiler периодически снимает call stack каждого потока. Это как фото раз в миллисекунду вместо видео. `dotnet-trace` снимает стеки .NET-потоков примерно раз в 1 ms, около 1000 раз в секунду.

Метод, который чаще других оказывается в стеках, и есть горячий. Код методов при этом не меняется: profiler только читает стеки. Цена sampling: результат — статистика, точного числа вызовов нет.

`Instrumentation` (в dotTrace — режим Tracing) работает иначе: CLR сообщает profiler о каждом входе в метод и выходе из него. Для этого JIT добавляет в каждый метод пролог и эпилог, и они работают на каждом вызове. Число вызовов точное, а время метода может быть неточным.

Правило: начинают с sampling. Instrumentation включают, когда нужно точное число вызовов, например при подозрении на N+1.

## dotnet-counters

Как за минуту посмотреть, что происходит с процессом в проде, без перезапуска и без деплоя?

`dotnet-counters` — global tool, который читает counters из EventCounter API и Meter API. Он подключается к живому процессу через diagnostic port.

Diagnostic port — IPC-канал, который runtime открывает для diagnostic tools: named pipe на Windows, Unix domain socket на Linux и macOS. Порт открыт по умолчанию, поэтому процесс не нужно перезапускать или настраивать.

Команды: `ps` — список .NET-процессов, `monitor` — живые значения, `collect` — запись в csv или json. Подключение к живому процессу по PID:

```bash
dotnet-counters ps
# 1 — PID сервиса заказов в контейнере
dotnet-counters monitor -p 1 --counters System.Runtime
```

Без `--counters` tool и так берёт `System.Runtime`. На .NET 9+ это метрики Meter с именами `dotnet.*`. На .NET 8 и ниже Meter `System.Runtime` нет, и tool показывает старые EventCounters.

Разница не только в именах. Часть метрик .NET 9+ накопительная: CPU-время, время пауз GC и аллоцированные байты считаются с момента старта, поэтому смотрят на их прирост. EventCounters — готовые проценты и скорости за интервал.

Что смотреть и куда идти дальше:

| Симптом | .NET 9+ | .NET 8 и ниже | Следующий шаг |
|---|---|---|---|
| CPU высокий | `dotnet.process.cpu.time` | `cpu-usage` | `dotnet-trace` |
| Много аллокаций | `dotnet.gc.heap.total_allocated` | `alloc-rate` | trace с `gc-verbose` |
| Паузы GC | `dotnet.gc.pause.time` | `time-in-gc` | trace с `gc-verbose`, [[GC Tuning]] |
| Частые сборки gen 2 | `dotnet.gc.collections` (gen2) | `gen-2-gc-count` | [[Memory Leaks]] |
| Куча растёт | `dotnet.gc.last_collection.heap.size` | `gc-heap-size` | [[Memory Leaks]] |
| Очередь пула растёт | `dotnet.thread_pool.queue.length`, `dotnet.thread_pool.thread.count` | `threadpool-queue-length`, `threadpool-thread-count` | trace, [[Thread Pool Starvation]] |
| Много исключений | `dotnet.exceptions` | `exception-count` | trace, логи |
| Lock contention | `dotnet.monitor.lock_contentions` | `monitor-lock-contention-count` | trace |

Counters не называют метод. Метод показывает trace.

## dotnet-trace

CPU пода 90%. Какой метод его ест?

`dotnet-trace` — cross-platform tool, который снимает trace с работающего процесса без native profiler и без прав admin. Результат — файл `.nettrace`.

Без `--profile` команда `collect` включает два профиля:

- `dotnet-common` — лёгкий набор событий runtime: GC, JIT, загрузка сборок, исключения, потоки;
- `dotnet-sampled-thread-time` — samples стеков потоков раз в ~1 ms.

`--profile` выбирает другие профили через запятую, `--providers` добавляет свои провайдеры поверх профиля.

На Windows `.nettrace` открывают в Visual Studio или PerfView. На Linux trace пишут в формате speedscope и открывают на speedscope.app. Конвертация может терять данные, поэтому исходный `.nettrace` остаётся рядом.

30-секундный trace с живого процесса, сразу в формате speedscope (`--duration` в формате `dd:hh:mm:ss`):

```bash
dotnet-trace collect -p 1 --duration 00:00:00:30 --format speedscope
```

## Flame Graphs

Открыл trace — там тысячи стеков. Как найти узкое место?

Flame graph склеивает одинаковые стеки в одну картинку. Каждый прямоугольник — stack frame, то есть метод. Чем он шире, тем чаще метод был в стеках.

Ось Y — глубина вызова. Ось X — не время: стеки отсортированы, а не идут в порядке записи.

У каждого метода два числа:

- inclusive (Total) — время метода плюс всё, что он вызвал;
- exclusive (Self) — время только его собственного кода.

Ищут метод с большим exclusive time: в flame graph это широкое «плато», над которым нет других frame. Широкий метод с малым exclusive time отдаёт время детям, поэтому спускаются ниже.

В checkout-сервисе `OrderService.PlaceOrder` занимает 70% inclusive при почти нулевом exclusive. Под ним широкое плато: конструктор `Regex` внутри `OrderValidator`.

## CPU Time vs Wall-clock Time

Запрос идёт 2 секунды, а CPU почти ноль. Что покажет profiler?

CPU time — время, когда поток выполняет инструкции. Wall-clock time — время по часам, вместе с ожиданием I/O, `lock` и свободного потока пула.

On-CPU profiler видит только потоки, которые сейчас на CPU. Запрос, который 2 секунды ждёт платёжный сервис, для него почти пуст: горячих методов нет.

Sampler в `dotnet-trace` снимает стеки потоков независимо от загрузки CPU и оценивает wall-clock time. Поэтому профиль `cpu-sampling` убрали из `collect`: имя вводило в заблуждение. Ждущий поток тоже попадает в samples, и его стек показывает, где запрос ждёт.

Настоящий on-CPU sampling есть только в `dotnet-trace collect-linux`: Linux kernel 6.4+, root и .NET 10+.

Типичная причина в checkout — sync-over-async, блокировка потока пула на ожидании платежа:

```csharp
// ❌ BAD: поток пула ждёт ответа платёжного сервиса.
// CPU он не тратит, но в thread-time samples виден.
public OrderResult PlaceOrder(Order order)
{
    _validator.Validate(order);
    PaymentResult payment = _payments.ChargeAsync(order).Result;
    return OrderResult.Paid(order.Id, payment.TransactionId);
}

// ✅ GOOD: на время ожидания поток возвращается в пул
public async Task<OrderResult> PlaceOrderAsync(Order order)
{
    _validator.Validate(order);
    PaymentResult payment = await _payments.ChargeAsync(order);
    return OrderResult.Paid(order.Id, payment.TransactionId);
}
```

В counters для этого случая смотрят очередь и число потоков пула: `dotnet.thread_pool.queue.length` и `dotnet.thread_pool.thread.count`. Почему блокировка роняет весь сервис — в [[Thread Pool Starvation]].

Ожидание между сервисами (БД, HTTP) лучше видно в distributed tracing ([[Observability]]).

## Allocation Profiling

Доля пауз GC 30%, gen 0 сборки каждую секунду. Кто столько аллоцирует?

На .NET 8 и ниже эту долю показывает EventCounter `time-in-gc`. В Meter .NET 9+ такой метрики нет: долю считают по приросту `dotnet.gc.pause.time`.

Много аллокаций → частые gen 0 сборки → CPU уходит на GC и паузы ([[Garbage Collection]]).

Профиль `gc-verbose` записывает сборки и сэмплирует аллокации: какие типы и из каких стеков. Профиль `gc-collect` пишет только сборки, с очень низким overhead.

Trace аллокаций с живого процесса:

```bash
dotnet-trace collect -p 1 --profile gc-verbose --duration 00:00:00:30
```

Результат — типы и стеки, которые аллоцируют больше всего. Это не то, что _живёт_ в куче: живые объекты показывает `dotnet-gcdump`, разбор — в [[Memory Dumps]].

Много аллокаций — ещё не утечка ([[Memory Leaks]]). Настройки GC — в [[GC Tuning]]. Горячий путь чинят через pooling ([[Object Pooling]]) или `Span` без копий ([[Spans]]).

## Choosing a Profiler

dotnet-trace, dotTrace, PerfView, Visual Studio — что брать?

CLI tools (`dotnet-counters`, `dotnet-trace`) работают на всех платформах, включая Linux-контейнеры. GUI profilers берут локально или для разбора снятого trace: `.nettrace` открывают PerfView и Visual Studio.

| Tool | Где работает | Для чего | Цена |
|---|---|---|---|
| `dotnet-counters` | все платформы | живые метрики процесса | бесплатно |
| `dotnet-trace` | все платформы | sampled stacks, события GC и аллокаций | бесплатно |
| PerfView | Windows 10 / Server 2016+ | CPU и память, открывает `.nettrace` | бесплатно |
| Visual Studio Performance Profiler | Visual Studio на Windows | CPU Usage с flame graph, .NET Object Allocation, async-код | входит в Visual Studio |
| dotTrace | интеграция в Visual Studio и Rider | Sampling, Tracing, Line-by-line, Timeline | trial 30 дней, входит в dotUltimate |
| `dotnet-monitor` | контейнер в том же pod, что и приложение | traces, dumps, метрики по HTTP API или по правилам | бесплатно |

## Pitfalls & Trade-offs

1. **Профилирование Debug или холодного процесса.** Debug build без inlining и других оптимизаций Release даёт неточные цифры. Сразу после старта методы ещё в tier 0: quick JIT даёт неоптимизированный код. Большая часть JIT-компиляции тоже приходится на старт. Выигрыш: картина steady state. Цена: ждать прогрева. Подробнее — [[CLR and JIT]].

2. **Tracing искажает время коротких методов.** Время пролога и эпилога dotTrace из времени метода не вычитает. Чем короче метод, тем менее точно его общее время; пример из документации — `Inc() { _value++; }`, вызванный много раз. Выигрыш: точное число вызовов. Цена: относительным временам мелких методов верить нельзя.

3. **Diagnostic port в контейнере.** На Linux порт — socket в `TMPDIR` или `/tmp`. Tool должен видеть тот же `TMPDIR` и работать от того же пользователя или root. Из другого контейнера процесс не найти без `DOTNET_DiagnosticPorts` в приложении и `--diagnostic-port` у tool. `DOTNET_EnableDiagnostics=0` закрывает все порты и блокирует все dotnet-\* tools. Выигрыш: никто не снимет dump с секретами через порт. Цена: в инцидент снять trace нечем.

4. **Тяжёлый trace на проде.** Буфер сессии по умолчанию 256 MB; если события идут быстрее записи на диск, часть теряется. Остановка trace на большом приложении может занять минуты. Поэтому снимают короткую сессию с одного инстанса. Выигрыш: полные стеки из прода. Цена: дыры в данных и нагрузка на инстанс.

5. **Смотреть только exclusive time.** `dotnet-trace report <file> topN` по умолчанию сортирует по exclusive time, inclusive — с `--inclusive`. При N+1 `PriceService.GetPrice` 10 000 раз за запрос ходит в кэш. Время размазано по клиенту кэша, сериализации и сети, и ни один метод не попадает в топ exclusive. Его видно в inclusive у `GetPrice` или по числу вызовов в tracing.

## In Production

Checkout API сервиса заказов в Kubernetes. После релиза p99 у `POST /orders` вырос в 4 раза, CPU пода 85%, allocation rate тоже вырос.

1. `dotnet-counters` подтверждает высокий CPU и allocation rate.
2. `dotnet-trace` 30 секунд на одном поде.
3. Flame graph: под `OrderValidator.IsValidSku` широкое плато — конструктор `Regex`.

Причина — `new Regex(..., RegexOptions.Compiled)` на каждый вызов. Конструктор парсит pattern и оптимизирует дерево. `Compiled` ещё генерирует IL в `DynamicMethod`, и этот IL JIT компилирует при первом использовании. Всё это повторяется на каждом запросе.

```csharp
// ❌ BAD: parse + генерация IL + JIT на каждой проверке SKU
public sealed class OrderValidator
{
    public bool IsValidSku(string sku)
    {
        var skuRegex = new Regex(@"^[A-Z]{3}-\d{6}$", RegexOptions.Compiled);
        return skuRegex.IsMatch(sku);
    }
}
```

```csharp
// ✅ GOOD: regex генерируется при сборке, экземпляр один на процесс
public sealed partial class OrderValidator
{
    public bool IsValidSku(string sku) => SkuRegex().IsMatch(sku);

    [GeneratedRegex(@"^[A-Z]{3}-\d{6}$")]
    private static partial Regex SkuRegex();
}
```

`[GeneratedRegex]` (.NET 7+) работает на partial методе, который возвращает `Regex`. Сгенерированный код кэширует один экземпляр, а флаг `Compiled` генератор игнорирует. Документация советует его вместо `RegexOptions.Compiled`. На старых версиях подойдёт `static readonly Regex` или static методы `Regex`, которые кэшируют 15 последних pattern.

Доказательство: BenchmarkDotNet до и после ([[Benchmarking]]), затем counters в проде: CPU и p99 вернулись к прежним значениям.

## Questions

> [!qard]- Чем sampling profiler отличается от instrumentation, и что выбрать первым?
> Sampling раз в интервал фотографирует стеки потоков и считает доли. Instrumentation получает событие на каждом входе и выходе из метода.
> Первый не трогает код методов, но даёт статистику. Второй даёт точные call counts, но искажает время коротких методов.
> Начинают с sampling. Tracing включают точечно, когда нужно доказать число вызовов.

> [!qard]- Сервис в проде стал медленным. Твои шаги диагностики?
> Сначала `dotnet-counters`: CPU, аллокации, паузы GC, очередь пула, исключения. Это даёт гипотезу.
> Потом короткий `dotnet-trace` с одного инстанса и flame graph: ищу метод с большим self time.
> После правки — benchmark в изоляции и снова counters в проде. Если растёт память, иду по пути gcdump и dump.

> [!qard]- CPU низкий, а latency высокая. Что смотреть?
> Это ожидание, а не вычисления: I/O, `lock`, нехватка потоков пула.
> On-CPU profile тут пуст. Sampler `dotnet-trace` ловит и ждущие потоки, по их стекам видно место ожидания. В counters — очередь и число потоков пула.
> Если ждём другой сервис, точнее покажет distributed tracing.

> [!qard]- GC забирает много времени. Как найти, кто аллоцирует?
> На .NET 9+ долю пауз считаю по приросту `dotnet.gc.pause.time`, на .NET 8 и ниже есть `time-in-gc`. Рядом смотрю allocation rate.
> Потом trace с профилем `gc-verbose`: он сэмплирует аллокации и даёт типы и стеки.
> gcdump тут не поможет: он показывает живые объекты, а не поток аллокаций.

> [!qard]- Чем профилирование отличается от бенчмарка, и зачем нужны оба?
> Profiler смотрит на весь процесс под реальной нагрузкой и отвечает, где проблема. Benchmark гоняет один метод в изоляции и отвечает, насколько быстрее стало.
> Без profiler оптимизируют наугад. Без benchmark фикс не доказан: в проде много шума.

## Related

- [[Programming/Runtime/index|Runtime & Memory]] — тема целиком и порядок чтения.
- [[Benchmarking]] — BenchmarkDotNet, замер фикса в изоляции.
- [[Memory Leaks]] — утечка памяти: метрики, gcdump, dump.
- [[Memory Dumps]] — `dotnet-dump`, `dotnet-gcdump`, команды SOS.
- [[Garbage Collection]] — поколения, паузы GC.
- [[GC Tuning]] — Server GC, лимиты кучи, DATAS.
- [[Thread Pool Starvation]] — почему блокировка потоков пула роняет сервис.
- [[CLR and JIT]] — tiered compilation и прогрев.
- [[Observability]] — distributed tracing и метрики в проде.
- [[Object Pooling]] и [[Spans]] — как убрать аллокации из горячего пути.

## References

- Microsoft Learn — dotnet-counters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters
- Microsoft Learn — dotnet-trace: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-trace
- Microsoft Learn — Diagnostic port: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/diagnostic-port
- Microsoft Learn — EventPipe: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/eventpipe
- Microsoft Learn — .NET runtime metrics: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/built-in-metrics-runtime
- Microsoft Learn — Well-known EventCounters: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/available-counters
- Microsoft Learn — dotnet-monitor: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-monitor
- dotnet-monitor — Kubernetes: https://github.com/dotnet/dotnet-monitor/blob/main/documentation/kubernetes.md
- Microsoft Learn — Runtime configuration options for compilation: https://learn.microsoft.com/en-us/dotnet/core/runtime-config/compilation
- Microsoft Learn — Visual Studio: profiling with or without the debugger: https://learn.microsoft.com/en-us/visualstudio/profiling/running-profiling-tools-with-or-without-the-debugger
- Microsoft Learn — Visual Studio: beginner's guide to performance profiling: https://learn.microsoft.com/en-us/visualstudio/profiling/beginners-guide-to-performance-profiling
- JetBrains — dotTrace basic concepts: https://www.jetbrains.com/help/profiler/Basic\_Concepts.html
- JetBrains — dotTrace: https://www.jetbrains.com/profiler/
- PerfView: https://github.com/microsoft/perfview
- Brendan Gregg — Flame Graphs: https://www.brendangregg.com/flamegraphs.html
- Microsoft Learn — .NET regular expression source generators: https://learn.microsoft.com/en-us/dotnet/standard/base-types/regular-expression-source-generators
- Microsoft Learn — Best practices for regular expressions: https://learn.microsoft.com/en-us/dotnet/standard/base-types/best-practices-regex
