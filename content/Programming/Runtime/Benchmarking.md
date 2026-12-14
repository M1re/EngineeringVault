---
publish: true
title: Benchmarking
created: 2026-12-10
modified: 2026-12-14T16:30:47.714Z
published: 2026-12-14T16:30:47.714Z
tags:
  - performance
  - benchmarking
  - diagnostics
summary: Почему Stopwatch в цикле врёт, как BenchmarkDotNet мерит метод честно, как читать Mean, Error, Ratio и Allocated и почему ×2 в бенчмарке не значит ×2 в проде.
status: done
order: 12
prereqs:
  - "[[CLR and JIT]]"
  - "[[Garbage Collection]]"
---

> [!summary]
> Microbenchmark сравнивает две реализации одного маленького метода. Ручной замер через `Stopwatch` искажают JIT, Debug-сборка и выкинутый код, поэтому в .NET мерят через BenchmarkDotNet: отдельный процесс, прогрев, статистика, аллокации.
> Бенчмарк отвечает только на вопрос «какая версия быстрее в изоляции». Где тормозит сервис, показывает профайлер.

## Why Stopwatch Lies

Разработчик обернул новый парсер заказов в `Stopwatch` на 1000 итераций и получил ускорение в 5 раз. Почему этому числу нельзя верить?

`Microbenchmark` — замер одного маленького метода в изоляции. Такой метод работает наносекунды или микросекунды, поэтому любой посторонний эффект больше самого замера.

Пример на всю заметку — две версии парсера строки заказа `"order-42;SKU-1001;3;19.99"`. Для суммы заказа нужны только количество и цена:

```csharp
using System.Globalization;

public readonly record struct OrderLine(int Quantity, decimal Price);

public static class OrderLineParser
{
    // Массив string[] и четыре новые строки на каждую строку файла
    public static OrderLine ParseWithSplit(string line)
    {
        string[] parts = line.Split(';');
        return new OrderLine(
            int.Parse(parts[2], CultureInfo.InvariantCulture),
            decimal.Parse(parts[3], CultureInfo.InvariantCulture));
    }

    // Slice по ReadOnlySpan<char>: ни одной промежуточной строки
    public static OrderLine ParseWithSpan(string line)
    {
        ReadOnlySpan<char> rest = line.AsSpan();
        rest = rest[(rest.IndexOf(';') + 1)..]; // пропускаем order id
        rest = rest[(rest.IndexOf(';') + 1)..]; // пропускаем SKU
        int sep = rest.IndexOf(';');
        int quantity = int.Parse(rest[..sep], CultureInfo.InvariantCulture);
        decimal price = decimal.Parse(rest[(sep + 1)..], CultureInfo.InvariantCulture);
        return new OrderLine(quantity, price);
    }
}
```

Наивный замер выглядит так:

```csharp
using System.Diagnostics;

string line = "order-42;SKU-1001;3;19.99";
var sw = Stopwatch.StartNew();
for (int i = 0; i < 1000; i++)
{
    // ❌ первая итерация включает JIT-компиляцию метода и неоптимизированный код
    OrderLineParser.ParseWithSpan(line); // ❌ результат не используется — JIT может выкинуть вызов
}
sw.Stop();
Console.WriteLine($"Span: {sw.ElapsedMilliseconds} ms"); // ❌ один прогон, разброса нет
```

Это как засекать бегуна на первом круге, пока он ещё завязывает шнурки. В этом цикле четыре ошибки:

1. **JIT.** Первый вызов включает компиляцию метода. При tiered compilation (.NET Core 3.0+) runtime сначала компилирует метод быстро и без оптимизаций, а оптимизированную версию собирает в фоне позже ([[CLR and JIT]]). Цикл на доли миллисекунды почти целиком мерит JIT и неоптимизированный код.
2. **Debug build.** В Debug оптимизации JIT выключены, и метод может работать в 10–100 раз медленнее. Такое число ничего не говорит о Release.
3. **Dead code elimination.** Результат вызова не используется, поэтому JIT может выкинуть вычисление целиком. Тогда цикл мерит пустоту.
4. **Шум.** Один прогон, сборка мусора посередине, браузер в фоне, плавающая частота CPU. Без разброса «×5» может быть случайностью.

## BenchmarkDotNet

Как правильно сравнить две реализации одного метода?

BenchmarkDotNet — библиотека, которая исправляет первые три ошибки цикла выше и измеряет четвёртую — разброс. Ею пользуются .NET Runtime, .NET Compiler и .NET Performance.

Вы пишете класс с методами `[Benchmark]` и помечаете один из них `Baseline = true`: в отчёте появится колонка `Ratio`. `BenchmarkRunner.Run<T>()` запускает бенчмарки и печатает результат в консоль; запуск — `dotnet run -c Release`.

```csharp
// Program.cs — запуск: dotnet run -c Release
using BenchmarkDotNet.Running;

BenchmarkRunner.Run<OrderLineParserBenchmarks>();
```

```csharp
// OrderLineParserBenchmarks.cs
using BenchmarkDotNet.Attributes;

[MemoryDiagnoser] // включает колонку Allocated, см. ниже
public class OrderLineParserBenchmarks
{
    private readonly string _line = "order-42;SKU-1001;3;19.99";

    [Benchmark(Baseline = true)]
    public OrderLine WithSplit() => OrderLineParser.ParseWithSplit(_line); // ✅ результат возвращаем

    [Benchmark]
    public OrderLine WithSpan() => OrderLineParser.ParseWithSpan(_line);
}
```

Методы возвращают результат. BenchmarkDotNet забирает возвращённое значение и пишет его в `volatile` поле, поэтому JIT не может выкинуть работу.

Дальше библиотека проходит шаги строго по порядку:

1. Генерирует отдельный проект, собирает его и запускает каждый бенчмарк в своём процессе.
2. `Pilot` — подбирает число вызовов за одну итерацию.
3. `OverheadWarmup`, `OverheadWorkload` — те же замеры с пустым методом: так мерится harness, то есть обвязка вокруг вызова (цикл, таймер).
4. `ActualWarmup` — прогревает сам метод. Медленные первые вызовы остаются здесь.
5. `ActualWorkload` — настоящие замеры. Итог = `ActualWorkload` минус медиана overhead.

Те же стадии на схеме:

```mermaid
flowchart LR
    A[Generate and build project] --> B[Dedicated process]
    B --> C[Pilot]
    C --> D[OverheadWarmup + OverheadWorkload]
    D --> E[ActualWarmup]
    E --> F[ActualWorkload]
    F --> G["Result = ActualWorkload − median overhead"]
```

Debug-сборку BenchmarkDotNet не запустит: он выдаст ошибку «Benchmark was built without optimization enabled».

## Reading the Results

В отчёте Mean 1.2 μs, Error 0.02 μs, StdDev 0.05 μs, Ratio 0.4. Что из этого важно?

Пример вывода для парсера (числа условные, не замер):

```text
| Method    | Mean     | Error   | StdDev  | Ratio | Gen0   | Allocated |
|---------- |---------:|--------:|--------:|------:|-------:|----------:|
| WithSplit | 120.0 ns | 1.10 ns | 1.00 ns |  1.00 | 0.0300 |     192 B |
| WithSpan  |  48.0 ns | 0.40 ns | 0.35 ns |  0.40 |      - |         - |
```

| Колонка | Что значит |
|---|---|
| `Mean` | среднее арифметическое всех замеров |
| `Error` | половина 99.9% доверительного интервала |
| `StdDev` | стандартное отклонение всех замеров |
| `Ratio` | среднее отношений текущий / baseline |
| `Median` | появляется, если сильно расходится с `Mean` |
| `Gen0`, `Allocated` | память, следующий раздел |

Главная колонка в сравнении — `Ratio`. Здесь 0.40: версия со span тратит 40% времени baseline.

Практическое правило (не из документации): верить разнице, только если она заметно больше `Error`. Большой `StdDev` обычно значит шумную машину или бенчмарк, который мерит I/O.

По умолчанию BenchmarkDotNet удаляет верхние выбросы и пишет подсказку вроде «1 outlier was removed». Если распределение перекошено, смотрите на `Median`.

Документация прямо просит не экстраполировать результаты: в другом окружении они могут сильно отличаться. Отчёт с ноутбука — не факт о прод-сервере.

## Memory Allocations

Как доказать, что версия со `Span` действительно не аллоцирует?

Поставить `[MemoryDiagnoser]` на класс бенчмарка. По умолчанию он выключен. Он добавляет колонки:

- `Allocated` — управляемая память, выделенная за одну операцию, то есть за один вызов метода.
- `Gen0` / `Gen1` / `Gen2` — сколько сборок этого поколения приходится на 1000 операций. Что такое поколения — в [[Garbage Collection]].

В примере `WithSplit` выделяет массив и четыре строки на каждый вызов. `WithSpan` в куче ничего не выделяет: `OrderLine` — `record struct`, а slice у span не копирует строку. Пустая колонка `Allocated` и есть доказательство.

У доказательства есть граница: `stackalloc` и native heap в `Allocated` не входят. Ноль в колонке значит «ноль управляемых аллокаций», а не «ноль памяти».

Зачем смотреть на аллокации, если `Mean` одинаковый? Под нагрузкой они превращаются в частые сборки Gen0 и паузы на всех запросах сразу ([[GC Tuning]]).

## Parameters and Setup

Новая реализация быстрее на 10 строках. А на 10 000?

`[Params]` на поле или свойстве запускает каждый бенчмарк для каждого значения. С несколькими `[Params]` получится результат для каждой комбинации. Значения должны быть константами времени компиляции. На маленьком входе часто выигрывает простой код, на большом — оптимизация.

Вход готовят в `[GlobalSetup]`. Он выполняется один раз на бенчмарк, после установки параметров и до всех вызовов. Сам замеряемый метод вход не строит, иначе замер включит генерацию данных:

```csharp
[MemoryDiagnoser]
public class OrderImportBenchmarks
{
    [Params(10, 1_000, 100_000)]
    public int LineCount;

    private string[] _lines = [];

    [GlobalSetup]
    public void Setup() => _lines = GenerateLines(LineCount); // ✅ не входит в замер

    [Benchmark(Baseline = true)]
    public decimal WithSplit()
    {
        // ❌ было бы: var lines = GenerateLines(LineCount); — замер включил бы генерацию
        decimal total = 0;
        foreach (string line in _lines)
        {
            OrderLine order = OrderLineParser.ParseWithSplit(line);
            total += order.Quantity * order.Price;
        }
        return total;
    }

    private static string[] GenerateLines(int count) =>
        Enumerable.Range(1, count).Select(i => $"order-{i};SKU-{i % 500};3;19.99").ToArray();
}
```

`[IterationSetup]` выполняется перед каждым вызовом, поэтому итерация сжимается до одного вызова (`InvocationCount=1`, `UnrollFactor=1`). Для наносекундного метода таймер и harness тогда заметнее самого метода, и документация не советует этот атрибут в microbenchmarks. Если хватает `[GlobalSetup]`, берите его.

Для входа одного метода есть `[Arguments]`, его можно сочетать с `[Params]`.

## Comparing Runtimes

Мы переходим с .NET 8 на .NET 9. Как показать команде, что горячий путь не стал медленнее?

Повесить на класс два атрибута `[SimpleJob]`. Каждый атрибут — отдельный job. Один job можно пометить `baseline: true`, тогда `Ratio` считается относительно него.

```csharp
// csproj: <TargetFrameworks>net8.0;net9.0</TargetFrameworks>
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Jobs;

[SimpleJob(RuntimeMoniker.Net80, baseline: true)]
[SimpleJob(RuntimeMoniker.Net90)]
public class OrderLineRuntimeBenchmarks
{
    private readonly string _line = "order-42;SKU-1001;3;19.99";

    [Benchmark]
    public OrderLine WithSpan() => OrderLineParser.ParseWithSpan(_line);
}
```

Проект должен таргетировать оба runtime, а на машине должны стоять оба SDK. Без настроек бенчмарки идут на runtime хост-процесса.

Документация рекомендует другой путь — аргумент `--runtimes`. Он работает, только если `args` переданы в `BenchmarkSwitcher`; `--filter` выбирает бенчмарки по glob pattern полного имени:

```csharp
// Program.cs
// dotnet run -c Release -f net8.0 --runtimes net8.0 net9.0 --filter *OrderLine*
BenchmarkSwitcher.FromAssembly(typeof(Program).Assembly).Run(args);
```

## Microbenchmarks vs Production

Бенчмарк показал ускорение в 2 раза, а p99 сервиса не изменился. Почему?

Microbenchmark отвечает на вопрос «какая из двух реализаций быстрее в изоляции». На вопрос «почему тормозит сервис» он не отвечает.

Порядок работы:

1. Метрики и профайлер на живом сервисе: `dotnet-counters`, `dotnet-trace` ([[Profiling]]).
2. Горячий метод находят в trace.
3. Альтернативы для этого метода сравнивают в BenchmarkDotNet.
4. Эффект проверяют нагрузочным тестом или метриками прода.

Арифметика простая. Если метод занимает 1% времени запроса, ускорение ×2 экономит 0.5% запроса. Обычно время запроса уходит на I/O: база, сеть. Microbenchmark их не мерит.

В изоляции данные маленькие и лежат в кэше CPU. В проде соседний код вытесняет их из кэша и нагружает GC.

Бенчмарки в CI идут на общих шумных runners. Там сравнивают тренды и `Ratio`, а не абсолютные наносекунды.

## Pitfalls & Trade-offs

1. **Бенчмарк мерит I/O.** `[Benchmark]` вызывает базу через `DbContext` или соседний сервис через `HttpClient`.
   `StdDev` огромный, а `Mean` описывает сеть и сервер БД, не ваш код.
   Исправление: в бенчмарк идёт только CPU-bound код, I/O — в нагрузочный тест.
   Изоляция даёт точные числа, но отрезает реальный контекст запроса.

2. **Запуск из IDE под отладчиком.** Конфигурация Release, но бенчмарк запущен по F5 из Visual Studio с подключённым отладчиком.
   Документация требует: без отладчика, Release-сборка из командной строки.
   `JitOptimizationsValidator.DontFailOnError` в конфиге снимает проверку на оптимизации; он нужен только для чужих неоптимизированных DLL.

3. **`[IterationSetup]` для наносекундного метода.** Команда пересоздаёт корзину заказа перед каждым вызовом метода, который работает 50 ns.
   Выигрыш — чистое состояние у каждого вызова.
   Цена — один вызов на итерацию без unrolling, и harness становится заметнее самого метода.
   Если состояние можно приготовить один раз, это `[GlobalSetup]`.

4. **Оптимизация без профайлера.** Неделя на переписывание метода на `Span`, BenchmarkDotNet показал ×3, а в trace метод занимал 0.3% CPU.
   Выигрыш — быстрый метод. Цена — сложный код со slice и индексами, который дальше поддерживать ([[Spans]]).
   Сначала trace, потом переписывание.

5. **Числа с ноутбука в PR.** PR заявляет «−30%», замер сделан на ноутбуке от батареи с браузером в фоне.
   Документация советует закрыть все приложения, кроме бенчмарка, и держать ноутбук на зарядке в режиме максимальной производительности.
   Надёжнее сравнивать `Ratio` из одного прогона на одной машине.

## In Production

Сервис импорта заказов: ночной импорт CSV на 1 GB идёт 40 минут. Сценарий условный, числа для иллюстрации.

**❌ Как было**

1. Разработчик решил, что тормозит парсер.
2. Замерил `ParseWithSpan` через `Stopwatch` в Debug-консоли и увидел ×5.
3. Выкатил новый парсер, а вместе с ним баг на пустом поле цены.
4. Импорт по-прежнему идёт 40 минут.

**✅ Как надо**

1. `dotnet-trace` на импорте показывает: большая часть времени — `SaveChanges` на каждую строку, то есть отдельный round trip в базу на строку.
2. Пакетная вставка вместо построчной — это и есть основное ускорение.
3. Только потом BenchmarkDotNet с `[MemoryDiagnoser]` для парсера: у `WithSpan` колонки `Allocated` и `Gen0` пустые.
4. `dotnet-counters` на следующем импорте подтверждает: сборок Gen0 стало меньше.

Разницу видно по времени импорта и числу сборок GC в `dotnet-counters`, а не по наносекундам в консоли.

## Questions

> [!qard]- Почему нельзя мерить производительность через `Stopwatch` в цикле?
> Такой замер смешивает JIT-компиляцию первых вызовов с рабочим кодом и не даёт статистики.
> В Debug оптимизации выключены, разница доходит до 10–100 раз, а неиспользованный результат JIT вправе выкинуть.
> `Stopwatch` годится для грубой оценки операции, которая длится секунды. Для наносекундного метода нужен harness с прогревом и статистикой.

> [!qard]- Что делает BenchmarkDotNet, чего не делает ручной замер?
> Изолирует каждый бенчмарк в своём процессе и проходит стадии Pilot → overhead → warmup → замеры.
> Вычитает свой overhead из результата и пишет возвращённое значение в `volatile` поле против dead code elimination.
> Ограничение: это инструмент для одного изолированного метода, а не для системы целиком.

> [!qard]- Как измерить аллокации метода?
> `[MemoryDiagnoser]` на классе бенчмарка, сам по себе он не включён.
> `Allocated` — управляемые байты на вызов, `GenX` — сборки поколения на 1000 операций.
> Слепая зона: `stackalloc` и native память туда не попадают. Утечки ищут по дампу ([[Memory Dumps]]), а не бенчмарком.

> [!qard]- Как читать Mean, Error, StdDev? Когда смотреть Median?
> `Mean` — среднее, `Error` — половина 99.9% доверительного интервала, `StdDev` — разброс замеров.
> Разницу между версиями принимаю всерьёз, только если она намного больше `Error`.
> `Median` нужен при перекошенном распределении. BenchmarkDotNet сам добавляет его колонку, когда он сильно расходится с `Mean`.

> [!qard]- Бенчмарк показал ×2, а в проде ничего не изменилось. Почему?
> Ускоренный метод занимал малую долю запроса, а основное время уходило на базу и сеть.
> Изолированный замер этого не видит: данные маленькие, кэш тёплый, GC никто не нагружает.
> Правильный порядок: профайлер → горячий метод → бенчмарк альтернатив → проверка метриками прода.

## Related

- [[Programming/Runtime/index|Runtime]]
- [[CLR and JIT]] — tiered compilation и почему первые вызовы медленные
- [[Garbage Collection]] — поколения и колонка Gen0
- [[GC Tuning]] — server GC и контейнеры, которые microbenchmark не мерит
- [[Profiling]] — `dotnet-counters`, `dotnet-trace`: где тормозит сервис
- [[Memory Dumps]], [[Memory Leaks]] — утечки, а не аллокации на вызов
- [[Spans]], [[Strings and StringBuilder]], [[Object Pooling]] — оптимизации, которые меряют этим способом

## References

- [BenchmarkDotNet: Good Practices](https://benchmarkdotnet.org/articles/guides/good-practices.html)
- [BenchmarkDotNet: How it works](https://benchmarkdotnet.org/articles/guides/how-it-works.html)
- [Microsoft Learn — Runtime configuration options for compilation](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/compilation)
- [BenchmarkDotNet: Getting started](https://benchmarkdotnet.org/articles/guides/getting-started.html)
- [BenchmarkDotNet: Overview](https://benchmarkdotnet.org/articles/overview.html)
- [BenchmarkDotNet: FAQ](https://benchmarkdotnet.org/articles/faq.html)
- [BenchmarkDotNet: Troubleshooting](https://benchmarkdotnet.org/articles/guides/troubleshooting.html)
- [BenchmarkDotNet: Baselines](https://benchmarkdotnet.org/articles/features/baselines.html)
- [BenchmarkDotNet: Statistics](https://benchmarkdotnet.org/articles/features/statistics.html)
- [BenchmarkDotNet: Diagnosers](https://benchmarkdotnet.org/articles/configs/diagnosers.html)
- [BenchmarkDotNet: Parameterization](https://benchmarkdotnet.org/articles/features/parameterization.html)
- [BenchmarkDotNet: Setup and cleanup](https://benchmarkdotnet.org/articles/features/setup-and-cleanup.html)
- [BenchmarkDotNet: Jobs](https://benchmarkdotnet.org/articles/configs/jobs.html)
- [BenchmarkDotNet: Toolchains](https://benchmarkdotnet.org/articles/configs/toolchains.html)
- [BenchmarkDotNet: Console arguments](https://benchmarkdotnet.org/articles/guides/console-args.html)
- [BenchmarkDotNet README](https://github.com/dotnet/BenchmarkDotNet)
- [dotnet/performance: Microbenchmark design guidelines](https://github.com/dotnet/performance/blob/main/docs/microbenchmark-design-guidelines.md)
- [dotnet/performance: BenchmarkDotNet](https://github.com/dotnet/performance/blob/main/docs/benchmarkdotnet.md)
- [Int32.Parse](https://learn.microsoft.com/en-us/dotnet/api/system.int32.parse), [Decimal.Parse](https://learn.microsoft.com/en-us/dotnet/api/system.decimal.parse)
